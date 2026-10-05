"""A background removal on a still exports cut out (photo mattes).

A still's matte artifact is the video format with exactly one frame, and that frame holds for
every moment of the clip. Before this the export refused any matte on a still ("needs video"),
so a photo whose background the editor had removed could not be exported at all. These tests
pin the cut-out on composited pixels (``grab_frame``, the export path) at more than one instant,
the sticker rule (its own alpha times the matte, ADR 0189), edge decontamination, and the
refusals that remain: a tracked mask on a still, a matte on a title, a matte that is not the
photo's (several frames, another size, a changed file).
"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.render.frame_grab import FrameGrabError, grab_frame
from framepilot_engine.render.matte_media import RESULTS_DIR, source_content_fingerprint
from framepilot_engine.render.mattes import (
    MATTE_REMEDIES,
    MATTES_DIR,
    MatteRefusal,
    MatteRefusalCode,
    prepare_matte,
)
from framepilot_engine.render.pts_reader import video_timing
from framepilot_engine.timeline.models import AssetMedia, Clip, MatteMask, Project
from tests import matte_fixtures as fx

pytestmark = pytest.mark.usefixtures("require_ffprobe")

# The 64x36 photo fills the 640x360 frame exactly (10x): photo pixel x lands on frame 10x.
FRAME_W, FRAME_H = 640, 360
WHITE = (255, 255, 255)
RED = (255, 0, 0)
#: The matte keeps photo columns 0..31 (the subject) and removes 32..63 (the background).
SUBJECT_COLUMNS = 32
#: Frame points well inside the kept and removed halves, clear of the resize's edge blur.
KEPT = (100, 180)
REMOVED = (540, 180)


def _half_matte() -> np.ndarray:
    matte = np.zeros((fx.HEIGHT, fx.WIDTH), dtype=np.uint8)
    matte[:, :SUBJECT_COLUMNS] = 255
    return matte


def _write_photo(base: Path, *, sticker: bool = False) -> None:
    """A red photo; as a sticker, its top half is transparent (its own alpha)."""
    if not sticker:
        Image.new("RGB", (fx.WIDTH, fx.HEIGHT), RED).save(base / "photo.png")
        return
    pixels = np.zeros((fx.HEIGHT, fx.WIDTH, 4), dtype=np.uint8)
    pixels[..., 0] = 255
    pixels[fx.HEIGHT // 2 :, :, 3] = 255
    Image.fromarray(pixels, "RGBA").save(base / "photo.png")


def _artifact(base: Path, mattes: list[np.ndarray] | None = None, **extra: Any) -> dict[str, Any]:
    frames = mattes if mattes is not None else [_half_matte()]
    return fx.write_artifact(base, pts=list(range(len(frames))), mattes=frames, **extra)


def _project(
    top_clip: dict[str, Any], *, photo_media: dict[str, Any] | None = None, top: str = "overlay"
) -> Project:
    photo: dict[str, Any] = {"id": "ph", "path": "photo.png", "kind": "image"}
    photo["media"] = (
        photo_media if photo_media is not None else {"width": fx.WIDTH, "height": fx.HEIGHT}
    )
    return Project.model_validate(
        {
            "id": "p",
            "name": "p",
            "version": 1,
            "fps": 30,
            "resolution": {"width": FRAME_W, "height": FRAME_H},
            "assets": [
                {
                    "id": "bg",
                    "path": "bg.png",
                    "kind": "image",
                    "media": {"width": FRAME_W, "height": FRAME_H},
                },
                photo,
            ],
            "timeline": {
                "tracks": [
                    {"id": "top", "type": top, "clips": [{"trackId": "top", **top_clip}]},
                    {
                        "id": "v",
                        "type": "video",
                        "clips": [
                            {
                                "id": "b",
                                "assetId": "bg",
                                "trackId": "v",
                                "start": 0.0,
                                "end": 2.0,
                                "sourceStart": 0.0,
                                "sourceEnd": 2.0,
                            }
                        ],
                    },
                ]
            },
        }
    )


def _still(masks: list[dict[str, Any]], **overrides: Any) -> dict[str, Any]:
    return {
        "id": "s1",
        "assetId": "ph",
        "start": 0.0,
        "end": 2.0,
        "sourceStart": 0.0,
        "sourceEnd": 2.0,
        "effects": [],
        "keyframes": [],
        "masks": masks,
        **overrides,
    }


def _frame(project: Project, base: Path, t: float) -> Image.Image:
    grabbed = grab_frame(project, base, t, image_format="png", lossless=True)
    return Image.open(io.BytesIO(grabbed.data)).convert("RGB")


@pytest.fixture
def media(tmp_path: Path) -> Path:
    Image.new("RGB", (FRAME_W, FRAME_H), WHITE).save(tmp_path / "bg.png")
    _write_photo(tmp_path)
    return tmp_path


# --- the cut-out ---------------------------------------------------------------------------


@pytest.mark.parametrize("lane", ["overlay", "video"])
def test_a_photo_exports_cut_out_by_its_one_frame_matte(media: Path, lane: str) -> None:
    project = _project(_still([fx.matte_mask("m", _artifact(media))]), top=lane)
    # The one frame holds at every instant: two grabs a second apart cut the same way.
    for t in (0.2, 1.5):
        frame = _frame(project, media, t)
        assert frame.getpixel(KEPT) == RED
        assert frame.getpixel(REMOVED) == WHITE


def test_without_the_matte_the_photo_covers_the_frame(media: Path) -> None:
    frame = _frame(_project(_still([])), media, 1.0)
    assert frame.getpixel(KEPT) == RED
    assert frame.getpixel(REMOVED) == RED


def test_a_photo_clip_outside_the_matte_coverage_still_exports(media: Path) -> None:
    # Coverage is meaningless for a photo: every moment of it is the same picture.
    artifact = _artifact(media)
    assert artifact["coverage"] == {"sourceStart": 0.0, "sourceEnd": 1.0}
    clip = _still([fx.matte_mask("m", artifact)], sourceStart=3.0, sourceEnd=5.0)
    frame = _frame(_project(clip), media, 1.0)
    assert frame.getpixel(KEPT) == RED
    assert frame.getpixel(REMOVED) == WHITE


def test_a_sticker_keeps_its_own_alpha_times_the_matte(media: Path) -> None:
    # Own alpha: bottom half only. Matte: left half only. Only the bottom-left quarter shows.
    _write_photo(media, sticker=True)
    frame = _frame(_project(_still([fx.matte_mask("m", _artifact(media))])), media, 1.0)
    assert frame.getpixel((100, 270)) == RED
    assert frame.getpixel((100, 90)) == WHITE  # matte keeps it, own alpha removes it
    assert frame.getpixel((540, 270)) == WHITE  # own alpha keeps it, matte removes it
    assert frame.getpixel((540, 90)) == WHITE


def test_a_keyframed_matte_on_a_photo_still_animates(media: Path) -> None:
    # One matte frame for every instant, yet its own opacity keyframes still move the cut-out:
    # the stack is drawn once only when nothing in it is keyframed.
    fade_in = [
        {"id": "k0", "sourceTime": 0.0, "property": "opacity", "value": 0.0},
        {"id": "k1", "sourceTime": 2.0, "property": "opacity", "value": 1.0},
    ]
    project = _project(_still([fx.matte_mask("m", _artifact(media), keyframes=fade_in)]))
    early, late = (
        _frame(project, media, 0.2).getpixel(KEPT),
        _frame(project, media, 1.8).getpixel(KEPT),
    )
    assert isinstance(early, tuple) and isinstance(late, tuple)
    # Nearly transparent red over white early (pale), nearly opaque late (red).
    assert early[1] > 200 and late[1] < 60


def test_an_inverted_matte_on_a_photo_keeps_the_background(media: Path) -> None:
    project = _project(_still([fx.matte_mask("m", _artifact(media), invert=True)]))
    frame = _frame(project, media, 1.0)
    assert frame.getpixel(KEPT) == WHITE
    assert frame.getpixel(REMOVED) == RED


def test_a_photos_matte_edge_takes_the_foreground_colour(media: Path) -> None:
    """Decontamination runs on a still: the soft band's colour is the foreground estimate."""
    soft = _half_matte()
    soft[:, SUBJECT_COLUMNS : SUBJECT_COLUMNS + 4] = 128  # frame x 320..360 is half-transparent
    green = np.zeros((fx.HEIGHT, fx.WIDTH, 3), dtype=np.uint8)
    green[..., 1] = 255
    artifact = _artifact(media, [soft], foregrounds=[green])
    band = (340, 180)
    cleaned = _frame(_project(_still([fx.matte_mask("m", artifact)])), media, 1.0)
    raw = _frame(_project(_still([fx.matte_mask("m", artifact, decontaminate=False)])), media, 1.0)
    cleaned_px, raw_px = cleaned.getpixel(band), raw.getpixel(band)
    assert isinstance(cleaned_px, tuple) and isinstance(raw_px, tuple)
    # Half-transparent red over white is pink; with the green foreground it is a pale green.
    assert raw_px[0] > 240 and raw_px[1] < 160
    assert cleaned_px[1] > 240 and cleaned_px[0] < 160
    # Decontamination only touches the band: the kept subject stays the photo's own red.
    assert cleaned.getpixel(KEPT) == RED


