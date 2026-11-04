import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";

/** Errors that map to a status and a stable machine-readable code. */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = "Resource") => new ApiError(404, "not_found", `${what} not found`);
export const forbidden = () => new ApiError(403, "forbidden", "Not allowed");
export const badRequest = (message: string, details?: unknown) =>
  new ApiError(400, "bad_request", message, details);
export const conflict = (message: string, details?: unknown) =>
  new ApiError(409, "conflict", message, details);

export function errorResponse(err: Error, c: Context) {
  if (err instanceof ApiError) {
    return c.json(
      { error: { code: err.code, message: err.message, details: err.details } },
      err.status,
    );
  }
  if (err instanceof HTTPException) {
    return c.json({ error: { code: "http_error", message: err.message } }, err.status);
  }
  console.error(err);
  return c.json({ error: { code: "internal", message: "Internal server error" } }, 500);
}

/** Parses a JSON body against a schema; validation failures become 400 with field issues. */
export async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest("Body must be JSON");
  }
  return parse(schema, raw);
}

export function parse<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw badRequest(
      "Validation failed",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}

/** Serves a file with HTTP Range support so browsers can seek video and audio. */
export function fileResponse(
  file: Bun.BunFile,
  req: Request,
  opts: { type?: string; download?: string } = {},
): Response {
  const size = file.size;
  const headers = new Headers({
    "accept-ranges": "bytes",
    "content-type": opts.type ?? file.type ?? "application/octet-stream",
    "cache-control": "private, max-age=3600",
  });
  if (opts.download) {
    headers.set(
      "content-disposition",
      `attachment; filename="${opts.download.replace(/["\\\r\n]/g, "_")}"`,
    );
  }
  const range = req.headers.get("range");
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (!m) {
    headers.set("content-length", String(size));
    return new Response(file, { headers });
  }
  let start = m[1] ? Number(m[1]) : NaN;
  let end = m[2] ? Number(m[2]) : size - 1;
  if (Number.isNaN(start)) {
    // Suffix range: last N bytes.
    start = Math.max(0, size - end);
    end = size - 1;
  }
  end = Math.min(end, size - 1);
  if (start > end || start >= size) {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  headers.set("content-length", String(end - start + 1));
  // Middleware re-wraps responses via `.body`, and Bun's `.body` on a sliced file ignores the
  // slice end. So: a correct stream body here, plus an X-Sendfile marker that `withSendfile`
  // swaps for Bun's native zero-copy file response (exact Content-Length, no chunking).
  if (file.name) {
    headers.set(SENDFILE, file.name);
    headers.set(SENDFILE_RANGE, `${start}-${end}`);
  }
  return new Response(file.slice(start, end + 1).stream(), { status: 206, headers });
}

const SENDFILE = "x-ams-sendfile";
const SENDFILE_RANGE = "x-ams-sendfile-range";

/** Wraps a fetch handler: replaces marked ranged responses with native file slices. */
export function withSendfile(fetch: (req: Request) => Response | Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    const res = await fetch(req);
    const path = res.headers.get(SENDFILE);
    if (!path) return res;
    const [start, end] = (res.headers.get(SENDFILE_RANGE) ?? "").split("-").map(Number);
    const headers = new Headers(res.headers);
    headers.delete(SENDFILE);
    headers.delete(SENDFILE_RANGE);
    await res.body?.cancel();
    return new Response(Bun.file(path).slice(start, (end ?? 0) + 1), {
      status: res.status,
      headers,
    });
  };
}
