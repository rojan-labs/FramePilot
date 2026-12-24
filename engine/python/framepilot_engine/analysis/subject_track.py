"""Where the subject of a source is, at moments spread over it.

WHY: a 9:16 crop of 16:9 footage keeps a third of the picture, and nothing told anyone which
third. Seven agent runs over one set of travel clips cut every shot to the centre slice: a
rider against the frame edge, two hikers split by it, a wing with its tip gone. The assistant
said so in its own summary and left it, because aiming fourteen crops from stills is fourteen
guesses. This module measures the one fact the crop needs.

WHERE IT COMES FROM. Apple's Vision framework, through the native helper the Fast background
removal already ships (``workers/smart-mask/native/vision-matte``, request ``FPVB``): the boxes
of the foreground instances in a frame. Its other answers were tried on the same clips and
rejected. Attention saliency returns a box around most of the frame for everything, landscapes
included; objectness saliency and the person detector each miss subjects the instance mask
finds (a wing, a hiker's back) and saliency claims cloud and road signs. The instance mask is
empty on a landscape, which is the honest answer. Where there is no helper (Windows, Linux, a
Mac before macOS 14) the track says so (``available`` is false) and nothing is guessed.

WHAT IS KEPT per look: the subjects big enough to be one, largest first. A look that found
nobody is kept too, because "nobody there" is a measurement and "not measured" is not.
"""

from __future__ import annotations

import math
import os
import struct
import subprocess
import sys
import threading
from collections.abc import Sequence
from pathlib import Path

from pydantic import BaseModel, Field

from framepilot_engine.analysis.picture_area import (
    BytesRunner,
    RgbFrame,
    SampledFrame,
    decode_frame,
    sample_times,
)
from framepilot_engine.media.ffmpeg import run_bytes

__all__ = [
    "SUBJECT_TRACK_VERSION",
    "UNAVAILABLE",
    "SubjectBox",
    "SubjectLook",
    "SubjectTrack",
    "SubjectTrackError",
    "look_times",
    "measure_subject_track",
    "parse_boxes",
    "subjects_of",
    "vision_helper",
]

#: Bump when the same bytes would be answered differently; part of the cache key.
SUBJECT_TRACK_VERSION = 1

#: Names the helper binary explicitly. The packaged desktop app stages it beside the engine.
VISION_HELPER_ENV = "FRAMEPILOT_VISION_HELPER"
#: Where ``build.sh`` leaves it in a checkout.
_DEV_HELPER = (
    Path(__file__).resolve().parents[4]
    / "workers/smart-mask/native/vision-matte/build/fp-vision-matte"
)

_MAGIC = b"FPVB"
_COUNT = struct.Struct("<I")
_BOX = struct.Struct("<5f")
#: More instances than Vision ever returns: a count past it is not an answer to this request.
_MAX_INSTANCES = 255

#: Smallest share of the frame a subject takes. A far-off road sign was the only "instance" on
#: an empty motorway at 0.2%; a hiker in a wide shot takes 2.4%.
_MIN_AREA = 0.005
#: Past this share the subject IS the picture and there is nothing to aim a crop at.
_WHOLE_PICTURE_AREA = 0.6
#: Nor is there in a box this wide: a car's window frame around the road outside.
_WHOLE_PICTURE_WIDTH = 0.85
#: A subject smaller than this share of the largest one is beside the point of the shot.
_MINOR_SHARE = 0.25
_MAX_SUBJECTS = 4

#: The looks reuse the picture area's twelve frames and add more only to a source long enough
#: to need them: about one per this many seconds ...
_LOOK_SPACING_SECONDS = 5.0
#: ... splitting the gaps between those twelve at most this many ways (each extra look is a
#: seek and a decode) ...
_MAX_GAP_SPLIT = 3
#: ... but never further apart than this, whatever the length. One continuous take is stored as
#: shots of at most 30 s, so every shot of an interview still gets a look.
_MAX_LOOK_GAP_SECONDS = 25.0
#: How long the helper may take in all, unless the caller says otherwise. The first request
#: after a boot compiles the model (2-3 s); each one after takes about 25 ms.
_HELPER_TIMEOUT_SECONDS = 120.0


class SubjectTrackError(RuntimeError):
    """The helper could not answer. Never read as "nobody there"."""


class SubjectBox(BaseModel):
    """One subject in one frame, as 0..1 fractions of the source's upright frame."""

    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)
    area: float = Field(gt=0.0, le=1.0, description="Share of the frame's pixels it covers.")


class SubjectLook(BaseModel):
    """What one frame showed."""

    t: float = Field(ge=0.0, description="ASSET seconds.")
    subjects: list[SubjectBox] = Field(description="Largest first; empty when nobody is there.")


class SubjectTrack(BaseModel):
    """Where a source's subject is over its length."""

    available: bool = Field(description="False when this machine has nothing to look with.")
    looks: list[SubjectLook] = Field(default_factory=list)


UNAVAILABLE = SubjectTrack(available=False)


def vision_helper() -> Path | None:
    """The native helper, or ``None`` where subjects cannot be measured."""
    named = os.environ.get(VISION_HELPER_ENV, "").strip()
    if named:
        candidate = Path(named)
    elif sys.platform == "darwin":
        candidate = _DEV_HELPER
    else:
        return None
    return candidate if candidate.is_file() and os.access(candidate, os.X_OK) else None


