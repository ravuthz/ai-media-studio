import type { JobEvent } from "@ams/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { create } from "zustand";
import { qk } from "./queries";

/** Latest state of each job seen on the event stream, for progress bars. */
export const useLiveJobs = create<{ jobs: Record<string, JobEvent>; put: (e: JobEvent) => void }>(
  (set) => ({
    jobs: {},
    put: (e) => set((s) => ({ jobs: { ...s.jobs, [e.id]: e } })),
  }),
);

const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

/**
 * Subscribes to job events over SSE and refreshes exactly the data each job
 * kind affects. Mount once while signed in.
 */
export function useJobEvents(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const source = new EventSource("/api/events");
    source.addEventListener("job", (msg) => {
      const event = JSON.parse((msg as MessageEvent).data) as JobEvent;
      useLiveJobs.getState().put(event);
      const pid = event.projectId;
      if (!pid) return;
      if (event.status === "queued" || TERMINAL.has(event.status)) {
        void qc.invalidateQueries({ queryKey: qk.jobs(pid) });
      }
      if (!TERMINAL.has(event.status) && event.kind !== "render") return;
      switch (event.kind) {
        case "asset.process":
          void qc.invalidateQueries({ queryKey: qk.assets(pid) });
          break;
        case "speech.generate":
          void qc.invalidateQueries({ queryKey: qk.speech(pid) });
          break;
        case "render":
          void qc.invalidateQueries({ queryKey: qk.renders(pid) });
          break;
      }
    });
    return () => source.close();
  }, [enabled, qc]);
}
