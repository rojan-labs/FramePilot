"""Tests for the timeline contact sheet (``render/edit_sheet.py``, ``/render/frame { times }``).

Real generated media through the real compiler, like the source sheet's tests: a tile must be
the export's frame at the time its label states, and a sheet must not hold a compiled
composition per tile.
"""

from __future__ import annotations

import base64
import io
import os
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from framepilot_engine.render import edit_sheet, frame_grab
from framepilot_engine.render.composition_cache import (
    FRAME_WINDOW_CACHE,
    MAX_CONCURRENT_HEAVY_BUILDS,
)
from framepilot_engine.render.edit_sheet import (
    MAX_EDIT_SHEET_TILES,
    MAX_EDIT_SHEETS,
    EditSheet,
    grab_edit_sheets,
)
from framepilot_engine.render.frame_grab import FrameGrabError
from framepilot_engine.timeline.models import Project

#: (ffmpeg colour, dominant channel): shot N shows entry N % 3, so a tile names its shot.
_COLOURS = (("red", 0), ("lime", 1), ("blue", 2))


def _project(shots: int = 3, *, captioned: bool = False) -> Project:
    """``shots`` one-second shots end to end: red, green, blue, red, ..."""
    tracks: list[dict[str, Any]] = [
        {
            "id": "v",
            "type": "video",
            "clips": [
                {
                    "id": f"s{index}",
                    "assetId": f"a{index % 3}",
                    "trackId": "v",
                    "start": float(index),
                    "end": float(index + 1),
                    "sourceStart": 0.0,
                    "sourceEnd": 1.0,
                }
                for index in range(shots)
            ],
        }
    ]
    if captioned:
        tracks.insert(
            0,
            {
                "id": "cap",
                "type": "caption",
                "clips": [
                    {
                        "id": "cue",
                        "assetId": "__caption__",
                        "trackId": "cap",
                        "start": 0.0,
                        "end": 1.0,
                        "sourceStart": 0.0,
                        "sourceEnd": 1.0,
                        "captionCue": {"text": "HELLO THERE", "words": []},
                    }
                ],
            },
        )
    return Project.model_validate(
        {
            "id": "p1",
            "name": "T",
            "fps": 30,
            "resolution": {"width": 640, "height": 360},
            "assets": [
                {
                    "id": f"a{index}",
                    "path": f"{colour}.mp4",
                    "kind": "video",
                    "durationSeconds": 2.0,
                    "media": {"width": 640, "height": 360},
                }
                for index, (colour, _channel) in enumerate(_COLOURS)
            ],
            "timeline": {"tracks": tracks},
        }
    )


@pytest.fixture
def media_dir(media_factory: Callable[..., Path], tmp_project_dir: Path) -> Path:
    for colour, _channel in _COLOURS:
        name = f"{colour}.mp4"
        src = media_factory(name, seconds=2.0, with_audio=False, color=colour, size="640x360")
        (tmp_project_dir / name).write_bytes(src.read_bytes())
    return tmp_project_dir


def _decode(data: bytes) -> Any:
    from PIL import Image

    return Image.open(io.BytesIO(data)).convert("RGB")


