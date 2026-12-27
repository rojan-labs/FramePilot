"""Spoken filler as timeline cuts: the ``remove_filler_words`` tool.

Mirrors ``packages/ai-sdk/src/filler-words.ts``, which explains the two levels (hesitation sounds
are all cut; phrases such as "you know" are found by rule and cut only when the call names them).
``tests/fixtures/spoken-fillers.json`` holds both sides to the same phrases.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from framepilot_engine.timeline.models import Clip, Project, Track, TranscriptWord
from framepilot_engine.timeline.synthetic_assets import clip_render_kind

DEFAULT_FILLER_WORDS = (
    "um",
    "umm",
    "uh",
    "uhh",
    "uhm",
    "er",
    "erm",
    "ah",
    "ahh",
    "hmm",
    "hm",
    "mm",
    "mhm",
)
DEFAULT_FILLER_PAD_SECONDS = 0.04
_EPS = 1e-6
#: How closely two clips of one recording must line up to be cut together.
_STEP_SECONDS = 1e-3

#: A silence this long between two words sets them apart as a comma would.
_PAUSE_SECONDS = 0.2
_CLOSERS = "[\"'\u201d\u2019)\\]]*$"
_CLAUSE_END = re.compile("[,.;:?!\u2026\u2014\u2013-]" + _CLOSERS)
_SENTENCE_END = re.compile("[.?!\u2026]" + _CLOSERS)

_BEFORE_REAL_YOU_KNOW = frozenset(
    [
        "do",
        "don't",
        "did",
        "didn't",
        "as",
        "if",
        "that",
        "what",
        "whatever",
        "how",
        "when",
        "all",
        "everything",
        "anything",
        "because",
        "let",
        "should",
        "would",
        "could",
        "can",
        "can't",
        "might",
        "may",
        "will",
        "won't",
        "to",
        "than",
        "who",
    ]
)
_AFTER_REAL_YOU_KNOW = frozenset(
    [
        "the",
        "a",
        "an",
        "that",
        "this",
        "these",
        "those",
        "what",
        "how",
        "why",
        "who",
        "when",
        "where",
        "which",
        "if",
        "whether",
        "it",
        "him",
        "her",
        "them",
        "me",
        "us",
        "about",
        "of",
        "my",
        "your",
        "his",
        "our",
        "their",
        "its",
        "nothing",
        "something",
        "everything",
    ]
)
_BEFORE_REAL_I_MEAN = frozenset(
    ["what", "do", "did", "if", "that", "how", "when", "whatever", "which"]
)
_AFTER_REAL_I_MEAN = frozenset(["it", "that", "this", "to", "by"])
_BEFORE_REAL_KIND_OF = frozenset(
    [
        "a",
        "an",
        "the",
        "this",
        "that",
        "these",
        "those",
        "what",
        "which",
        "whatever",
        "some",
        "any",
        "every",
        "each",
        "one",
        "another",
        "other",
        "same",
        "different",
        "no",
        "certain",
        "my",
        "your",
        "his",
        "her",
        "its",
        "our",
        "their",
        "right",
        "wrong",
        "only",
        "new",
        "best",
        "worst",
    ]
)
_ARTICLE_BEFORE_REAL_KIND_OF = frozenset(
    ["a", "an", "the", "this", "that", "what", "some", "any", "every", "another"]
)
_AFTER_REAL_LIKE = frozenset(
    [
        "i",
        "we",
        "you",
        "he",
        "she",
        "they",
        "it",
        "this",
        "that",
        "these",
        "those",
        "the",
        "a",
        "an",
        "most",
        "many",
        "any",
        "all",
        "other",
        "my",
        "your",
        "our",
    ]
)
_AFTER_REAL_SO = frozenset(["that", "far", "much", "many", "long", "few", "little", "if"])
_AFTER_REAL_WELL = frozenset(
    ["done", "known", "before", "after", "over", "beyond", "above", "below", "under", "enough"]
)


def _normalise(word: str) -> str:
    """Lower case, punctuation gone, apostrophes kept, so "we'll" is not "well"."""
    return "".join(
        char
        for char in word.lower().replace("\u2019", "'")
        if char == "'" or unicodedata.category(char)[0] in "LMN"
    )


@dataclass(frozen=True)
class _Span:
    """A run of consecutive transcript words, both ends included."""

    first: int
    last: int


_SpanFinder = Callable[[Sequence[TranscriptWord]], list[_Span]]


def _phrase_spans(phrases: Sequence[str]) -> _SpanFinder:
    """Every place one of ``phrases`` is said, whatever it means there."""
    wanted = [tokens for phrase in phrases if all(tokens := [*map(_normalise, phrase.split())])]

    def find(words: Sequence[TranscriptWord]) -> list[_Span]:
        said = [_normalise(word.word) for word in words]
        spans = []
        for first in range(len(said)):
            for tokens in wanted:
                if tokens and said[first : first + len(tokens)] == tokens:
                    spans.append(_Span(first, first + len(tokens) - 1))
                    break
        return spans

    return find


class _Place:
    """What a rule may ask about one place in the transcript."""

    def __init__(self, words: Sequence[TranscriptWord], span: _Span) -> None:
        self._words = words
        self._span = span
        self.opened_apart = self._apart(span.first - 1)
        self.closed_apart = self._apart(span.last)
        self.after = "" if self.closed_apart else _normalise(words[span.last + 1].word)
        self.starts_sentence = span.first == 0 or bool(
            _SENTENCE_END.search(words[span.first - 1].word)
        )
        self.written = words[span.last].word

    def _apart(self, index: int) -> bool:
        """Whether something separates word ``index`` from the one after it."""
        if index < 0 or index + 1 >= len(self._words):
            return True
        word, following = self._words[index], self._words[index + 1]
        return bool(_CLAUSE_END.search(word.word)) or following.start - word.end >= _PAUSE_SECONDS

    def before(self, offset: int = 1) -> str:
        """The word ``offset`` places back, only within the same clause."""
        if any(self._apart(self._span.first - i) for i in range(1, offset + 1)):
            return ""
        return _normalise(self._words[self._span.first - offset].word)


def _is_hedge(place: _Place) -> bool:
    return (
        place.before() not in _BEFORE_REAL_KIND_OF
        and place.before(2) not in _ARTICLE_BEFORE_REAL_KIND_OF
    )


#: Each phrase, and the uses of it that are only filler. English; others simply never match.
_SPOKEN_FILLERS: dict[str, Callable[[_Place], bool]] = {
    "you know": lambda p: (
        p.before() not in _BEFORE_REAL_YOU_KNOW and p.after not in _AFTER_REAL_YOU_KNOW
    ),
    "i mean": lambda p: (
        p.before() not in _BEFORE_REAL_I_MEAN
        and p.after not in _AFTER_REAL_I_MEAN
        and not (p.closed_apart and not p.opened_apart)
    ),
    "kind of": _is_hedge,
    "sort of": _is_hedge,
    "like": lambda p: (
        p.after in ("kind", "sort")
        or (p.opened_apart and p.closed_apart)
        or (p.starts_sentence and p.after not in _AFTER_REAL_LIKE)
    ),
    "so": lambda p: p.starts_sentence and p.after not in _AFTER_REAL_SO,
    "well": lambda p: p.starts_sentence and p.after not in _AFTER_REAL_WELL,
    "basically": lambda _: True,
    "actually": lambda p: p.before() != "not" and not p.before().endswith("n't"),
    "right": lambda p: p.opened_apart and "?" in p.written,
}
_find_spoken_phrases = _phrase_spans(list(_SPOKEN_FILLERS))


def _phrase_of(words: Sequence[TranscriptWord], span: _Span) -> str:
    return " ".join(_normalise(word.word) for word in words[span.first : span.last + 1])


def _spoken_spans(words: Sequence[TranscriptWord]) -> list[_Span]:
    return [
        span
        for span in _find_spoken_phrases(words)
        if _SPOKEN_FILLERS[_phrase_of(words, span)](_Place(words, span))
    ]


@dataclass(frozen=True)
class FillerScope:
    """Where to look, and how much breath to keep."""

    asset_id: str | None = None
    track_id: str | None = None
    pad_seconds: float = DEFAULT_FILLER_PAD_SECONDS


@dataclass(frozen=True)
class _Cut:
    track_id: str
    start: float
    end: float


@dataclass(frozen=True)
class _Found:
    track: Track
    clip: Clip
    words: list[TranscriptWord]
    span: _Span
    cuts: list[_Cut]


@dataclass
class SpokenFiller:
    """One spoken filler as the viewer hears it, with the cut that removes it from each track."""

    at: float
    phrase: str
    heard: str
    cuts: list[_Cut]


def _source_end(clip: Clip) -> float:
    if clip.source_end is not None:
        return clip.source_end
    return clip.source_start + (clip.end - clip.start)


def _words_of(project: Project, asset_id: str) -> list[TranscriptWord]:
    return [w for w in project.transcript if w.asset_id is None or w.asset_id == asset_id]


def _word_safe_range(
    start: float, end: float, words: Sequence[TranscriptWord]
) -> tuple[float, float] | None:
    """Mirror of ``silence-cut.ts#wordSafeRange``: keep a cut out of the words either side."""
    s, e = start, end
    for word in words:
        if word.start + _EPS < s < word.end - _EPS:
            s = word.end
        if word.start + _EPS < e < word.end - _EPS:
            e = word.start
    return (s, e) if e - s > _EPS else None


