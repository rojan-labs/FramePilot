"""MoviePy's composite, touching only the pixels each layer covers.

WHY: MoviePy 2 draws a frame by turning its background into a Pillow image, pasting or blending
every layer onto it over the WHOLE frame, and turning the result back into an array. On a 4K export
that is a 25 MB conversion for the background, one for each layer and one for the result, and a
transparent layer also paid for a frame-sized canvas and a blend of all 8.3 million pixels. Two
consequences are removed here:

* a layer with transparency is blended over only the frame region it covers (a 400 px sticker on a
  4K frame: about 5 ms a layer on an M1 Pro, the largest single cost of 20 element layers;
  plan/elements 05 section 7 budgets them at 1.3x the export without them);
* the frame stays an array. An opaque layer is copied into its rectangle, one that covers the
  frame IS the frame, and only the region under a transparent layer ever becomes a Pillow image.

**Same pixels, by construction.** Outside a transparent layer's rectangle MoviePy's canvas is
``(0, 0, 0, 0)``, and Pillow's ``alpha_composite`` copies the destination pixel unchanged wherever
the source alpha is 0 (``libImaging/AlphaComposite.c``). Inside it, each output pixel depends on
nothing but its own destination and source pixels, so blending the frame's crop with the same
``alpha_composite`` and putting it back gives every pixel MoviePy's composite gives. The frame
starts opaque, and a blend over an opaque pixel is opaque, so holding it as RGB between layers
loses nothing. An opaque paste replaces what is beneath it, so a frame-sized one leaves nothing of
it. ``test_element_layer_export.py`` and ``test_bounded_composite.py`` compare the two bit for bit.
The frame and mask fetch, their order, the mask-size fix-up and the position are MoviePy's own.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from moviepy import CompositeVideoClip
from moviepy.tools import compute_position
from PIL import Image


def _fit_mask_to_picture(mask: Image.Image, picture: Image.Image) -> Image.Image:
    """MoviePy's fix-up for a mask of another size: crop it, or pad it with 0, from the corner."""
    if mask.size == picture.size:
        return mask
    if mask.width > picture.width or mask.height > picture.height:
        return mask.crop((0, 0, picture.width, picture.height))
    padded = Image.new("L", (picture.width, picture.height), 0)
    padded.paste(mask, (0, 0))
    return padded


def _layer_image(clip: Any, pixels: np.ndarray, local_time: float) -> Image.Image:
    """The layer's picture as a Pillow image, carrying its mask as alpha when it has one."""
    picture = Image.fromarray(pixels)
    if clip.mask is None:
        return picture
    alpha = Image.fromarray((clip.mask.get_frame(local_time) * 255).astype("uint8")).convert("L")
    picture = picture.convert("RGBA")
    picture.putalpha(_fit_mask_to_picture(alpha, picture))
    return picture


def _covered_region(
    size: tuple[int, int], at: tuple[int, int], frame_size: tuple[int, int]
) -> tuple[int, int, int, int] | None:
    """``(left, top, right, bottom)`` of the frame under a layer, ``None`` when it is off it."""
    left, top = max(at[0], 0), max(at[1], 0)
    right = min(at[0] + size[0], frame_size[0])
    bottom = min(at[1] + size[1], frame_size[1])
    return None if right <= left or bottom <= top else (left, top, right, bottom)


def _compose_image_on(
    picture: Image.Image, background: Image.Image, at: tuple[int, int]
) -> Image.Image:
    """``picture`` placed ``at`` on ``background``, as MoviePy's ``compose_on`` places it."""
    x, y = at
    if picture.mode[-1] != "A" and background.mode[-1] != "A":
        background.paste(picture, (x, y))
        return background
    if background.mode[-1] != "A":
        background = background.convert("RGBA")
    if picture.mode[-1] != "A":
        picture = picture.convert("RGBA")
    region = _covered_region(picture.size, at, background.size)
    if region is None:
        # Wholly off the frame: MoviePy's canvas would be transparent everywhere.
        return background
    left, top, right, bottom = region
    covered = picture.crop((left - x, top - y, right - x, bottom - y))
    background.paste(Image.alpha_composite(background.crop(region), covered), region)
    return background


