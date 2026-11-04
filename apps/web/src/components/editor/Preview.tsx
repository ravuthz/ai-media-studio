import { activeCueIndex, type SubtitleStyle, type Timeline, type VisualClip } from "@ams/core";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useAssets } from "../../lib/queries";
import { useCueSpeech } from "../../lib/speech";
import type { Asset } from "../../lib/types";
import { subtitleTrack, trackOf, useEditor } from "../../stores/editor";
import { usePlayback } from "../../stores/playback";

interface Active {
  visual: { clip: VisualClip; asset: Asset; volume: number; muted: boolean } | null;
  music: { start: number; in: number; asset: Asset; volume: number } | null;
}

function findActive(timeline: Timeline, assets: Map<string, Asset>, t: number): Active {
  let visual: Active["visual"] = null;
  // Later video tracks draw on top.
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      const asset = assets.get(clip.assetId);
      if (asset && t >= clip.start && t < clip.start + clip.out - clip.in) {
        visual = {
          clip,
          asset,
          volume: clip.volume * track.volume,
          muted: clip.muted || track.muted,
        };
      }
    }
  }
  let music: Active["music"] = null;
  const audio = trackOf(timeline, "audio");
  if (audio && !audio.muted) {
    for (const clip of audio.clips) {
      const asset = assets.get(clip.assetId);
      if (asset && !clip.muted && t >= clip.start && t < clip.start + clip.out - clip.in) {
        music = {
          start: clip.start,
          in: clip.in,
          asset,
          volume: Math.min(1, clip.volume * audio.volume),
        };
      }
    }
  }
  return { visual, music };
}

const mediaUrl = (a: Asset) =>
  a.proxyKey ? `/api/assets/${a.id}/proxy` : `/api/assets/${a.id}/file`;

/** Keeps a media element on the transport clock: seek on drift, follow play/pause. */
function follow(el: HTMLMediaElement, mediaTime: number, playing: boolean, rate = 1) {
  const drift = Math.abs(el.currentTime - mediaTime);
  if (drift > (playing ? 0.3 : 0.04)) el.currentTime = Math.max(0, mediaTime);
  if (el.playbackRate !== rate) el.playbackRate = rate;
  if (playing && el.paused) void el.play().catch(() => {});
  if (!playing && !el.paused) el.pause();
}

