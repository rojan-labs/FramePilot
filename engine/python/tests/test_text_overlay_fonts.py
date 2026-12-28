"""Titles draw in the family and weight they were given (``render/text_overlay.py``).

The browser preview always did (``overlay-painter.ts`` sets ``ctx.font``); the export and the
desktop monitor drew Pillow's default face regardless, so a title looked plainer everywhere
the editor could not see it being chosen.
"""

from __future__ import annotations

import numpy as np

from framepilot_engine.render.text_overlay import rasterize_text_overlay, text_overlay_layout

W, H = 1080, 1920


def _raster(params: dict[str, object]) -> np.ndarray:
    return rasterize_text_overlay("MOTION", {"fontSizePercent": 11, **params}, W, H)


def test_a_plain_title_is_filled_letters_and_nothing_else() -> None:
    # Every plain title used to carry a black stroke of a twelfth of its size that no one had
    # asked for: a thick border round the word and black bars in the counters of condensed caps.
    for family in ({}, {"fontFamily": "Anton"}):
        image = _raster({**family, "color": "#ffe600", "fontSizePercent": 30})
        solid = image[image[..., 3] == 255]
        assert len(solid) > 0
        assert (solid[:, :3] == (255, 230, 0)).all()
        # The rest is the letters' anti-aliased rim (Pillow stores colour x coverage), no ring.
        rim = image[(image[..., 3] > 0) & (image[..., 3] < 255)]
        assert len(rim) < len(solid) * 0.1


def test_a_plain_title_keeps_its_box_and_its_ink_centred_in_it() -> None:
    # The room the stroke took stays: a chip, the line pitch and the fitted size
    # (`title_metrics`, `overlay-fit.ts`) are what they were when a project was made.
    image = _raster({"fontFamily": "Anton"})
    room = 3 * (int(H * 11 / 100) // 12)
    rows = np.flatnonzero(image[..., 3].any(axis=1))
    columns = np.flatnonzero(image[..., 3].any(axis=0))
    assert int(rows[0]) == room and image.shape[0] - 1 - int(rows[-1]) == room
    # Sideways the box holds the word's advance, so a side bearing may add to the room.
    assert int(columns[0]) >= room and image.shape[1] - 1 - int(columns[-1]) >= room


def test_a_condensed_family_renders_narrower_than_the_default_face() -> None:
    default = _raster({})
    anton = _raster({"fontFamily": "Anton"})
    assert anton.shape[1] < default.shape[1]
    assert not np.array_equal(anton.shape, default.shape)


def test_weight_changes_a_variable_family() -> None:
    light = _raster({"fontFamily": "Montserrat", "fontWeight": 300})
    black = _raster({"fontFamily": "Montserrat", "fontWeight": 900})
    assert black.shape[1] > light.shape[1]


def test_no_family_keeps_the_default_face_exactly() -> None:
    # Projects that never chose a family must render byte-identically.
    assert np.array_equal(
        _raster({}), rasterize_text_overlay("MOTION", {"fontSizePercent": 11}, W, H)
    )
    layout = text_overlay_layout({"fontSizePercent": 11}, W, H)
    assert layout.font_family is None


def test_an_unknown_family_falls_back_instead_of_failing_the_render() -> None:
    fallback = _raster({"fontFamily": "Definitely Not A Font"})
    assert fallback.shape[0] > 0 and fallback.shape[1] > 0


def test_weight_is_clamped_and_defaults_to_the_editors_bold() -> None:
    assert text_overlay_layout({"fontFamily": "Inter"}, W, H).font_weight == 700
    assert text_overlay_layout({"fontFamily": "Inter", "fontWeight": 5000}, W, H).font_weight == 900
