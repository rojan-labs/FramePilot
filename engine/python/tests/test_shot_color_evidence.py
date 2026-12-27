"""``shot_color`` evidence: a rendered shot read in the shot ledger's own units (#153).

The colour solver aims at ledger facts, so the reading that says where a grade landed has to
come out of the same signalstats chain. These tests render real (tiny, generated) media.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest

from framepilot_engine.analysis.shot_stats import (
    measure_asset,
    measure_rendered_frames,
    rendered_frames_argv,
)
from framepilot_engine.media.ffmpeg import FFmpegError, find_ffmpeg, run_logs
from framepilot_engine.render.export_settings import ExportSettings
from framepilot_engine.render.pipeline import RenderState, export_video
from framepilot_engine.timeline.models import Project
from framepilot_engine.validation.temporal_evidence import (
    ShotColorEvidenceRequest,
    ShotColorEvidenceResult,
    ShotColorSample,
    _skin_sample,
    acquire_temporal_evidence,
)

FPS = 24
SECONDS = 1.0
#: One 8-bit code: what a decode, a downscale and a re-encode to planes may round away.
ONE_CODE = 1.0 / 255.0


@pytest.fixture(scope="module")
def media_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A dim, colourful, BT.709-tagged clip with headroom above and below."""
    root = tmp_path_factory.mktemp("shot-color")
    run_logs(
        [
            find_ffmpeg(),
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"testsrc2=s=320x180:r={FPS}:d={SECONDS}",
            "-vf",
            "lutrgb=r=val*0.3+20:g=val*0.3+20:b=val*0.3+20,"
            "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-c:v",
            "libx264",
            "-qp",
            "0",
            str(root / "clip.mp4"),
        ],
        timeout=60.0,
    )
    return root


def _clip(clip_id: str, start: float, params: dict[str, float]) -> dict[str, Any]:
    effects = [{"id": "grade", "type": "color_grade", "params": params}] if params else []
    return {
        "id": clip_id,
        "assetId": "a",
        "trackId": "v",
        "start": start,
        "end": start + SECONDS,
        "sourceStart": 0.0,
        "sourceEnd": SECONDS,
        "effects": effects,
    }


def _project(*grades: dict[str, float]) -> Project:
    """One clip per grade, end to end."""
    return Project.model_validate(
        {
            "id": "probe",
            "name": "probe",
            "fps": FPS,
            "resolution": {"width": 320, "height": 180},
            "assets": [{"id": "a", "path": "clip.mp4", "kind": "video"}],
            "timeline": {
                "tracks": [
                    {
                        "id": "v",
                        "type": "video",
                        "clips": [
                            _clip(f"c{index}", index * SECONDS, params)
                            for index, params in enumerate(grades)
                        ],
                    }
                ]
            },
        }
    )


def _measure(root: Path, *grades: dict[str, float]) -> list[ShotColorSample]:
    """One clip per grade, each measured by its own request."""
    requests = [
        ShotColorEvidenceRequest(
            schema_version=1,
            request_id=f"r{index}",
            project_revision=0,
            reason="where the grade landed",
            kind="shot_color",
            start_frame=index * FPS,
            end_frame=(index + 1) * FPS,
        )
        for index in range(len(grades))
    ]
    batch = acquire_temporal_evidence(_project(*grades), root, requests)
    samples: list[ShotColorSample] = []
    for result in batch.results:
        assert isinstance(result, ShotColorEvidenceResult)
        samples.append(result.sample)
    return samples


def _light(luma_fact: float) -> float:
    return (luma_fact * 255 - 16) / 219


def test_an_ungraded_shot_reads_what_the_ledger_holds_for_its_source(media_root: Path) -> None:
    ledger = measure_asset(media_root / "clip.mp4", duration=SECONDS)[0]
    [sample] = _measure(media_root, {})
    assert sample.luma_mean == pytest.approx(ledger.luma_mean, abs=1.5 * ONE_CODE)
    assert sample.contrast_idx == pytest.approx(ledger.contrast_idx, abs=2 * ONE_CODE)
    assert sample.u_mean == pytest.approx(ledger.u_mean, abs=1.5)
    assert sample.v_mean == pytest.approx(ledger.v_mean, abs=1.5)
    assert sample.sat_mean == pytest.approx(ledger.sat_mean, rel=0.05)


