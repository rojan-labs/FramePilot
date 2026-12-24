"""Which text is shaped, and how a line that runs right to left is ordered (ADR 0210).

Most writing is drawn with Pillow's BASIC layout: one glyph per character, left to right, with no
kerning and no ligatures. Every machine draws it the same way, and the title fit
(``title_metrics.py``) and every parity baseline are measured on it. It is wrong where a letter's
form or place depends on its neighbours: Devanagari conjuncts, Arabic joins, stacked Thai marks,
anything read right to left. That text, and only that text, is laid out by raqm (HarfBuzz, FriBiDi).

:func:`needs_shaping` is the one rule for "that text". Its twin is ``unshapedScriptsIn`` in
``packages/editor-core/src/export-text-shaping.ts``, which also names the scripts for the Export
dialog; both are held to ``tests/fixtures/text-shaping/vectors.json``.

A caption places its words one at a time, so the order of a right-to-left line is decided here and
not by raqm: :func:`read_words` reads each word's bidi level from FriBiDi, and :func:`visual_order`
turns one wrapped line's levels into left-to-right positions. The preview gets the same order from
the browser (``dir="auto"`` on each line).

Where shaping is unavailable (:func:`shaping_available`) every answer is "basic, in reading order":
what was drawn before, and the Export dialog says so.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cache
from typing import Literal

from PIL import features

from framepilot_engine.fribidi import embedding_levels, library
from framepilot_engine.render.text_reveal import text_reveal_characters

#: Which way a shaped piece of text runs. ``None`` in its place means "not shaped": basic layout.
Direction = Literal["ltr", "rtl"]

# --- the rule --------------------------------------------------------------------------------
# Unicode Script ranges, spelled out because the standard library has no Script property.

#: Scripts whose bare letters draw correctly and whose combining marks do not.
_WRONG_AT_MARKS = re.compile(
    "["
    "\u0900-\u0950\u0955-\u0963\u0966-\u097f\ua8e0-\ua8ff\U00011b00-\U00011b09"  # Devanagari
    "\u0980-\u09fe\u0a01-\u0a76\u0a81-\u0aff\u0b01-\u0b77"  # Bengali, Gurmukhi, Gujarati, Odia
    "\u0b82-\u0bfa\u0c00-\u0c7f\u0c80-\u0cf3\u0d00-\u0d7f"  # Tamil, Telugu, Kannada, Malayalam
    "\u0d81-\u0df4\u0e01-\u0e3a\u0e40-\u0e5b\u0e81-\u0edf"  # Sinhala, Thai, Lao
    "\u1780-\u17f9\u19e0-\u19ff"  # Khmer
    "\u1000-\u109f\ua9e0-\ua9fe\uaa60-\uaa7f\U000116d0-\U000116e3"  # Burmese
    "\u0f00-\u0fd4\u0fd9\u0fda"  # Tibetan
    "]"
)
#: Devanagari signs that simply follow their letter, which basic layout places correctly.
_FOLLOWING_SIGNS = frozenset("\u0903\u093e\u0949\u094b\u094c")
#: Scripts whose letters join, or run right to left: any letter is enough.
_WRONG_AT_LETTERS = re.compile(
    "["
    "\u0600-\u0604\u0606-\u060b\u060d-\u061a\u061c-\u061e\u0620-\u063f\u0641-\u064a"  # Arabic
    "\u0656-\u066f\u0671-\u06dc\u06de-\u06ff\u0750-\u077f\u0870-\u08e1\u08e3-\u08ff"
    "\ufb50-\ufd3d\ufd40-\ufdff\ufe70-\ufefc"
    "\U00010e60-\U00010e7e\U00010ec2-\U00010eff\U0001ee00-\U0001eef1"
    "\u0591-\u05f4\ufb1d-\ufb4f"  # Hebrew
    "\u0700-\u074f\u0860-\u086a\u0780-\u07b1\u07c0-\u07ff"  # Syriac, Thaana, N'Ko
    "\U0001e900-\U0001e95f"  # Adlam
    "\u1800\u1801\u1804\u1806-\u18aa\U00011660-\U0001166c"  # Mongolian
    "]"
)
#: Korean typed as separate letters.
_JAMO = re.compile("[\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]")
#: Marks by category, but they choose a glyph (emoji, Han, Mongolian) and place nothing.
_VARIATION_SELECTORS = re.compile("[\u180b-\u180d\u180f\ufe00-\ufe0f\U000e0100-\U000e01ef]")
_FIRST_COMBINING_MARK = "\u0300"


def needs_shaping(text: str) -> bool:
    """Whether basic layout would draw ``text`` wrong."""
    if not text or max(text) < _FIRST_COMBINING_MARK:
        return False
    after_letter = False
    for char in text:
        if _VARIATION_SELECTORS.match(char):
            continue
        category = unicodedata.category(char)[0]
        if _WRONG_AT_MARKS.match(char):
            if category == "M" and char not in _FOLLOWING_SIGNS:
                return True
            after_letter = False
        elif _WRONG_AT_LETTERS.match(char):
            if category == "L":
                return True
            after_letter = False
        elif _JAMO.match(char) or (category == "M" and after_letter):
            return True
        else:
            after_letter = category == "L"
    return False


@cache
def shaping_available() -> bool:
    """Whether this process can shape text: Pillow found raqm and FriBiDi is loaded."""
    return bool(features.check("raqm")) and library() is not None


def shaping_direction(text: str) -> Direction | None:
    """How to draw ``text`` as ONE piece: ``None`` for basic layout, else which way it runs.

    For a drawer that hands Pillow a whole line, where raqm orders the words itself.
    """
    if not (shaping_available() and needs_shaping(text)):
        return None
    reading = embedding_levels(" ".join(text.split()))
    return "rtl" if reading is not None and reading[0] == 1 else "ltr"


# --- the words of a caption ------------------------------------------------------------------


@dataclass(frozen=True)
class WordReading:
    """How one word is drawn, and where it belongs in a line that runs right to left."""

    #: ``None``: basic layout.
    direction: Direction | None = None
    #: Its bidi level: even reads left to right, odd right to left.
    level: int = 0
    #: The level of the space before it.
    gap_level: int = 0


_UNSHAPED = WordReading()
_WORD = re.compile(r"\S+")
_RIGHT_TO_LEFT = frozenset({"R", "AL"})


def _side(level: int) -> Direction:
    return "rtl" if level % 2 else "ltr"


def read_words(text: str) -> list[WordReading]:
    """A reading for every word of ``text.split()``.

    Each authored line is a paragraph of its own and takes its direction from its first letter.
    """
    if not shaping_available():
        return [_UNSHAPED] * len(text.split())
    return [reading for line in text.split("\n") for reading in _read_paragraph(line)]


def _read_paragraph(paragraph: str) -> list[WordReading]:
    words = list(_WORD.finditer(paragraph))
    bidi = (
        embedding_levels(paragraph)
        if any(unicodedata.bidirectional(char) in _RIGHT_TO_LEFT for char in paragraph)
        else None
    )
    if bidi is None:
        return [WordReading("ltr") if needs_shaping(w.group()) else _UNSHAPED for w in words]
    base, levels = bidi
    # A word is placed by its letters and digits: a full stop at its end belongs to the sentence.
    placed = [
        min(
            (levels[i] for i in range(*word.span()) if paragraph[i].isalnum()),
            default=min(levels[word.start() : word.end()]),
        )
        for word in words
    ]
    gaps = [levels[word.start() - 1] if word.start() > 0 else base for word in words]
    readings: list[WordReading] = []
    for index, (word, level) in enumerate(zip(words, placed, strict=True)):
        in_a_phrase = (index > 0 and gaps[index] >= level) or (
            index + 1 < len(words) and gaps[index + 1] >= level
        )
        # "hello!" alone in an Arabic sentence ends the sentence, so its "!" goes to its left. The
        # last word of "hello world!" keeps its "!": a word is one box, and to the left of it the
        # mark would land between the two words.
        uniform = len(set(levels[word.start() : word.end()])) == 1
        side = _side(level if uniform or in_a_phrase else base)
        shaped = side == "rtl" or needs_shaping(word.group())
        readings.append(WordReading(side if shaped else None, level, gaps[index]))
    return readings


def visual_order(words: Sequence[WordReading]) -> list[int]:
    """The words of one wrapped line from left to right, as indices into ``words``.

    The bidi algorithm's last step (UAX #9 L2) over the words and the spaces between them.
    """
    if all(word.level == 0 for word in words):
        return list(range(len(words)))
    items: list[tuple[int, int | None]] = []
    for index, word in enumerate(words):
        if index > 0:
            items.append((word.gap_level, None))
        items.append((word.level, index))
    highest = max(level for level, _ in items)
    lowest_odd = min((level for level, _ in items if level % 2), default=highest + 1)
    for level in range(highest, lowest_odd - 1, -1):
        start = 0
        while start < len(items):
            end = start
            while end < len(items) and items[end][0] >= level:
                end += 1
            items[start:end] = reversed(items[start:end])
            start = max(end, start + 1)
    return [index for _, index in items if index is not None]


# --- letter spacing --------------------------------------------------------------------------

#: Scripts written joined. CSS never spaces their letters apart, and neither does the preview.
_JOINED = re.compile(
    "[\u0620-\u063f\u0641-\u064a\u066e-\u06d3\u06d5\u06ee-\u06ff\u0750-\u077f\u0870-\u08c9"
    "\ufb50-\ufdff\ufe70-\ufefc\u0710-\u074f\u0860-\u086a\u07ca-\u07ea"
    "\U0001e900-\U0001e943\u1820-\u18aa]"
)
#: Signs that stack the next consonant under this one. Grapheme clusters split after them, and
#: a letter drawn apart from its sign would lose its form.
_STACKS_NEXT = tuple("\u0a4d\u0ccd\u17d2\u1039\u200d")


def spaced_units(token: str, direction: Direction | None) -> list[str]:
    """The pieces of ``token`` that letter spacing pushes apart, from left to right.

    Characters in basic layout; letters with all their marks when shaped; the whole word where the
    script is joined, or where a right-to-left word holds digits or Latin of its own.
    """
    if direction is None:
        return list(token)
    if _JOINED.search(token):
        return [token]
    units: list[str] = []
    for cluster in text_reveal_characters(token):
        if units and units[-1].endswith(_STACKS_NEXT):
            units[-1] += cluster
        else:
            units.append(cluster)
    if direction == "ltr":
        return units
    if any(unicodedata.bidirectional(char) in ("L", "EN", "AN") for char in token):
        return [token]
    return units[::-1]
