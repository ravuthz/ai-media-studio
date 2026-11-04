import { type AspectPreset, emptyTimeline, type Timeline } from "@ams/core";
import { type Db, type Project, projects } from "@ams/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { conflict, notFound } from "../http";

export const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export type ProjectKind = Project["kind"];

export async function listProjects(db: Db, ownerId: string) {
  return db
    .select({
      id: projects.id,
      name: projects.name,
      kind: projects.kind,
      version: projects.version,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .where(eq(projects.ownerId, ownerId))
    .orderBy(desc(projects.updatedAt));
}

export async function createProject(
  db: Db,
  ownerId: string,
  input: { name: string; kind: ProjectKind; aspect: AspectPreset },
) {
  const [row] = await db
    .insert(projects)
    .values({ ownerId, name: input.name, kind: input.kind, timeline: emptyTimeline(input.aspect) })
    .returning();
  if (!row) throw new Error("insert returned nothing");
  return row;
}

/** Loads a project the user owns. Someone else's project is reported as missing, not forbidden. */
export async function getOwnedProject(db: Db, ownerId: string, id: string): Promise<Project> {
  if (!isUuid(id)) throw notFound("Project");
  const row = await db.query.projects.findFirst({
    where: and(eq(projects.id, id), eq(projects.ownerId, ownerId)),
  });
  if (!row) throw notFound("Project");
  return row;
}

export async function renameProject(db: Db, ownerId: string, id: string, name: string) {
  const [row] = await db
    .update(projects)
    .set({ name })
    .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
    .returning();
  if (!row) throw notFound("Project");
  return row;
}

export async function deleteProject(db: Db, ownerId: string, id: string) {
  const rows = await db
    .delete(projects)
    .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
    .returning({ id: projects.id });
  if (rows.length === 0) throw notFound("Project");
}

/**
 * Saves the timeline only if nobody else saved since `expectedVersion`.
 * A stale write gets 409 with the current version, never silently overwrites.
 */
export async function saveTimeline(
  db: Db,
  ownerId: string,
  id: string,
  expectedVersion: number,
  timeline: Timeline,
) {
  const [row] = await db
    .update(projects)
    .set({ timeline, version: sql`${projects.version} + 1` })
    .where(
      and(
        eq(projects.id, id),
        eq(projects.ownerId, ownerId),
        eq(projects.version, expectedVersion),
      ),
    )
    .returning({ version: projects.version, updatedAt: projects.updatedAt });
  if (row) return row;
  const current = await getOwnedProject(db, ownerId, id);
  throw conflict("Project was changed elsewhere", { version: current.version });
}
