/**
 * Pure audio helpers: mixing speech clips into one stem in bounded memory, WAV
 * encoding and waveform peaks. No I/O here, so it is all unit-testable.
 */

export interface MixClip {
  /** Start on the output timeline, in samples. */
  offset: number;
  length: number;
  volume: number;
  load: () => Promise<Float32Array>;
}

/**
 * Mixes clips block by block. Each clip is decoded when the first block touching
 * it is reached and dropped once passed, so memory holds one block plus the clips
 * currently sounding — not the whole hour-long timeline.
 */
export async function mixInBlocks(
  clips: readonly MixClip[],
  totalSamples: number,
  blockSize: number,
  write: (block: Float32Array) => Promise<void> | void,
): Promise<void> {
  const sorted = [...clips].sort((a, b) => a.offset - b.offset);
  const live = new Map<MixClip, Float32Array>();
  let next = 0;
  for (let blockStart = 0; blockStart < totalSamples; blockStart += blockSize) {
    const blockEnd = Math.min(totalSamples, blockStart + blockSize);
    const block = new Float32Array(blockEnd - blockStart);

    while (next < sorted.length && (sorted[next] as MixClip).offset < blockEnd) {
      const clip = sorted[next] as MixClip;
      live.set(clip, await clip.load());
      next++;
    }
    for (const [clip, pcm] of live) {
      const from = Math.max(blockStart, clip.offset);
      const to = Math.min(blockEnd, clip.offset + pcm.length);
      for (let i = from; i < to; i++) {
        block[i - blockStart] =
          (block[i - blockStart] as number) + (pcm[i - clip.offset] as number) * clip.volume;
      }
      if (clip.offset + pcm.length <= blockEnd) live.delete(clip);
    }
    await write(block);
  }
}

export function wavHeader(totalSamples: number, sampleRate: number): Uint8Array {
  const dataBytes = totalSamples * 2;
  const buf = new ArrayBuffer(44);
  const v = new DataView(buf);
  const ascii = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, dataBytes, true);
  return new Uint8Array(buf);
}

/** Float [-1, 1] → 16-bit PCM, hard-clipped. */
export function toPcm16(block: Float32Array): Uint8Array {
  const out = new Int16Array(block.length);
  for (let i = 0; i < block.length; i++) {
    const s = Math.max(-1, Math.min(1, block[i] as number));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return new Uint8Array(out.buffer);
}

export interface Peaks {
  /** Buckets per second. */
  rate: number;
  /** Interleaved min,max pairs scaled to -127..127. */
  data: number[];
}

export function computePeaks(pcm: Float32Array, sampleRate: number, rate: number): Peaks {
  const bucket = Math.max(1, Math.round(sampleRate / rate));
  const data: number[] = [];
  for (let i = 0; i < pcm.length; i += bucket) {
    let min = 0;
    let max = 0;
    const end = Math.min(pcm.length, i + bucket);
    for (let j = i; j < end; j++) {
      const s = pcm[j] as number;
      if (s < min) min = s;
      if (s > max) max = s;
    }
    data.push(Math.round(Math.max(-1, min) * 127), Math.round(Math.min(1, max) * 127));
  }
  return { rate, data };
}