def _speed(clip: Clip) -> float:
    # `or 1` would collapse a freeze (speed 0.0) to 1x and cut it. A freeze pins a whole source
    # window onto its span, so source-offset != timeline-offset and the cut would land in the
    # wrong place; the TS mirror's `speed ?? 1` skips it.
    return 1 if clip.speed is None else clip.speed


def _is_heard(project: Project, track: Track, clip: Clip) -> bool:
    gain = next((e.params for e in clip.effects if e.type == "audio_gain"), {})
    if track.muted or gain.get("muted"):
        return False
    kind = next((a.kind for a in project.assets if a.id == clip.asset_id), None)
    return not track.hidden or clip_render_kind(clip.asset_id, kind, track.type) == "audio"


def _plays_in_step(clip: Clip, other: Clip) -> bool:
    return (
        clip.asset_id == other.asset_id
        and _speed(clip) == _speed(other)
        and abs((clip.start - clip.source_start) - (other.start - other.source_start))
        < _STEP_SECONDS
    )


def _heard_placements(
    project: Project, track_id: str | None
) -> list[tuple[Track, Clip, list[str]]]:
    """Mirror of ``heard-placements.ts``: each heard clip, and the tracks to cut in step with it."""
    placed = [(track, clip) for track in project.timeline.tracks for clip in track.clips]
    heard = [(track, clip) for track, clip in placed if _is_heard(project, track, clip)]
    heard_assets = {clip.asset_id for _, clip in heard}
    unheard = [(track, clip) for track, clip in placed if clip.asset_id not in heard_assets]
    placements = []
    for track, clip in heard + unheard:
        in_step = [
            other.id
            for other in project.timeline.tracks
            if track_id in (None, other.id)
            and (other is track or any(_plays_in_step(clip, twin) for twin in other.clips))
        ]
        if in_step:
            placements.append((track, clip, in_step))
    return placements


