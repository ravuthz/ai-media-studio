"""Mirror of the key layout in packages/db/src/storage.ts."""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

_KEY = re.compile(r"^[a-z0-9][a-z0-9/_\-.]*$", re.IGNORECASE)


class LocalStorage:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()

    def path(self, key: str) -> Path:
        if not _KEY.match(key) or ".." in key:
            raise ValueError(f"Invalid storage key: {key}")
        full = (self.root / key).resolve()
        if self.root not in full.parents:
            raise ValueError(f"Storage key escapes root: {key}")
        return full

    def adopt(self, key: str, local_file: Path) -> int:
        """Moves a finished file into storage (atomic on the same filesystem)."""
        target = self.path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.replace(local_file, target)
        except OSError:
            shutil.move(str(local_file), target)
        return target.stat().st_size


def speech_key(hash_: str) -> str:
    return f"generations/speech/{hash_[:2]}/{hash_}.wav"
