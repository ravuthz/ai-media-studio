import { mkdir } from "node:fs/promises";
import type { JobKind } from "@ams/core";
import { type Db, type Job, queue, type Sql, type Storage } from "@ams/db";
import { type JobContext, PermanentError, type WorkerConfig } from "./context";
import { CanceledError, FfmpegError } from "./ffmpeg";

export type Handler = (ctx: JobContext) => Promise<Record<string, unknown>>;

interface RunnerOptions {
  db: Db;
  sql: Sql;
  storage: Storage;
  config: WorkerConfig;
  handlers: Partial<Record<JobKind, Handler>>;
  workerId: string;
  concurrency: number;
  pollMs?: number;
  heartbeatMs?: number;
}

/**
 * Claims jobs, runs them with a heartbeat, and records the outcome. Polls only
 * when idle; a NOTIFY on `job_events` wakes it immediately when work arrives.
 */
export class Runner {
  private running = 0;
  private stopped = false;
  private wake: (() => void) | null = null;
  private unlisten: (() => Promise<void>) | null = null;

  constructor(private readonly opts: RunnerOptions) {}

  async start() {
    const sub = await this.opts.sql.listen("job_events", (payload) => {
      if (payload.includes('"status" : "queued"') || payload.includes('"status":"queued"'))
        this.wake?.();
    });
    this.unlisten = () => sub.unlisten();
    const reaper = setInterval(() => void queue.reapStale(this.opts.sql).catch(() => {}), 30_000);
    while (!this.stopped) {
      if (this.running >= this.opts.concurrency) {
        await this.sleep();
        continue;
      }
      const job = await queue
        .claim(
          this.opts.sql,
          "cpu",
          Object.keys(this.opts.handlers) as JobKind[],
          this.opts.workerId,
        )
        .catch((err) => {
          console.error("claim failed", err);
          return null;
        });
      if (!job) {
        await this.sleep();
        continue;
      }
      this.running++;
      void this.execute(job).finally(() => {
        this.running--;
        this.wake?.();
      });
    }
    clearInterval(reaper);
  }

  async stop() {
    this.stopped = true;
    this.wake?.();
    await this.unlisten?.();
    while (this.running > 0) await Bun.sleep(100);
  }

  private sleep() {
    return Promise.race([
      new Promise<void>((r) => (this.wake = r)),
      Bun.sleep(this.opts.pollMs ?? 5000),
    ]).then(() => {
      this.wake = null;
    });
  }

  async execute(job: Job) {
    const { sql, db, storage, config } = this.opts;
    const handler = this.opts.handlers[job.kind];
    const controller = new AbortController();
    let progress = job.progress;
    let reported = progress;

    const beat = setInterval(async () => {
      const value = progress - reported >= 0.01 || progress === 1 ? progress : undefined;
      if (value !== undefined) reported = value;
      const alive = await queue.heartbeat(sql, job.id, value).catch(() => true);
      if (!alive) controller.abort();
    }, this.opts.heartbeatMs ?? 1000);

    const started = performance.now();
    try {
      await mkdir(config.workDir, { recursive: true });
      if (!handler) throw new PermanentError(`No handler for ${job.kind}`);
      const result = await handler({
        job,
        db,
        sql,
        storage,
        config,
        signal: controller.signal,
        progress: (p) => {
          progress = Math.max(progress, Math.min(1, p));
        },
      });
      clearInterval(beat);
      await queue.complete(sql, job.id, { ...result, ms: Math.round(performance.now() - started) });
      console.log(`✓ ${job.kind} ${job.id} in ${Math.round(performance.now() - started)}ms`);
    } catch (err) {
      clearInterval(beat);
      if (err instanceof CanceledError || controller.signal.aborted) {
        await queue.markCanceled(sql, job.id);
        console.log(`⊘ ${job.kind} ${job.id} canceled`);
        return;
      }
      const message =
        err instanceof FfmpegError
          ? `${err.message}\n${err.stderrTail}`
          : err instanceof Error
            ? err.message
            : String(err);
      const status = await queue.fail(sql, job.id, message, !(err instanceof PermanentError));
      console.error(`✗ ${job.kind} ${job.id} (${status}): ${message}`);
    }
  }
}
