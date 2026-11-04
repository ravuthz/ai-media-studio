import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type {
  Asset,
  CueSpeech,
  JobRow,
  Peaks,
  Project,
  ProjectSummary,
  RenderRow,
  User,
  VoiceOption,
} from "./types";

/** Query keys and fetchers in one place, so invalidation from live events stays consistent. */
export const qk = {
  me: ["me"] as const,
  projects: ["projects"] as const,
  project: (id: string) => ["project", id] as const,
  assets: (id: string) => ["assets", id] as const,
  speech: (id: string) => ["speech", id] as const,
  renders: (id: string) => ["renders", id] as const,
  jobs: (id: string) => ["jobs", id] as const,
  voices: ["voices"] as const,
  peaks: (assetId: string) => ["peaks", assetId] as const,
};

export const meQuery = queryOptions({
  queryKey: qk.me,
  queryFn: () =>
    api<{ user: User }>("/auth/me")
      .then((r) => r.user)
      .catch(() => null),
  staleTime: 5 * 60_000,
});

export const useMe = () => useQuery(meQuery);

export const useProjects = () =>
  useQuery({
    queryKey: qk.projects,
    queryFn: () => api<{ projects: ProjectSummary[] }>("/projects").then((r) => r.projects),
  });

export const projectQuery = (id: string) =>
  queryOptions({
    queryKey: qk.project(id),
    queryFn: () => api<{ project: Project }>(`/projects/${id}`).then((r) => r.project),
    // The editor store owns the timeline after load; never refetch underneath it.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });

export const useAssets = (projectId: string) =>
  useQuery({
    queryKey: qk.assets(projectId),
    queryFn: () => api<{ assets: Asset[] }>(`/projects/${projectId}/assets`).then((r) => r.assets),
  });

export const useSpeech = (projectId: string, version: number) =>
  useQuery({
    // Keyed on the saved version: status is computed from the saved timeline.
    queryKey: [...qk.speech(projectId), version],
    queryFn: () => api<{ cues: CueSpeech[] }>(`/projects/${projectId}/speech`).then((r) => r.cues),
    placeholderData: (prev) => prev,
  });

export const useRenders = (projectId: string) =>
  useQuery({
    queryKey: qk.renders(projectId),
    queryFn: () =>
      api<{ renders: RenderRow[] }>(`/projects/${projectId}/renders`).then((r) => r.renders),
  });

export const useJobs = (projectId: string) =>
  useQuery({
    queryKey: qk.jobs(projectId),
    queryFn: () => api<{ jobs: JobRow[] }>(`/jobs?projectId=${projectId}`).then((r) => r.jobs),
  });

export const useVoices = () =>
  useQuery({
    queryKey: qk.voices,
    queryFn: () => api<{ voices: VoiceOption[] }>("/voices").then((r) => r.voices),
    staleTime: 60 * 60_000,
  });

export const usePeaks = (assetId: string | null) =>
  useQuery({
    queryKey: qk.peaks(assetId ?? ""),
    queryFn: () => api<Peaks>(`/assets/${assetId}/peaks`),
    enabled: Boolean(assetId),
    staleTime: Number.POSITIVE_INFINITY,
  });

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api("/auth/logout", { method: "POST" }),
    onSuccess: () => {
      qc.setQueryData(qk.me, null);
      qc.clear();
    },
  });
}
