import { describe, expect, test } from "bun:test";
import {
  activeCueIndex,
  assColor,
  assTime,
  atempoChain,
  buildAss,
  buildRenderPlan,
  CueSchema,
  emptyTimeline,
  filterPath,
  fitSpeed,
  formatTimestamp,
  parseProgress,
  parseSubtitles,
  renderArgs,
  SpeechFitSchema,
  SubtitleStyleSchema,
  type SubtitleTrack,
  serializeSubtitles,
  speechHash,
  speechPlacements,
  speechRequestForCue,
  type Timeline,
  TimelineSchema,
  timelineDuration,
} from "./index";

const SRT = `1
00:00:01,000 --> 00:00:03,500
Hello <i>world</i>

2
00:00:04,000 --> 00:00:06,000
Second line
continues
`;

describe("subtitles", () => {
  test("parses SRT and strips markup", () => {
    const cues = parseSubtitles(SRT);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ start: 1, end: 3.5, text: "Hello world" });
    expect(cues[1]?.text).toBe("Second line\ncontinues");
  });

  test("parses VTT with cue settings and short timestamps", () => {
    const cues = parseSubtitles("WEBVTT\n\n00:01.250 --> 00:02.000 align:start\nHi\n");
    expect(cues[0]).toMatchObject({ start: 1.25, end: 2, text: "Hi" });
  });

  test("round-trips through SRT", () => {
    const cues = parseSubtitles(SRT);
    const again = parseSubtitles(serializeSubtitles(cues, "srt"));
    expect(again.map((c) => [c.start, c.end, c.text])).toEqual(
      cues.map((c) => [c.start, c.end, c.text]),
    );
  });

  test("formats timestamps per format", () => {
    expect(formatTimestamp(3661.5, "srt")).toBe("01:01:01,500");
    expect(formatTimestamp(1.25, "vtt")).toBe("00:00:01.250");
  });

  test("finds the active cue", () => {
    const cues = parseSubtitles(SRT);
    expect(activeCueIndex(cues, 0.5)).toBe(-1);
    expect(activeCueIndex(cues, 2)).toBe(0);
    expect(activeCueIndex(cues, 3.7)).toBe(-1);
    expect(activeCueIndex(cues, 5)).toBe(1);
  });
});

describe("speech", () => {
  const fit = SpeechFitSchema.parse({});

  test("speeds up audio that overflows its cue, never past the max", () => {
    expect(fitSpeed(3, { start: 0, end: 2 }, fit)).toBe(1.5);
    expect(fitSpeed(2.4, { start: 0, end: 2 }, fit)).toBeCloseTo(1.2);
    expect(fitSpeed(5, { start: 0, end: 2 }, fit)).toBe(1.5);
  });

  test("does not slow down short audio by default", () => {
    expect(fitSpeed(1, { start: 0, end: 2 }, fit)).toBe(1);
  });

  test("no fitting in none mode", () => {
    expect(fitSpeed(5, { start: 0, end: 1 }, { ...fit, mode: "none" })).toBe(1);
  });

  test("hash depends on text and voice, not timing", async () => {
    const voice = { provider: "edge", voice: "en-US-AriaNeural", language: "en" };
    const a = await speechHash({ text: "Hello", voice });
    expect(a).toHaveLength(64);
    expect(await speechHash({ text: "Hello", voice })).toBe(a);
    expect(await speechHash({ text: "Hello!", voice })).not.toBe(a);
    expect(
      await speechHash({ text: "Hello", voice: { ...voice, voice: "en-US-GuyNeural" } }),
    ).not.toBe(a);
  });

  test("cue without a voice is not spoken", () => {
    const track = emptyTimeline().tracks[2] as SubtitleTrack;
    const cue = CueSchema.parse({ id: "c", start: 0, end: 1, text: "Hi" });
    expect(speechRequestForCue(track, cue)).toBeNull();
    const voiced = { ...track, voice: { provider: "edge", voice: "x", language: "en" } };
    expect(speechRequestForCue(voiced, cue)?.text).toBe("Hi");
    expect(speechRequestForCue(voiced, { ...cue, speak: false })).toBeNull();
  });

  test("atempo chains extreme speeds", () => {
    expect(atempoChain(1)).toEqual([]);
    expect(atempoChain(1.25)).toEqual(["atempo=1.2500"]);
    expect(atempoChain(3)).toEqual(["atempo=2", "atempo=1.5000"]);
  });
});