# --- media checks --------------------------------------------------------------------------


def _write_record(base: Path, fingerprint: str) -> None:
    results = base / MATTES_DIR / RESULTS_DIR
    results.mkdir(parents=True, exist_ok=True)
    record = {"key": fx.KEY, "contentFingerprint": fingerprint, "sourceSamples": []}
    (results / f"{fx.KEY}.json").write_text(json.dumps(record), encoding="utf-8")


def test_a_photo_matte_with_a_matching_host_record_exports(media: Path) -> None:
    """The host's fingerprint is measurable on a photo (ffprobe says start_time N/A for one)."""
    photo = media / "photo.png"
    _write_record(media, source_content_fingerprint(photo, video_timing(photo)))
    frame = _frame(_project(_still([fx.matte_mask("m", _artifact(media))])), media, 1.0)
    assert frame.getpixel(REMOVED) == WHITE


def test_a_photo_matte_made_from_another_photo_is_refused(media: Path) -> None:
    _write_record(media, "0" * 64)
    project = _project(_still([fx.matte_mask("m", _artifact(media))]))
    remedy = MATTE_REMEDIES[MatteRefusalCode.MEDIA_CHANGED][1]
    with pytest.raises(FrameGrabError, match=remedy):
        _frame(project, media, 1.0)


