import type { SubtitleStyle } from "@ams/core";
import { subtitleTrack, useEditor } from "../../stores/editor";
import { Field, Input, Select } from "../ui";
import { VoicePicker } from "./VoicePicker";

const FONTS = [
  "Kantumruy Pro",
  "Battambang",
  "Bayon",
  "Bokor",
  "Content",
  "Dangrek",
  "Fasthand",
  "Freehand",
  "Koulen",
  "Moul",
  "Noto Sans Khmer",
];

const POSITIONS: { value: number; label: string }[] = [
  { value: 2, label: "Bottom" },
  { value: 5, label: "Middle" },
  { value: 8, label: "Top" },
  { value: 1, label: "Bottom left" },
  { value: 3, label: "Bottom right" },
];

export function StylePanel() {
  const track = useEditor((s) => (s.timeline ? subtitleTrack(s.timeline) : undefined));
  if (!track) return null;
  const style = track.style;

  const setStyle = <K extends keyof SubtitleStyle>(key: K, value: SubtitleStyle[K]) =>
    useEditor.getState().edit((t) => {
      const tr = subtitleTrack(t);
      if (tr) tr.style[key] = value;
    }, `style-${key}`);

  const setTrack = (recipe: (tr: NonNullable<typeof track>) => void, group?: string) =>
    useEditor.getState().edit((t) => {
      const tr = subtitleTrack(t);
      if (tr) recipe(tr);
    }, group);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
      <section className="flex flex-col gap-3">
        <h3 className="text-xs font-semibold text-zinc-300">Voice</h3>
        <VoicePicker />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={track.speech.enabled}
            onChange={(e) =>
              setTrack((tr) => {
                tr.speech.enabled = e.target.checked;
              })
            }
          />
          Speak subtitles
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Fit speech to cue">
            <Select
              value={track.speech.fit.mode}
              onChange={(e) =>
                setTrack((tr) => {
                  tr.speech.fit.mode = e.target.value as "tempo" | "none";
                })
              }
            >
              <option value="tempo">Speed up to fit</option>
              <option value="none">Natural speed</option>
            </Select>
          </Field>
          <Field label={`Max speed ×${track.speech.fit.maxSpeed.toFixed(2)}`}>
            <input
              type="range"
              min={1}
              max={2}
              step={0.05}
              value={track.speech.fit.maxSpeed}
              onChange={(e) =>
                setTrack((tr) => {
                  tr.speech.fit.maxSpeed = Number(e.target.value);
                }, "max-speed")
              }
            />
          </Field>
          <Field label={`Speech volume ${Math.round(track.volume * 100)}%`}>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={track.volume}
              onChange={(e) =>
                setTrack((tr) => {
                  tr.volume = Number(e.target.value);
                }, "speech-volume")
              }
            />
          </Field>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-zinc-300">Subtitle style</h3>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={track.burn}
              onChange={(e) =>
                setTrack((tr) => {
                  tr.burn = e.target.checked;
                })
              }
            />
            Burn into video
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Font">
            <Select
              value={style.fontFamily}
              onChange={(e) => setStyle("fontFamily", e.target.value)}
            >
              {FONTS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Position">
            <Select
              value={style.alignment}
              onChange={(e) => setStyle("alignment", Number(e.target.value))}
            >
              {POSITIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Size ${style.fontSize}px`}>
            <input
              type="range"
              min={16}
              max={160}
              value={style.fontSize}
              onChange={(e) => setStyle("fontSize", Number(e.target.value))}
            />
          </Field>
          <Field label={`Margin ${style.marginV}px`}>
            <input
              type="range"
              min={0}
              max={600}
              step={5}
              value={style.marginV}
              onChange={(e) => setStyle("marginV", Number(e.target.value))}
            />
          </Field>
          <Field label="Text color">
            <Input
              type="color"
              className="h-8 p-1"
              value={style.primaryColor}
              onChange={(e) => setStyle("primaryColor", e.target.value.toUpperCase())}
            />
          </Field>
          <Field label="Outline color">
            <Input
              type="color"
              className="h-8 p-1"
              value={style.outlineColor}
              onChange={(e) => setStyle("outlineColor", e.target.value.toUpperCase())}
            />
          </Field>
          <Field label={`Outline ${style.outline}px`}>
            <input
              type="range"
              min={0}
              max={12}
              step={0.5}
              value={style.outline}
              onChange={(e) => setStyle("outline", Number(e.target.value))}
            />
          </Field>
          <Field label={`Shadow ${style.shadow}px`}>
            <input
              type="range"
              min={0}
              max={12}
              step={0.5}
              value={style.shadow}
              onChange={(e) => setStyle("shadow", Number(e.target.value))}
            />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={style.bold}
            onChange={(e) => setStyle("bold", e.target.checked)}
          />
          Bold
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={style.box}
            onChange={(e) => setStyle("box", e.target.checked)}
          />
          Background box
        </label>
        {style.box && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Box color">
              <Input
                type="color"
                className="h-8 p-1"
                value={style.boxColor}
                onChange={(e) => setStyle("boxColor", e.target.value.toUpperCase())}
              />
            </Field>
            <Field label={`Box opacity ${Math.round(style.boxOpacity * 100)}%`}>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={style.boxOpacity}
                onChange={(e) => setStyle("boxOpacity", Number(e.target.value))}
              />
            </Field>
          </div>
        )}
      </section>
    </div>
  );
}
