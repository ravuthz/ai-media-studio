import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Badge, Button, Input, Select, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { relativeTime } from "../lib/format";
import { qk, useLogout, useMe, useProjects } from "../lib/queries";
import type { Project } from "../lib/types";

export function ProjectsPage() {
  const { data: me } = useMe();
  const { data: projects, isLoading } = useProjects();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const logout = useLogout();
  const [name, setName] = useState("");
  const [aspect, setAspect] = useState("16:9");

  const create = useMutation({
    mutationFn: () => api<{ project: Project }>("/projects", { json: { name, aspect } }),
    onSuccess: ({ project }) => {
      void qc.invalidateQueries({ queryKey: qk.projects });
      void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/projects/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.projects }),
  });

  const onCreate = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Projects</h1>
        <div className="flex items-center gap-3 text-sm text-muted">
          <span>{me?.email}</span>
          {me?.role === "admin" && <Badge tone="info">admin</Badge>}
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              logout.mutate(undefined, { onSuccess: () => navigate({ to: "/login" }) })
            }
          >
            Sign out
          </Button>
        </div>
      </header>

      <form onSubmit={onCreate} className="flex gap-2 rounded-lg border border-line bg-panel p-3">
        <Input
          placeholder="New project name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          value={aspect}
          onChange={(e) => setAspect(e.target.value)}
          className="h-9"
          aria-label="Aspect ratio"
        >
          <option value="16:9">16:9 landscape</option>
          <option value="9:16">9:16 vertical</option>
          <option value="1:1">1:1 square</option>
        </Select>
        <Button variant="primary" type="submit" disabled={!name.trim() || create.isPending}>
          Create
        </Button>
      </form>

      {isLoading ? (
        <Spinner />
      ) : projects?.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
          {projects.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-panel-2"
            >
              <Link
                to="/projects/$projectId"
                params={{ projectId: p.id }}
                className="min-w-0 flex-1"
              >
                <div className="truncate font-medium">{p.name}</div>
                <div className="text-xs text-muted">Edited {relativeTime(p.updatedAt)}</div>
              </Link>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  confirm(`Delete "${p.name}" and all its media?`) && remove.mutate(p.id)
                }
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">
          No projects yet. Create one to upload a video and start subtitling.
        </p>
      )}
    </div>
  );
}
