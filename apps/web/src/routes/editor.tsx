import { timelineDuration } from "@ams/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { CuePanel } from "../components/editor/CuePanel";
import { MediaPanel } from "../components/editor/MediaPanel";
import { Preview } from "../components/editor/Preview";
import { TimelineView } from "../components/editor/TimelineView";
import { Toolbar } from "../components/editor/Toolbar";
import { Button, Spinner } from "../components/ui";
import { projectQuery, qk } from "../lib/queries";
import { useEditor } from "../stores/editor";
import { usePlayback } from "../stores/playback";

const AUTOSAVE_MS = 800;

export function EditorPage() {
  const { projectId } = useParams({ from: "/projects/$projectId" });
  const { data: project, error } = useQuery(projectQuery(projectId));
  const loadedId = useEditor((s) => s.projectId);
  const ready = useEditor((s) => s.timeline !== null && s.projectId === projectId);

  useEffect(() => {
    if (project && loadedId !== project.id) {
      useEditor.getState().load(project);
      usePlayback.getState().pause();
      usePlayback.getState().seek(0);
    }
  }, [project, loadedId]);

  useAutosave();
  useDurationSync();
  useShortcuts();

  if (error)
    return <div className="grid h-full place-items-center text-muted">Project not found.</div>;
  if (!ready) {
    return (
      <div className="grid h-full place-items-center text-muted">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="grid h-full grid-rows-[auto_1fr_auto] overflow-hidden">
      <Toolbar />
      <ConflictBanner />
      <div className="grid min-h-0 grid-cols-[260px_1fr_460px]">
        <MediaPanel className="border-r" />
        <Preview />
        <CuePanel className="border-l" />
      </div>
      <TimelineView />
    </div>
  );
}

function ConflictBanner() {
  const save = useEditor((s) => s.save);
  const projectId = useEditor((s) => s.projectId);
  const qc = useQueryClient();
  if (save !== "conflict" || !projectId) return null;
  return (
    <div className="flex items-center justify-between gap-3 border-b border-warn/30 bg-warn/10 px-4 py-2 text-sm text-warn">
      This project was changed in another tab or by another device. Your latest edits are not saved.
      <Button
        size="sm"
        onClick={async () => {
          const fresh = await qc.fetchQuery({ ...projectQuery(projectId), staleTime: 0 });
          useEditor.getState().load(fresh);
        }}
      >
        Load latest
      </Button>
    </div>
  );
}

/** Debounced save after edits; also saves when the tab is hidden or closed. */
function useAutosave() {
  const qc = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useEditor.subscribe((s, prev) => {
      if (s.timeline !== prev.timeline && s.save === "dirty") {
        clearTimeout(timer);
        timer = setTimeout(() => {
          useEditor
            .getState()
            .flush()
            .then(() => {
              const { projectId } = useEditor.getState();
              if (projectId) void qc.invalidateQueries({ queryKey: qk.projects });
            })
            .catch(() => {});
        }, AUTOSAVE_MS);
      }
    });
    const onHide = () => {
      if (document.visibilityState === "hidden")
        void useEditor
          .getState()
          .flush()
          .catch(() => {});
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (useEditor.getState().save === "dirty" || useEditor.getState().save === "saving")
        e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      clearTimeout(timer);
      unsub();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [qc]);
}

function useDurationSync() {
  const timeline = useEditor((s) => s.timeline);
  useEffect(() => {
    if (timeline) usePlayback.getState().setDuration(Math.max(timelineDuration(timeline), 1));
  }, [timeline]);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest("input, textarea, select, [contenteditable]");
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void useEditor
          .getState()
          .flush()
          .catch(() => {});
        return;
      }
      if (typing) return;
      if (e.code === "Space") {
        e.preventDefault();
        usePlayback.getState().toggle();
      } else if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) useEditor.getState().redo();
        else useEditor.getState().undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        useEditor.getState().redo();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const p = usePlayback.getState();
        p.seek(p.time + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 5 : 1 / 25));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
