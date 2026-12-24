"""A transition's under-layer keeps its shot's masks past the cut (#161).

The clip on the other side of the ramp is fully transparent here, so the frame during the ramp is
the under-layer alone. For a mask that is a function of time (a shape, a key, a track, a track
matte) the oracle is the shot itself, uncut: the two frames must be equal. A background removal
is made over a range of frames, its shot and a handle each side, so there the oracle is the frame
number written into the matte: inside the range it must be the picture's own, and past the range
the nearest frame the artifact holds, never an unmasked picture.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from framepilot_engine.media.assets import index_assets
from framepilot_engine.render.compiler import CompileError, compile_timeline
from framepilot_engine.render.mattes import MatteReader, MatteRefusalCode
from framepilot_engine.render.presets import frame_target
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.render.tracks import TRACKS_DIR
from framepilot_engine.timeline.models import Project
from tests import matte_fixtures as fx

pytestmark = pytest.mark.usefixtures("require_ffprobe")

FPS = 30
SOURCE_FRAMES = 60
CUT = 0.5
RAMP = 0.4
#: Three quarters into the ramp: 0.3 s past the cut.
AT = 0.8
HALF = fx.WIDTH // 2


def _grey(index: int) -> int:
    """The picture's grey on source frame ``index``."""
    return 135 + 2 * index


def _alpha(index: int) -> int:
    """The level a matte made for source frame ``index`` is filled with."""
    return 15 + 4 * index


@pytest.fixture
def root(tmp_path: Path) -> Path:
    """``src.mkv``: a green stripe on top (for a key), then the frame number as a grey."""
    frames = []
    for k in range(SOURCE_FRAMES):
        frame = np.full((fx.HEIGHT, fx.WIDTH, 3), _grey(k), dtype=np.uint8)
        frame[:8] = (0, 220, 0)
        frames.append(frame)
    fx.write_source(tmp_path / "src.mkv", frames)
    return tmp_path


def _clip(clip_id: str, start: float, end: float, **extra: Any) -> dict[str, Any]:
    return {
        "id": clip_id,
        "assetId": "a",
        "trackId": "v",
        "start": start,
        "end": end,
        "effects": [],
        "keyframes": [],
        **extra,
    }


def _project(clips: list[dict[str, Any]], *extra_tracks: dict[str, Any]) -> Project:
    size = {"width": fx.WIDTH, "height": fx.HEIGHT}
    return Project.model_validate(
        {
            "id": "p",
            "name": "masked",
            "fps": FPS,
            "resolution": size,
            "assets": [{"id": "a", "path": "src.mkv", "kind": "video", "media": size}],
            "timeline": {
                "tracks": [*extra_tracks, {"id": "v", "type": "video", "clips": clips}],
            },
        }
    )


def _frames(project: Project, root: Path, *times: float) -> list[np.ndarray]:
    index = index_assets([a.model_dump(by_alias=True) for a in project.assets], root)
    composite = compile_timeline(project, index, frame_target(fx.WIDTH, fx.HEIGHT, FPS))
    try:
        return [np.asarray(composite.get_frame(t)).astype(np.int16) for t in times]
    finally:
        close_clip_tree(composite)


def _transparent(clip_id: str, start: float, end: float, role: str, partner: str) -> dict[str, Any]:
    """The clip that carries the ramp, drawn at opacity 0."""
    out = role == "out"
    return _clip(
        clip_id,
        start,
        end,
        sourceStart=0.0,
        sourceEnd=end - start,
        keyframes=[{"id": "hide", "time": 0.0, "property": "opacity", "value": 0.0}],
        effects=[
            {
                "id": f"{clip_id}__{role}",
                "type": "transition_out" if out else "transition",
                "params": {
                    "kind": "wipe-left",
                    "durationSeconds": RAMP,
                    "toClipId" if out else "fromClipId": partner,
                    **({"alignment": "end"} if out else {}),
                },
                "keyframes": [],
            }
        ],
    )


