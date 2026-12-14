"""Tests for the free-hosting options of capability_pack_release.py (ADR 0206).

Run directly, like the merge script's tests beside it:

    uv run --python 3.13 --with pytest --no-project pytest \
        scripts/capability_pack_release_test.py -q
"""

from __future__ import annotations

import json
import sys
import tomllib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import capability_pack_release as release
import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
PACK = "tracking-lite"
MANIFEST = tomllib.loads(
    (REPO_ROOT / "workers" / PACK / "pack" / "manifest.toml").read_text(encoding="utf-8")
)["pack"]


def _build_dir(tmp_path: Path) -> Path:
    (tmp_path / "payload" / "bin").mkdir(parents=True)
    (tmp_path / "worker.zip").write_bytes(b"archive bytes")
    (tmp_path / "build-receipt.json").write_text(
        json.dumps(
            {
                "packId": MANIFEST["id"],
                "version": MANIFEST["version"],
                "os": "darwin",
                "arch": "arm64",
                "archive": "worker.zip",
                "format": "zip",
            }
        ),
        encoding="utf-8",
    )
    return tmp_path


def _args(build_dir: Path, *extra: str) -> list[str]:
    return [
        "artifact-input",
        "--pack",
        PACK,
        "--build-dir",
        str(build_dir),
        "--base-url",
        "https://github.com/owner/repo/releases/download/pack-tracking-lite-v1.0.0",
        "--out",
        str(build_dir / "input.json"),
        *extra,
    ]


def test_catalog_digest_with_flat_layout_names_a_github_asset(tmp_path: Path) -> None:
    build = _build_dir(tmp_path)
    assert release.main(_args(build, "--trust", "catalog-digest", "--layout", "flat")) == 0
    value = json.loads((build / "input.json").read_text(encoding="utf-8"))
    digest = release._sha256(build / "worker.zip")
    assert value["executableTrust"] == {"kind": "catalog_digest"}
    assert value["url"].endswith(
        f"/{MANIFEST['id']}-{MANIFEST['version']}-darwin-arm64-{digest}.zip"
    )
    assert "/pack-tracking-lite-v1.0.0/" in value["url"]


def test_os_signature_still_needs_a_team_id(tmp_path: Path) -> None:
    build = _build_dir(tmp_path)
    assert release.main(_args(build)) == 1
    assert release.main(_args(build, "--team-id", "ABCDE12345")) == 0
    value = json.loads((build / "input.json").read_text(encoding="utf-8"))
    assert value["executableTrust"] == {
        "kind": "macos_codesign",
        "teamIdentifier": "ABCDE12345",
    }


def test_flat_layout_refuses_an_asset_github_would_reject(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    build = _build_dir(tmp_path)
    monkeypatch.setattr(release, "GITHUB_ASSET_LIMIT_BYTES", 5)
    assert release.main(_args(build, "--trust", "catalog-digest", "--layout", "flat")) == 1
