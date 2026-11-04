import { ASPECT_PRESETS, TimelineSchema } from "@ams/core";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../deps";
import { body } from "../http";
import {
  createProject,
  deleteProject,
  getOwnedProject,
  listProjects,
  renameProject,
  saveTimeline,
} from "./service";

const aspect = z.enum(Object.keys(ASPECT_PRESETS) as [keyof typeof ASPECT_PRESETS]);

export const projectRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json({ projects: await listProjects(c.var.deps.db, c.var.user.id) }))
  .post("/", async (c) => {
    const input = await body(
      c,
      z.object({
        name: z.string().trim().min(1).max(200),
        kind: z.enum(["editor", "studio", "shorts"]).default("editor"),
        aspect: aspect.default("16:9"),
      }),
    );
    return c.json({ project: await createProject(c.var.deps.db, c.var.user.id, input) }, 201);
  })
  .get("/:id", async (c) => {
    const project = await getOwnedProject(c.var.deps.db, c.var.user.id, c.req.param("id"));
    return c.json({ project });
  })
  .patch("/:id", async (c) => {
    const input = await body(c, z.object({ name: z.string().trim().min(1).max(200) }));
    const project = await renameProject(
      c.var.deps.db,
      c.var.user.id,
      c.req.param("id"),
      input.name,
    );
    return c.json({ project });
  })
  .delete("/:id", async (c) => {
    await deleteProject(c.var.deps.db, c.var.user.id, c.req.param("id"));
    return c.body(null, 204);
  })
  .put("/:id/timeline", async (c) => {
    const input = await body(
      c,
      z.object({ version: z.number().int().min(1), timeline: TimelineSchema }),
    );
    const saved = await saveTimeline(
      c.var.deps.db,
      c.var.user.id,
      c.req.param("id"),
      input.version,
      input.timeline,
    );
    return c.json(saved);
  });
