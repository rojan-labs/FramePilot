"""Caption burn-in rasterization (plan 3.3 — caption render-wiring; schema v5 —
karaoke/animated captions).

WHY: a caption track carries only time-ranged caption *clips* — the spoken text
is derived from the project transcript, exactly as the editor preview does (see
``apps/web-editor/src/editor/captions.ts``). To burn captions into a rendered
output the engine must, for each caption clip, reconstruct its text from the
transcript and rasterize it to an overlay image the compiler composites on top
of the video.

Two properties matter and are why this module is pure (Pillow + numpy only, no
MoviePy, no I/O):

* **Deterministic** — the same transcript + clip (+ style + frame time) always
  produces the same pixels, which is what makes caption-timing golden tests
  possible (PRD §9.4). Text is drawn with Pillow's *bundled* TrueType font via
  :func:`PIL.ImageFont.load_default` (size-scalable since Pillow 10.1) unless a
  named font family is requested and resolvable.
* **Unit-testable** — :func:`caption_text_for_range` and
  :func:`render_caption_image` need no render to exercise.

Baseline vs styled rendering
-----------------------------
:func:`render_caption_image` is *baseline-preserving*: a caption clip with no
``captionStyle`` (``style=None``) renders byte-identically to the pre-v5
renderer (white text on a translucent box, lower safe area) — old projects
must not change pixels. Passing a :class:`~framepilot_engine.timeline.models.
CaptionStyle` (schema v10, ``Clip.caption_style``) switches to the styled
path: a DATA-DRIVEN TEMPLATE INTERPRETER (ADR 0069) that resolves the style
against the shared caption template catalog
(:mod:`framepilot_engine.render.caption_templates`) and interprets only the
closed enum vocabularies — display mode (phrase / active-word / cumulative),
active-word emphasis (color / pop / karaoke-fill / background / glow /
underline / pulse), entrance and loop animations, accent words, typography
(bundled fonts, weight axis, transform, letter spacing), chips and shadows —
driven by the clip's :class:`~framepilot_engine.timeline.models.TranscriptWord`
list and the current ``frame_time``. It never branches on a template id. See
:func:`caption_style_is_animated` for whether a caller needs to re-render per
output frame or can cache a single image.
"""

from __future__ import annotations

import json
import logging
import math
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from functools import cache, lru_cache
from importlib import resources

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from framepilot_engine.render.caption_templates import resolve_caption_style
from framepilot_engine.render.text_reveal import revealed_prefix
from framepilot_engine.render.text_shaping import (
    Direction,
    WordReading,
    read_words,
    shaping_direction,
    spaced_units,
    visual_order,
)
from framepilot_engine.timeline.models import CaptionStyle, Clip, TranscriptWord

_log = logging.getLogger(__name__)

# Caption text occupies at most this fraction of the frame width (safe area).
_MAX_WIDTH_FRACTION = 0.9
# Font height as a fraction of frame height.
_FONT_HEIGHT_FRACTION = 1 / 22
# Padding around the text inside its translucent box, in pixels (scaled by font).
_BOX_PAD_FRACTION = 0.35
# Box fill: translucent black (the "clean" caption look); text is white.
_BOX_FILL = (0, 0, 0, 160)
_TEXT_FILL = (255, 255, 255, 255)

# Either Pillow font flavour: a TrueType font (when a size is requested) or the
# bundled bitmap fallback. Both expose ``getlength`` and work with ImageDraw.
_Font = ImageFont.FreeTypeFont | ImageFont.ImageFont


def caption_words_for_range(
    transcript: Sequence[TranscriptWord],
    start: float,
    end: float,
) -> list[TranscriptWord]:
    """The transcript words spoken within ``[start, end)``, in order.

    A transcript word belongs to the range if its own span overlaps it
    (``word.start < end and word.end > start``). This is the same filter
    :func:`caption_text_for_range` uses for its joined text, exposed here as
    the actual word list so per-word highlighting can use each word's own
    ``start``/``end``.

    :param transcript: Word-level transcript entries (ordered by time).
    :param start: Caption clip start (seconds, inclusive).
    :param end: Caption clip end (seconds, exclusive).
    :returns: The overlapping words, in transcript order.
    """
    return [w for w in transcript if w.start < end and w.end > start]


def caption_text_for_range(
    transcript: Sequence[TranscriptWord],
    start: float,
    end: float,
) -> str:
    """Reconstruct the caption text spoken within ``[start, end)``.

    Mirrors how the editor groups transcript words into caption lines, so a
    clip created by the editor's "generate captions" reproduces the same words
    at render time.

    :param transcript: Word-level transcript entries (ordered by time).
    :param start: Caption clip start (seconds, inclusive).
    :param end: Caption clip end (seconds, exclusive).
    :returns: The joined words, or ``""`` when no word overlaps the range.
    """
    return " ".join(w.word for w in caption_words_for_range(transcript, start, end))


@dataclass(frozen=True)
class ResolvedCue:
    """What a caption clip displays: its text plus the timings driving emphasis."""

    text: str
    words: list[TranscriptWord]


def resolve_caption_cue(clip: Clip, transcript: Sequence[TranscriptWord]) -> ResolvedCue:
    """What ``clip`` displays — its own cue when it has one, else the transcript.

    The Python mirror of the TS ``resolveCaptionCue`` (ADR 0071); change both
    together. A clip carrying ``caption_cue`` (schema v11) is authoritative,
    **including a deliberately blanked cue** (``text=""``), which draws nothing
    and must not silently fall back to the transcript — otherwise clearing a
    caption in the editor would reappear at export.

    Without a cue this derives by **overlap**, exactly as before v11, which is
    what keeps every pre-v11 project (and every existing golden) rendering
    byte-identically.
    """
    cue = clip.caption_cue
    if cue is not None:
        return ResolvedCue(text=cue.text, words=list(cue.words))
    words = caption_words_for_range(transcript, clip.start, clip.end)
    return ResolvedCue(text=" ".join(w.word for w in words), words=words)


def font_px(pixels: float) -> int:
    """The font size of text that should be ``pixels`` high in this render.

    There is no legibility floor. A fixed minimum made text larger in a 288-line sheet or a small
    monitor than in the 1080-line export, so it wrapped and collided only where it was checked.
    """
    return max(1, int(pixels))


def _font_size_for(frame_height: int) -> int:
    """The default caption font size for a frame of ``frame_height`` pixels."""
    return font_px(frame_height * _FONT_HEIGHT_FRACTION)


def wrap_lines(
    words: Iterable[str],
    font: _Font,
    max_text_width: int,
    direction: Direction | None = None,
) -> list[str]:
    """Greedily wrap ``words`` into lines no wider than ``max_text_width``.

    A single word longer than the limit still occupies its own line (it is never
    split mid-word) — captions are short, so this is the pragmatic baseline.
    Shared with :mod:`framepilot_engine.render.text_overlay` (text overlays wrap
    the same way captions do; no need for two wrapping implementations).

    :param direction: How the lines will be drawn (``shaping_direction``), so they are measured
        by the layout that draws them.
    """
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if current and font.getlength(candidate, direction=direction) > max_text_width:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines


def render_caption_image(
    text: str,
    frame_width: int,
    frame_height: int,
    *,
    style: CaptionStyle | None = None,
    words: Sequence[TranscriptWord] | None = None,
    frame_time: float = 0.0,
) -> np.ndarray:
    """Rasterize ``text`` into an RGBA overlay image for a caption box.

    When ``style`` is ``None`` this is the deterministic pre-v5 baseline
    (translucent box, centered white text, lower safe area) — unchanged so
    existing projects without a ``captionStyle`` render identical pixels.
    Passing a :class:`CaptionStyle` switches to the richer, styled renderer
    (font/color/outline/position/preset + optional per-word highlight); see
    :func:`caption_style_is_animated` to know whether a caller must re-invoke
    this per output frame (``frame_time`` varies the result) or may cache a
    single image per clip.

    :param text: The caption text (must be non-empty; callers skip empty clips).
    :param frame_width: Target frame width in pixels (bounds the text width).
    :param frame_height: Target frame height in pixels (scales the font).
    :param style: Optional rich caption style (schema v5, ``Clip.caption_style``).
    :param words: The clip's active :class:`TranscriptWord` list (time-filtered
        by the caller, e.g. via :func:`caption_words_for_range`), used for
        per-word highlight state when ``style.highlight`` is enabled. Ignored
        when ``style`` is ``None``.
    :param frame_time: The timeline time (seconds) of the frame being rendered,
        used to classify each active word as upcoming/active/spoken. Ignored
        unless a highlight animation is in effect.
    :returns: An ``(H, W, 4)`` ``uint8`` RGBA array.
    :raises ValueError: If ``text`` is empty/whitespace.
    """
    return render_caption_raster(
        text, frame_width, frame_height, style=style, words=words, frame_time=frame_time
    ).image


@dataclass(frozen=True)
class CaptionRaster:
    """A caption's RGBA image and, for a frosted-glass box, where to blur behind it.

    ``backdrop`` is an ``(H, W)`` ``uint8`` coverage mask the SAME size as ``image``
    (so the compiler can rotate and place both identically): 255 where the picture
    behind the caption is replaced by its blurred copy, following the chip's shape
    and every whole-caption entrance/loop transform the chip itself goes through.
    ``None`` when the style has no frosted chip — the common case, which composites
    exactly as before.
    """

    image: np.ndarray
    backdrop: np.ndarray | None = None
    #: Gaussian standard deviation of the backdrop blur, in output pixels.
    backdrop_sigma_px: float = 0.0
    #: Transparent room on EVERY side of the caption's own box, in pixels: space kept for
    #: entrance motion, emphasis growth, glow and shadow, where nothing is drawn at rest.
    #: Placement must keep the caption's box inside the frame, not this padding — a canvas
    #: clamped as a whole slides its visible text off-centre by up to this much (run
    #: ``fb90e58d``: a 2-font-height shadow offset made the canvas wider than the frame,
    #: and every cue rendered half off the right edge whatever ``xPercent`` said).
    margin: int = 0


