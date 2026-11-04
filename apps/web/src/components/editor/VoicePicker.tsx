import { useMemo, useState } from "react";
import { useVoices } from "../../lib/queries";
import { subtitleTrack, useEditor } from "../../stores/editor";
import { Field, Select } from "../ui";

/** Default voice for the subtitle track, filtered by language. */
export function VoicePicker() {
  const { data: voices, isLoading } = useVoices();
  const current = useEditor((s) => (s.timeline ? subtitleTrack(s.timeline)?.voice : undefined));
  const [language, setLanguage] = useState(() => current?.language ?? navigatorLanguage());

  const languages = useMemo(() => {
    const set = new Map<string, string>();
    for (const v of voices ?? []) set.set(v.language, v.language);
    return [...set.keys()].sort();
  }, [voices]);
  const matching = useMemo(
    () => (voices ?? []).filter((v) => v.language === language),
    [voices, language],
  );

  if (isLoading) return <p className="text-xs text-muted">Loading voices…</p>;
  if (!voices?.length) {
    return (
      <p className="text-xs text-warn">
        No voices yet. Start the media worker (bun run dev:media) to publish them.
      </p>
    );
  }

  return (
    <div className="grid grid-cols-[110px_1fr] gap-2">
      <Field label="Language">
        <Select value={language} onChange={(e) => setLanguage(e.target.value)}>
          {languages.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Voice">
        <Select
          value={current ? `${current.provider}|${current.voice}` : ""}
          onChange={(e) => {
            const [provider, voice] = e.target.value.split("|");
            const picked = matching.find((v) => v.provider === provider && v.voice === voice);
            if (!picked) return;
            useEditor.getState().edit((t) => {
              const tr = subtitleTrack(t);
              if (tr)
                tr.voice = {
                  provider: picked.provider,
                  voice: picked.voice,
                  language: picked.language.split("-")[0] ?? "en",
                };
            });
          }}
        >
          <option value="" disabled>
            Choose a voice…
          </option>
          {matching.map((v) => (
            <option key={`${v.provider}|${v.voice}`} value={`${v.provider}|${v.voice}`}>
              {v.voice.replace(/^[a-z]{2,3}-[A-Z]{2}-/, "").replace(/Neural$/, "")}{" "}
              {v.gender ? `(${v.gender})` : ""} · {v.provider}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

function navigatorLanguage() {
  return typeof navigator === "undefined" ? "en-US" : navigator.language || "en-US";
}
