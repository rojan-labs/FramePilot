"""MoviePy opens iPhone HDR footage (the "Could not compile the timeline for a frame" bug).

The fixture is MoviePy's own ``ffmpeg -i`` output for a real iPhone 16 Pro HDR clip (the
location line removed): Dolby Vision, a -90° display matrix, an ambient-viewing side-data
line with no colon, AAC + an undecodable APAC spatial-audio track, and Apple metadata
tracks. Every such clip failed to open, so it could neither be exported nor looked at.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from moviepy.video.io.ffmpeg_reader import FFmpegInfosParser

from framepilot_engine.render.moviepy_compat import (
    MOVIEPY_PARSE,
    MOVIEPY_PARSE_METADATA_FIELD_VALUE,
    MOVIEPY_VIDEO_METADATA_TYPE_CASTING,
    split_side_data_line,
    without_chapters,
)

FIXTURE = Path(__file__).parent / "fixtures" / "iphone_hdr_ffmpeg_i.txt"
#: MoviePy's own ``ffmpeg -i`` output for "The Intro (Version B).wav", the coffee ad's music,
#: bounced from Logic Pro with one chapter ("Tempo: 140.0"); the umid line removed.
ONE_CHAPTER_FIXTURE = Path(__file__).parent / "fixtures" / "logic_wav_one_chapter_ffmpeg_i.txt"


def _parse(infos: str) -> dict[str, object]:
    result: dict[str, object] = FFmpegInfosParser(infos, "/footage/IMG_0001.MOV").parse()
    return result


def test_the_captured_iphone_output_breaks_moviepys_own_parser(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Proves the fixture reproduces the field bug, so the next test is not vacuous."""
    monkeypatch.setattr(
        FFmpegInfosParser, "parse_metadata_field_value", MOVIEPY_PARSE_METADATA_FIELD_VALUE
    )

    with pytest.raises(TypeError):
        _parse(FIXTURE.read_text())


def test_iphone_hdr_footage_parses_with_rotation_size_and_its_readable_audio() -> None:
    infos = _parse(FIXTURE.read_text())

    assert infos["duration"] == pytest.approx(15.35)
    assert infos["video_size"] == [3840, 2160]
    assert infos["video_rotation"] == pytest.approx(90.0)
    assert infos["video_fps"] == pytest.approx(59.94)
    assert infos["audio_found"] is True
    # The default audio is the AAC track; the APAC spatial track is never chosen.
    assert infos["default_audio_stream_number"] == 1
    assert infos["audio_fps"] == 48000


def test_a_side_data_line_without_a_colon_becomes_its_own_field() -> None:
    assert split_side_data_line(
        "        Ambient Viewing Environment, ambient_illuminance=314.0, ambient_light_x=0.3"
    ) == ("Ambient Viewing Environment", "ambient_illuminance=314.0, ambient_light_x=0.3")
    assert split_side_data_line("        Mastering Display Metadata") == (
        "Mastering Display Metadata",
        "",
    )


def test_lines_moviepy_already_handles_are_left_to_it() -> None:
    assert split_side_data_line("        displaymatrix: rotation of -90.00 degrees") is None
    assert split_side_data_line("                        : a continued comment line") is None
    assert split_side_data_line("   ") is None


def test_a_one_chapter_wav_breaks_moviepys_own_parser(monkeypatch: pytest.MonkeyPatch) -> None:
    """Proves the fixture reproduces the chapter bug, so the next test is not vacuous."""
    monkeypatch.setattr(FFmpegInfosParser, "parse", MOVIEPY_PARSE)

    with pytest.raises(IndexError):
        _parse(ONE_CHAPTER_FIXTURE.read_text())


def test_a_one_chapter_wav_parses_with_its_duration_and_audio() -> None:
    infos = _parse(ONE_CHAPTER_FIXTURE.read_text())

    assert infos["duration"] == pytest.approx(13.71)
    assert infos["audio_found"] is True
    assert infos["audio_fps"] == 44100
    assert infos["video_found"] is False


def test_only_the_chapters_section_is_left_out() -> None:
    infos = "\n".join(
        [
            "Input #0, wav, from 'a.wav':",
            "  Duration: 00:00:13.71, bitrate: 1414 kb/s",
            "  Chapters:",
            "    Chapter #0:0: start 0.000000, end 13.714286",
            "      Metadata:",
            "        title           : Tempo: 140.0",
            "  Stream #0:0: Audio: pcm_s16le, 44100 Hz, stereo, s16, 1411 kb/s",
            "    Metadata:",
            "      title           : kept",
        ]
    )

    assert without_chapters(infos).splitlines() == [
        "Input #0, wav, from 'a.wav':",
        "  Duration: 00:00:13.71, bitrate: 1414 kb/s",
        "  Stream #0:0: Audio: pcm_s16le, 44100 Hz, stereo, s16, 1411 kb/s",
        "    Metadata:",
        "      title           : kept",
    ]


#: ffmpeg 9's ``ffmpeg -i`` output for a 96x72 clip with a clockwise quarter-turn display matrix
#: (``tests/px4_parity_frames.py``'s ``rotation=90``), printed under ``Side data:``.
FFMPEG9_ROTATED_FIXTURE = Path(__file__).parent / "fixtures" / "rotated_ffmpeg9_i.txt"


def test_ffmpeg9_rotation_is_lost_by_moviepys_own_casting(monkeypatch: pytest.MonkeyPatch) -> None:
    """Proves the fixture reproduces the gap, so the next test is not vacuous."""
    monkeypatch.setattr(
        FFmpegInfosParser, "video_metadata_type_casting", MOVIEPY_VIDEO_METADATA_TYPE_CASTING
    )

    assert "video_rotation" not in _parse(FFMPEG9_ROTATED_FIXTURE.read_text())


def test_ffmpeg9_display_matrix_reads_as_the_rotation_ffmpeg8_gave() -> None:
    infos = _parse(FFMPEG9_ROTATED_FIXTURE.read_text())

    assert infos["video_rotation"] == pytest.approx(90.0)
    assert infos["video_size"] == [96, 72]
