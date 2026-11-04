import { newId } from "@ams/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { api, upload } from "../../lib/api";
import { useLiveJobs } from "../../lib/events";
import { formatBytes, formatTime, relativeTime } from "../../lib/format";
import { qk, useAssets, useRenders } from "../../lib/queries";
import type { Asset, JobRow } from "../../lib/types";
import { makeCue, subtitleTrack, trackOf, useEditor } from "../../stores/editor";
import { Badge, Button, cx, Panel, Progress } from "../ui";

export function MediaPanel({ className }: { className?: string }) {
  return (
    <div className={cx("flex min-h-0 flex-col border-line", className)}>
      <Assets />
      <Renders />
    </div>
  );
}

function Assets() {
  const projectId = useEditor((s) => s.projectId) as string;
  const { data: assets } = useAssets(projectId);
  const qc = useQueryClient();
  const [uploads, setUploads] = useState<
    { id: string; name: string; progress: number; error?: string }[]
  >([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const start = (files: FileList | File[]) => {
    for (const file of files) {
      const id = newId();
      setUploads((u) => [...u, { id, name: file.name, progress: 0 }]);
      upload<{ asset: Asset }>(`/projects/${projectId}/assets`, file, (progress) =>
        setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress } : x))),
      )
        .then(() => {
          setUploads((u) => u.filter((x) => x.id !== id));
          void qc.invalidateQueries({ queryKey: qk.assets(projectId) });
        })
        .catch((err: Error) =>
          setUploads((u) => u.map((x) => (x.id === id ? { ...x, error: err.message } : x))),
        );
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) start(e.dataTransfer.files);
  };

  return (
    <Panel
      title="Media"
      className="min-h-0 flex-1"
      actions={
        <Button size="sm" variant="ghost" onClick={() => input.current?.click()}>
          Upload
        </Button>
      }
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept="video/*,audio/*,image/*"
        onChange={(e) => e.target.files && start(e.target.files)}
      />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target; the Upload button is the accessible path */}
      <div
        className={cx(
          "min-h-0 flex-1 overflow-y-auto p-2",
          dragging && "bg-accent/10 outline-2 -outline-offset-4 outline-dashed outline-accent",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {uploads.map((u) => (
          <div key={u.id} className="mb-2 rounded-md border border-line p-2 text-xs">
            <div className="mb-1 truncate">{u.name}</div>
            {u.error ? (
              <span className="text-bad">{u.error}</span>
            ) : (
              <Progress value={u.progress} />
            )}
          </div>
        ))}
        {assets?.map((a) => (
          <AssetRow key={a.id} asset={a} />
        ))}
        {!assets?.length && !uploads.length && (
          <p className="p-3 text-center text-xs text-muted">Drop a video, audio or image here.</p>
        )}
      </div>
    </Panel>
  );
}

