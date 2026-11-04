import { fitSpeed } from "./speech";
import type { Canvas, SubtitleTrack, Timeline, VisualClip } from "./timeline";
import { timelineDuration } from "./timeline";

/**
 * Turns a timeline into one ffmpeg invocation. Pure: the caller resolves assets
 * to local paths, pre-mixes speech into a single stem and writes the ASS files.
 *
 * Graph shape:
 *   color base ─► overlay(clip 1) ─► overlay(clip 2) … ─► ass(sub 1) … ─► [vout]
 *   clip audio ┐
 *   music      ├─► amix ─► [aout]
 *   speech stem┘
 */

export interface ResolvedAsset {
  path: string;
  kind: "video" | "image" | "audio";
  hasAudio: boolean;
}

export type VideoEncoder = "libx264" | "h264_videotoolbox" | "h264_nvenc";

export interface RenderPlanInput {
  timeline: Timeline;
  assets: Readonly<Record<string, ResolvedAsset>>;
  /** Pre-mixed speech, already placed at absolute timeline times. */
  speechStem?: { path: string; volume: number } | undefined;
  /** One ASS file per burned subtitle track, bottom to top. */
  assFiles?: readonly string[];
  fontsDir?: string | undefined;
  output: string;
  encoder?: VideoEncoder;
  /** Caps output height (keeps aspect). Used for previews. */
  maxHeight?: number | undefined;
}

export interface RenderPlan {
  inputs: string[][];
  filterGraph: string;
  outputArgs: string[];
  duration: number;
}

const SAFE_PATH = /^[\w\-./ @+]+$/;

/** Paths go inside quoted filter options; reject anything that could break out. */
export function filterPath(path: string): string {
  if (!SAFE_PATH.test(path)) throw new Error(`Unsafe path for filter graph: ${path}`);
  return `'${path}'`;
}

const num = (n: number) => Number(n.toFixed(4)).toString();
const hexColor = (hex: string) => `0x${hex.slice(1)}`;

