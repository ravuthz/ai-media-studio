import type { Canvas, Cue, SubtitleStyle } from "./timeline";

/**
 * Builds an Advanced SubStation Alpha script. The renderer burns it with libass,
 * which shapes complex scripts (Khmer, Thai, Arabic) correctly via HarfBuzz.
 */

/** #RRGGBB + alpha (0 = opaque) → &HAABBGGRR */
export function assColor(hex: string, alpha = 0): string {
  const r = hex.slice(1, 3);
  const g = hex.slice(3, 5);
  const b = hex.slice(5, 7);
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

export function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

export function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, "\\N");
}

export function buildAss(cues: readonly Cue[], style: SubtitleStyle, canvas: Canvas): string {
  // BorderStyle 3 = opaque box behind text; OutlineColour paints the box, BackColour its shadow.
  const borderStyle = style.box ? 3 : 1;
  const outlineColour = style.box
    ? assColor(style.boxColor, 1 - style.boxOpacity)
    : assColor(style.outlineColor);
  const fields = [
    "Default",
    style.fontFamily,
    style.fontSize,
    assColor(style.primaryColor),
    assColor(style.primaryColor),
    outlineColour,
    style.box ? assColor(style.boxColor, 1 - style.boxOpacity) : assColor("#000000", 0.5),
    style.bold ? -1 : 0,
    0,
    0,
    0,
    100,
    100,
    0,
    0,
    borderStyle,
    style.outline,
    style.shadow,
    style.alignment,
    40,
    40,
    style.marginV,
    1,
  ];
  const events = [...cues]
    .filter((c) => c.text.trim() !== "" && c.end > c.start)
    .sort((a, b) => a.start - b.start)
    .map(
      (c) =>
        `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${escapeAssText(c.text)}`,
    );
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${canvas.width}`,
    `PlayResY: ${canvas.height}`,
    "ScaledBorderAndShadow: yes",
    "WrapStyle: 0",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: ${fields.join(",")}`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}