def _locate(project: Project, scope: FillerScope, find: _SpanFinder) -> list[_Found]:
    """Every span ``find`` names, on every clip it is heard in, as frame-grid timeline cuts."""
    fps = float(project.fps)
    pad = scope.pad_seconds
    spoken: dict[str, tuple[list[TranscriptWord], list[_Span]]] = {}
    found: list[_Found] = []
    for track, clip, in_step in _heard_placements(project, scope.track_id):
        if scope.asset_id and clip.asset_id != scope.asset_id:
            continue
        if _speed(clip) != 1:
            continue
        if clip.asset_id not in spoken:
            asset_words = _words_of(project, clip.asset_id)
            spoken[clip.asset_id] = (asset_words, find(asset_words))
        words, spans = spoken[clip.asset_id]
        source_end = _source_end(clip)
        for span in spans:
            said_from, said_to = words[span.first].start, words[span.last].end
            if said_to <= clip.source_start or said_from >= source_end:
                continue
            safe = _word_safe_range(
                max(said_from - pad, clip.source_start),
                min(said_to + pad, source_end),
                words[: span.first] + words[span.last + 1 :],
            )
            if safe is None:
                continue
            start = round((clip.start + (safe[0] - clip.source_start)) * fps) / fps
            end = round((clip.start + (safe[1] - clip.source_start)) * fps) / fps
            if end - start <= _EPS:
                continue
            cuts = [_Cut(cut_track, start, end) for cut_track in in_step]
            found.append(_Found(track, clip, words, span, cuts))
    return found


