import {
  type SpeechRequest,
  speechHash,
  speechRequestForCue,
  subtitleTracks,
  type Timeline,
} from "@ams/core";
import { type Db, generations, queue, type Sql } from "@ams/db";
import { sql as dsql, eq, inArray } from "drizzle-orm";

export type CueSpeechStatus = "none" | "missing" | "pending" | "ready" | "failed";

export interface CueSpeech {
  cueId: string;
  status: CueSpeechStatus;
  hash: string | null;
  duration: number | null;
  error: string | null;
}

interface CueRequest {
  cueId: string;
  hash: string;
  req: SpeechRequest;
}

/** Every spoken cue in the timeline with its content hash. Cues with no voice or no text are omitted. */
export async function cueRequests(timeline: Timeline): Promise<CueRequest[]> {
  const out: CueRequest[] = [];
  for (const track of subtitleTracks(timeline)) {
    for (const cue of track.cues) {
      const req = speechRequestForCue(track, cue);
      if (req) out.push({ cueId: cue.id, hash: await speechHash(req), req });
    }
  }
  return out;
}

/** Per-cue speech state, derived from the content-addressed generations table. */
export async function speechStatus(db: Db, timeline: Timeline): Promise<CueSpeech[]> {
  const requests = await cueRequests(timeline);
  const hashes = [...new Set(requests.map((r) => r.hash))];
  const rows = hashes.length
    ? await db.select().from(generations).where(inArray(generations.hash, hashes))
    : [];
  const byHash = new Map(rows.map((r) => [r.hash, r]));
  const spoken = new Set(requests.map((r) => r.cueId));

  const result: CueSpeech[] = requests.map(({ cueId, hash }) => {
    const gen = byHash.get(hash);
    return {
      cueId,
      hash,
      status: gen ? gen.status : "missing",
      duration: gen?.duration ?? null,
      error: gen?.error ?? null,
    };
  });
  for (const track of subtitleTracks(timeline)) {
    for (const cue of track.cues) {
      if (!spoken.has(cue.id))
        result.push({ cueId: cue.id, status: "none", hash: null, duration: null, error: null });
    }
  }
  return result;
}

/**
 * Queues generation for the given cues (all spoken cues when omitted). Audio that
 * already exists is reused; identical lines across cues are generated once.
 */
export async function requestSpeech(
  db: Db,
  sql: Sql,
  opts: {
    timeline: Timeline;
    userId: string;
    projectId: string;
    cueIds?: readonly string[] | undefined;
    force?: boolean;
  },
) {
  const wanted = opts.cueIds ? new Set(opts.cueIds) : null;
  const requests = (await cueRequests(opts.timeline)).filter((r) => !wanted || wanted.has(r.cueId));
  const unique = new Map<string, SpeechRequest>();
  for (const r of requests) unique.set(r.hash, r.req);
  if (unique.size === 0) return { queued: 0, reused: 0 };

  const hashes = [...unique.keys()];
  const existing = await db.select().from(generations).where(inArray(generations.hash, hashes));
  const ready = new Set(
    existing.filter((g) => g.status === "ready" && !opts.force).map((g) => g.hash),
  );

  let queued = 0;
  for (const [hash, req] of unique) {
    if (ready.has(hash)) continue;
    await db
      .insert(generations)
      .values({ hash, kind: "speech", status: "pending", meta: { voice: req.voice } })
      .onConflictDoUpdate({
        target: generations.hash,
        set: { status: "pending", error: null, updatedAt: dsql`now()` },
        // Never knock a ready row back to pending unless asked.
        setWhere: opts.force ? undefined : dsql`${generations.status} <> 'ready'`,
      });
    await queue.enqueue(
      sql,
      "speech.generate",
      { hash, text: req.text, voice: req.voice },
      {
        userId: opts.userId,
        projectId: opts.projectId,
        dedupeKey: `speech:${hash}`,
      },
    );
    queued++;
  }
  return { queued, reused: ready.size };
}

export async function getGeneration(db: Db, hash: string) {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  return (await db.query.generations.findFirst({ where: eq(generations.hash, hash) })) ?? null;
}
