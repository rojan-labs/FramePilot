"""A crop cut to the frame's shape reaches all four edges of the export.

A crop keeps whole source pixels, so its shape is off by up to one of them, and fitting that to
the frame used to leave a black line down the sides that the preview, which works in fractions,
never showed.
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.render.compiler import picture_placement_at
from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.render.frame_plan import shape_to_fill
from framepilot_engine.timeline.models import SCHEMA_VERSION, Clip, Project

HD = (1920, 1080)
WHITE = 255


def _clip(**extra: Any) -> dict[str, Any]:
    return {
        "id": "c1",
        "assetId": "a1",
        "trackId": "v",
        "start": 0.0,
        "end": 2.0,
        "sourceStart": 0.0,
        "sourceEnd": 2.0,
        "effects": [],
        "keyframes": [],
        **extra,
    }


def _project(clip: dict[str, Any]) -> Project:
    return Project.model_validate(
        {
            "id": "p",
            "name": "p",
            "version": SCHEMA_VERSION,
            "fps": 24,
            "resolution": {"width": HD[0], "height": HD[1]},
            "assets": [{"id": "a1", "path": "white.png", "kind": "image"}],
            "timeline": {"tracks": [{"id": "v", "type": "video", "clips": [clip]}]},
        }
    )


@pytest.mark.parametrize("fraction", [0.333, 0.57, 0.61, 0.7, 0.82, 0.9, 0.92])
def test_a_crop_of_the_frames_shape_is_placed_over_the_whole_frame(fraction: float) -> None:
    size = tuple(int((0.05 + fraction) * side) - int(0.05 * side) for side in HD)
    placed = picture_placement_at(Clip.model_validate(_clip()), 0.0, (size[0], size[1]), HD, None)
    assert (placed.width, placed.height, placed.x, placed.y) == (*HD, 0, 0)


def test_a_real_bar_stays() -> None:
    assert shape_to_fill((1440, 1080), HD) == (1440, 1080)
    assert shape_to_fill(HD, HD) == HD


@pytest.mark.parametrize("zoom", [None, 1.0001])
def test_the_exported_picture_has_no_black_line_at_its_edges(
    tmp_path: Path, zoom: float | None
) -> None:
    Image.new("RGB", HD, (WHITE, WHITE, WHITE)).save(tmp_path / "white.png")
    zoomed = [{"id": "k", "time": 0, "property": "scale", "value": zoom}] if zoom else []
    crop = {"x": 0.25, "y": 0.43, "width": 0.57, "height": 0.57}
    grabbed = grab_frame(
        _project(_clip(crop=crop, keyframes=zoomed)),
        tmp_path,
        0.5,
        image_format="png",
        lossless=True,
    )
    frame = np.asarray(Image.open(io.BytesIO(grabbed.data)).convert("RGB"))
    edges = (frame[0], frame[-1], frame[:, 0], frame[:, -1])
    assert [int(edge.min()) for edge in edges] == [WHITE] * len(edges)
