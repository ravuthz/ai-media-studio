import { resolve } from "node:path";
import { z } from "zod";

/** Repo root, so every service agrees on ./data no matter where it is started from. */
const ROOT = resolve(import.meta.dir, "../../..");

/** All configuration, validated once at boot. A bad value stops the process with a clear message. */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().default(8787),
  DATABASE_URL: z.string().url().default("postgres://localhost/ai_media_studio"),
  STORAGE_DIR: z
    .string()
    .default(resolve(ROOT, "data/storage"))
    .transform((p) => resolve(ROOT, p)),
  /** Comma-separated origins allowed to call the API with credentials (dev: the Vite server). */
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  ALLOW_REGISTRATION: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .default(10 * 1024 ** 3),
  /** Built web app to serve in production (optional). */
  WEB_DIST: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment:\n${issues}`);
  }
  return parsed.data;
}
