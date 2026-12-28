"""Text overlay styles and bundled font families for the ``add_text_layer`` twin.

Loads ``text_overlay_styles.json``, the committed artifact generated from the canonical
TypeScript catalog (``packages/timeline-schema/src/text-overlay-styles.ts`` via
``pnpm schema:generate``). The engine defines no look of its own: a style is PURE DATA that
the tool writes into the overlay's ``text`` effect params, exactly as the web editor's
``textOverlayLookParams`` and the TS ``add_text_layer`` do. Nothing resolves a style id at
render time, which is why the artifact lives beside the tools and not in ``render/``.

``tests/test_text_overlay_styles.py`` guards byte-level drift against the TS-side artifact.
"""

from __future__ import annotations

import json
import math
from functools import cache
from importlib import resources
from typing import Any

from framepilot_engine.render.text_overlay import lockup_gaps_px

__all__ = [
    "bundled_font_families",
    "font_listing_groups",
    "look_on_every_line",
    "text_overlay_style_categories",
    "text_overlay_style_ids",
    "text_overlay_style_params",
    "weight_the_family_has",
    "with_line_args",
]


@cache
def _styles() -> dict[str, dict[str, Any]]:
    """The packaged catalog's styles, keyed by id, in catalog order."""
    payload = (
        resources.files("framepilot_engine.ai_tools")
        .joinpath("text_overlay_styles.json")
        .read_text(encoding="utf-8")
    )
    styles = json.loads(payload).get("styles")
    if not isinstance(styles, list):  # pragma: no cover - corrupt artifact
        raise ValueError("text_overlay_styles.json: expected a 'styles' array")
    return {str(style["id"]): style for style in styles}


@cache
def text_overlay_style_categories() -> tuple[str, ...]:
    """Every style category id, in gallery order (the discovery tool's ``category`` enum)."""
    payload = (
        resources.files("framepilot_engine.ai_tools")
        .joinpath("text_overlay_styles.json")
        .read_text(encoding="utf-8")
    )
    categories = json.loads(payload).get("categories")
    if not isinstance(categories, list):  # pragma: no cover - corrupt artifact
        raise ValueError("text_overlay_styles.json: expected a 'categories' array")
    return tuple(str(category["id"]) for category in categories)


def text_overlay_style_ids() -> tuple[str, ...]:
    """Every style id, in catalog order (the TS ``add_text_layer`` ``style`` enum)."""
    return tuple(_styles())


def text_overlay_style_params(style_id: str) -> dict[str, Any]:
    """The params a style writes: its whole look plus ``templateId`` for provenance.

    Mirrors ``textOverlayLookParams`` (web editor) and the TS tool: the same keys, so a style
    applied through either host lands as the same patch. Raises ``KeyError`` for an unknown
    id; the argument schema has already refused one.
    """
    look: dict[str, Any] = _styles()[style_id]["look"]
    return {
        "fontFamily": look["fontFamily"],
        "fontWeight": look["fontWeight"],
        "color": look["color"],
        "fontSizePercent": look["fontSizePercent"],
        "align": look["align"],
        "boxWidthPercent": look["boxWidthPercent"],
        "xPercent": look["xPercent"],
        "yPercent": look["yPercent"],
        "background": look["background"],
        "typography": look["typography"],
        "templateId": style_id,
    }


@cache
def _font_manifest() -> dict[str, dict[str, Any]]:
    """The renderer's bundled font manifest (generated from the caption font catalog)."""
    payload = (
        resources.files("framepilot_engine.render")
        .joinpath("fonts", "manifest.json")
        .read_text(encoding="utf-8")
    )
    families = json.loads(payload).get("families")
    if not isinstance(families, dict):  # pragma: no cover - corrupt artifact
        raise ValueError("fonts/manifest.json: expected a 'families' object")
    return families


def bundled_font_families() -> tuple[str, ...]:
    """The families the renderer bundles (the TS ``bundledFontFamily`` enum)."""
    return tuple(_font_manifest())


def font_listing_groups() -> tuple[str, ...]:
    """``all`` and every font category in catalog order (the TS discovery tool's ``fonts`` enum)."""
    categories = dict.fromkeys(str(entry["category"]) for entry in _font_manifest().values())
    return ("all", *categories)


