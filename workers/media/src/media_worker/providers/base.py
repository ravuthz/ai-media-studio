from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol, runtime_checkable


class PermanentError(Exception):
    """A failure that retrying cannot fix (unknown voice, text rejected, missing dependency)."""


@dataclass(frozen=True)
class VoiceInfo:
    voice: str
    name: str
    language: str
    gender: str | None = None
    meta: dict = field(default_factory=dict)


@runtime_checkable
class SpeechProvider(Protocol):
    """One text-to-speech backend. Add a provider by implementing this and registering it."""

    name: str

    async def voices(self) -> list[VoiceInfo]:
        """Voices to publish to the API at startup."""
        ...

    async def synthesize(
        self, *, text: str, voice: str, language: str, model: str | None, out_dir: Path
    ) -> Path:
        """Writes audio for `text` into `out_dir` and returns its path (any format ffmpeg reads)."""
        ...
