"""MoviePy's ``Resize`` with a large picture's three channels resized at the same time.

WHY: a layer that moves, zooms or is drawn at another size than its source is resized on every
frame, and Pillow does it on one core: 80 ms to draw 1080p footage at 4K, the longest single step
of a layered 4K export. Three threads take 40 ms, for about 5% more of the export's CPU.

**Same pixels, by construction.** Pillow resizes an RGB picture one channel at a time in all but
name: its loops give each output channel a sum over that channel alone, with the same weights and
the same rounding as they give a single-channel picture. Splitting by channel also leaves the
order of Pillow's two passes alone, which splitting a picture into bands does not (Pillow 13
changed it). ``test_channel_resize.py`` holds the two equal.

The threads live for one resize, so there is nothing to shut down.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import numpy as np
from moviepy.video.fx.Resize import Resize
from PIL import Image

_CHANNELS = 3
#: Pixels in and out together. Below this a resize takes a few milliseconds and threads save none.
_MIN_PIXELS = 1_000_000


class ChannelResize(Resize):  # type: ignore[misc]
    """``moviepy.video.fx.Resize``, using three cores for a large RGB picture."""

    def resizer(self, pic: np.ndarray, new_size: Any) -> np.ndarray:
        width, height = map(int, new_size)
        rgb = pic.dtype == np.uint8 and pic.shape[2:] == (_CHANNELS,)
        if not rgb or pic.shape[0] * pic.shape[1] + width * height < _MIN_PIXELS:
            unsplit: np.ndarray = super().resizer(pic, new_size)
            return unsplit
        resized = np.empty((height, width, _CHANNELS), np.uint8)

        def resize_channel(channel: int) -> None:
            plane = Image.fromarray(np.ascontiguousarray(pic[:, :, channel]))
            resized[:, :, channel] = np.asarray(
                plane.resize((width, height), Image.Resampling.LANCZOS)
            )

        with ThreadPoolExecutor(_CHANNELS) as threads:
            list(threads.map(resize_channel, range(_CHANNELS)))
        return resized


__all__ = ["ChannelResize"]
