import { beforeEach, describe, expect, test } from "bun:test";
import { emptyTimeline, type SubtitleTrack, TimelineSchema } from "@ams/core";
import {
  dragSpan,
  hitTest,
  layoutRows,
  RULER_H,
  rulerStep,
} from "./components/editor/timeline-geometry";
import { formatBytes, formatTime, parseTime } from "./lib/format";
import { makeCue, newCueSlot, subtitleTrack, useEditor } from "./stores/editor";

describe("format", () => {
  test("time round-trips", () => {
    expect(formatTime(75.25)).toBe("01:15.250");
    expect(formatTime(3725, false)).toBe("1:02:05");
    expect(parseTime("01:15.250")).toBe(75.25);
    expect(parseTime("1:02:05")).toBe(3725);
    expect(parseTime("abc")).toBeNull();
  });
  test("bytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
  });
});

describe("timeline geometry", () => {
  const timeline = TimelineSchema.parse({
    tracks: [
      { id: "v", kind: "video", clips: [{ id: "c", assetId: "a", start: 1, in: 0, out: 2 }] },
      { id: "s", kind: "subtitle", cues: [{ id: "q", start: 2, end: 4, text: "x" }] },
    ],
  });
  const rows = layoutRows(timeline);

  test("rows stack under the ruler", () => {
    expect(rows[0]?.y).toBe(RULER_H);
    expect(rows[1]?.y).toBe(RULER_H + (rows[0]?.h ?? 0));
  });

  test("hits cue body and edges", () => {
    const y = (rows[1]?.y ?? 0) + 5;
    expect(hitTest(timeline, rows, 150, y, 50)?.mode).toBe("move");
    expect(hitTest(timeline, rows, 101, y, 50)?.mode).toBe("resize-start");
    expect(hitTest(timeline, rows, 199, y, 50)?.mode).toBe("resize-end");
    expect(hitTest(timeline, rows, 300, y, 50)).toBeNull();
  });

  test("clips only move", () => {
    const y = (rows[0]?.y ?? 0) + 5;
    expect(hitTest(timeline, rows, 51, y, 50)).toMatchObject({ kind: "clip", mode: "move" });
  });

  test("drag keeps spans valid", () => {
    const hit = {
      trackId: "s",
      itemId: "q",
      kind: "cue" as const,
      mode: "move" as const,
      start: 2,
      end: 4,
    };
    expect(dragSpan(hit, -5)).toEqual({ start: 0, end: 2 });
    expect(dragSpan({ ...hit, mode: "resize-start" }, 5)).toEqual({ start: 3.9, end: 4 });
    expect(dragSpan({ ...hit, mode: "resize-end" }, -5)).toEqual({ start: 2, end: 2.1 });
  });

  test("ruler steps grow as zoom shrinks", () => {
    expect(rulerStep(100)).toBe(1);
    expect(rulerStep(10)).toBe(10);
  });
});

describe("editor store", () => {
  beforeEach(() => {
    useEditor.getState().load({
      id: "p",
      name: "p",
      kind: "editor",
      version: 1,
      createdAt: "",
      updatedAt: "",
      timeline: emptyTimeline(),
    });
  });

  const cues = () => subtitleTrack(useEditor.getState().timeline as never)?.cues ?? [];

  test("edits are undoable and mark the project dirty", () => {
    useEditor.getState().edit((t) => {
      subtitleTrack(t)?.cues.push(makeCue(0, 1, "a"));
    });
    expect(cues()).toHaveLength(1);
    expect(useEditor.getState().save).toBe("dirty");
    useEditor.getState().undo();
    expect(cues()).toHaveLength(0);
    useEditor.getState().redo();
    expect(cues()).toHaveLength(1);
  });

  test("typing in one field is a single undo step", () => {
    useEditor.getState().edit((t) => {
      subtitleTrack(t)?.cues.push(makeCue(0, 1, ""));
    });
    for (const text of ["h", "he", "hel", "hello"]) {
      useEditor.getState().edit((t) => {
        const c = subtitleTrack(t)?.cues[0];
        if (c) c.text = text;
      }, "text-1");
    }
    expect(useEditor.getState().past).toHaveLength(2);
    useEditor.getState().undo();
    expect(cues()[0]?.text).toBe("");
  });

  test("no-op edits do not touch history", () => {
    useEditor.getState().edit(() => {});
    expect(useEditor.getState().past).toHaveLength(0);
    expect(useEditor.getState().save).toBe("saved");
  });

  test("new cue slot avoids the cue under the playhead", () => {
    const track = {
      ...(emptyTimeline().tracks[2] as SubtitleTrack),
      cues: [makeCue(1, 3), makeCue(4, 6)],
    };
    expect(newCueSlot(track, 2)).toEqual({ start: 3, end: 4 });
    expect(newCueSlot(track, 10)).toEqual({ start: 10, end: 12 });
  });
});
