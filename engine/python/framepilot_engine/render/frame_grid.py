"""The project's frame grid, mirroring ``packages/editor-core/src/frame-grid.ts``.

The TypeScript side OWNS the grid: it is what snaps an edit point when a patch is
committed, from either author (ADR 0146). This module exists so the render engine can
**assert** the grid rather than re-implement it — a second rounding rule on this side is
precisely how a preview and an export come to disagree about which frame a cut is on.

The contract, stated once and pinned by ``tests/fixtures/frame_grid_parity.json``:

* A frame rate resolves to a **rational** rate. 23.976 is 24000/1001, not a float, and
  29.97 is 30000/1001 — rounding against the float approximation drifts by a frame over a
  long timeline.
* ``seconds_to_frame`` rounds to the **nearest frame, ties away from zero**. Timeline
  times are non-negative, so ``math.floor(x + 0.5)`` here and ``Math.round`` there agree
  by construction. Python's built-in ``round`` is banker's rounding and would NOT agree —
  it is deliberately not used.

The same parity pattern as ``captionStyle.ts`` ↔ ``captions.py``: one fixture, both
runtimes, and a test that fails if either drifts.

:func:`source_frame_index` is the other half: which frame of a SOURCE FILE a source second
means. Source seconds are stored as they were written, never snapped (the module above says
why), so the tolerance lives where they are read, and every reader asks this one function.
"""

from __future__ import annotations

import bisect
import math
from collections.abc import Sequence
from fractions import Fraction

#: Largest denominator considered when resolving a float rate to a rational one. 1001 is
#: the NTSC denominator; anything past it is a rate nobody shoots.
_MAX_RATE_DENOMINATOR = 1001

_RATE_EPSILON = 1e-6

#: How far before a source frame a time may fall and still mean that frame. Source seconds are
#: written at three decimals, by people and by the assistant, so a cut at 388.958333 arrives as
#: 388.958 and used to open on the last frame of the shot before it.
SOURCE_FRAME_SLACK_SECONDS = 0.001

#: Rates whose rational form is a standard, not a best fit. Mirrors COMMON_RATES in the
#: TypeScript module.
_COMMON_RATES: tuple[tuple[float, Fraction], ...] = (
    (23.976, Fraction(24_000, 1001)),
    (29.97, Fraction(30_000, 1001)),
    (47.952, Fraction(48_000, 1001)),
    (59.94, Fraction(60_000, 1001)),
    (119.88, Fraction(120_000, 1001)),
)


def rational_frame_rate(fps: float) -> Fraction:
    """Resolve a frame rate to the rational the TypeScript grid uses."""
    if not math.isfinite(fps) or fps <= 0:
        raise ValueError(f"Frame rate must be a positive finite number, got {fps!r}.")
    for candidate, rate in _COMMON_RATES:
        if abs(candidate - fps) <= _RATE_EPSILON:
            return rate
    return Fraction(fps).limit_denominator(_MAX_RATE_DENOMINATOR)


def seconds_to_frame(seconds: float, fps: float) -> int:
    """Nearest frame, ties away from zero — never Python's banker's ``round``."""
    if not math.isfinite(seconds):
        raise ValueError(f"Time must be finite, got {seconds!r}.")
    rate = rational_frame_rate(fps)
    frame = seconds * rate.numerator / rate.denominator
    return math.floor(frame + 0.5) if frame >= 0 else math.ceil(frame - 0.5)


def frame_to_seconds(frame: int, fps: float) -> float:
    """Convert an integer frame back to seconds at the same rational rate."""
    rate = rational_frame_rate(fps)
    return frame * rate.denominator / rate.numerator


def snap_seconds_to_frame(seconds: float, fps: float) -> float:
    """Snap a sequence time to the nearest project frame."""
    return frame_to_seconds(seconds_to_frame(seconds, fps), fps)


def is_on_frame_grid(seconds: float, fps: float, tolerance: float = 1e-9) -> bool:
    """Whether ``seconds`` is already a frame boundary.

    Used to ASSERT the grid, not to enforce it. A project authored before ADR 0146 keeps
    its off-grid times until an edit touches them, so a False here is a legacy project,
    not a bug — which is why the compiler reports rather than refuses.
    """
    return abs(snap_seconds_to_frame(seconds, fps) - seconds) <= tolerance


def source_frame_index(
    source_time: float | None,
    source_fps: float | None,
    frame_times: Sequence[float] | None = None,
) -> int | None:
    """The source frame on screen at ``source_time``: the last one to have started.

    A time up to :data:`SOURCE_FRAME_SLACK_SECONDS` before a frame starts already means that
    frame, unless it is nearer to the one before (a source so fast that a frame lasts under two
    milliseconds). Mirrors ``sourceFrameIndex`` in ``frame-grid.ts``.

    :param source_fps: The rate of a constant-rate source.
    :param frame_times: A variable-rate source's frame times, in seconds from its first frame.
        They decide on their own when given.
    :returns: ``None`` when the time or the rate is unknown.
    """
    if source_time is None:
        return None
    if frame_times:
        last = len(frame_times) - 1
        index = min(max(bisect.bisect_right(frame_times, source_time) - 1, 0), last)
        if index < last:
            until_next = frame_times[index + 1] - source_time
            since = source_time - frame_times[index]
            if until_next <= min(SOURCE_FRAME_SLACK_SECONDS, since):
                return index + 1
        return index
    if source_fps is None:
        return None
    return int(source_fps * source_time + min(source_fps * SOURCE_FRAME_SLACK_SECONDS, 0.5))