def compose_layer_on(clip: Any, background: Image.Image, t: float) -> Image.Image:
    """``clip.compose_on(background, t)``, blending over only the frame region the clip covers.

    :param clip: The layer (a MoviePy ``VideoClip``): its frame, mask and position at ``t``.
    :param background: The frame so far. The opaque path pastes into it, as MoviePy's does, and
        the transparent path blends into it (MoviePy returns a new image there; the caller keeps
        only the returned one either way).
    :param t: The composite's time; the clip reads ``t - clip.start``.
    :returns: The frame with the layer on it.
    """
    ct = t - clip.start
    picture = _layer_image(clip, clip.get_frame(ct).astype("uint8", copy=False), ct)
    at = compute_position(picture.size, background.size, clip.pos(ct), clip.relative_pos)
    return _compose_image_on(picture, background, at)


class _Frame:
    """The RGB frame being drawn: another clip's array until a layer has to write into it."""

    def __init__(self, pixels: np.ndarray) -> None:
        self._pixels = pixels
        self._owned = False

    @property
    def size(self) -> tuple[int, int]:
        return self._pixels.shape[1], self._pixels.shape[0]

    def draw(self, clip: Any, t: float) -> None:
        """Compose ``clip`` onto the frame, as :func:`compose_layer_on` composes it."""
        ct = t - clip.start
        pixels = clip.get_frame(ct).astype("uint8", copy=False)
        opaque_rgb = clip.mask is None and pixels.shape[2:] == (3,)
        picture = None if opaque_rgb else _layer_image(clip, pixels, ct)
        size = (pixels.shape[1], pixels.shape[0])
        x, y = compute_position(size, self.size, clip.pos(ct), clip.relative_pos)
        region = _covered_region(size, (x, y), self.size)
        if region is None:
            return
        left, top, right, bottom = region
        if picture is None:
            covered = pixels[top - y : bottom - y, left - x : right - x]
            if covered.shape == self._pixels.shape:
                self._pixels, self._owned = covered, False
            else:
                self._writable()[top:bottom, left:right] = covered
            return
        under = Image.fromarray(self._pixels[top:bottom, left:right])
        blended = _compose_image_on(picture, under, (x - left, y - top))
        self._writable()[top:bottom, left:right] = np.asarray(blended.convert("RGB"))

    def finished(self) -> np.ndarray:
        """The frame, packed (the encoder's ``tobytes`` gathers a view with gaps pixel by pixel).

        A layer's own array is handed on read-only: it is the decoder's last frame or a still's
        only copy, and a caller writing into it would change the frames after this one.
        """
        packed = np.ascontiguousarray(self._pixels)
        if self._owned:
            return packed
        shared = packed.view()
        shared.flags.writeable = False
        return shared

    def _writable(self) -> np.ndarray:
        if not self._owned:
            self._pixels, self._owned = self._pixels.copy(), True
        return self._pixels


class BoundedCompositeVideoClip(CompositeVideoClip):  # type: ignore[misc]
    """``moviepy.CompositeVideoClip`` whose picture is drawn by :class:`_Frame`.

    Construction, layer order and the mask composite are MoviePy's, and so is the whole frame of a
    composite with a transparent background (the export never builds one).
    """

    def __init__(self, clips: Any, size: Any = None, bg_color: Any = None, **options: Any) -> None:
        if bg_color is not None and not options.get("is_mask", False):
            # MoviePy tiles the background from this colour: as bytes, not as Python ints, a 4K
            # one is 25 MB rather than 199 MB, and needs no conversion on every frame.
            bg_color = np.asarray(bg_color, dtype=np.uint8)
        super().__init__(clips, size=size, bg_color=bg_color, **options)

    def frame_function(self, t: float) -> np.ndarray:
        if self.is_mask or self.bg.mask is not None:
            # Packed: MoviePy returns a transparent composite as a view with gaps (`finished`).
            return np.ascontiguousarray(super().frame_function(t))
        frame = _Frame(self.bg.get_frame(t - self.bg.start).astype("uint8", copy=False))
        for clip in self.playing_clips(t):
            frame.draw(clip, t)
        return frame.finished()


__all__ = ["BoundedCompositeVideoClip", "compose_layer_on"]
