import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppEnv } from "../deps";

/** Server-Sent Events: job updates for the signed-in user. EventSource reconnects on its own. */
export const eventRoutes = new Hono<AppEnv>().get("/", (c) =>
  streamSSE(c, async (stream) => {
    const queue: string[] = [];
    let wake: (() => void) | null = null;
    const unsubscribe = c.var.deps.events.subscribe(c.var.user.id, (event) => {
      queue.push(JSON.stringify(event));
      wake?.();
    });
    stream.onAbort(unsubscribe);
    await stream.writeSSE({ event: "ready", data: "{}" });
    while (!stream.aborted) {
      while (queue.length) await stream.writeSSE({ event: "job", data: queue.shift() as string });
      // Wait for the next event, or send a keep-alive so proxies keep the connection open.
      await Promise.race([new Promise<void>((r) => (wake = r)), Bun.sleep(25_000)]);
      wake = null;
      if (!queue.length && !stream.aborted) await stream.write(": ping\n\n");
    }
    unsubscribe();
  }),
);