#: Words shown on each side of a spoken filler.
_CONTEXT_WORDS = 3

_Played = list[tuple[Clip, TranscriptWord]]


def _played_words(project: Project, track: Track) -> _Played:
    """The track's words in the order it plays them now, across cuts already made."""
    return [
        (clip, word)
        for clip in sorted(track.clips, key=lambda c: c.start)
        for word in _words_of(project, clip.asset_id)
        if clip.source_start <= (word.start + word.end) / 2 < _source_end(clip)
    ]


def _heard_around(played: _Played, found: _Found) -> str:
    """A span in the words its track plays around it, the span itself in brackets."""

    def index_of(index: int) -> int | None:
        target = found.words[index]
        return next(
            (i for i, (clip, word) in enumerate(played) if clip is found.clip and word is target),
            None,
        )

    opens, closes = index_of(found.span.first), index_of(found.span.last)
    before = [] if opens is None else played[max(0, opens - _CONTEXT_WORDS) : opens]
    after = [] if closes is None else played[closes + 1 : closes + 1 + _CONTEXT_WORDS]
    phrase = " ".join(w.word for w in found.words[found.span.first : found.span.last + 1])
    return " ".join([*(w.word for _, w in before), f"[{phrase}]", *(w.word for _, w in after)])


def spoken_fillers(project: Project, scope: FillerScope) -> list[SpokenFiller]:
    """Spoken filler still on the timeline, in the order it is heard."""
    heard: dict[tuple[float, str], SpokenFiller] = {}
    played: dict[str, _Played] = {}
    for found in _locate(project, scope, _spoken_spans):
        phrase = _phrase_of(found.words, found.span)
        said_from = max(found.words[found.span.first].start, found.clip.source_start)
        at = round(found.clip.start + said_from - found.clip.source_start, 2)
        known = heard.get((at, phrase))
        if known is not None:
            # Picture and its linked sound play the same moment: one filler, cut from both.
            known.cuts.extend(found.cuts)
            continue
        if found.track.id not in played:
            played[found.track.id] = _played_words(project, found.track)
        around = _heard_around(played[found.track.id], found)
        heard[(at, phrase)] = SpokenFiller(at, phrase, around, list(found.cuts))
    return sorted(heard.values(), key=lambda filler: filler.at)


#: How far a named second may sit from the filler it names: a reading rounded to 0.1 s.
_NAMED_WITHIN_SECONDS = 0.1
#: Fillers spelled out before the rest are counted.
_LISTED_MAX = 40

