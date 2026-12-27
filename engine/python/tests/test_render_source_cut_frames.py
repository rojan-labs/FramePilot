"""A clip cut to a shot of its source shows that shot, first frame to last (PE13).

Source seconds are written at three decimals. A shot that starts on frame 9335 of a 24 fps film
starts at 388.958333 s, its in-point is written 388.958, and the export used to open on frame
9334: one frame of the shot before it, at the cut, where it is easiest to see.

Each source here is three flat-coloured shots, so a frame can only be read as one of them. The
exported file, the still an assistant looks at and the frame plan the preview follows are asked
for the first and last frame of a clip of the middle shot, and must all answer the middle shot.
"""

from __future__ import annotations

import io
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.media.ffmpeg import find_ffmpeg
from framepilot_engine.render.export_settings import ExportSettings
from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.render.frame_plan import frame_plan_at
from framepilot_engine.render.pipeline import export_video
from framepilot_engine.render.video_reader import ProbedVideoReader, probe_video
from framepilot_engine.timeline.models import Project

#: The rates footage is shot at, as ffmpeg spells them.
RATES = ("24000/1001", "24", "25", "30000/1001", "30")

SOURCE_FRAMES = 96
SHOT_FRAMES = 24
#: What plays before and after it: the last shot, so a neighbour on either side is a third colour.
LEAD_FRAMES = 6

_SIZE = (64, 36)
_SHOTS = ("red", "lime", "blue")


def _rate(text: str) -> float:
    numerator, _, denominator = text.partition("/")
    return int(numerator) / int(denominator or 1)


def _written(frame: int, rate: float) -> float:
    return round(frame / rate, 3)


def _middle_shot(rate: float) -> tuple[int, int]:
    """``(first, end)``: starting on a frame whose written time falls short of it, if one does."""
    candidates = range(45, 55)
    first = next((f for f in candidates if _written(f, rate) < f / rate - 1e-6), candidates[0])
    return first, first + SHOT_FRAMES


def _three_shot_source(path: Path, rate: str) -> None:
    shot_first, shot_end = _middle_shot(_rate(rate))
    shots = [(0, shot_first), (shot_first, shot_end), (shot_end, SOURCE_FRAMES)]
    inputs: list[str] = []
    for colour, (first, end) in zip(_SHOTS, shots, strict=True):
        size = f"{_SIZE[0]}x{_SIZE[1]}"
        inputs += ["-f", "lavfi", "-i", f"color=c={colour}:s={size}:r={rate}"]
        inputs[-1] += f",trim=end_frame={end - first}"
    subprocess.run(
        [
            find_ffmpeg(),
            "-y",
            *inputs,
            "-filter_complex",
            "[0:v][1:v][2:v]concat=n=3",
            "-pix_fmt",
            "yuv420p",
            str(path),
        ],
        check=True,
        capture_output=True,
    )


def _project(rate: float, fps: int) -> Project:
    """The middle shot between two pieces of the last one, on a ``fps`` timeline."""
    shot_first, shot_end = _middle_shot(rate)
    lead, end = LEAD_FRAMES / fps, (LEAD_FRAMES + SHOT_FRAMES) / fps

    def clip(name: str, start: float, finish: float, source_first: int) -> dict[str, object]:
        source = _written(source_first, rate)
        return {
            "id": name,
            "assetId": "film",
            "trackId": "v",
            "start": start,
            "end": finish,
            "sourceStart": source,
            "sourceEnd": source + finish - start,
        }

    media = {"width": _SIZE[0], "height": _SIZE[1]}
    return Project.model_validate(
        {
            "id": "cutframes",
            "name": "Source cuts",
            "fps": fps,
            "resolution": media,
            "assets": [
                {
                    "id": "film",
                    "path": "film.mp4",
                    "kind": "video",
                    "durationSeconds": SOURCE_FRAMES / rate,
                    "media": media,
                }
            ],
            "timeline": {
                "tracks": [
                    {
                        "id": "v",
                        "type": "video",
                        "clips": [
                            clip("lead", 0.0, lead, shot_end),
                            clip("shot", lead, end, shot_first),
                            clip("after", end, end + lead, shot_end),
                        ],
                    }
                ]
            },
        }
    )


def _shot_shown(pixels: np.ndarray) -> str:
    mean = pixels.reshape(-1, 3).mean(axis=0)
    return _SHOTS[int(np.argmax(mean))]


def _shots_exported(path: str) -> list[str]:
    """Which shot every frame of the exported file shows, in file order."""
    raw = subprocess.run(
        [
            find_ffmpeg(),
            "-loglevel",
            "error",
            "-i",
            path,
            "-vf",
            "scale=8:4",
            "-fps_mode",
            "passthrough",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        check=True,
        capture_output=True,
    ).stdout
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 4, 8, 3)
    return [_shot_shown(frame) for frame in frames]


@pytest.mark.usefixtures("require_ffprobe")
@pytest.mark.parametrize("rate_text", RATES)
def test_a_shot_named_at_three_decimals_opens_and_ends_on_itself(
    tmp_project_dir: Path, rate_text: str
) -> None:
    rate = _rate(rate_text)
    _three_shot_source(tmp_project_dir / "film.mp4", rate_text)
    # A project's rate is a whole number: 23.976 footage is cut on a 24 fps timeline.
    fps = round(rate)
    project = _project(rate, fps)
    first, last = LEAD_FRAMES, LEAD_FRAMES + SHOT_FRAMES - 1

    job = export_video(
        project, base_dir=tmp_project_dir, settings=ExportSettings(resolution="source")
    )
    assert job.state == "completed", job.error
    assert job.output_path is not None
    # The whole file: an export used to end a frame early wherever the length in seconds was a
    # float's width under a whole number of frames (25 fps here, and 29.97 footage at 30).
    lead = ["blue"] * LEAD_FRAMES
    assert _shots_exported(job.output_path) == [*lead, *["lime"] * SHOT_FRAMES, *lead]

    shot_first, shot_end = _middle_shot(rate)
    # 24 frames of a 24 fps timeline are a hair under 24 frames of 23.976 footage.
    for frame, shown in ((first, {shot_first}), (last, {shot_end - 2, shot_end - 1})):
        still = grab_frame(project, tmp_project_dir, frame / fps, image_format="png")
        pixels = np.asarray(Image.open(io.BytesIO(still.data)).convert("RGB"))
        assert _shot_shown(pixels) == "lime", f"still of frame {frame}"
        # The preview draws the plan's source frame (`frame-plan.ts` mirrors it).
        plan = frame_plan_at(project, frame / fps, source_fps={"film": rate})
        source = plan.layers[0].source
        assert source is not None and source.frame in shown


@pytest.mark.usefixtures("require_ffprobe")
def test_the_last_millisecond_of_a_file_is_its_last_frame(tmp_path: Path) -> None:
    """There is no next frame to round up to: asking for one used up the reader's fallback."""
    path = tmp_path / "film.mp4"
    _three_shot_source(path, "24")
    reader = ProbedVideoReader(str(path), probe_video(path))
    try:
        assert reader.get_frame_number(SOURCE_FRAMES / 24 - 0.0004) == SOURCE_FRAMES - 1
        assert _shot_shown(reader.get_frame(SOURCE_FRAMES / 24 - 0.0004)) == "blue"
    finally:
        reader.close()
