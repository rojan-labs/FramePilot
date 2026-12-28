"""A decoder started partway into a source starts on the frame asked for, and its matte agrees.

A still of the edit starts a decoder at the instant it shows; an export starts one at every cut.
On 59.94 fps footage, from ten seconds in, both began one frame late: the assistant judged each
cut-out against a background a frame ahead of it, and the export showed the wrong frame at every
cut and through the whole of a freeze.

Every source frame here writes its own number in its left half, and every matte frame writes ITS
number into the alpha of the right half, so one picture says which of each it was made from.
"""

from __future__ import annotations

import io
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.media.ffmpeg import find_ffmpeg
from framepilot_engine.render.export_settings import ExportSettings
from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.render.frame_plan import frame_plan_at
from framepilot_engine.render.pipeline import export_video
from framepilot_engine.render.video_reader import ProbedVideoReader, exact_rate, probe_video
from framepilot_engine.timeline.models import Project
from tests import matte_fixtures as fx

pytestmark = pytest.mark.usefixtures("require_ffprobe")

PROJECT_FPS = 30
NTSC_60 = "60000/1001"
#: Far enough in that ffmpeg's two-decimal "59.94" is out by more than MoviePy's seek allowed for.
FIRST_FRAME = 1300
MATTE_FRAMES = 200
SOURCE_FRAMES = FIRST_FRAME + MATTE_FRAMES
CLIP_FRAMES = 6
CLIP_SECONDS = CLIP_FRAMES / PROJECT_FPS
#: Clips start this far apart, a frame longer than they last: a clip's length is its source
#: seconds, which float noise can carry a hair past its end and so under the next one's cut-out.
STRIDE = CLIP_FRAMES + 1
CLIP_STARTS = tuple(index * STRIDE for index in range(3))

_BITS = 11
_BAR = 8
_HALF = _BITS * _BAR
_HEIGHT = 32


def _rate(text: str) -> float:
    numerator, _, denominator = text.partition("/")
    return int(numerator) / int(denominator or 1)


def _numbered(frame: int) -> np.ndarray:
    """``frame`` in binary, one black or white bar a bit."""
    bits = [255 if frame >> bit & 1 else 0 for bit in range(_BITS)]
    return np.tile(np.repeat(np.asarray(bits, dtype=np.uint8), _BAR), (_HEIGHT, 1))


def _read_number(bars: np.ndarray) -> int:
    middles = bars[_HEIGHT // 2, _BAR // 2 :: _BAR]
    return sum(1 << bit for bit, value in enumerate(middles) if value > 127)


def _shown(pixels: np.ndarray) -> tuple[int, int]:
    """``(picture frame, matte frame)`` a composited frame was made from."""
    green = pixels[..., 1]
    return _read_number(green[:, :_HALF]), _read_number(green[:, _HALF:])


def _write_source(path: Path, rate: str) -> None:
    white = np.full((_HEIGHT, _HALF), 255, dtype=np.uint8)
    frames = [np.hstack([_numbered(k), white]).tobytes() for k in range(SOURCE_FRAMES)]
    size = f"{2 * _HALF}x{_HEIGHT}"
    subprocess.run(
        [
            *(find_ffmpeg(), "-v", "error", "-y"),
            *("-f", "rawvideo", "-pix_fmt", "gray", "-s", size, "-r", rate, "-i", "-"),
            *("-c:v", "libx264", "-g", "60", "-bf", "2", "-pix_fmt", "yuv420p", str(path)),
        ],
        input=b"".join(frames),
        check=True,
        capture_output=True,
    )


def _write_matte(root: Path, rate: str) -> dict[str, Any]:
    opaque = np.full((_HEIGHT, _HALF), 255, dtype=np.uint8)
    numerator, _, denominator = rate.partition("/")
    step = int(denominator or 1)
    held = range(FIRST_FRAME, FIRST_FRAME + MATTE_FRAMES)
    return fx.write_artifact(
        root,
        pts=[frame * step for frame in held],
        time_base=(1, int(numerator)),
        first_frame=FIRST_FRAME,
        mattes=[np.hstack([opaque, _numbered(frame)]) for frame in held],
        foregrounds=[np.zeros((_HEIGHT, 2 * _HALF, 3), dtype=np.uint8)] * MATTE_FRAMES,
    )


def _project(artifact: dict[str, Any], source: str, rate: float) -> Project:
    """A clip at normal speed, a speed ramp and a freeze, one after another, each cut out."""
    size = {"width": 2 * _HALF, "height": _HEIGHT}
    ramp = [
        {"id": "p0", "sourceTime": 0.0, "rate": 2.0},
        {"id": "p1", "sourceTime": 2 * CLIP_SECONDS, "rate": 2.0},
    ]
    shots: list[dict[str, Any]] = [
        {"sourceEnd": CLIP_SECONDS},
        {"sourceEnd": 2 * CLIP_SECONDS, "speedRamp": ramp},
        {"sourceEnd": CLIP_SECONDS, "speed": 0.0},
    ]
    clips = []
    for index, shot in enumerate(shots):
        source_start = (FIRST_FRAME + 10 + 45 * index) / rate
        clips.append(
            {
                "id": f"c{index}",
                "assetId": "a",
                "trackId": "v",
                "start": CLIP_STARTS[index] / PROJECT_FPS,
                "end": (CLIP_STARTS[index] + CLIP_FRAMES) / PROJECT_FPS,
                "masks": [fx.matte_mask(f"m{index}", artifact, decontaminate=False)],
                **shot,
                "sourceStart": source_start,
                "sourceEnd": source_start + shot["sourceEnd"],
            }
        )
    return Project.model_validate(
        {
            "id": "p",
            "name": "p",
            "fps": PROJECT_FPS,
            "resolution": size,
            "assets": [{"id": "a", "path": source, "kind": "video", "media": size}],
            "timeline": {"tracks": [{"id": "v", "type": "video", "clips": clips}]},
        }
    )


def _exported(path: str) -> list[tuple[int, int]]:
    raw = subprocess.run(
        [
            *(find_ffmpeg(), "-v", "error", "-i", path, "-fps_mode", "passthrough"),
            *("-f", "rawvideo", "-pix_fmt", "rgb24", "-"),
        ],
        check=True,
        capture_output=True,
    ).stdout
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, _HEIGHT, 2 * _HALF, 3)
    return [_shown(frame) for frame in frames]


