from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import psycopg
import pytest
from psycopg_pool import AsyncConnectionPool

from media_worker import queue
from media_worker.config import load_config
from media_worker.handlers import JobContext, generate_speech
from media_worker.main import Worker, publish_voices
from media_worker.providers import PermanentError, ProviderRegistry, VoiceInfo
from media_worker.storage import LocalStorage, speech_key

DB = os.environ.get("TEST_DATABASE_URL", "postgres://localhost/ai_media_studio_test")
HASH = "b" * 64


class ToneProvider:
    """Offline stand-in: 0.4 s silence, 1 s tone, 0.4 s silence (to prove trimming)."""

    name = "tone"

    async def voices(self) -> list[VoiceInfo]:
        return [VoiceInfo(voice="tone-1", name="Tone", language="en-US", gender="female")]

    async def synthesize(self, *, text, voice, language, model, out_dir: Path) -> Path:
        if voice == "broken":
            raise PermanentError("unknown voice")
        out = out_dir / "tone.wav"
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=0.4",
            "-f", "lavfi", "-i", "sine=f=440:d=1:sample_rate=24000",
            "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=0.4",
            "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", str(out),
        )
        await proc.wait()
        return out


@pytest.fixture
async def pool():
    p = AsyncConnectionPool(DB, min_size=1, max_size=4, open=False)
    await p.open()
    async with p.connection() as conn:
        await conn.execute("TRUNCATE jobs, users, generations, voices CASCADE")
    yield p
    await p.close()


def config(tmp_path: Path):
    return load_config({"DATABASE_URL": DB, "STORAGE_DIR": str(tmp_path / "s"), "WORK_DIR": str(tmp_path / "w")})


async def enqueue_speech(pool, voice="tone-1", max_attempts=3) -> None:
    async with pool.connection() as conn:
        await conn.execute(
            "INSERT INTO generations (hash, kind, status) VALUES (%s, 'speech', 'pending')", (HASH,)
        )
        payload = {"hash": HASH, "text": "hello", "voice": {"provider": "tone", "voice": voice, "language": "en"}}
        await conn.execute(
            "INSERT INTO jobs (kind, queue, payload, max_attempts) VALUES ('speech.generate', 'media', %s::jsonb, %s)",
            (json.dumps(payload), max_attempts),
        )


async def test_generates_trimmed_normalised_speech(pool, tmp_path):
    cfg = config(tmp_path)
    await enqueue_speech(pool)
    async with pool.connection() as conn:
        job = await queue.claim(conn, ["speech.generate"], "t")
    assert job is not None
    seen: list[float] = []
    result = await generate_speech(
        JobContext(job=job, pool=pool, storage=LocalStorage(cfg.storage_dir), config=cfg,
                   providers=ProviderRegistry([ToneProvider()]), progress=seen.append)
    )
    # Silence padding is trimmed: about 1 s of tone remains, not 1.8 s.
    assert 0.9 < result["duration"] < 1.15
    assert seen == [0.7]
    assert (cfg.storage_dir / speech_key(HASH)).exists()
    async with pool.connection() as conn:
        row = await (await conn.execute("SELECT status, duration FROM generations WHERE hash = %s", (HASH,))).fetchone()
    assert row[0] == "ready"


async def test_worker_loop_runs_jobs_and_records_failures(pool, tmp_path):
    cfg = config(tmp_path)
    await enqueue_speech(pool, voice="broken")
    worker = Worker(cfg, ProviderRegistry([ToneProvider()]))
    worker.pool = pool  # reuse the open test pool
    worker.pool.open = _noop  # type: ignore[method-assign]
    worker.pool.close = _noop  # type: ignore[method-assign]

    run = asyncio.create_task(worker.run())
    for _ in range(50):
        async with pool.connection() as conn:
            row = await (await conn.execute("SELECT status, error FROM jobs")).fetchone()
        if row and row[0] == "failed":
            break
        await asyncio.sleep(0.1)
    worker.stopping.set()
    worker.wake.set()
    await asyncio.wait_for(run, 10)

    assert row is not None and row[0] == "failed"  # permanent: no retry
    assert "unknown voice" in row[1]
    async with pool.connection() as conn:
        gen = await (await conn.execute("SELECT status, error FROM generations WHERE hash = %s", (HASH,))).fetchone()
        voices = await (await conn.execute("SELECT provider, voice, gender FROM voices")).fetchall()
    assert gen[0] == "failed"
    assert voices == [("tone", "tone-1", "female")]


async def test_publish_voices_is_idempotent(pool):
    registry = ProviderRegistry([ToneProvider()])
    await publish_voices(pool, registry)
    await publish_voices(pool, registry)
    async with pool.connection() as conn:
        count = await (await conn.execute("SELECT count(*) FROM voices")).fetchone()
    assert count[0] == 1


def test_storage_rejects_escaping_keys(tmp_path):
    storage = LocalStorage(tmp_path)
    with pytest.raises(ValueError):
        storage.path("../etc/passwd")
    with pytest.raises(ValueError):
        storage.path("/abs")
    assert storage.path("generations/x.wav") == (tmp_path / "generations/x.wav").resolve()


@pytest.mark.skipif(not os.environ.get("LIVE_TTS"), reason="set LIVE_TTS=1 to call Edge TTS")
async def test_edge_live(tmp_path):
    from media_worker.providers.edge import EdgeTTSProvider

    out = await EdgeTTSProvider().synthesize(
        text="សួស្តី", voice="km-KH-SreymomNeural", language="km", model=None, out_dir=tmp_path
    )
    assert out.stat().st_size > 1000


async def _noop(*_a, **_k):
    return None


def test_sync_driver_available():
    # psycopg binary wheel installed and DB reachable
    with psycopg.connect(DB) as conn:
        assert conn.execute("SELECT 1").fetchone() == (1,)
