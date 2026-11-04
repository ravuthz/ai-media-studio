import type { JobEvent } from "@ams/core";
import type { Sql } from "@ams/db";

type Listener = (event: JobEvent) => void;

/**
 * One LISTEN connection for the whole process, fanned out to every open event
 * stream of the matching user. Browsers never poll for job progress.
 */
export class EventHub {
  private listeners = new Map<string, Set<Listener>>();
  private stop: (() => Promise<void>) | null = null;

  constructor(private readonly sql: Sql) {}

  async start() {
    const sub = await this.sql.listen("job_events", (payload) => {
      let parsed: JobEvent & { userId: string | null };
      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }
      if (!parsed.userId) return;
      const { userId, ...event } = parsed;
      for (const fn of this.listeners.get(userId) ?? []) fn(event);
    });
    this.stop = () => sub.unlisten();
  }

  subscribe(userId: string, fn: Listener): () => void {
    let set = this.listeners.get(userId);
    if (!set) {
      set = new Set();
      this.listeners.set(userId, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(userId);
    };
  }

  async close() {
    await this.stop?.();
  }
}
