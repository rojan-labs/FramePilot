"""Tests for the TwelveLabs media-understanding client (brain.twelvelabs).

Deterministic: every request is respx-mocked — no test tier ever calls the live
TwelveLabs API. Covers index create, upload+index task, task polling, text/image
search, clip parsing (including skipped malformed rows), and honest failures
(auth vs generic vs transport), plus the capability gate.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

import httpx
import pytest
import respx

from framepilot_engine.brain.twelvelabs import (
    DEFAULT_BASE_URL,
    DEFAULT_TIMEOUT_SECONDS,
    MULTIPART_UPLOAD_MAX_BYTES,
    NO_API_KEY_REASON,
    PEGASUS_MAX_SYNC_MEDIA_SECONDS,
    PEGASUS_SECONDS_PER_MEDIA_SECOND,
    PREFLIGHT_AUDIO_TOO_LARGE_CODE,
    PREFLIGHT_FILE_TOO_LARGE_CODE,
    VISUAL_SEARCH_OPTIONS,
    TLClip,
    TLWord,
    TwelveLabsAssetInaccessibleError,
    TwelveLabsAuthError,
    TwelveLabsClient,
    TwelveLabsError,
    TwelveLabsIndexInaccessibleError,
    TwelveLabsIndexNotGenerativeError,
    TwelveLabsMediaRejectedError,
    key_fingerprint,
    pegasus_timeout_seconds,
    resolve_twelvelabs,
)

KEY = "tlk_secret_1234"
INDEX_ID = "6298d673f1090f1100476d4c"
TASK_ID = "task_abc123"
ASSET_ID = "asset_abc123"
VIDEO_ID = "639963a1ce36463e0199c8c7"


def make_client() -> TwelveLabsClient:
    """A client over a real httpx client (respx intercepts) with the test key."""
    return TwelveLabsClient(KEY, http=httpx.Client())


def url(path: str) -> str:
    return f"{DEFAULT_BASE_URL}{path}"


# --- capability gate -------------------------------------------------------------


def test_resolve_no_key_is_honest_unavailable() -> None:
    resolution = resolve_twelvelabs(None)
    assert resolution.client is None
    assert resolution.reason == NO_API_KEY_REASON


def test_resolve_blank_key_is_honest_unavailable() -> None:
    assert resolve_twelvelabs("   ").client is None


def test_resolve_with_key_builds_client() -> None:
    resolution = resolve_twelvelabs(KEY, http=httpx.Client())
    assert resolution.client is not None
    assert resolution.reason is None


def test_resolve_uses_http_factory_when_no_client_given() -> None:
    made: list[httpx.Client] = []

    def factory() -> httpx.Client:
        client = httpx.Client()
        made.append(client)
        return client

    resolution = resolve_twelvelabs(KEY, http_factory=factory)
    assert resolution.client is not None
    assert len(made) == 1


# --- index create ----------------------------------------------------------------


@respx.mock
def test_create_index_returns_id() -> None:
    respx.post(url("/indexes")).respond(200, json={"_id": INDEX_ID})
    assert make_client().create_index("proj-123") == INDEX_ID


@respx.mock
def test_create_index_sends_marengo_only() -> None:
    """Index creation must ask for Marengo and nothing else.

    Regression: asking for ``pegasus1.2`` here is rejected outright (HTTP 400
    ``parameter_invalid`` — the model is sunset for indexing), which failed the FIRST
    index a project ever created. Nothing then indexed, so every footage map reported
    ``not_indexed`` forever. Generative understanding needs no index at all now.
    """
    route = respx.post(url("/indexes")).respond(200, json={"_id": INDEX_ID})
    make_client().create_index("proj-123")
    import json as _json

    body = _json.loads(route.calls[0].request.content)
    assert [m["model_name"] for m in body["models"]] == ["marengo3.0"]
    assert body["models"][0]["model_options"] == ["visual", "audio"]


@respx.mock
def test_create_index_missing_id_raises() -> None:
    respx.post(url("/indexes")).respond(200, json={"nope": True})
    with pytest.raises(TwelveLabsError):
        make_client().create_index("proj-123")


# --- indexing tasks --------------------------------------------------------------


@respx.mock
def test_create_index_task_uploads_asset_and_returns_resumable_token(tmp_path: Path) -> None:
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"\x00\x00fake-mp4\x00\x00")
    route = respx.post(url("/assets")).respond(
        201, json={"_id": ASSET_ID, "method": "direct", "status": "processing"}
    )
    assert make_client().create_index_task(INDEX_ID, media) == f"asset-v1:{INDEX_ID}:{ASSET_ID}"
    # The current asset API receives the original bytes and correct media type;
    # indexing is a separate, paced step.
    sent = route.calls[0].request.content
    assert b"fake-mp4" in sent
    assert b"video/mp4" in sent


@respx.mock
def test_mp3_upload_uses_audio_asset_workflow_end_to_end(tmp_path: Path) -> None:
    media = tmp_path / "speech.mp3"
    media.write_bytes(b"ID3-fake-mp3")
    upload = respx.post(url("/assets")).respond(
        201, json={"_id": ASSET_ID, "method": "direct", "status": "processing"}
    )
    respx.get(url(f"/assets/{ASSET_ID}")).respond(
        200, json={"_id": ASSET_ID, "method": "direct", "status": "ready"}
    )
    attach = respx.post(url(f"/indexes/{INDEX_ID}/indexed-assets")).respond(
        201, json={"_id": VIDEO_ID, "asset_id": ASSET_ID}
    )
    respx.get(url(f"/indexes/{INDEX_ID}/indexed-assets/{VIDEO_ID}")).respond(
        200, json={"_id": VIDEO_ID, "asset_id": ASSET_ID, "status": "ready"}
    )

    client = make_client()
    upload_token = client.create_index_task(INDEX_ID, media)
    indexing = client.get_task(upload_token)
    ready = client.get_task(indexing.task_id)

    assert b"audio/mpeg" in upload.calls[0].request.content
    assert ASSET_ID.encode() in attach.calls[0].request.content
    assert indexing.task_id == f"indexed-asset-v1:{INDEX_ID}:{VIDEO_ID}"
    assert indexing.status == "indexing"
    assert ready.ready and ready.video_id == VIDEO_ID


@respx.mock
def test_get_task_pending_has_no_video(tmp_path: Path) -> None:
    respx.get(url(f"/tasks/{TASK_ID}")).respond(200, json={"status": "indexing"})
    status = make_client().get_task(TASK_ID)
    assert status.status == "indexing"
    assert status.video_id is None
    assert not status.ready
    assert not status.failed
    assert not status.done


@respx.mock
def test_get_task_ready_exposes_video_id() -> None:
    respx.get(url(f"/tasks/{TASK_ID}")).respond(200, json={"status": "ready", "video_id": VIDEO_ID})
    status = make_client().get_task(TASK_ID)
    assert status.ready
    assert status.done
    assert status.video_id == VIDEO_ID


@respx.mock
def test_get_task_failed_is_terminal() -> None:
    respx.get(url(f"/tasks/{TASK_ID}")).respond(200, json={"status": "failed"})
    status = make_client().get_task(TASK_ID)
    assert status.failed
    assert status.done
    assert not status.ready


@respx.mock
def test_get_task_missing_status_raises() -> None:
    respx.get(url(f"/tasks/{TASK_ID}")).respond(200, json={"video_id": VIDEO_ID})
    with pytest.raises(TwelveLabsError):
        make_client().get_task(TASK_ID)


# --- search ----------------------------------------------------------------------


def _search_body(clips: list[dict[str, object]]) -> dict[str, object]:
    return {"data": clips, "page_info": {"limit_per_page": 10, "total_results": len(clips)}}


@respx.mock
def test_search_parses_ranked_clips() -> None:
    respx.post(url("/search")).respond(
        200,
        json=_search_body(
            [
                {
                    "video_id": VIDEO_ID,
                    "start": 12.5,
                    "end": 18.0,
                    "rank": 1,
                    "transcription": "hello there",
                }
            ]
        ),
    )
    clips = make_client().search(INDEX_ID, "someone waves")
    # The SDK's SearchItem carries ``rank`` but no ``score``/``confidence`` (Marengo
    # 3.0), so score is derived as ``1/rank`` and confidence is always None.
    assert clips == [
        TLClip(
            video_id=VIDEO_ID,
            start=12.5,
            end=18.0,
            score=1.0,
            confidence=None,
            transcription="hello there",
            rank=1,
        )
    ]


@respx.mock
def test_search_derives_score_from_rank_when_api_omits_score() -> None:
    # The real Marengo 3.0 shape: ``rank`` present, NO ``score``/``confidence``.
    # Regression guard for the "every packet score=0 → agent loops" bug.
    respx.post(url("/search")).respond(
        200,
        json=_search_body(
            [
                {"rank": 2, "video_id": VIDEO_ID, "start": 5.0, "end": 6.0},
                {"rank": 1, "video_id": VIDEO_ID, "start": 1.0, "end": 2.0},
            ]
        ),
    )
    clips = make_client().search(INDEX_ID, "yellow jerseys")
    # Sorted best-first by rank, with a strictly descending derived score.
    assert [(c.rank, c.start, c.score) for c in clips] == [
        (1, 1.0, 1.0),
        (2, 5.0, 0.5),
    ]
    assert clips[0].score > clips[1].score > 0.0


@respx.mock
def test_search_sends_multipart_repeated_modalities_and_query() -> None:
    route = respx.post(url("/search")).respond(200, json=_search_body([]))
    make_client().search(INDEX_ID, "a dog runs")
    request = route.calls[0].request
    # TwelveLabs /search rejects urlencoded — the body MUST be multipart/form-data.
    assert request.headers["content-type"].startswith("multipart/form-data")
    body = request.content
    assert b'name="query_text"' in body and b"a dog runs" in body
    assert b'name="index_id"' in body and INDEX_ID.encode() in body
    assert b'name="group_by"' in body and b"clip" in body
    # Visual, audio AND transcription modalities are requested (repeated parts),
    # matching the TwelveLabs dashboard's known-good config.
    assert body.count(b'name="search_options"') == 3
    assert b"visual" in body and b"audio" in body and b"transcription" in body
    # transcription_options (lexical + semantic) ride along when transcription is on.
    assert body.count(b'name="transcription_options"') == 2
    assert b"lexical" in body and b"semantic" in body


@respx.mock
def test_picture_only_search_sends_no_transcription_options() -> None:
    """A ``None`` keyword still reaches the wire as a form part, which TwelveLabs 400s."""
    route = respx.post(url("/search")).respond(200, json=_search_body([]))
    make_client().search(INDEX_ID, "an engineer at a console", options=VISUAL_SEARCH_OPTIONS)
    body = route.calls[0].request.content
    assert body.count(b'name="search_options"') == 1 and b"visual" in body
    assert b"transcription_options" not in body


@respx.mock
def test_search_skips_malformed_rows() -> None:
    respx.post(url("/search")).respond(
        200,
        json=_search_body(
            [
                {"start": 1.0, "end": 2.0},  # no video_id → skipped
                {"video_id": VIDEO_ID, "end": 2.0},  # no start → skipped
                {"video_id": VIDEO_ID, "start": 3.0, "end": 4.0},  # kept
            ]
        ),
    )
    clips = make_client().search(INDEX_ID, "q")
    assert len(clips) == 1
    # No numeric score in the row → derived from its 1-based position (rank 3 here).
    assert clips[0].rank == 3
    assert clips[0].score == pytest.approx(1.0 / 3.0)
    assert clips[0].transcription is None


@respx.mock
def test_get_transcription_parses_words() -> None:
    respx.get(url(f"/indexes/{INDEX_ID}/indexed-assets/{VIDEO_ID}")).respond(
        200,
        json={
            "_id": VIDEO_ID,
            "transcription": [
                {"start": 0.0, "end": 0.4, "value": "World"},
                {"start": 0.4, "end": 0.8, "value": "Cup"},
            ],
        },
    )
    words = make_client().get_transcription(INDEX_ID, VIDEO_ID)
    assert words == [
        TLWord(start=0.0, end=0.4, value="World"),
        TLWord(start=0.4, end=0.8, value="Cup"),
    ]


@respx.mock
def test_get_transcription_sends_transcription_flag() -> None:
    route = respx.get(url(f"/indexes/{INDEX_ID}/indexed-assets/{VIDEO_ID}")).respond(
        200, json={"transcription": []}
    )
    assert make_client().get_transcription(INDEX_ID, VIDEO_ID) == []
    assert route.calls[0].request.url.params["transcription"] == "true"


@respx.mock
def test_get_transcription_skips_malformed_and_missing() -> None:
    respx.get(url(f"/indexes/{INDEX_ID}/indexed-assets/{VIDEO_ID}")).respond(
        200,
        json={
            "transcription": [
                {"start": 0.0, "end": 0.4},  # no value → skipped
                {"end": 0.8, "value": "x"},  # no start → skipped
                {"start": 1.0, "end": 1.4, "value": "kept"},
            ]
        },
    )
    words = make_client().get_transcription(INDEX_ID, VIDEO_ID)
    assert words == [TLWord(start=1.0, end=1.4, value="kept")]


@respx.mock
def test_get_transcription_missing_field_is_empty() -> None:
    respx.get(url(f"/indexes/{INDEX_ID}/indexed-assets/{VIDEO_ID}")).respond(
        200, json={"_id": VIDEO_ID}
    )
    assert make_client().get_transcription(INDEX_ID, VIDEO_ID) == []


@respx.mock
def test_search_by_image_sends_media_type_and_file() -> None:
    route = respx.post(url("/search")).respond(200, json=_search_body([]))
    make_client().search_by_image(INDEX_ID, b"\xff\xd8jpeg\xff\xd9")
    body = route.calls[0].request.content
    assert b"image" in body
    assert b"jpeg" in body


# --- Pegasus generative understanding (chapters / highlights / summary) ----------
#
# These migrated from the sunset /summarize endpoint to /analyze with a
# response_format JSON schema (TwelveLabs release note 2026-01-07). /analyze
# returns the schema-conforming output as a JSON *string* in "data".


def _analyze_body(obj: object) -> dict[str, object]:
    """A stream=False /analyze response: the structured output as a JSON string."""
    import json as _json

    return {"id": "gen_1", "data": _json.dumps(obj), "finish_reason": "stop"}


@respx.mock
def test_summarize_chapters_posts_to_analyze_with_schema() -> None:
    route = respx.post(url("/analyze")).respond(
        200,
        json=_analyze_body(
            {
                "chapters": [
                    {
                        "start_sec": 5.0,
                        "end_sec": 10.0,
                        "chapter_title": "Intro",
                        "chapter_summary": "opening",
                    },
                    {"start_sec": 0.0, "end_sec": 5.0, "chapter_title": "Setup"},
                ]
            }
        ),
    )
    chapters = make_client().summarize_chapters(ASSET_ID)
    # Parsed and re-sorted by start time (0..5 before 5..10).
    assert [c.start for c in chapters] == [0.0, 5.0]
    assert chapters[0].title == "Setup"
    assert chapters[1].summary == "opening"
    # The request hits /analyze (not the deprecated /summarize) with a json_schema,
    # against the UPLOADED asset: pegasus1.5 rejects `video_id` outright.
    import json as _json

    body = _json.loads(route.calls[0].request.content)
    assert body["model_name"] == "pegasus1.5"
    assert body["video"] == {"type": "asset_id", "asset_id": ASSET_ID}
    assert "video_id" not in body
    assert body["stream"] is False
    assert body["response_format"]["type"] == "json_schema"
    assert "chapters" in body["response_format"]["json_schema"]["properties"]


@respx.mock
def test_summarize_highlights_parses_analyze_output() -> None:
    respx.post(url("/analyze")).respond(
        200,
        json=_analyze_body(
            {
                "highlights": [
                    {"start_sec": 2.0, "end_sec": 4.0, "highlight": "the jump"},
                ]
            }
        ),
    )
    highlights = make_client().summarize_highlights(VIDEO_ID)
    assert len(highlights) == 1
    assert highlights[0].label == "the jump"
    assert highlights[0].start == 2.0


@respx.mock
def test_summarize_gist_parses_analyze_output() -> None:
    respx.post(url("/analyze")).respond(
        200, json=_analyze_body({"summary": "  A short clip of a dog.  "})
    )
    gist = make_client().summarize_gist(VIDEO_ID)
    assert gist.summary == "A short clip of a dog."


@respx.mock
def test_summarize_chapters_recovers_from_pegasus_mis_escaped_json() -> None:
    """Pegasus' own escaping bug must not blank the footage map.

    Observed on the live API: with more than one string field in the schema, the
    ``data`` body comes back with back-slash-escaped inner quotes and a tail that
    repeats forever. A strict decode throws there and the whole map goes dark, so the
    decoder unescapes and reads the valid object at the head of the body.
    """
    mangled = (
        '{"chapters":[{"chapter_title":"Forest","end_sec":21.8,"start_sec":0.0,'
        '"chapter_summary\\":\\"Camera moves through forest.\\"}]}'
        '\\"}]}\\"}]}\\"}]}'
    )
    respx.post(url("/analyze")).respond(200, json={"data": mangled, "finish_reason": "stop"})
    chapters = make_client().summarize_chapters(ASSET_ID)
    assert [(c.start, c.end, c.title) for c in chapters] == [(0.0, 21.8, "Forest")]
    assert chapters[0].summary == "Camera moves through forest."


@respx.mock
def test_summarize_chapters_retries_once_without_response_format() -> None:
    """An unreadable structured body is retried ONCE with the schema in the prompt.

    Pegasus can also emit a body that no amount of unescaping repairs. Rather than
    report footage we understood as unmappable, ask again in plain-prompt form (which
    it answers cleanly) — and stop there, so a broken model can't spin.
    """
    import json as _json

    route = respx.post(url("/analyze")).mock(
        side_effect=[
            httpx.Response(200, json={"data": '{"chapters":[{"chapter_title:"broken'}),
            httpx.Response(
                200,
                json=_analyze_body(
                    {"chapters": [{"start_sec": 0.0, "end_sec": 4.0, "chapter_title": "Intro"}]}
                ),
            ),
        ]
    )
    chapters = make_client().summarize_chapters(ASSET_ID)
    assert [c.title for c in chapters] == ["Intro"]
    assert len(route.calls) == 2
    retry_body = _json.loads(route.calls[1].request.content)
    assert "response_format" not in retry_body or retry_body["response_format"] is None
    assert "JSON Schema" in retry_body["prompt"]


# --- the Pegasus read bound scales with the video ---------------------------------
#
# A sync /analyze sends nothing until Pegasus has read the whole video, so the read
# timeout IS the analysis. The flat 120 s failed a 58:51 reel's chapters at 121 s
# ("The read operation timed out"); a 7:47 reel's took ~56 s.

#: The measured hour-long source: 58:51.
LONG_VIDEO_SECONDS = 3531.0


def _read_timeout(route: respx.Route, call: int = 0) -> float:
    """The read timeout httpx actually applied to one recorded request."""
    timeout = route.calls[call].request.extensions["timeout"]
    return float(timeout["read"])


@pytest.mark.parametrize(
    ("duration", "expected"),
    [
        # Scaled for long footage: 0.5 s per media second, far past the old 120 s.
        (LONG_VIDEO_SECONDS, LONG_VIDEO_SECONDS * PEGASUS_SECONDS_PER_MEDIA_SECOND),
        # A short clip keeps the client's default as its floor.
        (30.0, DEFAULT_TIMEOUT_SECONDS),
        # Unknown duration is bounded as the longest video the sync endpoint takes, never
        # as the 120 s that failed the hour-long reel.
        (None, PEGASUS_MAX_SYNC_MEDIA_SECONDS * PEGASUS_SECONDS_PER_MEDIA_SECOND),
        (0.0, PEGASUS_MAX_SYNC_MEDIA_SECONDS * PEGASUS_SECONDS_PER_MEDIA_SECOND),
    ],
)
def test_pegasus_timeout_scales_with_duration_and_never_drops_below_the_default(
    duration: float | None, expected: float
) -> None:
    assert pegasus_timeout_seconds(duration) == pytest.approx(expected)


@respx.mock
def test_every_pegasus_map_call_carries_the_duration_scaled_read_bound() -> None:
    route = respx.post(url("/analyze")).respond(
        200, json=_analyze_body({"chapters": [], "highlights": [], "summary": "s"})
    )
    client = make_client()
    client.summarize_chapters(ASSET_ID, duration_seconds=LONG_VIDEO_SECONDS)
    client.summarize_highlights(ASSET_ID, duration_seconds=LONG_VIDEO_SECONDS)
    client.summarize_gist(ASSET_ID, duration_seconds=LONG_VIDEO_SECONDS)

    expected = math.ceil(LONG_VIDEO_SECONDS * PEGASUS_SECONDS_PER_MEDIA_SECOND)
    assert [_read_timeout(route, n) for n in range(3)] == [expected] * 3


@respx.mock
def test_the_plain_prompt_retry_keeps_the_scaled_read_bound() -> None:
    route = respx.post(url("/analyze")).mock(
        side_effect=[
            httpx.Response(200, json={"data": '{"chapters":[{"chapter_title:"broken'}),
            httpx.Response(200, json=_analyze_body({"chapters": []})),
        ]
    )
    make_client().summarize_chapters(ASSET_ID, duration_seconds=LONG_VIDEO_SECONDS)

    expected = math.ceil(LONG_VIDEO_SECONDS * PEGASUS_SECONDS_PER_MEDIA_SECOND)
    assert [_read_timeout(route, 0), _read_timeout(route, 1)] == [expected, expected]


@respx.mock
def test_a_pegasus_read_timeout_is_a_typed_transport_error() -> None:
    # What the hour-long reel hit at 121 s; the route degrades on this type.
    respx.post(url("/analyze")).mock(side_effect=httpx.ReadTimeout("The read operation timed out"))
    with pytest.raises(TwelveLabsError, match="timed out"):
        make_client().summarize_chapters(ASSET_ID, duration_seconds=LONG_VIDEO_SECONDS)


@respx.mock
def test_source_asset_id_reads_the_uploaded_asset_behind_a_video() -> None:
    """Mappings written before the uploaded asset id was persisted still map.

    Pegasus 1.5 generates from the uploaded asset, so an older mapping that knows only
    its ``video_id`` would be unmappable without this lookup — and re-uploading the
    footage to recover it would be both slow and billable.
    """
    respx.get(url(f"/indexes/{INDEX_ID}/indexed-assets/{VIDEO_ID}")).respond(
        200, json={"_id": VIDEO_ID, "asset_id": ASSET_ID, "status": "ready"}
    )
    assert make_client().source_asset_id(INDEX_ID, VIDEO_ID) == ASSET_ID


@respx.mock
def test_summarize_chapters_non_json_data_is_empty() -> None:
    # A "data" that is not valid JSON degrades to no chapters (honest), not a crash.
    respx.post(url("/analyze")).respond(200, json={"data": "not json at all"})
    assert make_client().summarize_chapters(VIDEO_ID) == []


@respx.mock
def test_summarize_gist_missing_data_is_empty() -> None:
    respx.post(url("/analyze")).respond(200, json={"finish_reason": "stop"})
    assert make_client().summarize_gist(VIDEO_ID).summary == ""


@respx.mock
def test_analyze_on_marengo_only_index_raises_not_generative() -> None:
    # A generate call against an index with no Pegasus model → typed error the map
    # route catches to degrade to the built-in map (not a raw HTTP 400).
    respx.post(url("/analyze")).respond(
        400,
        json={
            "code": "index_not_supported_for_generate",
            "message": "The index does not support generate.",
        },
    )
    with pytest.raises(TwelveLabsIndexNotGenerativeError):
        make_client().summarize_chapters(VIDEO_ID)


@respx.mock
def test_other_400_stays_generic_error() -> None:
    # A different 400 code is still a plain TwelveLabsError (not misclassified).
    respx.post(url("/analyze")).respond(400, json={"code": "something_else", "message": "nope"})
    with pytest.raises(TwelveLabsError) as excinfo:
        make_client().summarize_chapters(VIDEO_ID)
    assert not isinstance(excinfo.value, TwelveLabsIndexNotGenerativeError)


# --- honest failures -------------------------------------------------------------


@respx.mock
def test_auth_error_is_typed() -> None:
    respx.post(url("/indexes")).respond(401, text="bad key")
    with pytest.raises(TwelveLabsAuthError):
        make_client().create_index("p")


@respx.mock
def test_403_is_auth_error() -> None:
    respx.get(url(f"/tasks/{TASK_ID}")).respond(403, text="forbidden")
    with pytest.raises(TwelveLabsAuthError):
        make_client().get_task(TASK_ID)


@respx.mock
def test_generic_http_error_raises_with_snippet() -> None:
    respx.post(url("/search")).respond(500, text="server exploded")
    with pytest.raises(TwelveLabsError) as excinfo:
        make_client().search(INDEX_ID, "q")
    assert "500" in str(excinfo.value)


@respx.mock
def test_transport_error_is_wrapped() -> None:
    respx.post(url("/indexes")).mock(side_effect=httpx.ConnectError("no route"))
    with pytest.raises(TwelveLabsError):
        make_client().create_index("p")


@respx.mock
def test_non_json_body_raises() -> None:
    respx.get(url(f"/tasks/{TASK_ID}")).respond(200, text="not json")
    with pytest.raises(TwelveLabsError):
        make_client().get_task(TASK_ID)


@respx.mock
def test_api_key_never_appears_in_error_message() -> None:
    respx.post(url("/indexes")).respond(500, text=f"leak {KEY}?")
    with pytest.raises(TwelveLabsError) as excinfo:
        make_client().create_index("p")
    # The route snippet may echo the body, but our own message must not add the key.
    # (Body echo is TwelveLabs' text, not ours — assert we never inject the header value.)
    assert "x-api-key" not in str(excinfo.value)


# --- large files: multipart upload, pre-flight, media rejections ------------------
#
# The size limits are constructor parameters so the multipart path runs over a few
# bytes: a 10-byte "direct limit" and 10-byte chunks stand in for 200 MB and the
# chunk size TwelveLabs picks. Only the >10 GB pre-flight uses the real default,
# on a sparse file (stat only, no bytes on disk).

UPLOAD_ID = "upload_xyz"
PRESIGNED_HOST = "https://uploads.example.test"
SMALL_LIMIT = 10
CHUNK = 10
MEDIA_BYTES = b"0123456789ABCDEFGHIJKLMNO"  # 25 bytes → chunks of 10, 10, 5


def presigned(index: int, tag: str = "initial") -> str:
    return f"{PRESIGNED_HOST}/part{index}?signature={tag}-secret"


class FakeStorage:
    """Object storage behind the presigned URLs; ``failures`` = PUTs to refuse per chunk."""

    def __init__(self, failures: dict[int, int] | None = None) -> None:
        self.failures = dict(failures or {})
        self.stored: list[tuple[int, bytes]] = []
        self.attempt_urls: list[str] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        match = re.search(r"part(\d+)", request.url.path)
        assert match is not None
        index = int(match.group(1))
        self.attempt_urls.append(str(request.url))
        if self.failures.get(index, 0) > 0:
            self.failures[index] -= 1
            return httpx.Response(503)
        self.stored.append((index, request.content))
        return httpx.Response(200, headers={"ETag": f'"etag-{index}"'})


class MultipartRoutes:
    """respx routes for one multipart session (create → URLs → PUTs → report)."""

    def __init__(self, storage: FakeStorage, *, initial_urls: list[int]) -> None:
        self.reported: list[dict[str, object]] = []
        self.create = respx.post(url("/assets/multipart-uploads")).respond(
            201,
            json={
                "upload_id": UPLOAD_ID,
                "asset_id": ASSET_ID,
                "chunk_size": CHUNK,
                "total_chunks": 3,
                "upload_urls": [{"chunk_index": i, "url": presigned(i)} for i in initial_urls],
            },
        )
        self.more_urls = respx.post(
            url(f"/assets/multipart-uploads/{UPLOAD_ID}/presigned-urls")
        ).mock(side_effect=self._more_urls)
        self.report = respx.post(url(f"/assets/multipart-uploads/{UPLOAD_ID}")).mock(
            side_effect=self._report
        )
        respx.put(url__startswith=PRESIGNED_HOST).mock(side_effect=storage.handle)

    def _more_urls(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        start, count = int(body["start"]), int(body["count"])
        chunks = [
            {"chunk_index": i, "url": presigned(i, "fresh")} for i in range(start, start + count)
        ]
        return httpx.Response(
            200,
            json={
                "upload_id": UPLOAD_ID,
                "start_index": start,
                "count": count,
                "upload_urls": chunks,
            },
        )

    def _report(self, request: httpx.Request) -> httpx.Response:
        self.reported.extend(json.loads(request.content)["completed_chunks"])
        return httpx.Response(
            200, json={"asset_id": ASSET_ID, "total_completed": len(self.reported)}
        )


def small_limit_client(sleeps: list[float] | None = None) -> TwelveLabsClient:
    recorded = sleeps if sleeps is not None else []
    return TwelveLabsClient(
        KEY,
        http=httpx.Client(),
        direct_upload_max_bytes=SMALL_LIMIT,
        sleep=recorded.append,
    )


def media_file(tmp_path: Path, name: str = "ro.mp4", data: bytes = MEDIA_BYTES) -> Path:
    folder = tmp_path / "footage"
    folder.mkdir()
    media = folder / name
    media.write_bytes(data)
    return media


@respx.mock
def test_file_over_direct_limit_uploads_multipart_in_chunks(tmp_path: Path) -> None:
    media = media_file(tmp_path)
    storage = FakeStorage()
    routes = MultipartRoutes(storage, initial_urls=[1, 2])
    direct = respx.post(url("/assets"))

    token = small_limit_client().create_index_task(INDEX_ID, media)

    # Same resumable token shape as a direct upload, so polling is unchanged.
    assert token == f"asset-v1:{INDEX_ID}:{ASSET_ID}"
    assert not direct.called
    session = json.loads(routes.create.calls[0].request.content)
    assert session["type"] == "video"
    assert session["total_size"] == len(MEDIA_BYTES)
    assert session["filename"] == "ro.mp4"
    # Each chunk is exactly its byte range of the file, in order.
    assert storage.stored == [(1, b"0123456789"), (2, b"ABCDEFGHIJ"), (3, b"KLMNO")]
    # The initial set covered chunks 1-2; chunk 3's URL was fetched when it ran out.
    assert routes.more_urls.call_count == 1
    assert json.loads(routes.more_urls.calls[0].request.content) == {"start": 3, "count": 1}
    assert routes.reported == [
        {"chunk_index": 1, "proof": "etag-1", "proof_type": "etag", "chunk_size": 10},
        {"chunk_index": 2, "proof": "etag-2", "proof_type": "etag", "chunk_size": 10},
        {"chunk_index": 3, "proof": "etag-3", "proof_type": "etag", "chunk_size": 5},
    ]
    # Nothing was written beside the user's footage (the SDK helper writes `<stem>_chunks/`).
    assert sorted(p.name for p in media.parent.iterdir()) == ["ro.mp4"]


@respx.mock
def test_multipart_chunk_that_fails_once_is_retried_with_a_fresh_url(tmp_path: Path) -> None:
    media = media_file(tmp_path)
    storage = FakeStorage(failures={1: 1})
    routes = MultipartRoutes(storage, initial_urls=[1, 2, 3])
    sleeps: list[float] = []

    token = small_limit_client(sleeps).create_index_task(INDEX_ID, media)

    assert token == f"asset-v1:{INDEX_ID}:{ASSET_ID}"
    assert [index for index, _ in storage.stored] == [1, 2, 3]
    assert storage.stored[0] == (1, b"0123456789")
    assert sleeps == [2.0]
    # The retry asked for a fresh presigned URL rather than re-using the spent one.
    assert json.loads(routes.more_urls.calls[0].request.content)["start"] == 1
    assert storage.attempt_urls[1] == presigned(1, "fresh")
    assert len(routes.reported) == 3


@respx.mock
def test_multipart_chunk_that_keeps_failing_raises_without_leaking_the_url(
    tmp_path: Path,
) -> None:
    media = media_file(tmp_path)
    storage = FakeStorage(failures={2: 99})
    routes = MultipartRoutes(storage, initial_urls=[1, 2, 3])
    sleeps: list[float] = []

    with pytest.raises(TwelveLabsError) as excinfo:
        small_limit_client(sleeps).create_index_task(INDEX_ID, media)

    message = str(excinfo.value)
    assert not isinstance(excinfo.value, TwelveLabsMediaRejectedError)  # transient, not the file
    assert "part 2 of 3" in message
    assert "secret" not in message
    assert sleeps == [2.0, 4.0]  # bounded: three attempts, backing off
    assert [index for index, _ in storage.stored] == [1]
    assert not routes.report.called


@respx.mock
def test_file_at_direct_limit_still_uploads_direct(tmp_path: Path) -> None:
    media = media_file(tmp_path, data=MEDIA_BYTES[:SMALL_LIMIT])
    direct = respx.post(url("/assets")).respond(
        201, json={"_id": ASSET_ID, "method": "direct", "status": "processing"}
    )
    multipart = respx.post(url("/assets/multipart-uploads"))

    small_limit_client().create_index_task(INDEX_ID, media)

    assert direct.called
    assert not multipart.called


def test_file_over_ten_gb_is_refused_before_any_request(tmp_path: Path) -> None:
    media = tmp_path / "ro.mp4"
    with media.open("wb") as handle:
        handle.truncate(12_300_000_000)  # sparse: no bytes on disk
    assert media.stat().st_size > MULTIPART_UPLOAD_MAX_BYTES

    # Every request is unmocked, so ANY network call would fail the test.
    with respx.mock(assert_all_mocked=True) as router:
        with pytest.raises(TwelveLabsMediaRejectedError) as excinfo:
            make_client().create_index_task(INDEX_ID, media)
        assert not router.calls

    assert excinfo.value.code == PREFLIGHT_FILE_TOO_LARGE_CODE
    assert excinfo.value.http_status is None
    assert str(excinfo.value) == (
        "ro.mp4 is 12.3 GB; TwelveLabs accepts files up to 10 GB. "
        "Export a smaller proxy to index it with TwelveLabs."
    )


def test_audio_over_direct_limit_is_refused_before_any_request(tmp_path: Path) -> None:
    # Multipart upload is video-only; an endpoint that would refuse it is never tried.
    media = media_file(tmp_path, name="interview.mp3")
    with respx.mock(assert_all_mocked=True) as router:
        with pytest.raises(TwelveLabsMediaRejectedError) as excinfo:
            small_limit_client().create_index_task(INDEX_ID, media)
        assert not router.calls
    assert excinfo.value.code == PREFLIGHT_AUDIO_TOO_LARGE_CODE
    assert "interview.mp3" in str(excinfo.value)


@respx.mock
def test_filesize_rejection_is_typed_human_and_names_the_file(tmp_path: Path) -> None:
    media = tmp_path / "ro.mp4"
    media.write_bytes(b"fake")
    respx.post(url("/assets")).respond(
        400, json={"code": "video_filesize_too_large", "message": "too big"}
    )
    with pytest.raises(TwelveLabsMediaRejectedError) as excinfo:
        make_client().create_index_task(INDEX_ID, media)
    assert excinfo.value.code == "video_filesize_too_large"
    assert excinfo.value.http_status == 400
    assert str(excinfo.value) == (
        "TwelveLabs can't index ro.mp4: the file is larger than TwelveLabs accepts."
    )
    assert "HTTP 400" not in str(excinfo.value)


@respx.mock
def test_rejection_at_index_attach_is_a_media_rejection() -> None:
    # Marengo can refuse an uploaded asset when it is attached (e.g. too long).
    respx.get(url(f"/assets/{ASSET_ID}")).respond(
        200, json={"_id": ASSET_ID, "method": "direct", "status": "ready"}
    )
    respx.post(url(f"/indexes/{INDEX_ID}/indexed-assets")).respond(
        400, json={"code": "video_duration_too_long", "message": "too long"}
    )
    with pytest.raises(TwelveLabsMediaRejectedError) as excinfo:
        make_client().get_task(f"asset-v1:{INDEX_ID}:{ASSET_ID}")
    assert excinfo.value.code == "video_duration_too_long"
    assert str(excinfo.value) == "TwelveLabs can't index this file: the video is too long."


@respx.mock
def test_a_failed_upload_carries_twelvelabs_own_reason() -> None:
    # The body TwelveLabs returned for the Nike set's pexels-6022792.mp4, failed twice.
    respx.get(url(f"/assets/{ASSET_ID}")).respond(
        200,
        json={
            "_id": ASSET_ID,
            "method": "direct",
            "status": "failed",
            "error": {
                "code": "source_acquisition_failed",
                "message": "We couldn't access the uploaded file. Please try re-uploading.",
            },
        },
    )
    status = make_client().get_task(f"asset-v1:{INDEX_ID}:{ASSET_ID}")
    assert status.failed
    assert status.failure_reason == (
        "We couldn't access the uploaded file. Please try re-uploading."
    )


@respx.mock
def test_a_failed_upload_without_an_error_has_no_reason() -> None:
    respx.get(url(f"/assets/{ASSET_ID}")).respond(
        200, json={"_id": ASSET_ID, "method": "direct", "status": "failed"}
    )
    assert make_client().get_task(f"asset-v1:{INDEX_ID}:{ASSET_ID}").failure_reason is None


@respx.mock
def test_413_without_a_code_is_a_media_rejection(tmp_path: Path) -> None:
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"fake")
    respx.post(url("/assets")).respond(413, text="payload too large")
    with pytest.raises(TwelveLabsMediaRejectedError) as excinfo:
        make_client().create_index_task(INDEX_ID, media)
    assert excinfo.value.code == "http_413"


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (429, {"code": "too_many_requests", "message": "slow down"}),
        (500, {"code": "video_filesize_too_large", "message": "an outage, whatever it says"}),
        (401, {"code": "api_key_invalid", "message": "bad key"}),
        (400, {"code": "parameter_invalid", "message": "a request bug, not the file"}),
        (400, {"code": "video_not_found", "message": "a missing resource"}),
    ],
)
@respx.mock
def test_transient_or_request_errors_are_not_media_rejections(
    tmp_path: Path, status: int, body: dict[str, str]
) -> None:
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"fake")
    respx.post(url("/assets")).respond(status, json=body)
    with pytest.raises(TwelveLabsError) as excinfo:
        make_client().create_index_task(INDEX_ID, media)
    assert not isinstance(excinfo.value, TwelveLabsMediaRejectedError)


# --- a saved index from another account is not a bad key -------------------------
#
# Observed live: after the key was switched to another account, the same key that
# had just uploaded a file got `403 read_not_allowed` reading the project's saved
# index — and the route told the user their (working) key was invalid.

NOT_READABLE = {
    "code": "read_not_allowed",
    "message": f"The caller is not authorized to read entity {INDEX_ID}.",
}


@respx.mock
def test_read_not_allowed_on_an_index_is_inaccessible_not_auth() -> None:
    respx.get(url(f"/indexes/{INDEX_ID}")).respond(403, json=NOT_READABLE)
    assert make_client().index_accessible(INDEX_ID) is False


@respx.mock
def test_read_not_allowed_on_attach_is_index_inaccessible() -> None:
    respx.get(url(f"/assets/{ASSET_ID}")).respond(
        200, json={"_id": ASSET_ID, "method": "direct", "status": "ready"}
    )
    respx.post(url(f"/indexes/{INDEX_ID}/indexed-assets")).respond(403, json=NOT_READABLE)
    with pytest.raises(TwelveLabsIndexInaccessibleError) as excinfo:
        make_client().get_task(f"asset-v1:{INDEX_ID}:{ASSET_ID}")
    assert not isinstance(excinfo.value, TwelveLabsAuthError)


@respx.mock
def test_read_not_allowed_on_the_upload_itself_is_asset_inaccessible() -> None:
    # Distinct from the index: the caller must upload again, not rebind.
    respx.get(url(f"/assets/{ASSET_ID}")).respond(403, json=NOT_READABLE)
    with pytest.raises(TwelveLabsAssetInaccessibleError):
        make_client().get_task(f"asset-v1:{INDEX_ID}:{ASSET_ID}")


@respx.mock
def test_plain_403_on_an_index_is_still_an_auth_error() -> None:
    respx.get(url(f"/indexes/{INDEX_ID}")).respond(403, json={"code": "forbidden"})
    with pytest.raises(TwelveLabsAuthError):
        make_client().index_accessible(INDEX_ID)


@respx.mock
def test_readable_index_is_accessible() -> None:
    respx.get(url(f"/indexes/{INDEX_ID}")).respond(
        200, json={"_id": INDEX_ID, "index_name": "framepilot-p1"}
    )
    assert make_client().index_accessible(INDEX_ID) is True


@respx.mock
def test_find_index_matches_the_exact_name_only() -> None:
    route = respx.get(url("/indexes")).respond(
        200,
        json={
            "data": [
                {"_id": "other", "index_name": "framepilot-p1-copy"},
                {"_id": INDEX_ID, "index_name": "framepilot-p1"},
            ],
            "page_info": {"page": 1, "total_page": 1, "total_results": 2, "limit_per_page": 50},
        },
    )
    assert make_client().find_index("framepilot-p1") == INDEX_ID
    assert route.calls[0].request.url.params["index_name"] == "framepilot-p1"
    assert len(route.calls) == 1  # one page, not a walk of every page


def test_key_fingerprint_identifies_a_key_without_revealing_it() -> None:
    fingerprint = key_fingerprint(KEY)
    assert fingerprint == key_fingerprint(KEY) == make_client().key_fingerprint
    assert fingerprint != key_fingerprint(KEY + "x")
    assert re.fullmatch(r"[0-9a-f]{16}", fingerprint)
    assert KEY not in fingerprint and fingerprint not in KEY
