"""PX2.3: the preview's text rasters are the export's own Pillow rasters, byte for byte."""

from __future__ import annotations

import base64
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from framepilot_engine.config import Settings
from framepilot_engine.render.captions import render_caption_image
from framepilot_engine.render.compiler import baseline_caption_position
from framepilot_engine.render.shape_raster import rasterize_shape
from framepilot_engine.render.text_overlay import rasterize_text_overlay
from framepilot_engine.service import create_app


def _pixels(body: dict[str, object]) -> np.ndarray:
    raw = base64.b64decode(str(body["rgba_base64"]))
    return np.frombuffer(raw, dtype=np.uint8).reshape(int(body["height"]), int(body["width"]), 4)  # type: ignore[call-overload]


def test_text_raster_is_the_compilers_raster(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    params = {"text": "Title card", "color": "#ffcc00", "xPercent": 25}
    response = client.post(
        "/preview/text-raster",
        json={"kind": "text", "params": params, "frame_width": 1280, "frame_height": 720},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    expected = rasterize_text_overlay("Title card", params, 1280, 720)
    assert np.array_equal(_pixels(body), expected)
    assert body["x"] is None and body["y"] is None


def test_a_turning_titles_raster_is_the_rotation_safe_square(tmp_path: Path) -> None:
    """EL2b.4: the monitor asks for, and gets, the square the export turns a title inside."""
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    params = {"text": "Title card", "color": "#ffcc00"}
    response = client.post(
        "/preview/text-raster",
        json={
            "kind": "text",
            "params": params,
            "rotates": True,
            "frame_width": 1280,
            "frame_height": 720,
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    expected = rasterize_text_overlay("Title card", params, 1280, 720, rotates=True)
    assert np.array_equal(_pixels(body), expected)
    tight = rasterize_text_overlay("Title card", params, 1280, 720)
    assert expected.shape[0] == expected.shape[1] > max(tight.shape[:2])
    # The glyphs sit in the middle: the square's centre is the tight raster's centre.
    top = (expected.shape[0] - tight.shape[0]) // 2
    left = (expected.shape[1] - tight.shape[1]) // 2
    assert np.array_equal(expected[top : top + tight.shape[0], left : left + tight.shape[1]], tight)


def test_caption_raster_carries_the_exports_paste_position(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    response = client.post(
        "/preview/text-raster",
        json={"kind": "caption", "text": "hello there", "frame_width": 1280, "frame_height": 720},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    expected = render_caption_image("hello there", 1280, 720)
    assert np.array_equal(_pixels(body), expected)
    x, y = baseline_caption_position(1280, 720, expected.shape[1], expected.shape[0])
    assert (body["x"], body["y"]) == (x, y)


_SHAPE = {
    "shape": "rounded-rect",
    "x": 40,
    "y": 60,
    "width": 30,
    "height": 20,
    "fill": "#FFD40066",
    "stroke": "#FFD400",
    "strokeWidth": 0.8,
    "strokeStyle": "solid",
    "cornerRadius": 12,
}


def test_shape_raster_is_the_exports_raster_and_bounds(tmp_path: Path) -> None:
    # The monitor draws exactly what the export composites (plan/elements EL4a, ADR 0190).
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    for rotates in (False, True):
        response = client.post(
            "/preview/text-raster",
            json={
                "kind": "shape",
                "params": _SHAPE,
                "frame_width": 1280,
                "frame_height": 720,
                "rotates": rotates,
            },
        )
        assert response.status_code == 200, response.text
        body = response.json()
        image, bounds = rasterize_shape(_SHAPE, 1280, 720, rotates=rotates)
        assert np.array_equal(_pixels(body), np.asarray(image))
        assert (body["x"], body["y"]) == (bounds.x, bounds.y)
        assert (body["width"], body["height"]) == (bounds.width, bounds.height)


def test_refuses_a_shape_that_cannot_be_drawn_with_the_validators_words(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    response = client.post(
        "/preview/text-raster",
        json={
            "kind": "shape",
            "params": {**_SHAPE, "fill": None, "stroke": None},
            "frame_width": 1280,
            "frame_height": 720,
        },
    )
    assert response.status_code == 422
    assert "draws nothing" in response.text


def test_refuses_empty_text_and_bad_sizes(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    empty = client.post(
        "/preview/text-raster",
        json={"kind": "caption", "text": "  ", "frame_width": 1280, "frame_height": 720},
    )
    assert empty.status_code == 422
    huge = client.post(
        "/preview/text-raster",
        json={"kind": "text", "params": {"text": "x"}, "frame_width": 9000, "frame_height": 720},
    )
    assert huge.status_code == 422


# --- styled captions: the export's own caption layer, sampled at one frame -----------------------

_WORDS = [
    {"word": "top", "start": 1.0, "end": 1.3},
    {"word": "1%", "start": 1.3, "end": 1.6},
    {"word": "of", "start": 1.6, "end": 1.8},
    {"word": "motion", "start": 1.8, "end": 2.4},
]


def _export_caption(style: Mapping[str, object], at: float, size: tuple[int, int]) -> np.ndarray:
    """What the export burns for one styled cue at ``at``, over black."""
    from framepilot_engine.render.compiler import caption_overlay_frames
    from framepilot_engine.timeline.models import Project

    cue = {
        "id": "cue",
        "assetId": "__caption__",
        "trackId": "captions",
        "start": 1.0,
        "end": 2.5,
        "sourceStart": 0,
        "sourceEnd": 1.5,
        "effects": [],
        "captionCue": {"text": "top 1% of motion", "words": _WORDS},
    }
    project = Project.model_validate(
        {
            "id": "p",
            "name": "p",
            "fps": 30,
            "resolution": {"width": size[0], "height": size[1]},
            "assets": [],
            "timeline": {
                "tracks": [
                    {"id": "captions", "type": "caption", "clips": [cue], "captionStyle": style}
                ]
            },
            "transcript": [],
        }
    )
    (frame,) = caption_overlay_frames(project, size, [at])
    return frame


def _preview_caption(
    client: TestClient, style: Mapping[str, object], at: float, size: tuple[int, int]
) -> tuple[dict[str, object], np.ndarray]:
    """The monitor's raster for the same cue, composited over black as the preview does."""
    response = client.post(
        "/preview/text-raster",
        json={
            "kind": "caption",
            "text": "top 1% of motion",
            "track_style": style,
            "words": _WORDS,
            "clip_start": 1.0,
            "clip_end": 2.5,
            "frame_time": at,
            "frame_width": size[0],
            "frame_height": size[1],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    rgba = _pixels(body).astype(np.float64)
    frame = np.zeros((size[1], size[0], 3), dtype=np.float64)
    x, y = int(body["x"]), int(body["y"])
    h, w = rgba.shape[:2]
    # Clip the raster to the frame, as a GPU draw at a negative or overhanging offset does.
    fx0, fy0 = max(0, x), max(0, y)
    fx1, fy1 = min(size[0], x + w), min(size[1], y + h)
    part = rgba[fy0 - y : fy1 - y, fx0 - x : fx1 - x]
    frame[fy0:fy1, fx0:fx1] = part[:, :, :3] * (part[:, :, 3:4] / 255.0)
    return body, frame


def _assert_matches_export(
    client: TestClient, style: Mapping[str, object], at: float, size: tuple[int, int]
) -> dict[str, object]:
    body, preview = _preview_caption(client, style, at, size)
    exported = _export_caption(style, at, size).astype(np.float64)
    # MoviePy truncates the blend to uint8; the preview composites in float. One level apart.
    assert np.abs(preview - exported).max() <= 1.0
    assert (exported > 0).sum() > 200  # the caption was actually drawn
    return body


def test_styled_caption_is_the_exports_caption_at_that_frame(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    # Run fb90e58d's style: placed, shadowed, accented, per-word slide-up.
    style = {
        "fontFamily": "Anton",
        "fontScale": 2.2,
        "xPercent": 50,
        "yPercent": 64,
        "maxWidthPercent": 80,
        "shadow": {"color": "#00000099", "blur": 0.3, "offsetX": 0, "offsetY": 0.06},
        "accent": {"mode": "keywords", "keywords": ["1%"], "color": "#e8b64a", "fontScale": 1.15},
        "animation": {"in": {"type": "slide-up", "duration": 0.25}, "perWord": True},
    }
    # Mid-entrance of "1%" and at rest: the motion is the export's, frame for frame.
    body = _assert_matches_export(client, style, 1.4, (288, 512))
    assert body["animated"] is True
    _assert_matches_export(client, style, 2.2, (288, 512))


def test_static_and_rotated_styles_match_and_say_they_are_static(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    static = {"fontFamily": "Inter", "fontWeight": 800, "position": "bottom"}
    body = _assert_matches_export(client, static, 1.5, (640, 360))
    assert body["animated"] is False
    _assert_matches_export(
        client, {"fontFamily": "Inter", "rotation": -8, "yPercent": 40}, 1.5, (640, 360)
    )


def test_a_frosted_chip_carries_its_coverage_and_sigma(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    style = {"templateId": "glass"}
    body, _ = _preview_caption(client, style, 1.5, (640, 360))
    assert body["backdrop_base64"] is not None
    assert float(body["backdrop_sigma_px"]) > 0  # type: ignore[arg-type]
    coverage = np.frombuffer(base64.b64decode(str(body["backdrop_base64"])), dtype=np.uint8)
    assert coverage.size == int(body["width"]) * int(body["height"])  # type: ignore[call-overload]
    assert np.max(coverage) == 255


def test_a_styled_caption_without_its_span_is_refused(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    response = client.post(
        "/preview/text-raster",
        json={
            "kind": "caption",
            "text": "hi",
            "track_style": {"fontFamily": "Inter"},
            "frame_width": 640,
            "frame_height": 360,
        },
    )
    assert response.status_code == 422


# --- caption frames: one build, a window of frames, each exactly the single-frame raster ---------


def _decode_frames(body: bytes) -> tuple[dict[str, object], list[dict[str, object]]]:
    """Split ``POST /preview/caption-frames``'s binary body into its header and rasters."""
    import json
    import struct

    (length,) = struct.unpack(">I", body[:4])
    header = json.loads(body[4 : 4 + length])
    payload = body[4 + length :]
    rasters: list[dict[str, object]] = []
    for described in header["rasters"]:
        start, size = described["rgba"]
        rgba = np.frombuffer(payload[start : start + size], dtype=np.uint8).reshape(
            described["height"], described["width"], 4
        )
        backdrop = None
        if described["backdrop"] is not None:
            b_start, b_size = described["backdrop"]
            backdrop = np.frombuffer(payload[b_start : b_start + b_size], dtype=np.uint8)
        rasters.append({**described, "pixels": rgba, "coverage": backdrop})
    return header, rasters


def _frames_request(
    style: Mapping[str, object], times: list[float], size: tuple[int, int]
) -> dict[str, Any]:
    return {
        "text": "top 1% of motion",
        "track_style": style,
        "words": _WORDS,
        "clip_start": 1.0,
        "clip_end": 2.5,
        "frame_times": times,
        "frame_width": size[0],
        "frame_height": size[1],
    }


def test_caption_frames_are_the_single_frame_rasters_from_one_build(tmp_path: Path) -> None:
    """Every frame of a window is byte-identical to asking for that frame alone."""
    from framepilot_engine.render.preview_text import CAPTION_LAYER_CACHE

    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    style = {"templateId": "karaoke"}
    size = (640, 360)
    times = [1.0 + n / 30 for n in range(0, 45, 3)]
    misses_before = CAPTION_LAYER_CACHE.misses
    response = client.post("/preview/caption-frames", json=_frames_request(style, times, size))
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    header, rasters = _decode_frames(response.content)
    assert header["animated"] is True
    index = header["index"]
    assert isinstance(index, list) and len(index) == len(times)
    # One build served the whole window.
    assert CAPTION_LAYER_CACHE.misses == misses_before + 1
    for at, slot in zip(times, index, strict=True):
        single = client.post(
            "/preview/text-raster",
            json={
                "kind": "caption",
                "text": "top 1% of motion",
                "track_style": style,
                "words": _WORDS,
                "clip_start": 1.0,
                "clip_end": 2.5,
                "frame_time": at,
                "frame_width": size[0],
                "frame_height": size[1],
            },
        ).json()
        raster = rasters[slot]
        assert np.array_equal(raster["pixels"], _pixels(single)), at
        assert (raster["x"], raster["y"]) == (single["x"], single["y"])
    # The single-frame asks borrowed the same layer rather than building their own.
    assert CAPTION_LAYER_CACHE.misses == misses_before + 1


def test_cached_layer_samples_equal_a_fresh_build(tmp_path: Path) -> None:
    """The cache changes no pixel: a borrowed layer equals one built from scratch per frame."""
    from framepilot_engine.render.preview_text import CAPTION_LAYER_CACHE, styled_caption_frames

    style = {"templateId": "pop"}
    times = [1.05, 1.35, 1.35, 1.9, 2.45]
    kwargs: dict[str, Any] = {
        "text": "top 1% of motion",
        "words": _WORDS,
        "track_style": style,
        "clip_style": None,
        "clip_start": 1.0,
        "clip_end": 2.5,
        "frame_width": 480,
        "frame_height": 270,
    }
    batch = styled_caption_frames(**kwargs, frame_times=times)
    # A repeated time is the same raster, not a second copy.
    assert batch.index[1] == batch.index[2]
    for at, slot in zip(times, batch.index, strict=True):
        CAPTION_LAYER_CACHE.clear()
        (fresh,) = styled_caption_frames(**kwargs, frame_times=[at]).rasters
        assert np.array_equal(batch.rasters[slot].rgba, fresh.rgba), at
        assert (batch.rasters[slot].x, batch.rasters[slot].y) == (fresh.x, fresh.y)


def test_a_still_cue_is_one_raster_for_every_frame(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    static = {"fontFamily": "Inter", "fontWeight": 800, "position": "bottom"}
    times = [1.0 + n / 30 for n in range(20)]
    response = client.post(
        "/preview/caption-frames", json=_frames_request(static, times, (640, 360))
    )
    assert response.status_code == 200, response.text
    header, rasters = _decode_frames(response.content)
    assert header["animated"] is False
    assert len(rasters) == 1 and header["index"] == [0] * len(times)


def test_a_frosted_cue_carries_its_coverage_in_the_frames(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    response = client.post(
        "/preview/caption-frames",
        json=_frames_request({"templateId": "glass"}, [1.2, 1.5], (640, 360)),
    )
    assert response.status_code == 200, response.text
    _, rasters = _decode_frames(response.content)
    for raster in rasters:
        coverage = raster["coverage"]
        assert isinstance(coverage, np.ndarray)
        assert coverage.size == int(raster["width"]) * int(raster["height"])  # type: ignore[call-overload]
        assert float(raster["backdrop_sigma_px"]) > 0  # type: ignore[arg-type]


def test_caption_frames_stop_at_the_byte_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A window too large for one answer is cut short; the caller asks for the rest later."""
    from framepilot_engine.render import preview_text

    monkeypatch.setattr(preview_text, "MAX_CAPTION_FRAMES_BYTES", 1)
    frames = preview_text.styled_caption_frames(
        text="top 1% of motion",
        words=_WORDS,
        track_style={"templateId": "karaoke"},
        clip_style=None,
        clip_start=1.0,
        clip_end=2.5,
        frame_width=480,
        frame_height=270,
        frame_times=[1.0, 1.4, 1.9, 2.3],
    )
    # The first distinct raster is always sent, so the answer is never empty.
    assert len(frames.rasters) == 1
    assert 1 <= len(frames.index) < 4


def test_caption_frames_refuse_what_they_cannot_draw(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    unstyled = _frames_request({}, [1.2], (640, 360))
    unstyled.pop("track_style")
    assert client.post("/preview/caption-frames", json=unstyled).status_code == 422
    too_many = _frames_request({"templateId": "pop"}, [1.0] * 121, (640, 360))
    assert client.post("/preview/caption-frames", json=too_many).status_code == 422
    none = _frames_request({"templateId": "pop"}, [], (640, 360))
    assert client.post("/preview/caption-frames", json=none).status_code == 422
    empty_span = {**_frames_request({"templateId": "pop"}, [1.2], (640, 360)), "clip_end": 1.0}
    assert client.post("/preview/caption-frames", json=empty_span).status_code == 422


# --- a text overlay typing itself in (schema v28, #152) -----------------------------------------

_TYPED = {
    "text": "Type it",
    "color": "#ffcc00",
    "reveal": {"kind": "typewriter", "durationSeconds": 1.0},
}


def _typed_request(times: list[float], **extra: Any) -> dict[str, Any]:
    return {
        "params": _TYPED,
        "clip_start": 2.0,
        "clip_end": 6.0,
        "frame_times": times,
        "frame_width": 640,
        "frame_height": 360,
        **extra,
    }


def test_typed_text_frames_are_the_exports_rasters_each_sent_once(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    # Six letters over one second from 2 s: none, one, still one, three, then the whole text.
    times = [2.0, 2.05, 2.1, 2.5, 3.0, 5.0]
    response = client.post("/preview/caption-frames", json=_typed_request(times))
    assert response.status_code == 200, response.text
    header, rasters = _decode_frames(response.content)
    assert header["animated"] is True
    assert header["index"] == [0, 1, 1, 2, 3, 3]
    expected = [
        rasterize_text_overlay("Type it", _TYPED, 640, 360, revealed=count)
        for count in (0, 1, 3, None)
    ]
    for raster, want in zip(rasters, expected, strict=True):
        assert np.array_equal(np.asarray(raster["pixels"]), want)
        # The frame plan places a text overlay, so its raster carries no position.
        assert raster["x"] is None and raster["y"] is None


def test_one_frame_of_typed_text_and_the_finished_raster(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))
    size = {"kind": "text", "params": _TYPED, "frame_width": 640, "frame_height": 360}
    typing = client.post(
        "/preview/text-raster",
        json={**size, "clip_start": 2.0, "clip_end": 6.0, "frame_time": 2.5, "rotates": True},
    ).json()
    assert typing["animated"] is True
    want = rasterize_text_overlay("Type it", _TYPED, 640, 360, rotates=True, revealed=3)
    assert np.array_equal(_pixels(typing), want)
    # Without a frame time the route answers the finished text, one raster for the rest.
    finished = client.post("/preview/text-raster", json=size).json()
    assert finished["animated"] is False
    assert np.array_equal(_pixels(finished), rasterize_text_overlay("Type it", _TYPED, 640, 360))


def test_typed_text_frames_refuse_what_they_cannot_draw(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(projects_root=tmp_path)))

    def status_of(**extra: Any) -> int:
        body = _typed_request([2.0], **extra)
        return client.post("/preview/caption-frames", json=body).status_code

    assert status_of(params={"text": "  "}) == 422
    assert status_of(clip_end=2.0) == 422
    # A caption and a text overlay are different requests; one body cannot be both.
    assert status_of(text="Hello", track_style={"templateId": "bold-pop"}) == 422
