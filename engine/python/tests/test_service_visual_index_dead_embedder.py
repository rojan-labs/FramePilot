"""A dead embeddings endpoint is absent coverage, not the end of the job.

Observed on a real setup: the NVIDIA embeddings endpoint answered HTTP 410 (Gone). The
first asset's refusal stopped the whole index job, so no later asset was processed, the
tiers that need no key never ran, and the job was filed as "all keys failing", which sent
the editor to check keys that had nothing wrong with them.

The REAL embeddings client runs here, over an ``httpx.MockTransport``: which status means
what, and how many requests a job makes, are properties of that client and the route
together. Decodes and the tier-2 pack are faked at the service seam and every brain write
is real SQLite, as in ``test_service_visual_index.py``.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

import framepilot_engine.service as service_module
from framepilot_engine.brain import visual_embed as visual_embed_module
from framepilot_engine.brain.store import open_brain
from framepilot_engine.brain.twelvelabs import TwelveLabsClientResolution
from framepilot_engine.brain.visual_outcomes import failed_outcomes
from framepilot_engine.config import Settings
from framepilot_engine.service import create_app
from tests.test_service_twelvelabs_stills import _RecordingTL
from tests.test_service_visual_index import (
    _FakePackClient,
    _image_probe,
    _pack_handle,
    _seed_asset,
    _seed_measured_shots,
    _span,
    _video_probe,
)

GONE = "the embeddings service answered HTTP 410 (gone)"
SKIPPED_GONE = f"skipped: {GONE}"
NO_ACCESS = "the embeddings service answered HTTP 404 (this account has no access to the model)"
NOT_FOUND = "the embeddings service answered HTTP 404 (not found)"
#: The ids are made up; the shape is what NVIDIA answers a valid key whose account was
#: never given the model.
FUNCTION_ID = "0b5c1d7e-1111-4222-8333-944444444444"
ACCOUNT_ID = "Zx9-account_Qk3"
NO_ACCESS_BODY = {
    "status": 404,
    "title": "Not Found",
    "detail": f"Function '{FUNCTION_ID}': Not found for account '{ACCOUNT_ID}'",
}
ASSETS = ["a", "b", "c"]


class _FakeEmbeddingsHttp:
    """Answers every embeddings request with one status and body; counts the requests."""

    def __init__(self, status: int, body: dict[str, Any] | None = None) -> None:
        self.status = status
        self.body = body or {"detail": "answered by the test"}
        self.keys: list[str] = []
        self._lock = threading.Lock()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        with self._lock:
            self.keys.append(request.headers["Authorization"].removeprefix("Bearer "))
        return httpx.Response(self.status, json=self.body)


def _client(
    root: Path, monkeypatch: pytest.MonkeyPatch, http: _FakeEmbeddingsHttp, *, keys: str = "k1"
) -> TestClient:
    transport_client = httpx.Client(transport=httpx.MockTransport(http))
    monkeypatch.setattr(visual_embed_module, "_default_http", lambda: transport_client)
    monkeypatch.setattr(service_module, "detect_scenes", lambda path, **kw: [])
    monkeypatch.setattr(service_module, "sample_asset", lambda path, **kw: [_span(0.0, 3.0)])
    monkeypatch.setattr(
        service_module, "extract_keyframe_jpeg", lambda path, t, **kw: b"\xff\xd8jpeg"
    )
    monkeypatch.setattr(service_module, "LocalVisualDescribeClient", _FakePackClient)
    return TestClient(create_app(Settings(projects_root=root, nvidia_embeddings_keys=keys)))


def _seed(root: Path, asset_ids: list[str] = ASSETS) -> None:
    for asset_id in asset_ids:
        _seed_asset(root, "p1", asset_id, f"{asset_id}.mp4", _video_probe())
        _seed_measured_shots(root, "p1", asset_id, [(0.0, 3.0)])


def _drain(client: TestClient, **body: Any) -> list[dict[str, Any]]:
    """Re-post until the host's loop would stop; returns every slice's response."""
    slices: list[dict[str, Any]] = []
    payload: dict[str, Any] = {"projectId": "p1", "assetIds": ASSETS, **body}
    for _ in range(20):
        slices.append(client.post("/brain/visual/index", json=payload).json())
        if slices[-1]["done"] or slices[-1]["reason"] or not slices[-1]["available"]:
            return slices
        payload["jobId"] = slices[-1]["jobId"]
    raise AssertionError("the job never reached a terminal slice")


def _outcome_tiers(root: Path) -> dict[str, dict[str, str]]:
    """Each asset's journaled per-tier disposition, which outlives the response."""
    with open_brain(root, "p1") as store:
        return {a: store.list_analysis(a, kind="visual:outcome")[0].result["tiers"] for a in ASSETS}


