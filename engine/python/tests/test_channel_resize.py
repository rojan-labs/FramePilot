"""A picture resized a channel at a time is the picture MoviePy resizes whole."""

from __future__ import annotations

import numpy as np
import pytest
from moviepy.video.fx.Resize import Resize

from framepilot_engine.render import channel_resize
from framepilot_engine.render.channel_resize import ChannelResize


def _noise(*shape: int) -> np.ndarray:
    return np.random.default_rng(5).integers(0, 256, shape, dtype=np.uint8)


@pytest.mark.parametrize(
    ("height", "width", "new_size"),
    [
        (540, 960, (1920, 1080)),
        (1080, 1920, (961, 541)),
        (1080, 1920, (1920, 700)),
        (1080, 1920, (301.7, 1080.2)),
        (1080, 1920, (1920, 1080)),
    ],
)
def test_a_large_picture_is_moviepys_to_the_pixel(
    height: int, width: int, new_size: tuple[float, float]
) -> None:
    picture = _noise(height, width, 3)
    resized = ChannelResize(new_size).resizer(picture, new_size)
    np.testing.assert_array_equal(resized, Resize(new_size).resizer(picture, new_size))
    assert resized.dtype == np.uint8
    assert resized.flags["C_CONTIGUOUS"] and resized.flags.writeable


def test_a_cropped_view_is_resized_as_its_own_pixels() -> None:
    crop = _noise(1080, 1920, 3)[11:900, 7:1500]
    np.testing.assert_array_equal(
        ChannelResize((1920, 1080)).resizer(crop, (1920, 1080)),
        Resize((1920, 1080)).resizer(crop, (1920, 1080)),
    )


@pytest.mark.parametrize("shape", [(40, 60), (40, 60, 3), (40, 60, 4)])
def test_other_pictures_take_moviepys_path(
    monkeypatch: pytest.MonkeyPatch, shape: tuple[int, ...]
) -> None:
    if shape != (40, 60, 3):
        monkeypatch.setattr(channel_resize, "_MIN_PIXELS", 0)
    picture = _noise(*shape)
    np.testing.assert_array_equal(
        ChannelResize((90, 50)).resizer(picture, (90, 50)),
        Resize((90, 50)).resizer(picture, (90, 50)),
    )
