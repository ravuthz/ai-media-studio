import { activeCueIndex, type Cue, parseSubtitles, serializeSubtitles } from "@ams/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { formatTime, parseTime } from "../../lib/format";
import { qk } from "../../lib/queries";
import { type CueSpeechView, useCueSpeech } from "../../lib/speech";
import { makeCue, newCueSlot, sortCues, subtitleTrack, useEditor } from "../../stores/editor";
import { usePlayback } from "../../stores/playback";
import { Badge, Button, cx, Panel } from "../ui";
import { StylePanel } from "./StylePanel";
import { VoicePicker } from "./VoicePicker";

export function CuePanel({ className }: { className?: string }) {
  const [tab, setTab] = useState<"cues" | "style">("cues");
  return (
    <Panel
      className={cx("min-h-0", className)}
      title={
        <span className="flex gap-3">
          {(["cues", "style"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cx(
                "uppercase",
                tab === t ? "text-zinc-100" : "text-muted hover:text-zinc-300",
              )}
            >
              {t === "cues" ? "Subtitles" : "Style & voice"}
            </button>
          ))}
        </span>
      }
    >
      {tab === "cues" ? <Cues /> : <StylePanel />}
    </Panel>
  );
}

function Cues() {
  const projectId = useEditor((s) => s.projectId) as string;
  const version = useEditor((s) => s.version);
  const timeline = useEditor((s) => s.timeline);
  const selected = useEditor((s) => s.selectedCueId);
  const track = timeline ? subtitleTrack(timeline) : undefined;
  const cues = track?.cues ?? [];
  const speech = useCueSpeech(projectId, version, timeline);
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const virtual = useVirtualizer({
    count: cues.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 96,
    overscan: 8,
    getItemKey: (i) => cues[i]?.id ?? i,
  });

  // Follow the playing cue, and scroll to a cue selected on the timeline.
  const playingIndex = usePlayback((s) => (track ? activeCueIndex(track.cues, s.time) : -1));
  const playing = usePlayback((s) => s.playing);
  useEffect(() => {
    if (playing && playingIndex >= 0) virtual.scrollToIndex(playingIndex, { align: "auto" });
  }, [playing, playingIndex, virtual]);
  useEffect(() => {
    if (!selected) return;
    const i = cues.findIndex((c) => c.id === selected);
    if (i >= 0) virtual.scrollToIndex(i, { align: "auto" });
  }, [selected, cues, virtual]);

  const counts = useMemo(() => {
    const c = { ready: 0, missing: 0, pending: 0, failed: 0 };
    for (const v of speech.values()) if (v.status in c) c[v.status as keyof typeof c]++;
    return c;
  }, [speech]);

  const generate = useMutation({
    mutationFn: async (opts: { cueIds?: string[]; force?: boolean }) => {
      await useEditor.getState().flush();
      return api<{ queued: number; reused: number }>(`/projects/${projectId}/speech`, {
        json: opts,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.speech(projectId) }),
    onError: (err) => alert(err.message),
  });

  const importFile = async (file: File) => {
    const parsed = parseSubtitles(await file.text());
    if (!parsed.length) return alert("No cues found in that file.");
    const replace =
      cues.length === 0 || confirm(`Replace the ${cues.length} existing cues? Cancel to append.`);
    useEditor.getState().edit((t) => {
      const tr = subtitleTrack(t);
      if (!tr) return;
      tr.cues = replace ? parsed : [...tr.cues, ...parsed];
      sortCues(tr);
    });
  };

  const exportAs = (format: "srt" | "vtt") => {
    const blob = new Blob([serializeSubtitles(cues, format)], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${useEditor.getState().name || "subtitles"}.${format}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const addCue = () => {
    const at = usePlayback.getState().time;
    let id = "";
    useEditor.getState().edit((t) => {
      const tr = subtitleTrack(t);
      if (!tr) return;
      const slot = newCueSlot(tr, at);
      const cue = makeCue(slot.start, slot.end);
      id = cue.id;
      tr.cues.push(cue);
      sortCues(tr);
    });
    useEditor.getState().selectCue(id);
  };

  const needsVoice = !track?.voice;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-line p-2">
        <Button size="sm" onClick={addCue}>
          + Cue
        </Button>
        <Button size="sm" variant="ghost" onClick={() => fileInput.current?.click()}>
          Import
        </Button>
        <Button size="sm" variant="ghost" disabled={!cues.length} onClick={() => exportAs("srt")}>
          SRT
        </Button>
        <Button size="sm" variant="ghost" disabled={!cues.length} onClick={() => exportAs("vtt")}>
          VTT
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".srt,.vtt,text/vtt"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = "";
          }}
        />
        <Button
          size="sm"
          variant="primary"
          className="ml-auto"
          disabled={generate.isPending || needsVoice || counts.missing + counts.failed === 0}
          title={needsVoice ? "Choose a voice in Style & voice first" : undefined}
          onClick={() => generate.mutate({})}
        >
          Generate speech
          {counts.missing + counts.failed ? ` (${counts.missing + counts.failed})` : ""}
        </Button>
      </div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[11px] text-muted">
        <span>{cues.length} cues</span>
        <span>· {counts.ready} spoken</span>
        {counts.pending > 0 && <span className="text-accent">· {counts.pending} generating</span>}
        {counts.failed > 0 && <span className="text-bad">· {counts.failed} failed</span>}
        {needsVoice && <span className="ml-auto text-warn">No voice selected</span>}
      </div>
      {needsVoice && cues.length > 0 && (
        <div className="border-b border-line p-2">
          <VoicePicker />
        </div>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        {cues.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted">
            Import an SRT/VTT file, transcribe a video from the Media panel, or add cues by hand.
          </p>
        ) : (
          <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
            {virtual.getVirtualItems().map((item) => {
              const cue = cues[item.index] as Cue;
              return (
                <div
                  key={item.key}
                  ref={virtual.measureElement}
                  data-index={item.index}
                  className="absolute inset-x-0"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <CueRow
                    cue={cue}
                    index={item.index}
                    selected={cue.id === selected}
                    playing={item.index === playingIndex}
                    speech={speech.get(cue.id)}
                    onGenerate={(force) => generate.mutate({ cueIds: [cue.id], force })}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const statusTone = {
  ready: "ok",
  pending: "info",
  failed: "bad",
  missing: "neutral",
  none: "neutral",
} as const;

const CueRow = memo(function CueRow({
  cue,
  index,
  selected,
  playing,
  speech,
  onGenerate,
}: {
  cue: Cue;
  index: number;
  selected: boolean;
  playing: boolean;
  speech: CueSpeechView | undefined;
  onGenerate: (force: boolean) => void;
}) {
  const edit = (recipe: (c: Cue) => void, group?: string) =>
    useEditor.getState().edit((t) => {
      const tr = subtitleTrack(t);
      const c = tr?.cues.find((x) => x.id === cue.id);
      if (c && tr) {
        recipe(c);
        sortCues(tr);
      }
    }, group);

  const audio = useRef<HTMLAudioElement | null>(null);
  const listen = () => {
    if (!speech?.hash) return;
    audio.current?.pause();
    audio.current = new Audio(`/api/generations/${speech.hash}/audio`);
    audio.current.playbackRate = speech.speed;
    void audio.current.play();
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: row selection mirrors the timeline; fields inside are keyboard-reachable
    <div
      onClick={() => {
        useEditor.getState().selectCue(cue.id);
        if (!usePlayback.getState().playing) usePlayback.getState().seek(cue.start);
      }}
      className={cx(
        "border-b border-line px-3 py-2",
        selected ? "bg-accent/10" : playing ? "bg-panel-2" : "hover:bg-panel-2/60",
      )}
    >
      <div className="mb-1 flex items-center gap-2 text-[11px]">
        <span className="w-8 text-muted tabular-nums">#{index + 1}</span>
        <TimeInput
          value={cue.start}
          onCommit={(v) =>
            edit((c) => {
              c.start = Math.min(v, c.end - 0.05);
            })
          }
        />
        <span className="text-muted">→</span>
        <TimeInput
          value={cue.end}
          onCommit={(v) =>
            edit((c) => {
              c.end = Math.max(v, c.start + 0.05);
            })
          }
        />
        <span className="text-muted tabular-nums">{(cue.end - cue.start).toFixed(2)}s</span>
        <div className="ml-auto flex items-center gap-1">
          {cue.speak ? (
            speech &&
            speech.status !== "none" && (
              <Badge
                tone={speech.overflows ? "warn" : statusTone[speech.status]}
                title={
                  speech.error ??
                  (speech.overflows ? "Speech is longer than the cue even at max speed" : undefined)
                }
              >
                {speech.status === "ready"
                  ? `${speech.duration?.toFixed(1)}s${speech.speed > 1.001 ? ` ×${speech.speed.toFixed(2)}` : ""}`
                  : speech.status}
              </Badge>
            )
          ) : (
            <Badge>muted</Badge>
          )}
          {speech?.status === "ready" && (
            <IconButton title="Listen" onClick={listen}>
              ▶
            </IconButton>
          )}
          {cue.speak &&
            (speech?.status === "missing" ||
              speech?.status === "failed" ||
              speech?.status === "ready") && (
              <IconButton
                title={speech.status === "ready" ? "Regenerate" : "Generate"}
                onClick={() => onGenerate(speech.status === "ready")}
              >
                ↻
              </IconButton>
            )}
          <IconButton
            title={cue.speak ? "Don't speak this cue" : "Speak this cue"}
            onClick={() =>
              edit((c) => {
                c.speak = !c.speak;
              })
            }
          >
            {cue.speak ? "🔊" : "🔇"}
          </IconButton>
          <IconButton
            title="Delete cue"
            onClick={() =>
              useEditor.getState().edit((t) => {
                const tr = subtitleTrack(t);
                if (tr) tr.cues = tr.cues.filter((c) => c.id !== cue.id);
              })
            }
          >
            ✕
          </IconButton>
        </div>
      </div>
      <CueText
        value={cue.text}
        onChange={(text) =>
          edit((c) => {
            c.text = text;
          }, `text-${cue.id}`)
        }
      />
    </div>
  );
});

function IconButton({
  children,
  title,
  onClick,
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="grid size-6 place-items-center rounded text-xs text-muted hover:bg-line hover:text-zinc-100"
    >
      {children}
    </button>
  );
}

function CueText({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Auto-grow to fit the text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the text changes
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      onChange={(e) => onChange(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      placeholder="Subtitle text"
      className="w-full resize-none overflow-hidden rounded border border-transparent bg-transparent px-1 py-0.5 text-sm leading-snug outline-none hover:border-line focus:border-accent focus:bg-bg"
    />
  );
}

function TimeInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const parsed = parseTime(draft);
    if (parsed !== null && Math.abs(parsed - value) > 0.0005) onCommit(parsed);
    setDraft(null);
  };
  return (
    <input
      value={draft ?? formatTime(value)}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      aria-label="Time"
      className={cx(
        "w-[76px] rounded border border-transparent bg-transparent px-1 font-mono tabular-nums outline-none hover:border-line focus:border-accent focus:bg-bg",
        draft !== null && parseTime(draft) === null && "text-bad",
      )}
    />
  );
}
