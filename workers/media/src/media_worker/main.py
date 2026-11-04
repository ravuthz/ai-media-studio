from __future__ import annotations

import asyncio
import json
import logging
import signal
import time

from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool

from . import queue
from .config import Config, load_config
from .handlers import HANDLERS, JobContext
from .providers import PermanentError, ProviderRegistry, default_registry
from .storage import LocalStorage

log = logging.getLogger("media-worker")


async def publish_voices(pool: AsyncConnectionPool, providers: ProviderRegistry) -> None:
    """Upserts every provider's voice list so the API can serve it without calling providers."""
    for provider in providers.all():
        try:
            voices = await provider.voices()
        except Exception as err:  # a provider being offline must not stop the worker
            log.warning("could not list voices for %s: %s", provider.name, err)
            continue
        async with pool.connection() as conn, conn.cursor() as cur:
            await cur.executemany(
                """INSERT INTO voices (provider, voice, name, language, gender, meta, updated_at)
                   VALUES (%s, %s, %s, %s, %s, %s::jsonb, now())
                   ON CONFLICT (provider, voice) DO UPDATE SET name = EXCLUDED.name,
                     language = EXCLUDED.language, gender = EXCLUDED.gender, meta = EXCLUDED.meta,
                     updated_at = now()""",
                [(provider.name, v.voice, v.name, v.language, v.gender, json.dumps(v.meta)) for v in voices],
            )
        log.info("published %d voices for %s", len(voices), provider.name)


class Worker:
    def __init__(self, config: Config, providers: ProviderRegistry) -> None:
        self.config = config
        self.providers = providers
        self.storage = LocalStorage(config.storage_dir)
        self.pool = AsyncConnectionPool(config.database_url, min_size=1, max_size=config.concurrency + 2, open=False)
        self.slots = asyncio.Semaphore(config.concurrency)
        self.wake = asyncio.Event()
        self.stopping = asyncio.Event()
        self.tasks: set[asyncio.Task] = set()

    async def listen(self) -> None:
        """Wakes the claim loop the moment a job is queued (NOTIFY), instead of waiting for the poll."""
        while not self.stopping.is_set():
            try:
                async with await AsyncConnection.connect(self.config.database_url, autocommit=True) as conn:
                    await conn.execute("LISTEN job_events")
                    async for note in conn.notifies():
                        if '"queued"' in note.payload:
                            self.wake.set()
                        if self.stopping.is_set():
                            return
            except Exception as err:
                log.warning("listen connection lost: %s", err)
                await asyncio.sleep(2)

    async def run(self) -> None:
        await self.pool.open()
        await publish_voices(self.pool, self.providers)
        listener = asyncio.create_task(self.listen())
        last_reap = 0.0
        while not self.stopping.is_set():
            if time.monotonic() - last_reap > 30:
                async with self.pool.connection() as conn:
                    await queue.reap_stale(conn)
                last_reap = time.monotonic()

            await self.slots.acquire()
            try:
                async with self.pool.connection() as conn:
                    job = await queue.claim(conn, list(HANDLERS), self.config.worker_id)
            except Exception:
                self.slots.release()
                log.exception("claim failed")
                await asyncio.sleep(self.config.poll_seconds)
                continue
            if job is None:
                self.slots.release()
                self.wake.clear()
                try:
                    await asyncio.wait_for(self.wake.wait(), timeout=self.config.poll_seconds)
                except TimeoutError:
                    pass
                continue
            task = asyncio.create_task(self.execute(job))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)

        listener.cancel()
        if self.tasks:
            log.info("finishing %d running jobs", len(self.tasks))
            await asyncio.gather(*self.tasks, return_exceptions=True)
        await self.pool.close()

    async def execute(self, job: queue.Job) -> None:
        progress = {"value": 0.0, "reported": 0.0}
        started = time.monotonic()

        def report(value: float) -> None:
            progress["value"] = max(progress["value"], min(1.0, value))

        work = asyncio.create_task(
            HANDLERS[job.kind](
                JobContext(job=job, pool=self.pool, storage=self.storage, config=self.config,
                           providers=self.providers, progress=report)
            )
        )

        async def beat() -> None:
            while not work.done():
                await asyncio.sleep(self.config.heartbeat_seconds)
                value = progress["value"]
                send = value if value - progress["reported"] >= 0.01 else None
                if send is not None:
                    progress["reported"] = send
                try:
                    async with self.pool.connection() as conn:
                        alive = await queue.heartbeat(conn, job.id, send)
                except Exception:
                    continue
                if not alive:
                    work.cancel()

        beater = asyncio.create_task(beat())
        try:
            result = await work
            async with self.pool.connection() as conn:
                await queue.complete(conn, job.id, {**result, "ms": round((time.monotonic() - started) * 1000)})
            log.info("✓ %s %s in %.0fms", job.kind, job.id, (time.monotonic() - started) * 1000)
        except asyncio.CancelledError:
            async with self.pool.connection() as conn:
                await queue.mark_canceled(conn, job.id)
            log.info("⊘ %s %s canceled", job.kind, job.id)
        except Exception as err:
            async with self.pool.connection() as conn:
                status = await queue.fail(conn, job.id, str(err) or type(err).__name__,
                                          retryable=not isinstance(err, PermanentError))
            log.error("✗ %s %s (%s): %s", job.kind, job.id, status, err)
        finally:
            beater.cancel()
            self.slots.release()


def run() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    worker = Worker(load_config(), default_registry())

    async def main() -> None:
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, worker.stopping.set)
            loop.add_signal_handler(sig, worker.wake.set)
        log.info("media worker started (%d slots)", worker.config.concurrency)
        await worker.run()

    asyncio.run(main())


if __name__ == "__main__":
    run()
