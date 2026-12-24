"""Tests for derived media: proxy, frame, thumbnails (media.derive)."""

from __future__ import annotations

import sys
import time
from collections.abc import Callable, Sequence
from itertools import pairwise
from pathlib import Path
from threading import Event

import pytest

from framepilot_engine.media.derive import (
    AUDIO_CARRIER_FPS,
    AUDIO_CARRIER_SIZE,
    DEFAULT_PROXY_FPS,
    extract_frame,
    generate_proxy,
    generate_thumbnails,
    proxy_decode_args,
    thumbnail_timestamps,
    wrap_audio_in_video,
)
from framepilot_engine.media.ffmpeg import (
    FFmpegCancelledError,
    FFmpegError,
    find_ffmpeg,
    run,
    run_transcode,
)
from framepilot_engine.media.probe import StreamInfo, inspect_media

# --- pure timestamp helper ---------------------------------------------------


def test_thumbnail_timestamps_are_segment_midpoints() -> None:
    assert thumbnail_timestamps(8.0, 4) == [1.0, 3.0, 5.0, 7.0]


def test_thumbnail_timestamps_single() -> None:
    assert thumbnail_timestamps(10.0, 1) == [5.0]


def test_thumbnail_timestamps_rejects_bad_count() -> None:
    with pytest.raises(ValueError, match="count must be"):
        thumbnail_timestamps(5.0, 0)


def test_thumbnail_timestamps_rejects_bad_duration() -> None:
    with pytest.raises(ValueError, match="duration_seconds must be"):
        thumbnail_timestamps(0.0, 3)


# --- ffmpeg argv (injected runner, no real encode) ---------------------------


def test_generate_proxy_builds_scale_argv(tmp_path: Path) -> None:
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    out = generate_proxy(source, tmp_path / "proxy.mp4", height=480, runner=runner)
    assert out == tmp_path / "proxy.mp4"
    assert "scale=-2:480,fps=30" in captured["argv"]


def test_generate_proxy_timeout_leaves_no_file_at_the_proxy_path(tmp_path: Path) -> None:
    """A transcode killed mid-write must not leave a truncated proxy behind.

    ``derive_proxy_path`` reuses any file already at the proxy path, so a partial
    file there would be served as the clip's preview on every later import.
    """
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    output = tmp_path / "proxy.mp4"

    def runner(argv: Sequence[str]) -> str:
        Path(argv[-1]).write_bytes(b"truncated")
        raise FFmpegError("Timed out after 300s")

    with pytest.raises(FFmpegError):
        generate_proxy(source, output, runner=runner)
    assert not output.exists()
    assert list(tmp_path.iterdir()) == [source]


def test_generate_proxy_renames_the_finished_transcode_into_place(tmp_path: Path) -> None:
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    output = tmp_path / "proxy.mp4"
    written: list[str] = []

    def runner(argv: Sequence[str]) -> str:
        written.append(argv[-1])
        Path(argv[-1]).write_bytes(b"proxy")
        return ""

    generate_proxy(source, output, runner=runner)
    assert written[0] != str(output)
    assert output.read_bytes() == b"proxy"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["in.mp4", "proxy.mp4"]


def _argv_pairs(argv: Sequence[str]) -> dict[str, str]:
    """Zip ``[..., "-flag", "value", ...]`` into ``{"-flag": "value"}`` for assertions."""
    return dict(pairwise(argv))


