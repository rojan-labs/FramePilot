"""Put a transcript's words where the recording has sound.

Every transcriber FramePilot uses is wrong about time in its own constant way: next to the
pauses in the sound, local whisper runs 0.16-0.3 s late and TwelveLabs 0.6-0.8 s early on every
recording measured (ADR 0219). A cut made on those times takes a word's end off, and
``remove_silences`` refuses a real pause because a word seems to be in it.

:func:`settle_word_times` corrects that against :func:`~framepilot_engine.analysis.pauses.
measure_pauses`, for any transcriber, as a transcript enters a project:

1. the whole transcript is moved by the offset that leaves the least of it in the pauses, when
   two halves of the evidence agree on it;
2. each word is kept to the one stretch of sound it is mostly in;
3. the first and last word of a stretch reach its ends when they are already close.

Words are sorted by time and never added, dropped or changed.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Sequence

import numpy as np
import numpy.typing as npt

from framepilot_engine.analysis.pauses import Pause
from framepilot_engine.timeline.models import TranscriptWord

__all__ = ["settle_word_times"]

_log = logging.getLogger(__name__)

#: Times land on whisper's alignment step. The editor reads starts that are off it as the old
#: estimated times (``editor-core/src/transcript-timing.ts``) and asks for a new transcript.
_STEP_SECONDS = 0.02
#: The largest constant offset looked for, twice the largest measured.
_MAX_OFFSET_SECONDS = 1.5
#: Fewer pauses than this say nothing certain about a whole recording.
_MIN_PAUSES_FOR_OFFSET = 10
#: How closely two halves of the pauses must agree. Where the offset was real they agreed within
#: 0.04 s; where words were missing or invented they were 0.2 s and more apart.
_HALVES_AGREE_SECONDS = 0.1
#: Only this much of each end of a pause is weighed, so one minute of silence with a stray word
#: in it does not outvote a hundred breaths.
_PAUSE_END_SECONDS = 1.0
#: A stretch of sound shorter than this is a click or a breath, with no room for a word.
_MIN_SOUND_SECONDS = 0.1
#: The least time a word is given: a short "a" or "I".
_MIN_WORD_SECONDS = 0.06
#: The first and last word of a stretch reach its end from this close: the 90th percentile of
#: what two transcribers still disagree by once their offsets are gone.
_REACH_SECONDS = 0.3
#: A word this far from any sound is left alone. It is speech too quiet to count as sound or a
#: word nobody said, and there is no telling which, so no place to move it to is known.
_MAX_MOVE_SECONDS = 1.0

#: ``(start, end)`` in the asset's own seconds.
_Span = tuple[float, float]


def settle_word_times(
    words: Sequence[TranscriptWord], pauses: Sequence[Pause]
) -> list[TranscriptWord]:
    """The same words, timed so that none sounds in a measured pause.

    :param words: One asset's transcript, in its own seconds, from any transcriber.
    :param pauses: That asset's pauses, in start order.
    :returns: The words in time order; only their times differ.
    """
    ordered = sorted(words, key=lambda word: word.start)
    if not ordered or not pauses:
        return ordered
    offset = _constant_offset(ordered, pauses)
    spans = [(max(word.start + offset, 0.0), word.end + offset) for word in ordered]
    sounds = _sounds_between(pauses, until=max(end for _, end in spans))
    settled = list(spans)
    for sound, members in _by_sound(spans, sounds).items():
        fitted = _fit([spans[i] for i in members], sounds[sound])
        for index, span in zip(members, fitted, strict=True):
            settled[index] = span
    _log.info("ACT word times: %d words moved by %+.2f s and settled", len(ordered), offset)
    return [
        word.model_copy(update={"start": round(start, 3), "end": round(end, 3)})
        for word, (start, end) in zip(ordered, settled, strict=True)
    ]


def _constant_offset(words: Sequence[TranscriptWord], pauses: Sequence[Pause]) -> float:
    """How far the whole transcript has to move, or 0 when the pauses do not settle it."""
    if len(pauses) < _MIN_PAUSES_FOR_OFFSET:
        return 0.0
    reach = round(_MAX_OFFSET_SECONDS / _STEP_SECONDS)
    offsets = np.arange(-reach, reach + 1)
    inside = _words_in_pauses(words, pauses, offsets)

    def best(rows: npt.NDArray[np.float64]) -> float:
        # Ties go to the smallest move.
        totals = rows.sum(axis=0)
        least = offsets[totals <= np.min(totals)]
        return float(least[np.argmin(np.abs(least))]) * _STEP_SECONDS

    if abs(best(inside[::2]) - best(inside[1::2])) > _HALVES_AGREE_SECONDS + 1e-9:
        return 0.0
    return best(inside)


def _words_in_pauses(
    words: Sequence[TranscriptWord], pauses: Sequence[Pause], offsets: npt.NDArray[np.int_]
) -> npt.NDArray[np.float64]:
    """Steps of word inside each pause (rows) with the words moved by each offset (columns)."""
    steps = math.ceil(max(pauses[-1][1], max(w.end for w in words)) / _STEP_SECONDS) + 1
    spoken = np.zeros(steps)
    for word in words:
        first = max(round(word.start / _STEP_SECONDS), 0)
        spoken[first : max(round(word.end / _STEP_SECONDS), first + 1)] = 1.0
    before = np.concatenate([[0.0], np.cumsum(spoken)])

    def heard(start: float, end: float) -> npt.NDArray[np.float64]:
        low = np.clip(round(start / _STEP_SECONDS) - offsets, 0, steps)
        high = np.clip(round(end / _STEP_SECONDS) - offsets, 0, steps)
        counted: npt.NDArray[np.float64] = before[high] - before[low]
        return counted

    return np.array(
        [
            heard(start, end)
            if end - start <= 2 * _PAUSE_END_SECONDS
            else heard(start, start + _PAUSE_END_SECONDS) + heard(end - _PAUSE_END_SECONDS, end)
            for start, end in pauses
        ]
    )


def _sounds_between(pauses: Sequence[Pause], *, until: float) -> list[_Span]:
    """The stretches between pauses with room for a word, trimmed inwards to whole steps."""
    edges = [0.0, *(edge for pause in pauses for edge in pause), max(until, pauses[-1][1]) + 1.0]
    sounds: list[_Span] = []
    for start, end in zip(edges[::2], edges[1::2], strict=True):
        first = math.ceil(round(start / _STEP_SECONDS, 6)) * _STEP_SECONDS
        last = math.floor(round(end / _STEP_SECONDS, 6)) * _STEP_SECONDS
        if last - first >= _MIN_SOUND_SECONDS:
            sounds.append((first, last))
    return sounds


def _by_sound(spans: Sequence[_Span], sounds: Sequence[_Span]) -> dict[int, list[int]]:
    """Which words belong to which stretch: the one a word overlaps most, else the nearest.

    The stretches are taken in order, so no word passes another.
    """
    members: dict[int, list[int]] = {}
    current = 0
    for index, (start, end) in enumerate(spans):
        chosen, most = current, -math.inf
        for sound in range(current, len(sounds)):
            opens, closes = sounds[sound]
            # Negative when they do not touch: how far apart they are.
            shared = min(end, closes) - max(start, opens)
            if shared > most:
                chosen, most = sound, shared
            if opens > end:
                break
        if most < -_MAX_MOVE_SECONDS:
            continue
        current = chosen
        members.setdefault(chosen, []).append(index)
    return members


def _fit(spans: Sequence[_Span], sound: _Span) -> list[_Span]:
    """One stretch's words inside it, in turn, reaching its ends from close by.

    Words pushed against a pause were spoken just before or after it, so each is given
    :data:`_MIN_WORD_SECONDS` there, taken from the word beside it.
    """
    opens, closes = sound
    starts = [min(max(start, opens), closes) for start, _ in spans]
    ends = [min(max(end, opens), closes) for _, end in spans]
    if starts[0] - opens <= _REACH_SECONDS:
        starts[0] = opens
    if closes - ends[-1] <= _REACH_SECONDS:
        ends[-1] = closes
    room = min(_MIN_WORD_SECONDS, (closes - opens) / len(spans))
    for index in range(1, len(starts)):
        starts[index] = max(starts[index], starts[index - 1] + room)
    following = closes
    for index in reversed(range(len(starts))):
        starts[index] = min(starts[index], following - room)
        ends[index] = min(max(ends[index], starts[index] + room), following)
        following = starts[index]
    return list(zip(starts, ends, strict=True))
