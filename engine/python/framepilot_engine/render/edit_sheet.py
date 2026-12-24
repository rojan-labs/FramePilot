"""The cut on labelled contact sheets: moments of the edit, tiled (``get_frame { shots }``).

WHY this exists: an editor watches the cut before handing it over, and the agent could not
afford to. A timeline look was one frame per call, so two real runs (2026-12-24) delivered cuts
they said they had not watched through, with a smeared shot and cropped heads in them. A sheet
shows twelve moments in one image, and a look is as many sheets as its moments need.

WHY more sheets rather than more tiles: past 4x3 a tile is too small to read a caption in. The
sheets are rendered one after the other, so a longer look takes longer and holds no more memory.

WHY each tile is the single look, shrunk: it is composited by the same windowed path as
:func:`frame_grab.grab_frame`, at that look's own size, captions burned in. A tile drawn any
other way could disagree with the close look the model takes next.

WHY it keeps its own composites: each shot is its own set of ffmpeg readers. The look's cache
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
#: Most sheets one look returns (TS ``EDIT_LOOK_MAX_SHEETS``, which says why three).
MAX_EDIT_SHEETS = 3
#: Longest edge of the sheet when the caller names none: the ceiling. Unlike a sheet of
#: sources, these tiles carry captions and titles that have to be read.
DEFAULT_EDIT_SHEET_MAX_DIMENSION = MAX_ALLOWED_DIMENSION
#: Composites kept between tiles, so moments of one shot share a build.
_KEPT_COMPOSITES = 2


@dataclass(frozen=True)
class EditSheetTile:
    """One tile, numbered as the image labels it, and the time it shows after clamping.

    The numbers run on from one sheet of a look to the next.
    """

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


def grab_edit_sheets(
    project: Project,
    base_dir: Path,
    times: list[float],
    *,
    max_dimension: int = DEFAULT_EDIT_SHEET_MAX_DIMENSION,
    image_format: str = "jpeg",
    burn_captions: bool = True,
) -> tuple[EditSheet, ...]:
    """Composite the edit at each of ``times`` and tile the frames into labelled images.

    :param project: The project to look through.
    :param base_dir: The project directory; assets are sandbox-resolved against it.
    :param times: Timeline times, in the order the tiles are numbered: at least one, and at most
        :data:`MAX_EDIT_SHEETS` sheets of :data:`MAX_EDIT_SHEET_TILES`. Each is clamped into the
        timeline, as a single look is.
    :param max_dimension: Longest edge of each sheet, clamped to :data:`MAX_ALLOWED_DIMENSION`.
    :param image_format: ``"jpeg"`` or ``"png"``.
    :param burn_captions: Draw caption text, as a single look does.
    :returns: The sheets in order, each full before the next begins.
    :raises FrameGrabError: For no times, too many, an empty timeline, an unsupported format,
        or when no tile could be rendered at all. A tile that fails on its own is drawn as a
        labelled error and the rest of the look still answers.
    """
    if not times:
        raise FrameGrabError("A sheet of the edit needs at least one time.")
    if len(times) > MAX_EDIT_SHEETS * MAX_EDIT_SHEET_TILES:
        raise FrameGrabError(
            f"A look through the edit shows at most {MAX_EDIT_SHEETS * MAX_EDIT_SHEET_TILES} "
            f"moments; got {len(times)}. Split them across calls."
        )
    fmt = sheet_format(image_format)
    if timeline_duration(project.timeline) <= 0:
        raise FrameGrabError("The timeline is empty — there is no frame to render.")

    cache = CompositionCache(_KEPT_COMPOSITES, name="edit sheet", build_gate=HEAVY_BUILD_GATE)
    try:
        sheets = tuple(
            _draw_edit_sheet(
                project,
                base_dir,
                times[first : first + MAX_EDIT_SHEET_TILES],
                first_index=first + 1,
                max_dimension=max_dimension,
                fmt=fmt,
                burn_captions=burn_captions,
                cache=cache,
            )
            for first in range(0, len(times), MAX_EDIT_SHEET_TILES)
        )
    finally:
        cache.clear()
    errors = [tile.error for sheet in sheets for tile in sheet.tiles]
    if all(error is not None for error in errors):
        raise FrameGrabError(f"No moment on the sheet could be rendered: {errors[0]}")
    return sheets


def _draw_edit_sheet(
    project: Project,
    base_dir: Path,
    times: list[float],
    *,
    first_index: int,
    max_dimension: int,
    fmt: str,
    burn_captions: bool,
    cache: CompositionCache,
) -> EditSheet:
    """One sheet of a look, its tiles numbered from ``first_index``."""
    aspect = project.resolution.width / project.resolution.height
    columns, rows = grid_shape(len(times))
    # A tile is never drawn larger than its composite, so a sheet of a few moments is no larger
    # than they need: past that its pixels, which the model pays for, would be background.
    needed = (columns if aspect >= 1 else rows) * DEFAULT_MAX_DIMENSION
    grid = sheet_grid(len(times), min(max_dimension, needed), aspect)
    started = time.monotonic()

    def render(at: float) -> tuple[Any | None, float, str | None]:
        try:
            pixels, shown = render_edit_pixels(
                project, base_dir, at, burn_captions=burn_captions, window_cache=cache
            )
        except FrameGrabError as exc:
            return None, at, str(exc)
        return pixels, shown, None

    # As many workers as the gate has slots: more would only queue, holding composites.
    with ThreadPoolExecutor(max_workers=MAX_CONCURRENT_HEAVY_BUILDS) as pool:
        rendered = list(pool.map(render, times))

    cells: list[SheetCell] = []
    tiles: list[EditSheetTile] = []
    for index, (pixels, seconds, error) in enumerate(rendered, start=first_index):
        if error is not None:
            _log.warning("edit sheet: tile %d at %.3fs failed: %s", index, seconds, error)
        cells.append((pixels, partial(_tile_label, index, seconds)))
        tiles.append(EditSheetTile(index=index, seconds=round(seconds, 3), error=error))

    data, media_type = draw_sheet(grid, cells, fmt)
    _log.info(
        "ACT edit sheet: tiles %d-%d grid=%dx%d size=%dx%d bytes=%d failed=%d in %.2fs",
        first_index,
        first_index + len(tiles) - 1,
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
        duration_seconds=timeline_duration(project.timeline),
        tiles=tuple(tiles),
    )
