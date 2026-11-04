import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ApiError, api } from "../../lib/api";
import { formatTime } from "../../lib/format";
import { qk } from "../../lib/queries";
import { useEditor } from "../../stores/editor";
import { usePlayback } from "../../stores/playback";
import { Badge, Button } from "../ui";

export function Toolbar() {
  const name = useEditor((s) => s.name);
  const save = useEditor((s) => s.save);
  const saveError = useEditor((s) => s.saveError);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const projectId = useEditor((s) => s.projectId) as string;
  const qc = useQueryClient();

  const render = useMutation({
    mutationFn: async (preview: boolean) => {
      await useEditor.getState().flush();
      try {
        return await api(`/projects/${projectId}/renders`, { json: { preview } });
      } catch (err) {
        if (err instanceof ApiError && err.code === "speech_not_ready") {
          const n = (err.details as { cueIds: string[] }).cueIds.length;
          if (!confirm(`${n} cue(s) have no generated speech yet. Render without it?`)) return null;
          return api(`/projects/${projectId}/renders`, {
            json: { preview, allowMissingSpeech: true },
          });
        }
        throw err;
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.renders(projectId) }),
    onError: (err) => alert(err instanceof Error ? err.message : String(err)),
  });

  const saveBadge = {
    saved: <Badge tone="ok">Saved</Badge>,
    dirty: <Badge>Unsaved</Badge>,
    saving: <Badge tone="info">Saving…</Badge>,
    error: (
      <Badge tone="bad" title={saveError ?? undefined}>
        Save failed
      </Badge>
    ),
    conflict: <Badge tone="warn">Conflict</Badge>,
  }[save];

  return (
    <header className="flex h-12 items-center gap-3 border-b border-line bg-panel px-3">
      <Link to="/" className="text-sm text-muted hover:text-zinc-100">
        ← Projects
      </Link>
      <h1 className="truncate font-medium">{name}</h1>
      {saveBadge}
      <div className="ml-4 flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={!canUndo}
          onClick={() => useEditor.getState().undo()}
          title="Undo (⌘Z)"
        >
          Undo
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!canRedo}
          onClick={() => useEditor.getState().redo()}
          title="Redo (⇧⌘Z)"
        >
          Redo
        </Button>
      </div>
      <Transport />
      <div className="ml-auto flex items-center gap-2">
        <Button
          size="sm"
          onClick={() => render.mutate(true)}
          disabled={render.isPending}
          title="Fast 540p render"
        >
          Preview render
        </Button>
        <Button
          size="sm"
          variant="primary"
          onClick={() => render.mutate(false)}
          disabled={render.isPending}
        >
          Export MP4
        </Button>
      </div>
    </header>
  );
}

function Transport() {
  const playing = usePlayback((s) => s.playing);
  // Coarse selector: re-render 10× a second, not every frame.
  const time = usePlayback((s) => Math.floor(s.time * 10) / 10);
  const duration = usePlayback((s) => s.duration);
  return (
    <div className="ml-4 flex items-center gap-2">
      <Button
        size="sm"
        variant="subtle"
        onClick={() => usePlayback.getState().toggle()}
        className="w-16"
        title="Play/pause (Space)"
      >
        {playing ? "Pause" : "Play"}
      </Button>
      <span className="font-mono text-xs tabular-nums text-muted">
        {formatTime(time, false)} / {formatTime(duration, false)}
      </span>
    </div>
  );
}
