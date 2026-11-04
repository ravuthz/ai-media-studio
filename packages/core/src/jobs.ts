import { z } from "zod";
import { VoiceSchema } from "./timeline";

/**
 * Job kinds and their payloads. The jobs table is the queue; workers claim by kind.
 * The Python media worker mirrors these shapes in workers/media/src/media_worker/jobs.py.
 */

export const JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancel_requested",
  "canceled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "running", "cancel_requested"];

export const AssetProcessPayload = z.object({ assetId: z.string() });

export const SpeechGeneratePayload = z.object({
  hash: z.string().length(64),
  text: z.string().min(1),
  voice: VoiceSchema,
});

export const RenderPayload = z.object({
  renderId: z.string(),
  projectId: z.string(),
  preview: z.boolean().default(false),
});

export const TranscribePayload = z.object({
  assetId: z.string(),
  projectId: z.string(),
  language: z.string().optional(),
  model: z.string().default("base"),
});

export const JOB_PAYLOADS = {
  "asset.process": AssetProcessPayload,
  "speech.generate": SpeechGeneratePayload,
  render: RenderPayload,
  "stt.transcribe": TranscribePayload,
} as const;

export type JobKind = keyof typeof JOB_PAYLOADS;
export type JobPayload<K extends JobKind> = z.infer<(typeof JOB_PAYLOADS)[K]>;

/** Which worker pool runs each kind. */
export const JOB_QUEUES: Record<JobKind, "cpu" | "media"> = {
  "asset.process": "cpu",
  render: "cpu",
  "speech.generate": "media",
  "stt.transcribe": "media",
};

/** Shape pushed to clients over the event stream. */
export interface JobEvent {
  id: string;
  kind: JobKind;
  status: JobStatus;
  progress: number;
  projectId: string | null;
  error: string | null;
}