def look_times(duration: float) -> list[float]:
    """Source seconds to look at in a video of ``duration`` seconds (pure)."""
    base = sample_times(duration)
    gap = base[1] - base[0]
    split = max(
        1,
        min(_MAX_GAP_SPLIT, math.ceil(gap / _LOOK_SPACING_SECONDS)),
        math.ceil(gap / _MAX_LOOK_GAP_SECONDS),
    )
    between = [t + gap * part / split for t in base[:-1] for part in range(split)]
    return [*between, base[-1]]


def parse_boxes(raw: bytes) -> list[SubjectBox]:
    """Read one complete helper answer (pure).

    :raises SubjectTrackError: When the bytes are not an answer to a box request.
    """
    if len(raw) < _COUNT.size:
        raise SubjectTrackError("The Vision helper's answer was cut off.")
    (count,) = _COUNT.unpack_from(raw)
    if len(raw) != _COUNT.size + count * _BOX.size:
        raise SubjectTrackError("The Vision helper's answer has the wrong length.")
    return [
        SubjectBox(x=x0, y=y0, width=x1 - x0, height=y1 - y0, area=area)
        for x0, y0, x1, y1, area in _BOX.iter_unpack(raw[_COUNT.size :])
        if x1 > x0 and y1 > y0
    ]


def subjects_of(boxes: Sequence[SubjectBox]) -> list[SubjectBox]:
    """The instances worth aiming a crop at, largest first (pure)."""
    ranked = sorted(boxes, key=lambda box: box.area, reverse=True)
    if not ranked:
        return []
    if ranked[0].area > _WHOLE_PICTURE_AREA or ranked[0].width > _WHOLE_PICTURE_WIDTH:
        return []
    floor = max(_MIN_AREA, ranked[0].area * _MINOR_SHARE)
    return [box for box in ranked if box.area >= floor][:_MAX_SUBJECTS]


class _Helper:
    """One helper process, answering frames of one size, stopped when its time is up."""

    def __init__(self, helper: Path, frame: RgbFrame, timeout: float) -> None:
        self.shape = frame.shape
        height, width, _ = frame.shape
        try:
            self._process = subprocess.Popen(
                [str(helper), "--width", str(width), "--height", str(height)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
        except OSError as exc:
            raise SubjectTrackError(f"The Vision helper did not start: {exc}") from exc
        self._deadline = threading.Timer(timeout, self._process.kill)
        self._deadline.daemon = True
        self._deadline.start()

    def close(self) -> None:
        self._deadline.cancel()
        self._process.kill()
        self._process.communicate()

    def boxes(self, frame: RgbFrame) -> list[SubjectBox]:
        """The foreground instances in one frame."""
        stdin, stdout = self._process.stdin, self._process.stdout
        assert stdin is not None and stdout is not None
        try:
            stdin.write(_MAGIC + frame.tobytes())
            stdin.flush()
        except OSError as exc:
            raise SubjectTrackError("The Vision helper stopped.") from exc
        head = stdout.read(_COUNT.size)
        count = _COUNT.unpack(head)[0] if len(head) == _COUNT.size else 0
        if count > _MAX_INSTANCES:
            raise SubjectTrackError("The Vision helper answered something else.")
        return parse_boxes(head + stdout.read(count * _BOX.size))


def measure_subject_track(
    path: Path,
    *,
    duration: float,
    helper: Path | None,
    is_image: bool = False,
    seen: Sequence[SampledFrame] = (),
    runner: BytesRunner | None = None,
    frame_timeout: float | None = 60.0,
    timeout: float = _HELPER_TIMEOUT_SECONDS,
) -> SubjectTrack:
    """Look at one source and record where its subjects are.

    :param path: Media file (assumed already sandbox-resolved).
    :param duration: Asset duration in seconds, from the probe; ignored for a still.
    :param helper: The native helper (:func:`vision_helper`), or ``None``.
    :param is_image: A still: looked at once, and its answer is dated 0.
    :param seen: Frames another measurement already decoded; the moments they cover are not
        decoded again.
    :param runner: Bytes runner; defaults to the real subprocess runner.
    :param frame_timeout: Per-frame decode timeout for the default runner.
    :param timeout: How long the helper may take over the whole source.
    :returns: The track; :data:`UNAVAILABLE` without a helper.
    :raises SubjectTrackError: When the helper fails, or no frame decodes.
    :raises FFmpegError: When a decode fails.
    """
    if helper is None:
        return UNAVAILABLE
    invoke = runner or (lambda argv: run_bytes(argv, timeout=frame_timeout))
    decoded = {round(t, 3): frame for t, frame in seen}
    times = [0.0] if is_image else look_times(duration)
    looks: list[SubjectLook] = []
    session: _Helper | None = None
    try:
        for t in times:
            frame = decoded.get(round(t, 3))
            if frame is None:
                frame = decode_frame(path, None if is_image else t, invoke)
            if frame is None:
                continue
            if session is None:
                session = _Helper(helper, frame, timeout)
            elif frame.shape != session.shape:
                continue
            looks.append(SubjectLook(t=t, subjects=subjects_of(session.boxes(frame))))
    finally:
        if session is not None:
            session.close()
    if not looks:
        raise SubjectTrackError(f"No frame of {path.name!r} could be looked at.")
    return SubjectTrack(available=True, looks=looks)
