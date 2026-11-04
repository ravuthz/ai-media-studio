from __future__ import annotations

from pathlib import Path

from .base import PermanentError, VoiceInfo


class EdgeTTSProvider:
    """Microsoft Edge online voices. Free, no key, 400+ voices including Khmer."""

    name = "edge"

    async def voices(self) -> list[VoiceInfo]:
        import edge_tts

        out = []
        for v in await edge_tts.list_voices():
            out.append(
                VoiceInfo(
                    voice=v["ShortName"],
                    name=v.get("FriendlyName") or v["ShortName"],
                    language=v.get("Locale", ""),
                    gender=(v.get("Gender") or "").lower() or None,
                )
            )
        return out

    async def synthesize(
        self, *, text: str, voice: str, language: str, model: str | None, out_dir: Path
    ) -> Path:
        import edge_tts

        target = out_dir / "edge.mp3"
        try:
            await edge_tts.Communicate(text, voice).save(str(target))
        except edge_tts.exceptions.NoAudioReceived as err:
            raise PermanentError(f"Edge TTS returned no audio for voice {voice}") from err
        except ValueError as err:  # invalid voice name
            raise PermanentError(str(err)) from err
        if not target.exists() or target.stat().st_size == 0:
            raise PermanentError("Edge TTS produced an empty file")
        return target
