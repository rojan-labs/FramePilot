"""Tests for the render driver and lifecycle (plan 2.2)."""

from __future__ import annotations

import re
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from framepilot_engine.audio.filters import LOUDNESS_PRESETS
from framepilot_engine.media.ffmpeg import find_ffprobe
from framepilot_engine.render.export_settings import AUDIO_BITRATE_KBPS, ExportSettings
from framepilot_engine.render.pipeline import (
    RenderJob,
    RenderOptions,
    RenderState,
    _apply_master_audio_pass,
    export_video,
    render,
    render_preview,
    resolve_target,
)
from framepilot_engine.render.presets import frame_target
from framepilot_engine.timeline.models import Project
from framepilot_engine.validation.render_validation import CheckStatus

#: The 9:16 1080p target the fixture projects render to (formerly the "reels" preset).
REELS = frame_target(1080, 1920, 30)


def _video_project(asset_path: str = "clip.mp4", *, seconds: float = 1.0) -> Project:
    """A one-video-track project (no audio) referencing ``asset_path``."""
    return Project.model_validate(
        {
            "id": "p1",
            "name": "T",
            "fps": 30,
            "resolution": {"width": 1080, "height": 1920},
            "assets": [{"id": "a1", "path": asset_path, "kind": "video"}],
            "timeline": {
                "tracks": [
                    {
                        "id": "v",
                        "type": "video",
                        "clips": [
                            {
                                "id": "c1",
                                "assetId": "a1",
                                "trackId": "v",
                                "start": 0.0,
                                "end": seconds,
                                "sourceStart": 0.0,
                                "sourceEnd": seconds,
                            }
                        ],
                    }
                ]
            },
        }
    )


def _place_asset(media_factory: Callable[..., Path], base: Path, name: str, **kw: Any) -> None:
    """Generate a clip and copy it into the project sandbox as ``name``."""
    src = media_factory(name, **kw)
    (base / name).write_bytes(src.read_bytes())


# --- preset resolution -------------------------------------------------------


def _portrait_project() -> Project:
    return Project.model_validate(
        {
            "id": "p",
            "name": "T",
            "fps": 30,
            "resolution": {"width": 1080, "height": 1920},
            "assets": [],
            "timeline": {"tracks": []},
        }
    )


def test_resolve_target_defaults_to_1080p_in_the_project_aspect() -> None:
    target = resolve_target(_portrait_project(), RenderOptions())
    assert (target.width, target.height, target.fps) == (1080, 1920, 30.0)
    assert target.video_codec == "libx264" and target.container == "mp4"
    assert target.effective_resolution == "1080p" and target.capped_to_source is False


def test_resolve_target_follows_settings_and_caps_at_the_sources() -> None:
    project = _portrait_project()
    hevc = resolve_target(
        project,
        RenderOptions(
            settings=ExportSettings(resolution="2160p", video_codec="hevc", container="mov")
        ),
    )
    assert (hevc.width, hevc.height, hevc.video_codec, hevc.container) == (
        2160,
        3840,
        "libx265",
        "mov",
    )
    capped_project = project.model_copy(
        update={
            "assets": [
                {
                    "id": "a",
                    "path": "a.mp4",
                    "kind": "video",
                    "media": {"width": 1920, "height": 1080},
                }
            ]
        }
    )
    capped = resolve_target(
        Project.model_validate(capped_project.model_dump(by_alias=True)),
        RenderOptions(settings=ExportSettings(resolution="2160p")),
    )
    assert (capped.width, capped.height, capped.capped_to_source) == (1080, 1920, True)


def test_unknown_settings_values_are_rejected_at_the_model() -> None:
    with pytest.raises(ValueError):
        ExportSettings(resolution="8k")


# --- failure paths (no real encode needed) -----------------------------------


def test_render_missing_asset_fails(tmp_project_dir: Path) -> None:
    job = render(_video_project("gone.mp4"), RenderOptions(), base_dir=tmp_project_dir)
    assert job.state == RenderState.FAILED
    assert job.error is not None and "gone.mp4 (a1)" in job.error and "Relink" in job.error
    assert job.output_path is None


