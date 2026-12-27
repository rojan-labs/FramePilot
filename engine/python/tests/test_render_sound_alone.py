"""Rendered proof that footage on an audio track is heard and not seen (ADR 0216)."""

from __future__ import annotations

import io
import json
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.render.pipeline import RenderOptions, RenderState, render
from framepilot_engine.timeline.models import Project

pytestmark = pytest.mark.usefixtures("require_ffprobe")

#: Written by editor-core's `separate-sound.test.ts`: Ana's line, then Ben's half a second early.
J_CUT = Path(__file__).parents[3] / "tests" / "fixtures" / "sound-alone" / "j-cut.json"

SECONDS = 4.0
RATE = 8000
FILM_HZ = 440
NATURE_HZ = 1200


def _footage(ffmpeg: str, out: Path, *, colour: str, hertz: int | None) -> None:
    args = [ffmpeg, "-y", "-f", "lavfi", "-i", f"color=c={colour}:s=160x120:r=30:d={SECONDS}"]
    if hertz is not None:
        args += ["-f", "lavfi", "-i", f"sine=frequency={hertz}:duration={SECONDS}"]
    subprocess.run([*args, "-pix_fmt", "yuv420p", str(out)], check=True, capture_output=True)


@pytest.fixture
def media(ffmpeg_bin: str, tmp_project_dir: Path) -> Path:
    _footage(ffmpeg_bin, tmp_project_dir / "film.mp4", colour="red", hertz=FILM_HZ)
    _footage(ffmpeg_bin, tmp_project_dir / "nature.mp4", colour="blue", hertz=NATURE_HZ)
    _footage(ffmpeg_bin, tmp_project_dir / "silent.mp4", colour="green", hertz=None)
    return tmp_project_dir


def _clip(clip_id: str, asset_id: str, track_id: str, start: float, *, muted: bool = False) -> Any:
    end = SECONDS
    gain = {"id": f"{clip_id}__gain", "type": "audio_gain", "params": {"muted": muted}}
    return {
        "id": clip_id,
        "assetId": asset_id,
        "trackId": track_id,
        "start": start,
        "end": end,
        "sourceStart": start,
        "sourceEnd": end,
        "effects": [gain] if muted else [],
    }


def _project(sound: list[Any], *, picture_muted: bool) -> Project:
    """A red film on the picture track, with ``sound`` on an audio track in front of it."""
    picture = _clip("picture", "film", "v1", 0.0, muted=picture_muted)
    return Project.model_validate(
        {
            "id": "p_sound_alone",
            "name": "Sound alone",
            "fps": 30,
            "resolution": {"width": 160, "height": 120},
            "assets": [
                {"id": name, "path": f"{name}.mp4", "kind": "video"}
                for name in ("film", "nature", "silent")
            ],
            "timeline": {
                "tracks": [
                    {"id": "a1", "type": "audio", "clips": sound},
                    {"id": "v1", "type": "video", "clips": [picture]},
                ]
            },
        }
    )


def _export(project: Project, base: Path) -> Path:
    job = render(project, RenderOptions(output_path="out/export.mp4"), base_dir=base)
    assert job.state == RenderState.COMPLETED, job.error
    assert job.output_path is not None
    return Path(job.output_path)


def _tone(ffmpeg: str, rendered: Path, start: float, hertz: int) -> float:
    """How strong ``hertz`` is in half a second of the export's sound."""
    raw = subprocess.run(
        [
            *(ffmpeg, "-v", "error", "-ss", str(start), "-t", "0.5", "-i", str(rendered)),
            *("-vn", "-f", "f32le", "-ac", "1", "-ar", str(RATE), "pipe:1"),
        ],
        check=True,
        capture_output=True,
    ).stdout
    samples = np.frombuffer(raw, dtype=np.float32)
    assert samples.size > 0, "the export carried no audio at all"
    phase = 2j * np.pi * hertz * np.arange(samples.size) / RATE
    return float(2 * abs(np.mean(samples * np.exp(-phase))))


def _frame(project: Project, base: Path, at: float) -> bytes:
    return grab_frame(project, base, at, image_format="png").data


def test_nature_footage_on_an_audio_track_plays_under_the_picture(
    ffmpeg_bin: str, media: Path
) -> None:
    """The documentary run's call: a shot's sound laid under other footage."""
    without = _project([], picture_muted=True)
    with_sound = _project([_clip("falls", "nature", "a1", 2.0)], picture_muted=True)

    assert _frame(with_sound, media, 3.0) == _frame(without, media, 3.0)

    rendered = _export(with_sound, media)
    before, during = (_tone(ffmpeg_bin, rendered, at, NATURE_HZ) for at in (1.0, 3.0))
    assert during > 0.02
    assert before < during * 0.02


def test_the_film_on_an_audio_track_beside_its_own_picture(ffmpeg_bin: str, media: Path) -> None:
    """The trailer run's call: the film's own sound, played on its own track."""
    without = _project([], picture_muted=True)
    with_sound = _project([_clip("line", "film", "a1", 0.0)], picture_muted=True)

    assert _frame(with_sound, media, 1.0) == _frame(without, media, 1.0)
    assert _tone(ffmpeg_bin, _export(with_sound, media), 1.0, FILM_HZ) > 0.02


def test_silent_footage_on_an_audio_track_adds_nothing(ffmpeg_bin: str, media: Path) -> None:
    project = _project([_clip("quiet", "silent", "a1", 0.0)], picture_muted=False)

    assert _tone(ffmpeg_bin, _export(project, media), 1.0, FILM_HZ) > 0.02


def test_a_j_cut_brings_the_line_in_before_its_picture(
    ffmpeg_bin: str, tmp_project_dir: Path
) -> None:
    _footage(ffmpeg_bin, tmp_project_dir / "ana.mp4", colour="red", hertz=FILM_HZ)
    _footage(ffmpeg_bin, tmp_project_dir / "ben.mp4", colour="blue", hertz=NATURE_HZ)
    project = Project.model_validate(json.loads(J_CUT.read_text(encoding="utf-8")))

    rendered = _export(project, tmp_project_dir)
    ana, ben = (
        [_tone(ffmpeg_bin, rendered, at, hertz) for at in (0.8, 1.5, 2.2)]
        for hertz in (FILM_HZ, NATURE_HZ)
    )
    # Ben is heard from 1.5s, alone, while Ana is still on screen.
    assert ben[1] > 0.02 and ben[2] > 0.02 and ben[0] < ben[1] * 0.05
    assert ana[0] > 0.02 and ana[1] < ana[0] * 0.05

    on_screen = [
        np.asarray(Image.open(io.BytesIO(_frame(project, tmp_project_dir, at))).convert("RGB"))
        for at in (1.75, 2.25)
    ]
    red, blue = (frame.mean(axis=(0, 1)) for frame in on_screen)
    assert red[0] > 200 > blue[0]
    assert blue[2] > 200 > red[2]
