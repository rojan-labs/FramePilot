"""Drift guard for the frame-plan parity vectors (PX1.3), the Python half.

``tests/fixtures/frame-plan/*.json`` stores the engine's plans; ``frame-plan.parity.test.ts``
requires ``framePlanAt`` to reproduce them. This test requires the ENGINE still to produce
them, so a change to ``frame_plan.py`` (or to a compiler decision it shares) cannot land
without regenerating the vectors — which then fails the TypeScript side until it follows.
Regenerate with ``pnpm frame-plan:vectors``.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from framepilot_engine.render.compiler import picture_placement_at
from framepilot_engine.render.frame_plan import (
    exact_picture_size,
    frame_plan_at,
    legacy_transition,
)
from framepilot_engine.timeline.models import Project
from tests.frame_plan_vectors import (
    FIXTURE_DIR,
    OFFSET_UNITS_FIXTURE,
    fixture_files,
    regenerate,
)

_AREAS = {
    "Alpha",
    "Colour",
    "Effects",
    "Geometry",
    "Layering",
    # Elements' loop motion as keyframes from the loop builder (plan/elements EL7).
    "Loop",
    # Elements' shapes (schema v25, ADR 0190).
    "Shapes",
    "Stickers",
    "Text",
    "Time",
    "Transitions",
}


def _stored(name: str) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((FIXTURE_DIR / name).read_text(encoding="utf-8"))
    return loaded


def test_vectors_cover_every_matrix_area_and_are_not_vacuous() -> None:
    documents = [_stored(path.name) for path in fixture_files()]
    assert {document["area"] for document in documents} == _AREAS
    cases = [case for document in documents for case in document["cases"]]
    # A fixture set that silently lost its cases would pass in both languages.
    assert len(cases) >= 40
    for case in cases:
        assert len(case.get("expected", [])) == len(case["samples"]), case["id"]
    layers = sum(len(plan["layers"]) for case in cases for plan in case["expected"])
    assert layers > 100


@pytest.mark.parametrize("name", [path.name for path in fixture_files()])
def test_stored_vectors_match_the_engine(name: str) -> None:
    stored = _stored(name)
    fresh = regenerate(FIXTURE_DIR / name)
    for stored_case, fresh_case in zip(stored["cases"], fresh["cases"], strict=True):
        assert fresh_case["expected"] == stored_case["expected"], (
            f"{name}:{stored_case['id']} drifted from the engine; run `pnpm frame-plan:vectors` "
            "and make packages/editor-core/src/frame-plan.ts agree."
        )


def test_offset_unit_vectors_plan_at_another_size_and_match_the_engine() -> None:
    """The cases that pin how keyframed x/y convert to a frame other than the project's."""
    stored: dict[str, Any] = json.loads(OFFSET_UNITS_FIXTURE.read_text(encoding="utf-8"))
    assert len(stored["cases"]) >= 3
    for case in stored["cases"]:
        resolution = case["project"]["resolution"]
        # A target equal to the project's frame would convert nothing and pin nothing.
        assert case["target"] != resolution, case["id"]
        assert [plan["width"] for plan in case["expected"]] == [case["target"]["width"]] * len(
            case["samples"]
        )
    fresh = regenerate(OFFSET_UNITS_FIXTURE)
    for stored_case, fresh_case in zip(stored["cases"], fresh["cases"], strict=True):
        assert fresh_case["rects"] == stored_case["rects"], stored_case["id"]
        assert fresh_case["expected"] == stored_case["expected"], (
            f"{stored_case['id']} drifted from the engine; run `pnpm frame-plan:vectors` "
            "and make packages/editor-core/src/frame-plan.ts agree."
        )


def test_the_stored_rects_are_where_the_export_places_each_clip() -> None:
    stored: dict[str, Any] = json.loads(OFFSET_UNITS_FIXTURE.read_text(encoding="utf-8"))
    checked = 0
    for case in stored["cases"]:
        project = Project.model_validate(case["project"])
        clips = {clip.id: clip for track in project.timeline.tracks for clip in track.clips}
        media = {asset.id: asset.media for asset in project.assets}
        size = (project.resolution.width, project.resolution.height)
        target = (case["target"]["width"], case["target"]["height"])
        for name, frame in (("project", size), ("target", target)):
            for index, time in enumerate(case["samples"]):
                plan = frame_plan_at(project, time, target=frame)
                for layer, rect in zip(plan.layers, case["rects"][name][index], strict=True):
                    if layer.kind != "picture" or layer.role != "clip" or layer.clip_id is None:
                        continue
                    clip = clips[layer.clip_id]
                    asset_media = media[clip.asset_id]
                    display = asset_media.display_size() if asset_media is not None else None
                    assert display is not None
                    exact = exact_picture_size(clip, (int(display[0]), int(display[1])), display)
                    spot = picture_placement_at(
                        clip,
                        layer.local_time,
                        (round(exact[0]), round(exact[1])),
                        frame,
                        legacy_transition(clip),
                        project_size=size,
                        picture_size=exact,
                    )
                    assert [spot.x, spot.y, spot.width, spot.height] == rect, case["id"]
                    checked += 1
    assert checked > 100