def _carried(shot: dict[str, Any], *extra_tracks: dict[str, Any]) -> Project:
    """``shot`` cut at :data:`CUT`, carried under the next clip's ramp."""
    return _project(
        [_clip("shot", 0.0, CUT, **shot), _transparent("next", CUT, 1.5, "in", "shot")],
        *extra_tracks,
    )


def _moving(prop: str, *points: tuple[float, float]) -> list[dict[str, Any]]:
    return [
        {"id": f"{prop}{i}", "sourceTime": at, "property": prop, "value": value}
        for i, (at, value) in enumerate(points)
    ]


#: A window sliding across the picture over the whole source, so its place names the second.
SLIDING = {
    "kind": "rectangle",
    "id": "slide",
    "cx": 8,
    "cy": 20,
    "width": 14,
    "height": 28,
    "keyframes": _moving("cx", (0.0, 4.0), (2.0, 60.0)),
}
GRADE = {"id": "g", "type": "color_grade", "params": {"exposure": 1.0}}
PLAIN = ({"sourceStart": 0.4, "sourceEnd": 0.9}, {"sourceStart": 0.4, "sourceEnd": 1.9}, 1.5)


def _ramp(rate: float, seconds: float) -> list[dict[str, Any]]:
    return [
        {"id": "p0", "sourceTime": 0.0, "rate": rate, "easing": "linear"},
        {"id": "p1", "sourceTime": seconds * rate, "rate": rate, "easing": "linear"},
    ]


def _track_artifact(root: Path) -> dict[str, str]:
    """A track sliding a mask 1 px a frame over source frames 0-23, the shot's own and 0.3 s on."""
    transforms: list[float] = []
    for index in range(24):
        transforms += [1, 0, index, 0, 1, 0, 0, 0, 1]
    document = {
        "version": 1,
        "method": "position",
        "timeBase": [1, FPS],
        "originPts": 0,
        "firstFrame": 0,
        "pts": list(range(24)),
        "transforms": transforms,
        "confidence": [1.0] * 24,
    }
    data = json.dumps(document).encode()
    directory = root / TRACKS_DIR / fx.KEY
    directory.mkdir(parents=True)
    (directory / "track.json").write_bytes(data)
    return {"key": fx.KEY, "sha256": hashlib.sha256(data).hexdigest()}