def test_a_photo_matte_of_another_size_is_refused_not_stretched(media: Path) -> None:
    # The asset's measured size agrees with the matte, but the file the export decodes does not:
    # a photo whose EXIF orientation one decoder applied and the other did not. A matte made on
    # the photo turned a quarter (36x64) must not be stretched onto the 64x36 picture.
    turned = np.zeros((fx.WIDTH, fx.HEIGHT), dtype=np.uint8)
    project = _project(
        _still([fx.matte_mask("m", _artifact(media, [turned]))]),
        photo_media={"width": fx.HEIGHT, "height": fx.WIDTH},
    )
    remedy = MATTE_REMEDIES[MatteRefusalCode.SIZE_MISMATCH][1]
    with pytest.raises(FrameGrabError, match=remedy):
        _frame(project, media, 1.0)


def test_a_multi_frame_matte_on_a_photo_is_refused(media: Path) -> None:
    artifact = _artifact(media, [_half_matte(), _half_matte()])
    remedy = MATTE_REMEDIES[MatteRefusalCode.FRAME_MISALIGNED][1]
    with pytest.raises(FrameGrabError, match=remedy):
        _frame(_project(_still([fx.matte_mask("m", artifact)])), media, 1.0)


# --- what stays refused --------------------------------------------------------------------


def test_a_tracked_mask_on_a_photo_is_still_refused(media: Path) -> None:
    tracked = {
        "id": "t",
        "kind": "ellipse",
        "cx": 32,
        "cy": 18,
        "rx": 10,
        "ry": 10,
        "tracking": {
            "artifact": {"key": "b" * 64, "sha256": "c" * 64},
            "method": "perspective",
            "referenceSourceTime": 0.0,
            "constraints": [],
            "review": {"flagged": [], "approved": [], "locked": []},
        },
    }
    with pytest.raises(
        FrameGrabError,
        match="A tracked mask on clip 's1' needs video, and this clip is a still image",
    ):
        _frame(_project(_still([tracked])), media, 1.0)


def test_a_matte_on_a_title_is_still_refused(media: Path) -> None:
    title = {
        "id": "t1",
        "assetId": "__text__",
        "start": 0.0,
        "end": 2.0,
        "sourceStart": 0.0,
        "sourceEnd": 2.0,
        "effects": [
            {
                "id": "t1__text",
                "type": "text",
                "params": {"text": "HELLO", "color": "#ff0000", "fontSizePercent": 30},
                "keyframes": [],
            }
        ],
        "keyframes": [],
        "masks": [fx.matte_mask("m", _artifact(media))],
    }
    with pytest.raises(
        FrameGrabError,
        match="Background removal on clip 't1' needs video, and this clip is a title",
    ):
        _frame(_project(title), media, 1.0)


def test_a_one_frame_matte_on_video_is_still_held_to_its_coverage(media: Path) -> None:
    """Stillness comes from the asset kind, never from the frame count."""
    mask = MatteMask.model_validate(fx.matte_mask("m", _artifact(media)))
    clip = Clip.model_validate(
        {
            "id": "c",
            "assetId": "a",
            "trackId": "v",
            "start": 0.0,
            "end": 2.0,
            "sourceStart": 3.0,
            "sourceEnd": 5.0,
        }
    )
    size = AssetMedia.model_validate({"width": fx.WIDTH, "height": fx.HEIGHT})
    with pytest.raises(MatteRefusal) as caught:
        prepare_matte(mask, clip, media, size, 30.0)
    assert caught.value.code is MatteRefusalCode.OUT_OF_COVERAGE
    assert prepare_matte(mask, clip, media, size, 30.0, still=True).frames.count == 1