def render_caption_raster(
    text: str,
    frame_width: int,
    frame_height: int,
    *,
    style: CaptionStyle | None = None,
    words: Sequence[TranscriptWord] | None = None,
    frame_time: float = 0.0,
    revealed: int | None = None,
) -> CaptionRaster:
    """:func:`render_caption_image` plus the frosted-glass backdrop mask (schema v24).

    The export's compositor calls this: a frosted chip blurs the DELIVERED picture
    behind it, which a caption image alone cannot carry — so the image and the mask
    of where to blur come out of one layout pass and share every transform.

    :param revealed: For a text overlay typing itself in (``render/text_reveal.py``): draw only
        the first this many characters, laid out as the whole text is. ``None`` draws it all.
        Only styled text has it: a caption types through its own style, never this.
    :raises ValueError: If ``text`` is empty/whitespace.
    """
    if not text.strip():
        raise ValueError("Cannot render an empty caption.")

    if style is None:
        return CaptionRaster(_render_baseline_caption_image(text, frame_width, frame_height))
    return _render_styled_caption(
        text, frame_width, frame_height, style, words or [], frame_time, revealed
    )


@dataclass(frozen=True)
class CaptionLayout:
    """How one cue lays out on the delivered frame — what the export would draw.

    Measured without drawing, from the renderer's own layout pass, so a check can
    answer "how many rows?" and "does it fit?" for every cue of a track at once.
    """

    #: Rows of text the cue wraps to (1 in a one-word display).
    rows: int
    #: Width of the caption's own box — its text plus chip padding — in pixels.
    box_width: int
    #: Width of the frame it is laid out on, in pixels.
    frame_width: int
    #: Empty pixels from the box's top to the first row's capitals, and from the last row's
    #: baseline to the box's bottom. Zero for the unstyled baseline, whose box is always drawn.
    room_above: int = 0
    room_below: int = 0

    @property
    def overflows(self) -> bool:
        """Whether the box is wider than the frame: some of it cannot be seen."""
        return self.box_width > self.frame_width


def measure_caption_layout(
    text: str,
    frame_width: int,
    frame_height: int,
    *,
    style: CaptionStyle | None = None,
    words: Sequence[TranscriptWord] | None = None,
) -> CaptionLayout:
    """Lay ``text`` out as :func:`render_caption_raster` would, and measure it.

    :param text: The caption text (non-empty).
    :param frame_width: Delivered frame width in pixels.
    :param frame_height: Delivered frame height in pixels (scales the font).
    :param style: The cue's resolved caption style; ``None`` is the unstyled baseline.
    :param words: The cue's timed words, as the renderer receives them.
    :returns: The rows the cue wraps to and the width of its box.
    :raises ValueError: If ``text`` is empty/whitespace.
    """
    if not text.strip():
        raise ValueError("Cannot measure an empty caption.")
    if style is None:
        font_size = _font_size_for(frame_height)
        direction = shaping_direction(text)
        font = _load_font(None, font_size, shaped=direction is not None)
        pad = int(font_size * _BOX_PAD_FRACTION)
        max_text_width = int(frame_width * _MAX_WIDTH_FRACTION) - 2 * pad
        lines = wrap_lines(text.split(), font, max_text_width, direction)
        image = _render_baseline_caption_image(text, frame_width, frame_height)
        return CaptionLayout(rows=len(lines), box_width=image.shape[1], frame_width=frame_width)
    layout = _layout_styled_caption(text, frame_width, frame_height, style, words or [], 0.0)
    _, first_ascent, _ = layout.line_dims[0]
    _, _, last_descent = layout.line_dims[-1]
    return CaptionLayout(
        rows=len(layout.lines),
        box_width=layout.block_w + 2 * layout.pad_x,
        frame_width=frame_width,
        room_above=layout.pad_y + first_ascent - layout.stroke - _cap_height(layout),
        room_below=layout.pad_y + last_descent - layout.stroke,
    )


def _cap_height(layout: _StyledLayout) -> int:
    """How far the ink of "H" rises above the baseline in the face ``layout`` is set in."""
    resolved = layout.resolved
    font = _load_font(
        resolved.font_family,
        layout.font_size,
        resolved.font_weight,
        resolved.font_style == "italic",
    )
    return _font_ascent_descent(font)[0] - int(font.getbbox("H")[1])


