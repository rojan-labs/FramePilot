"""A clip linked in place reads, derives and renders like a copied one (ADR 0201).

The bin links the user's original into ``media/<project>/`` instead of copying it.
These tests drive the real sidecar routes and the real render pipeline over such a
link, made from real (tiny) ffmpeg media OUTSIDE the projects root.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from framepilot_engine.brain.store import open_brain
from framepilot_engine.config import Settings
from framepilot_engine.media.assets import index_assets
from framepilot_engine.render.pipeline import RenderOptions, RenderState, render
from framepilot_engine.service import create_app
from framepilot_engine.timeline.models import Project, ProjectFile

LINK = "media/p1/A001.mp4"


@pytest.fixture
def linked(tmp_path: Path, ffmpeg_bin: str) -> tuple[Path, Path]:
    """``(projects_root, original)``: a 1 s clip on "another drive", linked into a project."""
    root = tmp_path / "projects"
    (root / "media" / "p1").mkdir(parents=True)
    footage = tmp_path / "card"
    footage.mkdir()
    original = footage / "A001.mp4"
    subprocess.run(
        [
            ffmpeg_bin, "-y",
            "-f", "lavfi", "-i", "color=c=blue:s=320x240:r=30:d=1",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
            "-pix_fmt", "yuv420p", "-shortest", str(original),
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    (root / LINK).symlink_to(original)
    return root, original


def _project() -> Project:
    return Project.model_validate(
        {
            "id": "p1",
            "name": "Linked",
            "fps": 30,
            "assets": [{"id": "a1", "path": LINK, "kind": "video", "durationSeconds": 1.0}],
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
                                "end": 1.0,
                                "sourceStart": 0.0,
                                "sourceEnd": 1.0,
                            }
                        ],
                    }
                ]
            },
        }
    )


def test_asset_media_derives_a_linked_clip_inside_the_root(linked: tuple[Path, Path]) -> None:
    root, _ = linked
    client = TestClient(create_app(Settings(projects_root=root)))

    resp = client.post(
        "/asset-media", json={"input_path": str(root / LINK), "thumbnails": 2, "proxy": True}
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["kind"] == "video"
    assert body["peaks"]
    assert body["proxyPath"].startswith(".framepilot-derived/")
    assert (root / body["proxyPath"]).is_file()
    assert body["thumbnailPaths"]
    assert all((root / p).is_file() for p in body["thumbnailPaths"])


def test_derived_media_survives_a_relink(linked: tuple[Path, Path], tmp_path: Path) -> None:
    """Keys come from the link's own path, so repointing it reuses the proxy."""
    root, original = linked
    client = TestClient(create_app(Settings(projects_root=root)))
    request = {"input_path": str(root / LINK), "thumbnails": 0, "proxy": True}
    first = client.post("/asset-media", json=request).json()["proxyPath"]
    proxy = root / first
    built_at = proxy.stat().st_mtime_ns

    moved = tmp_path / "ssd" / "A001.mp4"
    moved.parent.mkdir()
    original.rename(moved)
    (root / LINK).unlink()
    (root / LINK).symlink_to(moved)
    second = client.post("/asset-media", json=request).json()["proxyPath"]

    assert second == first
    assert proxy.stat().st_mtime_ns == built_at


def test_inspect_media_reads_a_linked_clip(linked: tuple[Path, Path]) -> None:
    root, _ = linked
    client = TestClient(create_app(Settings(projects_root=root)))

    resp = client.post("/inspect-media", json={"input_path": LINK})

    assert resp.status_code == 200, resp.text
    assert resp.json()["duration_seconds"] == pytest.approx(1.0, abs=0.1)


def test_a_moved_original_reads_as_missing_not_as_an_escape(
    linked: tuple[Path, Path],
) -> None:
    root, original = linked
    original.unlink()
    client = TestClient(create_app(Settings(projects_root=root)))

    entry = index_assets([{"id": "a1", "path": LINK, "kind": "video"}], root).entries[0]
    resp = client.post("/asset-media", json={"input_path": LINK, "thumbnails": 0})

    assert entry.within_sandbox
    assert not entry.exists
    assert resp.status_code == 404


def test_render_reads_a_linked_clip(linked: tuple[Path, Path]) -> None:
    root, _ = linked

    job = render(_project(), RenderOptions(preview=True), base_dir=root)

    assert job.state == RenderState.COMPLETED, job.error
    assert job.output_path is not None
    assert Path(job.output_path).is_file()


def test_render_never_writes_through_a_link(linked: tuple[Path, Path]) -> None:
    root, original = linked
    before = original.read_bytes()

    job = render(_project(), RenderOptions(preview=True, output_path=LINK), base_dir=root)

    assert job.state == RenderState.FAILED
    assert original.read_bytes() == before


def test_render_names_a_moved_original_and_the_way_back(linked: tuple[Path, Path]) -> None:
    """An offline clip fails the render with its file name and the remedy, not an asset id."""
    root, original = linked
    original.unlink()

    job = render(_project(), RenderOptions(preview=True), base_dir=root)

    assert job.state == RenderState.FAILED
    assert job.error is not None
    assert "A001.mp4 (a1)" in job.error
    assert "Relink them in the Media bin" in job.error


def test_analysis_routes_read_a_linked_clip(linked: tuple[Path, Path]) -> None:
    """Silence analysis (the agent's and the panel's) decodes the linked original."""
    root, _ = linked
    project_path = root / "p1.fp.json"
    ProjectFile.save(_project(), project_path)
    client = TestClient(create_app(Settings(projects_root=root)))

    resp = client.post("/analyze-silence", json={"project_path": str(project_path)})

    assert resp.status_code == 200, resp.text
    assert resp.json()["assetId"] == "a1"


def test_footage_indexing_measures_a_linked_clip(linked: tuple[Path, Path]) -> None:
    """Tier 0 (local shot measurement) decodes the linked original, keyed by the link."""
    root, _ = linked
    client = TestClient(create_app(Settings(projects_root=root)))
    imported = client.post(
        "/asset-media",
        json={"input_path": LINK, "thumbnails": 0, "projectId": "p1", "assetId": "a1"},
    )
    assert imported.status_code == 200, imported.text

    body = client.post("/brain/visual/index", json={"projectId": "p1", "assetIds": ["a1"]}).json()

    assert body["available"] is True, body
    assert body["tiers"]["measured"] == "ok", body
    with open_brain(root, "p1") as store:
        assert store.list_shots(["a1"]), "tier 0 recorded no shots for the linked clip"