def _tile_centres(sheet: Any, count: int) -> list[tuple[int, int]]:
    """A point inside each tile's picture, clear of the label strip under it."""
    cell_w = sheet.width / sheet.columns
    row_h = sheet.height / sheet.rows
    return [
        (int((i % sheet.columns + 0.5) * cell_w), int((i // sheet.columns + 0.4) * row_h))
        for i in range(count)
    ]


def _grab_one(project: Project, base: Path, times: list[float], **options: Any) -> EditSheet:
    """The one sheet a look of up to twelve moments fits on."""
    (sheet,) = grab_edit_sheets(project, base, times, **options)
    return sheet


class TestGrabEditSheets:
    def test_each_tile_is_the_edit_at_its_time_in_the_order_asked(self, media_dir: Path) -> None:
        sheet = _grab_one(_project(), media_dir, [2.5, 0.5, 1.5], image_format="png")
        assert [(tile.index, tile.seconds) for tile in sheet.tiles] == [
            (1, 2.5),
            (2, 0.5),
            (3, 1.5),
        ]
        image = _decode(sheet.data)
        dominant = []
        for centre in _tile_centres(sheet, 3):
            channels = image.getpixel(centre)
            dominant.append(channels.index(max(channels)))
        assert dominant == [2, 0, 1]

    def test_burns_the_captions_in_unless_told_not_to(self, media_dir: Path) -> None:
        project = _project(captioned=True)
        burned = _grab_one(project, media_dir, [0.5], image_format="png")
        plain = _grab_one(project, media_dir, [0.5], image_format="png", burn_captions=False)
        assert burned.data != plain.data

    def test_clamps_a_time_past_the_end_and_reports_the_time_shown(self, media_dir: Path) -> None:
        sheet = _grab_one(_project(), media_dir, [99.0])
        assert sheet.tiles[0].seconds == pytest.approx(3.0 - 1 / 30, abs=1e-3)
        assert sheet.duration_seconds == pytest.approx(3.0)

    def test_honours_max_dimension(self, media_dir: Path) -> None:
        sheet = _grab_one(_project(), media_dir, [0.5, 1.5, 2.5], max_dimension=512)
        assert max(_decode(sheet.data).size) <= 512

    def test_a_sheet_of_one_is_no_larger_than_a_single_look(self, media_dir: Path) -> None:
        sheet = _grab_one(_project(), media_dir, [0.5])
        assert max(_decode(sheet.data).size) <= 512

    def test_a_longer_look_runs_on_to_more_sheets_and_keeps_counting(self, media_dir: Path) -> None:
        times = [index % 3 + 0.5 for index in range(14)]
        first, second = grab_edit_sheets(_project(), media_dir, times, image_format="png")
        assert [tile.index for tile in first.tiles] == list(range(1, 13))
        assert [(tile.index, tile.seconds) for tile in second.tiles] == [(13, 0.5), (14, 1.5)]
        image = _decode(second.data)
        dominant = []
        for centre in _tile_centres(second, 2):
            channels = image.getpixel(centre)
            dominant.append(channels.index(max(channels)))
        assert dominant == [0, 1]

    def test_the_number_printed_on_a_later_sheet_runs_on(self, media_dir: Path) -> None:
        """The same moment, as tile 1 and as tile 13, differs in its label and nowhere else."""
        from PIL import ImageChops

        alone = _grab_one(_project(), media_dir, [0.5], image_format="png")
        *_, last = grab_edit_sheets(_project(), media_dir, [0.5] * 13, image_format="png")
        difference = ImageChops.difference(_decode(alone.data), _decode(last.data)).getbbox()
        assert difference is not None
        assert difference[1] > alone.height * 0.9

    def test_a_sheet_that_all_failed_leaves_the_others(
        self, media_dir: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        real = frame_grab.render_edit_pixels

        def flaky(project: Any, base: Any, at: float, **kwargs: Any) -> Any:
            if at == 1.5:
                raise FrameGrabError("boom")
            return real(project, base, at, **kwargs)

        monkeypatch.setattr(edit_sheet, "render_edit_pixels", flaky)
        first, second = grab_edit_sheets(_project(), media_dir, [0.5] * 12 + [1.5])
        assert all(tile.error is None for tile in first.tiles)
        assert [tile.error for tile in second.tiles] == ["boom"]
        with pytest.raises(FrameGrabError, match="boom"):
            grab_edit_sheets(_project(), media_dir, [1.5])

    @pytest.mark.parametrize("count", [0, MAX_EDIT_SHEETS * MAX_EDIT_SHEET_TILES + 1])
    def test_refuses_no_times_and_more_than_the_cap(self, media_dir: Path, count: int) -> None:
        with pytest.raises(FrameGrabError):
            grab_edit_sheets(_project(), media_dir, [0.5] * count)

    def test_an_empty_timeline_says_so(self, media_dir: Path) -> None:
        with pytest.raises(FrameGrabError, match="timeline is empty"):
            _grab_one(_project(0), media_dir, [0.0])

    def test_one_failed_tile_leaves_the_rest_of_the_sheet(
        self, media_dir: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        real = frame_grab.render_edit_pixels

        def flaky(project: Any, base: Any, at: float, **kwargs: Any) -> Any:
            if at == 1.5:
                raise FrameGrabError("boom")
            return real(project, base, at, **kwargs)

        monkeypatch.setattr(edit_sheet, "render_edit_pixels", flaky)
        sheet = _grab_one(_project(), media_dir, [0.5, 1.5])
        assert [tile.error for tile in sheet.tiles] == [None, "boom"]

    def test_a_long_look_never_holds_a_composition_per_shot(
        self, media_dir: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Live compositions stay near the heavy gate's bound, and none outlives the look."""
        from framepilot_engine.render import composition_cache

        alive = 0
        peak = 0
        lock = threading.Lock()
        real_compile = frame_grab.compile_timeline  # type: ignore[attr-defined]
        real_close = composition_cache.close_clip_tree  # type: ignore[attr-defined]

        def compile_timeline(*args: Any, **kwargs: Any) -> Any:
            nonlocal alive, peak
            with lock:
                alive += 1
                peak = max(peak, alive)
            return real_compile(*args, **kwargs)

        def close_clip_tree(clip: Any) -> int:
            nonlocal alive
            closed: int = real_close(clip)
            with lock:
                alive -= 1
            return closed

        monkeypatch.setattr(frame_grab, "compile_timeline", compile_timeline)
        monkeypatch.setattr(composition_cache, "close_clip_tree", close_clip_tree)
        before = (FRAME_WINDOW_CACHE.hits, FRAME_WINDOW_CACHE.misses)
        sheets = grab_edit_sheets(_project(14), media_dir, [index + 0.5 for index in range(14)])
        assert all(tile.error is None for sheet in sheets for tile in sheet.tiles)
        assert peak <= 2 * MAX_CONCURRENT_HEAVY_BUILDS
        assert alive == 0
        # The shots the model keeps going back to stay cached.
        assert (FRAME_WINDOW_CACHE.hits, FRAME_WINDOW_CACHE.misses) == before


class TestRenderFrameRouteTimes:
    def _post(self, base: Path, **body: Any) -> Any:
        from fastapi.testclient import TestClient

        from framepilot_engine.config import Settings
        from framepilot_engine.service import create_app

        client = TestClient(create_app(Settings(projects_root=base)))
        project = _project().model_dump(by_alias=True, mode="json")
        return client.post("/render/frame", json={"project": project, **body})

    def test_serves_one_sheet_with_its_tiles_in_order(self, media_dir: Path) -> None:
        response = self._post(media_dir, times=[0.5, 2.5], max_dimension=640)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["edit_tiles"] == [
            {"index": 1, "sheet": 1, "time_seconds": 0.5, "error": None},
            {"index": 2, "sheet": 1, "time_seconds": 2.5, "error": None},
        ]
        assert body["more_sheets"] == []
        assert body["duration_seconds"] == pytest.approx(3.0)
        assert body["tiles"] is None
        assert _decode(base64.b64decode(body["base64"])).size == (body["width"], body["height"])

    def test_serves_a_longer_look_as_more_sheets(self, media_dir: Path) -> None:
        response = self._post(media_dir, times=[0.5] * 13, max_dimension=640)
        assert response.status_code == 200, response.text
        body = response.json()
        assert [tile["sheet"] for tile in body["edit_tiles"]] == [1] * 12 + [2]
        assert body["edit_tiles"][12]["index"] == 13
        (second,) = body["more_sheets"]
        assert second["media_type"] == "image/jpeg"
        assert _decode(base64.b64decode(second["base64"])).size == (
            second["width"],
            second["height"],
        )

    @pytest.mark.parametrize(
        "body",
        [
            {"times": []},
            {"times": [0.1] * (MAX_EDIT_SHEETS * MAX_EDIT_SHEET_TILES + 1)},
            {"times": [0.5], "time_seconds": 1.0},
            {"times": [0.5], "sources": [{"asset_id": "a0"}]},
        ],
    )
    def test_refuses_a_bad_list_or_a_second_mode(self, media_dir: Path, body: Any) -> None:
        assert self._post(media_dir, **body).status_code == 422


@pytest.mark.skipif(
    not os.environ.get("FRAMEPILOT_PERF"), reason="measures wall time and RSS; FRAMEPILOT_PERF=1"
)
@pytest.mark.parametrize("shots", [12, 36])
def test_measure_a_look_through_the_cut(
    shots: int, ffmpeg_bin: str, tmp_project_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Wall time and peak RSS (this process and its ffmpeg children) of a look at 1080p."""
    import resource
    import subprocess

    for index in range(3):
        subprocess.run(
            [
                *(ffmpeg_bin, "-y", "-f", "lavfi"),
                *("-i", f"testsrc2=s=1920x1080:r=30:d=40,hue=h={index * 90}"),
                *("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"),
                str(tmp_project_dir / f"{_COLOURS[index][0]}.mp4"),
            ],
            check=True,
            capture_output=True,
        )
    project = _project(shots, captioned=True)
    project.resolution.width, project.resolution.height = 1920, 1080
    for index, clip in enumerate(project.timeline.tracks[1].clips):
        clip.source_start, clip.source_end = float(index), float(index + 1)

    def tree_rss_mb() -> float:
        rows = subprocess.run(
            ["ps", "-axo", "pid=,ppid=,rss="], capture_output=True, text=True, check=True
        ).stdout.split("\n")
        me = os.getpid()
        total = 0
        for row in rows:
            parts = row.split()
            if len(parts) == 3 and me in (int(parts[0]), int(parts[1])):
                total += int(parts[2])
        return total / 1024

    baseline = tree_rss_mb()
    peak = baseline
    done = threading.Event()

    def sample() -> None:
        nonlocal peak
        while not done.wait(0.05):
            peak = max(peak, tree_rss_mb())

    sampler = threading.Thread(target=sample)
    sampler.start()
    started = time.monotonic()
    try:
        sheets = grab_edit_sheets(project, tmp_project_dir, [i + 0.5 for i in range(shots)])
    finally:
        wall = time.monotonic() - started
        done.set()
        sampler.join()
    with capsys.disabled():
        print(
            f"\n{shots} tiles on {[(s.width, s.height) for s in sheets]}: {wall:.1f}s, tree RSS "
            f"{baseline:.0f} -> {peak:.0f} MB, "
            f"max self {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}"
        )
    assert all(tile.error is None for sheet in sheets for tile in sheet.tiles)
