"""Hear what a cut left of the word beside it.

A transcript says which words a clip plays, and its times are off by up to half a second. A
podcast run cut on them and lost the end of six sentences ("you're human" played as "you're"),
while every word check passed (ADR 0218). This listens to the recording at the edge instead:

1. The side the clip keeps is heard alone, as a listener hears it. When the word the transcript
   puts at the edge is among the last few heard, the cut is good. Most edges stop here.
2. Otherwise the recording is heard running on past the edge. The word is lost only when it is
   there, just outside the clip, with the transcript's own words leading up to it. A word the
   transcript got wrong, or another use of the same word, is not a loss, and nothing is claimed.

Everything is read off the source recording, so a clip that only moved on the timeline is heard
from the cache. A clip's opening edge is the same question in a mirror, so times here are seconds
outwards from the edge: negative is what the clip keeps.
"""

from __future__ import annotations

import io
import logging
import re
import tempfile
import wave
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Literal

import numpy as np
import numpy.typing as npt

from framepilot_engine.audio.asr import extract_mono16k_wav, transcribe_snippets
from framepilot_engine.timeline.models import TranscriptWord

__all__ = ["EdgeHearing", "SpokenEdge", "listen_at_edges"]

_log = logging.getLogger(__name__)

_SAMPLE_RATE = 16_000
#: How much of the kept side is heard: enough of a sentence for the recogniser to follow it.
_KEPT_SECONDS = 5.0
#: How far past the edge the recording is heard when the word was missing.
_BEYOND_SECONDS = 2.5
#: The word is looked for this far past the edge; further out it is another use of the word.
_REACH_SECONDS = 1.5
#: A word heard to end this close to the edge is on it, not past it.
_ON_EDGE_SECONDS = 0.1
#: The recogniser may split a word or add one, so the word may be a few back from the edge.
_LAST_KEPT_WORDS = 3
#: And no further back than this, or it is the same word said earlier: "you're human, actually.
#: Thanks, I am" is not a clip that ends on "human".
_KEPT_REACH_SECONDS = 0.8
#: Moving an edge out by less than this brings back nothing a listener would notice.
_HEARABLE_SECONDS = 0.05
#: A word's heard end is good to about this; the quietest moment within it is where to cut.
_END_SEARCH_SECONDS = 0.25
_QUIET_WINDOW_SECONDS = 0.05
_QUIET_STEP_SECONDS = 0.01
_SAME_WORD_RATIO = 0.75
#: How many of the words leading up to a lost one must be the transcript's. Not all of them: the
#: transcript's recogniser and this one do not spell every word alike.
_AGREEING_SHARE = 0.5

Samples = npt.NDArray[np.int16]
Listen = Callable[[Sequence[Path]], Sequence[Sequence[TranscriptWord]]]
Decode = Callable[[Path, tuple[float, float]], Samples]


@dataclass(frozen=True)
class SpokenEdge:
    """One place where a clip's speech starts or stops."""

    media: Path
    side: Literal["start", "end"]
    #: Where in the recording the edge is, in seconds.
    at: float
    #: The last few words the transcript says the clip plays there, in the order spoken; for a
    #: ``start`` edge, the first few.
    words: Sequence[str]
    #: The part of this recording the clip against this edge plays, if it plays any.
    beside: tuple[float, float] | None = None

    @property
    def inwards(self) -> list[str]:
        """:attr:`words` from the edge into the clip."""
        return list(reversed(self.words)) if self.side == "end" else list(self.words)


@dataclass(frozen=True)
class EdgeHearing:
    """What was heard at one edge."""

    #: The words of the kept side nearest the edge, in the order spoken.
    heard: list[str]
    #: The words the transcript puts in the clip and the cut leaves out, in the order spoken.
    missing: list[str]
    #: Where in the recording an edge would keep them, or ``None`` when nothing is missing.
    whole_at: float | None


@dataclass(frozen=True)
class _Outward:
    """A heard word, in seconds outwards from the edge."""

    word: str
    near: float
    far: float


