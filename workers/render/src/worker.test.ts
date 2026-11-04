import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { emptyTimeline, speechHash, type Timeline } from "@ams/core";
import {
  assets,
  createDb,
  generations,
  keys,
  LocalStorage,
  projects,
  queue,
  renders,
  users,
} from "@ams/db";
import { eq } from "drizzle-orm";
import { computePeaks, type MixClip, mixInBlocks, toPcm16, wavHeader } from "./audio";
import { probe } from "./ffmpeg";
import { processAsset } from "./handlers/asset";
import { renderProject } from "./handlers/render";
import { Runner } from "./runner";

describe("audio", () => {
  const clip = (offset: number, values: number[], volume = 1): MixClip => ({
    offset,
    length: values.length,
    volume,
    load: async () => Float32Array.from(values),
  });

  test("mixes overlapping clips across block boundaries", async () => {
    const out: number[] = [];
    await mixInBlocks([clip(1, [0.5, 0.5, 0.5]), clip(2, [0.25, 0.25], 2)], 6, 2, (b) => {
      out.push(...b);
    });
    expect(out).toEqual([0, 0.5, 1, 1, 0, 0]);
  });

  test("loads each clip once and only when reached", async () => {
    let loads = 0;
    const lazy: MixClip = {
      offset: 4,
      length: 1,
      volume: 1,
      load: async () => {
        loads++;
        return Float32Array.from([1]);
      },
    };
    const seen: number[] = [];
    await mixInBlocks([lazy], 6, 2, () => {
      seen.push(loads);
    });
    expect(seen).toEqual([0, 0, 1]);
  });

  test("16-bit conversion clips", () => {
    const pcm = new Int16Array(toPcm16(Float32Array.from([2, -2, 0])).buffer);
    expect([...pcm]).toEqual([32767, -32768, 0]);
  });

  test("wav header sizes", () => {
    const v = new DataView(wavHeader(100, 48000).buffer);
    expect(v.getUint32(40, true)).toBe(200);
    expect(v.getUint32(24, true)).toBe(48000);
  });

  test("peaks are min/max per bucket", () => {
    const peaks = computePeaks(Float32Array.from([0, 1, -1, 0.5]), 4, 2);
    expect(peaks.data).toEqual([0, 127, -127, 64]);
  });
});

