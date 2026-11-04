import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  atempoChain,
  buildAss,
  buildRenderPlan,
  RenderPayload,
  type ResolvedAsset,
  renderArgs,
  speechHash,
  speechPlacements,
  speechRequestForCue,
  subtitleTracks,
  timelineDuration,
} from "@ams/core";
import { assets, generations, keys, renders } from "@ams/db";
import { and, eq, inArray } from "drizzle-orm";
import { type MixClip, mixInBlocks, toPcm16, wavHeader } from "../audio";
import { type JobContext, PermanentError } from "../context";
import { decodePcm, runFfmpeg } from "../ffmpeg";

const SPEECH_RATE = 48_000;

/**
 * Renders a frozen timeline snapshot to MP4:
 *   1. resolve assets the owner holds
 *   2. mix every spoken cue into one speech stem (bounded memory, fitted tempo)
 *   3. write one ASS file per burned subtitle track
 *   4. run the single ffmpeg graph from @ams/core
 */
export async function renderProject(ctx: JobContext): Promise<Record<string, unknown>> {
  const { renderId, preview } = RenderPayload.parse(ctx.job.payload);
  const render = await ctx.db.query.renders.findFirst({ where: eq(renders.id, renderId) });
  if (!render) throw new PermanentError("Render was deleted");
  await ctx.db
    .update(renders)
    .set({ status: "running", error: null })
    .where(eq(renders.id, renderId));

  const dir = join(ctx.config.workDir, `render-${renderId}`);
  await mkdir(dir, { recursive: true });
  try {
    const timeline = render.timeline;
    const duration = Math.max(0.1, timelineDuration(timeline));

    // 1. Assets.
    const ids = new Set<string>();
    for (const t of timeline.tracks)
      if (t.kind !== "subtitle") for (const c of t.clips) ids.add(c.assetId);
    const rows = ids.size
      ? await ctx.db
          .select()
          .from(assets)
          .where(and(inArray(assets.id, [...ids]), eq(assets.ownerId, render.ownerId)))
      : [];
    const resolved: Record<string, ResolvedAsset> = {};
    for (const row of rows) {
      if (row.status !== "ready")
        throw new PermanentError(`Media "${row.originalName}" is not ready`);
      resolved[row.id] = {
        path: ctx.storage.path(row.storageKey),
        kind: row.kind,
        hasAudio: Boolean(row.meta.hasAudio),
      };
    }
    const missing = [...ids].filter((id) => !resolved[id]);
    if (missing.length) throw new PermanentError(`Missing media: ${missing.join(", ")}`);

    // 2. Speech stem.
    const clips: MixClip[] = [];
    for (const track of subtitleTracks(timeline)) {
      const hashes = new Map<string, string>();
      for (const cue of track.cues) {
        const req = speechRequestForCue(track, cue);
        if (req) hashes.set(cue.id, await speechHash(req));
      }
      if (hashes.size === 0) continue;
      const gens = await ctx.db
        .select()
        .from(generations)
        .where(
          and(
            inArray(generations.hash, [...new Set(hashes.values())]),
            eq(generations.status, "ready"),
          ),
        );
      const genMap = new Map(
        gens
          .filter((g) => g.storageKey && g.duration)
          .map((g) => [
            g.hash,
            { path: ctx.storage.path(g.storageKey as string), duration: g.duration as number },
          ]),
      );
      for (const p of speechPlacements(track, hashes, genMap)) {
        const fitted = (genMap.get(p.hash)?.duration ?? 0) / p.speed;
        clips.push({
          offset: Math.round(p.start * SPEECH_RATE),
          length: Math.ceil(fitted * SPEECH_RATE),
          volume: p.volume,
          load: () =>
            decodePcm(p.path, {
              sampleRate: SPEECH_RATE,
              filters: atempoChain(p.speed),
              signal: ctx.signal,
            }),
        });
      }
    }
    let speechStem: { path: string; volume: number } | undefined;
    if (clips.length) {
      const path = join(dir, "speech.wav");
      const total = Math.ceil(duration * SPEECH_RATE);
      const writer = Bun.file(path).writer();
      writer.write(wavHeader(total, SPEECH_RATE));
      await mixInBlocks(clips, total, SPEECH_RATE * 10, (block) => {
        writer.write(toPcm16(block));
      });
      await writer.end();
      speechStem = { path, volume: 1 };
    }
    ctx.progress(0.1);

    // 3. Subtitles.
    const assFiles: string[] = [];
    for (const [i, track] of subtitleTracks(timeline).entries()) {
      if (!track.burn || track.muted || track.cues.length === 0) continue;
      const file = join(dir, `subs-${i}.ass`);
      await Bun.write(file, buildAss(track.cues, track.style, timeline.canvas));
      assFiles.push(file);
    }

    // 4. Render.
    const output = join(dir, "out.mp4");
    const plan = buildRenderPlan({
      timeline,
      assets: resolved,
      speechStem,
      assFiles,
      fontsDir: ctx.config.fontsDir,
      output,
      encoder: ctx.config.encoder,
      maxHeight: preview ? 540 : undefined,
    });
    const graphFile = join(dir, "graph.txt");
    await Bun.write(graphFile, plan.filterGraph);
    await runFfmpeg(renderArgs(plan, { graphFile }), {
      duration: plan.duration,
      signal: ctx.signal,
      onProgress: (p) => ctx.progress(0.1 + p * 0.9),
    });

    const storageKey = keys.render(render.ownerId, render.projectId, render.id);
    const sizeBytes = await ctx.storage.adopt(storageKey, output);
    await ctx.db
      .update(renders)
      .set({ status: "ready", storageKey, sizeBytes, error: null })
      .where(eq(renders.id, renderId));
    return { renderId, sizeBytes, duration: plan.duration, speechClips: clips.length };
  } catch (err) {
    const final =
      err instanceof PermanentError ||
      ctx.job.attempts >= ctx.job.maxAttempts ||
      ctx.signal.aborted;
    if (final) {
      await ctx.db
        .update(renders)
        .set({
          status: ctx.signal.aborted ? "canceled" : "failed",
          error: err instanceof Error ? err.message : String(err),
        })
        .where(eq(renders.id, renderId));
    }
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
