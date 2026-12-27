"""An export decodes, composes and encodes side by side, and every byte is the one it was."""

from __future__ import annotations

import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any, ClassVar

import numpy as np
import pytest
from moviepy import VideoClip
from moviepy.video.io.ffmpeg_writer import FFMPEG_VideoWriter

from framepilot_engine.media.assets import index_assets
from framepilot_engine.render import bounded_composite
from framepilot_engine.render.compiler import compile_timeline
from framepilot_engine.render.frames_ahead import FramesAhead, composed_ahead
from framepilot_engine.render.idle_decoders import IdleDecoders, close_idle_decoders
from framepilot_engine.render.pipeline import RenderJob, RenderOptions, RenderState, render
from framepilot_engine.render.pts_reader import PtsVideoReader, video_timing
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.render.video_reader import ProbedVideoReader, probe_video
from framepilot_engine.timeline.models import SCHEMA_VERSION, Project
from tests import matte_fixtures as fx

WIDTH, HEIGHT = 160, 90
FPS = 30
FOOTAGE_SECONDS = 6
AHEAD_THREADS = {"frames-ahead", "composed-ahead"}


class _Started(subprocess.Popen):  # type: ignore[type-arg]
    """Every process started, to check each was waited for."""

    processes: ClassVar[list[Any]] = []

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.processes.append(self)


