"""Encoder selection (plan/system-mission P7.4)."""

from __future__ import annotations

from collections.abc import Sequence

import pytest

from framepilot_engine.media.ffmpeg import FFmpegError
from framepilot_engine.render.encoders import (
    choose_encoder,
    hardware_encoder_opens,
    hardware_encoding_enabled,
    parse_encoder_list,
    reset_probe_cache,
)

SAMPLE = """Encoders:
 V..... = Video
 ------
 V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)
 V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)
 V....D libx265              libx265 H.265 / HEVC (codec hevc)
 A....D aac                  AAC (Advanced Audio Coding)
"""


def test_parses_video_encoder_names_only() -> None:
    assert parse_encoder_list(SAMPLE) == {"libx264", "h264_videotoolbox", "libx265"}


def test_prefers_hardware_when_available_and_allowed() -> None:
    choice = choose_encoder("h264", available={"libx264", "h264_videotoolbox"}, allow_hardware=True)
    assert choice.name == "h264_videotoolbox" and choice.hardware is True and choice.preset is None
    assert "-movflags" in choice.ffmpeg_params and "-allow_sw" in choice.ffmpeg_params


def test_falls_back_to_software_with_a_quality_preset() -> None:
    choice = choose_encoder("hevc", quality="high", available={"libx265"}, allow_hardware=True)
    assert (choice.name, choice.hardware, choice.preset) == ("libx265", False, "slow")
    assert choice.ffmpeg_params[-2:] == ["-tag:v", "hvc1"]
    fast = choose_encoder("h264", quality="low", available={"libx264"}, allow_hardware=False)
    assert fast.preset == "veryfast" and "-tag:v" not in fast.ffmpeg_params


def test_env_toggle_disables_hardware() -> None:
    assert hardware_encoding_enabled({"FRAMEPILOT_HW_ENCODE": "0"}) is False
    assert hardware_encoding_enabled({}) is True
    choice = choose_encoder(
        "h264", available={"h264_videotoolbox", "libx264"}, allow_hardware=False
    )
    assert choice.name == "libx264"


def test_rejects_an_unknown_codec() -> None:
    with pytest.raises(ValueError):
        choose_encoder("av1", available=set())


def test_a_listed_hardware_encoder_that_cannot_open_is_skipped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ffmpeg 9 lists NVENC with no NVIDIA driver; the export must not pick it."""
    monkeypatch.setattr(
        "framepilot_engine.render.encoders._moviepy_ffmpeg_binary", lambda: "ffmpeg"
    )
    monkeypatch.setattr(
        "framepilot_engine.render.encoders.available_encoders",
        lambda: {"libx264", "h264_nvenc", "h264_qsv"},
    )
    opened: list[str] = []

    def runner(argv: Sequence[str]) -> str:
        name = argv[argv.index("-c:v") + 1]
        opened.append(name)
        if name == "h264_nvenc":
            raise FFmpegError("Cannot load libcuda.so.1")
        return ""

    monkeypatch.setattr("framepilot_engine.render.encoders.run", lambda argv, timeout: runner(argv))
    reset_probe_cache()
    try:
        choice = choose_encoder("h264", allow_hardware=True)
        assert choice.name == "h264_qsv"
        # Preference order, stopping at the first that opens.
        assert opened == ["h264_nvenc", "h264_qsv"]
    finally:
        reset_probe_cache()


def test_with_no_hardware_encoder_opening_the_export_is_software(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "framepilot_engine.render.encoders._moviepy_ffmpeg_binary", lambda: "ffmpeg"
    )
    assert (
        hardware_encoder_opens(
            "h264_nvenc", lambda argv: (_ for _ in ()).throw(FFmpegError("no device"))
        )
        is False
    )
    assert hardware_encoder_opens("h264_qsv", lambda argv: "") is True
