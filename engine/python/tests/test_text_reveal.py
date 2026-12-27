"""The typewriter reveal of a text overlay (schema v28, #152): the definition itself.

Held to the same hand-written vectors as ``packages/timeline-schema/src/text-reveal.test.ts``,
and the Pydantic ``TextReveal`` to the published JSON Schema.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from framepilot_engine.render.text_reveal import (
    revealed_characters,
    revealed_prefix,
    text_reveal_characters,
    text_reveal_of,
)
from framepilot_engine.timeline.models import SCHEMA_VERSION, Project, ProjectFile, TextReveal

REPO_ROOT = Path(__file__).resolve().parents[3]
VECTORS: dict[str, Any] = json.loads(
    (REPO_ROOT / "tests/fixtures/text-reveal/vectors.json").read_text(encoding="utf-8")
)
PROJECT_SCHEMA = REPO_ROOT / "packages/timeline-schema/schema/project.schema.json"


@pytest.mark.parametrize("row", VECTORS["characters"], ids=lambda row: ascii(row["text"]))
def test_characters(row: dict[str, Any]) -> None:
    assert text_reveal_characters(row["text"]) == row["characters"]


@pytest.mark.parametrize("row", VECTORS["counts"], ids=lambda row: row["id"])
def test_count_on_screen(row: dict[str, Any]) -> None:
    params = {"reveal": {"kind": "typewriter", "durationSeconds": row["durationSeconds"]}}
    shown = revealed_characters(row["text"], params, row["local"], row["clipSeconds"])
    assert shown == row["shown"]


@pytest.mark.parametrize("row", VECTORS["prefixes"], ids=lambda row: f"{row['count']}")
def test_prefix(row: dict[str, Any]) -> None:
    assert revealed_prefix(row["text"], row["count"]) == (row["prefix"], row["used"])


@pytest.mark.parametrize("reveal", VECTORS["malformed"], ids=json.dumps)
def test_a_malformed_reveal_draws_the_text_plainly(reveal: Any) -> None:
    assert text_reveal_of({"reveal": reveal}) is None
    assert revealed_characters("abc", {"reveal": reveal}, 0.0, 4.0) is None


def test_the_model_declares_what_the_published_schema_does() -> None:
    schema = json.loads(PROJECT_SCHEMA.read_text(encoding="utf-8"))["$defs"]["TextReveal"]
    fields = {field.alias or name for name, field in TextReveal.model_fields.items()}
    assert fields == set(schema["properties"])
    assert set(schema["required"]) == {
        field.alias or name
        for name, field in TextReveal.model_fields.items()
        if field.is_required()
    }
    assert schema["properties"]["kind"]["enum"] == ["typewriter"]


def test_a_reveal_survives_an_engine_save(tmp_path: Path) -> None:
    reveal = {"kind": "typewriter", "durationSeconds": 1.5}
    clip = {
        "id": "c",
        "assetId": "__text__",
        "trackId": "t",
        "start": 0.0,
        "end": 4.0,
        "sourceStart": 0.0,
        "sourceEnd": 4.0,
        "effects": [{"id": "c__text", "type": "text", "params": {"text": "Hi", "reveal": reveal}}],
    }
    timeline = {"tracks": [{"id": "t", "type": "overlay", "clips": [clip]}]}
    project = Project.model_validate({"id": "p", "name": "P", "timeline": timeline})
    destination = tmp_path / "project.fp.json"
    ProjectFile.save(project, destination)
    assert json.loads(destination.read_text(encoding="utf-8"))["schemaVersion"] == SCHEMA_VERSION
    loaded = ProjectFile.load(destination)
    assert loaded.timeline.tracks[0].clips[0].effects[0].params["reveal"] == reveal
