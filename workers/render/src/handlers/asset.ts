import { join } from "node:path";
import { AssetProcessPayload } from "@ams/core";
import { type AssetMeta, assets, keys } from "@ams/db";
import { eq } from "drizzle-orm";
import { computePeaks } from "../audio";
import { type JobContext, PermanentError } from "../context";
import { decodePcm, probe, runFfmpeg } from "../ffmpeg";

const PEAKS_SAMPLE_RATE = 8000;
const PEAKS_PER_SECOND = 50;
const PROXY_HEIGHT = 540;

/**
 * Makes an upload usable: reads its metadata, builds a small proxy for smooth
 * scrubbing and waveform peaks for the timeline. Marks the asset ready or failed.
 */
export async function processAsset(ctx: JobContext): Promise<Record<string, unknown>> {
  const { assetId } = AssetProcessPayload.parse(ctx.job.payload);
  const asset = await ctx.db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw new PermanentError("Asset no longer exists");
  const source = ctx.storage.path(asset.storageKey);

  try {
    const info = await probe(source).catch((err: Error) => {
      // An unreadable file stays unreadable: do not retry.
      throw new PermanentError(err.message);
    });
    if (asset.kind === "video" && !info.hasVideo)
      throw new PermanentError("File has no video stream");
    if (asset.kind === "audio" && !info.hasAudio)
      throw new PermanentError("File has no audio stream");
    const meta: AssetMeta = {
      duration: asset.kind === "image" ? undefined : info.duration,
      width: info.width,
      height: info.height,
      fps: info.fps,
      hasAudio: info.hasAudio,
      hasVideo: info.hasVideo,
      codec: info.codec,
    };
    ctx.progress(0.1);

    let peaksKey: string | null = null;
    if (info.hasAudio) {
      const pcm = await decodePcm(source, { sampleRate: PEAKS_SAMPLE_RATE, signal: ctx.signal });
      peaksKey = keys.assetPeaks(asset.ownerId, asset.id);
      await ctx.storage.write(
        peaksKey,
        JSON.stringify(computePeaks(pcm, PEAKS_SAMPLE_RATE, PEAKS_PER_SECOND)),
      );
    }
    ctx.progress(0.3);

    let proxyKey: string | null = null;
    if (asset.kind === "video" && info.duration) {
      // Keyframe every second so the browser can seek anywhere instantly.
      const out = join(ctx.config.workDir, `${asset.id}-proxy.mp4`);
      const height = Math.min(PROXY_HEIGHT, info.height ?? PROXY_HEIGHT);
      await runFfmpeg(
        [
          "-hide_banner",
          "-nostats",
          "-y",
          "-progress",
          "pipe:1",
          "-i",
          source,
          "-vf",
          `scale=-2:${height - (height % 2)}`,
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "28",
          "-g",
          "30",
          "-pix_fmt",
          "yuv420p",
          ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "96k", "-ac", "2"] : ["-an"]),
          "-movflags",
          "+faststart",
          out,
        ],
        {
          duration: info.duration,
          signal: ctx.signal,
          onProgress: (p) => ctx.progress(0.3 + p * 0.7),
        },
      );
      proxyKey = keys.assetProxy(asset.ownerId, asset.id);
      await ctx.storage.adopt(proxyKey, out);
    }

    await ctx.db
      .update(assets)
      .set({ status: "ready", meta, proxyKey, peaksKey, error: null })
      .where(eq(assets.id, asset.id));
    return { meta };
  } catch (err) {
    if (err instanceof PermanentError || ctx.job.attempts >= ctx.job.maxAttempts) {
      await ctx.db
        .update(assets)
        .set({ status: "failed", error: err instanceof Error ? err.message : String(err) })
        .where(eq(assets.id, asset.id));
    }
    throw err;
  }
}
