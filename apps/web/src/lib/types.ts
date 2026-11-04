import type { JobKind, JobStatus, Timeline } from "@ams/core";

/** Response shapes of the API (apps/api). Kept by hand; the API tests pin them. */

export interface User {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
}

export interface ProjectSummary {
  id: string;
  name: string;
  kind: "editor" | "studio" | "shorts";
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Project extends ProjectSummary {
  timeline: Timeline;
}

export interface Asset {
  id: string;
  projectId: string | null;
  kind: "video" | "audio" | "image";
  status: "processing" | "ready" | "failed";
  originalName: string;
  mime: string;
  sizeBytes: number;
  proxyKey: string | null;
  peaksKey: string | null;
  meta: { duration?: number; width?: number; height?: number; hasAudio?: boolean; fps?: number };
  error: string | null;
  createdAt: string;
}

export type CueSpeechStatus = "none" | "missing" | "pending" | "ready" | "failed";

export interface CueSpeech {
  cueId: string;
  status: CueSpeechStatus;
  hash: string | null;
  duration: number | null;
  error: string | null;
}

export interface RenderRow {
  id: string;
  status: "queued" | "running" | "ready" | "failed" | "canceled";
  preview: boolean;
  sizeBytes: number | null;
  error: string | null;
  projectVersion: number;
  createdAt: string;
}

export interface JobRow {
  id: string;
  kind: JobKind;
  status: JobStatus;
  progress: number;
  error: string | null;
  result: Record<string, unknown> | null;
  projectId: string | null;
  createdAt: string;
}

export interface VoiceOption {
  provider: string;
  voice: string;
  name: string;
  language: string;
  gender: string | null;
}

export interface Peaks {
  rate: number;
  data: number[];
}
