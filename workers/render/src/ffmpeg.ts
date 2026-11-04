import { parseProgress } from "@ams/core";

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
  }
}

export class CanceledError extends Error {
  constructor() {
    super("canceled");
  }
}

interface RunOptions {
  /** Expected output duration in seconds, for progress. */
  duration?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** Collect stdout as bytes (for decoding to raw PCM). */
  captureStdout?: boolean;
}

/** Runs ffmpeg, streams progress, keeps only the last lines of stderr for error reports. */
export async function runFfmpeg(args: string[], opts: RunOptions = {}): Promise<Uint8Array | null> {
  const proc = Bun.spawn(["ffmpeg", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const abort = () => proc.kill("SIGKILL");
  opts.signal?.addEventListener("abort", abort, { once: true });

  const stderrTail: string[] = [];
  const readStderr = (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stderr) {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        stderrTail.push(line);
        if (stderrTail.length > 30) stderrTail.shift();
      }
    }
  })();

  let output: Uint8Array | null = null;
  const readStdout = (async () => {
    if (opts.captureStdout) {
      output = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
      return;
    }
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const p = opts.duration ? parseProgress(line, opts.duration) : null;
        if (p !== null) opts.onProgress?.(p);
      }
    }
  })();

  const code = await proc.exited;
  await Promise.all([readStderr, readStdout]);
  opts.signal?.removeEventListener("abort", abort);
  if (opts.signal?.aborted) throw new CanceledError();
  if (code !== 0) {
    const tail = stderrTail.filter(Boolean).slice(-8).join("\n");
    throw new FfmpegError(`ffmpeg exited with code ${code}`, tail);
  }
  return output;
}

export interface ProbeResult {
  duration: number | undefined;
  hasVideo: boolean;
  hasAudio: boolean;
  width: number | undefined;
  height: number | undefined;
  fps: number | undefined;
  codec: string | undefined;
}

export async function probe(path: string): Promise<ProbeResult> {
  const proc = Bun.spawn(
    ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new FfmpegError("Could not read media file", err.slice(-500));
  const data = JSON.parse(out) as {
    format?: { duration?: string };
    streams?: {
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      disposition?: { attached_pic?: number };
    }[];
  };
  const streams = data.streams ?? [];
  // Cover art in audio files shows up as a one-frame video stream.
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === "audio");
  const duration = Number(data.format?.duration);
  let fps: number | undefined;
  if (video?.avg_frame_rate) {
    const [n, d] = video.avg_frame_rate.split("/").map(Number);
    if (n && d) fps = Math.round((n / d) * 1000) / 1000;
  }
  return {
    duration: Number.isFinite(duration) ? duration : undefined,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    width: video?.width,
    height: video?.height,
    fps,
    codec: video?.codec_name ?? audio?.codec_name,
  };
}

/** Decodes any audio to mono float32 PCM at `sampleRate`, optionally time-stretched. */
export async function decodePcm(
  path: string,
  opts: { sampleRate: number; filters?: string[]; signal?: AbortSignal },
): Promise<Float32Array> {
  const af = opts.filters?.length ? ["-af", opts.filters.join(",")] : [];
  const bytes = await runFfmpeg(
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      path,
      ...af,
      "-ac",
      "1",
      "-ar",
      String(opts.sampleRate),
      "-f",
      "f32le",
      "pipe:1",
    ],
    { captureStdout: true, signal: opts.signal },
  );
  if (!bytes) return new Float32Array(0);
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}