def test_render_empty_timeline_fails(tmp_project_dir: Path) -> None:
    empty = Project.model_validate(
        {"id": "p", "name": "T", "assets": [], "timeline": {"tracks": []}}
    )
    job = render(empty, RenderOptions(), base_dir=tmp_project_dir)
    assert job.state == RenderState.FAILED
    assert job.error is not None and "empty timeline" in job.error


def test_render_output_path_traversal_fails(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False)
    job = render(
        _video_project(),
        RenderOptions(output_path="../escape.mp4"),
        base_dir=tmp_project_dir,
    )
    assert job.state == RenderState.FAILED
    assert job.error is not None and "escapes sandbox" in job.error


# --- real end-to-end renders -------------------------------------------------


@pytest.mark.usefixtures("require_ffprobe")
def test_export_video_completes_and_validates(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False)
    job = export_video(_video_project(), base_dir=tmp_project_dir, job_id="job-1")

    assert job.id == "job-1"
    assert job.state == RenderState.COMPLETED, job.error
    assert job.progress == 1.0
    assert job.output_path is not None and Path(job.output_path).is_file()
    assert job.validation is not None and job.validation.ok


@pytest.mark.usefixtures("require_ffprobe")
def test_render_respects_explicit_output_path(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False)
    job = render(
        _video_project(),
        RenderOptions(output_path="out/final.mp4"),
        base_dir=tmp_project_dir,
    )
    assert job.state == RenderState.COMPLETED, job.error
    assert job.output_path == str(tmp_project_dir / "out" / "final.mp4")


@pytest.mark.usefixtures("require_ffprobe")
def test_preview_is_downscaled(tmp_project_dir: Path, media_factory: Callable[..., Path]) -> None:
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False)
    job = render_preview(_video_project(), base_dir=tmp_project_dir)
    assert job.state == RenderState.COMPLETED, job.error
    # Preview halves the Reels frame (1080x1920 → 540x960).
    from framepilot_engine.media.probe import inspect_media

    assert job.output_path is not None
    info = inspect_media(Path(job.output_path))
    assert info.width == 540 and info.height == 960