@pytest.mark.parametrize("source", ["film.mp4", "film.mkv"])
@pytest.mark.parametrize("rate_text", [NTSC_60, "30"])
def test_a_still_and_the_export_show_one_frame_and_its_own_matte(
    tmp_project_dir: Path, rate_text: str, source: str
) -> None:
    """On an exact clock (MP4) and on one that rounds every frame to a millisecond (Matroska)."""
    rate = _rate(rate_text)
    _write_source(tmp_project_dir / source, rate_text)
    project = _project(_write_matte(tmp_project_dir, rate_text), source, rate)

    wanted = {}
    for k in (start + offset for start in CLIP_STARTS for offset in range(CLIP_FRAMES)):
        # What the preview draws (`frame-plan.ts` mirrors this plan).
        plan = frame_plan_at(project, k / PROJECT_FPS, source_fps={"a": rate})
        layer = plan.layers[0].source
        assert layer is not None and layer.frame is not None
        wanted[k] = (layer.frame, layer.frame)
    assert len(set(wanted.values())) == 2 * CLIP_FRAMES + 1, "two moving clips and a freeze"

    job = export_video(
        project, base_dir=tmp_project_dir, settings=ExportSettings(resolution="source")
    )
    assert job.state == "completed", job.error
    assert job.output_path is not None
    exported = _exported(job.output_path)
    assert {k: exported[k] for k in wanted} == wanted

    # Last instant first: each look seeks, as an assistant's do, rather than reading forward.
    for k in reversed(wanted):
        still = grab_frame(project, tmp_project_dir, k / PROJECT_FPS, image_format="png")
        pixels = np.asarray(Image.open(io.BytesIO(still.data)).convert("RGB"))
        assert _shown(pixels) == wanted[k], f"still of frame {k}"


@pytest.mark.parametrize("threads", [None, 2])
@pytest.mark.parametrize("source", ["film.mp4", "film.mkv"])
def test_the_frames_after_a_seek_follow_on(
    tmp_path: Path, source: str, threads: int | None
) -> None:
    """The late start was hidden by a repeat: the wrong frame, twice, then the right ones."""
    path = tmp_path / source
    _write_source(path, NTSC_60)
    rate = _rate(NTSC_60)
    for first in (1, 149, 750, 1301, SOURCE_FRAMES - 4):
        reader = ProbedVideoReader(str(path), probe_video(path), decoder_threads=threads)
        try:
            frames = [reader.get_frame(k / rate) for k in range(first, first + 4)]
        finally:
            reader.close()
        assert [_read_number(f[:, :_HALF, 1]) for f in frames] == list(range(first, first + 4))


@pytest.mark.parametrize(
    ("printed", "meant"),
    [
        (59.94, 60_000 / 1001),
        (119.88, 120_000 / 1001),
        (47.95, 48_000 / 1001),
        (24_000 / 1001, 24_000 / 1001),
        (60.0, 60.0),
        (1.0, 1.0),
        (12.5, 12.5),
        (59.97, 59.97),
    ],
)
def test_a_printed_rate_is_read_as_the_rate_it_rounds(printed: float, meant: float) -> None:
    assert exact_rate(printed) == pytest.approx(meant, abs=1e-12)
