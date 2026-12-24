"""Hindi, Arabic, Thai and their like are shaped, and nothing else moves (issue #172, ADR 0210).

The rule for which text that is comes from ``tests/fixtures/text-shaping/vectors.json``, shared with
``packages/editor-core/src/export-text-shaping.test.ts``. The drawing tests need FriBiDi: a checkout
has it after ``pnpm engine:fribidi``, Linux CI from its packages.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from framepilot_engine import fribidi
from framepilot_engine.cli import main
from framepilot_engine.config import Settings
from framepilot_engine.render import text_shaping
from framepilot_engine.render.captions import (
    _load_font,
    measure_caption_layout,
    render_caption_raster,
)
from framepilot_engine.render.text_overlay import (
    rasterize_text_overlay,
    rasterize_text_overlay_layers,
    title_drawn_size,
)
from framepilot_engine.render.text_shaping import (
    needs_shaping,
    read_words,
    shaping_available,
    spaced_units,
    visual_order,
)
from framepilot_engine.service import create_app
from framepilot_engine.timeline.models import CaptionStyle, TranscriptWord

_VECTORS = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "text-shaping"
_CASES: list[dict[str, Any]] = json.loads((_VECTORS / "vectors.json").read_text(encoding="utf-8"))[
    "cases"
]

needs_fribidi = pytest.mark.skipif(
    not shaping_available(), reason="FriBiDi is not built here (pnpm engine:fribidi)"
)

WIDTH, HEIGHT = 1080, 1920
HINDI = "पहुँच गया है। लूफी"
ARABIC = "مرحبا بالعالم"
THAI = "ที่นี่ น้ำใจ"
HEBREW = "שלום"
SHAPED = [(HINDI, "Poppins"), (ARABIC, "Rubik"), (THAI, "Kanit"), ("fiance\u0301", "Poppins")]
UNSHAPED = ["office first WAVE", "fiancé déjà vu", "Привет, ёжик", "你好世界 こんにちは", "कमल"]
RED, WHITE = "#ff0000", "#ffffff"


@pytest.fixture
def without_shaping(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(text_shaping, "shaping_available", lambda: False)


def _style(family: str | None = None, **fields: Any) -> CaptionStyle:
    chosen = {} if family is None else {"fontFamily": family}
    return CaptionStyle.model_validate({"textColor": WHITE, **chosen, **fields})


def _timed(text: str) -> list[TranscriptWord]:
    return [
        TranscriptWord(word=word, start=float(i), end=i + 1.0)
        for i, word in enumerate(text.split())
    ]


def _caption(text: str, family: str | None, at: float = 0.0, **fields: Any) -> np.ndarray:
    style = _style(family, **fields)
    return render_caption_raster(
        text, WIDTH, HEIGHT, style=style, words=_timed(text), frame_time=at
    ).image


def _overlay(text: str, family: str, revealed: int | None = None, **typography: Any) -> np.ndarray:
    params: dict[str, Any] = {"fontFamily": family, "fontSizePercent": 6}
    if typography:
        params["typography"] = typography
    return rasterize_text_overlay_layers(text, params, WIDTH, HEIGHT, revealed=revealed).image


def _ink(image: np.ndarray) -> tuple[int, int]:
    """The first and last column with anything drawn in it."""
    columns = np.flatnonzero(image[..., 3].max(axis=0))
    return int(columns[0]), int(columns[-1])


def _coloured(image: np.ndarray) -> tuple[int, int]:
    """The first and last column of highlighted (red) letters, against white ones."""
    red = (image[..., 3] > 128) & (image[..., 0] > 128) & (image[..., 1] < 64)
    columns = np.flatnonzero(red.max(axis=0))
    return int(columns[0]), int(columns[-1])


# --- the rule ----------------------------------------------------------------------------------


@pytest.mark.parametrize("case", _CASES, ids=lambda case: str(case["name"]))
def test_the_rule_is_the_export_dialogs(case: dict[str, Any]) -> None:
    assert needs_shaping(case["text"]) is bool(case["scripts"])


# --- what is drawn -----------------------------------------------------------------------------


@needs_fribidi
@pytest.mark.parametrize(("text", "family"), SHAPED)
def test_complex_text_is_drawn_differently_once_shaped(
    text: str, family: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def pictures() -> list[np.ndarray]:
        return [
            _caption(text, family),
            _overlay(text, family),
            _overlay(text, family, lineHeight=1),
        ]

    shaped = pictures()
    monkeypatch.setattr(text_shaping, "shaping_available", lambda: False)
    for now, before in zip(shaped, pictures(), strict=True):
        assert not np.array_equal(now, before)


@needs_fribidi
@pytest.mark.parametrize("text", UNSHAPED)
@pytest.mark.parametrize("family", ["Poppins", "Inter", "Shrikhand"])
def test_other_text_keeps_every_byte(
    text: str, family: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def pictures() -> list[np.ndarray]:
        highlight = {"enabled": True, "animation": "pop"}
        return [
            render_caption_raster(text, WIDTH, HEIGHT).image,
            _caption(text, family, highlight=highlight),
            _overlay(text, family),
            _overlay(text, family, letterSpacing=0.1, outlineColor="#000000", outlineWidth=2),
        ]

    shaping = pictures()
    monkeypatch.setattr(text_shaping, "shaping_available", lambda: False)
    for now, before in zip(shaping, pictures(), strict=True):
        assert np.array_equal(now, before)


def test_basic_layout_neither_joins_nor_kerns_on_any_machine() -> None:
    font = _load_font("Press Start 2P", 100)
    assert font.getlength("fly") == sum(font.getlength(letter) for letter in "fly")


@needs_fribidi
def test_the_fallback_font_shapes_too() -> None:
    # A family nobody bundles is drawn in Pillow's default face. It has no complex script, so its
    # kerning shows which layout is at work.
    shaped, basic = (_load_font("No Such Family", 100, shaped=on) for on in (True, False))
    assert shaped.getlength("AV") < basic.getlength("AV") - 5


@pytest.mark.usefixtures("without_shaping")
def test_without_fribidi_nothing_fails_and_words_keep_their_reading_order() -> None:
    assert visual_order(read_words(ARABIC)) == [0, 1]
    assert _caption(ARABIC, "Rubik").any() and _overlay(HINDI, "Poppins").any()


# --- measuring ---------------------------------------------------------------------------------


@needs_fribidi
def test_a_shaped_word_is_measured_as_it_is_drawn() -> None:
    # Joined, these words are 10 to 20% narrower than their separate letters, so a box measured
    # any other way would be further from its ink than a letter's own side bearings.
    for word, family in (("नमस्ते", "Teko"), ("مرحبا", "Rubik")):
        style = _style(family)
        raster = render_caption_raster(word, WIDTH, HEIGHT, style=style)
        first, last = _ink(raster.image)
        box = measure_caption_layout(word, WIDTH, HEIGHT, style=style).box_width
        padding = 2 * int(int(HEIGHT / 22) * 0.35)
        assert 0.92 <= (last - first + 1) / (box - padding) <= 1.04, (word, first, last, box)
        assert (
            title_drawn_size(word, {"fontFamily": family}, WIDTH, HEIGHT)[0]
            == (rasterize_text_overlay(word, {"fontFamily": family}, WIDTH, HEIGHT).shape[1])
        )


@needs_fribidi
def test_an_unstyled_caption_wraps_where_it_is_measured() -> None:
    text = " ".join(["क्षत्रिय"] * 9)
    layout = measure_caption_layout(text, WIDTH, HEIGHT)
    assert layout.box_width == render_caption_raster(text, WIDTH, HEIGHT).image.shape[1]
    assert not layout.overflows


# --- right to left -----------------------------------------------------------------------------


@needs_fribidi
@pytest.mark.parametrize(
    ("line", "left_to_right"),
    [
        (ARABIC, [1, 0]),
        # Latin and numbers inside an Arabic sentence keep their own order.
        ("شاهد iPhone 16 الآن!", [3, 1, 2, 0]),
        # Two numbers in a row do not form a phrase.
        ("من 10 20", [2, 1, 0]),
        # Arabic inside an English sentence.
        ("He said مرحبا بالعالم today", [0, 1, 3, 2, 4]),
        ("नमस्ते दोस्तों", [0, 1]),
    ],
)
def test_a_line_runs_the_way_it_is_read(line: str, left_to_right: list[int]) -> None:
    assert visual_order(read_words(line)) == left_to_right


@needs_fribidi
def test_each_authored_line_takes_its_own_direction() -> None:
    words = read_words(f"hello world\n{ARABIC}")
    assert visual_order(words[:2]) == [0, 1]
    assert visual_order(words[2:]) == [1, 0]


@needs_fribidi
def test_punctuation_ends_the_sentence_on_the_side_it_ends() -> None:
    assert [word.direction for word in read_words("مرحبا hello!")] == ["rtl", "rtl"]
    # Mid-phrase the mark stays with the phrase's end instead of landing between its words.
    assert [word.direction for word in read_words("مرحبا hello world!")] == ["rtl", None, None]


@needs_fribidi
def test_the_highlight_sits_on_the_word_being_spoken() -> None:
    highlight = {"enabled": True, "animation": "color", "color": RED}
    first = _coloured(_caption(ARABIC, "Rubik", at=0.5, highlight=highlight))
    second = _coloured(_caption(ARABIC, "Rubik", at=1.5, highlight=highlight))
    assert first[0] > second[1]


@needs_fribidi
def test_karaoke_fills_a_right_to_left_word_from_its_right_end() -> None:
    highlight = {"enabled": True, "animation": "karaoke-fill", "color": RED}
    whole = _ink(_caption(HEBREW, "Rubik", at=0.5, highlight=highlight))
    left, right = _coloured(_caption(HEBREW, "Rubik", at=0.5, highlight=highlight))
    assert whole[1] - right <= 2
    assert abs(left - sum(whole) / 2) <= 6


@needs_fribidi
@pytest.mark.parametrize("typography", [{}, {"lineHeight": 1}], ids=["plain", "typography"])
def test_right_to_left_text_types_itself_in_from_the_right(typography: dict[str, Any]) -> None:
    whole = _ink(_overlay(HEBREW, "Rubik", **typography))
    typed = _ink(_overlay(HEBREW, "Rubik", revealed=1, **typography))
    assert abs(typed[1] - whole[1]) <= 4
    assert typed[0] > sum(whole) / 2


# --- letter spacing ----------------------------------------------------------------------------


def test_letter_spacing_never_parts_a_letter_from_its_marks() -> None:
    assert spaced_units("fly", None) == ["f", "l", "y"]
    assert spaced_units("क्षमा", "ltr") == ["क्ष", "मा"]
    assert spaced_units("ខ្មែរ", "ltr") == ["ខ្មែ", "រ"]
    assert spaced_units("مرحبا", "rtl") == ["مرحبا"]
    assert spaced_units(HEBREW, "rtl") == list(reversed(HEBREW))
    assert spaced_units("ב2024", "rtl") == ["ב2024"]


@needs_fribidi
def test_letter_spacing_leaves_arabic_joined() -> None:
    def width(word: str, spacing: float) -> int:
        first, last = _ink(_overlay(word, "Rubik", letterSpacing=spacing))
        return last - first

    assert abs(width("مرحبا", 0.3) - width("مرحبا", 0.0)) <= 1
    assert width(HEBREW, 0.3) > width(HEBREW, 0.0) + 60


# --- what the app is told ----------------------------------------------------------------------


def test_the_engine_says_whether_it_shapes_text(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    assert client.get("/health").json()["shapesText"] is shaping_available()


@needs_fribidi
def test_the_packaging_smoke_passes_with_fribidi(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["check-text-shaping"]) == 0
    assert "text shaping works" in capsys.readouterr().out


@pytest.mark.usefixtures("without_shaping")
def test_the_packaging_smoke_fails_without_it(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["check-text-shaping"]) == 1
    assert "FriBiDi was not found" in capsys.readouterr().out


def test_no_library_is_an_answer_not_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(fribidi, "library", lambda: None)
    assert fribidi.embedding_levels(ARABIC) is None
