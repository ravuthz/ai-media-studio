import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { assetRoutes, projectAssetRoutes } from "./assets/routes";
import { authRoutes, requireUser } from "./auth/routes";
import type { AppEnv, Deps } from "./deps";
import { eventRoutes } from "./events/routes";
import { errorResponse, notFound } from "./http";
import { jobRoutes, projectTranscribeRoutes } from "./jobs/routes";
import { projectRoutes } from "./projects/routes";
import { isUuid } from "./projects/service";
import { projectRenderRoutes, renderRoutes } from "./renders/routes";
import { generationRoutes, projectSpeechRoutes } from "./speech/routes";
import { voiceRoutes } from "./voices/routes";

const projectId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = c.req.param("id");
  if (id !== undefined && !isUuid(id)) throw notFound("Project");
  await next();
};

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();
  app.onError(errorResponse);
  app.use("*", secureHeaders({ crossOriginResourcePolicy: false }));
  app.use(
    "/api/*",
    cors({
      origin: deps.env.CORS_ORIGINS.split(",").map((s) => s.trim()),
      credentials: true,
      exposeHeaders: ["content-range", "accept-ranges"],
    }),
  );
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    await next();
  });

  app.get("/api/health", async (c) => {
    await deps.sql`SELECT 1`;
    return c.json({ ok: true });
  });
  app.route("/api/auth", authRoutes);

  const authed = new Hono<AppEnv>();
  authed.use("*", requireUser);
  authed.use("/projects/:id", projectId);
  authed.use("/projects/:id/*", projectId);
  authed.route("/projects", projectRoutes);
  authed.route("/projects", projectAssetRoutes);
  authed.route("/projects", projectSpeechRoutes);
  authed.route("/projects", projectRenderRoutes);
  authed.route("/projects", projectTranscribeRoutes);
  authed.route("/assets", assetRoutes);
  authed.route("/generations", generationRoutes);
  authed.route("/renders", renderRoutes);
  authed.route("/jobs", jobRoutes);
  authed.route("/voices", voiceRoutes);
  authed.route("/events", eventRoutes);
  app.route("/api", authed);

  app.all("/api/*", () => {
    throw notFound("Route");
  });

  // Production: serve the built SPA from the same origin.
  if (deps.env.WEB_DIST && existsSync(deps.env.WEB_DIST)) {
    const root = resolve(deps.env.WEB_DIST);
    app.get("*", async (c) => {
      const path = resolve(join(root, c.req.path));
      const file = path.startsWith(root) ? Bun.file(path) : null;
      if (file && (await file.exists()) && !c.req.path.endsWith("/")) {
        const immutable = c.req.path.startsWith("/assets/");
        return new Response(file, {
          headers: {
            "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
          },
        });
      }
      return new Response(Bun.file(join(root, "index.html")), {
        headers: { "cache-control": "no-cache" },
      });
    });
  }

  return app;
}

export type App = ReturnType<typeof createApp>;