@pytest.fixture(autouse=True)
def _nothing_outlives_the_test(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(_Started, "processes", [])
    monkeypatch.setattr(subprocess, "Popen", _Started)
    yield
    assert [p.args for p in _Started.processes if p.returncode is None] == []
    assert [t.name for t in threading.enumerate() if t.name in AHEAD_THREADS] == []


@pytest.fixture(scope="module")
def media(ffmpeg_bin: str, tmp_path_factory: pytest.TempPathFactory) -> Path:
    base = tmp_path_factory.mktemp("frames-ahead")
    for name, source in (("talk", f"testsrc2=s={WIDTH}x{HEIGHT}"), ("roll", "testsrc=s=96x54")):
        subprocess.run(
            [
                *(ffmpeg_bin, "-y", "-f", "lavfi", "-i", f"{source}:r={FPS}:d={FOOTAGE_SECONDS}"),
                *("-c:v", "libx264", "-pix_fmt", "yuv420p", str(base / f"{name}.mp4")),
            ],
            check=True,
            capture_output=True,
        )
    return base


# --- One decoder's pipe --------------------------------------------------------------------------


def _process(script: str) -> subprocess.Popen[bytes]:
    return subprocess.Popen([sys.executable, "-c", script], stdout=subprocess.PIPE)


def test_the_pipe_is_read_in_order_and_ends_as_a_pipe_does() -> None:
    process = _process("import sys; sys.stdout.write('aaabbbcccdd')")
    ahead = FramesAhead(process, 3)
    assert [ahead.read(3) for _ in range(6)] == [b"aaa", b"bbb", b"ccc", b"dd", b"", b""]
    ahead.close()
    process.wait()


def test_frames_before_the_in_point_are_dropped_after_the_first() -> None:
    process = _process("import sys; sys.stdout.write('aaabbbcccddd')")
    ahead = FramesAhead(process, 3, skipping=2)
    assert [ahead.read(3) for _ in range(3)] == [b"aaa", b"ddd", b""]
    ahead.close()
    process.wait()


def test_closing_does_not_wait_for_a_decoder_that_gives_nothing() -> None:
    process = _process("import time; time.sleep(60)")
    ahead = FramesAhead(process, 3)
    began = time.monotonic()
    ahead.close()
    process.wait()
    assert time.monotonic() - began < 10


# --- A decoder started before its clip plays -----------------------------------------------------


def _reader(kind: str, media: Path, vfr: Path) -> Any:
    with close_idle_decoders():
        if kind == "constant":
            return ProbedVideoReader(str(media / "talk.mp4"), probe_video(media / "talk.mp4"))
        return PtsVideoReader(str(vfr), video_timing(vfr), (fx.WIDTH, fx.HEIGHT), 30.0, 0.4)


@pytest.fixture(scope="module")
def vfr(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("vfr") / "vfr.mkv"
    pictures = [np.full((fx.HEIGHT, fx.WIDTH, 3), 10 + 20 * k, dtype=np.uint8) for k in range(10)]
    fx.write_vfr_source(path, pictures, [0, 20, 60, 80, 140, 240, 260, 300, 360, 380])
    return path


@pytest.mark.usefixtures("require_ffprobe")
@pytest.mark.parametrize(
    ("kind", "opened_at", "read_at"),
    [
        ("constant", 0.0, (0.0, 1 / 30, 2 / 30)),
        ("constant", 1 / 30, (1 / 30, 2 / 30)),
        # Within the 100 frames MoviePy reads through, and past them, where it seeks.
        ("constant", 2.0, (2.0, 2.0, 2.1, 2.2)),
        ("constant", 4.5, (4.5, 4.5 + 1 / 30, 4.0)),
        # Asked for another frame than the one it was started for.
        ("constant", 4.5, (2.0, 2.1)),
        ("constant", 2.0, (4.5, 4.6)),
        # Past the last frame, where MoviePy falls back to one it has.
        ("constant", FOOTAGE_SECONDS + 1.0, (FOOTAGE_SECONDS + 1.0,)),
        ("variable", 0.0, (0.0, 0.03, 0.07)),
        ("variable", 0.14, (0.14, 0.25, 0.27)),
        ("variable", 0.14, (0.3, 0.37)),
    ],
)
@pytest.mark.filterwarnings("ignore:In file")
def test_a_decoder_started_early_gives_the_same_frames(
    media: Path, vfr: Path, kind: str, opened_at: float, read_at: tuple[float, ...]
) -> None:
    plain, early = _reader(kind, media, vfr), _reader(kind, media, vfr)
    try:
        early.open_ahead(opened_at)
        assert early.proc is not None
        for t in read_at:
            np.testing.assert_array_equal(early.get_frame(t), plain.get_frame(t))
            assert early.pos == plain.pos
    finally:
        plain.release()
        early.release()


class _Reader:
    """A reader that notes what it is told, for the group's own decisions."""

    def __init__(self) -> None:
        self.opened: list[float] = []
        self.released = 0

    def get_frame(self, t: float) -> np.ndarray:
        raise AssertionError(f"no frame is read to learn the first instant ({t})")

    def open_ahead(self, t: float) -> None:
        self.opened.append(t)

    def release(self) -> None:
        self.released += 1


def _playing_clip(reader: _Reader, source_start: float) -> Any:
    # `VideoClip(function)` draws frame 0 to learn its size; build it over a blank first.
    clip = VideoClip(lambda _t: np.zeros((1, 1, 3), np.uint8)).with_duration(10)
    clip.frame_function = lambda t: reader.get_frame(t + source_start)
    return clip


def test_the_next_clips_are_opened_two_at_a_time_at_the_instant_they_will_be_read() -> None:
    decoders = IdleDecoders()
    readers = [_Reader() for _ in range(4)]
    for index, reader in enumerate(readers):
        start = 2.01 + index * 0.1
        decoders.expect(reader, _playing_clip(reader, 5.0), start, start + 0.1)

    decoders.playhead(0.9, 30)
    assert [reader.opened for reader in readers] == [[], [], [], []]
    decoders.playhead(1.2, 30)
    # 2.01 s is between frames 60 and 61: the export first reads the clip 0.0233 s in.
    assert readers[0].opened == [pytest.approx(5.0 + 61 / 30 - 2.01)]
    assert [len(reader.opened) for reader in readers] == [1, 1, 0, 0]

    decoders.used(readers[0])
    decoders.playhead(61 / 30, 30)
    assert [len(reader.opened) for reader in readers] == [1, 1, 1, 0]


def test_a_decoder_opened_for_a_clip_nothing_read_is_released() -> None:
    decoders = IdleDecoders()
    unread, read = _Reader(), _Reader()
    decoders.expect(unread, _playing_clip(unread, 0.0), 1.0, 2.0)
    decoders.expect(read, _playing_clip(read, 0.0), 1.0, 2.0)
    decoders.playhead(0.5, 30)
    decoders.used(read)
    decoders.playhead(1.0, 30)
    assert (unread.released, read.released) == (1, 0)


def test_a_decoder_is_closed_when_the_playhead_passes_its_clip() -> None:
    decoders = IdleDecoders()
    first, second = _Reader(), _Reader()
    decoders.expect(first, _playing_clip(first, 0.0), 0.0, 1.0)
    decoders.expect(second, _playing_clip(second, 0.0), 1.0, 2.0)
    for t, closed in ((0.0, 0), (29 / 30, 0), (1.0, 1), (1.5, 1)):
        decoders.used(first if t < 1 else second)
        decoders.playhead(t, 30)
        assert (first.released, second.released) == (closed, 0)


# --- The composition, one frame ahead of the encoder ---------------------------------------------


def _numbered(fails_at: int | None = None) -> Any:
    def frame(t: float) -> np.ndarray:
        number = round(t * FPS)
        if number == fails_at:
            raise OSError(f"frame {number} cannot be drawn")
        return np.full((2, 2, 3), number, np.uint8)

    return VideoClip(frame).with_duration(0.2)


def test_frames_come_in_order_and_an_error_at_its_own_frame() -> None:
    seen: list[int] = []
    with (
        composed_ahead(_numbered(fails_at=3), FPS, lambda _t: None) as playing,
        pytest.raises(OSError, match="frame 3 cannot be drawn"),
    ):
        for frame in playing.iter_frames(fps=FPS):
            seen.append(int(frame[0, 0, 0]))
    assert seen == [0, 1, 2]


def test_a_reader_that_stops_early_stops_the_composing() -> None:
    drawn: list[float] = []
    with composed_ahead(_numbered(), FPS, drawn.append) as playing:
        playing.get_frame(0.0)
    # Told of the start, then each frame made: the one read, the one after, at most one more.
    assert len(drawn) <= 4


def test_a_frame_asked_for_out_of_order_is_refused_not_mixed_up() -> None:
    with (
        composed_ahead(_numbered(), FPS, lambda _t: None) as playing,
        pytest.raises(RuntimeError, match="out of order"),
    ):
        playing.get_frame(0.1)


# --- A whole export ------------------------------------------------------------------------------


def _clip(name: str, track: str, start: float, end: float, source: float, **extra: Any) -> Any:
    asset = "roll" if track == "v2" else "talk"
    speed = abs(float(extra.get("speed", 1.0)))
    timing = {"start": start, "end": end}
    span = {"sourceStart": source, "sourceEnd": source + (end - start) * speed}
    return {
        **{"id": name, "assetId": asset, "trackId": track, **timing, **span},
        **{"effects": [], "keyframes": [], **extra},
    }


def _layered_cut() -> Project:
    """Short cuts of every timing, a grade, a dissolve, and b-roll that hides a shot midway."""
    grade = {"id": "g", "type": "color_grade", "params": {"saturation": 0.4}, "keyframes": []}
    dissolve = {
        **{"id": "d", "type": "transition", "keyframes": []},
        "params": {"kind": "cross-dissolve", "durationSeconds": 0.2},
    }
    talk = [
        _clip("a", "v1", 0.0, 0.5, 0.4),
        _clip("b", "v1", 0.5, 1.7, 4.2, effects=[grade]),
        _clip("c", "v1", 1.7, 2.1, 1.0, speed=2.0),
        _clip("d", "v1", 2.1, 2.4, 5.0, speed=-1.0),
        _clip("e", "v1", 2.4, 2.9, 2.0, effects=[dissolve]),
        _clip("f", "v1", 2.91, 3.0, 4.0),
    ]
    roll = [_clip("r", "v2", 0.8, 1.3, 1.0), _clip("s", "v2", 2.5, 2.8, 0.0)]
    return Project.model_validate(
        {
            **{"schemaVersion": SCHEMA_VERSION, "id": "x", "name": "x", "version": 1, "fps": FPS},
            "resolution": {"width": WIDTH, "height": HEIGHT},
            "assets": [
                {"id": name, "path": f"{name}.mp4", "kind": "video", "durationSeconds": 6}
                for name in ("talk", "roll")
            ],
            "timeline": {
                "tracks": [
                    {"id": "v2", "type": "video", "clips": roll},
                    {"id": "v1", "type": "video", "clips": talk},
                ]
            },
            **{"folders": [], "transcript": [], "markers": [], "angleGroups": []},
            **{"aiMemory": {}, "history": []},
        }
    )


def _export(media: Path, name: str) -> RenderJob:
    return render(_layered_cut(), RenderOptions(output_path=name), base_dir=media)


@pytest.mark.usefixtures("require_ffprobe")
def test_the_encoder_is_handed_the_frames_one_thread_would_have_made(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    written: list[np.ndarray] = []
    write_frame = FFMPEG_VideoWriter.write_frame

    def recorded(writer: Any, frame: np.ndarray) -> None:
        written.append(frame.copy())
        write_frame(writer, frame)

    monkeypatch.setattr(FFMPEG_VideoWriter, "write_frame", recorded)
    early: list[tuple[int, bool]] = []
    first_frame = ProbedVideoReader._first_frame_opened_ahead

    def noted(reader: Any, frame: int) -> Any:
        picture = first_frame(reader, frame)
        early.append((frame, picture is not None))
        return picture

    monkeypatch.setattr(ProbedVideoReader, "_first_frame_opened_ahead", noted)
    job = _export(media, "out.mp4")
    assert job.state is RenderState.COMPLETED, job.error_detail
    # Every clip but the first, and the dissolve's under-layer, was opened at the right frame.
    assert len(early) == 8
    assert all(taken for _frame, taken in early)

    project = _layered_cut()
    index = index_assets([asset.model_dump(by_alias=True) for asset in project.assets], media)
    # The reference draws the hidden shot too, on one thread, and opens each decoder when read.
    monkeypatch.setattr(bounded_composite, "reads_only", lambda clip, _read: clip)
    assert job.target is not None
    plain = compile_timeline(project, index, job.target)
    try:
        expected = list(plain.iter_frames(fps=FPS, dtype="uint8"))
    finally:
        close_clip_tree(plain)
    assert len(written) == len(expected) == 90
    for number, (frame, reference) in enumerate(zip(written, expected, strict=True)):
        assert np.array_equal(frame, reference), f"frame {number} differs"


@pytest.mark.usefixtures("require_ffprobe")
def test_an_encoder_that_fails_midway_leaves_no_thread_or_process(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stop_at_frame(monkeypatch, 20, OSError("the encoder is gone"))
    job = _export(media, "failed.mp4")
    assert job.state is RenderState.FAILED
    assert job.error_detail == "the encoder is gone"


@pytest.mark.usefixtures("require_ffprobe")
def test_an_interrupted_export_leaves_no_thread_or_process(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stop_at_frame(monkeypatch, 20, KeyboardInterrupt())
    with pytest.raises(KeyboardInterrupt):
        _export(media, "interrupted.mp4")


def _stop_at_frame(monkeypatch: pytest.MonkeyPatch, number: int, error: BaseException) -> None:
    write_frame = FFMPEG_VideoWriter.write_frame
    written: list[int] = []

    def stopping(writer: Any, frame: np.ndarray) -> None:
        if len(written) == number:
            raise error
        written.append(1)
        write_frame(writer, frame)

    monkeypatch.setattr(FFMPEG_VideoWriter, "write_frame", stopping)


@pytest.mark.parametrize(
    ("seconds", "fps", "frames"),
    [
        (1.4399999999999993, 25, 36),  # three clips end to end, as the compiler adds them up
        (1.16, 25, 29),  # exactly 29 / 25, which times 25 is 28.999999999999996
        (1.5, 24, 36),
        (1.001, 29.97, 30),
    ],
)
def test_an_export_plays_every_frame_of_its_length(seconds: float, fps: float, frames: int) -> None:
    black = np.zeros((2, 2, 3), np.uint8)
    composite = VideoClip(lambda _t: black).with_duration(seconds)
    with composed_ahead(composite, fps, lambda _t: None) as playing:
        assert sum(1 for _ in playing.iter_frames(fps=fps)) == frames
    assert composite.duration == seconds
