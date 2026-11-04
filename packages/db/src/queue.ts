import { JOB_PAYLOADS, JOB_QUEUES, type JobKind, type JobPayload, type JobStatus } from "@ams/core";
import type { Sql } from "./client";
import type { Job } from "./schema";

/**
 * A Postgres-backed job queue. Claims use FOR UPDATE SKIP LOCKED, so any number of
 * workers can poll safely. A trigger (see migrations) publishes every change on the
 * `job_events` channel; the API relays those to browsers.
 *
 * The Python worker runs the same SQL: workers/media/src/media_worker/queue.py.
 */

export const HEARTBEAT_STALE_SECONDS = 90;

type Row = Record<string, unknown>;

// The connection is shared with drizzle, which leaves timestamps as strings on raw queries.
const date = (v: unknown): Date => (v instanceof Date ? v : new Date(v as string));
const maybeDate = (v: unknown): Date | null => (v == null ? null : date(v));
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as Record<string, unknown>;

function toJob(row: Row): Job {
  return {
    id: row.id as string,
    kind: row.kind as JobKind,
    queue: row.queue as Job["queue"],
    status: row.status as JobStatus,
    priority: row.priority as number,
    payload: json(row.payload),
    result: row.result == null ? null : json(row.result),
    error: (row.error as string | null) ?? null,
    progress: row.progress as number,
    attempts: row.attempts as number,
    maxAttempts: row.max_attempts as number,
    runAfter: date(row.run_after),
    lockedBy: (row.locked_by as string | null) ?? null,
    heartbeatAt: maybeDate(row.heartbeat_at),
    userId: (row.user_id as string | null) ?? null,
    projectId: (row.project_id as string | null) ?? null,
    dedupeKey: (row.dedupe_key as string | null) ?? null,
    startedAt: maybeDate(row.started_at),
    finishedAt: maybeDate(row.finished_at),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

export interface EnqueueOptions {
  userId?: string | null;
  projectId?: string | null;
  priority?: number;
  maxAttempts?: number;
  dedupeKey?: string;
}

/**
 * Adds a job. With a dedupeKey, an identical active job is returned instead of a
 * new one, so double-clicks and concurrent requests never duplicate work.
 */
export async function enqueue<K extends JobKind>(
  sql: Sql,
  kind: K,
  payload: JobPayload<K>,
  opts: EnqueueOptions = {},
): Promise<Job> {
  const parsed = JOB_PAYLOADS[kind].parse(payload);
  const rows = await sql`
    INSERT INTO jobs (kind, queue, payload, priority, max_attempts, user_id, project_id, dedupe_key)
    VALUES (${kind}, ${JOB_QUEUES[kind]}, ${JSON.stringify(parsed)}::jsonb, ${opts.priority ?? 0},
            ${opts.maxAttempts ?? 3}, ${opts.userId ?? null}, ${opts.projectId ?? null}, ${opts.dedupeKey ?? null})
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running', 'cancel_requested')
    DO NOTHING
    RETURNING *`;
  if (rows[0]) return toJob(rows[0]);
  const existing = await sql`
    SELECT * FROM jobs WHERE dedupe_key = ${opts.dedupeKey ?? null}
      AND status IN ('queued', 'running', 'cancel_requested') LIMIT 1`;
  if (!existing[0]) throw new Error("enqueue conflict without an active job");
  return toJob(existing[0]);
}

/** Claims the next runnable job, honouring each user's concurrency limit. */
export async function claim(
  sql: Sql,
  queue: "cpu" | "media",
  kinds: readonly JobKind[],
  workerId: string,
): Promise<Job | null> {
  const rows = await sql`
    UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = ${workerId},
      started_at = COALESCE(started_at, now()), heartbeat_at = now(), updated_at = now()
    WHERE id = (
      SELECT j.id FROM jobs j
      LEFT JOIN users u ON u.id = j.user_id
      WHERE j.status = 'queued' AND j.queue = ${queue} AND j.kind = ANY(${kinds as string[]}::text[])
        AND j.run_after <= now()
        AND (j.user_id IS NULL OR
             (SELECT count(*) FROM jobs r WHERE r.user_id = j.user_id AND r.status = 'running') < u.max_concurrent_jobs)
      ORDER BY j.priority DESC, j.created_at
      FOR UPDATE OF j SKIP LOCKED
      LIMIT 1)
    RETURNING *`;
  return rows[0] ? toJob(rows[0]) : null;
}

/** Records liveness and progress. Returns false when the job was asked to cancel. */
export async function heartbeat(sql: Sql, id: string, progress?: number): Promise<boolean> {
  const rows = await sql`
    UPDATE jobs SET heartbeat_at = now(), updated_at = now(),
      progress = COALESCE(${progress ?? null}::real, progress)
    WHERE id = ${id} RETURNING status`;
  return rows[0]?.status === "running";
}

export async function complete(sql: Sql, id: string, result: Record<string, unknown> = {}) {
  await sql`
    UPDATE jobs SET status = 'succeeded', progress = 1, result = ${JSON.stringify(result)}::jsonb,
      error = NULL, finished_at = now(), updated_at = now(), locked_by = NULL
    WHERE id = ${id}`;
}

export async function markCanceled(sql: Sql, id: string) {
  await sql`
    UPDATE jobs SET status = 'canceled', finished_at = now(), updated_at = now(), locked_by = NULL
    WHERE id = ${id}`;
}

/**
 * Fails the attempt. Retryable errors go back to the queue with exponential
 * backoff until max_attempts; the rest fail for good.
 */
export async function fail(
  sql: Sql,
  id: string,
  error: string,
  retryable = true,
): Promise<JobStatus> {
  const rows = await sql`
    UPDATE jobs SET
      status = CASE WHEN ${retryable}::boolean AND attempts < max_attempts THEN 'queued' ELSE 'failed' END,
      run_after = now() + make_interval(secs => 5 * power(2, attempts)),
      error = ${error.slice(0, 4000)}, updated_at = now(), locked_by = NULL,
      finished_at = CASE WHEN ${retryable}::boolean AND attempts < max_attempts THEN NULL ELSE now() END
    WHERE id = ${id} RETURNING status`;
  return rows[0]?.status as JobStatus;
}

/** Queued jobs cancel at once; running ones are flagged and stop at their next heartbeat. */
export async function requestCancel(sql: Sql, id: string): Promise<JobStatus | null> {
  const rows = await sql`
    UPDATE jobs SET
      status = CASE WHEN status = 'queued' THEN 'canceled' ELSE 'cancel_requested' END,
      finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
      updated_at = now()
    WHERE id = ${id} AND status IN ('queued', 'running')
    RETURNING status`;
  return (rows[0]?.status as JobStatus | undefined) ?? null;
}

export async function retry(sql: Sql, id: string): Promise<boolean> {
  const rows = await sql`
    UPDATE jobs SET status = 'queued', attempts = 0, error = NULL, progress = 0,
      run_after = now(), finished_at = NULL, updated_at = now()
    WHERE id = ${id} AND status IN ('failed', 'canceled')
    RETURNING id`;
  return rows.length > 0;
}

/** Requeues jobs whose worker died mid-run (no heartbeat). */
export async function reapStale(sql: Sql): Promise<number> {
  const rows = await sql`
    UPDATE jobs SET
      status = CASE
        WHEN status = 'cancel_requested' THEN 'canceled'
        WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
      error = COALESCE(error, 'worker stopped responding'),
      locked_by = NULL, updated_at = now(),
      finished_at = CASE WHEN status = 'cancel_requested' OR attempts >= max_attempts THEN now() ELSE NULL END
    WHERE status IN ('running', 'cancel_requested')
      AND heartbeat_at < now() - make_interval(secs => ${HEARTBEAT_STALE_SECONDS})
    RETURNING id`;
  return rows.length;
}

export { toJob };