@pytest.mark.parametrize(
    ("masks", "timing", "effects"),
    [
        pytest.param([SLIDING], PLAIN, [], id="keyframed-shape"),
        pytest.param(
            [SLIDING],
            (
                {"sourceStart": 0.4, "sourceEnd": 0.65, "speed": 0.5},
                {"sourceStart": 0.4, "sourceEnd": 0.9, "speed": 0.5},
                1.0,
            ),
            [],
            id="slow",
        ),
        pytest.param(
            [SLIDING],
            (
                {"sourceStart": 1.0, "sourceEnd": 1.5, "speed": -1.0},
                {"sourceStart": 0.5, "sourceEnd": 1.5, "speed": -1.0},
                1.0,
            ),
            [],
            id="reversed",
        ),
        pytest.param(
            [SLIDING],
            (
                {"sourceStart": 0.4, "sourceEnd": 0.9, "speed": 0.0},
                {"sourceStart": 0.4, "sourceEnd": 1.4, "speed": 0.0},
                1.0,
            ),
            [],
            id="frozen",
        ),
        pytest.param(
            [SLIDING],
            (
                {"sourceStart": 0.2, "sourceEnd": 0.95, "speedRamp": _ramp(1.5, 0.5)},
                {"sourceStart": 0.2, "sourceEnd": 1.7, "speedRamp": _ramp(1.5, 1.0)},
                1.0,
            ),
            [],
            id="ramped",
        ),
        pytest.param(
            [
                {**SLIDING, "featherOuterPx": 4, "expansionPx": 1},
                {"kind": "ellipse", "id": "hole", "mode": "subtract", "cx": 28, "cy": 20}
                | {"rx": 5, "ry": 8},
                {"kind": "band", "id": "band", "mode": "intersect", "originX": 32, "originY": 20}
                | {"angle": 20, "widthPx": 30, "softnessPx": 3, "invert": False},
            ],
            PLAIN,
            [],
            id="add-subtract-intersect-feather",
        ),
        pytest.param([{**SLIDING, "invert": True}], PLAIN, [], id="inverted"),
        pytest.param(
            [{**SLIDING, "target": {"kind": "effect", "effectId": "g"}}],
            PLAIN,
            [GRADE],
            id="limits-a-grade",
        ),
        pytest.param(
            [
                {**SLIDING, "id": "part", "target": {"kind": "effect", "effectId": "g"}},
                {**SLIDING, "id": "rest", "invert": True}
                | {"target": {"kind": "effect", "effectId": "fix"}},
            ],
            PLAIN,
            # The base is written last, as re-solving it leaves it (#159).
            [
                GRADE,
                {**GRADE, "id": "fix", "params": {"exposure": -0.5}},
                {**GRADE, "id": "base", "params": {"contrast": 0.3}},
            ],
            id="corrections-over-a-base-grade",
        ),
        pytest.param([{**SLIDING, "space": "frame"}], PLAIN, [], id="fixed-to-the-frame"),
        pytest.param(
            [
                {
                    "kind": "key",
                    "id": "key",
                    "model": "hsl",
                    "ranges": [{"channel": "hue", "low": 90, "high": 150}],
                    "invert": True,
                }
            ],
            PLAIN,
            [],
            id="key",
        ),
    ],
)
def test_the_masked_shot_under_a_transition_is_the_shot_uncut(
    masks: list[dict[str, Any]], timing: Any, effects: list[dict[str, Any]], root: Path
) -> None:
    cut, uncut, end = timing
    look = {"masks": masks, "effects": effects}
    (under,) = _frames(_carried({**cut, **look}), root, AT)
    (expected,) = _frames(_project([_clip("shot", 0.0, end, **uncut, **look)]), root, AT)
    assert np.ptp(expected) > 40, "the mask cuts or grades part of this frame"
    assert np.abs(under - expected).max() <= 1


def test_a_shape_before_the_shot_starts_rides_the_picture_it_was_drawn_on(root: Path) -> None:
    """The incoming shot's pre-roll, under the outgoing clip's ramp."""
    shot = _clip("shot", CUT, 1.0, sourceStart=1.0, sourceEnd=1.5, masks=[SLIDING])
    project = _project([_transparent("prev", 0.0, CUT, "out", "shot"), shot])
    # The pre-roll starts 1.05 ramps early (`UNDERLAY_HANDLE_SLACK`); 0.3 s into it:
    shown = 1.0 - 1.05 * RAMP + 0.3
    whole = _project([_clip("shot", 0.0, 2.0, sourceStart=0.0, sourceEnd=2.0, masks=[SLIDING])])
    (under,) = _frames(project, root, CUT - RAMP + 0.3)
    (expected,) = _frames(whole, root, shown)
    assert np.abs(under - expected).max() <= 1


def test_a_tracked_mask_follows_its_track_and_holds_its_last_position(root: Path) -> None:
    mask = {
        "kind": "rectangle",
        "id": "tracked",
        "cx": 8,
        "cy": 20,
        "width": 10,
        "height": 28,
        "tracking": {
            "artifact": _track_artifact(root),
            "method": "position",
            "referenceSourceTime": 0.0,
        },
    }
    project = _carried({"sourceStart": 0.0, "sourceEnd": CUT, "masks": [mask]})
    before, tracked, held = _frames(project, root, 10 / FPS, 20 / FPS, 26 / FPS)

    def left_edge(frame: np.ndarray) -> int:
        return int(np.flatnonzero(frame[20, :, 0] > 10)[0])

    # The mask starts at x = 3 and moves 1 px a frame; the track ends on frame 23.
    assert [left_edge(f) for f in (before, tracked, held)] == [13, 23, 26]


