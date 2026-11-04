import { create } from "zustand";

/**
 * The transport clock. Time advances from performance.now(), not from a media
 * element, because the timeline can have gaps with no media at all. Media
 * elements follow this clock (see usePlaybackSync).
 *
 * `time` changes every frame while playing: subscribe with narrow selectors, or
 * imperatively with `usePlayback.subscribe` for canvas drawing.
 */
interface PlaybackState {
  time: number;
  playing: boolean;
  duration: number;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (time: number) => void;
  setDuration: (d: number) => void;
}

let raf = 0;
let anchor = { wall: 0, time: 0 };

export const usePlayback = create<PlaybackState>((set, get) => {
  const tick = () => {
    const { playing, duration } = get();
    if (!playing) return;
    const time = anchor.time + (performance.now() - anchor.wall) / 1000;
    if (time >= duration) {
      set({ time: duration, playing: false });
      return;
    }
    set({ time });
    raf = requestAnimationFrame(tick);
  };
  return {
    time: 0,
    playing: false,
    duration: 0,
    play: () => {
      const { time, duration } = get();
      if (duration <= 0) return;
      anchor = { wall: performance.now(), time: time >= duration ? 0 : time };
      set({ playing: true, time: anchor.time });
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    },
    pause: () => {
      cancelAnimationFrame(raf);
      set({ playing: false });
    },
    toggle: () => (get().playing ? get().pause() : get().play()),
    seek: (time) => {
      const t = Math.max(0, Math.min(time, get().duration || time));
      anchor = { wall: performance.now(), time: t };
      set({ time: t });
    },
    setDuration: (duration) => set({ duration }),
  };
});
