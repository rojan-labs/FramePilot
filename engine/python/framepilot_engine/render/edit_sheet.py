"""The cut on ONE labelled image: moments of the edit, tiled (``get_frame { shots }``).

WHY this exists: an editor watches the cut before handing it over, and the agent could not
afford to. A timeline look was one frame per call, so two real runs (2026-12-24) delivered cuts
they said they had not watched through, with a smeared shot and cropped heads in them. One sheet
shows a short cut in one call and one image.

WHY each tile is the single look, shrunk: it is composited by the same windowed path as
:func:`frame_grab.grab_frame`, at that look's own size, captions burned in. A tile drawn any
other way could disagree with the close look the model takes next.

WHY it keeps its own composites: each shot is its own set of ffmpeg readers. The sheet's cache
holds at most :data:`_KEPT_COMPOSITES` of them and closes the rest as it goes, every build and
read takes a slot of the process-wide heavy gate, and nothing outlives the call.

Which moments to show is the caller's business (``packages/ai-sdk/src/edit-sheet.ts``).
"""

from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

from framepilot_engine.render.compiler import timeline_duration
from framepilot_engine.render.composition_cache import (
    HEAVY_BUILD_GATE,
    MAX_CONCURRENT_HEAVY_BUILDS,
    CompositionCache,
)
from framepilot_engine.render.frame_grab import (
    DEFAULT_MAX_DIMENSION,
    MAX_ALLOWED_DIMENSION,
    FrameGrabError,
    render_edit_pixels,
)
from framepilot_engine.render.source_sheet import (
    SheetCell,
    draw_sheet,
    grid_shape,
    sheet_format,
    sheet_grid,
)
from framepilot_engine.timeline.models import Project

if TYPE_CHECKING:
    from PIL import ImageFont

_log = logging.getLogger(__name__)

#: Most moments one sheet shows (TS ``EDIT_SHEET_MAX_TILES``).
MAX_EDIT_SHEET_TILES = 12
#: Longest edge of the sheet when the caller names none: the ceiling. Unlike a sheet of
#: sources, these tiles carry captions and titles that have to be read.
DEFAULT_EDIT_SHEET_MAX_DIMENSION = MAX_ALLOWED_DIMENSION
#: Composites kept between tiles, so moments of one shot share a build.
_KEPT_COMPOSITES = 2


@dataclass(frozen=True)
class EditSheetTile:
    """One tile, numbered as the image labels it, and the time it shows after clamping."""

    index: int
    seconds: float
    #: Why this tile has no picture, when it has none.
    error: str | None = None


@dataclass(frozen=True)
class EditSheet:
    """The encoded sheet and its tiles, in reading order (left to right, top to bottom)."""

    data: bytes
    media_type: str
    width: int
    height: int
    columns: int
    rows: int
    duration_seconds: float
    tiles: tuple[EditSheetTile, ...]


def _tile_label(
    index: int,
    seconds: float,
    _font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    _width: int,
) -> str:
    """``"7  12.40s"``: short enough for the narrowest tile, so nothing is ever cut from it."""
    return f"{index}  {seconds:.2f}s"


def grab_edit_sheet(
    project: Project,
    base_dir: Path,
    times: list[float],
    *,
    max_dimension: int = DEFAULT_EDIT_SHEET_MAX_DIMENSION,
    image_format: str = "jpeg",
    burn_captions: bool = True,
) -> EditSheet:
    """Composite the edit at each of ``times`` and tile the frames into one labelled image.

    :param project: The project to look through.
    :param base_dir: The project directory; assets are sandbox-resolved against it.
    :param times: 1..:data:`MAX_EDIT_SHEET_TILES` timeline times, in the order the tiles are
        numbered. Each is clamped into the timeline, as a single look is.
    :param max_dimension: Longest edge of the whole sheet, clamped to
        :data:`MAX_ALLOWED_DIMENSION`.
    :param image_format: ``"jpeg"`` or ``"png"``.
    :param burn_captions: Draw caption text, as a single look does.
    :raises FrameGrabError: For no times, too many, an empty timeline, an unsupported format,
        or when no tile could be rendered at all. A tile that fails on its own is drawn as a
        labelled error and the rest of the sheet still answers.
    """
    if not times:
        raise FrameGrabError("A sheet of the edit needs at least one time.")
    if len(times) > MAX_EDIT_SHEET_TILES:
        raise FrameGrabError(
            f"A sheet of the edit shows at most {MAX_EDIT_SHEET_TILES} moments; got {len(times)}. "
            "Split them across calls."
        )
    fmt = sheet_format(image_format)
    duration = timeline_duration(project.timeline)
    if duration <= 0:
        raise FrameGrabError("The timeline is empty — there is no frame to render.")
    aspect = project.resolution.width / project.resolution.height
    columns, rows = grid_shape(len(times))
    # A tile is never drawn larger than its composite, so a sheet of a few moments is no larger
    # than they need: past that its pixels, which the model pays for, would be background.
    needed = (columns if aspect >= 1 else rows) * DEFAULT_MAX_DIMENSION
    grid = sheet_grid(len(times), min(max_dimension, needed), aspect)

    started = time.monotonic()
    cache = CompositionCache(_KEPT_COMPOSITES, name="edit sheet", build_gate=HEAVY_BUILD_GATE)

    def render(at: float) -> tuple[Any | None, float, str | None]:
        try:
            pixels, shown = render_edit_pixels(
                project, base_dir, at, burn_captions=burn_captions, window_cache=cache
            )
        except FrameGrabError as exc:
            return None, at, str(exc)
        return pixels, shown, None

    try:
        # As many workers as the gate has slots: more would only queue, holding composites.
        with ThreadPoolExecutor(max_workers=MAX_CONCURRENT_HEAVY_BUILDS) as pool:
            rendered = list(pool.map(render, times))
    finally:
        cache.clear()

    cells: list[SheetCell] = []
    tiles: list[EditSheetTile] = []
    for index, (pixels, seconds, error) in enumerate(rendered, start=1):
        if error is not None:
            _log.warning("edit sheet: tile %d at %.3fs failed: %s", index, seconds, error)
        cells.append((pixels, partial(_tile_label, index, seconds)))
        tiles.append(EditSheetTile(index=index, seconds=round(seconds, 3), error=error))
    if all(tile.error is not None for tile in tiles):
        raise FrameGrabError(f"No moment on the sheet could be rendered: {tiles[0].error}")

    data, media_type = draw_sheet(grid, cells, fmt)
    _log.info(
        "ACT edit sheet: %d moments grid=%dx%d size=%dx%d bytes=%d failed=%d in %.2fs",
        len(tiles),
        grid.columns,
        grid.rows,
        grid.width,
        grid.height,
        len(data),
        sum(tile.error is not None for tile in tiles),
        time.monotonic() - started,
    )
    return EditSheet(
        data=data,
        media_type=media_type,
        width=grid.width,
        height=grid.height,
        columns=grid.columns,
        rows=grid.rows,
        duration_seconds=duration,
        tiles=tuple(tiles),
    )