def test_a_track_matte_is_read_at_the_instant_shown(root: Path) -> None:
    """The matte's own clip runs on past the cut, so it cuts the shot where it is by then."""
    window = _clip("window", 0.0, 1.5, sourceStart=0.0, sourceEnd=1.5, masks=[SLIDING])
    lane = {"id": "matte", "type": "video", "clips": [{**window, "trackId": "matte"}]}
    mask = {"kind": "layer", "id": "l", "source": {"kind": "clip", "clipId": "window"}}
    cut, uncut, end = PLAIN
    (under,) = _frames(_carried({**cut, "masks": [mask]}, lane), root, AT)
    (expected,) = _frames(
        _project([_clip("shot", 0.0, end, **uncut, masks=[mask])], lane), root, AT
    )
    assert np.ptp(expected) > 40
    assert np.abs(under - expected).max() <= 1


def test_a_shot_that_reads_the_clip_covering_it_still_renders(root: Path) -> None:
    """The next clip is the shot's matte, and the shot is the next clip's under-layer.

    That is a circle only the under-layer closes; the under-layer reads the clip without itself.
    """
    mask = {"kind": "layer", "id": "l", "source": {"kind": "clip", "clipId": "next"}}
    reader = _clip("reader", 0.0, 1.5, sourceStart=0.4, sourceEnd=1.9, trackId="w", masks=[mask])
    project = _carried(
        {"sourceStart": 0.4, "sourceEnd": 0.9, "masks": [mask]},
        {"id": "w", "type": "video", "clips": [reader]},
    )
    (frame,) = _frames(project, root, AT)
    assert frame.max() == 0, "the matte clip is transparent, so nothing shows"


# --- Background removals ------------------------------------------------------------------------


def _matte(root: Path, first: int, count: int, **extra: Any) -> dict[str, Any]:
    """An artifact over source frames ``[first, first + count)``.

    The right half of each matte frame is a level naming its source frame; the left is opaque.
    """
    mattes = []
    for k in range(first, first + count):
        alpha = np.full((fx.HEIGHT, fx.WIDTH), 255, dtype=np.uint8)
        alpha[:, HALF:] = _alpha(k)
        mattes.append(alpha)
    artifact = fx.write_artifact(
        root,
        pts=list(range(first, first + count)),
        first_frame=first,
        mattes=mattes,
        foregrounds=[np.zeros((fx.HEIGHT, fx.WIDTH, 3), dtype=np.uint8)] * count,
    )
    return fx.matte_mask("m", artifact, **{"decontaminate": False, **extra})


def _picture_and_matte(frame: np.ndarray) -> tuple[int, int]:
    """The source frame shown, and the source frame its matte was made for."""
    picture = float(frame[12:, 2 : HALF - 2, 0].mean())
    alpha = float(frame[12:, HALF + 2 : -2, 0].mean()) / picture * 255.0
    return round((picture - 135.0) / 2.0), round((alpha - 15.0) / 4.0)


@pytest.mark.parametrize(
    ("shot", "covers", "expected"),
    [
        # Frames 6-20 are the shot and all the artifact has (made before handles, or for a slower
        # shot); 0.3 s past the cut its picture is frame 30, its matte is 20.
        pytest.param(
            {"sourceStart": 0.2, "sourceEnd": 0.7}, (6, 15), (30, 20), id="plays-on-holds-the-last"
        ),
        # Made with a handle: the frames past the cut exist, and each picture reads its own.
        pytest.param(
            {"sourceStart": 0.2, "sourceEnd": 0.7}, (6, 40), (30, 30), id="covered-is-exact"
        ),
        # Twice the speed plays twice the source: 0.6 s past the cut is frame 51.
        pytest.param(
            {"sourceStart": 0.1, "sourceEnd": 1.1, "speed": 2.0},
            (3, 57),
            (51, 51),
            id="fast-covered-is-exact",
        ),
        pytest.param(
            {"sourceStart": 0.1, "sourceEnd": 1.1, "speed": 2.0},
            (3, 40),
            (51, 42),
            id="fast-past-its-handle-holds-the-last",
        ),
        pytest.param(
            {"sourceStart": 1.0, "sourceEnd": 1.5, "speed": -1.0},
            (15, 30),
            (20, 20),
            id="reversed-covered-is-exact",
        ),
        pytest.param(
            {"sourceStart": 1.0, "sourceEnd": 1.5, "speed": -1.0},
            (30, 15),
            (20, 30),
            id="reversed-holds-the-first",
        ),
        pytest.param(
            {"sourceStart": 0.2, "sourceEnd": 0.7, "speed": 0.0}, (6, 15), (6, 6), id="frozen"
        ),
    ],
)
def test_a_cutout_stays_cut_out_through_the_ramp(
    shot: dict[str, Any], covers: tuple[int, int], expected: tuple[int, int], root: Path
) -> None:
    mask = _matte(root, *covers)
    (frame,) = _frames(_carried({**shot, "masks": [mask]}), root, AT)
    picture, matte = _picture_and_matte(frame)
    # A reversed read sits a frame boundary away from the forward one; the matte has no such slack.
    assert abs(picture - expected[0]) <= 1
    assert matte == expected[1] if expected[0] != expected[1] else matte == picture


