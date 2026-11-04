import { z } from "zod";

/**
 * The timeline is the single document every surface edits. The Subtitle Editor,
 * Studio and Shorts differ only in which parts of it their UI exposes; rendering,
 * speech generation and export all read this one shape.
 *
 * Times are seconds (float). `in`/`out` are offsets inside the source asset;
 * `start` is the position on the timeline.
 */

export const TIMELINE_VERSION = 1 as const;

const id = z.string().min(1).max(64);
const seconds = z.number().finite().min(0);

export const TransitionSchema = z.object({
  type: z.enum(["none", "fade"]),
  duration: z.number().min(0).max(5).default(0.5),
});

export const VisualClipSchema = z.object({
  id,
  assetId: id,
  start: seconds,
  in: seconds.default(0),
  out: seconds,
  fit: z.enum(["contain", "cover", "stretch"]).default("contain"),
  volume: z.number().min(0).max(4).default(1),
  muted: z.boolean().default(false),
  transitionIn: TransitionSchema.optional(),
});

export const AudioClipSchema = z.object({
  id,
  assetId: id,
  start: seconds,
  in: seconds.default(0),
  out: seconds,
  volume: z.number().min(0).max(4).default(1),
  muted: z.boolean().default(false),
});

export const VoiceSchema = z.object({
  provider: z.string().min(1),
  voice: z.string().min(1),
  model: z.string().optional(),
  language: z.string().default("en"),
});

export const CueSchema = z.object({
  id,
  start: seconds,
  end: seconds,
  text: z.string().max(5000),
  /** Overrides the track's default voice for this cue. */
  voice: VoiceSchema.optional(),
  /** When false the cue is shown but never spoken. */
  speak: z.boolean().default(true),
});

export const SubtitleStyleSchema = z.object({
  fontFamily: z.string().default("Kantumruy Pro"),
  fontSize: z.number().min(8).max(400).default(48),
  bold: z.boolean().default(false),
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#FFFFFF"),
  outlineColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#000000"),
  outline: z.number().min(0).max(20).default(3),
  shadow: z.number().min(0).max(20).default(0),
  /** Numpad layout: 1-3 bottom, 4-6 middle, 7-9 top. */
  alignment: z.number().int().min(1).max(9).default(2),
  marginV: z.number().min(0).max(1000).default(60),
  box: z.boolean().default(false),
  boxColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#000000"),
  boxOpacity: z.number().min(0).max(1).default(0.6),
});

export const SpeechFitSchema = z.object({
  /** `tempo`: time-stretch generated audio to fit the cue; `none`: play as generated. */
  mode: z.enum(["tempo", "none"]).default("tempo"),
  minSpeed: z.number().min(0.5).max(1).default(1),
  maxSpeed: z.number().min(1).max(2).default(1.5),
});

const trackBase = {
  id,
  name: z.string().max(100).default(""),
  muted: z.boolean().default(false),
  volume: z.number().min(0).max(4).default(1),
};

export const VideoTrackSchema = z.object({
  ...trackBase,
  kind: z.literal("video"),
  clips: z.array(VisualClipSchema).default([]),
});

export const AudioTrackSchema = z.object({
  ...trackBase,
  kind: z.literal("audio"),
  clips: z.array(AudioClipSchema).default([]),
});

export const SubtitleTrackSchema = z.object({
  ...trackBase,
  kind: z.literal("subtitle"),
  cues: z.array(CueSchema).default([]),
  burn: z.boolean().default(true),
  style: SubtitleStyleSchema.default(SubtitleStyleSchema.parse({})),
  /** Default voice for cues without their own. */
  voice: VoiceSchema.optional(),
  speech: z
    .object({
      enabled: z.boolean().default(true),
      fit: SpeechFitSchema.default(SpeechFitSchema.parse({})),
    })
    .default({ enabled: true, fit: SpeechFitSchema.parse({}) }),
});

export const TrackSchema = z.discriminatedUnion("kind", [
  VideoTrackSchema,
  AudioTrackSchema,
  SubtitleTrackSchema,
]);

export const CanvasSchema = z.object({
  width: z.number().int().min(16).max(7680).default(1920),
  height: z.number().int().min(16).max(7680).default(1080),
  fps: z.number().min(1).max(120).default(30),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#000000"),
});

export const TimelineSchema = z.object({
  version: z.literal(TIMELINE_VERSION).default(TIMELINE_VERSION),
  canvas: CanvasSchema.default(CanvasSchema.parse({})),
  /** Tracks are drawn bottom-up: later video tracks sit on top of earlier ones. */
  tracks: z.array(TrackSchema).default([]),
});

export type Transition = z.infer<typeof TransitionSchema>;
export type VisualClip = z.infer<typeof VisualClipSchema>;
export type AudioClip = z.infer<typeof AudioClipSchema>;
export type Voice = z.infer<typeof VoiceSchema>;
export type Cue = z.infer<typeof CueSchema>;
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;
export type SpeechFit = z.infer<typeof SpeechFitSchema>;
export type VideoTrack = z.infer<typeof VideoTrackSchema>;
export type AudioTrack = z.infer<typeof AudioTrackSchema>;
export type SubtitleTrack = z.infer<typeof SubtitleTrackSchema>;
export type Track = z.infer<typeof TrackSchema>;
export type Canvas = z.infer<typeof CanvasSchema>;
export type Timeline = z.infer<typeof TimelineSchema>;

export const ASPECT_PRESETS = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
} as const;
export type AspectPreset = keyof typeof ASPECT_PRESETS;

export function emptyTimeline(aspect: AspectPreset = "16:9"): Timeline {
  return TimelineSchema.parse({
    canvas: ASPECT_PRESETS[aspect],
    tracks: [
      { id: "v1", kind: "video", name: "Video" },
      { id: "a1", kind: "audio", name: "Music" },
      { id: "s1", kind: "subtitle", name: "Subtitles" },
    ],
  });
}

/** End time of the last thing on the timeline. */
export function timelineDuration(timeline: Timeline): number {
  let end = 0;
  for (const track of timeline.tracks) {
    if (track.kind === "subtitle") {
      for (const cue of track.cues) end = Math.max(end, cue.end);
    } else {
      for (const clip of track.clips) end = Math.max(end, clip.start + (clip.out - clip.in));
    }
  }
  return end;
}

export function subtitleTracks(timeline: Timeline): SubtitleTrack[] {
  return timeline.tracks.filter((t): t is SubtitleTrack => t.kind === "subtitle");
}

export function cueVoice(track: SubtitleTrack, cue: Cue): Voice | undefined {
  return cue.voice ?? track.voice;
}

export function newId(prefix = ""): string {
  const raw = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  return prefix ? `${prefix}_${raw}` : raw;
}
