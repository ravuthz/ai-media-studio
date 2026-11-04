import { type Cue, CueSchema, newId } from "./timeline";

/** Subtitle file formats: parse to cues, serialize from cues. Pure, runs anywhere. */

export type SubtitleFormat = "srt" | "vtt";

const TIMESTAMP = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

export function parseTimestamp(value: string): number {
  const m = TIMESTAMP.exec(value.trim());
  if (!m) throw new Error(`Invalid timestamp: ${value}`);
  const [, h = "0", min = "0", s = "0", frac = "0"] = m;
  return Number(h) * 3600 + Number(min) * 60 + Number(s) + Number(frac.padEnd(3, "0")) / 1000;
}

export function formatTimestamp(seconds: number, format: SubtitleFormat): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const sep = format === "srt" ? "," : ".";
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${sep}${pad(ms, 3)}`;
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** Parses SRT or WebVTT. Format is detected from the content. Blocks without a valid timing line are skipped. */
export function parseSubtitles(content: string): Cue[] {
  const text = content.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const blocks = text.split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const timingIndex = lines.findIndex((l) => l.includes("-->"));
    if (timingIndex === -1) continue;
    const timing = lines[timingIndex] ?? "";
    const [rawStart, rawEnd] = timing.split("-->");
    if (!rawStart || !rawEnd) continue;
    let start: number;
    let end: number;
    try {
      start = parseTimestamp(rawStart);
      // VTT allows cue settings after the end time ("00:01.000 align:start").
      end = parseTimestamp(rawEnd.trim().split(/\s+/)[0] ?? "");
    } catch {
      continue;
    }
    const body = lines
      .slice(timingIndex + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (end <= start) end = start + 0.5;
    cues.push(CueSchema.parse({ id: newId("cue"), start, end, text: body }));
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function serializeSubtitles(cues: readonly Cue[], format: SubtitleFormat): string {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const body = sorted
    .map((cue, i) => {
      const timing = `${formatTimestamp(cue.start, format)} --> ${formatTimestamp(cue.end, format)}`;
      return format === "srt" ? `${i + 1}\n${timing}\n${cue.text}` : `${timing}\n${cue.text}`;
    })
    .join("\n\n");
  return format === "vtt" ? `WEBVTT\n\n${body}\n` : `${body}\n`;
}

/** Index of the cue showing at `time`, or -1. Cues must be sorted by start. Binary search: O(log n). */
export function activeCueIndex(cues: readonly Cue[], time: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (!cue) break;
    if (time < cue.start) hi = mid - 1;
    else if (time >= cue.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}