def _render_baseline_caption_image(text: str, frame_width: int, frame_height: int) -> np.ndarray:
    """The pre-v5 deterministic baseline: translucent box, centered white text.

    The returned image is a tight box (translucent background + centered white
    text), sized to the wrapped text — not the full frame. The compiler
    positions it in the lower safe area. Rendering uses Pillow's bundled font so
    output is identical across machines with the same Pillow version.
    """
    font_size = _font_size_for(frame_height)
    direction = shaping_direction(text)
    font = _load_font(None, font_size, shaped=direction is not None)
    pad = int(font_size * _BOX_PAD_FRACTION)
    max_text_width = int(frame_width * _MAX_WIDTH_FRACTION) - 2 * pad

    lines = wrap_lines(text.split(), font, max_text_width, direction)

    # Measure each line; the box wraps the widest line and the stacked heights.
    probe = Image.new("RGBA", (1, 1))
    draw = ImageDraw.Draw(probe)
    line_metrics = [draw.textbbox((0, 0), line, font=font, direction=direction) for line in lines]
    line_widths = [int(bbox[2] - bbox[0]) for bbox in line_metrics]
    line_height = int(max(bbox[3] - bbox[1] for bbox in line_metrics))
    line_gap = max(1, font_size // 6)

    text_width = max(line_widths)
    text_height = line_height * len(lines) + line_gap * (len(lines) - 1)
    box_width = text_width + 2 * pad
    box_height = text_height + 2 * pad

    image = Image.new("RGBA", (box_width, box_height), (0, 0, 0, 0))
    canvas = ImageDraw.Draw(image)
    canvas.rounded_rectangle(
        (0, 0, box_width - 1, box_height - 1),
        radius=pad,
        fill=_BOX_FILL,
    )

    y = pad
    for line, width, bbox in zip(lines, line_widths, line_metrics, strict=True):
        x = (box_width - width) // 2
        # Subtract the bbox origin so glyphs with top-bearing align to the box.
        canvas.text(
            (x - bbox[0], y - bbox[1]), line, font=font, fill=_TEXT_FILL, direction=direction
        )
        y += line_height + line_gap

    return np.asarray(image, dtype=np.uint8)


# --- styled (schema v10, template-based) rendering ---------------------------
#
# The styled path is a DATA-DRIVEN INTERPRETER (ADR 0069): it reads a resolved
# CaptionStyle (template + overrides, see render/caption_templates.py) and
# interprets only the closed enum vocabularies — display mode, emphasis,
# entrance, loop, accent. It never branches on a template id.
#
# Canvas-size invariant: for a given (text, style, frame size) the returned
# image dimensions are CONSTANT across ``frame_time`` — the layout is always
# computed from the full phrase, and per-frame subsets (active-word /
# cumulative / entrances) are drawn inside that fixed canvas. The compiler
# builds MoviePy VideoClips from per-frame re-renders, which requires stable
# frame dimensions.

_DEFAULT_HIGHLIGHT_COLOR: tuple[int, int, int, int] = (255, 214, 10, 255)  # amber
_POP_SCALE = 1.18
# Upcoming (not-yet-spoken) words are dimmed relative to spoken/active ones.
_UPCOMING_ALPHA_SCALE = 0.6
# Loop pulse: peak scale delta; loop wave: vertical bob as a fraction of font
# size, phase-shifted per word.
_PULSE_DEPTH = 0.05
_WAVE_DEPTH = 0.15
_WAVE_PHASE_STEP = 0.8
# Entrances: slide-up start offset (fraction of font size) and zoom start scale.
_SLIDE_FRACTION = 0.6
_ZOOM_START = 0.5
# Emphasis chip padding around the active word, as a fraction of font size.
_WORD_CHIP_PAD = 0.18
# Glow blur radius as a fraction of font size (word emphasis + shadow glow).
_GLOW_BLUR_FRACTION = 0.25
# ``outlineWidth`` is in sixteenths of the font size (the preview's
# ``OUTLINE_WIDTH_UNITS_PER_EM``), so an outline keeps its proportion to the
# letters at every output resolution. It used to be raw pixels here while the
# preview read it in ems: a 2 was a hairline on a 1080x1920 export and a bold
# stroke in the editor.
_OUTLINE_UNITS_PER_EM = 16
# A shadow's ``blur`` is a CSS blur radius (the preview's ``text-shadow``), and
# CSS defines that as TWICE the Gaussian standard deviation Pillow's
# ``GaussianBlur`` takes. Passing it straight through made every export shadow
# twice as soft as the preview showed.
_CSS_BLUR_RADIUS_PER_SIGMA = 2.0
# The tightest tracking drawn, in em (the AI tools' ``MIN_CAPTION_LETTER_SPACING``). Negative
# tracking is a designed value — the "heading" and "statement" text styles tighten by 0.01 and
# 0.02 em, the Inspector goes to -0.1 — and the preview draws it (CSS ``letter-spacing``). This
# renderer used to draw nothing at or below 0, so those styles exported looser than the editor
# showed them, on the desktop monitor too (it draws this raster). Below -0.2 the letters run into
# each other, so both renderers clamp there (``captionPreview.ts`` ``MIN_LETTER_SPACING_EM``).
MIN_LETTER_SPACING_EM = -0.2

_RGBA = tuple[int, int, int, int]


@dataclass(frozen=True)
class _ResolvedStyle:
    """Fully-resolved caption presentation values (template + explicit overrides)."""

    display: str
    font_family: str | None
    font_weight: int
    font_style: str
    text_transform: str
    letter_spacing: float
    font_scale: float
    text_color: _RGBA
    #: Opacity of the letters' fill (schema v24); below 1 the see-through path runs.
    text_opacity: float
    outline_color: _RGBA | None
    #: In sixteenths of the font size; :func:`_stroke_px` converts it for Pillow.
    outline_width: float
    box_fill: _RGBA
    box_radius: float
    box_pad_x: float
    box_pad_y: float
    #: Backdrop blur behind the chip (sigma, fraction of font size); 0 = flat chip.
    box_blur: float
    box_border_color: _RGBA | None
    #: Chip edge width, sixteenths of the font size (the `outlineWidth` unit).
    box_border_width: float
    shadow_color: _RGBA | None
    shadow_blur: float
    shadow_offset_x: float
    shadow_offset_y: float
    position: str
    max_width_percent: float
    text_align: str
    line_height: float | None
    highlight_enabled: bool
    highlight_color: _RGBA
    highlight_animation: str
    highlight_background: _RGBA | None
    highlight_scale: float
    entrance: str | None
    entrance_duration: float
    loop: str | None
    loop_period: float
    per_word: bool
    accent_mode: str
    #: Words `accent_mode == "keywords"` accents (schema v11); empty otherwise.
    accent_keywords: tuple[str, ...]
    accent_font_family: str | None
    accent_font_scale: float
    accent_color: _RGBA | None
    accent_font_style: str


def _hex_to_rgba(value: str, alpha: int = 255) -> _RGBA:
    """Parse a ``#rrggbb``/``#rrggbbaa`` color string; opaque white if malformed."""
    hex_str = value.lstrip("#")
    try:
        if len(hex_str) == 6:
            r, g, b = (int(hex_str[i : i + 2], 16) for i in (0, 2, 4))
            return (r, g, b, alpha)
        if len(hex_str) == 8:
            r, g, b, a = (int(hex_str[i : i + 2], 16) for i in (0, 2, 4, 6))
            return (r, g, b, a)
    except ValueError:
        pass
    return (255, 255, 255, 255)


def _resolve_style(style: CaptionStyle) -> _ResolvedStyle:
    """Fold the template catalog under ``style`` and normalize every field.

    Template-vs-override precedence lives in
    :func:`framepilot_engine.render.caption_templates.resolve_caption_style`
    (the Python mirror of the TS resolver); this function only maps the
    resolved model onto renderer-ready values (parsed colors, defaults).
    """
    s = resolve_caption_style(style)

    background = s.background
    box_fill = _hex_to_rgba(background.color) if background is not None else (0, 0, 0, 0)

    shadow = s.shadow
    highlight = s.highlight
    animation = s.animation
    accent = s.accent
    entrance = (
        animation.in_.type
        if animation is not None and animation.in_ is not None and animation.in_.type != "none"
        else None
    )
    entrance_duration = (
        animation.in_.duration
        if animation is not None
        and animation.in_ is not None
        and animation.in_.duration is not None
        else 0.15
    )
    loop = animation.loop.type if animation is not None and animation.loop is not None else None
    loop_period = (
        animation.loop.period
        if animation is not None
        and animation.loop is not None
        and animation.loop.period is not None
        else 1.0
    )

    return _ResolvedStyle(
        display=s.display or "phrase",
        font_family=s.font_family,
        font_weight=s.font_weight if s.font_weight is not None else 400,
        font_style=s.font_style or "normal",
        text_transform=s.text_transform or "none",
        letter_spacing=(
            max(MIN_LETTER_SPACING_EM, s.letter_spacing) if s.letter_spacing is not None else 0.0
        ),
        font_scale=s.font_scale if s.font_scale is not None else 1.0,
        text_color=_hex_to_rgba(s.text_color) if s.text_color else (255, 255, 255, 255),
        text_opacity=(min(1.0, max(0.0, s.text_opacity)) if s.text_opacity is not None else 1.0),
        outline_color=_hex_to_rgba(s.outline_color) if s.outline_color else None,
        # A width with no colour is not an outline: the preview draws none, while Pillow would
        # stroke in the fill's own colour and fatten every letter.
        outline_width=float(s.outline_width) if s.outline_width and s.outline_color else 0.0,
        box_fill=box_fill,
        box_radius=(
            background.radius if background is not None and background.radius is not None else 0.35
        ),
        box_pad_x=(
            background.padding_x
            if background is not None and background.padding_x is not None
            else 0.35
        ),
        box_pad_y=(
            background.padding_y
            if background is not None and background.padding_y is not None
            else 0.35
        ),
        box_blur=(
            background.blur if background is not None and background.blur is not None else 0.0
        ),
        box_border_color=(
            _hex_to_rgba(background.border_color)
            if background is not None and background.border_color
            else None
        ),
        box_border_width=(
            background.border_width
            if background is not None and background.border_width is not None
            else 0.0
        ),
        shadow_color=_hex_to_rgba(shadow.color) if shadow is not None else None,
        shadow_blur=shadow.blur if shadow is not None else 0.0,
        shadow_offset_x=shadow.offset_x if shadow is not None else 0.0,
        shadow_offset_y=shadow.offset_y if shadow is not None else 0.0,
        position=s.position or "bottom",
        max_width_percent=s.max_width_percent if s.max_width_percent is not None else 90.0,
        text_align=s.text_align or "center",
        line_height=s.line_height,
        highlight_enabled=bool(highlight.enabled) if highlight is not None else False,
        highlight_color=(
            _hex_to_rgba(highlight.color)
            if highlight is not None and highlight.color
            else _DEFAULT_HIGHLIGHT_COLOR
        ),
        highlight_animation=(
            highlight.animation if highlight is not None and highlight.animation else "none"
        ),
        highlight_background=(
            _hex_to_rgba(highlight.background)
            if highlight is not None and highlight.background
            else None
        ),
        highlight_scale=(
            highlight.scale if highlight is not None and highlight.scale is not None else _POP_SCALE
        ),
        entrance=entrance,
        entrance_duration=entrance_duration,
        loop=loop,
        loop_period=loop_period,
        per_word=bool(animation.per_word) if animation is not None else False,
        accent_mode=accent.mode if accent is not None else "none",
        accent_keywords=(tuple(accent.keywords) if accent is not None and accent.keywords else ()),
        accent_font_family=accent.font_family if accent is not None else None,
        accent_font_scale=(
            accent.font_scale if accent is not None and accent.font_scale is not None else 1.0
        ),
        accent_color=(_hex_to_rgba(accent.color) if accent is not None and accent.color else None),
        accent_font_style=(
            accent.font_style if accent is not None and accent.font_style else "normal"
        ),
    )


# --- fonts -------------------------------------------------------------------


@cache
def _font_manifest() -> dict[str, dict[str, object]]:
    """The bundled font manifest (family name → file entries; ADR 0069)."""
    payload = (
        resources.files("framepilot_engine.render")
        .joinpath("fonts", "manifest.json")
        .read_text(encoding="utf-8")
    )
    families = json.loads(payload).get("families", {})
    return families if isinstance(families, dict) else {}


def _bundled_font_path(family: str, weight: int, italic: bool) -> tuple[str, bool] | None:
    """Resolve ``family`` to a bundled font file.

    :returns: ``(absolute path, is_variable)`` or ``None`` when the family is
        not bundled. Static families pick their bold/italic variant file when
        one is listed and requested.
    """
    entry = _font_manifest().get(family)
    if not isinstance(entry, dict):
        return None
    filename = entry.get("file")
    if italic and isinstance(entry.get("italicFile"), str):
        filename = entry["italicFile"]
    elif weight >= 600 and isinstance(entry.get("boldFile"), str):
        filename = entry["boldFile"]
    if not isinstance(filename, str):  # pragma: no cover - malformed manifest
        return None
    path = resources.files("framepilot_engine.render").joinpath("fonts", filename)
    return (str(path), bool(entry.get("variable")))


@lru_cache(maxsize=256)
def _load_font(
    font_family: str | None,
    size: int,
    weight: int = 400,
    italic: bool = False,
    shaped: bool = False,
) -> _Font:
    """Load ``font_family`` at ``size``/``weight``; falls back to the default font.

    Resolution order: bundled catalog font (variable fonts get their ``wght``
    axis set to ``weight``) → system font by name → Pillow's bundled default.
    A missing/unresolvable font family is a cosmetic miss, not a render
    failure: this project's honesty invariant (AGENTS.md) is "no silent
    wrong-but-plausible output", not "block the render over a font choice", so
    a warning is logged and rendering proceeds with the deterministic bundled
    font rather than raising.

    :param shaped: Lay text out with raqm. Only for text ``text_shaping`` gives a direction to:
        everything else is drawn in basic layout on every machine, whatever its Pillow can do,
        because the title fit (``title_metrics``) measures glyph by glyph. A Pillow left to choose
        kerns and joins "fi" wherever it finds FriBiDi (AL28: "STATEMENT" 4.5 px wider on CI).
    """
    layout = ImageFont.Layout.RAQM if shaped else ImageFont.Layout.BASIC
    if font_family:
        bundled = _bundled_font_path(font_family, weight, italic)
        if bundled is not None:
            path, is_variable = bundled
            try:
                font = ImageFont.truetype(path, size, layout_engine=layout)
                if is_variable:
                    _set_weight_axis(font, weight)
                return font
            except OSError:  # pragma: no cover - bundled file unreadable
                _log.warning("Bundled caption font %r unreadable; falling back.", path)
        try:
            return ImageFont.truetype(font_family, size, layout_engine=layout)
        except OSError:
            _log.warning(
                "Caption font family %r could not be loaded; falling back to the "
                "bundled default font.",
                font_family,
            )
    default = ImageFont.load_default(size=size)
    if not isinstance(default, ImageFont.FreeTypeFont):  # pragma: no cover - Pillow < 10.1
        return default
    return (
        default if default.layout_engine == layout else default.font_variant(layout_engine=layout)
    )


def _stroke_px(outline_width: float, font_size: int) -> int:
    """The Pillow stroke width, in pixels, for ``outlineWidth`` at ``font_size``.

    Never rounds a requested outline away: any positive width draws at least 1 px.
    """
    if outline_width <= 0:
        return 0
    return max(1, round(outline_width * font_size / _OUTLINE_UNITS_PER_EM))


def _set_weight_axis(font: ImageFont.FreeTypeFont, weight: int) -> None:
    """Set a variable font's ``wght`` axis to ``weight`` (other axes keep defaults)."""
    try:
        axes = font.get_variation_axes()
    except OSError:  # pragma: no cover - non-variable despite manifest flag
        return
    values: list[float] = []
    for axis in axes:
        name = axis.get("name", b"")
        label = name.decode("latin-1", "ignore") if isinstance(name, bytes) else str(name)
        minimum = axis.get("minimum") or 0
        maximum = axis.get("maximum") or 0
        default = axis.get("default") or 0
        if "weight" in label.lower() or "wght" in label.lower():
            values.append(float(min(max(weight, minimum), maximum)))
        else:
            values.append(float(default))
    font.set_variation_by_axes(values)


# --- animation math ----------------------------------------------------------


def caption_style_is_animated(style: CaptionStyle | None) -> bool:
    """Whether ``style`` requires a fresh render per output frame.

    ``True`` when any time-varying behavior is in effect after template
    resolution: a non-phrase display mode (the visible words change over
    time), an enabled active-word emphasis (the active word moves), or an
    entrance/loop animation. Otherwise a single cached image per clip is
    byte-identical across the clip's whole duration, so re-rendering per frame
    would be wasted, non-time-varying work.

    :param style: The clip's caption style, or ``None``.
    :returns: ``True`` if the render depends on ``frame_time``.
    """
    if style is None:
        return False
    resolved = _resolve_style(style)
    return (
        resolved.display != "phrase"
        or (resolved.highlight_enabled and resolved.highlight_animation != "none")
        or resolved.entrance is not None
        or resolved.loop is not None
    )


def _word_state(word: TranscriptWord, frame_time: float) -> str:
    """Classify ``word`` at ``frame_time`` as ``'upcoming'``/``'active'``/``'spoken'``."""
    if word.start <= frame_time < word.end:
        return "active"
    if frame_time >= word.end:
        return "spoken"
    return "upcoming"


def _clamp01(value: float) -> float:
    return 0.0 if value < 0.0 else 1.0 if value > 1.0 else value


def _ease_out_back(p: float) -> float:
    """Standard ease-out-back (slight overshoot) for the ``bounce`` entrance."""
    c1 = 1.70158
    c3 = c1 + 1.0
    q = p - 1.0
    return 1.0 + c3 * q * q * q + c1 * q * q


def _entrance_progress(start: float | None, duration: float, frame_time: float) -> float:
    """Linear 0→1 progress of an entrance beginning at ``start``.

    ``start=None`` (no transcript timing available) disables the entrance —
    the caption renders fully arrived, never invisibly stuck at p=0.
    """
    if start is None or duration <= 0:
        return 1.0
    return _clamp01((frame_time - start) / duration)


def _dim(color: _RGBA, scale: float) -> _RGBA:
    """``color`` with its alpha scaled by ``scale`` (used to dim upcoming words)."""
    r, g, b, a = color
    return (r, g, b, int(a * scale))


# --- layout ------------------------------------------------------------------


@dataclass
class _TokenPlan:
    """One caption word, fully planned: glyphs, font, color, timing.

    ``font_family``/``size_px``/``italic`` record how ``font`` was loaded so
    emphasis/entrance code can request the same face at a different size.
    """

    text: str
    font: _Font
    font_family: str | None
    size_px: int
    italic: bool
    fill: _RGBA
    width: float
    ascent: int
    descent: int
    word: TranscriptWord | None
    index: int
    #: How it is drawn (basic layout or shaped) and its place in a right-to-left line.
    reading: WordReading


def _transform_token(token: str, transform: str) -> str:
    if transform == "uppercase":
        return token.upper()
    if transform == "lowercase":
        return token.lower()
    return token


def _font_ascent_descent(font: _Font) -> tuple[int, int]:
    """Ascent/descent for either Pillow font flavour."""
    if isinstance(font, ImageFont.FreeTypeFont):
        return font.getmetrics()
    # Bitmap fallback font: approximate from a tall probe string.
    bbox = font.getbbox("Ag")  # pragma: no cover - FreeType is always available
    return (int(bbox[3]), 0)  # pragma: no cover


def _token_width(
    token: str, font: _Font, letter_spacing_px: float, direction: Direction | None = None
) -> float:
    """Token advance width, every glyph carrying its letter spacing after it (negative tightens).

    The last glyph carries it too. That is CSS ``letter-spacing``, which the preview draws: the
    spacing follows EVERY character, so a word's inline box (its chip, the centre a ``scale()``
    turns about, the width a line wraps against) ends one spacing past its last letter, and the
    space after it is one more tracked glyph (``_tracked_space_width``). A word gap is then
    ``space + 2 * spacing``, as in the preview. Spacing only BETWEEN a word's own letters drew
    that gap as a bare space: at 0.25 em no wider than a letter gap, "THE CLIMB" as "THECLIMB".

    :param direction: Which way a shaped token runs; ``None`` measures basic layout. A shaped
        token is spaced by letter, not by character (``text_shaping.spaced_units``).
    """
    if letter_spacing_px == 0:
        return font.getlength(token, direction=direction)
    units = spaced_units(token, direction)
    advances = sum(font.getlength(unit, direction=direction) for unit in units)
    return advances + letter_spacing_px * len(units)


def _tracked_space_width(font: _Font, letter_spacing_px: float) -> float:
    """The advance between two words: the space glyph plus its own letter spacing (see above)."""
    return font.getlength(" ") + letter_spacing_px


@dataclass(frozen=True)
class _GlyphInk:
    """Where a word's letter FILL is recorded for the see-through path (schema v24).

    ``draw`` paints an ``L`` coverage mask; ``level`` is the word's own opacity
    (entrance fade, upcoming dim) as 0-255, so the mask carries exactly the
    alpha the letters were drawn with — the same thing the preview's glyph copy
    carries. ``None`` everywhere the style is not see-through: nothing extra is
    drawn and the render is unchanged.
    """

    draw: ImageDraw.ImageDraw
    level: int


def _draw_token_text(
    canvas: ImageDraw.ImageDraw,
    xy: tuple[float, float],
    token: str,
    font: _Font,
    fill: _RGBA,
    stroke_width: int,
    stroke_color: _RGBA | None,
    letter_spacing_px: float,
    glyphs: _GlyphInk | None = None,
    direction: Direction | None = None,
) -> None:
    """Draw ``token`` at baseline-left ``xy``, honoring letter spacing.

    With ``glyphs``, the letters' fill (no stroke) is also painted into the
    see-through coverage mask at the word's opacity. ``direction`` is
    :func:`_token_width`'s.
    """
    x, y = xy
    units = [token] if letter_spacing_px == 0 else spaced_units(token, direction)
    # Letter spacing follows a letter in the direction it is read: to its left in a word read
    # right to left.
    leading = letter_spacing_px if direction == "rtl" else 0.0
    if len(units) <= 1:
        canvas.text(
            (x + leading, y),
            token,
            font=font,
            fill=fill,
            anchor="ls",
            stroke_width=stroke_width,
            stroke_fill=stroke_color,
            direction=direction,
        )
        if glyphs is not None:
            glyphs.draw.text(
                (x + leading, y),
                token,
                font=font,
                fill=glyphs.level,
                anchor="ls",
                direction=direction,
            )
        return
    origins: list[float] = []
    cursor = x + leading
    for unit in units:
        origins.append(cursor)
        cursor += font.getlength(unit, direction=direction) + letter_spacing_px
    # Every letter's outline first, then every letter's fill — what one call on the whole word
    # (the untracked branch above) and the preview's stroke do. Drawn letter by letter, each
    # letter's outline painted over its left neighbour's fill wherever the two met: at a tight
    # or negative tracking, a stripe of outline through the letters.
    if stroke_width > 0:
        outline = stroke_color if stroke_color is not None else fill
        for origin, unit in zip(origins, units, strict=True):
            canvas.text(
                (origin, y),
                unit,
                font=font,
                fill=outline,
                anchor="ls",
                stroke_width=stroke_width,
                stroke_fill=outline,
                direction=direction,
            )
    for origin, unit in zip(origins, units, strict=True):
        canvas.text((origin, y), unit, font=font, fill=fill, anchor="ls", direction=direction)
        if glyphs is not None:
            glyphs.draw.text(
                (origin, y), unit, font=font, fill=glyphs.level, anchor="ls", direction=direction
            )


#: Unicode general-category initials a bare token keeps: letters, combining marks, numbers.
_BARE_TOKEN_CATEGORIES = frozenset("LMN")


def _bare_token(token: str) -> str:
    """Fold a token to bare letters, marks and digits, lowercased.

    Mirrors the web preview's ``bareToken`` so a keyword typed in the editor
    accents the same words here as it highlights there; both are checked against
    ``tests/fixtures/captions/bare-token-vectors.json``.

    Combining marks are kept, which ``str.isalnum`` does not do: Devanagari spells its
    vowel signs and virama as marks, so "की", "का" and "के" all folded to "क" and a
    keyword accented every one of them. NFKC first, so a precomposed and a decomposed
    spelling of one word compare equal.
    """
    folded = unicodedata.normalize("NFKC", token).lower()
    return "".join(ch for ch in folded if unicodedata.category(ch)[0] in _BARE_TOKEN_CATEGORIES)


def _keyword_tokens(keyword: str) -> tuple[str, ...]:
    """Split a keyword into the bare tokens it must match consecutively."""
    return tuple(token for token in (_bare_token(part) for part in keyword.split()) if token)


def _accent_indices(
    tokens: Sequence[str], mode: str, keywords: Sequence[str] = ()
) -> frozenset[int]:
    """Deterministic accent-word selection (must match the web preview).

    ``last-word``/``longest-word`` select exactly one token. ``keywords``
    selects every token matching ``keywords``, compared case- and
    punctuation-insensitively — before schema v11 there was no keyword list to
    compare against, so this mode was a documented no-op and the editor's
    keyword chips never reached a render (ADR 0071).

    A keyword may be a PHRASE ("stop scrolling"), which accents the whole run of
    consecutive tokens that speaks it: emphasis is a unit of meaning, not a unit
    of tokenization. Longer phrases match first so an overlapping single word
    cannot claim part of a run and leave the emphasis half-applied. Mirrors
    ``accentRunIndices`` in the web preview's ``captionPreview.ts``.
    """
    if not tokens or mode == "none":
        return frozenset()
    if mode == "last-word":
        return frozenset({len(tokens) - 1})
    if mode == "longest-word":
        return frozenset({max(range(len(tokens)), key=lambda i: (len(tokens[i]), -i))})
    if mode == "keywords":
        phrases = [phrase for phrase in map(_keyword_tokens, keywords) if phrase]
        if not phrases:
            return frozenset()
        bared = [_bare_token(token) for token in tokens]
        matched: set[int] = set()
        for phrase in sorted(phrases, key=len, reverse=True):
            span = len(phrase)
            for i in range(len(bared) - span + 1):
                if tuple(bared[i : i + span]) == phrase:
                    matched.update(range(i, i + span))
        return frozenset(matched)
    return frozenset()


def _author_line_breaks(text: str) -> frozenset[int]:
    """Token indices that begin a new authored line (the ``\\n`` positions).

    Token *plans* are built from ``text.split()``, which collapses newlines along
    with every other whitespace run, so the author's break positions have to be
    recovered before that and carried separately. Schema v11 (ADR 0071): the
    editor chooses where a cue breaks, rather than each renderer's greedy fill
    deciding it independently at whatever frame size it happens to be drawing.
    """
    breaks: set[int] = set()
    index = 0
    for line in text.split("\n"):
        tokens = line.split()
        # `index > 0` rather than "not the first line": a leading newline, or any
        # empty authored line, contributes no token to break before. Emitting 0
        # would be a break before the first token, which means nothing.
        if index > 0 and tokens:
            breaks.add(index)
        index += len(tokens)
    return frozenset(breaks)


def _plan_tokens(
    text: str,
    words: Sequence[TranscriptWord],
    resolved: _ResolvedStyle,
    font_size: int,
) -> list[_TokenPlan]:
    """Build the per-word render plan for the full phrase."""
    italic = resolved.font_style == "italic"
    raw_tokens = text.split()
    readings = read_words(text)
    accented = _accent_indices(raw_tokens, resolved.accent_mode, resolved.accent_keywords)
    timed = len(words) == len(raw_tokens) and len(raw_tokens) > 0
    spacing_px = resolved.letter_spacing * font_size

    plans: list[_TokenPlan] = []
    for i, raw in enumerate(raw_tokens):
        token = _transform_token(raw, resolved.text_transform)
        reading = readings[i]
        family = resolved.font_family
        size_px = font_size
        token_italic = italic
        fill = resolved.text_color
        if i in accented:
            size_px = max(1, int(font_size * resolved.accent_font_scale))
            family = resolved.accent_font_family or resolved.font_family
            token_italic = resolved.accent_font_style == "italic" or italic
            if resolved.accent_color is not None:
                fill = resolved.accent_color
        font = _load_font(
            family,
            size_px,
            resolved.font_weight,
            token_italic,
            shaped=reading.direction is not None,
        )
        ascent, descent = _font_ascent_descent(font)
        plans.append(
            _TokenPlan(
                text=token,
                font=font,
                font_family=family,
                size_px=size_px,
                italic=token_italic,
                fill=fill,
                width=_token_width(token, font, spacing_px, reading.direction),
                ascent=ascent,
                descent=descent,
                word=words[i] if timed else None,
                index=i,
                reading=reading,
            )
        )
    return plans


def _typed_tokens(text: str, transform: str, revealed: int) -> list[str]:
    """What each word of ``text`` shows once ``revealed`` characters are typed (``""``: nothing).

    Counted on the words as authored and cased afterwards, so a letter whose capital is two
    letters is still one character, as the preview counts it.
    """
    shown: list[str] = []
    left = revealed
    for raw in text.split():
        prefix, used = revealed_prefix(raw, left)
        left -= used
        shown.append(_transform_token(prefix, transform))
    return shown


def _wrap_plans(
    plans: Sequence[_TokenPlan],
    max_width: float,
    space_width: float,
    breaks: frozenset[int] = frozenset(),
) -> list[list[_TokenPlan]]:
    """Greedy wrap of planned tokens by their measured widths.

    Mirrors :func:`wrap_lines` (a single over-long word still gets its own
    line) but works on measured plans so accent words with different fonts
    wrap correctly.

    ``breaks`` holds token indices that must START a new line — the author's
    explicit ``\\n`` positions (schema v11). They are honoured unconditionally,
    and greedy wrapping still applies *within* each authored line, so a line the
    author made too wide for the frame still fits rather than overflowing.
    """
    lines: list[list[_TokenPlan]] = []
    current: list[_TokenPlan] = []
    current_width = 0.0
    for position, plan in enumerate(plans):
        forced = position in breaks and bool(current)
        candidate = current_width + (space_width if current else 0.0) + plan.width
        if forced or (current and candidate > max_width):
            lines.append(current)
            current = [plan]
            current_width = plan.width
        else:
            current.append(plan)
            current_width = candidate
    if current:
        lines.append(current)
    return lines


# --- word drawing ------------------------------------------------------------


def _draw_karaoke_word(
    image: Image.Image,
    x: float,
    baseline: float,
    plan: _TokenPlan,
    token: str,
    base_color: _RGBA,
    fill_color: _RGBA,
    fraction: float,
    stroke_width: int,
    stroke_color: _RGBA | None,
    letter_spacing_px: float,
    glyphs: _GlyphInk | None = None,
) -> None:
    """Draw ``token`` on its baseline with a horizontal karaoke wipe.

    ``fraction`` (0..1, the elapsed portion of the word's own time span) of the
    word's advance is drawn in ``fill_color``; the remainder stays
    ``base_color``, as the preview's clipped copy does. The wipe runs the way
    the word reads.

    Drawn from the BASELINE like every other word. It used to take the line
    box's top and treat it as the glyph's tight top, which lifted every
    karaoke word by the gap between its ascender line and its tallest glyph.
    """
    canvas = ImageDraw.Draw(image)
    _draw_token_text(
        canvas,
        (x, baseline),
        token,
        plan.font,
        base_color,
        stroke_width,
        stroke_color,
        letter_spacing_px,
        glyphs,
        plan.reading.direction,
    )
    if fraction <= 0.0:
        return
    width = _token_width(token, plan.font, letter_spacing_px, plan.reading.direction)
    # Room for the stroke and for glyphs that overhang their advance (italics,
    # scripts), so the filled copy is never clipped at the tile edge.
    margin = stroke_width + int(0.3 * (plan.ascent + plan.descent)) + 1
    left, top = math.floor(x) - margin, math.floor(baseline) - plan.ascent - margin
    tile = Image.new(
        "RGBA",
        (int(width) + 2 * margin + 1, plan.ascent + plan.descent + 2 * margin + 1),
        (0, 0, 0, 0),
    )
    _draw_token_text(
        ImageDraw.Draw(tile),
        (x - left, baseline - top),
        token,
        plan.font,
        fill_color,
        stroke_width,
        stroke_color,
        letter_spacing_px,
        direction=plan.reading.direction,
    )
    filled = tile.width if fraction >= 1.0 else margin + max(1, int(width * fraction))
    if plan.reading.direction == "rtl":
        # The word is spoken from its right end, so that is where the colour starts.
        start = 0 if fraction >= 1.0 else max(0, 2 * margin + int(width) - filled)
        image.alpha_composite(tile.crop((start, 0, tile.width, tile.height)), (left + start, top))
        return
    image.alpha_composite(tile.crop((0, 0, filled, tile.height)), (left, top))


def _draw_scaled_word(
    image: Image.Image,
    x: float,
    baseline: float,
    plan: _TokenPlan,
    token: str,
    scaled_font: _Font,
    scale: float,
    color: _RGBA,
    stroke_width: int,
    stroke_color: _RGBA | None,
    letter_spacing_px: float,
    glyphs: _GlyphInk | None = None,
) -> None:
    """Draw ``token`` in ``scaled_font``, scaled about the centre of its slot.

    Used for the ``pop``/``pulse`` emphasis and the ``zoom``/``bounce``
    per-word entrances. The slot is the word's advance by its line box
    (ascent + descent) — what the preview's CSS ``scale()`` transforms about —
    so a popped word grows evenly around where it sits instead of jumping up.
    It may overlap its neighbours mid-animation, as in the preview.
    """
    scaled_spacing = letter_spacing_px * scale
    direction = plan.reading.direction
    scaled_width = _token_width(token, scaled_font, scaled_spacing, direction)
    scaled_ascent, scaled_descent = _font_ascent_descent(scaled_font)
    centre_x = x + _token_width(token, plan.font, letter_spacing_px, direction) / 2
    centre_y = baseline - plan.ascent + (plan.ascent + plan.descent) / 2
    _draw_token_text(
        ImageDraw.Draw(image),
        (
            centre_x - scaled_width / 2,
            centre_y - (scaled_ascent + scaled_descent) / 2 + scaled_ascent,
        ),
        token,
        scaled_font,
        color,
        stroke_width,
        stroke_color,
        scaled_spacing,
        glyphs,
        direction,
    )


def _draw_word_glow(
    image: Image.Image,
    xy_baseline: tuple[float, float],
    plan: _TokenPlan,
    color: _RGBA,
    blur_radius: float,
    letter_spacing_px: float,
) -> None:
    """Composite a blurred copy of the word under its position (glow emphasis)."""
    pad = int(blur_radius * 3) + 2
    tile = Image.new(
        "RGBA",
        (int(plan.width) + 2 * pad, plan.ascent + plan.descent + 2 * pad),
        (0, 0, 0, 0),
    )
    _draw_token_text(
        ImageDraw.Draw(tile),
        (pad, pad + plan.ascent),
        plan.text,
        plan.font,
        color,
        0,
        None,
        letter_spacing_px,
        direction=plan.reading.direction,
    )
    tile = tile.filter(ImageFilter.GaussianBlur(radius=blur_radius))
    x, y_baseline = xy_baseline
    image.alpha_composite(tile, (int(x) - pad, int(y_baseline) - plan.ascent - pad))


@dataclass(frozen=True)
class _WordMotion:
    """Per-word, per-frame animation parameters."""

    alpha: float = 1.0
    dy: float = 0.0
    scale: float = 1.0
    reveal: float = 1.0  # fraction of characters shown (typewriter)


def _word_motion(
    plan: _TokenPlan,
    resolved: _ResolvedStyle,
    frame_time: float,
    block_start: float | None,
    font_size: int,
) -> _WordMotion:
    """Entrance + loop motion for one word at ``frame_time``.

    The entrance anchor is the word's own start when ``perWord`` (each word
    animates in as it is spoken), otherwise the block's first word — so a
    whole line arrives together.
    """
    start = plan.word.start if resolved.per_word and plan.word is not None else block_start
    p = _entrance_progress(start, resolved.entrance_duration, frame_time)

    alpha, dy, scale, reveal = 1.0, 0.0, 1.0, 1.0
    entrance = resolved.entrance
    if entrance == "fade":
        alpha = p
    elif entrance == "slide-up":
        alpha = p
        dy = (1.0 - p) * _SLIDE_FRACTION * font_size
    elif entrance == "zoom":
        alpha = p
        scale = _ZOOM_START + (1.0 - _ZOOM_START) * p
    elif entrance == "bounce":
        alpha = min(1.0, p * 2.0)
        scale = max(0.01, _ZOOM_START + (1.0 - _ZOOM_START) * _ease_out_back(p))
    elif entrance == "typewriter":
        reveal = p

    if resolved.loop == "wave":
        phase = 2.0 * math.pi * (frame_time / resolved.loop_period)
        dy += _WAVE_DEPTH * font_size * math.sin(phase + plan.index * _WAVE_PHASE_STEP)

    return _WordMotion(alpha=alpha, dy=dy, scale=scale, reveal=reveal)


# --- whole-image transforms --------------------------------------------------


def _apply_alpha(image: Image.Image, factor: float) -> Image.Image:
    """Scale the image's alpha channel by ``factor`` (entrance fades)."""
    if factor >= 1.0:
        return image
    arr = np.asarray(image, dtype=np.uint8).copy()
    arr[:, :, 3] = (arr[:, :, 3].astype(np.float64) * max(0.0, factor)).astype(np.uint8)
    return Image.fromarray(arr)


def _shift(image: Image.Image, dy: float) -> Image.Image:
    """Shift the image content vertically by ``dy`` pixels (slide entrances)."""
    if abs(dy) < 0.5:
        return image
    shifted = Image.new("RGBA", image.size, (0, 0, 0, 0))
    shifted.alpha_composite(image, (0, round(dy)))
    return shifted


def _resize_about_center(image: Image.Image, scale: float) -> Image.Image:
    """Resize the image content about its center (zoom/bounce/pulse)."""
    if abs(scale - 1.0) < 1e-3:
        return image
    w, h = image.size
    new_w = max(1, round(w * scale))
    new_h = max(1, round(h * scale))
    resized = image.resize((new_w, new_h), Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    out.alpha_composite(resized, ((w - new_w) // 2, (h - new_h) // 2))
    return out


def _tint_alpha(image: Image.Image, color: _RGBA) -> Image.Image:
    """A monochrome copy of ``image``: ``color`` carried by the image's alpha."""
    alpha = np.asarray(image, dtype=np.uint8)[:, :, 3].astype(np.float64) / 255.0
    r, g, b, a = color
    out = np.zeros((image.size[1], image.size[0], 4), dtype=np.uint8)
    out[:, :, 0] = r
    out[:, :, 1] = g
    out[:, :, 2] = b
    out[:, :, 3] = (alpha * a).astype(np.uint8)
    return Image.fromarray(out)


# --- the styled renderer -----------------------------------------------------


def _visible_indices(plans: Sequence[_TokenPlan], display: str, frame_time: float) -> set[int]:
    """Which words are on screen at ``frame_time`` for the display mode.

    Requires timed plans for the non-phrase modes (the caller falls back to
    ``phrase`` otherwise). ``active-word`` shows the currently spoken word,
    holding the last spoken one through gaps (never a blank frame mid-clip);
    ``cumulative`` shows every word that has started.
    """
    if display == "active-word":
        active = [
            p.index
            for p in plans
            if p.word is not None and _word_state(p.word, frame_time) == "active"
        ]
        if active:
            return {active[0]}
        spoken = [
            p.index
            for p in plans
            if p.word is not None and _word_state(p.word, frame_time) == "spoken"
        ]
        if spoken:
            return {spoken[-1]}
        return {plans[0].index}
    if display == "cumulative":
        return {p.index for p in plans if p.word is not None and p.word.start <= frame_time}
    return {p.index for p in plans}


@dataclass(frozen=True)
class _StyledLayout:
    """One cue's styled layout, computed once from the FULL phrase.

    Shared by the renderer and :func:`measure_caption_layout`, so the rows a check
    reports are the rows the export draws — never a second reading of the same rules.
    """

    resolved: _ResolvedStyle
    font_size: int
    spacing_px: float
    stroke: int
    plans: list[_TokenPlan]
    display: str
    space_width: float
    pad_x: int
    pad_y: int
    visible: set[int]
    text_align: str
    line_gap: int
    lines: list[list[_TokenPlan]]
    line_dims: list[tuple[float, int, int]]
    block_w: int
    chip_w: int
    block_h: int


def _layout_styled_caption(
    text: str,
    frame_width: int,
    frame_height: int,
    style: CaptionStyle,
    words: Sequence[TranscriptWord],
    frame_time: float,
) -> _StyledLayout:
    """Lay ``text`` out for the styled renderer: font size, token plans, wrapped lines."""
    resolved = _resolve_style(style)
    font_size = font_px(frame_height * _FONT_HEIGHT_FRACTION * resolved.font_scale)
    spacing_px = resolved.letter_spacing * font_size
    stroke = _stroke_px(resolved.outline_width, font_size)
    plans = _plan_tokens(text, words, resolved, font_size)
    timed = bool(plans) and plans[0].word is not None
    display = resolved.display if timed or resolved.display == "phrase" else "phrase"

    base_font = _load_font(
        resolved.font_family,
        font_size,
        resolved.font_weight,
        resolved.font_style == "italic",
    )
    space_width = _tracked_space_width(base_font, spacing_px)

    pad_x = int(font_size * resolved.box_pad_x)
    pad_y = int(font_size * resolved.box_pad_y)
    max_text_width = max(
        font_size,
        int(frame_width * min(1.0, max(0.05, resolved.max_width_percent / 100.0))) - 2 * pad_x,
    )
    visible = _visible_indices(plans, display, frame_time)
    text_align = resolved.text_align
    line_gap = (
        max(0, int(font_size * (resolved.line_height - 1.0)))
        if resolved.line_height is not None
        else max(1, font_size // 6)
    )
    line_dims: list[tuple[float, int, int]] = []  # (width, ascent, descent) per line
    if display == "active-word" and plans:
        # One word on screen at a time, centred, its chip hugging it — as the
        # preview draws it. Laying the whole phrase out and drawing only the
        # spoken word left that word wherever it sat in the phrase (sliding
        # across the frame) inside a chip sized for the whole phrase. The
        # canvas is sized for the widest word so it stays constant over time.
        shown = next((p for p in plans if p.index in visible), plans[0])
        lines = [[shown]]
        line_dims.append(
            (
                shown.width,
                max(p.ascent for p in plans) + stroke,
                max(p.descent for p in plans) + stroke,
            )
        )
        block_w = int(max(p.width for p in plans))
        chip_w = int(shown.width)
        text_align = "center"
    else:
        lines = _wrap_plans(plans, max_text_width, space_width, _author_line_breaks(text))
        for line in lines:
            width = sum(p.width for p in line) + space_width * (len(line) - 1)
            ascent = max(p.ascent for p in line) + stroke
            descent = max(p.descent for p in line) + stroke
            line_dims.append((width, ascent, descent))
        block_w = int(max(w for w, _, _ in line_dims))
        chip_w = block_w
    block_h = sum(a + d for _, a, d in line_dims) + line_gap * (len(lines) - 1)
    return _StyledLayout(
        resolved=resolved,
        font_size=font_size,
        spacing_px=spacing_px,
        stroke=stroke,
        plans=plans,
        display=display,
        space_width=space_width,
        pad_x=pad_x,
        pad_y=pad_y,
        visible=visible,
        text_align=text_align,
        line_gap=line_gap,
        lines=lines,
        line_dims=line_dims,
        block_w=block_w,
        chip_w=chip_w,
        block_h=block_h,
    )


def _render_styled_caption(
    text: str,
    frame_width: int,
    frame_height: int,
    style: CaptionStyle,
    words: Sequence[TranscriptWord],
    frame_time: float,
    revealed: int | None = None,
) -> CaptionRaster:
    """Render ``text`` via the data-driven template interpreter (schema v10).

    Layout is computed once from the FULL phrase (canvas-size invariant, see
    module docstring); the display mode then selects which planned words are
    drawn at ``frame_time``, the emphasis interpreter styles the active word,
    and entrance/loop math perturbs per-word or whole-image geometry.

    Paint order, bottom to top: the line's chip (with its glass edge), the
    active-word chips, the shadow, the glow, the letters. With see-through
    letters (``textOpacity`` < 1, schema v24) the letters are split from their
    outline ring: the shadow is knocked out wherever a letter is, the ring stays
    at full strength outside the letters, and only the letter fill is made
    translucent — so what shows through a letter is the chip or the picture,
    never the caption's own outline or shadow.
    """
    layout = _layout_styled_caption(text, frame_width, frame_height, style, words, frame_time)
    resolved = layout.resolved
    font_size = layout.font_size
    spacing_px = layout.spacing_px
    stroke = layout.stroke
    plans = layout.plans
    space_width = layout.space_width
    pad_x = layout.pad_x
    pad_y = layout.pad_y
    visible = layout.visible
    text_align = layout.text_align
    line_gap = layout.line_gap
    lines = layout.lines
    line_dims = layout.line_dims
    block_w = layout.block_w
    chip_w = layout.chip_w
    block_h = layout.block_h

    # Outer margin: room for scaled emphasis/entrances, wave bob, slide
    # offsets, glow tiles and the shadow so nothing clips at the canvas edge.
    max_scale = max(_POP_SCALE, resolved.highlight_scale)
    margin = int(font_size * (max_scale - 1.0)) + stroke + 2
    if resolved.loop == "wave":
        margin += int(_WAVE_DEPTH * font_size) + 1
    if resolved.entrance == "slide-up":
        margin += int(_SLIDE_FRACTION * font_size) + 1
    if resolved.highlight_animation == "glow":
        margin += int(_GLOW_BLUR_FRACTION * font_size * 3) + 2
    if resolved.shadow_color is not None:
        margin += (
            int(
                (
                    resolved.shadow_blur * 3
                    + max(abs(resolved.shadow_offset_x), abs(resolved.shadow_offset_y))
                )
                * font_size
            )
            + 2
        )

    canvas_w = block_w + 2 * pad_x + 2 * margin
    canvas_h = block_h + 2 * pad_y + 2 * margin

    size = (canvas_w, canvas_h)
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    chip_x = margin + (block_w - chip_w) // 2
    box = (chip_x, margin, chip_x + chip_w + 2 * pad_x - 1, margin + block_h + 2 * pad_y - 1)
    box_radius = int(resolved.box_radius * font_size)
    border_px = (
        _stroke_px(resolved.box_border_width, font_size)
        if resolved.box_border_color is not None
        else 0
    )
    if resolved.box_fill[3] > 0 or border_px > 0:
        # The glass edge is drawn INSIDE the chip (Pillow's outline grows inward),
        # matching the preview's inset ring, so a border never resizes the chip.
        ImageDraw.Draw(image).rounded_rectangle(
            box,
            radius=box_radius,
            fill=resolved.box_fill if resolved.box_fill[3] > 0 else None,
            outline=resolved.box_border_color if border_px > 0 else None,
            width=max(1, border_px),
        )
    backdrop: Image.Image | None = None
    if resolved.box_blur > 0:
        backdrop = Image.new("RGBA", size, (0, 0, 0, 0))
        ImageDraw.Draw(backdrop).rounded_rectangle(
            box, radius=box_radius, fill=(255, 255, 255, 255)
        )

    block_start = min((p.word.start for p in plans if p.word is not None), default=None)
    typed = None if revealed is None else _typed_tokens(text, resolved.text_transform, revealed)

    see_through = resolved.text_opacity < 1.0
    layers = _WordLayers(
        text=Image.new("RGBA", size, (0, 0, 0, 0)),
        chips=Image.new("RGBA", size, (0, 0, 0, 0)),
        glow=Image.new("RGBA", size, (0, 0, 0, 0)),
        glyphs=Image.new("L", size, 0) if see_through else None,
    )
    placed: list[tuple[_TokenPlan, float, float]] = []  # each drawn word, its x and baseline
    y_cursor = float(margin + pad_y)
    for line, (line_width, line_ascent, line_descent) in zip(lines, line_dims, strict=True):
        baseline = y_cursor + line_ascent
        if text_align == "left":
            x_cursor = float(margin + pad_x)
        elif text_align == "right":
            x_cursor = margin + pad_x + block_w - line_width
        else:
            x_cursor = margin + pad_x + (block_w - line_width) / 2
        for plan in (line[i] for i in visual_order([p.reading for p in line])):
            if plan.index in visible and (typed is None or typed[plan.index]):
                # The word keeps the finished word's width, so nothing reflows as it types.
                shown = plan if typed is None else replace(plan, text=typed[plan.index])
                placed.append((shown, x_cursor, baseline))
            x_cursor += plan.width + space_width
        y_cursor += line_ascent + line_descent + line_gap

    def draw_words(target: _WordLayers, look: _ResolvedStyle, ink: _RGBA | None = None) -> None:
        for plan, x, baseline in placed:
            _draw_planned_word(
                target,
                plan if ink is None else replace(plan, fill=ink),
                x,
                baseline,
                look,
                frame_time,
                _word_motion(plan, resolved, frame_time, block_start, font_size),
                spacing_px,
                font_size,
            )

    if stroke > 0 and len(placed) > 1 and not caption_style_is_animated(style):
        # Every word's outline, then every word's letters, as the preview's stroke paints a run.
        # Word by word, an outline wider than the space cut into the word before it. Words that
        # move or fade on their own keep their outline with them.
        draw_words(replace(layers, glyphs=None), resolved, resolved.outline_color)
        draw_words(layers, replace(resolved, outline_width=0.0))
    else:
        draw_words(layers, resolved)

    image.alpha_composite(layers.chips)
    glyph_mask = np.asarray(layers.glyphs, dtype=np.uint8) if layers.glyphs is not None else None
    if resolved.shadow_color is not None:
        shadow = _tint_alpha(layers.text, resolved.shadow_color)
        sigma_px = resolved.shadow_blur * font_size / _CSS_BLUR_RADIUS_PER_SIGMA
        if sigma_px > 0:
            shadow = shadow.filter(ImageFilter.GaussianBlur(radius=sigma_px))
        offset = Image.new("RGBA", size, (0, 0, 0, 0))
        offset.alpha_composite(
            shadow,
            (
                round(resolved.shadow_offset_x * font_size),
                round(resolved.shadow_offset_y * font_size),
            ),
        )
        if glyph_mask is not None:
            offset = _knock_out(offset, glyph_mask)
        image.alpha_composite(offset)
    if glyph_mask is None:
        image.alpha_composite(layers.glow)
        image.alpha_composite(layers.text)
    else:
        ring, letters = _split_letters(layers.text, glyph_mask, resolved.text_opacity)
        image.alpha_composite(ring)
        image.alpha_composite(layers.glow)
        image.alpha_composite(letters)

    def whole_caption_motion(picture: Image.Image) -> Image.Image:
        if resolved.entrance is not None and not resolved.per_word:
            p = _entrance_progress(block_start, resolved.entrance_duration, frame_time)
            if p < 1.0:
                if resolved.entrance in ("fade", "typewriter"):
                    picture = _apply_alpha(picture, p)
                elif resolved.entrance == "slide-up":
                    picture = _apply_alpha(
                        _shift(picture, (1.0 - p) * _SLIDE_FRACTION * font_size), p
                    )
                elif resolved.entrance == "zoom":
                    picture = _apply_alpha(
                        _resize_about_center(picture, _ZOOM_START + (1.0 - _ZOOM_START) * p), p
                    )
                else:  # bounce
                    scale = max(0.01, _ZOOM_START + (1.0 - _ZOOM_START) * _ease_out_back(p))
                    picture = _apply_alpha(_resize_about_center(picture, scale), min(1.0, p * 2.0))
        if resolved.loop == "pulse":
            phase = 2.0 * math.pi * (frame_time / resolved.loop_period)
            picture = _resize_about_center(picture, 1.0 + _PULSE_DEPTH * math.sin(phase))
        return picture

    image = whole_caption_motion(image)
    if backdrop is None:
        return CaptionRaster(np.asarray(image, dtype=np.uint8), margin=margin)
    # The frosted area goes through every whole-caption transform the chip does,
    # so the blur fades, slides and zooms in with the chip it sits behind.
    backdrop = whole_caption_motion(backdrop)
    return CaptionRaster(
        np.asarray(image, dtype=np.uint8),
        np.ascontiguousarray(np.asarray(backdrop, dtype=np.uint8)[:, :, 3]),
        resolved.box_blur * font_size,
        margin=margin,
    )


def _knock_out(layer: Image.Image, glyph_mask: np.ndarray) -> Image.Image:
    """``layer`` with its alpha removed wherever a letter is (see-through, schema v24)."""
    arr = np.asarray(layer, dtype=np.uint8).copy()
    keep = 1.0 - glyph_mask.astype(np.float64) / 255.0
    arr[:, :, 3] = np.round(arr[:, :, 3].astype(np.float64) * keep).astype(np.uint8)
    return Image.fromarray(arr)


def _split_letters(
    text: Image.Image, glyph_mask: np.ndarray, opacity: float
) -> tuple[Image.Image, Image.Image]:
    """Split drawn words into their outline ring and their translucent letter fill.

    ``glyph_mask`` carries each letter's fill coverage at the word's own opacity,
    so inside a letter it equals the drawn alpha: the letter part is the smaller
    of the two (made ``opacity`` translucent) and the ring is everything else —
    the outline outside the letter, at full strength. Summed at ``opacity`` 1
    they are exactly the drawn words.
    """
    arr = np.asarray(text, dtype=np.uint8)
    alpha = arr[:, :, 3]
    letter_alpha = np.minimum(alpha, glyph_mask)
    ring = arr.copy()
    ring[:, :, 3] = alpha - letter_alpha
    letters = arr.copy()
    letters[:, :, 3] = np.round(letter_alpha.astype(np.float64) * opacity).astype(np.uint8)
    return Image.fromarray(ring), Image.fromarray(letters)


@dataclass(frozen=True)
class _WordLayers:
    """The canvases one caption frame's words are drawn into, bottom to top.

    ``chips`` holds active-word chips (``background`` emphasis) and ``glow`` the
    ``glow`` emphasis halo, apart from ``text`` (letters with their outline) so
    the caption's shadow is cast by the letters alone and painted over the
    chips — CSS's order, which paints a span's background, then its text's
    shadows, then its text. ``glyphs`` is the see-through coverage mask (schema
    v24), present only when the letters are translucent.
    """

    text: Image.Image
    chips: Image.Image
    glow: Image.Image
    glyphs: Image.Image | None


def _draw_planned_word(
    layers: _WordLayers,
    plan: _TokenPlan,
    x: float,
    baseline: float,
    resolved: _ResolvedStyle,
    frame_time: float,
    motion: _WordMotion,
    spacing_px: float,
    font_size: int,
) -> None:
    """Draw one planned word with its state, emphasis and motion applied.

    The word's own opacity — an entrance fade, and the dimming of a word not yet
    spoken — applies to EVERYTHING the word draws: fill, outline, chip, glow and
    underline, as the preview's per-word CSS ``opacity`` does. It used to dim
    only the fill, so an outlined word still to be spoken exported as a solid
    outline around a faint fill while the editor showed the whole word faint.
    """
    if motion.reveal <= 0.0 or motion.alpha <= 0.0:
        return
    token = plan.text
    if motion.reveal < 1.0:
        # ceil of a positive product is >= 1, so at least one char is shown
        # (reveal <= 0 already returned above).
        token = token[: math.ceil(len(token) * motion.reveal)]

    direction = plan.reading.direction
    shaped = direction is not None
    # The word's own box, which a chip and an underline fill however much of it is typed.
    box_left = x
    if direction == "rtl":
        # A word read right to left types itself in from the right end of its box.
        x += plan.width - _token_width(token, plan.font, spacing_px, direction)

    layer = layers.text
    canvas = ImageDraw.Draw(layer)
    baseline += motion.dy
    stroke = _stroke_px(resolved.outline_width, font_size)
    state = (
        _word_state(plan.word, frame_time)
        if plan.word is not None and resolved.highlight_enabled
        else None
    )
    emphasis = resolved.highlight_animation if state == "active" else "none"
    word_alpha = motion.alpha
    if state == "upcoming" and resolved.display == "phrase":
        word_alpha *= _UPCOMING_ALPHA_SCALE

    def fade(color: _RGBA) -> _RGBA:
        return _dim(color, word_alpha) if word_alpha < 1.0 else color

    fill = fade(plan.fill)
    outline = fade(resolved.outline_color) if resolved.outline_color is not None else None
    highlight = fade(resolved.highlight_color)
    glyphs = (
        _GlyphInk(ImageDraw.Draw(layers.glyphs), round(255 * word_alpha))
        if layers.glyphs is not None
        else None
    )

    if emphasis == "color":
        _draw_token_text(
            canvas,
            (x, baseline),
            token,
            plan.font,
            highlight,
            stroke,
            outline,
            spacing_px,
            glyphs,
            direction,
        )
        return
    if emphasis in ("pop", "pulse"):
        if emphasis == "pop":
            scale = resolved.highlight_scale
        else:
            assert plan.word is not None  # state == "active" implies a timed word
            pulse_phase = (frame_time - plan.word.start) / 0.6
            scale = 1.0 + (resolved.highlight_scale - 1.0) * 0.5 * (
                1.0 + math.sin(2.0 * math.pi * pulse_phase)
            )
        # A per-word zoom/bounce entrance compounds with the emphasis, as the
        # preview multiplies the two into one CSS scale.
        scale *= motion.scale
        scaled_font = _load_font(
            plan.font_family,
            max(1, int(plan.size_px * scale)),
            resolved.font_weight,
            plan.italic,
            shaped,
        )
        _draw_scaled_word(
            layer,
            x,
            baseline,
            plan,
            token,
            scaled_font,
            scale,
            highlight,
            stroke,
            outline,
            spacing_px,
            glyphs,
        )
        return
    if emphasis == "karaoke-fill":
        assert plan.word is not None
        span = plan.word.end - plan.word.start
        fraction = (frame_time - plan.word.start) / span if span > 0 else 1.0
        _draw_karaoke_word(
            layer,
            x,
            baseline,
            plan,
            token,
            fill,
            highlight,
            fraction,
            stroke,
            outline,
            spacing_px,
            glyphs,
        )
        return
    if emphasis == "background":
        chip_pad = _WORD_CHIP_PAD * font_size
        chip_color = resolved.highlight_background or _DEFAULT_HIGHLIGHT_COLOR
        ImageDraw.Draw(layers.chips).rounded_rectangle(
            (
                box_left - chip_pad,
                baseline - plan.ascent - chip_pad,
                box_left + plan.width + chip_pad,
                baseline + plan.descent + chip_pad,
            ),
            radius=int(0.15 * font_size),
            fill=fade(chip_color),
        )
        _draw_token_text(
            canvas,
            (x, baseline),
            token,
            plan.font,
            highlight,
            stroke,
            outline,
            spacing_px,
            glyphs,
            direction,
        )
        return
    if emphasis == "glow":
        _draw_word_glow(
            layers.glow,
            (x, baseline),
            plan,
            highlight,
            _GLOW_BLUR_FRACTION * font_size,
            spacing_px,
        )
        _draw_token_text(
            canvas,
            (x, baseline),
            token,
            plan.font,
            highlight,
            stroke,
            outline,
            spacing_px,
            glyphs,
            direction,
        )
        return
    if emphasis == "underline":
        _draw_token_text(
            canvas,
            (x, baseline),
            token,
            plan.font,
            highlight,
            stroke,
            outline,
            spacing_px,
            glyphs,
            direction,
        )
        thickness = max(2, font_size // 12)
        gap = max(2, font_size // 10)
        bar = (box_left, baseline + gap, box_left + plan.width, baseline + gap + thickness)
        canvas.rectangle(bar, fill=highlight)
        if glyphs is not None:
            # The underline is text decoration: it is see-through with the letters.
            glyphs.draw.rectangle(bar, fill=glyphs.level)
        return

    # No emphasis (or word not active): motion scale still applies (zoom/bounce
    # per-word entrances render through the scaled-word path).
    if abs(motion.scale - 1.0) > 1e-3:
        scaled_font = _load_font(
            plan.font_family,
            max(1, int(plan.size_px * motion.scale)),
            resolved.font_weight,
            plan.italic,
            shaped,
        )
        _draw_scaled_word(
            layer,
            x,
            baseline,
            plan,
            token,
            scaled_font,
            motion.scale,
            fill,
            stroke,
            outline,
            spacing_px,
            glyphs,
        )
        return
    _draw_token_text(
        canvas,
        (x, baseline),
        token,
        plan.font,
        fill,
        stroke,
        outline,
        spacing_px,
        glyphs,
        direction,
    )
