"""ffmpeg/ffprobe binary discovery and subprocess invocation.

WHY: media inspection (plan 2.1) and render validation (plan 2.3) both shell out
to ``ffprobe``/``ffmpeg``. Centralising *where the binaries come from* and *how
they are run* here keeps that single concern in one place and — crucially — lets
the rest of the engine depend on an injectable :data:`Runner` callable so unit
tests can exercise the parsing/validation logic without the real binaries
installed (dependency inversion).

Binary discovery order (both binaries):

1. An explicit environment override — ``FRAMEPILOT_FFPROBE`` / ``FRAMEPILOT_FFMPEG``.
2. The binary on ``PATH`` (``shutil.which``).
3. For ffmpeg only: the copy bundled with ``imageio-ffmpeg`` (a hard dependency
   of MoviePy), so a render machine always has *an* ffmpeg even without a system
   install. ffprobe is **not** bundled by imageio-ffmpeg, so it must be on PATH
   or set via the override.

The EXPORT is the exception: every pixel it decodes goes through
:func:`find_export_ffmpeg`, the binary MoviePy itself runs, never this order (BR2.8).
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Sequence

from framepilot_engine.subprocess_safety import popen_argv, validate_safe_argv

# A Runner takes a fully-resolved argv (binary first) and returns captured
# stdout as text, raising FFmpegError on a non-zero exit or timeout. Injecting
# this lets callers/tests substitute a fake without touching subprocess.
Runner = Callable[[Sequence[str]], str]

_FFPROBE_ENV = "FRAMEPILOT_FFPROBE"
_FFMPEG_ENV = "FRAMEPILOT_FFMPEG"


class FFmpegError(RuntimeError):
    """An ffprobe/ffmpeg invocation failed (non-zero exit or timeout)."""


class FFmpegCancelledError(FFmpegError):
    """An ffmpeg run was stopped because its result is no longer wanted."""


class FFmpegNotFoundError(FFmpegError):
    """The requested ffprobe/ffmpeg binary could not be located."""


class NoAudioStreamError(FFmpegError):
    """An audio-only analysis was asked of media that carries no audio stream.

    Distinguished from a generic :class:`FFmpegError` because it is not a
    failure to fix but a fact about the file: an audio decode of a silent clip
    exits non-zero with ``Output file does not contain any stream``, and pasting
    that ffmpeg dump at a creator (or at the model, which then retries it)
    explains nothing. Callers turn this into "this clip has no audio track".
    """


def _from_env(var: str) -> str | None:
    """Return a usable binary path from environment variable ``var``, if set."""
    raw = os.environ.get(var)
    if not raw or not raw.strip():
        return None
    return raw.strip()


def find_ffprobe() -> str:
    """Locate the ``ffprobe`` binary.

    :returns: An absolute path or bare command name runnable as ffprobe.
    :raises FFmpegNotFoundError: If ffprobe cannot be found.
    """
    override = _from_env(_FFPROBE_ENV)
    if override:
        return override
    found = shutil.which("ffprobe")
    if found:
        return found
    raise FFmpegNotFoundError(
        "ffprobe not found. Install ffmpeg (which ships ffprobe) or set "
        f"{_FFPROBE_ENV} to its path. imageio-ffmpeg does NOT bundle ffprobe."
    )


def find_ffmpeg() -> str:
    """Locate the ``ffmpeg`` binary, falling back to the imageio-ffmpeg copy.

    :returns: An absolute path or bare command name runnable as ffmpeg.
    :raises FFmpegNotFoundError: If ffmpeg cannot be found by any route.
    """
    override = _from_env(_FFMPEG_ENV)
    if override:
        return override
    found = shutil.which("ffmpeg")
    if found:
        return found
    # MoviePy depends on imageio-ffmpeg, so this bundled binary is always present
    # on a render machine even when no system ffmpeg is installed.
    try:
        import imageio_ffmpeg

        return str(imageio_ffmpeg.get_ffmpeg_exe())
    except Exception as exc:  # pragma: no cover - exercised only without ffmpeg
        raise FFmpegNotFoundError(
            f"ffmpeg not found on PATH, via {_FFMPEG_ENV}, or via imageio-ffmpeg."
        ) from exc


def find_export_ffmpeg() -> str:
    """The ffmpeg the export decodes and encodes with: exactly the binary MoviePy runs.

    WHY not :func:`find_ffmpeg`: MoviePy never consults ``FRAMEPILOT_FFMPEG`` or ``PATH``; it
    runs ``moviepy.config.FFMPEG_BINARY`` (imageio-ffmpeg's bundled build unless MoviePy's own
    ``FFMPEG_BINARY`` / imageio's ``IMAGEIO_FFMPEG_EXE`` say otherwise). Different ffmpeg builds
    convert YUV to RGB differently (on Apple Silicon the bundled 7.1 uses libswscale's C tables,
    Homebrew's 8.1 does not; up to several levels apart), so a decode the export does outside
    MoviePy - the variable-frame-rate pts reader, the matte masters - must use this binary or
    one export draws two clips from the same camera with two colour converters (BR2.8).

    :returns: The path or command name MoviePy's readers and writer invoke.
    """
    from moviepy.config import FFMPEG_BINARY

    return str(FFMPEG_BINARY)


#: ffmpeg bound for a pass that decodes a whole file, per second of media. A decode's cost
#: is proportional to duration, and a flat 60 s failed a 58:51 interview whose measurement
#: takes 72.7 s. Measured on that 1080x608 H.264 file at 0.021 s/s; a 4K source is ~13x its
#: pixels and HEVC decodes at about twice H.264's cost in software, which puts 4K HEVC near
#: 0.5 s/s. One second per media second (a decode may take as long as the footage plays)
#: leaves 2x over that for a loaded machine. It is a stuck-process bound, not an expected
#: time.
_WHOLE_FILE_SECONDS_PER_MEDIA_SECOND = 1.0


def whole_file_timeout(duration_seconds: float, minimum: float) -> float:
    """The bound for one ffmpeg pass that decodes all of a ``duration_seconds`` file.

    :param minimum: The bound a short clip (or a still, whose duration is a nominal
        0.04 s) keeps.
    """
    return max(minimum, duration_seconds * _WHOLE_FILE_SECONDS_PER_MEDIA_SECOND)


def _run_checked(argv: Sequence[str], timeout: float | None) -> subprocess.CompletedProcess[bytes]:
    """Run ``argv`` to completion, raising on a missing binary, timeout, or
    non-zero exit. Returns the completed process so callers can read whichever
    stream they need (ffprobe → stdout; ffmpeg filters → stderr)."""
    # Argument-injection gate (PRD §18): validate shape before exec; argv
    # values may ultimately derive from user/agent input.
    args = validate_safe_argv(argv)
    try:
        completed = subprocess.run(
            args,
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError as exc:
        raise FFmpegNotFoundError(f"Binary not found: {args[0]!r}") from exc
    except subprocess.TimeoutExpired as exc:
        raise FFmpegError(f"Timed out after {timeout}s: {args[0]!r}") from exc

    if completed.returncode != 0:
        stderr = completed.stderr.decode("utf-8", errors="replace").strip()
        raise FFmpegError(f"{args[0]!r} exited {completed.returncode}: {stderr or '<no stderr>'}")
    return completed


def run(argv: Sequence[str], *, timeout: float | None = None) -> str:
    """Run ``argv`` capturing **stdout**; raise :class:`FFmpegError` on failure.

    This is the default :data:`Runner` for ffprobe, whose JSON goes to stdout.

    :param argv: Full argument vector with the binary as ``argv[0]``.
    :param timeout: Optional hard timeout in seconds.
    :returns: Captured stdout decoded as UTF-8 (errors replaced).
    :raises FFmpegError: On non-zero exit, timeout, or a missing binary.
    """
    return _run_checked(argv, timeout).stdout.decode("utf-8", errors="replace")


def run_logs(argv: Sequence[str], *, timeout: float | None = None) -> str:
    """Run ``argv`` capturing **stderr**; raise :class:`FFmpegError` on failure.

    ffmpeg analysis filters (``blackdetect``, ``volumedetect``) emit their
    findings on stderr while real output goes to ``-f null`` / a file, so render
    validation reads stderr rather than stdout.

    :param argv: Full argument vector with the binary as ``argv[0]``.
    :param timeout: Optional hard timeout in seconds.
    :returns: Captured stderr decoded as UTF-8 (errors replaced).
    :raises FFmpegError: On non-zero exit, timeout, or a missing binary.
    """
    return _run_checked(argv, timeout).stderr.decode("utf-8", errors="replace")


def run_bytes(argv: Sequence[str], *, timeout: float | None = None) -> bytes:
    """Run ``argv`` capturing **raw stdout bytes**; raise on failure.

    Used when ffmpeg streams binary data (e.g. decoded PCM for waveforms) to
    stdout, which must not be UTF-8 decoded.

    :param argv: Full argument vector with the binary as ``argv[0]``.
    :param timeout: Optional hard timeout in seconds.
    :returns: Captured stdout as raw bytes.
    :raises FFmpegError: On non-zero exit, timeout, or a missing binary.
    """
    return _run_checked(argv, timeout).stdout


#: How often a running transcode is checked for its deadline and for cancellation.
_TRANSCODE_POLL_SECONDS = 0.1


def _output_seconds(progress_line: str) -> float | None:
    """The media time in one ``-progress`` line, or ``None`` for any other line."""
    name, _, value = progress_line.strip().partition("=")
    if name != "out_time_us" or not value.lstrip("-").isdigit():
        return None  # "N/A" until the first frame is written
    return max(0, int(value)) / 1_000_000


def run_transcode(
    argv: Sequence[str],
    *,
    timeout: float | None = None,
    on_progress: Callable[[float], None] | None = None,
    cancelled: threading.Event | None = None,
) -> str:
    """Run a long ffmpeg command that reports how far it has got and can be stopped.

    :param argv: Full ffmpeg argument vector with the binary as ``argv[0]``.
    :param timeout: Optional hard timeout in seconds.
    :param on_progress: Called with the media seconds written so far, about twice a second,
        from a reader thread.
    :param cancelled: Once set, the process is killed.
    :returns: Captured stderr decoded as UTF-8 (errors replaced).
    :raises FFmpegCancelledError: If ``cancelled`` was set before the run ended.
    :raises FFmpegError: On non-zero exit, timeout, or a missing binary.
    """
    binary, *operands = argv
    deadline = None if timeout is None else time.monotonic() + timeout
    # stderr goes to a file: nothing reads it until the end, and a full pipe would stall ffmpeg.
    with tempfile.TemporaryFile() as errors:
        try:
            process = popen_argv(
                binary,
                ["-nostats", "-progress", "pipe:1", *operands],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=errors,
                text=True,
            )
        except FileNotFoundError as exc:
            raise FFmpegNotFoundError(f"Binary not found: {binary!r}") from exc

        def read_progress() -> None:
            assert process.stdout is not None  # opened as a pipe above
            for line in process.stdout:
                seconds = _output_seconds(line)
                if seconds is not None and on_progress is not None:
                    on_progress(seconds)

        with process:
            reader = threading.Thread(target=read_progress, name="ffmpeg-progress", daemon=True)
            reader.start()
            try:
                while True:
                    try:
                        process.wait(timeout=_TRANSCODE_POLL_SECONDS)
                        break
                    except subprocess.TimeoutExpired:
                        pass
                    if cancelled is not None and cancelled.is_set():
                        raise FFmpegCancelledError(f"Stopped: {binary!r}")
                    if deadline is not None and time.monotonic() > deadline:
                        raise FFmpegError(f"Timed out after {timeout}s: {binary!r}")
            finally:
                process.kill()  # does nothing once the process has exited
                reader.join()
        errors.seek(0)
        stderr = errors.read().decode("utf-8", errors="replace")
    if process.returncode != 0:
        raise FFmpegError(
            f"{binary!r} exited {process.returncode}: {stderr.strip() or '<no stderr>'}"
        )
    return stderr
