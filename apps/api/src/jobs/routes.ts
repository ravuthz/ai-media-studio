import { ACTIVE_JOB_STATUSES } from "@ams/core";
import { assets, jobs, queue } from "@ams/db";
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../deps";
import { ApiError, body, notFound } from "../http";
import { getOwnedProject, isUuid } from "../projects/service";

const publicJob = {
  id: jobs.id,
  kind: jobs.kind,
  status: jobs.status,
  progress: jobs.progress,
  error: jobs.error,
  result: jobs.result,
  attempts: jobs.attempts,
  projectId: jobs.projectId,
  createdAt: jobs.createdAt,
  startedAt: jobs.startedAt,
  finishedAt: jobs.finishedAt,
};

async function ownedJob(c: { var: AppEnv["Variables"] }, id: string) {
  if (!isUuid(id)) throw notFound("Job");
  const [row] = await c.var.deps.db
    .select(publicJob)
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.userId, c.var.user.id)));
  if (!row) throw notFound("Job");
  return row;
}

export const jobRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const projectId = c.req.query("projectId");
    const filters: SQL[] = [eq(jobs.userId, c.var.user.id)];
    if (projectId) {
      if (!isUuid(projectId)) throw notFound("Project");
      filters.push(eq(jobs.projectId, projectId));
    }
    if (c.req.query("active")) filters.push(inArray(jobs.status, [...ACTIVE_JOB_STATUSES]));
    const rows = await c.var.deps.db
      .select(publicJob)
      .from(jobs)
      .where(and(...filters))
      .orderBy(desc(jobs.createdAt))
      .limit(100);
    return c.json({ jobs: rows });
  })
  .get("/:id", async (c) => c.json({ job: await ownedJob(c, c.req.param("id")) }))
  .post("/:id/cancel", async (c) => {
    const job = await ownedJob(c, c.req.param("id"));
    const status = await queue.requestCancel(c.var.deps.sql, job.id);
    if (!status) throw new ApiError(409, "not_cancelable", "Job already finished");
    return c.json({ status });
  })
  .post("/:id/retry", async (c) => {
    const job = await ownedJob(c, c.req.param("id"));
    if (!(await queue.retry(c.var.deps.sql, job.id))) {
      throw new ApiError(409, "not_retryable", "Only failed or canceled jobs can be retried");
    }
    return c.json({ status: "queued" });
  });

/** Speech-to-text: the job's result holds cues the client merges into the timeline. */
export const projectTranscribeRoutes = new Hono<AppEnv>().post("/:id/transcribe", async (c) => {
  const { db, sql } = c.var.deps;
  const input = await body(
    c,
    z.object({
      assetId: z.string().uuid(),
      language: z.string().max(10).optional(),
      model: z.enum(["tiny", "base", "small", "medium", "large-v3"]).default("base"),
    }),
  );
  const project = await getOwnedProject(db, c.var.user.id, c.req.param("id"));
  const asset = await db.query.assets.findFirst({
    where: and(eq(assets.id, input.assetId), eq(assets.ownerId, c.var.user.id)),
  });
  if (!asset || asset.kind === "image") throw notFound("Audio or video asset");
  const job = await queue.enqueue(
    sql,
    "stt.transcribe",
    { assetId: asset.id, projectId: project.id, language: input.language, model: input.model },
    {
      userId: c.var.user.id,
      projectId: project.id,
      dedupeKey: `stt:${asset.id}:${input.language ?? "auto"}`,
    },
  );
  return c.json({ job }, 202);
});