@pytest.mark.parametrize("max_assets", [1, 4])
@pytest.mark.parametrize("keys", ["k1", "k1,k2,k3"])
def test_a_gone_endpoint_ends_the_job_done_with_honest_coverage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, max_assets: int, keys: str
) -> None:
    http = _FakeEmbeddingsHttp(410)
    client = _client(tmp_path, monkeypatch, http, keys=keys)
    _seed(tmp_path)

    slices = _drain(client, maxAssets=max_assets, visualDescribePack=_pack_handle(tmp_path))
    last = slices[-1]

    assert (last["done"], last["reason"]) == (True, None)
    assert (last["cursor"], last["total"]) == (3, 3)
    assert last["tiers"]["labelled"] == SKIPPED_GONE
    assert last["coverage"] == {"measured": 3, "labelled": 0, "described": 3, "total": 3}
    assert _outcome_tiers(tmp_path) == {
        asset: {"measured": "ok", "labelled": SKIPPED_GONE, "described": "ok"} for asset in ASSETS
    }
    # One request for the whole job, however many assets a slice prepares and however many
    # keys there are: no key makes a missing service answer.
    assert len(http.keys) == 1
    assert "all_keys_failing" not in str(slices)
    with open_brain(tmp_path, "p1") as store:
        job = next(j for j in store.list_jobs() if j.kind == "visual-index")
        assert (job.state, job.error) == ("done", None)
        assert failed_outcomes(store) == []


def test_an_account_without_access_degrades_the_same_way_and_is_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A 404 can be about the account, which is the one thing here an editor can fix."""
    caplog.set_level(logging.DEBUG)
    http = _FakeEmbeddingsHttp(404, NO_ACCESS_BODY)
    client = _client(tmp_path, monkeypatch, http, keys="k1,k2")
    _seed(tmp_path)

    slices = _drain(client, maxAssets=1, visualDescribePack=_pack_handle(tmp_path))
    last = slices[-1]

    assert (last["done"], last["reason"], last["cursor"]) == (True, None, 3)
    assert last["coverage"] == {"measured": 3, "labelled": 0, "described": 3, "total": 3}
    assert {tiers["labelled"] for tiers in _outcome_tiers(tmp_path).values()} == {
        f"skipped: {NO_ACCESS}"
    }
    assert len(http.keys) == 1

    params = {"projectId": "p1"}
    answers = [
        client.get("/brain/visual/status", params=params).json(),
        client.post("/brain/visual/footage-map", json=params).json(),
        client.post("/brain/visual/describe", json={**params, "assetId": "a"}).json(),
        client.post("/brain/visual/search", json={**params, "query": "a dog"}).json(),
    ]
    assert [answer["reason"] for answer in answers] == [NO_ACCESS] * 4

    with open_brain(tmp_path, "p1") as store:
        jobs = [(job.state, job.error, job.payload) for job in store.list_jobs()]
    seen = f"{slices}{answers}{jobs}{_outcome_tiers(tmp_path)}{caplog.text}"
    assert NO_ACCESS in caplog.text
    assert FUNCTION_ID not in seen
    assert ACCOUNT_ID not in seen


def test_every_asset_records_the_skip_without_a_tier2_producer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = _FakeEmbeddingsHttp(404)
    client = _client(tmp_path, monkeypatch, http)
    _seed(tmp_path)

    last = _drain(client, maxAssets=1)[-1]

    assert (last["done"], last["cursor"], len(http.keys)) == (True, 3, 1)
    assert {tiers["labelled"] for tiers in _outcome_tiers(tmp_path).values()} == {
        f"skipped: {NOT_FOUND}"
    }


def test_a_new_job_asks_the_service_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The verdict is the job's, so a service that comes back is found by the next job."""
    http = _FakeEmbeddingsHttp(410)
    client = _client(tmp_path, monkeypatch, http)
    _seed(tmp_path)
    _drain(client)
    _drain(client)
    assert len(http.keys) == 2


