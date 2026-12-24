"""A transition's under-layer keeps its shot's own speed and opacity past the cut (#161).

The oracle is the shot itself, uncut: whatever the outgoing clip would have drawn had it run on
is what the not-yet-revealed side of a wipe must show. The source brightens with time, so a
wrong source second is a wrong grey.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from framepilot_engine.media.assets import index_assets
from framepilot_engine.render.compiler import compile_timeline
from framepilot_engine.render.presets import frame_target
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.timeline.models import Project

_TARGET = frame_target(320, 180, 30)
_CUT = 1.0
#: Late in the half-second ramp, where the shot's speed has moved it furthest from 1x.
_AT = 1.3
_FADE = [
    {"id": "o0", "time": 0.0, "property": "opacity", "value": 1.0},
    {"id": "o1", "time": 0.8, "property": "opacity", "value": 0.4},
]


@pytest.fixture
def media_root(tmp_project_dir: Path, ffmpeg_bin: str) -> Path:
    graph = "color=c=black:s=160x90:r=30:d=6,geq=lum='16+36*T':cb=128:cr=128"
    for name, source in (("shot.mp4", graph), ("next.mp4", "color=c=blue:s=160x90:r=30:d=6")):
        subprocess.run(
            [ffmpeg_bin, "-y", "-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p", name],
            check=True,
            capture_output=True,
            cwd=tmp_project_dir,
        )
    return tmp_project_dir


def _clip(clip_id: str, asset: str, start: float, end: float, **extra: Any) -> dict[str, Any]:
    return {
        "id": clip_id,
        "assetId": asset,
        "trackId": "v",
        "start": start,
        "end": end,
        "effects": [],
        "keyframes": [],
        **extra,
    }


def _frame(clips: list[dict[str, Any]], root: Path, at: float) -> np.ndarray:
    project = Project.model_validate(
        {
            "id": "p",
            "name": "retimed",
            "fps": 30,
            "resolution": {"width": 320, "height": 180},
            "assets": [
                {"id": "shot", "path": "shot.mp4", "kind": "video"},
                {"id": "next", "path": "next.mp4", "kind": "video"},
            ],
            "timeline": {"tracks": [{"id": "v", "type": "video", "clips": clips}]},
        }
    )
    index = index_assets([a.model_dump(by_alias=True) for a in project.assets], root)
    composite = compile_timeline(project, index, _TARGET)
    try:
        return np.asarray(composite.get_frame(at)).astype(np.int16)
    finally:
        close_clip_tree(composite)


def _ramp(rate: float, seconds: float) -> list[dict[str, Any]]:
    return [
        {"id": "p0", "sourceTime": 0.0, "rate": rate, "easing": "linear"},
        {"id": "p1", "sourceTime": seconds * rate, "rate": rate, "easing": "linear"},
    ]


@pytest.mark.usefixtures("require_ffprobe")
@pytest.mark.parametrize(
    ("cut", "uncut"),
    [
        pytest.param(
            {"sourceStart": 2.0, "sourceEnd": 2.5, "speed": 0.5},
            {"sourceStart": 2.0, "sourceEnd": 3.0, "speed": 0.5},
            id="slow",
        ),
        pytest.param(
            {"sourceStart": 1.0, "sourceEnd": 3.0, "speedRamp": _ramp(2.0, 1.0)},
            {"sourceStart": 1.0, "sourceEnd": 5.0, "speedRamp": _ramp(2.0, 2.0)},
            id="ramp",
        ),
        pytest.param(
            {"sourceStart": 3.0, "sourceEnd": 4.0, "speed": -1.0},
            {"sourceStart": 2.0, "sourceEnd": 4.0, "speed": -1.0},
            id="reversed",
        ),
        pytest.param(
            {"sourceStart": 3.0, "sourceEnd": 4.0, "speed": 0.0},
            {"sourceStart": 3.0, "sourceEnd": 5.0, "speed": 0.0},
            id="frozen",
        ),
        pytest.param(
            {"sourceStart": 1.0, "sourceEnd": 2.0, "keyframes": _FADE},
            {"sourceStart": 1.0, "sourceEnd": 3.0, "keyframes": _FADE},
            id="faded",
        ),
    ],
)
def test_the_shot_under_a_wipe_is_the_shot_uncut(
    cut: dict[str, Any], uncut: dict[str, Any], media_root: Path
) -> None:
    transition = {
        "id": "b__transition",
        "type": "transition",
        "params": {"kind": "wipe-left", "durationSeconds": 0.5, "fromClipId": "a"},
        "keyframes": [],
    }
    wiped = _frame(
        [
            _clip("a", "shot", 0.0, _CUT, **cut),
            _clip("b", "next", _CUT, 2.0, sourceStart=0.0, sourceEnd=1.0, effects=[transition]),
        ],
        media_root,
        _AT,
    )
    expected = _frame([_clip("a", "shot", 0.0, 2.0, **uncut)], media_root, _AT)
    # The incoming shot is blue, so a grey column is one the wipe has not reached.
    grey = np.ptp(wiped, axis=2).max(axis=0) <= 3
    assert grey.sum() > 20, "the wipe has left some of the outgoing shot on screen"
    assert np.abs(wiped[:, grey] - expected[:, grey]).max() <= 1