def weight_the_family_has(family: object, weight: object) -> object:
    """``weight`` held inside a bundled ``family``'s range (TS ``weightTheFamilyHas``).

    A family named over a style carries the style's weight with it, and neither renderer
    synthesises a weight the file lacks, so the param is made to say what is drawn. Anything
    that is not a bundled family and an integer weight is returned unchanged.
    """
    entry = _font_manifest().get(family) if isinstance(family, str) else None
    if entry is None or not isinstance(weight, int) or isinstance(weight, bool):
        return weight
    return min(int(entry["maxWeight"]), max(int(entry["minWeight"]), weight))


#: A plain text overlay's look in caption terms (TS ``PLAIN_TEXT_OVERLAY_TYPOGRAPHY``): filled
#: letters with no outline, and a square box when it has one. A typography arg on an overlay with
#: no typography starts from this, as the Inspector's first edit does, so writing one field
#: changes that field alone.
PLAIN_TEXT_OVERLAY_TYPOGRAPHY: dict[str, Any] = {
    "background": {"radius": 0, "paddingX": 1 / 6, "paddingY": 1 / 6},
}

#: The family a typed overlay is drawn in when none is stored (``render/text_overlay.py``).
_TYPED_DEFAULT_FAMILY = "Inter"


def italic_font_families() -> tuple[str, ...]:
    """The bundled families that ship an italic file: the only ones either renderer slants."""
    return tuple(
        family
        for family, entry in _font_manifest().items()
        if isinstance(entry.get("italicFile"), str)
    )


def italic_refusal(font_style: object, family: object) -> str | None:
    """Why an explicit italic would draw upright (TS ``assertItalicIsDrawn``), else ``None``."""
    if font_style != "italic":
        return None
    drawn_in = family if isinstance(family, str) else _TYPED_DEFAULT_FAMILY
    italic = italic_font_families()
    if drawn_in in italic:
        return None
    return (
        f'{drawn_in} ships no italic, so fontStyle "italic" would draw upright in the preview '
        f"and the export alike. Pass fontFamily as one that has an italic: {', '.join(italic)}."
    )


#: The width an outline colour alone gets, and the colour a width alone gets (TS
#: ``DEFAULT_TEXT_OUTLINE_WIDTH`` / ``DEFAULT_TEXT_OUTLINE_COLOR``).
_DEFAULT_OUTLINE_WIDTH = 1
_DEFAULT_OUTLINE_COLOR = "#000000"


def with_typography_args(typography: object, fields: dict[str, Any]) -> dict[str, Any]:
    """``typography`` with each typography arg over its one field (TS ``withTypographyArgs``).

    ``shadow: "none"`` removes the shadow; no typography yet starts from
    :data:`PLAIN_TEXT_OVERLAY_TYPOGRAPHY`. Half an outline draws nothing, so the half ``fields``
    leaves out is filled in (TS ``completedOutline``); ``outlineWidth: 0`` stays no outline.
    """
    base = dict(PLAIN_TEXT_OVERLAY_TYPOGRAPHY if not isinstance(typography, dict) else typography)
    shadow = fields.get("shadow")
    base.update({key: value for key, value in fields.items() if key != "shadow"})
    if shadow == "none":
        base.pop("shadow", None)
    elif shadow is not None:
        base["shadow"] = shadow
    width = fields.get("outlineWidth")
    if "outlineColor" in fields and width is None and not base.get("outlineWidth"):
        base["outlineWidth"] = _DEFAULT_OUTLINE_WIDTH
    elif width and base.get("outlineColor") is None:
        base["outlineColor"] = _DEFAULT_OUTLINE_COLOR
    return base


#: The look fields a lockup line may override and a change to the whole overlay reaches (TS
#: ``TEXT_OVERLAY_LINE_LOOK_FIELDS``).
_LINE_LOOK_FIELDS = frozenset(
    {
        "fontFamily",
        "fontWeight",
        "color",
        "background",
        "fontStyle",
        "textTransform",
        "letterSpacing",
        "lineHeight",
        "textOpacity",
        "outlineColor",
        "outlineWidth",
        "shadow",
    }
)