def test_a_machine_with_no_key_describes_every_asset(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The keyless job this degrades to: it used to end before tier 2 started."""
    http = _FakeEmbeddingsHttp(410)
    client = _client(tmp_path, monkeypatch, http, keys="")
    _seed(tmp_path)
    last = _drain(client, visualDescribePack=_pack_handle(tmp_path))[-1]
    assert last["done"] is True
    assert last["coverage"] == {"measured": 3, "labelled": 0, "described": 3, "total": 3}
    assert http.keys == []


@pytest.mark.parametrize("status", [401, 429])
def test_failing_keys_still_exhaust_the_ring(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    http = _FakeEmbeddingsHttp(status)
    client = _client(tmp_path, monkeypatch, http, keys="k1,k2")
    _seed(tmp_path)

    last = _drain(client, maxAssets=1)[-1]

    assert (last["done"], last["reason"], last["cursor"]) == (False, "all_keys_failing", 0)
    assert http.keys == ["k1", "k2"]
    with open_brain(tmp_path, "p1") as store:
        job = next(j for j in store.list_jobs() if j.kind == "visual-index")
        assert (job.state, job.error) == ("failed", "all_keys_failing")


def test_a_refused_request_stops_the_job_and_does_not_blame_the_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = _FakeEmbeddingsHttp(422)
    client = _client(tmp_path, monkeypatch, http)
    _seed(tmp_path)

    last = _drain(client, maxAssets=1)[-1]

    reason = "The embeddings service refused the request (HTTP 422)."
    assert (last["done"], last["reason"], last["cursor"]) == (False, reason, 0)
    with open_brain(tmp_path, "p1") as store:
        job = next(j for j in store.list_jobs() if j.kind == "visual-index")
        assert (job.state, job.error) == ("failed", reason)


# --- the surfaces that read the verdict afterwards --------------------------------


def test_every_reader_names_the_service_afterwards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _client(tmp_path, monkeypatch, _FakeEmbeddingsHttp(410))
    _seed(tmp_path)
    before = client.get("/brain/visual/status", params={"projectId": "p1"}).json()
    assert (before["available"], before["reason"]) == (True, None)
    _drain(client)

    status = client.get("/brain/visual/status", params={"projectId": "p1"}).json()
    assert (status["available"], status["reason"]) == (True, GONE)
    assert status["lastJob"]["state"] == "done"
    footage_map = client.post("/brain/visual/footage-map", json={"projectId": "p1"}).json()
    assert (footage_map["available"], footage_map["reason"]) == (True, GONE)
    described = client.post(
        "/brain/visual/describe", json={"projectId": "p1", "assetId": "a"}
    ).json()
    assert (described["available"], described["reason"], described["packets"]) == (True, GONE, [])


def test_search_is_unavailable_and_names_the_service(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _client(tmp_path, monkeypatch, _FakeEmbeddingsHttp(410))
    _seed(tmp_path)
    response = client.post("/brain/visual/search", json={"projectId": "p1", "query": "a dog"})
    assert response.status_code == 200
    body = response.json()
    assert (body["available"], body["reason"], body["packets"]) == (False, GONE, [])


# --- stills on the TwelveLabs route use the same embedder -------------------------


def test_stills_beside_twelvelabs_do_not_stop_the_footage_behind_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Four stills in a row used to trip the "this index is broken" stop at the third."""
    http = _FakeEmbeddingsHttp(410)
    client = _client(tmp_path, monkeypatch, http)
    tl = _RecordingTL()
    monkeypatch.setattr(
        service_module,
        "resolve_twelvelabs",
        lambda key=None: TwelveLabsClientResolution(client=tl),  # type: ignore[arg-type]
    )
    stills = ["s1", "s2", "s3", "s4"]
    for asset_id in stills:
        (tmp_path / f"{asset_id}.png").write_bytes(b"png")
        _seed_asset(tmp_path, "p1", asset_id, f"{asset_id}.png", _image_probe())
        _seed_measured_shots(tmp_path, "p1", asset_id, [(0.0, 0.0)])
    (tmp_path / "vid.mp4").write_bytes(b"mp4")
    _seed_asset(tmp_path, "p1", "vid", "vid.mp4", _video_probe())
    _seed_measured_shots(tmp_path, "p1", "vid", [(0.0, 3.0)])

    last = _drain(client, assetIds=[*stills, "vid"], maxAssets=1)[-1]

    assert last["cursor"] == 5
    assert tl.uploads == ["vid.mp4"]
    assert last["reason"] == f"4 of 5 assets failed to index; last: {GONE}"
    assert len(http.keys) == 1
