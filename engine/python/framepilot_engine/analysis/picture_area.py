"""The active picture inside a source's frame: are black bars baked into the footage?

WHY: every coverage and placement check reasons about a clip's rectangle in the output frame
and assumes the source's own frame is all picture. A 2.39:1 film delivered in a 16:9 file is
not: its bars are pixels of the file, so a clip that "fills the frame" still shows them, and a
caption at the usual height lands half on the picture and half on the bar. Seven agent runs
over such a file shipped the bars and none of them mentioned it, because nothing measured it.

WHAT COUNTS AS BARS. The cost of a wrong answer is asymmetric: a missed bar leaves things as
they were, while an invented one tells an editor to crop good footage. So all of these hold, or
the source is reported as all picture:

- **Black on every sampled frame.** Samples are spread over the whole file and folded into the
  brightest value each pixel ever takes, so one full-frame shot, or a dark scene with a light
  moving through it, is enough to rule bars out.
- **Straight edges.** The lit share of a row jumps from almost none to most of the row within a
  few pixels. Night sky above a skyline, vignettes and text on black all ramp up instead.
- **A matched pair.** Bars come on both opposite sides and about as deep as each other. A dark
  floor or a black sky over a level horizon is one-sided.
- **One axis.** Black on all four sides is indistinguishable from a product shot or a card
  photographed on black, so it is not claimed.

A small logo or timecode sitting in a bar does not hide it: a bar row may be lit for a small
share of its width.

The detector (:func:`detect_picture_area`) is pure over decoded frames;
:func:`measure_picture_area` samples a file through an injectable bytes runner.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np
import numpy.typing as npt
from pydantic import BaseModel, Field

from framepilot_engine.media.ffmpeg import FFmpegError, find_ffmpeg, run_bytes

__all__ = [
    "FULL_FRAME",
    "PICTURE_AREA_VERSION",
    "PictureArea",
    "RgbFrame",
    "SampledFrame",
    "decode_frame",
    "detect_picture_area",
    "measure_picture_area",
    "sample_times",
]

#: Bump when the detector would answer differently for the same bytes; it is part of the cache
#: key, so a bump re-measures instead of serving the old answer.
PICTURE_AREA_VERSION = 1

#: Brightest-channel level (0..255, full range) up to which a pixel is black. Video black
#: decodes to 0 and compression noise next to a picture edge stays in single digits; a night
#: sky's sensor noise reaches past this on some frame of the file.
_BLACK_LEVEL = 16
#: Largest share of a bar row that may be lit: room for a corner logo or a timecode.
_BAR_LIT_SHARE = 0.15
#: Smallest share of the picture's first row that must be lit for the edge to be an edge.
_EDGE_LIT_SHARE = 0.6
#: How far the jump between the two may take, as a share of the axis (at least two pixels):
#: scaling and compression blur an edge by a pixel or so, a gradient by far more.
_EDGE_SPAN_SHARE = 0.01
_EDGE_SPAN_MIN_PX = 2
#: A side thinner than this is encoder padding, not a bar anyone sees.
_MIN_BAR_SHARE = 0.015
#: How far the two bars of a pair may differ, as a share of the axis.
_MAX_BAR_MISMATCH = 0.03
#: Bars never take more than this of the frame; past it the "picture" is a strip on black.
_MAX_BARS_SHARE = 0.7

#: Frames sampled from a video, spread evenly over the file and clear of its ends, where
#: fades and slates live.
_SAMPLE_COUNT = 12
_SAMPLE_HEAD_SHARE = 0.03
_SAMPLE_TAIL_SHARE = 0.97
#: Fewest decoded frames a video's answer may rest on.
_MIN_VIDEO_SAMPLES = 3
#: Longest edge of a sampled frame. Large enough that a bar's edge is placed to a tenth of a
#: percent; bars need position, not detail.
_SAMPLE_MAX_EDGE = 960

_PPM_HEADER_RE = re.compile(rb"^P6\s+(\d+)\s+(\d+)\s+255\s")

#: Runs an argv and returns stdout, like :func:`framepilot_engine.media.ffmpeg.run_bytes`.
BytesRunner = Callable[[Sequence[str]], bytes]
#: One frame's brightest channel per pixel, shape ``(height, width)``.
Brightness = npt.NDArray[np.uint8]
#: One decoded frame, shape ``(height, width, 3)``.
RgbFrame = npt.NDArray[np.uint8]
#: A decoded frame and the source second it was asked for (0 for a still).
SampledFrame = tuple[float, RgbFrame]


class PictureArea(BaseModel):
    """The part of a source's upright frame that holds picture, as 0..1 fractions of it."""

    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)


FULL_FRAME = PictureArea(x=0.0, y=0.0, width=1.0, height=1.0)


def _bar_depth(lit_share: npt.NDArray[np.float64]) -> int:
    """Lines of bar at the START of an axis, or 0 when what is there is not a bar.

    :param lit_share: Per line, the share of it that is ever lit, outermost line first.
    """
    picture = np.flatnonzero(lit_share > _BAR_LIT_SHARE)
    if picture.size == 0:
        return 0
    depth = int(picture[0])
    if depth == 0:
        return 0
    span = max(_EDGE_SPAN_MIN_PX, round(lit_share.size * _EDGE_SPAN_SHARE))
    edge = lit_share[depth : depth + span + 1]
    return depth if float(np.max(edge)) >= _EDGE_LIT_SHARE else 0


