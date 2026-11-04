# AI Media Studio

Upload a video, edit its subtitles, give every line an AI voice, and export an MP4
with the speech mixed in and the subtitles burned on. A rebuild of SUBTITLER on a
smaller, faster, testable stack.

## Architecture

```
apps/web  (React 19, Vite, TanStack, zustand)  ──HTTP + SSE──►  apps/api  (Bun, Hono)
                                                                   │
                                            Postgres: data + jobs queue (SKIP LOCKED, NOTIFY)
                                                   │                          │
                           workers/render (Bun + FFmpeg)          workers/media (Python)
                           upload processing, rendering           TTS (Edge), STT (Whisper)
                                                   └──── shared storage (data/storage) ────┘

packages/core  timeline schema, subtitle formats, speech fitting, ASS, FFmpeg render plan
packages/db    Drizzle schema + migrations, job queue, storage
```

The ideas that make it simpler and faster than the old app:

| Idea | What it replaces | Effect |
|---|---|---|
| **One timeline document** (`packages/core/src/timeline.ts`) | Three pipelines (editor, studio, shorts) with their own models and renderers | One render path, one schema, validated end to end with zod |
| **One FFmpeg graph** (`render-plan.ts`) built by a pure function | Hand-assembled command strings in services | Unit-tested without FFmpeg; input-side seeking; speech pre-mixed into one stem |
| **Content-addressed speech** (`speechHash`) | Per-subtitle audio files invalidated by hand | Same text + voice = same audio, across cues and projects. Retiming never regenerates; editing text invalidates instantly, client-side |
| **Fit speech at render time** (`fitSpeed`, `atempo`) | Generating at a guessed speed, then correcting | Generate once at natural speed; trim silence; time-stretch to the cue |
| **Postgres job queue** (`packages/db/src/queue.ts`) | In-process background tasks | Jobs survive restarts, retry with backoff, cancel, recover from dead workers; any number of workers |
| **Live events over SSE** | Polling | Job progress pushed from a Postgres `NOTIFY` trigger |
| **Proxies + waveform peaks** on upload | Scrubbing the original file | Smooth seeking on 4K sources; canvas timeline draws only what is visible |
| **Optimistic versioning** on timeline saves | Last write wins | A stale tab gets 409 and a "load latest" banner, never silent data loss |
| **No seeded credentials** | `adminz@gmail.com / 123123` | First registered account is admin; sessions are hashed random tokens |

## Run it

Requirements: [Bun](https://bun.sh) 1.3+, [uv](https://docs.astral.sh/uv/), FFmpeg (with libass), Postgres 15+.

```bash
cp .env.example .env                      # one file for every service
createdb ai_media_studio                  # or: docker compose up -d postgres (then set DATABASE_URL)
bun install
(cd workers/media && uv sync)             # add --extra stt for Whisper transcription
bun run db:migrate
bun run dev                               # api :8787, web :5173, render + media workers
```

Open http://localhost:5173 and register. The first account becomes admin.

Run services separately with `bun run dev:api`, `dev:web`, `dev:render`, `dev:media`.
Workers scale horizontally: start more of them against the same database and storage.

### Production

```bash
bun --cwd apps/web run build
WEB_DIST=apps/web/dist NODE_ENV=production bun run start:api   # serves the SPA and the API on one origin
bun run start:render
cd workers/media && uv run media-worker
```

On macOS set `RENDER_ENCODER=h264_videotoolbox`, with an NVIDIA GPU `h264_nvenc`, for hardware encoding.

## Tests

```bash
createdb ai_media_studio_test && DATABASE_URL=postgres://localhost/ai_media_studio_test bun run db:migrate
bun run test           # core, db queue, API, render worker (real FFmpeg), web: 65 tests
bun run test:media     # Python worker; LIVE_TTS=1 also calls Edge TTS
bun run lint && bun run typecheck
```

CI runs all of it on every push (`.github/workflows/ci.yml`).

## Status

Done (this slice): accounts, projects, streaming uploads with proxy and peaks,
subtitle editor (import/export SRT and VTT, inline editing, undo/redo, autosave),
per-cue and per-track voices, Edge TTS with dedupe and caching, speech fitting,
Whisper transcription (optional extra), styled burn-in with Khmer fonts,
preview and full MP4 export, live job progress, cancel and retry.

Next, on the same timeline engine:

1. **Studio**: multi-clip editing UI (trim, split, transitions beyond fade, overlays, templates).
2. **Shorts**: a generator that writes timelines (text → cues → stock media → render), no new renderer.
3. **More providers**: VoxCPM voice cloning, Gemini TTS, Demucs separation. Each is one class implementing `SpeechProvider`.
4. **S3 storage** behind the existing `Storage` interface; resumable (tus) uploads.
5. **Admin**: quotas UI, user management, provider credentials (encrypted).
6. **Migration script** from the old SUBTITLER database.