describe("ass", () => {
  test("colors are AABBGGRR", () => {
    expect(assColor("#FF8000")).toBe("&H000080FF");
    expect(assColor("#000000", 1)).toBe("&HFF000000");
  });

  test("times are centiseconds", () => {
    expect(assTime(3723.456)).toBe("1:02:03.46");
  });

  test("escapes braces and newlines in dialogue", () => {
    const style = SubtitleStyleSchema.parse({});
    const cue = CueSchema.parse({ id: "c", start: 0, end: 1, text: "a {b}\nc" });
    const ass = buildAss([cue], style, {
      width: 1920,
      height: 1080,
      fps: 30,
      background: "#000000",
    });
    expect(ass).toContain("PlayResX: 1920");
    expect(ass).toContain("Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,a \\{b\\}\\Nc");
  });
});

describe("render plan", () => {
  const timeline: Timeline = TimelineSchema.parse({
    canvas: { width: 1280, height: 720, fps: 30 },
    tracks: [
      {
        id: "v1",
        kind: "video",
        clips: [
          { id: "c1", assetId: "vid", start: 0, in: 2, out: 6 },
          {
            id: "c2",
            assetId: "img",
            start: 4,
            in: 0,
            out: 3,
            fit: "cover",
            transitionIn: { type: "fade", duration: 0.5 },
          },
        ],
      },
      {
        id: "a1",
        kind: "audio",
        clips: [{ id: "m1", assetId: "music", start: 0, in: 0, out: 7, volume: 0.3 }],
      },
      { id: "s1", kind: "subtitle", cues: [{ id: "q1", start: 0, end: 1, text: "hi" }] },
    ],
  });
  const assets = {
    vid: { path: "/tmp/v.mp4", kind: "video" as const, hasAudio: true },
    img: { path: "/tmp/i.png", kind: "image" as const, hasAudio: false },
    music: { path: "/tmp/m.mp3", kind: "audio" as const, hasAudio: true },
  };

  test("duration covers the last clip", () => {
    expect(timelineDuration(timeline)).toBe(7);
  });

  test("builds overlays, audio mix and subtitles", () => {
    const plan = buildRenderPlan({
      timeline,
      assets,
      speechStem: { path: "/tmp/speech.wav", volume: 1 },
      assFiles: ["/tmp/s1.ass"],
      output: "/tmp/out.mp4",
    });
    expect(plan.duration).toBe(7);
    // base + video + image + music + speech
    expect(plan.inputs).toHaveLength(5);
    expect(plan.inputs[1]).toEqual(["-ss", "2", "-t", "4", "-i", "/tmp/v.mp4"]);
    expect(plan.inputs[2]).toContain("-loop");
    expect(plan.filterGraph).toContain("setpts=PTS+4/TB");
    expect(plan.filterGraph).toContain("fade=t=in:st=0:d=0.5:alpha=1");
    expect(plan.filterGraph).toContain("amix=inputs=3");
    expect(plan.filterGraph).toContain("ass=filename='/tmp/s1.ass'");
    expect(plan.filterGraph).toContain("volume=0.3");
    const args = renderArgs(plan);
    expect(args.at(-1)).toBe("/tmp/out.mp4");
  });

  test("silent timeline gets a null audio source", () => {
    const silent = TimelineSchema.parse({
      tracks: [{ id: "v", kind: "video", clips: [{ id: "c", assetId: "img", start: 0, out: 2 }] }],
    });
    const plan = buildRenderPlan({ timeline: silent, assets, output: "/tmp/o.mp4" });
    expect(plan.filterGraph).toContain("anull[aout]");
  });

  test("unresolved asset fails loudly", () => {
    expect(() => buildRenderPlan({ timeline, assets: {}, output: "/tmp/o.mp4" })).toThrow(
      /not resolved/,
    );
  });

  test("rejects paths that could escape the filter graph", () => {
    expect(() => filterPath("/tmp/a'b.ass")).toThrow();
    expect(() => filterPath("/tmp/a:b.ass")).toThrow();
    expect(filterPath("/tmp/ok-file_1.ass")).toBe("'/tmp/ok-file_1.ass'");
  });

  test("speech placements fit audio and skip missing generations", () => {
    const track = TimelineSchema.parse({
      tracks: [
        {
          id: "s",
          kind: "subtitle",
          cues: [
            { id: "a", start: 1, end: 2, text: "x" },
            { id: "b", start: 3, end: 5, text: "y" },
          ],
        },
      ],
    }).tracks[0] as SubtitleTrack;
    const placements = speechPlacements(
      track,
      new Map([
        ["a", "h1"],
        ["b", "h2"],
      ]),
      new Map([["h1", { path: "/g/h1.wav", duration: 1.2 }]]),
    );
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({ cueId: "a", start: 1 });
    expect(placements[0]?.speed).toBeCloseTo(1.2);
  });

  test("parses ffmpeg progress", () => {
    expect(parseProgress("out_time_us=3500000", 7)).toBe(0.5);
    expect(parseProgress("frame=10", 7)).toBeNull();
  });
});
