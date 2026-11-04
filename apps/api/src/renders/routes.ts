import type { Timeline } from "@ams/core";
import { assets, type Db, queue, renders } from "@ams/db";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../deps";
import { ApiError, body, fileResponse, notFound } from "../http";
import { getOwnedProject, isUuid } from "../projects/service";
import { speechStatus } from "../speech/service";

function assetIds(timeline: Timeline): string[] {
  const ids = new Set<string>();
  for (const t of timeline.tracks)
    if (t.kind !== "subtitle") for (const clip of t.clips) ids.add(clip.assetId);
  return [...ids];
}

/** Everything a render needs must exist, belong to the user and be processed. */
async function checkRenderable(db: Db, userId: string, timeline: Timeline) {
  const ids = assetIds(timeline);
  if (ids.some((id) => !isUuid(id)))
    throw new ApiError(422, "invalid_asset", "Timeline references an invalid asset");
  const rows = ids.length
    ? await db
        .select({ id: assets.id, status: assets.status })
        .from(assets)
        .where(and(inArray(assets.id, ids), eq(assets.ownerId, userId)))
    : [];
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  if (missing.length)
    throw new ApiError(422, "missing_assets", "Timeline references missing media", { missing });
  const notReady = rows.filter((r) => r.status !== "ready").map((r) => r.id);
  if (notReady.length)
    throw new ApiError(422, "assets_not_ready", "Some media is still processing", { notReady });

  const speech = await speechStatus(db, timeline);
  const pending = speech.filter(
    (s) => s.status === "missing" || s.status === "pending" || s.status === "failed",
  );
  return { missingSpeech: pending.map((s) => s.cueId) };
}

export const projectRenderRoutes = new Hono<AppEnv>()
  .get("/:id/renders", async (c) => {
    const { db } = c.var.deps;
    const project = await getOwnedProject(db, c.var.user.id, c.req.param("id"));
    const rows = await db
      .select({
        id: renders.id,
        status: renders.status,
        preview: renders.preview,
        sizeBytes: renders.sizeBytes,
        error: renders.error,
        projectVersion: renders.projectVersion,
        createdAt: renders.createdAt,
        updatedAt: renders.updatedAt,
      })
      .from(renders)
      .where(eq(renders.projectId, project.id))
      .orderBy(desc(renders.createdAt))
      .limit(50);
    return c.json({ renders: rows });
  })
  .post("/:id/renders", async (c) => {
    const { db, sql } = c.var.deps;
    const input = await body(
      c,
      z.object({
        preview: z.boolean().default(false),
        allowMissingSpeech: z.boolean().default(false),
      }),
    );
    const project = await getOwnedProject(db, c.var.user.id, c.req.param("id"));
    const { missingSpeech } = await checkRenderable(db, c.var.user.id, project.timeline);
    if (missingSpeech.length && !input.allowMissingSpeech) {
      throw new ApiError(422, "speech_not_ready", "Some cues have no generated speech yet", {
        cueIds: missingSpeech,
      });
    }
    const [render] = await db
      .insert(renders)
      .values({
        projectId: project.id,
        ownerId: c.var.user.id,
        timeline: project.timeline,
        projectVersion: project.version,
        preview: input.preview,
      })
      .returning();
    if (!render) throw new Error("insert returned nothing");
    const job = await queue.enqueue(
      sql,
      "render",
      { renderId: render.id, projectId: project.id, preview: input.preview },
      { userId: c.var.user.id, projectId: project.id, maxAttempts: 2 },
    );
    return c.json({ render, job }, 202);
  });

export const renderRoutes = new Hono<AppEnv>()
  .get("/:id/file", async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) throw notFound("Render");
    const row = await c.var.deps.db.query.renders.findFirst({
      where: and(eq(renders.id, id), eq(renders.ownerId, c.var.user.id)),
    });
    if (!row?.storageKey || row.status !== "ready") throw notFound("Render");
    const download = c.req.query("download") ? `render-${row.id.slice(0, 8)}.mp4` : undefined;
    return fileResponse(c.var.deps.storage.file(row.storageKey), c.req.raw, {
      type: "video/mp4",
      download,
    });
  })
  .delete("/:id", async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) throw notFound("Render");
    const { db, storage, sql } = c.var.deps;
    const row = await db.query.renders.findFirst({
      where: and(eq(renders.id, id), eq(renders.ownerId, c.var.user.id)),
    });
    if (!row) throw notFound("Render");
    // Stop a render still in flight before removing it.
    const active = await sql`
      SELECT id FROM jobs WHERE kind = 'render' AND status IN ('queued', 'running')
        AND project_id = ${row.projectId} AND payload->>'renderId' = ${row.id}`;
    for (const j of active) await queue.requestCancel(sql, j.id as string);
    await db.delete(renders).where(eq(renders.id, row.id));
    if (row.storageKey) await storage.delete(row.storageKey);
    return c.body(null, 204);
  });
