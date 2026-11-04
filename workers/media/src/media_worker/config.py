from __future__ import annotations

import os
import socket
from dataclasses import dataclass, field
from pathlib import Path


@dataclass(frozen=True)
class Config:
    database_url: str
    storage_dir: Path
    work_dir: Path
    concurrency: int
    worker_id: str
    poll_seconds: float = 5.0
    heartbeat_seconds: float = 1.0
    # Loudness every generated clip is normalised to, so lines from different voices match.
    speech_loudness_lufs: float = -16.0
    whisper_device: str = field(default="auto")


# Repo root (workers/media/src/media_worker/config.py → 4 levels up), so paths match the other services.
ROOT = Path(__file__).resolve().parents[4]


def _dotenv(path: Path) -> dict[str, str]:
    """Minimal .env reader: KEY=VALUE lines, # comments, optional quotes."""
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        out[key.strip()] = value.strip().strip('"').strip("'")
    return out


def load_config(env: dict[str, str] | None = None) -> Config:
    if env is None:
        env = {**_dotenv(ROOT / ".env"), **os.environ}
    env = dict(env)
    return Config(
        database_url=env.get("DATABASE_URL", "postgres://localhost/ai_media_studio"),
        storage_dir=(ROOT / env.get("STORAGE_DIR", "data/storage")).resolve(),
        work_dir=(ROOT / env.get("WORK_DIR", "data/work")).resolve(),
        concurrency=int(env.get("MEDIA_CONCURRENCY", "4")),
        worker_id=f"media@{socket.gethostname()}:{os.getpid()}",
        speech_loudness_lufs=float(env.get("SPEECH_LOUDNESS_LUFS", "-16")),
        whisper_device=env.get("WHISPER_DEVICE", "auto"),
    )
