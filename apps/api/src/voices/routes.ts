import { voices } from "@ams/db";
import { and, asc, eq, ilike, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../deps";

/** Voices are published by the media worker at startup; this only reads them. */
export const voiceRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const filters: SQL[] = [];
  const language = c.req.query("language");
  const provider = c.req.query("provider");
  if (language) filters.push(ilike(voices.language, `${language.replace(/[%_]/g, "")}%`));
  if (provider) filters.push(eq(voices.provider, provider));
  const rows = await c.var.deps.db
    .select({
      provider: voices.provider,
      voice: voices.voice,
      name: voices.name,
      language: voices.language,
      gender: voices.gender,
    })
    .from(voices)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(asc(voices.language), asc(voices.name))
    .limit(2000);
  return c.json({ voices: rows });
});
