"""A loudness reading composes the timeline's sound and nothing else.

``measure_loudness`` waited 23-71 s in desktop runs for the picture of a 48 s edit to be prepared:
cut-outs, masks, titles. The sound it reads must still be the full compile's, sample for sample,
and an edit must never be answered with the sound from before it.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from framepilot_engine.media.assets import AssetIndex, index_assets
from framepilot_engine.render import compiler, video_reader
from framepilot_engine.render.compiler import compile_timeline, sound_of_tracks
from framepilot_engine.render.presets import ExportPreset
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.timeline.models import Project
from framepilot_engine.timeline.synthetic_assets import TEXT_OVERLAY_ASSET_ID
from framepilot_engine.validation import temporal_evidence
from framepilot_engine.validation.temporal_evidence import (
    LoudnessEvidenceRequest,
    acquire_temporal_evidence,
)

_FPS = 30
_SECONDS = 6
_PRESET = ExportPreset(id="sound", label="Sound", width=64, height=48, fps=_FPS)


@pytest.fixture
def media(tmp_project_dir: Path, ffmpeg_bin: str) -> Path:
    """Footage with sound, and a tone at another pitch."""
    quiet = [ffmpeg_bin, "-y", "-v", "error"]
    picture = ["-f", "lavfi", "-i", f"testsrc2=size=64x48:rate={_FPS}:duration=4"]
    voice = ["-f", "lavfi", "-i", "aevalsrc=0.4*sin(2*PI*(200+150*t)*t)|0.3*sin(900*t):d=4:s=48000"]
    subprocess.run(
        [*quiet, *picture, *voice, "-pix_fmt", "yuv420p", str(tmp_project_dir / "shot.mp4")],
        check=True,
    )
    tone = ["-f", "lavfi", "-i", f"sine=frequency=660:duration={_SECONDS}", "-ac", "2"]
    subprocess.run([*quiet, *tone, str(tmp_project_dir / "bed.wav")], check=True)
    return tmp_project_dir


def _clip(clip_id: str, asset: str, start: float, end: float, **fields: Any) -> dict[str, Any]:
    span = {"sourceStart": 0.5, "sourceEnd": 0.5 + end - start}
    return {"id": clip_id, "assetId": asset, "start": start, "end": end, **span, **fields}


def _gain(**params: Any) -> list[dict[str, Any]]:
    return [{"id": "gain", "type": "audio_gain", "params": params, "keyframes": []}]


def _track(track_id: str, kind: str, clips: list[dict[str, Any]], **fields: Any) -> dict[str, Any]:
    placed = [{**clip, "trackId": track_id} for clip in clips]
    return {"id": track_id, "type": kind, "clips": placed, **fields}


def _project(*, bed_gain_db: float = -6.0, revision: int = 1) -> Project:
    ramp = [
        {"id": "p0", "sourceTime": 0, "rate": 2.0, "easing": "linear"},
        {"id": "p1", "sourceTime": 2, "rate": 2.0, "easing": "linear"},
    ]
    compressor = {"thresholdDb": -14, "ratio": 4, "attackMs": 3, "releaseMs": 120}
    title = {"id": "words", "type": "text", "params": {"text": "HELLO"}, "keyframes": []}
    titles = [_clip("title", TEXT_OVERLAY_ASSET_ID, 0, 2, effects=[title])]
    shots = [
        _clip("plain", "shot", 0, 1, crop={"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5}),
        _clip("ramped", "shot", 1, 2, sourceEnd=2.5, speedRamp=ramp, effects=_gain(gainDb=-3)),
        _clip("backwards", "shot", 2, 3, sourceEnd=2.5, speed=-2.0),
        _clip("squeezed", "shot", 3, 4, effects=_gain(gainDb=-2, dynamics=compressor)),
        _clip("held", "shot", 4, 5, speed=0.0),
        # Reads past the end of its file.
        _clip("overrun", "shot", 5, 6, sourceStart=3.2, sourceEnd=4.2),
    ]
    duck = _gain(gainDb=bed_gain_db, duckUnderTrackIds=["cutaway"], fadeInSeconds=0.5)
    return Project.model_validate(
        {
            "id": "sound",
            "name": "Sound",
            "fps": _FPS,
            "resolution": {"width": 64, "height": 48},
            "assets": [
                {"id": "shot", "path": "shot.mp4", "kind": "video", "durationSeconds": 4},
                {"id": "bed", "path": "bed.wav", "kind": "audio", "durationSeconds": _SECONDS},
            ],
            "timeline": {
                "revision": revision,
                "tracks": [
                    _track("titles", "overlay", titles),
                    _track("cutaway", "video", [_clip("silent", "shot", 1, 2)], muted=True),
                    _track("unseen", "video", [_clip("unseen", "shot", 0, 1)], hidden=True),
                    _track("picture", "video", shots, role="dialogue"),
                    _track("music", "audio", [_clip("song", "bed", 0, 5, effects=duck)]),
                ],
            },
        }
    )


def _assets(project: Project, base: Path) -> AssetIndex:
    return index_assets([asset.model_dump() for asset in project.assets], base_dir=base)


_Samples = np.ndarray[Any, np.dtype[np.float64]]


def _read(audio: Any) -> _Samples:
    times = np.arange(_SECONDS * 48_000) / 48_000.0
    blocks = np.split(times, range(32_768, len(times), 32_768))
    return np.concatenate([audio.get_frame(block) for block in blocks])


def _samples(project: Project, base: Path, **options: Any) -> _Samples:
    composition = compile_timeline(project, _assets(project, base), _PRESET, **options)
    try:
        return _read(composition.audio)
    finally:
        close_clip_tree(composition)


def _loudness(project: Project, base: Path, role: str = "mix") -> Any:
    request = LoudnessEvidenceRequest.model_validate(
        {
            "schemaVersion": 1,
            "requestId": "loudness",
            "projectRevision": project.timeline.revision,
            "reason": "test",
            "kind": "loudness",
            "startFrame": 0,
            "endFrame": _SECONDS * _FPS,
            "channels": role,
        }
    )
    [result] = acquire_temporal_evidence(project, base, [request]).results
    assert result.kind == "loudness"
    return result.sample


def test_the_sound_is_the_full_compiles_sample_for_sample(media: Path) -> None:
    project = _project()

    alone = _samples(project, media, sound_only=True)

    assert np.abs(alone).max() > 0.1
    np.testing.assert_array_equal(alone, _samples(project, media, burn_captions=True))


@pytest.mark.parametrize("heard", ["picture", "music"])
def test_a_tracks_share_of_the_mix_is_that_track_compiled_alone(media: Path, heard: str) -> None:
    project = _project()
    isolated = project.model_copy(deep=True)
    for track in isolated.timeline.tracks:
        track.muted = track.muted or track.id != heard

    mix = compile_timeline(project, _assets(project, media), _PRESET, sound_only=True)
    try:
        # After the mix, as a loudness reading asks: the readers it shares have moved on.
        _read(mix.audio)
        share = _read(sound_of_tracks(mix, {heard}))
        assert sound_of_tracks(mix, {"cutaway", "titles"}) is None
    finally:
        close_clip_tree(mix)

    assert np.abs(share).max() > 0.01
    np.testing.assert_array_equal(share, _samples(isolated, media))


def test_the_mix_and_its_roles_are_heard_in_one_compile(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiles: list[dict[str, Any]] = []

    def counting(*args: Any, **options: Any) -> Any:
        compiles.append(options)
        return compile_timeline(*args, **options)

    monkeypatch.setattr(temporal_evidence, "compile_timeline", counting)

    assert _loudness(_project(), media) != _loudness(_project(), media, "dialogue")
    assert len(compiles) == 1 and compiles[0]["sound_only"] is True


def test_a_loudness_reading_prepares_no_picture(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("a loudness reading prepared a picture")

    monkeypatch.setattr(video_reader.ProbedVideoReader, "initialize", refuse)
    monkeypatch.setattr(compiler, "rasterize_text_overlay_layers", refuse)
    monkeypatch.setattr(compiler, "_refuse_unrenderable_masks", refuse)

    assert _loudness(_project(), media).integrated_lufs > -70
    assert _loudness(_project(), media, "dialogue").integrated_lufs > -70


def test_an_edit_is_never_answered_with_the_sound_before_it(media: Path) -> None:
    before = _loudness(_project(), media)

    # The same revision number, so only the content can tell the two apart.
    louder = _loudness(_project(bed_gain_db=12.0), media)

    assert louder.integrated_lufs > before.integrated_lufs + 1
    assert _loudness(_project(revision=2), media) == before
