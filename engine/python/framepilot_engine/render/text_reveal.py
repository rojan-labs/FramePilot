"""The typewriter entrance of a text overlay (schema v28, #152).

The twin of ``packages/timeline-schema/src/text-reveal.ts``, which documents the definition;
both are held to ``tests/fixtures/text-reveal/vectors.json``. In short: a text clip's ``text``
effect may carry ``params.reveal``, and then its visible characters (grapheme clusters, spaces
not counted) appear in reading order, spread evenly over the reveal, with no caret and with the
letters still to come keeping their place.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Iterator, Mapping
from typing import Any

from pydantic import ValidationError

from framepilot_engine.timeline.models import TextReveal

#: The largest part of its clip a reveal may take (TS ``TEXT_REVEAL_MAX_CLIP_SHARE``).
TEXT_REVEAL_MAX_CLIP_SHARE = 0.5
#: Slack on the character count (TS ``COUNT_SLACK``): the two sides reach an instant by
#: different sums, and the last bit of a float must not show a character early on one of them.
_COUNT_SLACK = 1e-6

#: Unicode ``White_Space``, spelled out so both runtimes split on the same characters.
_WORD = re.compile(
    "[^\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+"
)

# --- grapheme clusters -----------------------------------------------------------------------
# UAX #29 extended grapheme clusters. The standard library has none and the browser's
# `Intl.Segmenter` does; `test_text_reveal.py` holds this to clusters that segmenter wrote.

_ZWJ = "\u200d"
#: Characters that join the one before them without being a combining mark: ZWNJ, ZWJ, the
#: halfwidth kana voicing marks, Thai and Lao AM, skin tones and flag tags.
_JOINS_BEFORE = re.compile(
    "[\\u0e33\\u0eb3\\u200c\\u200d\\uff9e\\uff9f\\U0001f3fb-\\U0001f3ff\\U000e0020-\\U000e007f]"
)
#: Spacing marks that start a cluster of their own (UAX #29's exceptions to ``Mc``).
_SEPARATE_MARKS = re.compile(
    "[\\u102b\\u102c\\u1038\\u1062-\\u1064\\u1067-\\u106d\\u1083\\u1087-\\u108c\\u108f"
    "\\u109a-\\u109c\\u1a61\\u1a63\\u1a64\\uaa7b\\uaa7d\\U00011720\\U00011721]"
)
#: Number and vowel signs written before the letter they belong to.
_PREPENDS = re.compile(
    "[\\u0600-\\u0605\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u0d4e\\U000110bd\\U000110cd"
    "\\U000111c2\\U000111c3\\U0001193f\\U00011941\\U00011a84-\\U00011a89\\U00011d46]"
)
#: The virama of the scripts whose consonants join across it (UAX #29 GB9c).
_CONJUNCT_LINKERS = frozenset("\u094d\u09cd\u0acd\u0b4d\u0c4d\u0d4d")
_CONJUNCT_CONSONANTS = re.compile(
    "[\\u0915-\\u0939\\u0958-\\u095f\\u0978-\\u097f"
    "\\u0995-\\u09a8\\u09aa-\\u09b0\\u09b2\\u09b6-\\u09b9\\u09dc\\u09dd\\u09df\\u09f0\\u09f1"
    "\\u0a95-\\u0aa8\\u0aaa-\\u0ab0\\u0ab2\\u0ab3\\u0ab5-\\u0ab9\\u0af9"
    "\\u0b15-\\u0b28\\u0b2a-\\u0b30\\u0b32\\u0b33\\u0b35-\\u0b39\\u0b5c\\u0b5d\\u0b5f\\u0b71"
    "\\u0c15-\\u0c28\\u0c2a-\\u0c39\\u0c58-\\u0c5a\\u0d15-\\u0d3a]"
)
_HANGUL_FIRST, _HANGUL_LAST = 0xAC00, 0xD7A3
_HANGUL_FINALS = 28


def _joins_before(char: str) -> bool:
    if _JOINS_BEFORE.match(char):
        return True
    return unicodedata.category(char) in ("Mn", "Me", "Mc") and not _SEPARATE_MARKS.match(char)


def _is_pictograph(char: str) -> bool:
    """Whether an emoji ZWJ sequence can continue with ``char`` (the arrows are ``Sm``)."""
    if _is_flag_letter(char):
        return False
    return (
        unicodedata.category(char) == "So"
        or char in "\u2194\u2195"
        or 0x1F000 <= ord(char) <= 0x1FAFF
    )


def _is_flag_letter(char: str) -> bool:
    return 0x1F1E6 <= ord(char) <= 0x1F1FF


def _hangul(char: str) -> str:
    """``L``, ``V``, ``T``, ``LV`` or ``LVT`` for Hangul, else ``""``."""
    code = ord(char)
    if 0x1100 <= code <= 0x115F or 0xA960 <= code <= 0xA97C:
        return "L"
    if 0x1160 <= code <= 0x11A7 or 0xD7B0 <= code <= 0xD7C6:
        return "V"
    if 0x11A8 <= code <= 0x11FF or 0xD7CB <= code <= 0xD7FB:
        return "T"
    if _HANGUL_FIRST <= code <= _HANGUL_LAST:
        return "LV" if (code - _HANGUL_FIRST) % _HANGUL_FINALS == 0 else "LVT"
    return ""


#: What may follow each Hangul part inside one syllable.
_HANGUL_NEXT = {
    "L": ("L", "V", "LV", "LVT"),
    "V": ("V", "T"),
    "LV": ("V", "T"),
    "T": ("T",),
    "LVT": ("T",),
}


def _continues(cluster: str, char: str) -> bool:
    """Whether ``char`` belongs to the cluster read so far."""
    if _joins_before(char):
        return True
    previous = cluster[-1]
    if _PREPENDS.match(previous):
        return True
    if _hangul(char) in _HANGUL_NEXT.get(_hangul(previous), ()):
        return True
    if _is_flag_letter(char) and _is_flag_letter(previous):
        return len(cluster) == 1
    if previous == _ZWJ and _is_pictograph(char):
        base = cluster[:-1].rstrip(_ZWJ)
        while base and _joins_before(base[-1]):
            base = base[:-1]
        return bool(base) and _is_pictograph(base[-1])
    return bool(_CONJUNCT_CONSONANTS.match(char)) and _awaits_consonant(cluster)


def _awaits_consonant(cluster: str) -> bool:
    """Whether the cluster ends in a consonant and its virama (joiners and nuktas between)."""
    linked = False
    for char in reversed(cluster):
        if char in _CONJUNCT_LINKERS:
            linked = True
        elif _CONJUNCT_CONSONANTS.match(char):
            return linked
        elif char != _ZWJ and unicodedata.combining(char) == 0:
            return False
    return False


def _clusters(word: str) -> Iterator[str]:
    cluster = ""
    for char in word:
        if cluster and not _continues(cluster, char):
            yield cluster
            cluster = ""
        cluster += char
    if cluster:
        yield cluster


# --- the reveal ------------------------------------------------------------------------------


def text_reveal_characters(text: str) -> list[str]:
    """The visible characters (grapheme clusters) of ``text``, in reading order; no spaces."""
    return [cluster for word in _WORD.findall(text) for cluster in _clusters(word)]


def text_reveal_of(params: Mapping[str, Any]) -> TextReveal | None:
    """The reveal ``params`` carries, or ``None`` (a malformed one draws the text plainly)."""
    raw = params.get("reveal")
    if not isinstance(raw, Mapping):
        return None
    try:
        return TextReveal.model_validate(dict(raw))
    except ValidationError:
        return None


def text_reveal_seconds(reveal: TextReveal, clip_seconds: float) -> float:
    """How long ``reveal`` really takes on a clip of ``clip_seconds``, after the half-clip limit."""
    return min(reveal.duration_seconds, clip_seconds * TEXT_REVEAL_MAX_CLIP_SHARE)


def revealed_characters(
    text: str, params: Mapping[str, Any], local: float, clip_seconds: float
) -> int | None:
    """How many characters of ``text`` are on screen ``local`` seconds into its clip.

    :returns: The count while it is still typing, or ``None`` once the whole text shows (and for
        text with no reveal), so a caller draws the ordinary finished overlay from then on.
    """
    reveal = text_reveal_of(params)
    if reveal is None:
        return None
    seconds = text_reveal_seconds(reveal, clip_seconds)
    if not seconds > 0 or local >= seconds:
        return None
    total = len(text_reveal_characters(text))
    shown = max(0, math.ceil(total * (local / seconds) - _COUNT_SLACK))
    return shown if shown < total else None


def revealed_prefix(text: str, count: int) -> tuple[str, int]:
    """The start of ``text`` that holds its first ``count`` visible characters.

    :returns: The prefix, the spaces inside it kept, and how many of ``count`` it used up (fewer
        when ``text`` is shorter), so a caller can carry the rest to the next line.
    """
    used = 0
    end = 0
    for word in _WORD.finditer(text):
        at = word.start()
        for cluster in _clusters(word.group()):
            if used >= count:
                return text[:end], used
            used += 1
            at += len(cluster)
            end = at
    return text[:end], used


__all__ = [
    "TEXT_REVEAL_MAX_CLIP_SHARE",
    "revealed_characters",
    "revealed_prefix",
    "text_reveal_characters",
    "text_reveal_of",
    "text_reveal_seconds",
]