def test_the_grade_is_in_the_reading_and_each_request_reads_its_own_clip(media_root: Path) -> None:
    plain, brighter, grey = _measure(media_root, {}, {"exposure": 1.0}, {"saturation": -1.0})
    assert _light(brighter.luma_mean) / _light(plain.luma_mean) == pytest.approx(2.0, rel=0.03)
    assert grey.luma_mean == pytest.approx(plain.luma_mean, abs=1.5 * ONE_CODE)
    assert grey.sat_mean < 0.1 * plain.sat_mean
    assert abs(grey.warmth) < 0.02


def test_the_greys_are_read_from_the_frames_the_shot_is_drawn_in(media_root: Path) -> None:
    [grey] = _measure(media_root, {"saturation": -1.0})
    assert grey.neutrals
    for zone in grey.neutrals:
        assert (zone.warmth, zone.green_magenta) == pytest.approx((0, 0), abs=0.01)


def test_a_grade_that_clips_reads_as_the_export_delivers_it(media_root: Path) -> None:
    """The reading decides which grade is written, so it has to agree with the exported file."""
    grade = {"exposure": 1.5, "contrast": 0.6, "temperature": 0.3, "saturation": 0.5}
    [sample] = _measure(media_root, grade)
    job = export_video(
        _project(grade),
        base_dir=media_root,
        settings=ExportSettings(resolution="480p"),
        output_path="graded.mp4",
    )
    assert job.state is RenderState.COMPLETED, job.error
    exported = measure_asset(media_root / "graded.mp4", duration=SECONDS)[0]
    assert sample.luma_mean == pytest.approx(exported.luma_mean, abs=2 * ONE_CODE)
    assert sample.contrast_idx == pytest.approx(exported.contrast_idx, abs=4 * ONE_CODE)
    assert sample.sat_mean == pytest.approx(exported.sat_mean, rel=0.05)
    assert sample.warmth == pytest.approx(exported.warmth, abs=0.01)


def test_the_frames_go_through_the_tier0_statistics_chain() -> None:
    argv = rendered_frames_argv("ffmpeg", Path("/f.rgb"), frame_width=320, frame_height=180)
    graph = argv[argv.index("-vf") + 1]
    assert graph.startswith("scale=160:-2:out_color_matrix=bt709:out_range=tv,format=yuv420p,")
    assert graph.endswith("signalstats,blurdetect,metadata@st=mode=print")
    assert argv[argv.index("-video_size") + 1] == "320x180"


def test_a_pass_that_measured_nothing_is_an_error_not_a_black_shot() -> None:
    with pytest.raises(FFmpegError, match="none of 3 rendered frame"):
        measure_rendered_frames(
            Path("/f.rgb"), frame_count=3, frame_width=4, frame_height=4, runner=lambda _argv: ""
        )


def test_a_long_take_is_one_request() -> None:
    """Three frames are rendered however long the shot is, so a minute-long take is allowed."""
    request = ShotColorEvidenceRequest(
        schema_version=1,
        request_id="long",
        project_revision=0,
        reason="where the grade landed",
        kind="shot_color",
        start_frame=0,
        end_frame=60 * 60,
    )
    assert request.end_frame == 3600


def test_skin_is_read_from_the_same_frames_and_absent_where_there_is_none() -> None:
    """A solve holds a face's hue, so the reading it solves from has to carry the face."""
    grey = np.full((10, 10, 3), 128, dtype=np.uint8)
    face = grey.copy()
    face[:5] = (204, 150, 120)
    skin = _skin_sample([grey, face])
    assert skin is not None
    assert (skin.red, skin.green, skin.blue) == pytest.approx((204 / 255, 150 / 255, 120 / 255))
    assert skin.coverage == pytest.approx(0.25)
    assert _skin_sample([grey]) is None