def _decode(media: Path, stretch: tuple[float, float]) -> Samples:
    with wave.open(io.BytesIO(extract_mono16k_wav(media, stretch=stretch)), "rb") as handle:
        return np.frombuffer(handle.readframes(handle.getnframes()), dtype=np.int16)


def _write(path: Path, samples: Samples) -> Path:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(_SAMPLE_RATE)
        handle.writeframes(samples.tobytes())
    return path


def _spelling(word: str) -> str:
    return re.sub(r"\W", "", word.lower())


def _same_word(one: str, other: str) -> bool:
    a, b = _spelling(one), _spelling(other)
    if a == b:
        return True
    # "crutons" and "croutons" are one word; two short words that differ are two words.
    return min(len(a), len(b)) > 2 and SequenceMatcher(None, a, b).ratio() >= _SAME_WORD_RATIO


@dataclass(frozen=True)
class _Stretch:
    """The recording around one edge, decoded once."""

    edge: SpokenEdge
    samples: Samples
    #: Which sample the edge is at.
    cut: int

    def keeps(self, word: str, kept: Sequence[_Outward], *, inwards: str | None = None) -> bool:
        """Whether ``word`` is heard at this edge, on the side the clip keeps.

        :param inwards: The transcript's next word into the clip. Hearing it beside ``word``
            settles which use of a repeated word this is, however far from the edge it was said.
        """
        for i in range(max(0, len(kept) - _LAST_KEPT_WORDS), len(kept)):
            if not _same_word(kept[i].word, word):
                continue
            if kept[i].far >= -_KEPT_REACH_SECONDS:
                return True
            if inwards is not None and i > 0 and _same_word(kept[i - 1].word, inwards):
                return True
        return False

    @property
    def kept(self) -> Samples:
        return self.samples[: self.cut] if self.edge.side == "end" else self.samples[self.cut :]

    def outward(self, words: Sequence[TranscriptWord], *, kept_only: bool) -> list[_Outward]:
        """``words`` counted outwards from the edge, the one furthest inside the clip first."""
        if self.edge.side == "end":
            cut = self.cut / _SAMPLE_RATE
            return [_Outward(w.word, w.start - cut, w.end - cut) for w in words]
        cut = 0.0 if kept_only else self.cut / _SAMPLE_RATE
        return [_Outward(w.word, cut - w.end, cut - w.start) for w in reversed(words)]

    def quietest(self, low: float, high: float) -> float:
        """The quietest moment between two distances outwards."""
        width = int(_QUIET_WINDOW_SECONDS * _SAMPLE_RATE)
        sign = 1 if self.edge.side == "end" else -1

        def level(distance: float) -> float:
            first = max(0, self.cut + round(sign * distance * _SAMPLE_RATE) - width // 2)
            window = self.samples[first : first + width].astype(np.float64)
            return float(np.mean(window**2)) if window.size else 0.0

        return min(np.arange(low, high + _QUIET_STEP_SECONDS / 2, _QUIET_STEP_SECONDS), key=level)


def _read_stretch(edge: SpokenEdge, decode: Decode) -> _Stretch:
    before, after = (
        (_KEPT_SECONDS, _BEYOND_SECONDS) if edge.side == "end" else (_BEYOND_SECONDS, _KEPT_SECONDS)
    )
    start = max(0.0, edge.at - before)
    samples = decode(edge.media, (start, edge.at + after))
    return _Stretch(edge, samples, min(len(samples), round((edge.at - start) * _SAMPLE_RATE)))


def _in_spoken_order(words: Sequence[str], edge: SpokenEdge) -> list[str]:
    return list(words) if edge.side == "end" else list(reversed(words))


def _reads_as(run: Sequence[_Outward], expected: Sequence[str]) -> bool:
    """Whether a run of words outwards ends the way the transcript's words at the edge do."""
    pairs = list(zip(reversed(run), expected, strict=False))
    agreeing = sum(_same_word(heard.word, word) for heard, word in pairs)
    return _same_word(pairs[0][0].word, pairs[0][1]) and agreeing >= len(pairs) * _AGREEING_SHARE


def _judge(
    stretch: _Stretch, kept: Sequence[_Outward], whole: Sequence[_Outward]
) -> tuple[list[str], float | None]:
    """The words the cut leaves out, nearest first, and how far out an edge would keep them."""
    edge = stretch.edge
    beyond = [w for w in whole if w.far > _ON_EDGE_SECONDS and w.near < _REACH_SECONDS]
    runs = (beyond[: i + 1] for i in range(len(beyond)))
    missing = next((run for run in runs if _reads_as(run, edge.inwards)), [])
    # The recogniser completes a word the cut goes through ("uninter" is heard as one), so the
    # first words past the edge may be ones the listener does get.
    while missing and stretch.keeps(missing[0].word, kept):
        missing = missing[1:]
    if edge.beside is not None:
        start, end = edge.beside
        near, far = (
            (start - edge.at, end - edge.at)
            if edge.side == "end"
            else (
                edge.at - end,
                edge.at - start,
            )
        )
        missing = [w for w in missing if not near - _ON_EDGE_SECONDS <= w.near < far]
    if not missing:
        return [], None
    end_of_word = missing[-1].far
    following = next((w.near for w in whole if w.near >= end_of_word - 0.01), None)
    latest = end_of_word + _END_SEARCH_SECONDS
    earliest = end_of_word - _END_SEARCH_SECONDS
    if following is not None:
        latest = max(earliest, min(latest, following))
    outwards = stretch.quietest(earliest, latest)
    if outwards < _HEARABLE_SECONDS:
        return [], None
    return [w.word for w in missing], outwards


def listen_at_edges(
    edges: Sequence[SpokenEdge],
    *,
    listen: Listen = transcribe_snippets,
    decode: Decode = _decode,
    check_cancelled: Callable[[], None] = lambda: None,
) -> list[EdgeHearing]:
    """Hear each edge, and say which words the cut leaves out of the clip.

    :param edges: The edges, each with its already sandbox-resolved media.
    :param listen: Turns several short WAVs into words.
    :param decode: Reads a stretch of a recording as mono 16 kHz samples.
    :param check_cancelled: Raises when the caller no longer wants the answer.
    :returns: One hearing per edge, in order.
    :raises AsrError: When the speech model is missing or fails, or the sound cannot be read.
    """
    stretches: list[_Stretch] = []
    for edge in edges:
        check_cancelled()
        stretches.append(_read_stretch(edge, decode))
    with tempfile.TemporaryDirectory(prefix="framepilot-listen-") as tmp:
        folder = Path(tmp)
        heard = listen([_write(folder / f"kept-{i}.wav", s.kept) for i, s in enumerate(stretches)])
        kept = [s.outward(words, kept_only=True) for s, words in zip(stretches, heard, strict=True)]
        unsure = [
            i
            for i, s in enumerate(stretches)
            if not s.keeps(s.edge.inwards[0], kept[i], inwards=next(iter(s.edge.inwards[1:]), None))
        ]
        check_cancelled()
        again = listen([_write(folder / f"whole-{i}.wav", stretches[i].samples) for i in unsure])
    judged = {
        i: _judge(stretches[i], kept[i], stretches[i].outward(words, kept_only=False))
        for i, words in zip(unsure, again, strict=True)
    }
    hearings: list[EdgeHearing] = []
    for i, edge in enumerate(edges):
        missing, distance = judged.get(i, ([], None))
        hearings.append(
            EdgeHearing(
                heard=_in_spoken_order([k.word for k in kept[i][-_LAST_KEPT_WORDS:]], edge),
                missing=_in_spoken_order(missing, edge),
                whole_at=None
                if distance is None
                else max(0.0, edge.at + (distance if edge.side == "end" else -distance)),
            )
        )
    _log.info(
        "ACT cuts listened to: edges=%d heard_twice=%d losing_words=%d",
        len(edges),
        len(unsure),
        sum(1 for hearing in hearings if hearing.missing),
    )
    return hearings
