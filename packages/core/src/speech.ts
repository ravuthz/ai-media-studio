import type { Cue, SpeechFit, SubtitleTrack, Voice } from "./timeline";
import { cueVoice } from "./timeline";

/**
 * Speech is generated at the voice's natural speed and cached by content hash.
 * Fitting to the cue window happens at render time (time-stretch), so retiming a
 * cue never forces regeneration; only changing what is said or who says it does.
 */

export interface SpeechRequest {
  text: string;
  voice: Voice;
}

/** Text normalisation shared by the hash and the provider call. */
export function normalizeSpeechText(text: string): string {
  return text
    .replace(/។/g, " ") // Khmer full stop reads as a pause, not a word
    .replace(/\s+/g, " ")
    .trim();
}

export function speechRequestForCue(track: SubtitleTrack, cue: Cue): SpeechRequest | null {
  if (!track.speech.enabled || !cue.speak) return null;
  const voice = cueVoice(track, cue);
  const text = normalizeSpeechText(cue.text);
  if (!voice || !text) return null;
  return { text, voice };
}

/** Stable content hash: same text + voice → same audio, across projects. */
export async function speechHash(req: SpeechRequest): Promise<string> {
  const canonical = JSON.stringify([
    "speech/v1",
    req.text,
    req.voice.provider,
    req.voice.voice,
    req.voice.model ?? "",
    req.voice.language.toLowerCase(),
  ]);
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Playback speed that fits `generated` seconds of speech into the cue window.
 * Returns 1 when fitting is off. Clamped so speech never becomes unintelligible;
 * if it still overflows at max speed it simply runs past the cue end.
 */
export function fitSpeed(
  generated: number,
  cue: Pick<Cue, "start" | "end">,
  fit: SpeechFit,
): number {
  if (fit.mode === "none" || generated <= 0) return 1;
  const window = cue.end - cue.start;
  if (window <= 0) return fit.maxSpeed;
  const ideal = generated / window;
  return Math.min(fit.maxSpeed, Math.max(fit.minSpeed, ideal));
}

/** Rough natural duration, for UI hints before audio exists. */
export function estimateSpeechDuration(text: string, language: string): number {
  const cleaned = normalizeSpeechText(text);
  if (!cleaned) return 0.5;
  const words = cleaned.split(" ").length;
  if (words > 1 && language.toLowerCase().startsWith("en")) return Math.max(0.5, words / 2.55);
  const charsPerSecond = language.toLowerCase().startsWith("km") ? 8.5 : 11;
  return Math.max(0.5, cleaned.length / charsPerSecond);
}

/** ffmpeg's atempo accepts 0.5–100 per instance; chain for anything outside. */
export function atempoChain(speed: number): string[] {
  if (Math.abs(speed - 1) < 0.001) return [];
  const parts: string[] = [];
  let remaining = speed;
  while (remaining > 2) {
    parts.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    parts.push("atempo=0.5");
    remaining /= 0.5;
  }
  parts.push(`atempo=${remaining.toFixed(4)}`);
  return parts;
}
