import type { Timeline } from "@ams/core";
import { useQueries } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { api } from "../../lib/api";
import { formatTime } from "../../lib/format";
import { qk, useAssets } from "../../lib/queries";
import { type CueSpeechView, useCueSpeech } from "../../lib/speech";
import type { Asset, Peaks } from "../../lib/types";
import { sortCues, useEditor } from "../../stores/editor";
import { usePlayback } from "../../stores/playback";
import { Button } from "../ui";
import {
  dragSpan,
  type Hit,
  hitTest,
  layoutRows,
  RULER_H,
  rulerStep,
  totalHeight,
} from "./timeline-geometry";

const C = {
  bg: "#121419",
  ruler: "#16181d",
  line: "#2a2e37",
  text: "#c9ced8",
  muted: "#6c7383",
  video: "#2c3b66",
  audio: "#21463a",
  cue: {
    ready: "#2c5a45",
    pending: "#2b3f73",
    failed: "#6b2d2d",
    missing: "#353a46",
    none: "#2a2e37",
  },
  accent: "#6d8cff",
  wave: "rgba(255,255,255,.35)",
  playhead: "#ff5a5a",
};

export function TimelineView() {
  const timeline = useEditor((s) => s.timeline) as Timeline;
  const projectId = useEditor((s) => s.projectId) as string;
  const version = useEditor((s) => s.version);
  const zoom = useEditor((s) => s.zoom);
  const { data: assetList } = useAssets(projectId);
  const assets = useMemo(() => new Map((assetList ?? []).map((a) => [a.id, a])), [assetList]);
  const speech = useCueSpeech(projectId, version, timeline);
  const peaks = usePeaksFor(timeline, assets);

  const canvas = useRef<HTMLCanvasElement>(null);
  const scrollX = useRef(0);
  const size = useRef({ w: 0, h: 0 });
  const frame = useRef(0);
  const rows = useMemo(() => layoutRows(timeline), [timeline]);
  const height = totalHeight(rows) + 8;

  // Everything draw() reads lives in a ref so the subscriptions below stay stable.
  const state = useRef({
    timeline,
    zoom,
    assets,
    speech,
    peaks,
    rows,
    selected: null as string | null,
  });
  state.current = {
    timeline,
    zoom,
    assets,
    speech,
    peaks,
    rows,
    selected: useEditor.getState().selectedCueId,
  };

  const draw = useCallback(() => {
    frame.current = 0;
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const { w, h } = size.current;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint(ctx, w, h, scrollX.current, usePlayback.getState().time, state.current);
  }, []);

  const requestDraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  // Redraw when inputs change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the redraw triggers
  useEffect(requestDraw, [timeline, zoom, assets, speech, peaks, requestDraw]);

  useEffect(() => {
    const unsubEditor = useEditor.subscribe(
      (s, p) => s.selectedCueId !== p.selectedCueId && requestDraw(),
    );
    const unsubPlay = usePlayback.subscribe((s) => {
      // Keep the playhead in view while playing.
      const x = s.time * state.current.zoom - scrollX.current;
      const w = size.current.w;
      if (s.playing && (x > w * 0.85 || x < 0))
        scrollX.current = Math.max(0, s.time * state.current.zoom - w * 0.15);
      requestDraw();
    });
    return () => {
      unsubEditor();
      unsubPlay();
    };
  }, [requestDraw]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const dpr = window.devicePixelRatio || 1;
      size.current = { w: entry.contentRect.width, h: entry.contentRect.height };
      el.width = Math.round(size.current.w * dpr);
      el.height = Math.round(size.current.h * dpr);
      requestDraw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [requestDraw]);

  // ---- Interaction ----
  const drag = useRef<{
    hit: Hit | null;
    x0: number;
    moved: boolean;
    group: string;
    scrub: boolean;
  } | null>(null);

  const toTimelineX = (clientX: number) => {
    const rect = canvas.current?.getBoundingClientRect();
    return clientX - (rect?.left ?? 0) + scrollX.current;
  };
  const toY = (clientY: number) => clientY - (canvas.current?.getBoundingClientRect().top ?? 0);

  const onPointerDown = (e: React.PointerEvent) => {
    const x = toTimelineX(e.clientX);
    const y = toY(e.clientY);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (y < RULER_H) {
      drag.current = { hit: null, x0: x, moved: false, group: "", scrub: true };
      usePlayback.getState().seek(x / zoom);
      return;
    }
    const hit = hitTest(timeline, rows, x, y, zoom);
    drag.current = { hit, x0: x, moved: false, group: `drag-${Date.now()}`, scrub: false };
    if (hit?.kind === "cue") useEditor.getState().selectCue(hit.itemId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const el = canvas.current;
    const x = toTimelineX(e.clientX);
    const d = drag.current;
    if (!d) {
      const hit = hitTest(timeline, rows, x, toY(e.clientY), zoom);
      if (el) el.style.cursor = !hit ? "default" : hit.mode === "move" ? "grab" : "ew-resize";
      return;
    }
    if (d.scrub) {
      usePlayback.getState().seek(Math.max(0, x / zoom));
      return;
    }
    if (!d.hit || Math.abs(x - d.x0) < 3) return;
    d.moved = true;
    const span = dragSpan(d.hit, (x - d.x0) / zoom);
    const { hit } = d;
    useEditor.getState().edit((t) => {
      const track = t.tracks.find((tr) => tr.id === hit.trackId);
      if (!track) return;
      if (track.kind === "subtitle") {
        const cue = track.cues.find((c) => c.id === hit.itemId);
        if (cue) {
          cue.start = round(span.start);
          cue.end = round(span.end);
          sortCues(track);
        }
      } else {
        const clip = track.clips.find((c) => c.id === hit.itemId);
        if (clip) clip.start = round(span.start);
      }
    }, d.group);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.scrub || d.moved) return;
    // A click without a drag seeks (to the item start when one was clicked).
    const x = toTimelineX(e.clientX);
    usePlayback.getState().seek(d.hit?.kind === "cue" ? d.hit.start : x / zoom);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      // Zoom around the cursor.
      const x = toTimelineX(e.clientX);
      const t = x / zoom;
      const next = Math.min(600, Math.max(4, zoom * Math.exp(-e.deltaY * 0.002)));
      useEditor.getState().setZoom(next);
      scrollX.current = Math.max(0, t * next - (x - scrollX.current));
    } else {
      scrollX.current = Math.max(
        0,
        scrollX.current + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY),
      );
    }
    requestDraw();
  };

  // Block page zoom on ctrl+wheel over the timeline (React wheel listeners are passive).
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const stop = (e: WheelEvent) => e.preventDefault();
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);

  return (
    <div className="border-t border-line bg-panel">
      <div className="flex h-8 items-center gap-2 border-b border-line px-3 text-xs text-muted">
        <span>Timeline</span>
        <span className="text-[11px]">
          drag cues to move · drag edges to resize · ⌘/ctrl + scroll to zoom
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => useEditor.getState().setZoom(zoom / 1.5)}
          >
            −
          </Button>
          <span className="w-14 text-center tabular-nums">{Math.round(zoom)} px/s</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => useEditor.getState().setZoom(zoom * 1.5)}
          >
            +
          </Button>
        </div>
      </div>
      <div className="flex" style={{ height }}>
        <div className="w-24 shrink-0 border-r border-line text-[11px] text-muted">
          <div style={{ height: RULER_H }} />
          {rows.map((r) => {
            const track = timeline.tracks.find((t) => t.id === r.trackId);
            return (
              <div
                key={r.trackId}
                className="flex items-center justify-between border-b border-line px-2"
                style={{ height: r.h }}
              >
                <span className="truncate">{track?.name || track?.kind}</span>
                {track && (
                  <button
                    type="button"
                    className={track.muted ? "text-bad" : "hover:text-zinc-100"}
                    title={track.muted ? "Unmute track" : "Mute track"}
                    onClick={() =>
                      useEditor.getState().edit((t) => {
                        const tr = t.tracks.find((x) => x.id === track.id);
                        if (tr) tr.muted = !tr.muted;
                      })
                    }
                  >
                    {track.muted ? "M" : "m"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <canvas
          ref={canvas}
          className="block min-w-0 flex-1 touch-none select-none"
          style={{ height }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            drag.current = null;
          }}
          onWheel={onWheel}
        />
      </div>
    </div>
  );
}

const round = (t: number) => Math.round(t * 1000) / 1000;

function usePeaksFor(timeline: Timeline, assets: Map<string, Asset>): Map<string, Peaks> {
  const ids = useMemo(() => {
    const set = new Set<string>();
    for (const t of timeline.tracks)
      if (t.kind !== "subtitle")
        for (const c of t.clips) if (assets.get(c.assetId)?.peaksKey) set.add(c.assetId);
    return [...set].sort();
  }, [timeline, assets]);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: qk.peaks(id),
      queryFn: () => api<Peaks>(`/assets/${id}/peaks`),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });
  const ready = results.map((r) => r.data);
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuild only when the loaded data changes
  return useMemo(() => {
    const map = new Map<string, Peaks>();
    ids.forEach((id, i) => {
      const p = ready[i];
      if (p) map.set(id, p);
    });
    return map;
  }, [ids.join(), ...ready]);
}

interface PaintState {
  timeline: Timeline;
  zoom: number;
  assets: Map<string, Asset>;
  speech: Map<string, CueSpeechView>;
  peaks: Map<string, Peaks>;
  rows: ReturnType<typeof layoutRows>;
  selected: string | null;
}

/** Draws only what is inside the viewport, so long timelines cost the same as short ones. */
function paint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scroll: number,
  time: number,
  s: PaintState,
) {
  const { zoom } = s;
  const t0 = scroll / zoom;
  const t1 = (scroll + w) / zoom;
  const toX = (t: number) => t * zoom - scroll;

  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.font = "11px Inter, system-ui, sans-serif";
  ctx.textBaseline = "middle";

  // Ruler.
  ctx.fillStyle = C.ruler;
  ctx.fillRect(0, 0, w, RULER_H);
  const step = rulerStep(zoom);
  ctx.strokeStyle = C.line;
  ctx.fillStyle = C.muted;
  ctx.beginPath();
  for (let t = Math.floor(t0 / step) * step; t <= t1; t += step) {
    const x = Math.round(toX(t)) + 0.5;
    ctx.moveTo(x, 10);
    ctx.lineTo(x, h);
    ctx.fillText(formatTime(t, step < 1), x + 4, 11);
  }
  ctx.stroke();

  for (const row of s.rows) {
    const track = s.timeline.tracks.find((t) => t.id === row.trackId);
    if (!track) continue;
    ctx.strokeStyle = C.line;
    ctx.beginPath();
    ctx.moveTo(0, row.y + row.h + 0.5);
    ctx.lineTo(w, row.y + row.h + 0.5);
    ctx.stroke();
    ctx.globalAlpha = track.muted ? 0.4 : 1;

    if (track.kind === "subtitle") {
      for (const cue of track.cues) {
        if (cue.end < t0 || cue.start > t1) continue;
        const x = toX(cue.start);
        const cw = Math.max(2, (cue.end - cue.start) * zoom);
        const status = cue.speak ? (s.speech.get(cue.id)?.status ?? "none") : "none";
        ctx.fillStyle = C.cue[status];
        roundRect(ctx, x, row.y + 4, cw, row.h - 8, 4);
        ctx.fill();
        if (cue.id === s.selected) {
          ctx.strokeStyle = C.accent;
          ctx.lineWidth = 2;
          roundRect(ctx, x + 1, row.y + 5, cw - 2, row.h - 10, 4);
          ctx.stroke();
          ctx.lineWidth = 1;
        }
        if (cw > 24)
          clippedText(ctx, cue.text.replace(/\n/g, " "), x + 6, row.y + row.h / 2, cw - 12, C.text);
      }
    } else {
      for (const clip of track.clips) {
        const end = clip.start + clip.out - clip.in;
        if (end < t0 || clip.start > t1) continue;
        const x = toX(clip.start);
        const cw = Math.max(2, (end - clip.start) * zoom);
        ctx.fillStyle = track.kind === "video" ? C.video : C.audio;
        roundRect(ctx, x, row.y + 3, cw, row.h - 6, 4);
        ctx.fill();
        const peaks = s.peaks.get(clip.assetId);
        if (peaks)
          waveform(
            ctx,
            peaks,
            clip.in,
            clip.out,
            x,
            row.y + 3,
            cw,
            row.h - 6,
            Math.max(t0, clip.start) - clip.start,
            Math.min(t1, end) - clip.start,
            zoom,
          );
        const name = s.assets.get(clip.assetId)?.originalName ?? "missing media";
        if (cw > 30) clippedText(ctx, name, x + 6, row.y + 12, cw - 12, C.text);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Playhead.
  const px = Math.round(toX(time)) + 0.5;
  if (px >= 0 && px <= w) {
    ctx.strokeStyle = C.playhead;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.fillStyle = C.playhead;
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.fill();
  }
}

function waveform(
  ctx: CanvasRenderingContext2D,
  peaks: Peaks,
  clipIn: number,
  clipOut: number,
  x: number,
  y: number,
  cw: number,
  ch: number,
  visibleFrom: number,
  visibleTo: number,
  zoom: number,
) {
  const mid = y + ch / 2;
  const half = ch / 2 - 2;
  ctx.fillStyle = C.wave;
  const pairs = peaks.data.length / 2;
  // One bar per pixel: sample the peak buckets that fall inside each pixel column.
  const fromPx = Math.max(0, Math.floor(visibleFrom * zoom));
  const toPx = Math.min(cw, Math.ceil(visibleTo * zoom));
  for (let p = fromPx; p < toPx; p++) {
    const tA = clipIn + p / zoom;
    const tB = Math.min(clipOut, clipIn + (p + 1) / zoom);
    const a = Math.floor(tA * peaks.rate);
    const b = Math.max(a + 1, Math.ceil(tB * peaks.rate));
    let min = 0;
    let max = 0;
    for (let i = a; i < b && i < pairs; i++) {
      min = Math.min(min, peaks.data[i * 2] ?? 0);
      max = Math.max(max, peaks.data[i * 2 + 1] ?? 0);
    }
    const top = mid - (max / 127) * half;
    const bottom = mid - (min / 127) * half;
    ctx.fillRect(x + p, top, 1, Math.max(1, bottom - top));
  }
}

function clippedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  color: string,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y - 8, maxW, 16);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}
