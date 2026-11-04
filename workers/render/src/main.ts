import { mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { resolve } from "node:path";
import type { VideoEncoder } from "@ams/core";
import { createDb, LocalStorage } from "@ams/db";
import { processAsset } from "./handlers/asset";
import { renderProject } from "./handlers/render";
import { Runner } from "./runner";

const env = process.env;
/** Repo root, so every service agrees on ./data no matter where it is started from. */
const ROOT = resolve(import.meta.dir, "../../..");
const databaseUrl = env.DATABASE_URL ?? "postgres://localhost/ai_media_studio";
const workDir = resolve(ROOT, env.WORK_DIR ?? "data/work");
await mkdir(workDir, { recursive: true });

const encoder = (env.RENDER_ENCODER ?? "libx264") as VideoEncoder;
if (!["libx264", "h264_videotoolbox", "h264_nvenc"].includes(encoder)) {
  throw new Error(
    `RENDER_ENCODER must be libx264, h264_videotoolbox or h264_nvenc, got ${encoder}`,
  );
}

const { db, sql } = createDb(databaseUrl, { max: 5 });
const runner = new Runner({
  db,
  sql,
  storage: new LocalStorage(resolve(ROOT, env.STORAGE_DIR ?? "data/storage")),
  config: {
    workDir,
    fontsDir: env.FONTS_DIR
      ? resolve(env.FONTS_DIR)
      : resolve(import.meta.dir, "../../../assets/fonts"),
    encoder,
  },
  handlers: { "asset.process": processAsset, render: renderProject },
  workerId: `render@${hostname()}:${process.pid}`,
  concurrency: Number(env.RENDER_CONCURRENCY ?? 2),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    console.log("stopping: finishing running jobs…");
    await runner.stop();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}

console.log(`render worker started (encoder ${encoder})`);
await runner.start();