def _bars(lit_share: npt.NDArray[np.float64]) -> tuple[int, int]:
    """The matched pair of bars on one axis as ``(leading, trailing)`` lines, or ``(0, 0)``."""
    size = lit_share.size
    leading, trailing = _bar_depth(lit_share), _bar_depth(lit_share[::-1])
    if min(leading, trailing) < size * _MIN_BAR_SHARE:
        return 0, 0
    if abs(leading - trailing) > size * _MAX_BAR_MISMATCH:
        return 0, 0
    if leading + trailing > size * _MAX_BARS_SHARE:
        return 0, 0
    return leading, trailing


def detect_picture_area(frames: Sequence[Brightness]) -> PictureArea:
    """Find the active picture shared by every frame (pure).

    :param frames: Brightest-channel frames of one source, all the same shape, at least one.
    :returns: The picture's rectangle; :data:`FULL_FRAME` when the source has no baked bars.
    :raises ValueError: With no frames to look at.
    """
    if not frames:
        raise ValueError("At least one frame is needed to find the picture area.")
    ever_lit = np.stack(frames).max(axis=0) > _BLACK_LEVEL
    height, width = ever_lit.shape
    top, bottom = _bars(ever_lit.mean(axis=1))
    left, right = _bars(ever_lit.mean(axis=0))
    if (top > 0) == (left > 0):
        # Neither axis: no bars. Both: picture floating on black, which is not claimed.
        return FULL_FRAME
    return PictureArea(
        x=left / width,
        y=top / height,
        width=(width - left - right) / width,
        height=(height - top - bottom) / height,
    )


def sample_times(duration: float) -> list[float]:
    """Seek positions spread evenly over a video of ``duration`` seconds (pure)."""
    first, last = duration * _SAMPLE_HEAD_SHARE, duration * _SAMPLE_TAIL_SHARE
    step = (last - first) / (_SAMPLE_COUNT - 1)
    return [first + step * index for index in range(_SAMPLE_COUNT)]


def _frame_argv(ffmpeg: str, path: Path, seek: float | None) -> list[str]:
    """Decode one bounded RGB frame as PPM, whose header carries the size it came out at."""
    return [
        ffmpeg,
        "-v",
        "error",
        *([] if seek is None else ["-ss", f"{seek:.3f}"]),
        "-i",
        str(path),
        "-frames:v",
        "1",
        "-vf",
        f"scale='min({_SAMPLE_MAX_EDGE},iw)':'min({_SAMPLE_MAX_EDGE},ih)'"
        ":force_original_aspect_ratio=decrease",
        "-pix_fmt",
        "rgb24",
        "-f",
        "image2pipe",
        "-c:v",
        "ppm",
        "-",
    ]


def _rgb_from_ppm(raw: bytes) -> RgbFrame | None:
    """The decoded frame, or ``None`` when no whole frame came back."""
    header = _PPM_HEADER_RE.match(raw)
    if header is None:
        return None
    width, height = int(header.group(1)), int(header.group(2))
    pixels = np.frombuffer(raw, dtype=np.uint8, offset=header.end())
    return pixels.reshape(height, width, 3) if pixels.size == width * height * 3 else None


def decode_frame(path: Path, seek: float | None, invoke: BytesRunner) -> RgbFrame | None:
    """One frame of a source at the sampling size, or ``None`` when none decoded there."""
    return _rgb_from_ppm(invoke(_frame_argv(find_ffmpeg(), path, seek)))


def _brightness(frame: RgbFrame) -> Brightness:
    """The brightest channel per pixel.

    Brightest channel rather than luma, as black detection reads it: luma weighs blue at 7%,
    so a saturated blue border would read as a black bar.
    """
    brightest: Brightness = frame.max(axis=2)
    return brightest


def measure_picture_area(
    path: Path,
    *,
    duration: float,
    is_image: bool = False,
    runner: BytesRunner | None = None,
    timeout: float | None = 60.0,
    on_frame: Callable[[SampledFrame], None] | None = None,
) -> PictureArea:
    """Sample one source and find its active picture.

    A handful of seeks rather than a whole-file pass, so it costs about the same for a
    ten-second clip and an hour of interview.

    :param path: Media file (assumed already sandbox-resolved).
    :param duration: Asset duration in seconds, from the probe; ignored for a still.
    :param is_image: A still: its one frame is all the evidence there is.
    :param runner: Bytes runner; defaults to the real subprocess runner.
    :param timeout: Per-frame timeout in seconds for the default runner.
    :param on_frame: Handed every decoded frame, so another measurement of the same source
        (:mod:`~framepilot_engine.analysis.subject_track`) does not decode it again.
    :returns: The picture's rectangle; :data:`FULL_FRAME` when there are no baked bars.
    :raises FFmpegError: When too few frames decode to say anything about the source.
    """
    invoke = runner or (lambda argv: run_bytes(argv, timeout=timeout))
    seeks: list[float | None] = [None] if is_image else [*sample_times(duration)]
    frames: list[Brightness] = []
    for seek in seeks:
        frame = decode_frame(path, seek, invoke)
        if frame is None:
            continue
        frames.append(_brightness(frame))
        if on_frame is not None:
            on_frame((seek or 0.0, frame))
    if len(frames) < (1 if is_image else _MIN_VIDEO_SAMPLES):
        raise FFmpegError(
            f"Only {len(frames)} of {len(seeks)} sampled frames decoded for {path.name!r}."
        )
    return detect_picture_area(frames)
