import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyTimeline, type Timeline } from "@ams/core";
import { createDb, LocalStorage } from "@ams/db";
import { createApp } from "./app";
import { loadEnv } from "./env";
import { EventHub } from "./events/hub";
import { withSendfile } from "./http";

const url = process.env.TEST_DATABASE_URL ?? "postgres://localhost/ai_media_studio_test";
const { db, sql } = createDb(url, { max: 5 });
let dir: string;
let app: ReturnType<typeof createApp>;
let events: EventHub;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ams-api-"));
  const env = loadEnv({ DATABASE_URL: url, STORAGE_DIR: dir, NODE_ENV: "test" });
  events = new EventHub(sql);
  app = createApp({ env, db, sql, storage: new LocalStorage(dir), events });
});
beforeEach(async () => {
  await sql`TRUNCATE users, jobs, generations CASCADE`;
});
afterAll(async () => {
  await sql.end();
  await rm(dir, { recursive: true, force: true });
});

async function call(
  method: string,
  path: string,
  opts: {
    token?: string;
    json?: unknown;
    body?: Bun.BodyInit;
    headers?: Record<string, string>;
  } = {},
) {
  const headers = new Headers(opts.headers);
  if (opts.token) headers.set("authorization", `Bearer ${opts.token}`);
  let body = opts.body;
  if (opts.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(opts.json);
  }
  const res = await app.request(path, { method, headers, body });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

async function signUp(email = `${crypto.randomUUID()}@t.dev`) {
  const res = await call("POST", "/api/auth/register", {
    json: { email, password: "correct horse" },
  });
  expect(res.status).toBe(201);
  return { token: res.data.token as string, user: res.data.user };
}

async function newProject(token: string) {
  const res = await call("POST", "/api/projects", { token, json: { name: "Demo" } });
  expect(res.status).toBe(201);
  return res.data.project as { id: string; version: number; timeline: Timeline };
}

describe("auth", () => {
  test("first account is admin, later ones are users", async () => {
    const a = await signUp();
    const b = await signUp();
    expect(a.user.role).toBe("admin");
    expect(b.user.role).toBe("user");
  });

  test("login, me, logout", async () => {
    await signUp("ann@t.dev");
    const bad = await call("POST", "/api/auth/login", {
      json: { email: "ann@t.dev", password: "wrong password" },
    });
    expect(bad.status).toBe(401);
    const ok = await call("POST", "/api/auth/login", {
      json: { email: "ANN@t.dev", password: "correct horse" },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toContain("HttpOnly");
    const me = await call("GET", "/api/auth/me", { token: ok.data.token });
    expect(me.data.user.email).toBe("ann@t.dev");
    await call("POST", "/api/auth/logout", { token: ok.data.token });
    expect((await call("GET", "/api/auth/me", { token: ok.data.token })).status).toBe(401);
  });

  test("duplicate email is rejected", async () => {
    await signUp("dup@t.dev");
    const res = await call("POST", "/api/auth/register", {
      json: { email: "dup@t.dev", password: "correct horse" },
    });
    expect(res.status).toBe(409);
  });

  test("validation errors list fields", async () => {
    const res = await call("POST", "/api/auth/register", {
      json: { email: "nope", password: "x" },
    });
    expect(res.status).toBe(400);
    expect(res.data.error.details.map((d: { path: string }) => d.path).sort()).toEqual([
      "email",
      "password",
    ]);
  });

  test("protected routes need a session", async () => {
    expect((await call("GET", "/api/projects")).status).toBe(401);
  });
});

describe("projects", () => {
  test("create, list, rename, delete", async () => {
    const { token } = await signUp();
    const project = await newProject(token);
    expect(project.timeline.tracks.map((t) => t.kind)).toEqual(["video", "audio", "subtitle"]);
    expect((await call("GET", "/api/projects", { token })).data.projects).toHaveLength(1);
    const renamed = await call("PATCH", `/api/projects/${project.id}`, {
      token,
      json: { name: "Renamed" },
    });
    expect(renamed.data.project.name).toBe("Renamed");
    expect((await call("DELETE", `/api/projects/${project.id}`, { token })).status).toBe(204);
    expect((await call("GET", `/api/projects/${project.id}`, { token })).status).toBe(404);
  });

  test("other users cannot see a project", async () => {
    const a = await signUp();
    const b = await signUp();
    const project = await newProject(a.token);
    expect((await call("GET", `/api/projects/${project.id}`, { token: b.token })).status).toBe(404);
    expect(
      (
        await call("PUT", `/api/projects/${project.id}/timeline`, {
          token: b.token,
          json: { version: 1, timeline: project.timeline },
        })
      ).status,
    ).toBe(404);
  });

  test("malformed ids are 404, not 500", async () => {
    const { token } = await signUp();
    expect((await call("GET", "/api/projects/not-a-uuid", { token })).status).toBe(404);
    expect((await call("DELETE", "/api/projects/not-a-uuid", { token })).status).toBe(404);
  });

  test("timeline saves are versioned; stale writes get 409", async () => {
    const { token } = await signUp();
    const project = await newProject(token);
    const first = await call("PUT", `/api/projects/${project.id}/timeline`, {
      token,
      json: { version: 1, timeline: project.timeline },
    });
    expect(first.data.version).toBe(2);
    const stale = await call("PUT", `/api/projects/${project.id}/timeline`, {
      token,
      json: { version: 1, timeline: project.timeline },
    });
    expect(stale.status).toBe(409);
    expect(stale.data.error.details.version).toBe(2);
  });

  test("invalid timeline is rejected", async () => {
    const { token } = await signUp();
    const project = await newProject(token);
    const res = await call("PUT", `/api/projects/${project.id}/timeline`, {
      token,
      json: { version: 1, timeline: { tracks: [{ id: "x", kind: "bogus" }] } },
    });
    expect(res.status).toBe(400);
  });
});

describe("assets", () => {
  test("upload streams to storage, queues processing, serves ranges", async () => {
    const { token } = await signUp();
    const project = await newProject(token);
    const bytes = new Uint8Array(1000).map((_, i) => i % 256);
    const up = await call("POST", `/api/projects/${project.id}/assets`, {
      token,
      body: bytes,
      headers: { "content-type": "video/mp4", "x-file-name": encodeURIComponent("clip one.mp4") },
    });
    expect(up.status).toBe(201);
    expect(up.data.asset).toMatchObject({
      kind: "video",
      status: "processing",
      sizeBytes: 1000,
      originalName: "clip one.mp4",
    });
    const [job] = await sql`SELECT kind, payload FROM jobs`;
    expect(job?.kind).toBe("asset.process");

    const res = await app.request(`/api/assets/${up.data.asset.id}/file`, {
      headers: { authorization: `Bearer ${token}`, range: "bytes=10-19" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/1000");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);

    // Through the server wrapper: native file slice, exact length, marker headers stripped.
    const served = await withSendfile(app.fetch)(
      new Request(`http://x/api/assets/${up.data.asset.id}/file`, {
        headers: { authorization: `Bearer ${token}`, range: "bytes=990-" },
      }),
    );
    expect(served.status).toBe(206);
    expect(served.headers.get("content-length")).toBe("10");
    expect(served.headers.get("x-ams-sendfile")).toBeNull();
    expect((await served.arrayBuffer()).byteLength).toBe(10);
  });

  test("rejects unsupported types", async () => {
    const { token } = await signUp();
    const project = await newProject(token);
    const res = await call("POST", `/api/projects/${project.id}/assets`, {
      token,
      body: "hello",
      headers: { "content-type": "text/plain" },
    });
    expect(res.status).toBe(415);
  });
});

describe("speech and renders", () => {
  async function projectWithCues(token: string) {
    const project = await newProject(token);
    const timeline = emptyTimeline();
    const subs = timeline.tracks[2];
    if (subs?.kind !== "subtitle") throw new Error("expected subtitle track");
    subs.voice = { provider: "edge", voice: "en-US-AriaNeural", language: "en" };
    subs.cues = [
      { id: "c1", start: 0, end: 2, text: "Hello there", speak: true },
      { id: "c2", start: 3, end: 5, text: "Hello there", speak: true },
      { id: "c3", start: 6, end: 8, text: "Silent", speak: false },
    ];
    const saved = await call("PUT", `/api/projects/${project.id}/timeline`, {
      token,
      json: { version: 1, timeline },
    });
    expect(saved.status).toBe(200);
    return project;
  }

  test("identical lines are generated once and status is per cue", async () => {
    const { token } = await signUp();
    const project = await projectWithCues(token);
    const req = await call("POST", `/api/projects/${project.id}/speech`, { token, json: {} });
    expect(req.data).toEqual({ queued: 1, reused: 0 });
    // Asking again while pending does not duplicate jobs.
    await call("POST", `/api/projects/${project.id}/speech`, { token, json: {} });
    const [{ count }] =
      (await sql`SELECT count(*)::int AS count FROM jobs WHERE kind = 'speech.generate'`) as any;
    expect(count).toBe(1);

    const status = await call("GET", `/api/projects/${project.id}/speech`, { token });
    const byCue = Object.fromEntries(
      status.data.cues.map((c: { cueId: string; status: string }) => [c.cueId, c.status]),
    );
    expect(byCue).toEqual({ c1: "pending", c2: "pending", c3: "none" });

    // Worker finishes: both cues become ready and nothing is re-queued.
    const hash = status.data.cues[0].hash;
    await sql`UPDATE generations SET status = 'ready', duration = 1.4, storage_key = 'x.wav' WHERE hash = ${hash}`;
    const again = await call("POST", `/api/projects/${project.id}/speech`, { token, json: {} });
    expect(again.data).toEqual({ queued: 0, reused: 1 });
  });

  test("render refuses missing speech unless allowed", async () => {
    const { token } = await signUp();
    const project = await projectWithCues(token);
    const refused = await call("POST", `/api/projects/${project.id}/renders`, { token, json: {} });
    expect(refused.status).toBe(422);
    expect(refused.data.error.code).toBe("speech_not_ready");
    const ok = await call("POST", `/api/projects/${project.id}/renders`, {
      token,
      json: { allowMissingSpeech: true },
    });
    expect(ok.status).toBe(202);
    expect(ok.data.job.kind).toBe("render");
    const list = await call("GET", `/api/projects/${project.id}/renders`, { token });
    expect(list.data.renders).toHaveLength(1);
  });

  test("render refuses media that is not processed", async () => {
    const { token } = await signUp();
    const project = await newProject(token);
    const up = await call("POST", `/api/projects/${project.id}/assets`, {
      token,
      body: new Uint8Array(10),
      headers: { "content-type": "video/mp4" },
    });
    const timeline = emptyTimeline();
    const video = timeline.tracks[0];
    if (video?.kind !== "video") throw new Error("expected video track");
    video.clips = [
      {
        id: "v",
        assetId: up.data.asset.id,
        start: 0,
        in: 0,
        out: 1,
        fit: "contain",
        volume: 1,
        muted: false,
      },
    ];
    await call("PUT", `/api/projects/${project.id}/timeline`, {
      token,
      json: { version: 1, timeline },
    });
    const res = await call("POST", `/api/projects/${project.id}/renders`, { token, json: {} });
    expect(res.data.error.code).toBe("assets_not_ready");
  });

  test("jobs list, cancel, retry", async () => {
    const { token } = await signUp();
    const project = await projectWithCues(token);
    await call("POST", `/api/projects/${project.id}/speech`, { token, json: {} });
    const list = await call("GET", `/api/jobs?projectId=${project.id}&active=1`, { token });
    expect(list.data.jobs).toHaveLength(1);
    const id = list.data.jobs[0].id;
    expect((await call("POST", `/api/jobs/${id}/cancel`, { token })).data.status).toBe("canceled");
    expect((await call("POST", `/api/jobs/${id}/cancel`, { token })).status).toBe(409);
    expect((await call("POST", `/api/jobs/${id}/retry`, { token })).data.status).toBe("queued");
  });
});