describe("worker jobs (real ffmpeg)", () => {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://localhost/ai_media_studio_test";
  const { db, sql } = createDb(url, { max: 4 });
  let dir: string;
  let storage: LocalStorage;
  let runner: Runner;
  let ownerId: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "ams-worker-"));
    storage = new LocalStorage(join(dir, "storage"));
    runner = new Runner({
      db,
      sql,
      storage,
      config: {
        workDir: join(dir, "work"),
        fontsDir: resolve(import.meta.dir, "../../../assets/fonts"),
        encoder: "libx264",
      },
      handlers: { "asset.process": processAsset, render: renderProject },
      workerId: "test",
      concurrency: 1,
      heartbeatMs: 100,
    });
  });
  beforeEach(async () => {
    await sql`TRUNCATE users, jobs, generations CASCADE`;
    const [u] = await db.insert(users).values({ email: "w@t.dev", passwordHash: "x" }).returning();
    ownerId = u?.id as string;
  });
  afterAll(async () => {
    await sql.end();
    await rm(dir, { recursive: true, force: true });
  });

  async function runNext() {
    const job = await queue.claim(sql, "cpu", ["asset.process", "render"], "test");
    if (!job) throw new Error("no job queued");
    await runner.execute(job);
    const [row] = await sql`SELECT status, error, result FROM jobs WHERE id = ${job.id}`;
    return row as { status: string; error: string | null; result: Record<string, unknown> };
  }

  async function makeVideo(projectId: string) {
    const id = crypto.randomUUID();
    const key = keys.assetOriginal(ownerId, id, ".mp4");
    const target = storage.path(key);
    await Bun.write(target, "");
    const gen = Bun.spawnSync([
      "ffmpeg",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x240:r=25:d=3",
      "-f",
      "lavfi",
      "-i",
      "sine=d=3",
      "-shortest",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      target,
    ]);
    expect(gen.exitCode).toBe(0);
    await db.insert(assets).values({
      id,
      ownerId,
      projectId,
      kind: "video",
      originalName: "v.mp4",
      mime: "video/mp4",
      sizeBytes: Bun.file(target).size,
      storageKey: key,
    });
    await queue.enqueue(sql, "asset.process", { assetId: id });
    return id;
  }

  test("processes an upload, then renders it with burned subtitles and fitted speech", async () => {
    const [project] = await db
      .insert(projects)
      .values({ ownerId, name: "p", timeline: emptyTimeline() })
      .returning();
    const projectId = project?.id as string;
    const assetId = await makeVideo(projectId);

    const processed = await runNext();
    expect(processed.status).toBe("succeeded");
    const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
    expect(asset?.status).toBe("ready");
    expect(asset?.meta.duration).toBeCloseTo(3, 0);
    expect(asset?.proxyKey).toBeTruthy();
    expect(asset?.peaksKey).toBeTruthy();

    // A ready speech generation: 2s of tone that must squeeze into a 1.5s cue.
    const voice = { provider: "edge", voice: "x", language: "en" };
    const hash = await speechHash({ text: "Hello សួស្តី", voice });
    const speechKey = keys.speech(hash);
    await Bun.write(storage.path(speechKey), "");
    Bun.spawnSync([
      "ffmpeg",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=f=600:d=2",
      storage.path(speechKey),
    ]);
    await db
      .insert(generations)
      .values({ hash, kind: "speech", status: "ready", storageKey: speechKey, duration: 2 });

    const timeline: Timeline = emptyTimeline();
    timeline.canvas = { width: 640, height: 360, fps: 25, background: "#101010" };
    const [video, , subs] = timeline.tracks;
    if (video?.kind !== "video" || subs?.kind !== "subtitle") throw new Error("bad template");
    video.clips = [
      { id: "c", assetId, start: 0.5, in: 0, out: 3, fit: "contain", volume: 1, muted: false },
    ];
    subs.voice = voice;
    subs.cues = [{ id: "q", start: 1, end: 2.5, text: "Hello សួស្តី", speak: true }];

    const [render] = await db
      .insert(renders)
      .values({ projectId, ownerId, timeline, projectVersion: 1 })
      .returning();
    await queue.enqueue(sql, "render", {
      renderId: render?.id as string,
      projectId,
      preview: false,
    });
    const rendered = await runNext();
    expect(rendered.error).toBeNull();
    expect(rendered.status).toBe("succeeded");
    expect(rendered.result.speechClips).toBe(1);

    const row = await db.query.renders.findFirst({ where: eq(renders.id, render?.id as string) });
    expect(row?.status).toBe("ready");
    const info = await probe(storage.path(row?.storageKey as string));
    expect(info.duration).toBeCloseTo(3.5, 0);
    expect(info.width).toBe(640);
    expect(info.hasAudio).toBe(true);
  }, 60_000);

  test("a corrupt upload fails permanently without retries", async () => {
    const [project] = await db
      .insert(projects)
      .values({ ownerId, name: "p", timeline: emptyTimeline() })
      .returning();
    const id = crypto.randomUUID();
    const key = keys.assetOriginal(ownerId, id, ".mp4");
    await storage.write(key, "not a video");
    await db.insert(assets).values({
      id,
      ownerId,
      projectId: project?.id,
      kind: "video",
      originalName: "bad.mp4",
      mime: "video/mp4",
      sizeBytes: 11,
      storageKey: key,
    });
    await queue.enqueue(sql, "asset.process", { assetId: id });
    const result = await runNext();
    expect(result.status).toBe("failed");
    const asset = await db.query.assets.findFirst({ where: eq(assets.id, id) });
    expect(asset?.status).toBe("failed");
    expect(result.error).toContain("Could not read media file");
  });
});