function fitFilter(fit: VisualClip["fit"], canvas: Canvas): string {
  const { width: w, height: h } = canvas;
  switch (fit) {
    case "cover":
      return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},format=yuva420p`;
    case "stretch":
      return `scale=${w}:${h},format=yuva420p`;
    default:
      return `scale=${w}:${h}:force_original_aspect_ratio=decrease,format=yuva420p,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0`;
  }
}

function encoderArgs(encoder: VideoEncoder): string[] {
  switch (encoder) {
    case "h264_videotoolbox":
      return ["-c:v", "h264_videotoolbox", "-b:v", "10M", "-allow_sw", "1"];
    case "h264_nvenc":
      return ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21"];
    default:
      return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"];
  }
}

export function buildRenderPlan(input: RenderPlanInput): RenderPlan {
  const { timeline, assets } = input;
  const canvas = timeline.canvas;
  const duration = Math.max(0.1, timelineDuration(timeline));
  const inputs: string[][] = [];
  const filters: string[] = [];
  const audioLabels: string[] = [];

  const addInput = (args: string[]) => {
    inputs.push(args);
    return inputs.length - 1;
  };

  // Base canvas.
  const base = addInput([
    "-f",
    "lavfi",
    "-i",
    `color=c=${hexColor(canvas.background)}:s=${canvas.width}x${canvas.height}:r=${num(canvas.fps)}:d=${num(duration)}`,
  ]);
  let videoLabel = `${base}:v`;
  let overlayCount = 0;

  const audioChain = (idx: number, start: number, volume: number) => {
    const label = `a${audioLabels.length}`;
    filters.push(
      `[${idx}:a]asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume=${num(volume)},adelay=${Math.round(start * 1000)}:all=1[${label}]`,
    );
    audioLabels.push(label);
  };

  for (const track of timeline.tracks) {
    if (track.kind === "subtitle") continue;
    const resolve = (assetId: string) => {
      const asset = assets[assetId];
      if (!asset) throw new Error(`Asset ${assetId} is not resolved`);
      return asset;
    };

    if (track.kind === "audio") {
      for (const clip of track.clips) {
        const asset = resolve(clip.assetId);
        const length = clip.out - clip.in;
        if (length <= 0 || track.muted || clip.muted || !asset.hasAudio) continue;
        const idx = addInput(["-ss", num(clip.in), "-t", num(length), "-i", asset.path]);
        audioChain(idx, clip.start, track.volume * clip.volume);
      }
      continue;
    }

    for (const clip of track.clips) {
      const asset = resolve(clip.assetId);
      const length = clip.out - clip.in;
      if (length <= 0) continue;

      // Input-side seeking (-ss before -i) is fast: ffmpeg jumps to the nearest keyframe.
      const idx =
        asset.kind === "image"
          ? addInput([
              "-loop",
              "1",
              "-framerate",
              num(canvas.fps),
              "-t",
              num(length),
              "-i",
              asset.path,
            ])
          : addInput(["-ss", num(clip.in), "-t", num(length), "-i", asset.path]);

      const steps = [
        "setpts=PTS-STARTPTS",
        fitFilter(clip.fit, canvas),
        "setsar=1",
        `fps=${num(canvas.fps)}`,
      ];
      if (clip.transitionIn?.type === "fade" && clip.transitionIn.duration > 0) {
        steps.push(`fade=t=in:st=0:d=${num(clip.transitionIn.duration)}:alpha=1`);
      }
      // Shift the clip to its timeline position; overlay passes the base through outside it.
      steps.push(`setpts=PTS+${num(clip.start)}/TB`);
      const clipLabel = `v${overlayCount}`;
      filters.push(`[${idx}:v]${steps.join(",")}[${clipLabel}]`);
      const outLabel = `o${overlayCount}`;
      filters.push(`[${videoLabel}][${clipLabel}]overlay=eof_action=pass:format=auto[${outLabel}]`);
      videoLabel = outLabel;
      overlayCount++;

      if (asset.kind === "video" && asset.hasAudio && !track.muted && !clip.muted) {
        audioChain(idx, clip.start, track.volume * clip.volume);
      }
    }
  }

  if (input.speechStem) {
    const idx = addInput(["-i", input.speechStem.path]);
    audioChain(idx, 0, input.speechStem.volume);
  }

  // Subtitles burn on top of everything.
  (input.assFiles ?? []).forEach((file, i) => {
    const fonts = input.fontsDir ? `:fontsdir=${filterPath(input.fontsDir)}` : "";
    filters.push(`[${videoLabel}]ass=filename=${filterPath(file)}${fonts}[s${i}]`);
    videoLabel = `s${i}`;
  });

  const scale =
    input.maxHeight && input.maxHeight < canvas.height ? `,scale=-2:${input.maxHeight}` : "";
  filters.push(`[${videoLabel}]format=yuv420p${scale}[vout]`);

  if (audioLabels.length === 0) {
    const idx = addInput(["-f", "lavfi", "-t", num(duration), "-i", "anullsrc=r=48000:cl=stereo"]);
    filters.push(`[${idx}:a]anull[aout]`);
  } else {
    const head =
      audioLabels.length === 1
        ? `[${audioLabels[0]}]`
        : `${audioLabels.map((l) => `[${l}]`).join("")}amix=inputs=${audioLabels.length}:normalize=0:dropout_transition=0,`;
    filters.push(`${head}apad,atrim=end=${num(duration)},alimiter=limit=0.95[aout]`);
  }

  const outputArgs = [
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    ...encoderArgs(input.encoder ?? "libx264"),
    "-r",
    num(canvas.fps),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-t",
    num(duration),
    "-movflags",
    "+faststart",
    input.output,
  ];

  return { inputs, filterGraph: filters.join(";\n"), outputArgs, duration };
}

/** Full ffmpeg argv. Long graphs go through a script file to stay under argv limits. */
export function renderArgs(plan: RenderPlan, opts: { graphFile?: string } = {}): string[] {
  return [
    "-hide_banner",
    "-nostats",
    "-y",
    "-progress",
    "pipe:1",
    ...plan.inputs.flat(),
    ...(opts.graphFile
      ? ["-/filter_complex", opts.graphFile]
      : ["-filter_complex", plan.filterGraph]),
    ...plan.outputArgs,
  ];
}

export interface SpeechPlacement {
  cueId: string;
  hash: string;
  path: string;
  start: number;
  speed: number;
  volume: number;
}

/**
 * Where each generated speech clip lands and how fast it plays. Cues whose audio
 * is not generated yet are skipped (and reported by the caller).
 */
export function speechPlacements(
  track: SubtitleTrack,
  cueHashes: ReadonlyMap<string, string>,
  generations: ReadonlyMap<string, { path: string; duration: number }>,
): SpeechPlacement[] {
  if (track.muted || !track.speech.enabled) return [];
  const out: SpeechPlacement[] = [];
  for (const cue of track.cues) {
    const hash = cueHashes.get(cue.id);
    if (!hash) continue;
    const gen = generations.get(hash);
    if (!gen) continue;
    out.push({
      cueId: cue.id,
      hash,
      path: gen.path,
      start: cue.start,
      speed: fitSpeed(gen.duration, cue, track.speech.fit),
      volume: track.volume,
    });
  }
  return out;
}

/** Progress (0–1) from ffmpeg `-progress` key=value output. */
export function parseProgress(line: string, duration: number): number | null {
  const m = /^out_time_us=(\d+)/.exec(line.trim()) ?? /^out_time_ms=(\d+)/.exec(line.trim());
  if (!m?.[1] || duration <= 0) return null;
  const seconds = Number(m[1]) / 1_000_000;
  return Math.min(1, Math.max(0, seconds / duration));
}
