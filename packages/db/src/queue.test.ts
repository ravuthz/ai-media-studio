import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createDb } from "./client";
import {
  claim,
  complete,
  enqueue,
  fail,
  heartbeat,
  reapStale,
  requestCancel,
  retry,
} from "./queue";

const url = process.env.TEST_DATABASE_URL ?? "postgres://localhost/ai_media_studio_test";
const { sql } = createDb(url, { max: 4 });

const HASH = "a".repeat(64);
const speech = (text = "hi") => ({
  hash: HASH,
  text,
  voice: { provider: "edge", voice: "v", language: "en" },
});

async function user(maxConcurrent = 4) {
  const [row] = await sql`
    INSERT INTO users (email, password_hash, max_concurrent_jobs)
    VALUES (${`${crypto.randomUUID()}@t.dev`}, 'x', ${maxConcurrent}) RETURNING id`;
  return row?.id as string;
}

beforeEach(async () => {
  await sql`TRUNCATE jobs, users CASCADE`;
});
afterAll(async () => {
  await sql.end();
});

describe("queue", () => {
  test("dedupe key returns the active job instead of a duplicate", async () => {
    const a = await enqueue(sql, "speech.generate", speech(), { dedupeKey: "speech:x" });
    const b = await enqueue(sql, "speech.generate", speech(), { dedupeKey: "speech:x" });
    expect(b.id).toBe(a.id);
    await complete(sql, a.id);
    const c = await enqueue(sql, "speech.generate", speech(), { dedupeKey: "speech:x" });
    expect(c.id).not.toBe(a.id);
  });

  test("rejects invalid payloads", async () => {
    await expect(enqueue(sql, "render", { nope: 1 } as never)).rejects.toThrow();
  });

  test("claims by queue and priority, each job once", async () => {
    const low = await enqueue(sql, "asset.process", { assetId: "1" });
    const high = await enqueue(sql, "asset.process", { assetId: "2" }, { priority: 5 });
    await enqueue(sql, "speech.generate", speech());
    const [first, second, third] = await Promise.all([
      claim(sql, "cpu", ["asset.process"], "w1"),
      claim(sql, "cpu", ["asset.process"], "w2"),
      claim(sql, "cpu", ["asset.process"], "w3"),
    ]);
    const ids = [first?.id, second?.id, third?.id].filter(Boolean).sort();
    expect(ids).toEqual([low.id, high.id].sort());
    const claimed = [first, second, third].find((j) => j?.id === high.id);
    expect(claimed?.status).toBe("running");
    expect(claimed?.attempts).toBe(1);
  });

  test("honours a user's concurrency limit", async () => {
    const uid = await user(1);
    await enqueue(sql, "asset.process", { assetId: "1" }, { userId: uid });
    await enqueue(sql, "asset.process", { assetId: "2" }, { userId: uid });
    expect(await claim(sql, "cpu", ["asset.process"], "w")).not.toBeNull();
    expect(await claim(sql, "cpu", ["asset.process"], "w")).toBeNull();
  });

  test("retryable failure backs off, then fails for good", async () => {
    const job = await enqueue(sql, "asset.process", { assetId: "1" }, { maxAttempts: 2 });
    await claim(sql, "cpu", ["asset.process"], "w");
    expect(await fail(sql, job.id, "boom")).toBe("queued");
    // Backoff: not claimable yet.
    expect(await claim(sql, "cpu", ["asset.process"], "w")).toBeNull();
    await sql`UPDATE jobs SET run_after = now() WHERE id = ${job.id}`;
    await claim(sql, "cpu", ["asset.process"], "w");
    expect(await fail(sql, job.id, "boom again")).toBe("failed");
    expect(await retry(sql, job.id)).toBe(true);
    expect((await claim(sql, "cpu", ["asset.process"], "w"))?.attempts).toBe(1);
  });

  test("non-retryable failure fails at once", async () => {
    const job = await enqueue(sql, "asset.process", { assetId: "1" });
    await claim(sql, "cpu", ["asset.process"], "w");
    expect(await fail(sql, job.id, "bad input", false)).toBe("failed");
  });

  test("cancel: queued stops at once, running at next heartbeat", async () => {
    const queued = await enqueue(sql, "asset.process", { assetId: "1" });
    expect(await requestCancel(sql, queued.id)).toBe("canceled");

    const running = await enqueue(sql, "asset.process", { assetId: "2" });
    await claim(sql, "cpu", ["asset.process"], "w");
    expect(await heartbeat(sql, running.id, 0.5)).toBe(true);
    expect(await requestCancel(sql, running.id)).toBe("cancel_requested");
    expect(await heartbeat(sql, running.id, 0.6)).toBe(false);
  });

  test("reaps jobs whose worker went silent", async () => {
    const job = await enqueue(sql, "asset.process", { assetId: "1" });
    await claim(sql, "cpu", ["asset.process"], "w");
    await sql`UPDATE jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = ${job.id}`;
    expect(await reapStale(sql)).toBe(1);
    const [row] = await sql`SELECT status FROM jobs WHERE id = ${job.id}`;
    expect(row?.status).toBe("queued");
  });

  test("publishes changes on job_events", async () => {
    const events: { status: string }[] = [];
    const listener = await sql.listen("job_events", (payload) => events.push(JSON.parse(payload)));
    const job = await enqueue(sql, "asset.process", { assetId: "1" });
    await claim(sql, "cpu", ["asset.process"], "w");
    await heartbeat(sql, job.id); // no status/progress change: silent
    await complete(sql, job.id);
    await Bun.sleep(150);
    await listener.unlisten();
    expect(events.map((e) => e.status)).toEqual(["queued", "running", "succeeded"]);
  });
});

test("claimed jobs carry parsed payloads and real dates", async () => {
  await sql`TRUNCATE jobs, users CASCADE`;
  await enqueue(sql, "asset.process", { assetId: "42" });
  const job = await claim(sql, "cpu", ["asset.process"], "w");
  expect(job?.payload).toEqual({ assetId: "42" });
  expect(job?.createdAt).toBeInstanceOf(Date);
});