def look_on_every_line(
    typography: dict[str, Any], font: dict[str, Any], fields: set[str]
) -> dict[str, Any]:
    """A lockup's ``typography`` once ``fields`` were set on the whole overlay.

    The TS ``lookOnEveryLine``: every line gives up its own value for them, except a line whose
    letter colour and box are a pair (both are its own), which keeps both unless both were set.
    A line's weight is held to what its face ships, and an italic its face lacks is dropped.
    """
    reached = fields & _LINE_LOOK_FIELDS
    lines = typography.get("lines")
    if not isinstance(lines, list) or not reached:
        return typography
    pair = {"color", "background"}
    following: list[dict[str, Any]] = []
    for own in lines:
        keeps_pair = "color" in own and bool(own.get("background")) and not pair <= reached
        dropped = reached - pair if keeps_pair else reached
        line = {key: value for key, value in own.items() if key not in dropped}
        family = line.get("fontFamily", font.get("fontFamily"))
        weight = line.get("fontWeight", font.get("fontWeight"))
        shipped = weight_the_family_has(family, weight)
        if shipped != weight:
            line["fontWeight"] = shipped
        if (
            line.get("fontStyle") == "italic"
            and family in _font_manifest()
            and family not in italic_font_families()
        ):
            del line["fontStyle"]
        following.append(line)
    return {**typography, "lines": following}


#: The size a text overlay is drawn at when none is stored, percent of the frame height.
_DEFAULT_SIZE_PERCENT = 8.0
#: ``TextOverlayLineSchema``'s largest ``scale``, and its ``spaceBefore`` range either way.
_MAX_LINE_SCALE = 8.0
_MAX_SPACE_BEFORE_EM = 3.0
_MAX_LINES = 6
_DEFAULT_PADDING_EM = 0.35
_DEFAULT_LINE_GAP_EM = 1 / 6


def _even_lines(count: int, typography: dict[str, Any], background: object) -> list[dict[str, Any]]:
    """Line entries that stack a plain block where it stood (TS ``evenLines``)."""
    if isinstance(background, str) and background.strip():
        return []
    line_height = typography.get("lineHeight")
    gap = _DEFAULT_LINE_GAP_EM if line_height is None else float(line_height) - 1
    space = max(0.0, gap) - 2 * _DEFAULT_PADDING_EM
    return [{} if i == 0 else {"spaceBefore": space} for i in range(min(count, _MAX_LINES))]


def with_line_args(
    params: dict[str, Any],
    text: str,
    line: int,
    look: dict[str, Any],
    *,
    size_percent: float | None,
    gap_percent: float | None,
    frame: tuple[int, int],
) -> dict[str, Any]:
    """``params`` with line ``line`` (1 is the first) of ``text`` changed (TS ``withLineChange``).

    :param look: The line's look fields, in the project's camelCase.
    :param size_percent: Glyph height in percent of the frame height.
    :param gap_percent: The space seen above the line, in percent of the frame height.
    :param frame: ``(width, height)`` of the project's frame.
    :raises ValueError: When the text has no such line, or no line above one given a gap.
    """
    paragraphs = text.split("\n")
    if line > len(paragraphs):
        raise ValueError(
            f"There is no line {line}: the text has {len(paragraphs)}. Pass `text` "
            "with its lines joined by \\n to add one."
        )
    stored = params.get("typography")
    typography = stored if isinstance(stored, dict) else PLAIN_TEXT_OVERLAY_TYPOGRAPHY
    lines = list(
        typography.get("lines")
        or _even_lines(len(paragraphs), typography, params.get("background"))
    )
    lines += [{} for _ in range(line - len(lines))]
    own = {**lines[line - 1], **look}
    family = own.get("fontFamily", params.get("fontFamily"))
    refusal = italic_refusal(look.get("fontStyle"), family)
    if refusal is not None:
        raise ValueError(refusal)
    weight = own.get("fontWeight", params.get("fontWeight"))
    shipped = weight_the_family_has(family, weight)
    if "fontWeight" in own or shipped != weight:
        own["fontWeight"] = shipped
    size = float(params.get("fontSizePercent", _DEFAULT_SIZE_PERCENT))
    if size_percent is not None:
        scale = math.floor(size_percent / size * 10_000 + 1e-6) / 10_000
        own["scale"] = min(_MAX_LINE_SCALE, scale)
    lines[line - 1] = own
    changed = {**params, "typography": {**typography, "lines": lines}}
    if gap_percent is None:
        return changed
    width, height = frame
    gap_px = lockup_gaps_px(text, changed, width, height).get(line - 1)
    if gap_px is None:
        raise ValueError(
            "`gapPercent` is the space between a line and the one above it, and there is no line "
            "above. Lines are joined by \\n in `text`; to move the whole overlay use yPercent."
        )
    em_px = max(1, int(height * size / 100))
    space = own.get("spaceBefore", 0.0) + (height * gap_percent / 100 - gap_px) / em_px
    own["spaceBefore"] = round(min(_MAX_SPACE_BEFORE_EM, max(-_MAX_SPACE_BEFORE_EM, space)), 3)
    return changed
