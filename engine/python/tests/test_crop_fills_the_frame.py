"""A picture covers the frame pixels the frame plan's own geometry gives it, to the nearest one.

The export used to work from whole numbers instead: a crop keeps whole source pixels, so its shape
depends on where it sits, and sizes and positions were cut down to the pixel below. Two crops side
by side came out 959 wide each, with a black line beside both.
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.render.compiler import picture_placement_at
from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.render.frame_plan import exact_picture_size, frame_plan_at, pixel_rect
from framepilot_engine.timeline.models import SCHEMA_VERSION, Clip, Project

HD = (1920, 1080)
UHD = (3840, 2160)
PORTRAIT = (1080, 1920)
WHITE = 255
SECONDS = 2.0

#: Columns by rows.
LAYOUTS = {"halves": (2, 1), "stacked": (1, 2), "thirds": (3, 1), "quarters": (2, 2)}
SOURCE_AND_FRAME = {"hd": (HD, HD), "4k-into-hd": (UHD, HD), "hd-into-portrait": (HD, PORTRAIT)}
#: Where a crop starts in the source: each keeps a different number of whole source pixels.
CROP_ORIGINS = (0.0, 0.0503, 0.1237, 0.2)


class Panel(NamedTuple):
    column: int
    row: int
    clip: dict[str, Any]


def _keys(**tracks: list[tuple[float, float]]) -> list[dict[str, Any]]:
    return [
        {"id": f"{name}{time}", "time": time, "property": name, "value": value}
        for name, points in tracks.items()
        for time, value in points
    ]


def _clip(clip_id: str = "c1", **extra: Any) -> dict[str, Any]:
    return {
        "id": clip_id,
        "assetId": "a1",
        "trackId": f"v-{clip_id}",
        "start": 0.0,
        "end": SECONDS,
        "sourceStart": 0.0,
        "sourceEnd": SECONDS,
        "effects": [],
        "keyframes": [],
        **extra,
    }


def _project(
    clips: list[dict[str, Any]], source: tuple[int, int], frame: tuple[int, int], probed: bool
) -> Project:
    asset: dict[str, Any] = {"id": "a1", "path": "white.png", "kind": "image"}
    if probed:
        asset["media"] = {"width": source[0], "height": source[1]}
    return Project.model_validate(
        {
            "id": "p",
            "name": "p",
            "version": SCHEMA_VERSION,
            "fps": 24,
            "resolution": {"width": frame[0], "height": frame[1]},
            "assets": [asset],
            "timeline": {
                "tracks": [{"id": c["trackId"], "type": "video", "clips": [c]} for c in clips]
            },
        }
    )


def _panels(
    layout: str,
    source: tuple[int, int],
    frame: tuple[int, int],
    slide: float = 0.0,
    digits: int = 4,
) -> list[Panel]:
    """One crop per cell, cut to the cell's shape and moved over it; ``slide`` pixels of travel.

    Crops are rounded to ``digits``, by default as the agent writes them.
    """
    columns, rows = LAYOUTS[layout]
    cell = (frame[0] / columns, frame[1] / rows)
    reach = 0.7 * min(source[0] / cell[0], source[1] / cell[1])
    size = {
        "width": round(cell[0] * reach / source[0], digits),
        "height": round(cell[1] * reach / source[1], digits),
    }
    scale = max(1 / columns, 1 / rows)
    panels = []
    for index in range(columns * rows):
        column, row = index % columns, index // columns
        x = (column + 0.5) * cell[0] - frame[0] / 2
        y = (row + 0.5) * cell[1] - frame[1] / 2
        origin = CROP_ORIGINS[index]
        keyframes = _keys(scale=[(0.0, scale)], x=[(0.0, x), (SECONDS, x + slide)], y=[(0.0, y)])
        crop = {"x": origin, "y": origin, **size}
        panels.append(Panel(column, row, _clip(f"p{index}", crop=crop, keyframes=keyframes)))
    return panels


def _grabbed(project: Project, folder: Path, source: tuple[int, int], time: float) -> np.ndarray:
    Image.new("RGB", source, (WHITE, WHITE, WHITE)).save(folder / "white.png", compress_level=1)
    grabbed = grab_frame(
        project, folder, time, image_format="png", lossless=True, max_dimension=max(HD)
    )
    return np.asarray(Image.open(io.BytesIO(grabbed.data)).convert("RGB"))


@pytest.mark.parametrize("probed", [True, False], ids=["probed", "unprobed"])
@pytest.mark.parametrize("sizes", SOURCE_AND_FRAME)
@pytest.mark.parametrize("layout", LAYOUTS)
def test_panels_leave_no_background_between_or_beside_them(
    tmp_path: Path, layout: str, sizes: str, probed: bool
) -> None:
    source, frame = SOURCE_AND_FRAME[sizes]
    clips = [panel.clip for panel in _panels(layout, source, frame)]
    pixels = _grabbed(_project(clips, source, frame, probed), tmp_path, source, 0.5)
    assert pixels.shape[:2] == (frame[1], frame[0])
    assert int(pixels.min()) == WHITE


@pytest.mark.parametrize("layout", LAYOUTS)
def test_panels_sliding_together_never_come_apart(layout: str) -> None:
    # Exact crops: one rounded narrower than its cell leaves a real sliver as it moves.
    panels = _panels(layout, HD, HD, slide=-37.0, digits=12)
    project = _project([panel.clip for panel in panels], HD, HD, probed=True)
    for step in range(48):
        at = {
            (panel.column, panel.row): _placement(project, panel.clip["id"], step / 24)
            for panel in panels
        }
        for (column, row), spot in at.items():
            if (column + 1, row) in at:
                assert spot.x + spot.width == at[column + 1, row].x
            if (column, row + 1) in at:
                assert spot.y + spot.height == at[column, row + 1].y


def _placement(project: Project, clip_id: str, time: float) -> Any:
    """Where the export puts a clip, given the raster its whole-pixel crop leaves."""
    clip = next(c for t in project.timeline.tracks for c in t.clips if c.id == clip_id)
    media = project.assets[0].media
    display = media.display_size() if media is not None else None
    assert display is not None
    decoded = (int(display[0]), int(display[1]))
    crop = clip.crop
    raster = decoded
    if crop is not None:
        raster = (
            int((crop.x + crop.width) * decoded[0]) - int(crop.x * decoded[0]),
            int((crop.y + crop.height) * decoded[1]) - int(crop.y * decoded[1]),
        )
    return picture_placement_at(
        clip,
        time,
        raster,
        (project.resolution.width, project.resolution.height),
        None,
        picture_size=exact_picture_size(clip, decoded, display),
    )


@pytest.mark.parametrize(
    "extra",
    [
        {},
        {"crop": {"x": 0.11, "y": 0.07, "width": 0.4141, "height": 0.7373}},
        {"keyframes": _keys(scale=[(0.0, 0.3)], x=[(0.0, 611.3)], y=[(0.0, -341.7)])},
        {
            "crop": {"x": 0.31, "y": 0.2, "width": 0.57, "height": 0.57},
            "keyframes": _keys(scale=[(0.0, 1.0), (SECONDS, 1.07)], x=[(0.0, -9.0), (2.0, 14.0)]),
        },
        {"keyframes": _keys(scaleX=[(0.0, 0.71)], scaleY=[(0.0, 1.13)])},
    ],
    ids=["fit", "crop", "picture-in-picture", "moving-crop", "stretch"],
)
@pytest.mark.parametrize("source", [HD, (4096, 2160), (1170, 2532)])
def test_each_edge_is_the_frame_plans_to_the_nearest_pixel(
    source: tuple[int, int], extra: dict[str, Any]
) -> None:
    project = _project([_clip(**extra)], source, HD, probed=True)
    for time in (0.0, 0.7, 1.9):
        plan = frame_plan_at(project, time).layers[0].geometry
        assert plan is not None
        assert plan.left is not None and plan.top is not None
        assert plan.width is not None and plan.height is not None
        spot = _placement(project, "c1", time)
        placed = (spot.x, spot.y, spot.x + spot.width, spot.y + spot.height)
        planned = (plan.left, plan.top, plan.left + plan.width, plan.top + plan.height)
        assert max(abs(a - b) for a, b in zip(placed, planned, strict=True)) <= 0.5 + 1e-6


@pytest.mark.parametrize("fraction", [0.333, 0.57, 0.61, 0.7, 0.82, 0.9, 0.92])
def test_a_crop_of_the_frames_shape_covers_the_whole_frame(fraction: float) -> None:
    crop = {"x": 0.05, "y": 0.05, "width": fraction, "height": fraction}
    placed = _placement(_project([_clip(crop=crop)], HD, HD, probed=True), "c1", 0.0)
    assert (placed.width, placed.height, placed.x, placed.y) == (*HD, 0, 0)


def test_a_slow_zoom_grows_evenly_about_a_still_centre() -> None:
    zoom = _clip(keyframes=_keys(scale=[(0.0, 1.0), (SECONDS, 1.0503)]))
    project = _project([zoom], HD, HD, probed=True)
    for step in range(48):
        spot = _placement(project, "c1", step / 24)
        assert (2 * spot.x + spot.width, 2 * spot.y + spot.height) == HD


def test_edges_meeting_on_a_half_stay_together_through_float_noise() -> None:
    left, right = (
        pixel_rect(0.0, 0.0, 100.5 - 1e-12, 9.0),
        pixel_rect(100.5 + 1e-12, 0.0, 50.0, 9.0),
    )
    assert left.x + left.width == right.x


def test_a_picture_shrunk_to_nothing_still_has_a_pixel() -> None:
    assert pixel_rect(10.2, 10.2, 0.01, 0.0)[2:] == (1, 1)


def test_the_probed_size_gives_the_shape_unless_the_file_is_another_shape() -> None:
    clip = Clip.model_validate(_clip())
    assert exact_picture_size(clip, (74, 160), (1170.0, 2532.0)) == (1170.0, 2532.0)
    assert exact_picture_size(clip, (1920, 1080), (1080.0, 1920.0)) == (1920.0, 1080.0)
    assert exact_picture_size(clip, (1920, 1080), None) == (1920.0, 1080.0)
