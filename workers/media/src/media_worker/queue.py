"""Mirror of packages/db/src/queue.ts. Keep the SQL identical: both sides share one jobs table."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from psycopg import AsyncConnection
from psycopg.rows import dict_row

HEARTBEAT_STALE_SECONDS = 90


@dataclass
class Job:
    id: str
    kind: str
    payload: dict[str, Any]
    attempts: int
    max_attempts: int
    user_id: str | None
    project_id: str | None


def _job(row: dict[str, Any]) -> Job:
    payload = row["payload"]
    return Job(
        id=str(row["id"]),
        kind=row["kind"],
        payload=json.loads(payload) if isinstance(payload, str) else payload,
        attempts=row["attempts"],
        max_attempts=row["max_attempts"],
        user_id=str(row["user_id"]) if row["user_id"] else None,
        project_id=str(row["project_id"]) if row["project_id"] else None,
    )


async def claim(conn: AsyncConnection, kinds: list[str], worker_id: str) -> Job | None:
    async with conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """
            UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = %(w)s,
              started_at = COALESCE(started_at, now()), heartbeat_at = now(), updated_at = now()
            WHERE id = (
              SELECT j.id FROM jobs j
              LEFT JOIN users u ON u.id = j.user_id
              WHERE j.status = 'queued' AND j.queue = 'media' AND j.kind = ANY(%(kinds)s)
                AND j.run_after <= now()
                AND (j.user_id IS NULL OR
                     (SELECT count(*) FROM jobs r WHERE r.user_id = j.user_id AND r.status = 'running')
                       < u.max_concurrent_jobs)
              ORDER BY j.priority DESC, j.created_at
              FOR UPDATE OF j SKIP LOCKED
              LIMIT 1)
            RETURNING *
            """,
            {"w": worker_id, "kinds": kinds},
        )
        row = await cur.fetchone()
    return _job(row) if row else None


async def heartbeat(conn: AsyncConnection, job_id: str, progress: float | None) -> bool:
    """Returns False when the job was asked to cancel."""
    cur = await conn.execute(
        """UPDATE jobs SET heartbeat_at = now(), updated_at = now(),
             progress = COALESCE(%s::real, progress)
           WHERE id = %s RETURNING status""",
        (progress, job_id),
    )
    row = await cur.fetchone()
    return bool(row and row[0] == "running")


async def complete(conn: AsyncConnection, job_id: str, result: dict[str, Any]) -> None:
    await conn.execute(
        """UPDATE jobs SET status = 'succeeded', progress = 1, result = %s::jsonb, error = NULL,
             finished_at = now(), updated_at = now(), locked_by = NULL
           WHERE id = %s""",
        (json.dumps(result), job_id),
    )


async def mark_canceled(conn: AsyncConnection, job_id: str) -> None:
    await conn.execute(
        """UPDATE jobs SET status = 'canceled', finished_at = now(), updated_at = now(), locked_by = NULL
           WHERE id = %s""",
        (job_id,),
    )


async def fail(conn: AsyncConnection, job_id: str, error: str, retryable: bool = True) -> str:
    cur = await conn.execute(
        """
        UPDATE jobs SET
          status = CASE WHEN %(r)s AND attempts < max_attempts THEN 'queued' ELSE 'failed' END,
          run_after = now() + make_interval(secs => 5 * power(2, attempts)),
          error = %(e)s, updated_at = now(), locked_by = NULL,
          finished_at = CASE WHEN %(r)s AND attempts < max_attempts THEN NULL ELSE now() END
        WHERE id = %(id)s RETURNING status
        """,
        {"r": retryable, "e": error[:4000], "id": job_id},
    )
    row = await cur.fetchone()
    return row[0] if row else "failed"


async def reap_stale(conn: AsyncConnection) -> int:
    cur = await conn.execute(
        """
        UPDATE jobs SET
          status = CASE
            WHEN status = 'cancel_requested' THEN 'canceled'
            WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
          error = COALESCE(error, 'worker stopped responding'),
          locked_by = NULL, updated_at = now(),
          finished_at = CASE WHEN status = 'cancel_requested' OR attempts >= max_attempts
                             THEN now() ELSE NULL END
        WHERE status IN ('running', 'cancel_requested')
          AND heartbeat_at < now() - make_interval(secs => %s)
        RETURNING id
        """,
        (HEARTBEAT_STALE_SECONDS,),
    )
    return len(await cur.fetchall())
