import type { VideoEncoder } from "@ams/core";
import type { Db, Job, Sql, Storage } from "@ams/db";

export interface WorkerConfig {
  workDir: string;
  fontsDir: string | undefined;
  encoder: VideoEncoder;
}

export interface JobContext {
  job: Job;
  db: Db;
  sql: Sql;
  storage: Storage;
  config: WorkerConfig;
  /** Aborted when the job is canceled. */
  signal: AbortSignal;
  /** Reports progress 0–1. Cheap to call often: it is throttled. */
  progress: (fraction: number) => void;
}

/** A failure that retrying cannot fix (bad input, missing data). */
export class PermanentError extends Error {}