@pytest.mark.parametrize("first", [3, 6, 10])
def test_the_same_cutout_is_exact_after_a_trim_or_slip_inside_its_handle(
    first: int, root: Path
) -> None:
    """One artifact over frames 3-42, whichever 15 of them the shot shows: no new job, no slip."""
    start = first / FPS
    shot = {"sourceStart": start, "sourceEnd": start + CUT, "masks": [_matte(root, 3, 40)]}
    own, carried = _frames(_carried(shot), root, 0.25, AT)
    # A picture sampled on a frame boundary may be either frame; its matte is always that one's.
    assert abs(_picture_and_matte(own)[0] - (first + 7)) <= 1
    assert abs(_picture_and_matte(carried)[0] - (first + 24)) <= 1
    for frame in (own, carried):
        picture, matte = _picture_and_matte(frame)
        assert matte == picture


def test_a_held_cutout_still_takes_its_edge_colour_from_the_foreground(root: Path) -> None:
    """Decontamination reads the held frame's foreground: here it is black, so the soft half is."""
    mask = _matte(root, 6, 15, decontaminate=True)
    project = _carried({"sourceStart": 0.2, "sourceEnd": 0.7, "masks": [mask]})
    (frame,) = _frames(project, root, AT)
    assert frame[12:, HALF + 2 :].max() == 0
    assert frame[12:, 2 : HALF - 2].min() > 100


def test_a_cutout_before_its_shot_starts_holds_its_first_frame(root: Path) -> None:
    mask = _matte(root, 30, 15)
    shot = _clip("shot", CUT, 1.0, sourceStart=1.0, sourceEnd=1.5, masks=[mask])
    project = _project([_transparent("prev", 0.0, CUT, "out", "shot"), shot])
    (frame,) = _frames(project, root, CUT - RAMP + 0.1)
    picture, matte = _picture_and_matte(frame)
    assert picture < 30
    assert matte == 30


def test_a_held_cutout_decodes_one_frame_for_the_whole_ramp(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    readers: list[MatteReader] = []
    build = MatteReader.__init__

    def recording(self: MatteReader, *args: Any, **kwargs: Any) -> None:
        build(self, *args, **kwargs)
        readers.append(self)

    monkeypatch.setattr(MatteReader, "__init__", recording)
    project = _carried({"sourceStart": 0.2, "sourceEnd": 0.7, "masks": [_matte(root, 6, 15)]})
    _frames(project, root, *(CUT + k / FPS for k in range(1, 12)))
    assert sum(reader.decoder_starts for reader in readers) == 1


def test_a_matte_that_does_not_cover_its_own_shot_is_still_refused(root: Path) -> None:
    """Holding a frame is for the ramp only: the shot's own frames must all be there."""
    artifact = _matte(root, 6, 10)
    artifact["artifact"]["coverage"]["sourceEnd"] = 0.7
    project = _carried({"sourceStart": 0.2, "sourceEnd": 0.7, "masks": [artifact]})
    with pytest.raises(CompileError, match=MatteRefusalCode.FRAME_MISALIGNED.value):
        _frames(project, root, AT)
