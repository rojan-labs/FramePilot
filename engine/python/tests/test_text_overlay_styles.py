"""The text overlay style catalog the ``add_text_layer`` twin writes looks from.

A style is pure data the tool copies into the overlay's params, so the engine must read the
exact catalog the web editor and the TS tool publish: the packaged copy is byte-for-byte the
TS-generated one, and a style's params are its whole look plus its id, like
``textOverlayLookParams``.
"""

from __future__ import annotations

import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
PACKAGED = (
    Path(__file__).resolve().parents[1]
    / "framepilot_engine"
    / "ai_tools"
    / "text_overlay_styles.json"
)
GENERATED = REPO / "packages" / "timeline-schema" / "schema" / "text-overlay-styles.json"


def test_the_packaged_catalog_is_the_generated_one() -> None:
    assert PACKAGED.read_text(encoding="utf-8") == GENERATED.read_text(encoding="utf-8")


def test_the_catalog_names_its_default_style() -> None:
    data = json.loads(PACKAGED.read_text(encoding="utf-8"))
    assert data["defaultStyleId"] in {style["id"] for style in data["styles"]}


def test_the_font_groups_are_all_and_every_catalog_category_in_order() -> None:
    # The discovery twin's `fonts` enum must be the TS one: "all", then each font category in
    # catalog order (TS derives it from CAPTION_FONT_CATALOG, Python from the font manifest).
    from framepilot_engine.ai_tools.text_overlay_styles import font_listing_groups

    catalog = json.loads(
        (REPO / "packages" / "timeline-schema" / "schema" / "caption-fonts.json").read_text(
            encoding="utf-8"
        )
    )
    categories = list(dict.fromkeys(font["category"] for font in catalog["fonts"]))
    assert font_listing_groups() == ("all", *categories)


def test_a_look_set_on_the_whole_overlay_reaches_every_line() -> None:
    # The TS twin's rule (`lookOnEveryLine`): the proportions stay, a line set on its own box
    # keeps its letters, and a weight is held to what the line's face ships.
    from framepilot_engine.ai_tools.text_overlay_styles import (
        look_on_every_line,
        text_overlay_style_params,
    )

    cinematic = text_overlay_style_params("cinematic")
    font = {"fontFamily": "Cinzel", "fontWeight": 700}
    lines = look_on_every_line(cinematic["typography"], font, {"color", "fontWeight"})["lines"]
    assert lines[1] == {
        "fontFamily": "Raleway",
        "scale": 0.37,
        "letterSpacing": 0.22,
        "spaceBefore": -0.36,
    }
    assert (
        look_on_every_line(cinematic["typography"], font, {"xPercent"}) is (cinematic["typography"])
    )
    bar = text_overlay_style_params("accent-bar")["typography"]
    assert look_on_every_line(bar, font, {"color"})["lines"][1]["color"] == "#0b0b0f"
    one_face = {"lines": [{"fontFamily": "Bebas Neue"}]}
    assert look_on_every_line(one_face, font, {"fontWeight"})["lines"][0]["fontWeight"] == 400
