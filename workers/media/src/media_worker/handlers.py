"""Job handlers. Each takes a JobContext and returns the job's result dict."""

from __future__ import annotations

import shutil
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from psycopg_pool import AsyncConnectionPool

from . import audio
from .config import Config
from .providers import PermanentError, ProviderRegistry
from .queue import Job
from .storage import LocalStorage, speech_key


@dataclass
class JobContext:
    job: Job
    pool: AsyncConnectionPool
    storage: LocalStorage
    config: Config
    providers: ProviderRegistry
    progress: Callable[[float], None]


async def generate_speech(ctx: JobContext) -> dict[str, Any]:
    payload = ctx.job.payload
    hash_ = payload["hash"]
    text = payload["text"]
    voice = payload["voice"]
    provider = ctx.providers.get(voice["provider"])

    ctx.config.work_dir.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f"speech-{hash_[:8]}-", dir=ctx.config.work_dir))
    try:
        raw = await provider.synthesize(
            text=text,
            voice=voice["voice"],
            language=voice.get("language", "en"),
            model=voice.get("model"),
            out_dir=tmp,
        )
        ctx.progress(0.7)
        wav = tmp / "speech.wav"
        await audio.to_speech_wav(raw, wav, ctx.config.speech_loudness_lufs)
        seconds = await audio.duration(wav)
        key = speech_key(hash_)
        ctx.storage.adopt(key, wav)
        async with ctx.pool.connection() as conn:
            await conn.execute(
                """UPDATE generations SET status = 'ready', storage_key = %s, duration = %s, error = NULL,
                     updated_at = now() WHERE hash = %s""",
                (key, seconds, hash_),
            )
        return {"hash": hash_, "duration": seconds}
    except Exception as err:
        final = isinstance(err, PermanentError) or ctx.job.attempts >= ctx.job.max_attempts
        if final:
            async with ctx.pool.connection() as conn:
                await conn.execute(
                    "UPDATE generations SET status = 'failed', error = %s, updated_at = now() WHERE hash = %s",
                    (str(err)[:1000], hash_),
                )
        raise
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


async def transcribe(ctx: JobContext) -> dict[str, Any]:
    """Speech-to-text with faster-whisper. Returns cues; the client merges them into its timeline."""
    try:
        from faster_whisper import WhisperModel
    except ImportError as err:
        raise PermanentError(
            "Transcription is not installed. Run: cd workers/media && uv sync --extra stt"
        ) from err

    payload = ctx.job.payload
    async with ctx.pool.connection() as conn:
        cur = await conn.execute("SELECT storage_key FROM assets WHERE id = %s", (payload["assetId"],))
        row = await cur.fetchone()
    if not row:
        raise PermanentError("Asset no longer exists")
    source = ctx.storage.path(row[0])

    import asyncio

    def work() -> tuple[list[dict[str, Any]], str]:
        model = WhisperModel(payload.get("model", "base"), device=ctx.config.whisper_device, compute_type="auto")
        segments, info = model.transcribe(str(source), language=payload.get("language"), vad_filter=True)
        total = info.duration or 1
        cues = []
        for seg in segments:
            cues.append({"start": round(seg.start, 3), "end": round(seg.end, 3), "text": seg.text.strip()})
            ctx.progress(min(0.99, seg.end / total))
        return cues, info.language

    cues, language = await asyncio.to_thread(work)
    return {"cues": cues, "language": language}


HANDLERS = {"speech.generate": generate_speech, "stt.transcribe": transcribe}