def test_generate_proxy_p1_cfr_and_gop_are_short_and_closed(tmp_path: Path) -> None:
    """P-1 (preview WebCodecs compositor plan): CFR + a short closed GOP with no
    B-frames, so a seek to an arbitrary cut point never decodes more than
    ~0.5s of runway — this is what made the reported preview jitter possible
    with the prior ~250-frame scene-cut GOP."""
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    generate_proxy(source, tmp_path / "proxy.mp4", runner=runner)
    argv = captured["argv"]
    flags = _argv_pairs(argv)

    assert f"scale=-2:{540},fps={DEFAULT_PROXY_FPS}" in argv
    assert flags["-g"] == flags["-keyint_min"] == str(DEFAULT_PROXY_FPS // 2)
    assert flags["-sc_threshold"] == "0"
    assert flags["-bf"] == "0"
    assert "+cgop" in argv


def test_generate_proxy_p1_tags_bt709_and_faststart(tmp_path: Path) -> None:
    """Untagged color space is a real "preview != export" bug class (601 vs 709
    guessed differently by resolution); faststart gives O(1) random access for
    a future demuxer instead of a trailing moov atom."""
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    generate_proxy(source, tmp_path / "proxy.mp4", runner=runner)
    flags = _argv_pairs(captured["argv"])

    assert flags["-colorspace"] == "bt709"
    assert flags["-color_primaries"] == "bt709"
    assert flags["-color_trc"] == "bt709"
    assert flags["-pix_fmt"] == "yuv420p"
    assert flags["-profile:v"] == "high"
    assert "+faststart" in captured["argv"]
    assert flags["-ar"] == "48000"


def test_generate_proxy_gop_scales_with_fps(tmp_path: Path) -> None:
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    generate_proxy(source, tmp_path / "proxy.mp4", fps=24, runner=runner)
    flags = _argv_pairs(captured["argv"])
    assert flags["-g"] == flags["-keyint_min"] == "12"


def test_generate_proxy_gop_never_zero_at_low_fps(tmp_path: Path) -> None:
    """``fps // 2`` cannot floor to a 0-frame GOP even at pathological low fps."""
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    generate_proxy(source, tmp_path / "proxy.mp4", fps=1, runner=runner)
    flags = _argv_pairs(captured["argv"])
    assert flags["-g"] == flags["-keyint_min"] == "1"


def test_generate_proxy_missing_source_raises(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        generate_proxy(tmp_path / "nope.mp4", tmp_path / "out.mp4")


def test_extract_frame_missing_source_raises(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        extract_frame(tmp_path / "nope.mp4", tmp_path / "f.png")


# --- real ffmpeg integration -------------------------------------------------


@pytest.mark.usefixtures("require_ffprobe")
def test_generate_proxy_real(tmp_path: Path, media_factory: Callable[..., Path]) -> None:
    source = media_factory("proxy_src.mp4", seconds=1.0, size="640x480", with_audio=False)
    out = generate_proxy(source, tmp_path / "proxy.mp4", height=120)
    assert out.is_file()
    info = inspect_media(out)
    assert info.height == 120


@pytest.mark.usefixtures("require_ffprobe")
def test_generate_proxy_real_is_cfr_at_target_fps(
    tmp_path: Path, media_factory: Callable[..., Path]
) -> None:
    """P-1: the proxy must be constant-frame-rate at the requested fps — a real
    encode assertion, since ffprobe's average-fps can mask VFR passthrough that
    a hand-built argv assertion cannot catch."""
    source = media_factory("proxy_cfr_src.mp4", seconds=1.0, size="640x480", with_audio=False)
    out = generate_proxy(source, tmp_path / "proxy.mp4", height=120, fps=24)
    info = inspect_media(out)
    assert info.video_streams
    assert info.video_streams[0].fps == pytest.approx(24.0, abs=0.1)


@pytest.mark.usefixtures("require_ffprobe")
def test_extract_frame_real(tmp_path: Path, media_factory: Callable[..., Path]) -> None:
    source = media_factory("frame_src.mp4", seconds=1.0, with_audio=False)
    out = extract_frame(source, tmp_path / "still.png", time_seconds=0.5)
    assert out.is_file() and out.stat().st_size > 0


@pytest.mark.usefixtures("require_ffprobe")
def test_generate_thumbnails_real(tmp_path: Path, media_factory: Callable[..., Path]) -> None:
    source = media_factory("thumb_src.mp4", seconds=2.0, with_audio=False)
    paths = generate_thumbnails(source, tmp_path / "thumbs", count=3)
    assert len(paths) == 3
    assert all(p.is_file() for p in paths)
    assert [p.name for p in paths] == ["thumb_000.png", "thumb_001.png", "thumb_002.png"]


@pytest.mark.usefixtures("require_ffprobe")
def test_thumbnails_of_large_footage_are_small_and_never_enlarged(
    tmp_path: Path, media_factory: Callable[..., Path]
) -> None:
    """A full-size PNG of a 4K frame takes 2 s to write, for a tile a few dozen pixels tall."""
    large = media_factory("thumb_4k.mp4", seconds=1.0, size="3840x2160", with_audio=False)
    small = media_factory("thumb_sd.mp4", seconds=1.0, size="320x240", with_audio=False)
    [of_large] = generate_thumbnails(large, tmp_path / "large", count=1)
    [of_small] = generate_thumbnails(small, tmp_path / "small", count=1)
    assert (inspect_media(of_large).width, inspect_media(of_large).height) == (960, 540)
    assert (inspect_media(of_small).width, inspect_media(of_small).height) == (320, 240)


def test_generate_thumbnails_no_duration_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "weird.mp4"
    source.write_bytes(b"\x00")

    from framepilot_engine.media.probe import MediaInfo

    monkeypatch.setattr(
        "framepilot_engine.media.derive.inspect_media",
        lambda _p, *, timeout=None: MediaInfo(path=str(source), duration_seconds=None),
    )
    with pytest.raises(FFmpegError, match="no known duration"):
        generate_thumbnails(source, tmp_path / "thumbs", count=2)


def test_generate_thumbnails_bounds_probe_with_timeout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The internal duration probe must receive the caller's timeout so a crafted
    source cannot hang the lookup that precedes frame extraction."""
    source = tmp_path / "clip.mp4"
    source.write_bytes(b"\x00")

    from framepilot_engine.media.probe import MediaInfo

    seen: dict[str, float | None] = {}

    def _fake_inspect(_p: Path, *, timeout: float | None = None) -> MediaInfo:
        seen["timeout"] = timeout
        return MediaInfo(path=str(source), duration_seconds=8.0)

    monkeypatch.setattr("framepilot_engine.media.derive.inspect_media", _fake_inspect)

    def _runner(_argv: Sequence[str]) -> str:
        return ""

    generate_thumbnails(source, tmp_path / "thumbs", count=2, runner=_runner, timeout=17.0)
    assert seen["timeout"] == 17.0


# --- audio carrier for video-only indexers --------------------------------------


def test_wrap_audio_in_video_maps_black_picture_and_the_audio(tmp_path: Path) -> None:
    source = tmp_path / "voiceover.m4a"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    out = wrap_audio_in_video(source, tmp_path / "out" / "carrier.mp4", runner=runner)

    assert out == tmp_path / "out" / "carrier.mp4"
    assert out.parent.is_dir()
    argv = list(captured["argv"])
    assert f"color=c=black:s={AUDIO_CARRIER_SIZE}:r={AUDIO_CARRIER_FPS}" in argv
    # Only the colour source's picture and the input's first audio: cover art is dropped.
    assert [argv[i + 1] for i, arg in enumerate(argv) if arg == "-map"] == ["0:v:0", "1:a:0"]
    # The endless colour source must not run past the audio.
    assert "-shortest" in argv
    assert _argv_pairs(argv)["-c:a"] == "aac"


def test_wrap_audio_in_video_rejects_missing_source(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        wrap_audio_in_video(tmp_path / "missing.m4a", tmp_path / "carrier.mp4")


def test_proxy_decodes_in_hardware_on_macos_only(tmp_path: Path) -> None:
    """VideoToolbox decode halves a 4K HEVC proxy's cost and leaves its bytes unchanged."""
    assert proxy_decode_args("darwin") == ["-hwaccel", "videotoolbox"]
    assert proxy_decode_args("linux") == []
    assert proxy_decode_args("win32") == []

    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00")
    captured: dict[str, Sequence[str]] = {}

    def runner(argv: Sequence[str]) -> str:
        captured["argv"] = argv
        return ""

    generate_proxy(source, tmp_path / "proxy.mp4", runner=runner)
    argv = list(captured["argv"])
    decode = proxy_decode_args()
    assert argv[2 : 2 + len(decode)] == decode
    assert argv[2 + len(decode)] == "-i"


def _video(codec: str, width: int, height: int) -> StreamInfo:
    return StreamInfo(index=0, codec_type="video", codec_name=codec, width=width, height=height)


@pytest.mark.parametrize(
    ("codec", "width", "height", "expected"),
    [
        # Measured on an M1 Pro: VideoToolbox decodes these 1.2x to 7x slower than software.
        ("h264", 1080, 608, []),
        ("h264", 1920, 1080, []),
        ("h264", 1080, 1920, []),
        ("h264", 1920, 1088, []),
        # 4K costs five times the CPU in software; HEVC up to six.
        ("h264", 3840, 2160, ["-hwaccel", "videotoolbox"]),
        ("hevc", 1920, 1080, ["-hwaccel", "videotoolbox"]),
        ("hevc", 3840, 2160, ["-hwaccel", "videotoolbox"]),
    ],
)
def test_proxy_decoder_follows_the_source_on_macos(
    codec: str, width: int, height: int, expected: list[str]
) -> None:
    assert proxy_decode_args("darwin", _video(codec, width, height)) == expected
    assert proxy_decode_args("linux", _video(codec, width, height)) == []


@pytest.mark.usefixtures("require_ffprobe")
def test_proxy_packets_keep_the_scrubbing_contract(
    tmp_path: Path, media_factory: Callable[..., Path]
) -> None:
    """Half-second GOPs, no reordering, constant 30 fps and the BT.709 matrix, off the file."""
    source = media_factory("proxy_contract.mp4", seconds=2.0, size="640x360", with_audio=False)
    out = generate_proxy(source, tmp_path / "proxy.mp4", height=120)
    ffprobe = ["ffprobe", "-v", "error", "-select_streams", "v:0", "-of", "csv=p=0"]
    rows = run([*ffprobe, "-show_entries", "packet=pts,dts,duration,flags", str(out)]).split()
    packets = [row.split(",") for row in rows]
    assert len(packets) == 60
    assert [i for i, packet in enumerate(packets) if "K" in packet[3]] == [0, 15, 30, 45]
    assert all(packet[0] == packet[1] for packet in packets)
    assert len({packet[2] for packet in packets}) == 1
    assert run([*ffprobe, "-show_entries", "stream=color_space", str(out)]).strip() == "bt709"


@pytest.mark.skipif(sys.platform != "darwin", reason="VideoToolbox is macOS only")
@pytest.mark.usefixtures("require_ffprobe")
def test_the_decoder_does_not_change_the_proxy(
    tmp_path: Path, media_factory: Callable[..., Path]
) -> None:
    """Why a decoder choice needs no ``PROXY_ENCODE_VERSION`` bump: the bytes are the same."""
    source = media_factory("proxy_decoders.mp4", seconds=1.0, size="640x360", with_audio=False)
    software = generate_proxy(source, tmp_path / "sw.mp4", video=_video("h264", 640, 360))
    hardware = generate_proxy(source, tmp_path / "hw.mp4", video=_video("hevc", 640, 360))
    assert software.read_bytes() == hardware.read_bytes()


# --- a transcode that reports, and can be stopped ---------------------------------


def _slow_transcode() -> list[str]:
    """A transcode paced at realtime, so ten seconds of picture takes ten seconds."""
    source = ["-re", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=30:d=10"]
    return [find_ffmpeg(), "-y", *source, "-f", "null", "-"]


def test_run_transcode_reports_how_far_it_has_got(tmp_path: Path) -> None:
    seen: list[float] = []
    source = ["-f", "lavfi", "-i", "color=c=black:s=64x64:r=30:d=2"]
    run_transcode([find_ffmpeg(), "-y", *source, "-f", "null", "-"], on_progress=seen.append)
    assert seen[-1] == pytest.approx(2.0, abs=0.1)
    assert seen == sorted(seen)


def test_run_transcode_stops_when_cancelled() -> None:
    cancelled = Event()
    started = time.monotonic()
    with pytest.raises(FFmpegCancelledError):
        run_transcode(
            _slow_transcode(), on_progress=lambda _seconds: cancelled.set(), cancelled=cancelled
        )
    assert time.monotonic() - started < 5.0


def test_run_transcode_times_out() -> None:
    with pytest.raises(FFmpegError, match="Timed out after"):
        run_transcode(_slow_transcode(), timeout=0.5)


def test_run_transcode_carries_ffmpegs_own_error(tmp_path: Path) -> None:
    with pytest.raises(FFmpegError, match="No such file"):
        run_transcode([find_ffmpeg(), "-i", str(tmp_path / "gone.mp4"), "-f", "null", "-"])


# --- a file that ends before its stated duration --------------------------------


def test_extract_frame_with_no_frame_written_raises(tmp_path: Path) -> None:
    """ffmpeg exits 0 and writes nothing when the seek lands past the last decodable frame."""
    source = tmp_path / "clip.mp4"
    source.write_bytes(b"\x00")

    def _runner(_argv: Sequence[str]) -> str:
        return "Output file is empty, nothing was encoded"

    with pytest.raises(FFmpegError, match="ends before that point"):
        extract_frame(source, tmp_path / "still.png", time_seconds=18.988, runner=_runner)


def test_generate_thumbnails_leaves_out_a_frame_past_the_real_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Nike set's truncated clip states 21.1 s and decodes 17.8 s: its fifth thumbnail
    (18.99 s) was listed on the asset without ever being written."""
    source = tmp_path / "clip.mp4"
    source.write_bytes(b"\x00")

    from framepilot_engine.media.probe import MediaInfo

    monkeypatch.setattr(
        "framepilot_engine.media.derive.inspect_media",
        lambda _p, *, timeout=None: MediaInfo(path=str(source), duration_seconds=21.098),
    )

    def _runner(argv: Sequence[str]) -> str:
        if float(argv[argv.index("-ss") + 1]) < 17.8:
            Path(argv[-1]).write_bytes(b"png")
        return ""

    paths = generate_thumbnails(source, tmp_path / "thumbs", count=5, runner=_runner)

    assert [p.name for p in paths] == [f"thumb_00{i}.png" for i in range(4)]
    assert all(p.exists() for p in paths)
