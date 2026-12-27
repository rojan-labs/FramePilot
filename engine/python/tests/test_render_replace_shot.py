"""A replaced shot renders the new footage with the old shot's grade and window (PE11).

The operations are the ones editor-core compiles for this swap: ``replace-shot.test.ts`` holds the
compiler to the same fixture, so what is rendered here is what the tool writes.
"""

from __future__ import annotations

import io
import json
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
from PIL import Image
from pydantic import TypeAdapter

from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.timeline.models import Project
from framepilot_engine.timeline.operations import Operation, apply_operation, invert_operation

_FIXTURE = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "replace-shot.json"
#: The most two 8-bit channels of a colourless pixel may differ after the decode.
_GREY_TOLERANCE = 6


def _halves(ffmpeg_bin: str, path: Path, left: str, right: str, size: tuple[int, int]) -> None:
    """Two seconds of one colour beside another."""
    half = f"s={size[0] // 2}x{size[1]}:r=30:d=2"
    subprocess.run(
        [
            *(ffmpeg_bin, "-y"),
            *("-f", "lavfi", "-i", f"color=c={left}:{half}"),
            *("-f", "lavfi", "-i", f"color=c={right}:{half}"),
            *("-filter_complex", "hstack", "-pix_fmt", "yuv420p", str(path)),
        ],
        check=True,
        capture_output=True,
    )


def _frame(project: Project, base: Path) -> npt.NDArray[np.int16]:
    grabbed = grab_frame(project, base, 0.5, image_format="png", max_dimension=192)
    return np.asarray(Image.open(io.BytesIO(grabbed.data)).convert("RGB")).astype(np.int16)


def test_the_new_footage_carries_the_grade_and_the_window_and_undo_is_exact(
    ffmpeg_bin: str, tmp_path: Path
) -> None:
    _halves(ffmpeg_bin, tmp_path / "old.mp4", "blue", "red", (192, 108))
    _halves(ffmpeg_bin, tmp_path / "new.mp4", "black", "yellow", (108, 192))
    fixture: dict[str, Any] = json.loads(_FIXTURE.read_text(encoding="utf-8"))
    project = Project.model_validate(fixture["project"])
    before = _frame(project, tmp_path)

    timeline = project.timeline
    undo: list[Operation] = []
    for raw in fixture["operations"]:
        operation: Operation = TypeAdapter(Operation).validate_python(raw)
        undo = [*invert_operation(timeline, operation), *undo]
        timeline = apply_operation(timeline, operation)
    after = _frame(project.model_copy(update={"timeline": timeline}), tmp_path)

    # The window: only the yellow half, with neither the black half nor a letterbox bar in sight.
    assert np.min(after) > 100
    assert np.abs(after - before).mean() > 40
    # The grade: yellow drained to grey, as the old shot's red was.
    assert np.max(np.ptp(after, axis=2)) <= _GREY_TOLERANCE

    for operation in undo:
        timeline = apply_operation(timeline, operation)
    assert timeline.tracks == project.timeline.tracks
    np.testing.assert_array_equal(
        _frame(project.model_copy(update={"timeline": timeline}), tmp_path), before
    )
