import {
  type Cue,
  CueSchema,
  newId,
  type SubtitleTrack,
  type Timeline,
  type Track,
} from "@ams/core";
import { enableMapSet, produce } from "immer";
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { Project } from "../lib/types";

enableMapSet();

const HISTORY_LIMIT = 200;
/** Edits in the same group within this window (typing in one field) are one undo step. */
const COALESCE_MS = 700;

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";

interface EditorState {
  projectId: string | null;
  name: string;
  timeline: Timeline | null;
  version: number;
  save: SaveState;
  saveError: string | null;
  past: Timeline[];
  future: Timeline[];
  lastGroup: { key: string; at: number } | null;
  selectedCueId: string | null;
  /** Timeline zoom in pixels per second. */
  zoom: number;

  load: (project: Project) => void;
  edit: (recipe: (draft: Timeline) => void, group?: string) => void;
  undo: () => void;
  redo: () => void;
  selectCue: (id: string | null) => void;
  setZoom: (zoom: number) => void;
  /** Saves now if there are unsaved edits. Resolves when the server has the latest timeline. */
  flush: () => Promise<void>;
}

let inflight: Promise<void> | null = null;

export const useEditor = create<EditorState>((set, get) => ({
  projectId: null,
  name: "",
  timeline: null,
  version: 0,
  save: "saved",
  saveError: null,
  past: [],
  future: [],
  lastGroup: null,
  selectedCueId: null,
  zoom: 60,

  load: (project) =>
    set({
      projectId: project.id,
      name: project.name,
      timeline: project.timeline,
      version: project.version,
      save: "saved",
      saveError: null,
      past: [],
      future: [],
      lastGroup: null,
      selectedCueId: null,
    }),

  edit: (recipe, group) => {
    const { timeline, past, lastGroup } = get();
    if (!timeline) return;
    const next = produce(timeline, recipe);
    if (next === timeline) return;
    const now = Date.now();
    const coalesce = group && lastGroup?.key === group && now - lastGroup.at < COALESCE_MS;
    set({
      timeline: next,
      past: coalesce ? past : [...past.slice(-HISTORY_LIMIT + 1), timeline],
      future: [],
      lastGroup: group ? { key: group, at: now } : null,
      save: get().save === "conflict" ? "conflict" : "dirty",
    });
  },

  undo: () => {
    const { past, timeline, future } = get();
    const prev = past.at(-1);
    if (!prev || !timeline) return;
    set({
      timeline: prev,
      past: past.slice(0, -1),
      future: [timeline, ...future],
      lastGroup: null,
      save: "dirty",
    });
  },

  redo: () => {
    const { past, timeline, future } = get();
    const next = future[0];
    if (!next || !timeline) return;
    set({
      timeline: next,
      past: [...past, timeline],
      future: future.slice(1),
      lastGroup: null,
      save: "dirty",
    });
  },

  selectCue: (id) => set({ selectedCueId: id }),
  setZoom: (zoom) => set({ zoom: Math.min(600, Math.max(4, zoom)) }),

  flush: async () => {
    while (inflight) await inflight;
    const { projectId, timeline, version, save } = get();
    if (!projectId || !timeline || save === "saved" || save === "conflict") return;
    set({ save: "saving", saveError: null });
    inflight = (async () => {
      try {
        const res = await api<{ version: number }>(`/projects/${projectId}/timeline`, {
          method: "PUT",
          json: { version, timeline },
        });
        // Edits made while saving keep the state dirty for the next round.
        set({ version: res.version, save: get().timeline === timeline ? "saved" : "dirty" });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) set({ save: "conflict" });
        else set({ save: "error", saveError: err instanceof Error ? err.message : String(err) });
        throw err;
      } finally {
        inflight = null;
      }
    })();
    await inflight;
  },
}));

// ---- Timeline helpers (pure; used inside `edit` recipes and selectors) ----

export function subtitleTrack(timeline: Timeline): SubtitleTrack | undefined {
  return timeline.tracks.find((t): t is SubtitleTrack => t.kind === "subtitle");
}

export function trackOf<K extends Track["kind"]>(timeline: Timeline, kind: K) {
  return timeline.tracks.find((t) => t.kind === kind) as Extract<Track, { kind: K }> | undefined;
}

export function sortCues(track: SubtitleTrack) {
  track.cues.sort((a, b) => a.start - b.start);
}

export function makeCue(start: number, end: number, text = ""): Cue {
  return CueSchema.parse({ id: newId("cue"), start, end, text });
}

/** Where a new cue goes: at the playhead, or after the last cue. */
export function newCueSlot(track: SubtitleTrack, at: number): { start: number; end: number } {
  const blocking = track.cues.find((c) => at >= c.start && at < c.end);
  const start = blocking ? blocking.end : at;
  const next = track.cues.find((c) => c.start > start);
  const end = Math.min(start + 2, next ? next.start : start + 2);
  return { start, end: end > start ? end : start + 0.5 };
}
