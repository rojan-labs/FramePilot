"""The active-picture detector: baked black bars, and everything that only looks like them.

Frames are synthetic brightest-channel arrays (0..255), 200 lines by 320 columns, so every
expected rectangle below is the bar depth divided by 200 or 320.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from framepilot_engine.analysis.picture_area import (
    FULL_FRAME,
    Brightness,
    PictureArea,
    detect_picture_area,
    measure_picture_area,
    sample_times,
)
from framepilot_engine.media.ffmpeg import FFmpegError

HEIGHT = 200
WIDTH = 320


def _black() -> Brightness:
    return np.zeros((HEIGHT, WIDTH), dtype=np.uint8)


def _letterboxed(bar: int, level: int = 140) -> Brightness:
    frame = _black()
    frame[bar : HEIGHT - bar, :] = level
    return frame


def test_letterbox_is_measured_to_the_line() -> None:
    area = detect_picture_area([_letterboxed(25), _letterboxed(25, level=60)])

    assert area == PictureArea(x=0.0, y=0.125, width=1.0, height=0.75)


def test_pillarbox_is_measured_to_the_column() -> None:
    frame = _black()
    frame[:, 40:280] = 140

    assert detect_picture_area([frame, frame]) == PictureArea(x=0.125, y=0.0, width=0.75, height=1)


def test_a_full_frame_picture_has_no_bars() -> None:
    frame = np.full((HEIGHT, WIDTH), 90, dtype=np.uint8)

    assert detect_picture_area([frame, frame, frame]) == FULL_FRAME


def test_a_dark_scene_with_a_light_moving_through_it_has_no_bars() -> None:
    """Night footage: each frame is mostly black, but the lit part is somewhere else in each."""
    frames = []
    for top in range(0, HEIGHT, 20):
        frame = _black()
        frame[top : top + 20, 100:300] = 120
        frames.append(frame)

    assert detect_picture_area(frames) == FULL_FRAME


def test_a_dark_scene_that_ramps_up_from_black_has_no_bars() -> None:
    """A vignette or a night sky: dark at both ends, but with no straight edge anywhere."""
    frame = _black()
    for line in range(HEIGHT):
        depth = min(line, HEIGHT - 1 - line)
        lit = min(WIDTH, depth * 5)
        start = (WIDTH - lit) // 2
        frame[line, start : start + lit] = 100

    assert detect_picture_area([frame, frame]) == FULL_FRAME


def test_a_dark_floor_under_a_level_horizon_is_not_a_bar() -> None:
    """One black side with a hard edge: bars come in pairs."""
    frame = np.full((HEIGHT, WIDTH), 120, dtype=np.uint8)
    frame[160:, :] = 4

    assert detect_picture_area([frame, frame]) == FULL_FRAME


def test_a_title_card_that_is_mostly_black_has_no_bars() -> None:
    """White words on black, with nothing else in the file."""
    frame = _black()
    frame[90:110, 60:260:4] = 255

    assert detect_picture_area([frame, frame]) == FULL_FRAME


def test_a_title_card_does_not_hide_the_bars_of_the_footage_around_it() -> None:
    card = _black()
    card[90:110, 60:260:4] = 255

    assert detect_picture_area([card, _letterboxed(25), _black()]).height == 0.75


def test_a_product_shot_on_black_is_not_claimed() -> None:
    """Black on all four sides reads the same as an object photographed on black."""
    frame = _black()
    frame[50:150, 80:240] = 180

    assert detect_picture_area([frame, frame]) == FULL_FRAME


def test_an_entirely_black_source_has_no_bars() -> None:
    assert detect_picture_area([_black(), _black()]) == FULL_FRAME


def test_a_logo_in_the_bar_does_not_hide_the_bars() -> None:
    frame = _letterboxed(25)
    frame[8:18, 280:310] = 230

    assert detect_picture_area([frame, frame]) == PictureArea(
        x=0.0, y=0.125, width=1.0, height=0.75
    )


def test_two_lines_of_encoder_padding_are_not_bars() -> None:
    assert detect_picture_area([_letterboxed(2), _letterboxed(2)]) == FULL_FRAME


def test_no_frames_is_an_error_rather_than_a_default() -> None:
    with pytest.raises(ValueError, match="At least one frame"):
        detect_picture_area([])


# --- Sampling a file -------------------------------------------------------------


def _ppm(frame: Brightness) -> bytes:
    height, width = frame.shape
    return f"P6\n{width} {height}\n255\n".encode() + np.repeat(frame, 3).tobytes()


def test_a_video_is_sampled_across_its_whole_length() -> None:
    seeks: list[str] = []

    def runner(argv: object) -> bytes:
        args = list(argv)  # type: ignore[call-overload]
        seeks.append(args[args.index("-ss") + 1])
        return _ppm(_letterboxed(25))

    area = measure_picture_area(Path("/film.mp4"), duration=100.0, runner=runner)

    assert area == PictureArea(x=0.0, y=0.125, width=1.0, height=0.75)
    assert (len(seeks), seeks[0], seeks[-1]) == (12, "3.000", "97.000")
    assert sample_times(100.0)[0] == 3.0


def test_a_still_is_read_once_without_seeking() -> None:
    calls: list[list[str]] = []

    def runner(argv: object) -> bytes:
        calls.append(list(argv))  # type: ignore[call-overload]
        return _ppm(_letterboxed(25))

    area = measure_picture_area(Path("/still.png"), duration=0.0, is_image=True, runner=runner)

    assert area.height == 0.75
    assert len(calls) == 1 and "-ss" not in calls[0]


def test_too_few_decoded_frames_is_an_error_rather_than_a_full_frame() -> None:
    answers = iter([_ppm(_letterboxed(25)), _ppm(_letterboxed(25)), *[b""] * 10])

    with pytest.raises(FFmpegError, match="Only 2 of 12 sampled frames decoded"):
        measure_picture_area(Path("/cut-off.mp4"), duration=9.0, runner=lambda _argv: next(answers))
