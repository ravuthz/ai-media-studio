import { cueVoice, fitSpeed, speechHash, speechRequestForCue, type Timeline } from "@ams/core";
import { useEffect, useMemo, useState } from "react";
import { subtitleTrack } from "../stores/editor";
import { useSpeech } from "./queries";
import type { CueSpeech, CueSpeechStatus } from "./types";

/** Hashes are pure functions of text + voice: memoise across renders and edits. */
const hashCache = new Map<string, Promise<string>>();

function cachedHash(text: string, voice: unknown, compute: () => Promise<string>) {
  const key = JSON.stringify([text, voice]);
  let p = hashCache.get(key);
  if (!p) {
    p = compute();
    hashCache.set(key, p);
    if (hashCache.size > 20_000) hashCache.delete(hashCache.keys().next().value as string);
  }
  return p;
}

/** cueId → content hash of what it would say, for the timeline as edited (not as saved). */
export function useCueHashes(timeline: Timeline | null): Map<string, string> {
  const [hashes, setHashes] = useState(new Map<string, string>());
  useEffect(() => {
    if (!timeline) return;
    const track = subtitleTrack(timeline);
    if (!track) return;
    let alive = true;
    void Promise.all(
      track.cues.map(async (cue) => {
        const req = speechRequestForCue(track, cue);
        if (!req) return null;
        const hash = await cachedHash(req.text, cueVoice(track, cue), () => speechHash(req));
        return [cue.id, hash] as const;
      }),
    ).then((pairs) => {
      if (alive)
        setHashes(new Map(pairs.filter((p): p is readonly [string, string] => p !== null)));
    });
    return () => {
      alive = false;
    };
  }, [timeline]);
  return hashes;
}

export interface CueSpeechView {
  status: CueSpeechStatus;
  hash: string | null;
  duration: number | null;
  error: string | null;
  /** Playback speed needed to fit the cue (from @ams/core fitSpeed). */
  speed: number;
  /** True when speech still overruns the cue at max speed. */
  overflows: boolean;
}

/**
 * Speech state per cue for the CURRENT edits: the server reports by hash, the
 * client maps its own hashes onto that. Editing a cue's text flips it to
 * "missing" immediately, before any save.
 */
export function useCueSpeech(projectId: string, version: number, timeline: Timeline | null) {
  const hashes = useCueHashes(timeline);
  const { data } = useSpeech(projectId, version);
  return useMemo(() => {
    const byHash = new Map<string, CueSpeech>();
    for (const c of data ?? []) if (c.hash) byHash.set(c.hash, c);
    const out = new Map<string, CueSpeechView>();
    const track = timeline ? subtitleTrack(timeline) : undefined;
    if (!track) return out;
    for (const cue of track.cues) {
      const hash = hashes.get(cue.id) ?? null;
      const known = hash ? byHash.get(hash) : undefined;
      const status: CueSpeechStatus = !hash
        ? speechRequestForCue(track, cue)
          ? "missing"
          : "none"
        : (known?.status ?? "missing");
      const duration = known?.duration ?? null;
      const speed = duration ? fitSpeed(duration, cue, track.speech.fit) : 1;
      out.set(cue.id, {
        status,
        hash,
        duration,
        error: known?.error ?? null,
        speed,
        overflows: duration !== null && duration / speed > cue.end - cue.start + 0.05,
      });
    }
    return out;
  }, [data, hashes, timeline]);
}