_HOW_TO_CUT = (
    "To cut them, pass spokenFillers with the seconds of the ones that are only filler here, "
    'or "all".'
)


def _seconds(value: float) -> str:
    """``12.0`` as "12", like JavaScript prints it."""
    return str(int(value)) if value == int(value) else str(value)


def _list(found: Sequence[SpokenFiller]) -> str:
    shown = "; ".join(
        f'{_seconds(filler.at)}s "{filler.phrase}" ({filler.heard})'
        for filler in found[:_LISTED_MAX]
    )
    if len(found) <= _LISTED_MAX:
        return shown
    more = len(found) - _LISTED_MAX
    return f"{shown}; and {more} more from {_seconds(found[_LISTED_MAX].at)}s on"


def _chosen(
    project: Project, scope: FillerScope, choice: Literal["all"] | Sequence[float] | None
) -> list[SpokenFiller]:
    if choice is None:
        return []
    found = spoken_fillers(project, scope)
    if choice == "all":
        return found
    named: dict[int, SpokenFiller] = {}
    for at in choice:
        second = float(at)
        nearest = min(found, key=lambda filler: abs(filler.at - second), default=None)
        if nearest is None or abs(nearest.at - second) > _NAMED_WITHIN_SECONDS + _EPS:
            there = f"On the timeline now: {_list(found)}." if found else "None is on the timeline."
            raise ValueError(f"there is no spoken filler at {_seconds(second)}s. {there}")
        named[id(nearest)] = nearest
    return list(named.values())


def _join_overlaps(cuts: Sequence[_Cut]) -> list[_Cut]:
    """Overlapping cuts on one track as one; two ripples would take the overlap out twice."""
    joined: list[_Cut] = []
    for cut in sorted(cuts, key=lambda c: c.start):
        for i, other in enumerate(joined):
            if other.track_id == cut.track_id and cut.start < other.end - _EPS:
                joined[i] = _Cut(other.track_id, other.start, max(other.end, cut.end))
                break
        else:
            joined.append(cut)
    return joined


def filler_cut_ops(
    project: Project,
    scope: FillerScope,
    words: Sequence[str] | None = None,
    choice: Literal["all"] | Sequence[float] | None = None,
) -> list[dict[str, Any]]:
    """Ripple deletes for the filler asked for, last to first.

    Raises:
        ValueError: When ``choice`` names a second with no filler at it, or nothing is found.
    """
    sounds = _locate(project, scope, _phrase_spans(words or DEFAULT_FILLER_WORDS))
    chosen = _chosen(project, scope, choice)
    cuts = _join_overlaps(
        [cut for f in sounds for cut in f.cuts] + [cut for f in chosen for cut in f.cuts]
    )
    if not cuts:
        raise ValueError(_describe_none(project, scope, words, offer=choice is None))
    return [
        {"type": "ripple_delete", "trackId": cut.track_id, "start": cut.start, "end": cut.end}
        for cut in sorted(cuts, key=lambda c: -c.start)
    ]


def _describe_none(
    project: Project, scope: FillerScope, words: Sequence[str] | None, *, offer: bool
) -> str:
    """What was looked for, and the spoken filler a plain call left alone."""
    looked = ", ".join(words or DEFAULT_FILLER_WORDS)
    found = spoken_fillers(project, scope) if offer else []
    if not found:
        return (
            f"No filler words on the timeline: the transcript has none of {looked} inside a "
            'placed clip, and no spoken filler such as "you know" or "kind of", so there is '
            "nothing to cut. Asking again with the same words will find the same."
        )
    none = "No hesitation sounds" if words is None else "None of those words"
    phrases = "phrase" if len(found) == 1 else "phrases"
    return (
        f"{none} on the timeline ({looked}), so nothing was cut. "
        f"{len(found)} spoken-filler {phrases} found: {_list(found)}. {_HOW_TO_CUT}"
    )
