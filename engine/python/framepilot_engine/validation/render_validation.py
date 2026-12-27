"""Automatic render validation (PRD §9.4, plan 2.3).

WHY: "reliability over fake magic" (PRD §3.6) — every render is checked before
it is shown to the user. A broken file (missing, truncated, or the wrong streams,
length, size or rate) fails and is discarded. A file that only looks or sounds
unusual (black, silent, clipping, a shape off the frame) is kept with a warning,
because the editor can look at it and decide (ADR 0211). This module runs the
PRD §9.4 checks via ffprobe (duration/streams) and ffmpeg analysis filters
(``blackdetect`` for black frames, ``volumedetect`` for audio clipping) and
assembles a :class:`ValidationReport`.

The probe function and the ffmpeg log runner are both injectable, and the log
**parsers** are pure, so the whole check matrix is unit-testable without the
binaries (dependency inversion).
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from enum import StrEnum
from pathlib import Path
from typing import Final, Literal

from pydantic import BaseModel, Field

from framepilot_engine.analysis.black import (
    BlackRange,
    blackdetect_argv,
    parse_black_ranges,
)

# Black-frame parsing/detection is shared with the first-class analyzer
# (plan B1.1) — QC and analysis must never drift apart on what "black" means.
from framepilot_engine.analysis.black import (  # re-exported for QC callers/tests
    detect_black_seconds as detect_black_seconds,
)
from framepilot_engine.analysis.black import (
    parse_black_seconds as parse_black_seconds,
)
from framepilot_engine.analysis.silence import SilentRange, parse_silence_ranges
from framepilot_engine.media.ffmpeg import (
    FFmpegError,
    Runner,
    find_ffmpeg,
    run_logs,
    whole_file_timeout,
)
from framepilot_engine.media.probe import MediaInfo, inspect_media
from framepilot_engine.validation.perceptual_thresholds import (
    EXPORT_MAX_AUDIO_DBFS,
    EXPORT_MAX_BLACK_RATIO,
)

_log = logging.getLogger(__name__)

# volumedetect findings are emitted on stderr in this form:
#   [Parsed_volumedetect_0 @ 0x..] max_volume: -3.1 dB
_MAX_VOLUME_RE = re.compile(r"max_volume:\s*(-?\d+(?:\.\d+)?) dB")

# A ProbeFn turns a path into MediaInfo; defaults to the real ffprobe-backed one.
ProbeFn = Callable[[Path], MediaInfo]


class CheckStatus(StrEnum):
    """Outcome of a single validation check."""

    PASS = "pass"
    #: The file is sound but may not look or sound as intended; ``detail`` is the sentence the
    #: editor reads. Never fails the render (ADR 0211).
    WARN = "warn"
    FAIL = "fail"
    SKIP = "skip"


class ValidationCheck(BaseModel):
    """The result of one render check (e.g. 'duration within tolerance')."""

    name: str
    status: CheckStatus
    detail: str | None = None


class ValidationReport(BaseModel):
    """Aggregate result of validating a rendered output (PRD §9.4)."""

    output_path: str
    ok: bool = Field(description="False only if a check found the file broken.")
    checks: list[ValidationCheck] = Field(default_factory=list)

    @classmethod
    def from_checks(cls, output_path: str, checks: list[ValidationCheck]) -> ValidationReport:
        """Build a report, deriving ``ok`` from the checks.

        :param output_path: The validated file path.
        :param checks: The individual check results.
        :returns: A :class:`ValidationReport` with ``ok`` computed.
        """
        ok = all(c.status != CheckStatus.FAIL for c in checks)
        return cls(output_path=output_path, ok=ok, checks=checks)


class ExpectedRender(BaseModel):
    """Expectations to validate the output against (from the timeline)."""

    duration_seconds: float | None = Field(default=None, description="Expected duration.")
    expect_video: bool = Field(default=True, description="Whether a video stream is expected.")
    expect_audio: bool = Field(default=True, description="Whether an audio stream is expected.")
    duration_tolerance_seconds: float = Field(default=0.1, description="Allowed duration drift.")
    max_black_ratio: float = Field(
        default=EXPORT_MAX_BLACK_RATIO,
        description=(
            "Warn if at least this fraction of the video duration is black — i.e. the "
            "render is (near-)entirely black, the real failure mode. Not 1.0 because "
            "ffmpeg blackdetect undercounts the final frame, so a fully-black N-second "
            "clip reports ~ (N - 1 frame); 0.95 catches that while leaving ample room "
            "for legitimate black intros/dark scenes."
        ),
    )
    # --- the intended spec (goal.md Workstream F: "validate every export against the
    # intended spec — duration, resolution, frame rate, audio presence, no black or
    # silent tails"). Each is optional so a caller with no expectation gets a SKIP,
    # never a guess.
    width: int | None = Field(default=None, description="Expected output width in pixels.")
    height: int | None = Field(default=None, description="Expected output height in pixels.")
    fps: float | None = Field(default=None, description="Expected output frame rate.")
    fps_tolerance: float = Field(
        default=0.05,
        description=(
            "Allowed frame-rate drift. 29.97 is reported as 30000/1001 = 29.970029…, and "
            "a variable-rate source can land a hair off; 0.05 absorbs that and still "
            "catches a 30 fps export that came out at 25 or 60."
        ),
    )
    max_black_tail_seconds: float = Field(
        default=0.2,
        description=(
            "Warn if the picture ends on this much more black than the edit authored. A "
            "render that runs a few frames past its last clip is the common shape of a "
            "duration mismatch that the duration tolerance alone lets through; 0.2 s is six "
            "frames at 30 fps, well above blackdetect's final-frame undercount and below "
            "anything an editor would call a fade-to-black."
        ),
    )
    authored_dark_tail_seconds: float = Field(
        default=0.0,
        ge=0.0,
        description=(
            "Seconds at the end that the edit draws dark on purpose: a fade or transition out to "
            "black, an end card on black (render/authored_tail.py). A white title on black covers "
            "about 1% of the frame, under blackdetect's 2% floor, so the card itself does not "
            "stop the black."
        ),
    )
    max_silent_tail_seconds: float = Field(
        default=1.0,
        description=(
            "Warn if the audio ends on this much more silence than the edit authored. A full "
            "second of digital silence means the sound stopped before the picture did."
        ),
    )
    authored_silent_tail_seconds: float = Field(
        default=0.0,
        ge=0.0,
        description=(
            "Seconds at the end that the edit leaves silent on purpose: after its last sound, "
            "and the fade out into that."
        ),
    )
    element_count: int = Field(
        default=0,
        description="Visible element clips (shapes) the export draws; 0 skips the element check.",
    )
    offscreen_elements: list[str] = Field(
        default_factory=list,
        description=(
            "One sentence per element placed entirely outside the frame at its midpoint: it "
            "renders as nothing, which the export must say rather than ship (plan/elements, "
            "PRD section 9.4)."
        ),
    )
    max_audio_dbfs: float = Field(
        default=EXPORT_MAX_AUDIO_DBFS,
        description=(
            "Warn if peak audio reaches/exceeds this dBFS. NOT 0.0: 0 dBFS is digital "
            "full scale — the normal ceiling, not clipping. Real audio routinely peaks "
            "at exactly 0.0 dBFS, and lossy (AAC) exports decode with sub-dB "
            "inter-sample overshoot that ``volumedetect`` reports as ~0.0 to +1 dB, so a "
            "0.0 threshold rejects perfectly good audio-packed exports. +1.0 dBFS "
            "absorbs that codec overshoot while still catching gross overflow/clipping."
        ),
    )


# --- Pure parsers (unit-testable without ffmpeg) -----------------------------


def parse_max_volume_dbfs(logs: str) -> float | None:
    """Extract ``max_volume`` (dBFS) from ffmpeg ``volumedetect`` output.

    :param logs: ffmpeg stderr text.
    :returns: The peak volume in dBFS, or ``None`` if not present.
    """
    match = _MAX_VOLUME_RE.search(logs)
    return float(match.group(1)) if match else None


# --- ffmpeg detection (injectable runner) ------------------------------------


def detect_max_volume_dbfs(path: Path, *, runner: Runner) -> float | None:
    """Run ffmpeg ``volumedetect`` on ``path`` and return peak dBFS (or None)."""
    argv = [
        find_ffmpeg(),
        "-hide_banner",
        "-nostats",
        "-i",
        str(path),
        "-vn",
        "-af",
        "volumedetect",
        "-f",
        "null",
        "-",
    ]
    return parse_max_volume_dbfs(runner(argv))


#: blackdetect tuned for render QC: even the shortest black run must be counted, so
#: the window is 0.05 s rather than the analyzer's editorial 0.5 s.
_QC_BLACKDETECT_PARAMS = "d=0.05:pic_th=0.98:pix_th=0.10"
#: silencedetect tuned for a silent TAIL: digital silence, not a quiet passage. -50 dB
#: is far below a music fade's last audible seconds and far above encoder noise.
SILENCE_DBFS: Final = -50
_QC_SILENCE_MIN_SECONDS = 0.1
#: How close to the end a black/silent span must reach to count as a tail. blackdetect
#: undercounts the final frame and silencedetect closes at the last decoded sample, so a
#: span ending within 0.1 s of the reported duration reaches the end.
_TAIL_REACH_SECONDS = 0.1


def detect_black_qc(path: Path, *, runner: Runner) -> tuple[float, list[BlackRange]]:
    """Run ``blackdetect`` once for QC and return (total black seconds, black spans).

    One ffmpeg pass serves both the whole-render black ratio and the black-tail check.
    """
    logs = runner(blackdetect_argv(path, _QC_BLACKDETECT_PARAMS))
    return parse_black_seconds(logs), parse_black_ranges(logs)


def detect_silence_qc(
    path: Path, *, runner: Runner, total_duration: float | None
) -> list[SilentRange]:
    """Run ``silencedetect`` tuned for a silent tail and return the silent spans."""
    argv = [
        find_ffmpeg(),
        "-hide_banner",
        "-nostats",
        "-i",
        str(path),
        "-vn",
        "-af",
        f"silencedetect=noise={SILENCE_DBFS}dB:d={_QC_SILENCE_MIN_SECONDS}",
        "-f",
        "null",
        "-",
    ]
    return parse_silence_ranges(runner(argv), total_duration=total_duration)


def tail_seconds(spans: list[BlackRange] | list[SilentRange], duration: float) -> float:
    """How much of the end of a ``duration``-second file the last span covers (pure).

    Zero when no span reaches the end. Spans are start-ordered by their parsers, so the
    last one is the only candidate; its reach is judged against
    :data:`_TAIL_REACH_SECONDS`.
    """
    if not spans or duration <= 0:
        return 0.0
    last = spans[-1]
    if last.end < duration - _TAIL_REACH_SECONDS:
        return 0.0
    return max(0.0, duration - last.start)


# --- Top-level validation ----------------------------------------------------


#: The bound each analysis pass keeps on a short file (:func:`whole_file_timeout`).
_MIN_PASS_TIMEOUT_SECONDS: Final = 60.0


def validate_render(
    path: Path,
    expected: ExpectedRender,
    *,
    probe: ProbeFn | None = None,
    log_runner: Runner | None = None,
    timeout: float | Literal["scaled"] | None = "scaled",
) -> ValidationReport:
    """Validate a rendered file against expectations (PRD §9.4).

    Checks: file exists, non-zero bytes, video stream present, audio stream
    present if expected, duration, resolution and frame rate; any of these fails the
    report. Black, silence, clipping and off-frame shapes only ever ``WARN``. Checks
    ``SKIP`` when not applicable.

    :param path: Path to the rendered output (assumed already sandbox-resolved).
    :param expected: Expected duration/streams/thresholds from the timeline.
    :param probe: Media prober; defaults to the ffprobe-backed
        :func:`framepilot_engine.media.probe.inspect_media`.
    :param log_runner: ffmpeg stderr runner; defaults to
        :func:`framepilot_engine.media.ffmpeg.run_logs`.
    :param timeout: Per-ffmpeg-call timeout in seconds; ``None`` is unbounded. ``"scaled"``
        grows with the probed duration, since every pass decodes the whole file.
    :returns: A :class:`ValidationReport` (``ok`` derived from the checks).
    """
    probe = probe or inspect_media
    checks: list[ValidationCheck] = []

    # 1. File exists — without it nothing else can be checked.
    if not path.exists():
        checks.append(
            ValidationCheck(name="file_exists", status=CheckStatus.FAIL, detail="missing")
        )
        return ValidationReport.from_checks(str(path), checks)
    checks.append(ValidationCheck(name="file_exists", status=CheckStatus.PASS))

    # 2. Non-zero bytes.
    size = path.stat().st_size
    if size == 0:
        checks.append(ValidationCheck(name="non_empty", status=CheckStatus.FAIL, detail="0 bytes"))
        return ValidationReport.from_checks(str(path), checks)
    checks.append(
        ValidationCheck(name="non_empty", status=CheckStatus.PASS, detail=f"{size} bytes")
    )

    # 3. Probe — a probe failure on a non-empty file means a corrupt/invalid render.
    try:
        info = probe(path)
    except FFmpegError as exc:
        checks.append(ValidationCheck(name="probe", status=CheckStatus.FAIL, detail=str(exc)))
        return ValidationReport.from_checks(str(path), checks)

    pass_timeout = (
        whole_file_timeout(info.duration_seconds or 0.0, _MIN_PASS_TIMEOUT_SECONDS)
        if timeout == "scaled"
        else timeout
    )
    log_runner = log_runner or (lambda argv: run_logs(argv, timeout=pass_timeout))

    checks.append(_complete_check(path, size))
    checks.append(_video_stream_check(info, expected))
    checks.append(_audio_stream_check(info, expected))
    checks.append(_duration_check(info, expected))
    checks.append(_resolution_check(info, expected))
    checks.append(_frame_rate_check(info, expected))
    checks.extend(
        _measured(
            ("black_frames", "black_tail"),
            "The picture could not be checked. Play the file before you share it.",
            lambda: _black_checks(path, info, expected, log_runner),
        )
    )
    checks.extend(
        _measured(
            ("audio_clipping", "silent_tail"),
            "The sound could not be checked. Play the file before you share it.",
            lambda: [
                _audio_clipping_check(path, info, expected, log_runner),
                _silent_tail_check(path, info, expected, log_runner),
            ],
        )
    )
    checks.append(_elements_on_screen_check(expected))

    return ValidationReport.from_checks(str(path), checks)


def _measured(
    names: tuple[str, ...], unmeasured: str, measure: Callable[[], list[ValidationCheck]]
) -> list[ValidationCheck]:
    """Run a content measurement; when ffmpeg cannot finish it, warn once and keep the render."""
    try:
        return measure()
    except FFmpegError as exc:
        _log.warning("render content check could not run (%s): %s", ", ".join(names), exc)
        return [
            ValidationCheck(name=names[0], status=CheckStatus.WARN, detail=unmeasured),
            *(ValidationCheck(name=name, status=CheckStatus.SKIP) for name in names[1:]),
        ]


#: Plain-language sentences for the checks an editor can act on. Anything not listed
#: falls back to "<name>: <detail>", which is still true, just less friendly.
def plain_failures(report: ValidationReport) -> list[str]:
    """One sentence per failed check, in words a non-technical user can act on.

    :param report: The validation report.
    :returns: The failed checks as sentences (empty when the report is ok).
    """
    lines: list[str] = []
    for check in report.checks:
        if check.status != CheckStatus.FAIL:
            continue
        detail = check.detail or ""
        match check.name:
            case "duration":
                lines.append(f"The export is not the length of the timeline ({detail}).")
            case "resolution":
                lines.append(f"The export is not the requested size ({detail}).")
            case "frame_rate":
                lines.append(f"The export is not the requested frame rate ({detail}).")
            case "complete":
                lines.append("The export was cut off before it finished.")
            case "video_stream":
                lines.append("The export has no picture.")
            case "audio_stream":
                lines.append("The export has no sound.")
            case _:
                lines.append(f"{check.name}: {detail}" if detail else check.name)
    return lines


def _elements_on_screen_check(expected: ExpectedRender) -> ValidationCheck:
    """Every visible shape is at least partly inside the frame (plan/elements EL4a)."""
    if expected.element_count == 0:
        return ValidationCheck(name="elements_on_screen", status=CheckStatus.SKIP)
    if expected.offscreen_elements:
        return ValidationCheck(
            name="elements_on_screen",
            status=CheckStatus.WARN,
            detail=" ".join(expected.offscreen_elements),
        )
    return ValidationCheck(name="elements_on_screen", status=CheckStatus.PASS)


def _complete_check(path: Path, size: int) -> ValidationCheck:
    """Whether an MP4/MOV holds all the data its top-level boxes declare.

    Exports carry their index first (``+faststart``), so a file cut in half still probes at its
    full length and decodes without an ffmpeg error exit.
    """
    offset = 0
    with path.open("rb") as file:
        while offset < size:
            file.seek(offset)
            header = file.read(16)
            if offset == 0 and header[4:8] != b"ftyp":
                return ValidationCheck(name="complete", status=CheckStatus.SKIP, detail="not MP4")
            length = int.from_bytes(header[:4])
            if length == 1:  # a 64-bit length follows the type
                length = int.from_bytes(header[8:16])
            elif length == 0:  # the box runs to the end of the file
                length = size - offset
            if length < 8 or offset + length > size:
                return ValidationCheck(name="complete", status=CheckStatus.FAIL)
            offset += length
    return ValidationCheck(name="complete", status=CheckStatus.PASS)


def _video_stream_check(info: MediaInfo, expected: ExpectedRender) -> ValidationCheck:
    if not expected.expect_video:
        return ValidationCheck(name="video_stream", status=CheckStatus.SKIP, detail="not expected")
    status = CheckStatus.PASS if info.has_video else CheckStatus.FAIL
    return ValidationCheck(name="video_stream", status=status)


def _audio_stream_check(info: MediaInfo, expected: ExpectedRender) -> ValidationCheck:
    if not expected.expect_audio:
        return ValidationCheck(name="audio_stream", status=CheckStatus.SKIP, detail="not expected")
    status = CheckStatus.PASS if info.has_audio else CheckStatus.FAIL
    return ValidationCheck(name="audio_stream", status=status)


def _duration_check(info: MediaInfo, expected: ExpectedRender) -> ValidationCheck:
    if expected.duration_seconds is None:
        return ValidationCheck(name="duration", status=CheckStatus.SKIP, detail="no expectation")
    if info.duration_seconds is None:
        return ValidationCheck(name="duration", status=CheckStatus.FAIL, detail="unknown duration")
    drift = abs(info.duration_seconds - expected.duration_seconds)
    detail = f"actual={info.duration_seconds:.3f}s expected={expected.duration_seconds:.3f}s"
    status = CheckStatus.PASS if drift <= expected.duration_tolerance_seconds else CheckStatus.FAIL
    return ValidationCheck(name="duration", status=status, detail=detail)


def _resolution_check(info: MediaInfo, expected: ExpectedRender) -> ValidationCheck:
    if expected.width is None or expected.height is None:
        return ValidationCheck(name="resolution", status=CheckStatus.SKIP, detail="no expectation")
    if not info.has_video:
        return ValidationCheck(name="resolution", status=CheckStatus.SKIP, detail="no video")
    stream = info.video_streams[0]
    if stream.width is None or stream.height is None:
        return ValidationCheck(name="resolution", status=CheckStatus.FAIL, detail="unknown size")
    detail = f"actual={stream.width}x{stream.height} expected={expected.width}x{expected.height}"
    ok = stream.width == expected.width and stream.height == expected.height
    return ValidationCheck(
        name="resolution", status=CheckStatus.PASS if ok else CheckStatus.FAIL, detail=detail
    )


def _frame_rate_check(info: MediaInfo, expected: ExpectedRender) -> ValidationCheck:
    if expected.fps is None:
        return ValidationCheck(name="frame_rate", status=CheckStatus.SKIP, detail="no expectation")
    if not info.has_video:
        return ValidationCheck(name="frame_rate", status=CheckStatus.SKIP, detail="no video")
    fps = info.video_streams[0].fps
    if fps is None:
        return ValidationCheck(
            name="frame_rate", status=CheckStatus.FAIL, detail="unknown frame rate"
        )
    detail = f"actual={fps:.3f} expected={expected.fps:.3f}"
    ok = abs(fps - expected.fps) <= expected.fps_tolerance
    return ValidationCheck(
        name="frame_rate", status=CheckStatus.PASS if ok else CheckStatus.FAIL, detail=detail
    )


def _black_checks(
    path: Path,
    info: MediaInfo,
    expected: ExpectedRender,
    log_runner: Runner,
) -> list[ValidationCheck]:
    """The whole-render black ratio and the black tail, from ONE blackdetect pass."""
    if not info.has_video:
        skip = ValidationCheck(status=CheckStatus.SKIP, detail="no video", name="black_frames")
        return [skip, skip.model_copy(update={"name": "black_tail"})]
    black_seconds, spans = detect_black_qc(path, runner=log_runner)
    if not info.duration_seconds:
        # Can't compute a ratio or a tail; report the raw figure without failing.
        return [
            ValidationCheck(
                name="black_frames", status=CheckStatus.PASS, detail=f"{black_seconds:.3f}s black"
            ),
            ValidationCheck(name="black_tail", status=CheckStatus.SKIP, detail="unknown duration"),
        ]
    allowed_tail = expected.authored_dark_tail_seconds + expected.max_black_tail_seconds
    ratio = black_seconds / info.duration_seconds
    if ratio >= expected.max_black_ratio and allowed_tail < info.duration_seconds:
        # Naming the tail as well would report one defect twice.
        return [
            ValidationCheck(
                name="black_frames",
                status=CheckStatus.WARN,
                detail="The whole video is black. Check that your clips are visible.",
            ),
            ValidationCheck(name="black_tail", status=CheckStatus.SKIP, detail="black throughout"),
        ]
    # Sound that outlasts the picture exports as a video stream that ends early: there are no
    # black frames to detect, but the viewer has nothing to look at either.
    picture_end = info.video_streams[0].duration_seconds or info.duration_seconds
    missing = max(0.0, info.duration_seconds - picture_end)
    if missing < _TAIL_REACH_SECONDS:
        picture_end, missing = info.duration_seconds, 0.0
    tail = missing + tail_seconds(spans, picture_end)
    return [
        ValidationCheck(
            name="black_frames", status=CheckStatus.PASS, detail=f"black_ratio={ratio:.3f}"
        ),
        ValidationCheck(
            name="black_tail",
            status=CheckStatus.WARN,
            detail=f"The last {_spoken_seconds(tail)} s is black. "
            "If that is your fade out, ignore this.",
        )
        if tail >= allowed_tail
        else ValidationCheck(
            name="black_tail", status=CheckStatus.PASS, detail=f"black_tail={tail:.3f}s"
        ),
    ]


def _spoken_seconds(seconds: float) -> str:
    return f"{round(seconds, 1):g}"


def _silent_tail_check(
    path: Path,
    info: MediaInfo,
    expected: ExpectedRender,
    log_runner: Runner,
) -> ValidationCheck:
    if not expected.expect_audio or not info.has_audio:
        return ValidationCheck(name="silent_tail", status=CheckStatus.SKIP, detail="no audio")
    if not info.duration_seconds:
        return ValidationCheck(
            name="silent_tail", status=CheckStatus.SKIP, detail="unknown duration"
        )
    spans = detect_silence_qc(path, runner=log_runner, total_duration=info.duration_seconds)
    tail = tail_seconds(spans, info.duration_seconds)
    if tail >= expected.authored_silent_tail_seconds + expected.max_silent_tail_seconds:
        return ValidationCheck(
            name="silent_tail",
            status=CheckStatus.WARN,
            detail=f"The last {_spoken_seconds(tail)} s is silent. "
            "If you meant the sound to stop there, ignore this.",
        )
    return ValidationCheck(
        name="silent_tail", status=CheckStatus.PASS, detail=f"silent_tail={tail:.3f}s"
    )


def _audio_clipping_check(
    path: Path,
    info: MediaInfo,
    expected: ExpectedRender,
    log_runner: Runner,
) -> ValidationCheck:
    if not info.has_audio:
        return ValidationCheck(name="audio_clipping", status=CheckStatus.SKIP, detail="no audio")
    peak = detect_max_volume_dbfs(path, runner=log_runner)
    if peak is None:
        return ValidationCheck(
            name="audio_clipping", status=CheckStatus.SKIP, detail="no measurement"
        )
    if peak >= expected.max_audio_dbfs:
        return ValidationCheck(
            name="audio_clipping",
            status=CheckStatus.WARN,
            detail="The sound is loud enough to distort. Turn it down if you hear crackling.",
        )
    return ValidationCheck(
        name="audio_clipping", status=CheckStatus.PASS, detail=f"max_volume={peak} dBFS"
    )