@pytest.mark.usefixtures("require_ffprobe")
def test_render_output_frame_matches_source_color(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    """Golden-media check (frame content within tolerance, plan 2.3).

    Renders a known solid-red source and asserts a sampled output frame is red.
    A color-with-tolerance assertion is used instead of an exact frame hash so
    the test is robust to ffmpeg/codec version differences across machines while
    still proving the compile→encode pipeline preserves pixels deterministically.
    """
    import numpy as np
    from moviepy import VideoFileClip

    _place_asset(
        media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False, color="red"
    )
    job = export_video(_video_project(), base_dir=tmp_project_dir)
    assert job.state == RenderState.COMPLETED, job.error

    assert job.output_path is not None
    with VideoFileClip(job.output_path) as clip:
        frame = np.asarray(clip.get_frame(0.5), dtype=float)  # (H, W, 3) RGB
    # Sample the frame centre, where the letterbox-fit clip sits (the edges are
    # intentionally black bars from fitting a 4:3 source into a 9:16 frame).
    height, width, _ = frame.shape
    center = frame[height // 2, width // 2]
    assert center[0] > 180  # red channel dominant
    assert center[1] < 80 and center[2] < 80  # green/blue near zero


def _warnings(job: RenderJob) -> dict[str, str | None]:
    assert job.validation is not None
    return {c.name: c.detail for c in job.validation.checks if c.status == CheckStatus.WARN}


def _small_project(
    clip: dict[str, Any], *, music: dict[str, Any] | None = None, seconds: float = 3.0
) -> Project:
    """A 320x180 project of one shot, and optionally a tone under it, ``seconds`` long."""
    base = {"start": 0.0, "end": seconds, "sourceStart": 0.0}
    tracks: list[dict[str, Any]] = [
        {
            "id": "v",
            "type": "video",
            "clips": [
                {**base, "id": "c1", "assetId": "a1", "trackId": "v", "sourceEnd": seconds, **clip}
            ],
        }
    ]
    if music is not None:
        tone = {**base, "id": "m1", "assetId": "a2", "trackId": "a", "sourceEnd": seconds}
        tracks.append({"id": "a", "type": "audio", "clips": [{**tone, **music}]})
    return Project.model_validate(
        {
            "id": "p1",
            "name": "T",
            "fps": 30,
            "resolution": {"width": 320, "height": 180},
            "assets": [
                {"id": "a1", "path": "clip.mp4", "kind": "video"},
                {"id": "a2", "path": "tone.mp4", "kind": "audio"},
            ],
            "timeline": {"tracks": tracks},
        }
    )


@pytest.mark.usefixtures("require_ffprobe")
def test_a_black_output_completes_with_a_warning(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    _place_asset(
        media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False, color="black"
    )
    job = export_video(_video_project(), base_dir=tmp_project_dir)

    assert job.state == RenderState.COMPLETED and job.error is None
    assert job.output_path is not None and Path(job.output_path).is_file()
    assert _warnings(job) == {
        "black_frames": "The whole video is black. Check that your clips are visible."
    }


@pytest.mark.usefixtures("require_ffprobe")
def test_a_fade_to_black_and_a_music_fade_export_without_a_word(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    """The travel film of 2026-12-27: a 1.5 s opacity fade that ends with the last clip.

    The shot is dark, as evening footage is, so it reads black long before its opacity is 0.
    """
    _place_asset(
        media_factory,
        tmp_project_dir,
        "clip.mp4",
        seconds=3.0,
        with_audio=False,
        color="0x303030",
    )
    _place_asset(media_factory, tmp_project_dir, "tone.mp4", seconds=3.0)
    project = _small_project(
        {
            "keyframes": [
                {"id": "o0", "time": 1.5, "property": "opacity", "value": 1, "easing": "linear"},
                {"id": "o1", "time": 3.0, "property": "opacity", "value": 0, "easing": "linear"},
            ]
        },
        music={
            "effects": [
                {
                    "id": "g",
                    "type": "audio_gain",
                    "params": {"fadeOutSeconds": 2.5, "fadeCurve": "smooth", "gainDb": -30},
                }
            ]
        },
    )
    job = export_video(project, base_dir=tmp_project_dir)
    assert job.state == RenderState.COMPLETED, job.error
    assert _warnings(job) == {}
    assert job.validation is not None
    tail = next(c.detail for c in job.validation.checks if c.name == "black_tail")
    # The fade really does end on more black than the slack alone allows.
    assert tail is not None and float(tail.removeprefix("black_tail=").rstrip("s")) > 0.25


@pytest.mark.usefixtures("require_ffprobe")
def test_picture_that_stops_before_the_music_completes_with_a_warning(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    _place_asset(
        media_factory, tmp_project_dir, "clip.mp4", seconds=3.0, with_audio=False, color="red"
    )
    _place_asset(media_factory, tmp_project_dir, "tone.mp4", seconds=3.0)
    job = export_video(
        _small_project({"end": 2.0, "sourceEnd": 2.0}, music={}), base_dir=tmp_project_dir
    )
    assert job.state == RenderState.COMPLETED, job.error
    assert job.output_path is not None and Path(job.output_path).stat().st_size > 0
    assert _warnings(job) == {
        "black_tail": "The last 1 s is black. If that is your fade out, ignore this."
    }


@pytest.mark.usefixtures("require_ffprobe")
@pytest.mark.parametrize("damage", ["truncated", "no streams"])
def test_a_broken_file_still_fails_and_is_discarded(
    tmp_project_dir: Path,
    media_factory: Callable[..., Path],
    monkeypatch: pytest.MonkeyPatch,
    damage: str,
) -> None:
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False)

    def break_the_file(output: Path, *_args: Any) -> None:
        whole = output.read_bytes()
        output.write_bytes(whole[: len(whole) // 2] if damage == "truncated" else b"\0" * 4096)

    monkeypatch.setattr(
        "framepilot_engine.render.pipeline._apply_master_audio_pass", break_the_file
    )
    job = render(
        _video_project(), RenderOptions(output_path="out/final.mp4"), base_dir=tmp_project_dir
    )
    assert job.state == RenderState.FAILED
    assert job.error is not None and job.error.startswith("The export did not pass its checks.")
    assert not (tmp_project_dir / "out" / "final.mp4").exists()


# --- master-bus audio pass (plan Phase 6 sound) ------------------------------


def test_render_options_audio_defaults() -> None:
    opts = RenderOptions()
    assert opts.denoise is False and opts.loudness is None and opts.limiter is False
    assert opts.eq is None and opts.compression is None


def test_master_audio_pass_threads_eq_and_compression(tmp_path: Path, monkeypatch: Any) -> None:
    seen: dict[str, Any] = {}

    def fake_apply(src: Path, dst: Path, filter_str: str, **kwargs: Any) -> None:
        seen["filter"] = filter_str
        dst.write_bytes(b"filtered")

    monkeypatch.setattr("framepilot_engine.render.pipeline.apply_master_audio", fake_apply)
    output = tmp_path / "out.mp4"
    output.write_bytes(b"original")
    _apply_master_audio_pass(output, REELS, RenderOptions(eq="voice-clarity", compression="voice"))
    assert "equalizer" in seen["filter"] and "acompressor" in seen["filter"]
    assert output.read_bytes() == b"filtered"


def test_master_audio_pass_keeps_the_preset_audio_codec_and_bitrate(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """The re-encode carries the preset's bitrate: without it ffmpeg's 128 kbps default replaced
    a 256 kbps preset, and at 128 kbps the AAC encoder overshot the limiter ceiling by 1.1 dB."""
    seen: dict[str, Any] = {}

    def fake_apply(src: Path, dst: Path, filter_str: str, **kwargs: Any) -> None:
        seen.update(kwargs)
        dst.write_bytes(b"filtered")

    monkeypatch.setattr("framepilot_engine.render.pipeline.apply_master_audio", fake_apply)
    output = tmp_path / "out.mp4"
    output.write_bytes(b"original")
    # The 1080p export preset's 256 kbps, as a derived target carries it.
    preset = REELS.model_copy(update={"audio_bitrate_kbps": 256})
    _apply_master_audio_pass(output, preset, RenderOptions(loudness="social", limiter=True))
    assert seen == {"audio_codec": "aac", "audio_bitrate_kbps": 256}


def test_master_audio_pass_failure_leaves_no_partial_temp(tmp_path: Path, monkeypatch: Any) -> None:
    """goal.md F: cleanup of temporary artifacts on failure, not only on success."""
    output = tmp_path / "out.mp4"
    output.write_bytes(b"render")

    def failing_apply(src: Path, dst: Path, _filter: str, **kwargs: Any) -> None:
        dst.write_bytes(b"half-written")
        raise RuntimeError("ffmpeg exploded")

    monkeypatch.setattr("framepilot_engine.render.pipeline.apply_master_audio", failing_apply)
    with pytest.raises(RuntimeError, match="ffmpeg exploded"):
        _apply_master_audio_pass(output, REELS, RenderOptions(compression="voice"))
    # Nothing of the pass is left beside the export, whatever it named its temp file.
    assert sorted(entry.name for entry in tmp_path.iterdir()) == ["out.mp4"]
    # The finished render is the caller's to keep or discard; this pass never eats it.
    assert output.read_bytes() == b"render"


def _audio_rate_and_duration(path: Path) -> tuple[int, float]:
    out = subprocess.run(
        [
            find_ffprobe(),
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=sample_rate,duration",
            "-of",
            "csv=p=0",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    rate, duration = out.split(",")[:2]
    return int(rate), float(duration)


@pytest.mark.usefixtures("require_ffprobe")
def test_master_audio_pass_runs_on_real_ffmpeg(
    tmp_path: Path, media_factory: Callable[..., Path]
) -> None:
    """The pass as ffmpeg really runs it, not a stand-in.

    ffmpeg picks the output container from the file's extension, so the temp file must keep the
    export's own. Named ``out.mp4.master.tmp``, it failed every export that asked for loudness,
    de-noise, EQ, compression or a limiter, and every other test here replaces ffmpeg.
    """
    output = tmp_path / "out.mp4"
    # Three seconds or more: loudnorm only shows its timestamp gap once its 3 s analysis window
    # fills (a 1 s clip passed with the bug present). A whole number of 1024-sample AAC frames
    # at the lavfi sine's 44.1 kHz, so re-encoding adds no frame padding and the length must
    # come back exact rather than within a frame.
    aac_frames = 130
    seconds = aac_frames * 1024 / 44100
    shutil.copyfile(media_factory("master-pass.mp4", seconds=seconds), output)
    before = output.read_bytes()
    rate_before, duration_before = _audio_rate_and_duration(output)
    _apply_master_audio_pass(output, REELS, RenderOptions(loudness="social", limiter=True))
    assert output.read_bytes() != before
    # loudnorm emits 192 kHz with a timestamp gap: unrepaired, the export came back at 96 kHz
    # and ~0.1 s longer than the timeline, and validation rejected every loudness export.
    rate_after, duration_after = _audio_rate_and_duration(output)
    assert rate_after == rate_before
    assert duration_after == pytest.approx(duration_before, abs=0.01)
    probe = [find_ffprobe(), "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0"]
    streams = subprocess.run(
        [*probe, str(output)],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.split()
    assert sorted(streams) == ["audio", "video"]
    assert sorted(entry.name for entry in tmp_path.iterdir()) == ["out.mp4"]


_EBUR128_INTEGRATED = re.compile(r"I:\s+(-?\d+(?:\.\d+)?) LUFS")
_EBUR128_TRUE_PEAK = re.compile(r"True peak:\s+Peak:\s+(-?\d+(?:\.\d+)?) dBFS")


def _loudness_and_true_peak(ffmpeg: str, path: Path) -> tuple[float, float]:
    stderr = subprocess.run(
        [ffmpeg, "-nostats", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"],
        check=True,
        capture_output=True,
        text=True,
    ).stderr
    summary = stderr[stderr.rindex("Summary:") :]
    integrated = _EBUR128_INTEGRATED.search(summary)
    true_peak = _EBUR128_TRUE_PEAK.search(summary)
    assert integrated is not None and true_peak is not None, summary
    return float(integrated.group(1)), float(true_peak.group(1))


@pytest.mark.usefixtures("require_ffprobe")
def test_master_limiter_keeps_the_loudness_preset(tmp_path: Path, ffmpeg_bin: str) -> None:
    """alimiter auto-levels by default: after loudnorm it re-gained the programme, so a -14 LUFS
    export measured -13.6 and spent the preset's true-peak headroom. The limiter must leave the
    level loudnorm set alone.

    Pink noise, not the sine fixture: a steady tone never reaches the ceiling, and its
    loudness hardly moves under auto-level. Pink noise is a worst case for the AAC encode,
    which overshoots a -1.5 dBFS sample ceiling in true peak on it (identical with no limiter
    at all), so the peak bound allows for the codec, not the limiter.

    At the lowest bitrate an export ships (the "low" quality's 128 kbps), not ffmpeg's own
    default: at that default (~69 kb/s here) ffmpeg 9's AAC encoder overshoots by 1.2 dB where
    7.1's did by 0.8, while at 128 kbps both land within 0.1 dB of the ceiling.
    """
    seconds = 130 * 1024 / 44100
    output = tmp_path / "out.mp4"
    subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=red:s=320x240:r=30:d={seconds}",
            "-f",
            "lavfi",
            "-i",
            f"anoisesrc=color=pink:amplitude=0.5:seed=7:d={seconds}",
            "-pix_fmt",
            "yuv420p",
            "-ar",
            "44100",
            "-shortest",
            str(output),
        ],
        check=True,
        capture_output=True,
    )
    preset = REELS.model_copy(update={"audio_bitrate_kbps": AUDIO_BITRATE_KBPS["low"]})
    _apply_master_audio_pass(output, preset, RenderOptions(loudness="social", limiter=True))
    integrated, true_peak = _loudness_and_true_peak(ffmpeg_bin, output)
    assert integrated == pytest.approx(LOUDNESS_PRESETS["social"], abs=0.3)
    aac_true_peak_overshoot_db = 1.0
    assert true_peak <= -1.5 + aac_true_peak_overshoot_db


def test_master_audio_pass_never_writes_through_a_planted_link(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """An export folder is the user's (synced, shared, unpacked from a zip): a link planted where
    the pass writes its temp file must not turn the pass into a write outside that folder."""
    victim = tmp_path / "elsewhere" / "victim.txt"
    victim.parent.mkdir()
    victim.write_text("keep")
    exports = tmp_path / "exports"
    exports.mkdir()
    output = exports / "out.mp4"
    output.write_bytes(b"original")
    # The name the pass used to write, predictable from the export's own.
    (exports / "out.mp4.master.tmp").symlink_to(victim)
    written: list[Path] = []

    def fake_apply(src: Path, dst: Path, filter_str: str, **kwargs: Any) -> None:
        written.append(dst)
        dst.write_bytes(b"filtered")

    monkeypatch.setattr("framepilot_engine.render.pipeline.apply_master_audio", fake_apply)
    _apply_master_audio_pass(output, REELS, RenderOptions(limiter=True))
    assert victim.read_text() == "keep"
    assert not output.is_symlink()
    assert output.read_bytes() == b"filtered"
    assert written[0].suffix == ".mp4"


def test_master_audio_pass_noop_without_options(tmp_path: Path, monkeypatch: Any) -> None:
    called = False

    def spy(*args: Any, **kwargs: Any) -> None:
        nonlocal called
        called = True

    monkeypatch.setattr("framepilot_engine.render.pipeline.apply_master_audio", spy)
    output = tmp_path / "out.mp4"
    output.write_bytes(b"original")
    _apply_master_audio_pass(output, REELS, RenderOptions())
    assert called is False
    assert output.read_bytes() == b"original"  # untouched


def test_master_audio_pass_filters_and_replaces(tmp_path: Path, monkeypatch: Any) -> None:
    seen: dict[str, Any] = {}

    def fake_apply(src: Path, dst: Path, filter_str: str, **kwargs: Any) -> None:
        seen["filter"] = filter_str
        dst.write_bytes(b"filtered")  # simulate ffmpeg producing the temp output

    monkeypatch.setattr("framepilot_engine.render.pipeline.apply_master_audio", fake_apply)
    output = tmp_path / "out.mp4"
    output.write_bytes(b"original")
    _apply_master_audio_pass(output, REELS, RenderOptions(loudness="social", denoise=True))
    assert "loudnorm" in seen["filter"] and "afftdn" in seen["filter"]
    assert output.read_bytes() == b"filtered"  # temp atomically replaced the output


@pytest.mark.usefixtures("require_ffprobe")
def test_render_reports_progress_through_every_stage(
    tmp_project_dir: Path, media_factory: Callable[..., Path]
) -> None:
    """The lifecycle and the encode both report (stage, fraction), monotonic, ending at 1."""
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, with_audio=False)
    seen: list[tuple[str, float]] = []
    job = render(
        _video_project(),
        RenderOptions(preview=True),
        base_dir=tmp_project_dir,
        progress=lambda stage, fraction: seen.append((stage, fraction)),
    )
    assert job.state == RenderState.COMPLETED, job.error
    stages = [stage for stage, _ in seen]
    assert stages[0] == "preparing_assets"
    assert "encoding" in stages and "validating_output" in stages
    fractions = [fraction for _, fraction in seen]
    assert fractions == sorted(fractions)
    assert job.progress == 1.0


def test_plain_render_error_keeps_the_sentence_and_hides_the_stderr() -> None:
    from framepilot_engine.render.pipeline import RenderError, plain_render_error

    assert plain_render_error(RenderError("Render produced an invalid output.")) == (
        "Render produced an invalid output."
    )
    noisy = OSError(
        "MoviePy error: FFMPEG encountered the following error while writing:\n" + "x" * 900
    )
    assert plain_render_error(noisy).startswith("The video encoder failed.")
    assert plain_render_error(OSError("[Errno 28] No space left on device")).startswith(
        "The disk is full"
    )
    assert plain_render_error(PermissionError("Permission denied: '/out'")).startswith(
        "FramePilot cannot write"
    )
    assert plain_render_error(MemoryError()).startswith("The render ran out of memory")
    assert plain_render_error(ValueError("first line\nsecond line")) == "first line"


def test_progress_bands_are_monotonic_and_leave_room_for_preparation() -> None:
    """P7.6/P7.7: every phase owns a band, and they only ever move forward.

    Preparation used to report one flat 0.05 for its whole duration — about 13% of a 30s
    4K export's wall time, spent opening readers — which put the reported bar 5.5
    percentage points BEHIND reality at the 20% mark and ahead of it at the end. Measured
    after banding: max error 4.8pp, mean 2.9pp, inside the 5pp budget.
    """
    from framepilot_engine.render.pipeline import _EncodeProgress

    seen: list[tuple[str, float]] = []
    logger = _EncodeProgress(lambda stage, fraction: seen.append((stage, fraction)))
    logger.state["bars"] = {"t": {"total": 100}}

    for index in (0, 50, 100):
        logger.bars_callback("t", "index", index)

    fractions = [fraction for _stage, fraction in seen]
    # Encoding spans 0.15..0.95, leaving 0.02..0.15 for preparation and 0.97 for validation.
    assert fractions == [0.15, pytest.approx(0.55), pytest.approx(0.95)]
    assert fractions == sorted(fractions), "progress must never go backwards"
    assert all(stage == "encoding" for stage, _ in seen)


def test_progress_never_reports_outside_its_band_however_odd_the_counter() -> None:
    """A frame counter past its total (or below zero) must not push the bar out of range."""
    from framepilot_engine.render.pipeline import _EncodeProgress

    seen: list[float] = []
    logger = _EncodeProgress(lambda _stage, fraction: seen.append(fraction))
    logger.state["bars"] = {"t": {"total": 10}}

    logger.bars_callback("t", "index", -5)
    logger.bars_callback("t", "index", 999)

    assert seen == [0.15, pytest.approx(0.95)]


def test_a_failed_render_leaves_no_partial_file(tmp_path: Path) -> None:
    """P9.2: a broken encoder must not leave a half-written file where a finished one goes.

    MoviePy writes progressively into the output path, so before this a failed export left
    megabytes of unplayable video at the destination — indistinguishable from a real
    export until someone tried to open it.
    """
    from framepilot_engine.render.pipeline import RenderJob, RenderState, _discard_partial_output

    partial = tmp_path / "half-written.mp4"
    partial.write_bytes(b"\x00" * 4096)
    failed = RenderJob(id="j1", project_id="p1", state=RenderState.FAILED, error="encoder died")

    _discard_partial_output(failed, partial)

    assert not partial.exists()


def test_a_completed_render_keeps_its_output(tmp_path: Path) -> None:
    """The cleanup is narrow on purpose: only a FAILED job's file is ever removed."""
    from framepilot_engine.render.pipeline import RenderJob, RenderState, _discard_partial_output

    finished = tmp_path / "done.mp4"
    finished.write_bytes(b"\x00" * 1024)
    job = RenderJob(id="j2", project_id="p1", state=RenderState.COMPLETED)

    _discard_partial_output(job, finished)

    assert finished.exists()


def test_discarding_a_partial_survives_a_missing_or_unresolved_path(tmp_path: Path) -> None:
    """A job that failed before resolving a path has nothing to remove, and says nothing."""
    from framepilot_engine.render.pipeline import RenderJob, RenderState, _discard_partial_output

    job = RenderJob(id="j3", project_id="p1", state=RenderState.FAILED, error="boom")
    _discard_partial_output(job, None)
    _discard_partial_output(job, tmp_path / "never-created.mp4")


# --- determinism: the same project produces the same file (goal.md F) ---------------


@pytest.mark.usefixtures("require_ffprobe")
def test_export_is_byte_identical_across_runs(
    tmp_project_dir: Path, media_factory: Callable[..., Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same project produces the same file — on the SOFTWARE encoder.

    Measured 2026-09-02 on Apple Silicon: two libx264 renders of one project are
    byte-identical; two h264_videotoolbox renders differ by one byte inside ``mdat`` —
    the hardware rate controller is not bit-reproducible, and nothing in the muxer or
    the audio pass is at fault. So the guarantee is stated for software encoding, which
    is what CI runs and what ``FRAMEPILOT_HW_ENCODE=0`` selects on a desktop.
    """
    import hashlib

    monkeypatch.setenv("FRAMEPILOT_HW_ENCODE", "0")
    _place_asset(media_factory, tmp_project_dir, "clip.mp4", seconds=1.0, color="red")
    first = export_video(_video_project(), base_dir=tmp_project_dir)
    assert first.state == RenderState.COMPLETED and first.output_path
    first_bytes = Path(first.output_path).read_bytes()
    Path(first.output_path).unlink()
    second = export_video(_video_project(), base_dir=tmp_project_dir)
    assert second.state == RenderState.COMPLETED and second.output_path
    second_bytes = Path(second.output_path).read_bytes()
    assert first.encoder is not None and first.encoder.startswith("libx264")
    assert hashlib.sha256(first_bytes).hexdigest() == hashlib.sha256(second_bytes).hexdigest()
