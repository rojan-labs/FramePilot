"""Where a source's subject is: the helper's answers, the looks taken, and what is kept.

What Vision SEES cannot run in CI. Its answers here are bytes recorded from the real helper on
travel clips (a rider, two hikers, a lake with nobody on it), replayed by a stand-in process that
speaks the same protocol. The last test runs the real helper where one is built.
"""

from __future__ import annotations

import itertools
import stat
import sys
from pathlib import Path

import numpy as np
import pytest

from framepilot_engine.analysis.subject_track import (
    SubjectBox,
    SubjectTrackError,
    look_times,
    measure_subject_track,
    parse_boxes,
    subjects_of,
    vision_helper,
)

#: Recorded: `clip_39912` at 6 s, one rider right of centre.
RIDER = bytes.fromhex("0100000000000d3f0000943e0000323f0000533f0060463d")
#: Recorded: `clip_43150` at 5.1 s, two hikers.
HIKERS = bytes.fromhex(
    "02000000"
    "0000c83d" "0000883e" "0000e03e" "00807e3f" "00ae3c3e"
    "00800a3f" "0000c43e" "0000503f" "00007f3f" "00a0fa3d"
)  # fmt: skip
#: Recorded: `clip_4999` at 5 s, an empty lake.
NOBODY = bytes(4)


def _box(x: float, width: float, area: float, y: float = 0.2, height: float = 0.6) -> SubjectBox:
    return SubjectBox(x=x, y=y, width=width, height=height, area=area)


def _helper(tmp_path: Path, body: str) -> Path:
    """An executable that answers like the helper does; ``body`` sees ``answer(bytes)``."""
    script = tmp_path / "helper"
    script.write_text(
        f"#!{sys.executable}\n"
        "import sys\n"
        "w, h = int(sys.argv[2]), int(sys.argv[4])\n"
        "def frames():\n"
        "    while True:\n"
        "        head = sys.stdin.buffer.read(4)\n"
        "        if not head: return\n"
        "        assert head == b'FPVB'\n"
        "        yield sys.stdin.buffer.read(w * h * 3)\n"
        "def answer(raw):\n"
        "    sys.stdout.buffer.write(raw); sys.stdout.buffer.flush()\n" + body
    )
    script.chmod(script.stat().st_mode | stat.S_IXUSR)
    return script


def _ppm(value: int = 90, width: int = 64, height: int = 36) -> bytes:
    return b"P6\n%d %d\n255\n" % (width, height) + bytes([value]) * (width * height * 3)


def test_a_recorded_answer_reads_as_boxes() -> None:
    (rider,) = parse_boxes(RIDER)
    assert (round(rider.x, 3), round(rider.width, 3)) == (0.551, 0.145)
    assert (round(rider.y, 3), round(rider.height, 3)) == (0.289, 0.535)
    assert round(rider.area, 3) == 0.048

    assert [(round(b.x, 2), round(b.width, 2)) for b in parse_boxes(HIKERS)] == [
        (0.1, 0.34),
        (0.54, 0.27),
    ]
    assert parse_boxes(NOBODY) == []


def test_the_largest_subject_comes_first_and_specks_beside_it_are_dropped() -> None:
    small, large, speck = _box(0.1, 0.1, 0.05), _box(0.5, 0.2, 0.12), _box(0.9, 0.02, 0.006)

    assert subjects_of([small, speck, large]) == [large, small]


def test_a_distant_speck_is_not_a_subject() -> None:
    """A far-off road sign was the only instance on an empty motorway."""
    assert subjects_of([_box(0.74, 0.04, 0.002)]) == []


def test_a_subject_that_is_the_whole_picture_gives_a_crop_nothing_to_aim_at() -> None:
    """A palm crown filling the frame, and a car window with the road outside it."""
    assert subjects_of([_box(0.08, 0.8, 0.756, y=0.0, height=1.0)]) == []
    assert subjects_of([_box(0.01, 0.87, 0.4)]) == []


