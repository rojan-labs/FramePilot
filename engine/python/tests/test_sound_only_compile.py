"""A loudness reading composes the timeline's sound and nothing else.

``measure_loudness`` waited 23-71 s in desktop runs for the picture of a 48 s edit to be prepared:
cut-outs, masks, titles. The sound it reads must still be the full compile's, sample for sample,
and an edit must never be answered with the sound from before it.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from framepilot_engine.media.assets import AssetIndex, index_assets
from framepilot_engine.render import compiler, video_reader
from framepilot_engine.render.compiler import compile_timeline, sound_of_tracks, sound_project
from framepilot_engine.render.presets import ExportPreset
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.timeline.models import AudioRole, Clip, Project, Track
from framepilot_engine.timeline.synthetic_assets import SHAPE_ASSET_ID, TEXT_OVERLAY_ASSET_ID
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


@pytest.fixture
def compiles(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """The options of every compile a reading makes."""
    made: list[dict[str, Any]] = []

    def counting(*args: Any, **options: Any) -> Any:
        made.append(options)
        return compile_timeline(*args, **options)

    monkeypatch.setattr(temporal_evidence, "compile_timeline", counting)
    return made


def test_the_mix_and_its_roles_are_heard_in_one_compile(
    media: Path, compiles: list[dict[str, Any]]
) -> None:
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


_MASK = {"id": "m", "kind": "rectangle", "cx": 32, "cy": 24, "width": 30, "height": 20}


def _dressed() -> Project:
    """The project as an edit leaves it: graded, masked, titled, with a shape and a transition."""
    raw = _project().model_dump(mode="json", by_alias=True)
    titles, cutaway, _unseen, picture, _music = raw["timeline"]["tracks"]
    shape = {"id": "box", "type": "shape", "params": {"shapeId": "rectangle"}, "keyframes": []}
    titles["clips"].append({**_clip("box", SHAPE_ASSET_ID, 2, 4, effects=[shape]), "trackId": "x"})
    grade = {"id": "grade", "type": "color_grade", "params": {"exposure": 0.1}, "keyframes": []}
    wipe = {"id": "cut", "type": "transition", "params": {"kind": "fade", "duration": 0.2}}
    plain, ramped = picture["clips"][0], picture["clips"][1]
    plain["effects"] = [grade, *_gain(gainDb=-1, fadeOutSeconds=0.2)]
    plain["masks"] = [_MASK]
    plain["keyframes"] = [{"id": "k", "time": 0, "property": "scale", "value": 1.2}]
    ramped["effects"].append(wipe)
    lane = [{"id": "f0", "time": 0, "property": "gainDb", "value": -9}]
    picture["clips"][3]["effects"][0]["keyframes"] = lane
    raw["assets"].append({"id": "photo", "path": "photo.png", "kind": "image"})
    cutaway["clips"].append({**_clip("photo", "photo", 3, 4), "trackId": "cutaway"})
    raw["transcript"] = [{"word": "hi", "start": 0, "end": 1}]
    return Project.model_validate(raw)


def _track_of(project: Project, track_id: str) -> Track:
    return next(track for track in project.timeline.tracks if track.id == track_id)


def _clip_of(project: Project, clip_id: str) -> Clip:
    clips = (clip for track in project.timeline.tracks for clip in track.clips)
    return next(clip for clip in clips if clip.id == clip_id)


def _rewritten(clip_id: str, **fields: Any) -> Callable[[Project], None]:
    """An edit that sets ``fields`` (wire names) on one clip."""

    def edit(project: Project) -> None:
        for track in project.timeline.tracks:
            track.clips = [
                Clip.model_validate({**clip.model_dump(by_alias=True), **fields})
                if clip.id == clip_id
                else clip
                for clip in track.clips
            ]

    return edit


def _reeffected(clip_id: str, effect: dict[str, Any]) -> Callable[[Project], None]:
    """An edit that adds a picture effect to one clip, before the effects it has."""

    def edit(project: Project) -> None:
        kept = [e.model_dump(by_alias=True) for e in _clip_of(project, clip_id).effects]
        _rewritten(clip_id, effects=[{"id": "new", "keyframes": [], **effect}, *kept])(project)

    return edit


def _split_box(project: Project) -> None:
    titles = _track_of(project, "titles")
    box = _clip_of(project, "box")
    titles.clips.append(box.model_copy(update={"id": "box-2", "start": 3.0}))
    box.end = 3.0


def _remove(track_id: str) -> Callable[[Project], None]:
    def edit(project: Project) -> None:
        project.timeline.tracks = [t for t in project.timeline.tracks if t.id != track_id]

    return edit


def _raise_silent_tracks(project: Project) -> None:
    tracks = project.timeline.tracks
    tracks.sort(key=lambda track: track.id not in ("unseen", "titles"), reverse=True)


def _grade_the_whole_edit(project: Project) -> None:
    look = {"id": "l", "effectId": "vignette", "kind": "vignette", "start": 0, "end": 2}
    lane = Track.model_validate({"id": "fx", "type": "effect", "effectLayers": [look]})
    project.timeline.tracks.insert(0, lane)


def _bookkeeping(project: Project) -> None:
    project.timeline.revision = 99
    project.history = [{"id": "patch"}]
    project.ai_memory = {"style": "fast"}
    project.transcript = []


_PICTURE_EDITS: dict[str, Callable[[Project], None]] = {
    "colour": _reeffected("ramped", {"type": "color_grade", "params": {"exposure": 0.6}}),
    "picture effect": _reeffected("song", {"type": "blur", "params": {"radius": 4}}),
    "transition": _reeffected(
        "squeezed", {"type": "transition", "params": {"kind": "slide_left", "duration": 0.3}}
    ),
    "mask": _rewritten("squeezed", masks=[_MASK]),
    "cut-out removed": _rewritten("plain", masks=None),
    "crop": _rewritten("plain", crop=None),
    "blend": _rewritten("plain", blendMode="screen"),
    "transform": _rewritten(
        "backwards", keyframes=[{"id": "k", "time": 0, "property": "x", "value": 40}]
    ),
    "text": _rewritten("title", effects=[]),
    "shape split": _split_box,
    "titles removed": _remove("titles"),
    "hidden footage removed": _remove("unseen"),
    "silent track order": _raise_silent_tracks,
    "effect lane": _grade_the_whole_edit,
    "bookkeeping": _bookkeeping,
}


def _set_gain(clip_id: str, **params: Any) -> Callable[[Project], None]:
    def edit(project: Project) -> None:
        _clip_of(project, clip_id).effects = [
            effect.model_copy(update={"params": {**effect.params, **params}})
            if effect.type == "audio_gain"
            else effect
            for effect in _clip_of(project, clip_id).effects
        ]

    return edit


def _flag(track_id: str, **flags: Any) -> Callable[[Project], None]:
    def edit(project: Project) -> None:
        for name, value in flags.items():
            setattr(_track_of(project, track_id), name, value)

    return edit


def _drop_song(project: Project) -> None:
    _track_of(project, "music").clips = []


def _add_hit(project: Project) -> None:
    song = _clip_of(project, "song")
    hit = song.model_copy(update={"id": "hit", "start": 5.0, "end": 6.0, "source_end": 1.5})
    _track_of(project, "music").clips.append(hit)


def _relink(project: Project) -> None:
    next(asset for asset in project.assets if asset.id == "bed").path = "shot.mp4"


def _follow_the_automation(project: Project) -> None:
    _clip_of(project, "squeezed").effects[0].keyframes[0].value = 3.0


_SOUND_EDITS: dict[str, Callable[[Project], None]] = {
    "gain": _set_gain("song", gainDb=-20.0),
    "fade": _set_gain("song", fadeInSeconds=3.0),
    "clip mute": _set_gain("song", muted=True),
    "equaliser": _set_gain(
        "song", eq={"bands": [{"kind": "peaking", "frequencyHz": 660, "gainDb": -18, "q": 1}]}
    ),
    "dynamics": _set_gain("squeezed", dynamics={"thresholdDb": -40, "ratio": 10}),
    "ducking depth": _set_gain("song", duckAmountDb=-40.0),
    "ducked by another track": _set_gain("song", duckUnderTrackIds=["picture"]),
    "a silent clip the bed ducks under": _rewritten("silent", end=3),
    "automation": _follow_the_automation,
    "track mute": _flag("music", muted=True),
    "track unmute": _flag("cutaway", muted=False),
    "track shown": _flag("unseen", hidden=False),
    "speed": _rewritten("plain", speed=2.0, sourceEnd=2.5),
    "ramp": _rewritten("ramped", speedRamp=None, sourceEnd=1.5),
    "trim": _rewritten("plain", sourceStart=1.5, sourceEnd=2.5),
    "move": _rewritten("song", start=1, end=6),
    "clip removed": _drop_song,
    "clip added": _add_hit,
    "relinked asset": _relink,
}


@pytest.mark.parametrize("name", _PICTURE_EDITS)
def test_a_picture_edit_is_answered_from_the_sound_already_composed(
    media: Path, compiles: list[dict[str, Any]], name: str
) -> None:
    project = _dressed()
    before = _loudness(project, media)
    edited = project.model_copy(deep=True)
    _PICTURE_EDITS[name](edited)
    assert edited != project

    assert _loudness(edited, media) == before
    assert len(compiles) == 1
    np.testing.assert_array_equal(
        _samples(edited, media, sound_only=True), _samples(project, media, sound_only=True)
    )


@pytest.mark.parametrize("name", _SOUND_EDITS)
def test_a_sound_edit_is_heard(media: Path, compiles: list[dict[str, Any]], name: str) -> None:
    project = _dressed()
    before = _loudness(project, media)
    edited = project.model_copy(deep=True)
    _SOUND_EDITS[name](edited)

    after = _loudness(edited, media)

    assert len(compiles) == 2
    assert after != before
    temporal_evidence.COMPOSITION_CACHE.clear()
    assert _loudness(edited, media) == after


def test_a_new_role_is_read_from_a_new_compile(media: Path, compiles: list[dict[str, Any]]) -> None:
    project = _dressed()
    dialogue = _loudness(project, media, "dialogue")
    _flag("picture", role=None)(project)
    _flag("music", role=AudioRole.DIALOGUE)(project)

    assert _loudness(project, media, "dialogue") != dialogue
    assert len(compiles) == 2


def test_a_file_relinked_under_the_same_path_is_heard(
    media: Path, compiles: list[dict[str, Any]]
) -> None:
    project = _dressed()
    before = _loudness(project, media)

    # Relink repoints the project's link and leaves the project as it was (ADR 0201).
    (media / "bed.wav").rename(media / "old.wav")
    os.link(media / "shot.mp4", media / "bed.wav")

    assert _loudness(project, media) != before
    assert len(compiles) == 2


def test_an_edit_that_silences_everything_says_there_is_no_sound(media: Path) -> None:
    project = _dressed()
    for track in project.timeline.tracks:
        track.muted = True

    with pytest.raises(temporal_evidence.TemporalEvidenceError, match="no audio"):
        _loudness(project, media)


def _leaves(value: Any) -> Iterator[tuple[Any, Any]]:
    """Every scalar field in JSON ``value``, as the container holding it and its key there."""
    for key, item in list(value.items() if isinstance(value, dict) else enumerate(value)):
        if isinstance(item, dict | list):
            yield from _leaves(item)
        else:
            yield value, key


def _another(value: Any) -> Any:
    if isinstance(value, bool):
        return not value
    if isinstance(value, int | float):
        return value + 1
    return value + "x" if isinstance(value, str) else 1


def test_every_field_the_key_ignores_is_one_the_mix_does_not_read(media: Path) -> None:
    raw = _dressed().model_dump(mode="json", by_alias=True)

    def heard(project: Project) -> Project:
        return sound_project(project, {asset.id: asset.kind for asset in project.assets})

    project = _dressed()
    reference, expected = heard(project), _samples(project, media, sound_only=True)
    np.testing.assert_array_equal(_samples(reference, media, sound_only=True), expected)

    # Every field is changed in turn, and stays changed when the key does not notice it.
    ignored = []
    for holder, key in _leaves(raw):
        before = holder[key]
        holder[key] = _another(before)
        try:
            unnoticed = heard(Project.model_validate(raw)) == reference
        except ValueError:
            unnoticed = False
        if unnoticed:
            ignored.append(key)
        else:
            holder[key] = before

    assert {"exposure", "cx", "revision", "text", "locked"} <= set(ignored)
    assert not {"gainDb", "attackMs", "rate", "sourceTime", "path"} & set(ignored)
    changed = _samples(Project.model_validate(raw), media, sound_only=True)
    np.testing.assert_array_equal(changed, expected)