export function Preview() {
  const projectId = useEditor((s) => s.projectId) as string;
  const version = useEditor((s) => s.version);
  const timeline = useEditor((s) => s.timeline) as Timeline;
  const { data: assetList } = useAssets(projectId);
  const assets = useMemo(() => new Map((assetList ?? []).map((a) => [a.id, a])), [assetList]);
  const speech = useCueSpeech(projectId, version, timeline);

  const videoRef = useRef<HTMLVideoElement>(null);
  const musicRef = useRef<HTMLAudioElement>(null);
  const speechRef = useRef<HTMLAudioElement>(null);
  const [active, setActive] = useState<Active>({ visual: null, music: null });
  const [cueText, setCueText] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  // Fit the canvas into the available space, keeping its aspect ratio.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setScale(Math.min(width / timeline.canvas.width, height / timeline.canvas.height));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [timeline.canvas.width, timeline.canvas.height]);

  // Per-frame sync, outside React rendering.
  useEffect(() => {
    let lastVisual: string | null = null;
    let lastMusic: string | null = null;
    let lastCue: string | null = null;
    let lastSpeech: string | null = null;
    const sync = () => {
      const { time, playing } = usePlayback.getState();
      const a = findActive(timeline, assets, time);
      const visualKey = a.visual ? `${a.visual.clip.id}:${a.visual.asset.id}` : null;
      const musicKey = a.music ? `${a.music.asset.id}:${a.music.start}` : null;
      if (visualKey !== lastVisual || musicKey !== lastMusic) {
        lastVisual = visualKey;
        lastMusic = musicKey;
        setActive(a);
      }
      const video = videoRef.current;
      if (video && a.visual && a.visual.asset.kind === "video") {
        video.volume = Math.min(1, a.visual.volume);
        video.muted = a.visual.muted;
        follow(video, a.visual.clip.in + (time - a.visual.clip.start), playing);
      }
      const music = musicRef.current;
      if (music) {
        if (a.music) {
          music.volume = a.music.volume;
          follow(music, a.music.in + (time - a.music.start), playing);
        } else if (!music.paused) music.pause();
      }

      const track = subtitleTrack(timeline);
      const i = track ? activeCueIndex(track.cues, time) : -1;
      const cue = i >= 0 ? track?.cues[i] : undefined;
      const text = cue?.text ?? null;
      if ((cue?.id ?? null) !== lastCue) {
        lastCue = cue?.id ?? null;
        setCueText(text);
      }
      const say = cue ? speech.get(cue.id) : undefined;
      const el = speechRef.current;
      if (el) {
        const audible =
          cue &&
          say?.status === "ready" &&
          say.hash &&
          track &&
          !track.muted &&
          track.speech.enabled;
        if (audible && cue && say?.hash) {
          const src = `/api/generations/${say.hash}/audio`;
          if (lastSpeech !== src) {
            lastSpeech = src;
            el.src = src;
          }
          el.volume = Math.min(1, track?.volume ?? 1);
          const mediaTime = (time - cue.start) * say.speed;
          if (say.duration && mediaTime < say.duration) follow(el, mediaTime, playing, say.speed);
          else if (!el.paused) el.pause();
        } else if (!el.paused) el.pause();
      }
    };
    sync();
    const unsub = usePlayback.subscribe(sync);
    return () => {
      unsub();
      videoRef.current?.pause();
      musicRef.current?.pause();
      speechRef.current?.pause();
    };
  }, [timeline, assets, speech]);

  const track = subtitleTrack(timeline);
  const { width, height } = timeline.canvas;

  return (
    <div
      ref={box}
      className="relative grid min-h-0 min-w-0 place-items-center overflow-hidden bg-black/60 p-4"
    >
      <div
        className="relative overflow-hidden shadow-2xl"
        style={{
          width: width * scale,
          height: height * scale,
          background: timeline.canvas.background,
        }}
      >
        {active.visual?.asset.kind === "video" && (
          // biome-ignore lint/a11y/useMediaCaption: captions are the subtitle overlay below
          <video
            ref={videoRef}
            key={active.visual.asset.id}
            src={mediaUrl(active.visual.asset)}
            className="absolute inset-0 size-full"
            style={{ objectFit: fitToObject(active.visual.clip.fit) }}
            preload="auto"
            playsInline
          />
        )}
        {active.visual?.asset.kind === "image" && (
          <img
            src={`/api/assets/${active.visual.asset.id}/file`}
            alt=""
            className="absolute inset-0 size-full"
            style={{ objectFit: fitToObject(active.visual.clip.fit) }}
          />
        )}
        {cueText && track?.burn !== false && track && (
          <SubtitleOverlay text={cueText} style={track.style} scale={scale} />
        )}
        {!active.visual && !cueText && (
          <div className="absolute inset-0 grid place-items-center text-sm text-muted">
            Nothing on the timeline here
          </div>
        )}
      </div>
      {/* biome-ignore lint/a11y/useMediaCaption: background music, not speech */}
      <audio
        ref={musicRef}
        src={active.music ? mediaUrl(active.music.asset) : undefined}
        preload="auto"
      />
      {/* biome-ignore lint/a11y/useMediaCaption: speech is captioned by the subtitle overlay */}
      <audio ref={speechRef} preload="auto" />
    </div>
  );
}

const fitToObject = (fit: VisualClip["fit"]) =>
  fit === "cover" ? "cover" : fit === "stretch" ? "fill" : "contain";

/** CSS approximation of the ASS style libass burns in (same fonts, size, outline, placement). */
function SubtitleOverlay({
  text,
  style,
  scale,
}: {
  text: string;
  style: SubtitleStyle;
  scale: number;
}) {
  const col = (style.alignment - 1) % 3; // 0 left, 1 center, 2 right
  const row = Math.floor((style.alignment - 1) / 3); // 0 bottom, 1 middle, 2 top
  const outline = style.outline * scale;
  const css: CSSProperties = {
    fontFamily: `"${style.fontFamily}", "Kantumruy Pro", sans-serif`,
    fontSize: style.fontSize * scale,
    fontWeight: style.bold ? 700 : 400,
    color: style.primaryColor,
    lineHeight: 1.25,
    whiteSpace: "pre-wrap",
    textAlign: (["left", "center", "right"] as const)[col],
    padding: style.box ? `${outline + 2}px ${outline * 2 + 4}px` : 0,
    background: style.box ? hexAlpha(style.boxColor, style.boxOpacity) : undefined,
    WebkitTextStroke:
      !style.box && outline > 0 ? `${outline * 2}px ${style.outlineColor}` : undefined,
    paintOrder: "stroke fill",
    textShadow:
      style.shadow > 0
        ? `${style.shadow * scale}px ${style.shadow * scale}px 0 rgba(0,0,0,.5)`
        : undefined,
  };
  const margin = style.marginV * scale;
  return (
    <div
      className="pointer-events-none absolute inset-x-0 flex px-[3%]"
      style={{
        justifyContent: (["flex-start", "center", "flex-end"] as const)[col],
        ...(row === 0
          ? { bottom: margin }
          : row === 2
            ? { top: margin }
            : { top: "50%", transform: "translateY(-50%)" }),
      }}
    >
      <span style={css}>{text}</span>
    </div>
  );
}

function hexAlpha(hex: string, alpha: number) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