function AssetRow({ asset }: { asset: Asset }) {
  const projectId = useEditor((s) => s.projectId) as string;
  const qc = useQueryClient();
  const [sttJob, setSttJob] = useState<string | null>(null);
  const sttEvent = useLiveJobs((s) => (sttJob ? s.jobs[sttJob] : undefined));

  const addToTimeline = () => {
    const duration = asset.meta.duration ?? 5;
    useEditor.getState().edit((t) => {
      const kind = asset.kind === "audio" ? "audio" : "video";
      const track = trackOf(t, kind);
      if (!track) return;
      const start = track.clips.reduce((end, c) => Math.max(end, c.start + c.out - c.in), 0);
      if (kind === "video") {
        trackOf(t, "video")?.clips.push({
          id: newId("clip"),
          assetId: asset.id,
          start,
          in: 0,
          out: duration,
          fit: "contain",
          volume: 1,
          muted: false,
        });
      } else {
        trackOf(t, "audio")?.clips.push({
          id: newId("clip"),
          assetId: asset.id,
          start,
          in: 0,
          out: duration,
          volume: 0.5,
          muted: false,
        });
      }
    });
  };

  const transcribe = useMutation({
    mutationFn: async () => {
      const language =
        prompt("Spoken language code (e.g. en, km). Leave empty to auto-detect.") ?? undefined;
      return api<{ job: JobRow }>(`/projects/${projectId}/transcribe`, {
        json: { assetId: asset.id, language: language || undefined },
      });
    },
    onSuccess: ({ job }) => setSttJob(job.id),
    onError: (err) => alert(err.message),
  });

  // When transcription finishes, merge its cues into the timeline.
  useEffect(() => {
    if (!sttJob || !sttEvent) return;
    if (sttEvent.status === "failed") {
      alert(`Transcription failed: ${sttEvent.error ?? "unknown error"}`);
      setSttJob(null);
    }
    if (sttEvent.status !== "succeeded") return;
    setSttJob(null);
    void api<{ job: JobRow }>(`/jobs/${sttJob}`).then(({ job }) => {
      const cues =
        (job.result?.cues as { start: number; end: number; text: string }[] | undefined) ?? [];
      const timeline = useEditor.getState().timeline;
      const existing = timeline ? (subtitleTrack(timeline)?.cues.length ?? 0) : 0;
      if (
        existing &&
        !confirm(`Replace ${existing} existing cues with ${cues.length} transcribed cues?`)
      )
        return;
      useEditor.getState().edit((t) => {
        const track = subtitleTrack(t);
        if (track) track.cues = cues.map((c) => makeCue(c.start, c.end, c.text));
      });
    });
  }, [sttEvent, sttJob]);

  const remove = useMutation({
    mutationFn: () => api(`/assets/${asset.id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.assets(projectId) }),
  });

  const status =
    asset.status === "ready" ? null : asset.status === "failed" ? (
      <Badge tone="bad" title={asset.error ?? undefined}>
        failed
      </Badge>
    ) : (
      <Badge tone="info">processing…</Badge>
    );

  return (
    <div className="group mb-2 rounded-md border border-line bg-panel-2 p-2 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium" title={asset.originalName}>
            {asset.originalName}
          </div>
          <div className="text-muted">
            {asset.kind} · {formatBytes(asset.sizeBytes)}
            {asset.meta.duration ? ` · ${formatTime(asset.meta.duration, false)}` : ""}
            {asset.meta.width ? ` · ${asset.meta.width}×${asset.meta.height}` : ""}
          </div>
        </div>
        {status}
      </div>
      {asset.status === "ready" && (
        <div className="mt-2 flex flex-wrap gap-1">
          <Button size="sm" onClick={addToTimeline}>
            Add to timeline
          </Button>
          {asset.kind !== "image" && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => transcribe.mutate()}
              disabled={Boolean(sttJob)}
            >
              {sttJob
                ? `Transcribing ${Math.round((sttEvent?.progress ?? 0) * 100)}%`
                : "Transcribe"}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto opacity-0 group-hover:opacity-100"
            onClick={() => confirm("Delete this file?") && remove.mutate()}
          >
            Delete
          </Button>
        </div>
      )}
    </div>
  );
}

function Renders() {
  const projectId = useEditor((s) => s.projectId) as string;
  const { data: renders } = useRenders(projectId);
  const qc = useQueryClient();
  const running = useLiveJobs((s) =>
    Object.values(s.jobs).find(
      (j) => j.kind === "render" && j.projectId === projectId && j.status === "running",
    ),
  );
  const remove = useMutation({
    mutationFn: (id: string) => api(`/renders/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.renders(projectId) }),
  });
  if (!renders?.length) return null;
  return (
    <Panel title="Exports" className="max-h-[40%] border-t">
      <ul className="min-h-0 overflow-y-auto p-2 text-xs">
        {renders.map((r) => (
          <li key={r.id} className="mb-2 rounded-md border border-line bg-panel-2 p-2">
            <div className="flex items-center justify-between gap-2">
              <span>
                {r.preview ? "Preview" : "Full"} · v{r.projectVersion} · {relativeTime(r.createdAt)}
              </span>
              <Badge
                tone={
                  r.status === "ready"
                    ? "ok"
                    : r.status === "failed"
                      ? "bad"
                      : r.status === "canceled"
                        ? "neutral"
                        : "info"
                }
                title={r.error ?? undefined}
              >
                {r.status}
              </Badge>
            </div>
            {r.status === "running" && running && (
              <div className="mt-2">
                <Progress value={running.progress} />
              </div>
            )}
            {r.status === "failed" && r.error && (
              <p className="mt-1 line-clamp-3 text-bad">{r.error}</p>
            )}
            <div className="mt-2 flex gap-1">
              {r.status === "ready" && (
                <>
                  <a
                    className="text-accent hover:underline"
                    href={`/api/renders/${r.id}/file`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open
                  </a>
                  <span className="text-muted">·</span>
                  <a
                    className="text-accent hover:underline"
                    href={`/api/renders/${r.id}/file?download=1`}
                  >
                    Download{r.sizeBytes ? ` (${formatBytes(r.sizeBytes)})` : ""}
                  </a>
                </>
              )}
              <button
                type="button"
                className="ml-auto text-muted hover:text-bad"
                onClick={() => remove.mutate(r.id)}
              >
                {r.status === "queued" || r.status === "running" ? "Cancel" : "Remove"}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
