from __future__ import annotations

from .base import PermanentError, SpeechProvider
from .edge import EdgeTTSProvider


class ProviderRegistry:
    def __init__(self, providers: list[SpeechProvider]) -> None:
        self._by_name = {p.name: p for p in providers}

    def get(self, name: str) -> SpeechProvider:
        provider = self._by_name.get(name)
        if provider is None:
            raise PermanentError(f"Unknown speech provider: {name}")
        return provider

    def all(self) -> list[SpeechProvider]:
        return list(self._by_name.values())


def default_registry() -> ProviderRegistry:
    return ProviderRegistry([EdgeTTSProvider()])
