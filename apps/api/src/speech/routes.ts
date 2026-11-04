import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../deps";
import { body, fileResponse, notFound } from "../http";
import { getOwnedProject } from "../projects/service";
import { getGeneration, requestSpeech, speechStatus } from "./service";

export const projectSpeechRoutes = new Hono<AppEnv>()
  .get("/:id/speech", async (c) => {
    const project = await getOwnedProject(c.var.deps.db, c.var.user.id, c.req.param("id"));
    return c.json({ cues: await speechStatus(c.var.deps.db, project.timeline) });
  })
  .post("/:id/speech", async (c) => {
    const { db, sql } = c.var.deps;
    const input = await body(
      c,
      z.object({
        cueIds: z.array(z.string()).max(10_000).optional(),
        force: z.boolean().default(false),
      }),
    );
    const project = await getOwnedProject(db, c.var.user.id, c.req.param("id"));
    const result = await requestSpeech(db, sql, {
      timeline: project.timeline,
      userId: c.var.user.id,
      projectId: project.id,
      cueIds: input.cueIds,
      force: input.force,
    });
    return c.json(result, 202);
  });

export const generationRoutes = new Hono<AppEnv>().get("/:hash/audio", async (c) => {
  const gen = await getGeneration(c.var.deps.db, c.req.param("hash"));
  if (!gen?.storageKey || gen.status !== "ready") throw notFound("Audio");
  const res = fileResponse(c.var.deps.storage.file(gen.storageKey), c.req.raw, {
    type: "audio/wav",
  });
  // Content-addressed: the bytes behind a hash never change.
  res.headers.set("cache-control", "private, max-age=31536000, immutable");
  return res;
});
