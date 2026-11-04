import { assets, keys, queue } from "@ams/db";
import { and, desc, eq, sum } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../deps";
import { ApiError, badRequest, fileResponse, notFound } from "../http";
import { getOwnedProject } from "../projects/service";

function kindFromMime(mime: string): "video" | "audio" | "image" | null {
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  return null;
}

/**
 * Uploads stream straight to storage: the request body is the file (no multipart
 * parsing, no buffering), with the name in `x-file-name`.
 */
export const projectAssetRoutes = new Hono<AppEnv>()
  .get("/:id/assets", async (c) => {
    const { db } = c.var.deps;
    const project = await getOwnedProject(db, c.var.user.id, c.req.param("id"));
    const rows = await db.query.assets.findMany({
      where: eq(assets.projectId, project.id),
      orderBy: desc(assets.createdAt),
    });
    return c.json({ assets: rows });
  })
  .post("/:id/assets", async (c) => {
    const { db, sql, storage, env } = c.var.deps;
    const user = c.var.user;
    const project = await getOwnedProject(db, user.id, c.req.param("id"));

    const mime = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const kind = kindFromMime(mime);
    if (!kind) throw new ApiError(415, "unsupported_media", "Upload a video, audio or image file");
    const name = decodeURIComponent(c.req.header("x-file-name") ?? "upload").slice(0, 255);
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > env.MAX_UPLOAD_BYTES) throw new ApiError(413, "too_large", "File is too large");

    // Quota: what the user already stores plus this upload.
    const [usage] = await db
      .select({ used: sum(assets.sizeBytes) })
      .from(assets)
      .where(eq(assets.ownerId, user.id));
    const owner = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, user.id) });
    if (owner && Number(usage?.used ?? 0) + declared > owner.storageLimitBytes) {
      throw new ApiError(413, "quota_exceeded", "Storage quota exceeded");
    }

    const stream = c.req.raw.body;
    if (!stream) throw badRequest("Empty body");

    const id = crypto.randomUUID();
    const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
    const storageKey = keys.assetOriginal(user.id, id, ext);
    let size: number;
    try {
      size = await storage.write(storageKey, stream);
    } catch (err) {
      await storage.delete(storageKey).catch(() => {});
      throw err;
    }
    if (size === 0) {
      await storage.delete(storageKey);
      throw badRequest("Empty file");
    }

    const [asset] = await db
      .insert(assets)
      .values({
        id,
        ownerId: user.id,
        projectId: project.id,
        kind,
        originalName: name,
        mime,
        sizeBytes: size,
        storageKey,
      })
      .returning();
    await queue.enqueue(
      sql,
      "asset.process",
      { assetId: id },
      {
        userId: user.id,
        projectId: project.id,
        priority: 10,
        dedupeKey: `asset:${id}`,
      },
    );
    return c.json({ asset }, 201);
  });

export const assetRoutes = new Hono<AppEnv>()
  .get("/:id", async (c) => c.json({ asset: await ownedAsset(c) }))
  .get("/:id/file", async (c) => {
    const asset = await ownedAsset(c);
    return fileResponse(c.var.deps.storage.file(asset.storageKey), c.req.raw, { type: asset.mime });
  })
  .get("/:id/proxy", async (c) => {
    const asset = await ownedAsset(c);
    if (!asset.proxyKey) throw notFound("Proxy");
    return fileResponse(c.var.deps.storage.file(asset.proxyKey), c.req.raw, { type: "video/mp4" });
  })
  .get("/:id/peaks", async (c) => {
    const asset = await ownedAsset(c);
    if (!asset.peaksKey) throw notFound("Peaks");
    return fileResponse(c.var.deps.storage.file(asset.peaksKey), c.req.raw, {
      type: "application/json",
    });
  })
  .delete("/:id", async (c) => {
    const asset = await ownedAsset(c);
    const { db, storage } = c.var.deps;
    await db.delete(assets).where(eq(assets.id, asset.id));
    await storage.delete(keys.assetDir(asset.ownerId, asset.id));
    return c.body(null, 204);
  });

async function ownedAsset(c: { var: AppEnv["Variables"]; req: { param: (k: "id") => string } }) {
  const id = c.req.param("id");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Asset");
  const row = await c.var.deps.db.query.assets.findFirst({
    where: and(eq(assets.id, id), eq(assets.ownerId, c.var.user.id)),
  });
  if (!row) throw notFound("Asset");
  return row;
}
