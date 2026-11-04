import type { Timeline } from "@ams/core";

/** Pure layout + hit testing for the canvas timeline. No DOM: unit-testable. */

export const RULER_H = 22;
export const ROW_H = { video: 46, audio: 46, subtitle: 40 } as const;
export const EDGE_PX = 6;

export interface Row {
  trackId: string;
  kind: keyof typeof ROW_H;
  y: number;
  h: number;
}

export function layoutRows(timeline: Timeline): Row[] {
  let y = RULER_H;
  return timeline.tracks.map((t) => {
    const row = { trackId: t.id, kind: t.kind, y, h: ROW_H[t.kind] };
    y += row.h;
    return row;
  });
}

export const totalHeight = (rows: Row[]) =>
  rows.at(-1) ? (rows.at(-1) as Row).y + (rows.at(-1) as Row).h : RULER_H;

export type HitMode = "move" | "resize-start" | "resize-end";

export interface Hit {
  trackId: string;
  itemId: string;
  kind: "clip" | "cue";
  mode: HitMode;
  start: number;
  end: number;
}

/** What is under (x, y)? x is in timeline pixels (already including scroll). */
export function hitTest(
  timeline: Timeline,
  rows: Row[],
  x: number,
  y: number,
  zoom: number,
): Hit | null {
  const row = rows.find((r) => y >= r.y && y < r.y + r.h);
  if (!row) return null;
  const track = timeline.tracks.find((t) => t.id === row.trackId);
  if (!track) return null;
  const items =
    track.kind === "subtitle"
      ? track.cues.map((c) => ({ id: c.id, start: c.start, end: c.end, kind: "cue" as const }))
      : track.clips.map((c) => ({
          id: c.id,
          start: c.start,
          end: c.start + c.out - c.in,
          kind: "clip" as const,
        }));
  // Topmost (last drawn) wins.
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    const x0 = it.start * zoom;
    const x1 = it.end * zoom;
    if (x < x0 - 1 || x > x1 + 1) continue;
    let mode: HitMode = "move";
    // Only cues resize here; clips trim in a later iteration.
    if (it.kind === "cue" && x1 - x0 > EDGE_PX * 3) {
      if (x - x0 <= EDGE_PX) mode = "resize-start";
      else if (x1 - x <= EDGE_PX) mode = "resize-end";
    }
    return { trackId: track.id, itemId: it.id, kind: it.kind, mode, start: it.start, end: it.end };
  }
  return null;
}

/** Applies a drag of `dt` seconds to the original span. Never negative, never shorter than `minLen`. */
export function dragSpan(hit: Hit, dt: number, minLen = 0.1): { start: number; end: number } {
  const len = hit.end - hit.start;
  switch (hit.mode) {
    case "move": {
      const start = Math.max(0, hit.start + dt);
      return { start, end: start + len };
    }
    case "resize-start": {
      const start = Math.min(Math.max(0, hit.start + dt), hit.end - minLen);
      return { start, end: hit.end };
    }
    case "resize-end":
      return { start: hit.start, end: Math.max(hit.start + minLen, hit.end + dt) };
  }
}

/** Ruler step: the smallest "nice" interval at least `minPx` wide. */
export function rulerStep(zoom: number, minPx = 70): number {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  return steps.find((s) => s * zoom >= minPx) ?? 3600;
}
