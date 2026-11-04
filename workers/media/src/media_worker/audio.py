from __future__ import annotations

import asyncio
import json
from pathlib import Path


class MediaToolError(RuntimeError):
    pass


async def _run(*args: str) -> bytes:
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    out, err = await proc.communicate()
    if proc.returncode != 0:
        raise MediaToolError(f"{args[0]} failed: {err.decode(errors='replace')[-500:]}")
    return out


async def duration(path: Path) -> float:
    out = await _run("ffprobe", "-v", "error", "-print_format", "json", "-show_format", str(path))
    value = json.loads(out).get("format", {}).get("duration")
    if value is None:
        raise MediaToolError(f"No duration for {path}")
    return float(value)


async def to_speech_wav(source: Path, target: Path, loudness_lufs: float) -> None:
    """Any audio → mono 48 kHz 16-bit WAV, silence trimmed at both ends, loudness normalised.

    Trimming matters: TTS engines pad clips with silence, which wastes cue time and
    makes speed fitting speed up speech that did not need it.
    """
    trim = "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05"
    filters = ",".join(
        [
            trim,
            "areverse",
            trim,
            "areverse",
            f"loudnorm=I={loudness_lufs}:TP=-1.5:LRA=11",
        ]
    )
    await _run(
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
        "-af", filters, "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", str(target),
    )
