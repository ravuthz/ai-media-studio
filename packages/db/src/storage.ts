import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/**
 * Object storage behind a small interface. LocalStorage maps keys to files under
 * one root; an S3 implementation can replace it without touching callers.
 *
 * Keys are POSIX-style relative paths built by the helpers below, never from user input.
 */
export interface Storage {
  /** Absolute local path for a key (workers read and write media through ffmpeg). */
  path(key: string): string;
  write(
    key: string,
    data: ReadableStream<Uint8Array> | Blob | Uint8Array | string,
  ): Promise<number>;
  /** Moves a finished local file into storage atomically. */
  adopt(key: string, localFile: string): Promise<number>;
  size(key: string): Promise<number | null>;
  file(key: string): Bun.BunFile;
  delete(key: string): Promise<void>;
}

const KEY = /^[a-z0-9][a-z0-9/_\-.]*$/i;

export class LocalStorage implements Storage {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  path(key: string): string {
    if (!KEY.test(key) || key.includes("..")) throw new Error(`Invalid storage key: ${key}`);
    const full = resolve(join(this.root, key));
    if (!full.startsWith(this.root + sep)) throw new Error(`Storage key escapes root: ${key}`);
    return full;
  }

  async write(key: string, data: ReadableStream<Uint8Array> | Blob | Uint8Array | string) {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.part-${process.pid}-${Date.now()}`;
    let bytes: number;
    if (data instanceof ReadableStream) {
      // Stream to disk: uploads never sit in memory.
      const writer = Bun.file(tmp).writer();
      bytes = 0;
      try {
        for await (const chunk of data) {
          writer.write(chunk);
          bytes += chunk.byteLength;
        }
        await writer.end();
      } catch (err) {
        await writer.end();
        await rm(tmp, { force: true });
        throw err;
      }
    } else {
      bytes = await Bun.write(tmp, data);
    }
    await rename(tmp, target);
    return bytes;
  }

  async adopt(key: string, localFile: string) {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    try {
      await rename(localFile, target);
    } catch {
      // Different filesystem: copy then remove.
      await Bun.write(target, Bun.file(localFile));
      await rm(localFile, { force: true });
    }
    return (await stat(target)).size;
  }

  async size(key: string) {
    try {
      return (await stat(this.path(key))).size;
    } catch {
      return null;
    }
  }

  file(key: string) {
    return Bun.file(this.path(key));
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true, recursive: true });
  }
}

/** Storage key layout. One place, so the layout is a contract rather than scattered string building. */
export const keys = {
  assetOriginal: (ownerId: string, assetId: string, ext: string) =>
    `users/${ownerId}/assets/${assetId}/original${safeExt(ext)}`,
  assetProxy: (ownerId: string, assetId: string) => `users/${ownerId}/assets/${assetId}/proxy.mp4`,
  assetPeaks: (ownerId: string, assetId: string) => `users/${ownerId}/assets/${assetId}/peaks.json`,
  assetDir: (ownerId: string, assetId: string) => `users/${ownerId}/assets/${assetId}`,
  speech: (hash: string) => `generations/speech/${hash.slice(0, 2)}/${hash}.wav`,
  render: (ownerId: string, projectId: string, renderId: string) =>
    `users/${ownerId}/projects/${projectId}/renders/${renderId}.mp4`,
};

export function safeExt(ext: string): string {
  const clean = ext.toLowerCase().replace(/[^a-z0-9.]/g, "");
  if (!clean) return "";
  return clean.startsWith(".") ? clean.slice(0, 10) : `.${clean.slice(0, 9)}`;
}
