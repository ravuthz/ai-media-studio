import type { JobKind, JobStatus, Timeline } from "@ams/core";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull().default(""),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["user", "admin"] })
    .notNull()
    .default("user"),
  maxConcurrentJobs: integer("max_concurrent_jobs").notNull().default(4),
  storageLimitBytes: bigint("storage_limit_bytes", { mode: "number" })
    .notNull()
    .default(20 * 1024 ** 3),
  ...timestamps,
});

/** Opaque session tokens. Only the SHA-256 of the token is stored, so a DB leak exposes no live sessions. */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["editor", "studio", "shorts"] })
      .notNull()
      .default("editor"),
    timeline: jsonb("timeline").$type<Timeline>().notNull(),
    /** Optimistic concurrency: every timeline write must name the version it read. */
    version: integer("version").notNull().default(1),
    ...timestamps,
  },
  (t) => [index("projects_owner_idx").on(t.ownerId, t.updatedAt)],
);

export interface AssetMeta {
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  hasVideo?: boolean;
  codec?: string;
}

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["video", "audio", "image"] }).notNull(),
    status: text("status", { enum: ["processing", "ready", "failed"] })
      .notNull()
      .default("processing"),
    originalName: text("original_name").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull(),
    /** Low-res, all-keyframe-friendly copy for scrubbing in the browser. */
    proxyKey: text("proxy_key"),
    /** Waveform peaks JSON for the timeline. */
    peaksKey: text("peaks_key"),
    meta: jsonb("meta").$type<AssetMeta>().notNull().default({}),
    error: text("error"),
    ...timestamps,
  },
  (t) => [index("assets_project_idx").on(t.projectId), index("assets_owner_idx").on(t.ownerId)],
);

/**
 * Content-addressed generated media. The hash covers every input that changes the
 * output, so a row is valid forever and shared by every cue that asks for it.
 */
export const generations = pgTable("generations", {
  hash: text("hash").primaryKey(),
  kind: text("kind", { enum: ["speech"] }).notNull(),
  status: text("status", { enum: ["pending", "ready", "failed"] })
    .notNull()
    .default("pending"),
  storageKey: text("storage_key"),
  duration: real("duration"),
  error: text("error"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  ...timestamps,
});

export const renders = pgTable(
  "renders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["queued", "running", "ready", "failed", "canceled"] })
      .notNull()
      .default("queued"),
    /** Frozen copy of the timeline at request time: later edits never change a render in flight. */
    timeline: jsonb("timeline").$type<Timeline>().notNull(),
    projectVersion: integer("project_version").notNull(),
    preview: boolean("preview").notNull().default(false),
    storageKey: text("storage_key"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    error: text("error"),
    ...timestamps,
  },
  (t) => [index("renders_project_idx").on(t.projectId, t.createdAt)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<JobKind>().notNull(),
    queue: text("queue", { enum: ["cpu", "media"] }).notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    priority: integer("priority").notNull().default(0),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    result: jsonb("result").$type<Record<string, unknown>>(),
    error: text("error"),
    progress: real("progress").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    lockedBy: text("locked_by"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** At most one active job per key: enqueueing the same work twice is a no-op. */
    dedupeKey: text("dedupe_key"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("jobs_claim_idx").on(t.queue, t.priority, t.createdAt).where(sql`status = 'queued'`),
    index("jobs_user_idx").on(t.userId, t.createdAt),
    index("jobs_project_idx").on(t.projectId, t.createdAt),
    uniqueIndex("jobs_dedupe_active_idx")
      .on(t.dedupeKey)
      .where(sql`dedupe_key IS NOT NULL AND status IN ('queued', 'running', 'cancel_requested')`),
  ],
);

/** Voices published by workers on boot, so the API can list them without calling providers. */
export const voices = pgTable(
  "voices",
  {
    provider: text("provider").notNull(),
    voice: text("voice").notNull(),
    name: text("name").notNull(),
    language: text("language").notNull(),
    gender: text("gender"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("voices_pk").on(t.provider, t.voice),
    index("voices_language_idx").on(t.language),
  ],
);

export type User = typeof users.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Asset = typeof assets.$inferSelect;
export type Generation = typeof generations.$inferSelect;
export type Render = typeof renders.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type VoiceRow = typeof voices.$inferSelect;