def test_a_short_source_is_looked_at_where_its_picture_area_already_was() -> None:
    times = look_times(11.0)

    assert len(times) == 12
    assert times[0] == pytest.approx(0.33)
    assert times[-1] == pytest.approx(10.67)


def test_looks_are_at_most_25_seconds_apart_and_grow_slowly() -> None:
    assert len(look_times(60.0)) == 23
    assert len(look_times(600.0)) == 34
    hour = look_times(3600.0)
    assert max(b - a for a, b in itertools.pairwise(hour)) <= 25.0
    assert len(hour) == 144


def test_a_source_is_measured_from_the_frames_already_decoded(tmp_path: Path) -> None:
    helper = _helper(tmp_path, f"for _ in frames(): answer(bytes.fromhex('{RIDER.hex()}'))\n")
    seen = [(t, np.zeros((36, 64, 3), np.uint8)) for t in look_times(12.0)]

    def _no_decode(argv: object) -> bytes:
        raise AssertionError("a short source needs no second decode")

    track = measure_subject_track(
        Path("a.mp4"), duration=12.0, helper=helper, seen=seen, runner=_no_decode
    )

    assert track.available
    assert [look.t for look in track.looks] == [t for t, _ in seen]
    assert {round(look.subjects[0].x, 3) for look in track.looks} == {0.551}


def test_an_empty_look_is_kept_because_nobody_there_is_a_measurement(tmp_path: Path) -> None:
    helper = _helper(tmp_path, f"for _ in frames(): answer(bytes.fromhex('{NOBODY.hex()}'))\n")

    track = measure_subject_track(
        Path("a.mp4"), duration=12.0, helper=helper, runner=lambda argv: _ppm()
    )

    assert track.available
    assert [look.subjects for look in track.looks] == [[]] * 12


def test_a_still_is_looked_at_once(tmp_path: Path) -> None:
    helper = _helper(tmp_path, f"for _ in frames(): answer(bytes.fromhex('{RIDER.hex()}'))\n")

    track = measure_subject_track(
        Path("a.jpg"), duration=0.0, is_image=True, helper=helper, runner=lambda argv: _ppm()
    )

    assert [look.t for look in track.looks] == [0.0]


def test_without_a_helper_nothing_is_claimed() -> None:
    track = measure_subject_track(Path("a.mp4"), duration=12.0, helper=None)

    assert not track.available
    assert track.looks == []


@pytest.mark.parametrize(
    "body",
    [
        pytest.param("sys.exit(2)\n", id="an older helper that refuses the request"),
        pytest.param("for _ in frames():\n    answer(b'\\1'); break\n", id="a cut-off answer"),
    ],
)
def test_a_helper_that_fails_is_an_error_not_an_empty_picture(tmp_path: Path, body: str) -> None:
    with pytest.raises(SubjectTrackError):
        measure_subject_track(
            Path("a.mp4"),
            duration=12.0,
            helper=_helper(tmp_path, body),
            runner=lambda argv: _ppm(),
        )


def test_a_helper_that_hangs_is_stopped(tmp_path: Path) -> None:
    helper = _helper(tmp_path, "import time\ntime.sleep(60)\n")

    with pytest.raises(SubjectTrackError):
        measure_subject_track(
            Path("a.mp4"), duration=12.0, helper=helper, runner=lambda argv: _ppm(), timeout=0.5
        )


def test_the_helper_is_found_through_its_variable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    helper = _helper(tmp_path, "")
    monkeypatch.setenv("FRAMEPILOT_VISION_HELPER", str(helper))
    assert vision_helper() == helper

    monkeypatch.setenv("FRAMEPILOT_VISION_HELPER", str(tmp_path / "gone"))
    assert vision_helper() is None


@pytest.mark.skipif(vision_helper() is None, reason="the Vision helper is not built")
def test_the_real_helper_finds_nobody_in_a_flat_frame() -> None:
    track = measure_subject_track(
        Path("a.mp4"), duration=12.0, helper=vision_helper(), runner=lambda argv: _ppm()
    )

    assert track.available
    assert [look.subjects for look in track.looks] == [[]] * 12
