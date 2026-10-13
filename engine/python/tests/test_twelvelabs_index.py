"""Tests for the TwelveLabs route-side glue (brain.twelvelabs_index).

Real SQLite brain (migration-free storage over the existing tables), a fake
TwelveLabs client, and an injected clock/sleep so the paced polling is exercised
deterministically without the live API.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest

from framepilot_engine.brain import twelvelabs_index
from framepilot_engine.brain.described import described_from_summary
from framepilot_engine.brain.ledger_models import ShotRecord
from framepilot_engine.brain.slice_work import PENDING, Pending, SliceWork
from framepilot_engine.brain.store import BrainStore, open_brain
from framepilot_engine.brain.twelvelabs import (
    TL_UPLOAD_POLICY_VERSION,
    TaskStatus,
    TLChapter,
    TLClip,
    TwelveLabsAssetInaccessibleError,
    TwelveLabsError,
    TwelveLabsMediaRejectedError,
)
from framepilot_engine.brain.twelvelabs_index import (
    TL_DESCRIBED_MODEL,
    TL_REJECTED_STATUS,
    TL_UPLOADING_STATUS,
    UPLOADING_REASON,
    TLIndexOutcome,
    bind_index,
    chapters_to_packets,
    clips_to_packets,
    describe_shots_from_chapters,
    is_twelvelabs_description,
    poll_index_asset,
    read_index_id,
    read_index_key_fingerprint,
    read_usable_index_id,
    read_video_mapping,
    store_index_id,
    store_video_mapping,
    video_to_asset_map,
)


def _seed_asset(root: Path, asset_id: str = "vid", project_id: str = "p1") -> None:
    with open_brain(root, project_id) as store:
        store.upsert_asset(asset_id, path=f"{asset_id}.mp4", content_sha256=f"sha-{asset_id}")


class _FakeTL:
    """A TwelveLabs client whose task becomes ready after ``ready_after`` polls."""

    def __init__(self, *, ready_after: int = 0, fail: bool = False) -> None:
        self.ready_after = ready_after
        self.fail = fail
        self.polls = 0
        self.uploads = 0

    def create_index_task(self, index_id: str, media_path: Path) -> str:
        self.uploads += 1
        return "task-1"

    def get_task(self, task_id: str) -> TaskStatus:
        self.polls += 1
        if self.fail:
            return TaskStatus(task_id, "failed", None)
        if self.polls > self.ready_after:
            return TaskStatus(task_id, "ready", "video-xyz")
        return TaskStatus(task_id, "indexing", None)


class _AdvancingTaskTL(_FakeTL):
    """Models the asset-upload token advancing to an indexed-asset token."""

    def get_task(self, task_id: str) -> TaskStatus:
        self.polls += 1
        return TaskStatus("indexed-asset-v1:idx:remote", "indexing", None)


# --- persistence round-trips -----------------------------------------------------


def test_index_id_round_trip(tmp_path: Path) -> None:
    with open_brain(tmp_path, "p1") as store:
        assert read_index_id(store) is None
        store_index_id(store, "idx-99")
        assert read_index_id(store) == "idx-99"
        store_index_id(store, "idx-100")  # overwrites (one per project)
        assert read_index_id(store) == "idx-100"


def test_video_mapping_round_trip_and_reverse_map(tmp_path: Path) -> None:
    _seed_asset(tmp_path, "vid")
    with open_brain(tmp_path, "p1") as store:
        assert read_video_mapping(store, "vid") is None
        store_video_mapping(
            store, "vid", content_hash="sha-vid", status="ready", task_id="t1", video_id="v1"
        )
        mapping = read_video_mapping(store, "vid")
        assert mapping is not None and mapping.ready and mapping.video_id == "v1"
        assert video_to_asset_map(store) == {"v1": "vid"}
        # A pending mapping (no video yet) is not in the reverse map.
        store_video_mapping(store, "vid", content_hash="sha-vid2", status="indexing", task_id="t2")
        assert video_to_asset_map(store) == {}


# --- paced per-asset indexing ----------------------------------------------------


def test_poll_uploads_and_completes_when_ready(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL(ready_after=0)
    with open_brain(tmp_path, "p1") as store:
        outcome = poll_index_asset(
            fake,
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: fake.create_index_task("idx", Path("vid.mp4")),
            content_hash="sha-vid",
        )
        assert outcome.advanced and outcome.ok and outcome.newly_indexed == 1
        assert fake.uploads == 1
        assert read_video_mapping(store, "vid").video_id == "video-xyz"  # type: ignore[union-attr]


def test_poll_already_ready_is_noop(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL(ready_after=0)
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store, "vid", content_hash="sha-vid", status="ready", task_id="t", video_id="v"
        )
        outcome = poll_index_asset(
            fake,
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: fake.create_index_task("idx", Path("vid.mp4")),
            content_hash="sha-vid",
        )
        assert outcome.advanced and outcome.newly_indexed == 0
        assert fake.uploads == 0  # no re-upload for unchanged bytes


def test_poll_yields_slice_while_still_indexing(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL(ready_after=99)  # never ready within the budget
    times = iter([0.0, 100.0])  # first call sets deadline=30; second is past it
    with open_brain(tmp_path, "p1") as store:
        outcome = poll_index_asset(
            fake,
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: fake.create_index_task("idx", Path("vid.mp4")),
            content_hash="sha-vid",
            sleep=lambda _s: None,
            now=lambda: next(times),
        )
        assert not outcome.advanced and outcome.reason == "indexing"
        # progress persisted so the re-posted slice resumes the same task
        assert read_video_mapping(store, "vid").task_id == "task-1"  # type: ignore[union-attr]


def test_poll_persists_advanced_asset_workflow_token(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _AdvancingTaskTL()
    times = iter([0.0, 100.0])
    with open_brain(tmp_path, "p1") as store:
        poll_index_asset(
            fake,
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: "asset-v1:idx:upload",
            content_hash="sha-vid",
            sleep=lambda _s: None,
            now=lambda: next(times),
        )
        mapping = read_video_mapping(store, "vid")
        assert mapping is not None
        assert mapping.task_id == "indexed-asset-v1:idx:remote"


class _AttachThenTimeoutTL(_FakeTL):
    """The attach advances the token, then the next poll's read times out."""

    def get_task(self, task_id: str) -> TaskStatus:
        self.polls += 1
        if self.polls == 1:
            return TaskStatus("indexed-asset-v1:idx:remote", "indexing", None)
        raise TwelveLabsError("TwelveLabs request failed: The read operation timed out")


def test_attached_token_survives_a_failed_poll(tmp_path: Path) -> None:
    """A poll that fails after the attach must leave the indexed-asset token stored.

    Kept only at the loop's exits, the token was lost with the exception, so a later job
    resumed from the upload token and attached the same upload to the index again.
    """
    _seed_asset(tmp_path)
    fake = _AttachThenTimeoutTL()
    with open_brain(tmp_path, "p1") as store:
        with pytest.raises(TwelveLabsError):
            poll_index_asset(
                fake,
                store,
                "idx",
                "vid",
                "vid.mp4",
                upload=lambda: "asset-v1:idx:upload",
                content_hash="sha-vid",
                sleep=lambda _s: None,
                now=lambda: 0.0,
            )
        mapping = read_video_mapping(store, "vid")
        assert mapping is not None
        assert mapping.task_id == "indexed-asset-v1:idx:remote"
        assert mapping.status == "indexing"


def test_a_failed_task_says_twelvelabs_reason(tmp_path: Path) -> None:
    _seed_asset(tmp_path)

    class _FailedWithReason(_FakeTL):
        def get_task(self, task_id: str) -> TaskStatus:
            return TaskStatus(
                task_id,
                "failed",
                None,
                failure_reason="We couldn't access the uploaded file. Please try re-uploading.",
            )

    with open_brain(tmp_path, "p1") as store:
        outcome = poll_index_asset(
            _FailedWithReason(),
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: "task-1",
            content_hash="sha-vid",
            sleep=lambda _s: None,
            now=lambda: 0.0,
        )
    assert not outcome.ok
    assert outcome.reason == (
        "TwelveLabs failed to index this asset: "
        "We couldn't access the uploaded file. Please try re-uploading."
    )


def test_poll_failed_task_advances_but_not_ok(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL(fail=True)
    with open_brain(tmp_path, "p1") as store:
        outcome = poll_index_asset(
            fake,
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: fake.create_index_task("idx", Path("vid.mp4")),
            content_hash="sha-vid",
        )
        assert outcome.advanced and not outcome.ok and outcome.newly_indexed == 0


def test_retry_after_failed_mapping_starts_fresh_upload(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL(ready_after=0)
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store,
            "vid",
            content_hash="sha-vid",
            status="failed",
            task_id="failed-task",
        )
        outcome = poll_index_asset(
            fake,
            store,
            "idx",
            "vid",
            "vid.mp4",
            upload=lambda: fake.create_index_task("idx", Path("vid.mp4")),
            content_hash="sha-vid",
        )

        assert outcome.advanced and outcome.ok
        assert fake.uploads == 1
        mapping = read_video_mapping(store, "vid")
        assert mapping is not None and mapping.video_id == "video-xyz"


# --- permanent rejections are remembered, transient failures are not -------------

REJECTED_REASON = "TwelveLabs can't index vid.mp4: the video is too long."


class _RejectingUpload:
    """An upload thunk TwelveLabs refuses for the file itself; counts its calls."""

    def __init__(self) -> None:
        self.calls = 0

    def __call__(self) -> str:
        self.calls += 1
        raise TwelveLabsMediaRejectedError(REJECTED_REASON, code="video_duration_too_long")


def _poll(
    store: BrainStore,
    fake: _FakeTL,
    upload: Callable[[], str | Pending],
    content_hash: str = "sha-vid",
) -> TLIndexOutcome:
    return poll_index_asset(
        fake, store, "idx", "vid", "vid.mp4", upload=upload, content_hash=content_hash
    )


def test_rejection_is_persisted_and_the_same_bytes_are_never_uploaded_again(
    tmp_path: Path,
) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL()
    rejecting = _RejectingUpload()
    with open_brain(tmp_path, "p1") as store:
        first = _poll(store, fake, rejecting)
        mapping = read_video_mapping(store, "vid")
        assert mapping is not None
        assert mapping.status == TL_REJECTED_STATUS
        assert mapping.rejection_code == "video_duration_too_long"
        assert mapping.rejection_reason == REJECTED_REASON
        assert mapping.upload_policy == TL_UPLOAD_POLICY_VERSION

        second = _poll(store, fake, rejecting)

    assert rejecting.calls == 1  # the second job did not upload
    assert fake.polls == 0  # ...and made no call at all
    for outcome in (first, second):
        assert outcome.advanced and not outcome.ok
        assert outcome.status == TL_REJECTED_STATUS
        assert outcome.reason == REJECTED_REASON


def test_changed_bytes_after_a_rejection_upload_again(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL()
    with open_brain(tmp_path, "p1") as store:
        _poll(store, fake, _RejectingUpload())
        # The user re-exported a shorter cut: new bytes deserve a fresh try.
        outcome = _poll(
            store, fake, lambda: fake.create_index_task("idx", Path("vid.mp4")), "sha-new"
        )
    assert fake.uploads == 1
    assert outcome.ok


def test_rejection_under_an_older_upload_policy_is_retried(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL()
    with open_brain(tmp_path, "p1") as store:
        _poll(store, fake, _RejectingUpload())
        # The upload path changed (as multipart did for >200 MB): what the old path was
        # refused for must be tried again, once, under the new one.
        monkeypatch.setattr(
            twelvelabs_index, "TL_UPLOAD_POLICY_VERSION", TL_UPLOAD_POLICY_VERSION + 1
        )
        outcome = _poll(store, fake, lambda: fake.create_index_task("idx", Path("vid.mp4")))
    assert fake.uploads == 1
    assert outcome.ok


def test_rejection_at_index_attach_is_remembered_too(tmp_path: Path) -> None:
    class _AttachRejectsTL(_FakeTL):
        def get_task(self, task_id: str) -> TaskStatus:
            self.polls += 1
            raise TwelveLabsMediaRejectedError(REJECTED_REASON, code="video_duration_too_long")

    _seed_asset(tmp_path)
    fake = _AttachRejectsTL()
    upload = lambda: fake.create_index_task("idx", Path("vid.mp4"))  # noqa: E731
    with open_brain(tmp_path, "p1") as store:
        first = _poll(store, fake, upload)
        second = _poll(store, fake, upload)
    assert fake.uploads == 1 and fake.polls == 1
    assert first.status == second.status == TL_REJECTED_STATUS


def test_mapping_rows_without_rejection_keys_still_read(tmp_path: Path) -> None:
    # Rows written before rejections were remembered carry none of the new keys.
    _seed_asset(tmp_path)
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(store, "vid", content_hash="sha-vid", status="failed")
        mapping = read_video_mapping(store, "vid")
    assert mapping is not None
    assert mapping.rejection_code is None and mapping.upload_policy is None
    assert not mapping.rejects("sha-vid")


# --- the project's index follows the key; indexed footage follows the index -------


class _BindingTL:
    """The calls :func:`bind_index` makes, recorded."""

    def __init__(
        self, *, fingerprint: str = "fp-new", readable: bool = True, existing: str | None = None
    ) -> None:
        self.key_fingerprint = fingerprint
        self.readable = readable
        self.existing = existing
        self.created: list[str] = []
        self.checked: list[str] = []

    def create_index(self, name: str) -> str:
        self.created.append(name)
        return "idx-new"

    def find_index(self, name: str) -> str | None:
        return self.existing

    def index_accessible(self, index_id: str) -> bool:
        self.checked.append(index_id)
        return self.readable


def test_bind_creates_an_index_and_records_its_key(tmp_path: Path) -> None:
    tl = _BindingTL()
    with open_brain(tmp_path, "p1") as store:
        assert bind_index(tl, store, project_id="p1") == "idx-new"
        assert read_index_key_fingerprint(store) == "fp-new"
    assert tl.created == ["framepilot-p1"]


def test_bind_uses_the_index_of_the_same_key_without_a_call(tmp_path: Path) -> None:
    tl = _BindingTL(fingerprint="fp-a")
    with open_brain(tmp_path, "p1") as store:
        store_index_id(store, "idx-a", key_fingerprint="fp-a")
        assert bind_index(tl, store, project_id="p1") == "idx-a"
    assert tl.created == [] and tl.checked == []


def test_bind_rebinds_when_the_key_changed(tmp_path: Path) -> None:
    tl = _BindingTL(fingerprint="fp-b")
    with open_brain(tmp_path, "p1") as store:
        store_index_id(store, "idx-a", key_fingerprint="fp-a")
        assert bind_index(tl, store, project_id="p1") == "idx-new"
        assert read_index_id(store) == "idx-new"
        assert read_index_key_fingerprint(store) == "fp-b"
    assert tl.checked == []  # a different key is decided without a call


def test_bind_reuses_this_accounts_index_of_the_same_name(tmp_path: Path) -> None:
    # Switching back to an earlier key gets its index (and its footage) back.
    tl = _BindingTL(fingerprint="fp-b", existing="idx-b")
    with open_brain(tmp_path, "p1") as store:
        store_index_id(store, "idx-a", key_fingerprint="fp-a")
        assert bind_index(tl, store, project_id="p1") == "idx-b"
    assert tl.created == []


def test_bind_adopts_a_legacy_index_this_key_can_read(tmp_path: Path) -> None:
    tl = _BindingTL()
    with open_brain(tmp_path, "p1") as store:
        store_index_id(store, "idx-old")  # written before fingerprints were kept
        assert bind_index(tl, store, project_id="p1") == "idx-old"
        assert read_index_key_fingerprint(store) == "fp-new"
    assert tl.checked == ["idx-old"] and tl.created == []


def test_bind_rebinds_a_legacy_index_this_key_cannot_read(tmp_path: Path) -> None:
    tl = _BindingTL(readable=False)
    with open_brain(tmp_path, "p1") as store:
        store_index_id(store, "idx-old")
        assert bind_index(tl, store, project_id="p1") == "idx-new"
        assert read_index_key_fingerprint(store) == "fp-new"


def test_read_only_routes_treat_another_keys_index_as_absent(tmp_path: Path) -> None:
    with open_brain(tmp_path, "p1") as store:
        store_index_id(store, "idx-old")
        assert read_usable_index_id(store, "fp-any") == "idx-old"  # unknown owner: usable
        store_index_id(store, "idx-a", key_fingerprint="fp-a")
        assert read_usable_index_id(store, "fp-a") == "idx-a"
        assert read_usable_index_id(store, "fp-b") is None


class _AttachTL(_FakeTL):
    """Records every polled token; the upload is readable unless told otherwise."""

    def __init__(self, *, upload_readable: bool = True) -> None:
        super().__init__()
        self.upload_readable = upload_readable
        self.tokens: list[str] = []

    def get_task(self, task_id: str) -> TaskStatus:
        self.tokens.append(task_id)
        if task_id.startswith("asset-v1:") and not self.upload_readable:
            self.upload_readable = True  # only the OLD upload is another account's
            raise TwelveLabsAssetInaccessibleError("another account's upload")
        return TaskStatus(task_id, "ready", "video-new", source_asset_id="upl-1")


def _never_upload() -> str:
    raise AssertionError("the file must be re-attached, not uploaded again")


def test_in_flight_upload_in_the_old_index_is_re_attached_not_re_uploaded(
    tmp_path: Path,
) -> None:
    """The maintainer's state: 1 GB uploaded, token still naming the old index."""
    _seed_asset(tmp_path)
    tl = _AttachTL()
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store,
            "vid",
            content_hash="sha-vid",
            status="indexing",
            task_id="asset-v1:idx-old:upl-1",
        )
        outcome = poll_index_asset(
            tl, store, "idx-new", "vid", "vid.mp4", upload=_never_upload, content_hash="sha-vid"
        )
        mapping = read_video_mapping(store, "vid")
    assert tl.tokens == ["asset-v1:idx-new:upl-1"]
    assert outcome.ok and outcome.newly_indexed == 1
    assert mapping is not None and mapping.index_id == "idx-new" and mapping.ready


def test_ready_mapping_from_the_old_index_is_re_attached_not_reported_ready(
    tmp_path: Path,
) -> None:
    _seed_asset(tmp_path)
    tl = _AttachTL()
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store,
            "vid",
            content_hash="sha-vid",
            status="ready",
            task_id="indexed-asset-v1:idx-old:video-old",
            video_id="video-old",
            source_asset_id="upl-1",
        )
        old = read_video_mapping(store, "vid")
        assert old is not None and old.index_id == "idx-old"  # derived from the token
        assert old.ready and not old.ready_in("idx-new")
        outcome = poll_index_asset(
            tl, store, "idx-new", "vid", "vid.mp4", upload=_never_upload, content_hash="sha-vid"
        )
        assert video_to_asset_map(store, index_id="idx-new") == {"video-new": "vid"}
    assert tl.tokens == ["asset-v1:idx-new:upl-1"]
    assert outcome.newly_indexed == 1


def test_upload_another_account_owns_is_uploaded_again_once(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    tl = _AttachTL(upload_readable=False)
    uploads: list[str] = []

    def upload() -> str:
        uploads.append("vid.mp4")
        return "asset-v1:idx-new:upl-2"

    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store,
            "vid",
            content_hash="sha-vid",
            status="indexing",
            task_id="asset-v1:idx-old:upl-1",
        )
        outcome = poll_index_asset(
            tl, store, "idx-new", "vid", "vid.mp4", upload=upload, content_hash="sha-vid"
        )
    assert uploads == ["vid.mp4"]
    assert tl.tokens == ["asset-v1:idx-new:upl-1", "asset-v1:idx-new:upl-2"]
    assert outcome.ok


def test_a_rejection_still_holds_after_a_rebind(tmp_path: Path) -> None:
    # A refusal is about the BYTES, not the index: a new index must not re-send them.
    _seed_asset(tmp_path)
    rejecting = _RejectingUpload()
    with open_brain(tmp_path, "p1") as store:
        _poll(store, _FakeTL(), rejecting)
        outcome = poll_index_asset(
            _FakeTL(), store, "idx-new", "vid", "vid.mp4", upload=rejecting, content_hash="sha-vid"
        )
    assert rejecting.calls == 1
    assert outcome.status == TL_REJECTED_STATUS


# --- an upload longer than a slice ------------------------------------------------
#
# A 1.05 GB source is 100 multipart chunks — 5.3 minutes on the measured link — and the
# host abandons a request at 300 s. The route runs the upload on a `SliceWork` thread and
# its thunk answers `PENDING` while the upload outlives the slice's wait.


def _in_flight() -> Pending:
    return PENDING


def test_an_upload_in_flight_yields_the_slice_and_persists_no_mapping(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL()
    with open_brain(tmp_path, "p1") as store:
        outcome = poll_index_asset(
            fake, store, "idx", "vid", "vid.mp4", upload=_in_flight, content_hash="sha-vid"
        )
        mapping = read_video_mapping(store, "vid")
    assert outcome == TLIndexOutcome(
        advanced=False,
        ok=True,
        newly_indexed=0,
        status=TL_UPLOADING_STATUS,
        reason=UPLOADING_REASON,
    )
    # No task exists yet: nothing to poll, and nothing to remember. The next slice must
    # read exactly what this one read, so it takes the same branch and collects.
    assert mapping is None
    assert fake.polls == 0


def test_an_upload_in_flight_leaves_a_failed_mapping_exactly_as_it_was(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store, "vid", content_hash="sha-vid", status="failed", task_id="failed-task"
        )
        outcome = poll_index_asset(
            _FakeTL(), store, "idx", "vid", "vid.mp4", upload=_in_flight, content_hash="sha-vid"
        )
        mapping = read_video_mapping(store, "vid")
    assert not outcome.advanced and outcome.reason == UPLOADING_REASON
    assert mapping is not None
    assert (mapping.status, mapping.task_id) == ("failed", "failed-task")


def test_a_later_slice_collects_the_same_upload_and_polls_it(tmp_path: Path) -> None:
    _seed_asset(tmp_path)
    fake = _FakeTL(ready_after=0)
    queued: list[Callable[[], None]] = []
    work = SliceWork(spawn=lambda target, _name: queued.append(target))

    def upload() -> str | Pending:
        return work.run(
            ("tl-upload", "idx", "vid", "sha-vid"),
            lambda: fake.create_index_task("idx", Path("vid.mp4")),
            budget=0.0,
        )

    with open_brain(tmp_path, "p1") as store:
        first = poll_index_asset(
            fake, store, "idx", "vid", "vid.mp4", upload=upload, content_hash="sha-vid"
        )
        second_while_running = poll_index_asset(
            fake, store, "idx", "vid", "vid.mp4", upload=upload, content_hash="sha-vid"
        )
        queued.pop()()  # the upload finishes between slices
        collected = poll_index_asset(
            fake, store, "idx", "vid", "vid.mp4", upload=upload, content_hash="sha-vid"
        )
        mapping = read_video_mapping(store, "vid")

    assert first.status == second_while_running.status == TL_UPLOADING_STATUS
    assert not queued  # two slices asked, one upload ever started
    assert fake.uploads == 1
    assert collected.advanced and collected.ok and collected.newly_indexed == 1
    assert fake.polls == 1
    assert mapping is not None and mapping.ready and mapping.video_id == "video-xyz"


def test_an_upload_that_failed_while_nobody_waited_raises_on_collection(
    tmp_path: Path,
) -> None:
    # The route's existing failure path then records `failed` and advances; here it is
    # enough that the failure is not swallowed into a pending or a success.
    _seed_asset(tmp_path)
    queued: list[Callable[[], None]] = []
    work = SliceWork(spawn=lambda target, _name: queued.append(target))

    def boom() -> str:
        raise TwelveLabsError("chunk 37 upload failed: HTTP 503")

    def upload() -> str | Pending:
        return work.run(("tl-upload", "idx", "vid", "sha-vid"), boom, budget=0.0)

    with open_brain(tmp_path, "p1") as store:
        _poll(store, _FakeTL(), upload)
        queued.pop()()
        with pytest.raises(TwelveLabsError, match="chunk 37 upload failed"):
            _poll(store, _FakeTL(), upload)
        assert read_video_mapping(store, "vid") is None


def test_a_re_upload_in_flight_after_an_unreadable_re_attach_keeps_the_mapping(
    tmp_path: Path,
) -> None:
    """The re-attach is not persisted until TwelveLabs answers for it.

    Persisting it first left the next slice resuming a re-attach already known to be
    another account's — which raises, and failed the asset — instead of taking the
    re-attach branch again and collecting the upload still in flight.
    """
    _seed_asset(tmp_path)
    with open_brain(tmp_path, "p1") as store:
        store_video_mapping(
            store,
            "vid",
            content_hash="sha-vid",
            status="indexing",
            task_id="asset-v1:idx-old:upl-1",
        )
        outcome = poll_index_asset(
            _AttachTL(upload_readable=False),
            store,
            "idx-new",
            "vid",
            "vid.mp4",
            upload=_in_flight,
            content_hash="sha-vid",
        )
        kept = read_video_mapping(store, "vid")
        # The next slice: the same unreadable re-attach, and now the upload has landed.
        tl = _AttachTL(upload_readable=False)
        collected = poll_index_asset(
            tl,
            store,
            "idx-new",
            "vid",
            "vid.mp4",
            upload=lambda: "asset-v1:idx-new:upl-2",
            content_hash="sha-vid",
        )
        final = read_video_mapping(store, "vid")
    assert outcome.status == TL_UPLOADING_STATUS and not outcome.advanced
    assert kept is not None
    assert (kept.task_id, kept.index_id) == ("asset-v1:idx-old:upl-1", "idx-old")
    assert tl.tokens == ["asset-v1:idx-new:upl-1", "asset-v1:idx-new:upl-2"]
    assert collected.ok and collected.newly_indexed == 1
    assert final is not None and final.ready_in("idx-new")


# --- clip → packet mapping -------------------------------------------------------


class _Clip:
    """Minimal SupportsClip for the timeline projection (identity clip)."""

    def __init__(self, asset_id: str) -> None:
        self.asset_id = asset_id
        self.start = 0.0
        self.end = 3.0
        self.source_start = 0.0
        self.source_end = 3.0
        self.speed = 1.0


class _Word:
    """Shaped like ``timeline.models.TranscriptWord`` (the ``SupportsWord`` protocol)."""

    def __init__(self, word: str, start: float, end: float) -> None:
        self.word = word
        self.start = start
        self.end = end


def test_clips_map_to_packets_with_transcript_overlap() -> None:
    clips = [TLClip("v1", 0.5, 1.5, 84.0, "high", "spoken words")]
    packets = clips_to_packets(
        clips,
        video_to_asset={"v1": "vid"},
        clips_by_asset={"vid": [_Clip("vid")]},
        words=[_Word("app", 0.6, 0.9)],
        k=8,
    )
    assert len(packets) == 1
    p = packets[0]
    assert p.asset_id == "vid" and p.t0 == 0.5 and p.t1 == 1.5 and p.score == 84.0
    assert p.sources == ["twelvelabs"]
    assert "app" in p.transcript_overlap  # from the project transcript


def test_clips_fall_back_to_clip_transcription_without_project() -> None:
    clips = [TLClip("v1", 0.5, 1.5, 10.0, None, "hello there")]
    packets = clips_to_packets(
        clips, video_to_asset={"v1": "vid"}, clips_by_asset={}, words=[], k=8
    )
    assert packets[0].transcript_overlap == "hello there"


def test_clips_skip_unknown_video_and_respect_filters() -> None:
    clips = [
        TLClip("unknown", 0.0, 1.0, 5.0),  # not one of our videos → skipped
        TLClip("v1", 0.0, 1.0, 9.0),
        TLClip("v2", 0.0, 1.0, 8.0),
    ]
    v2a = {"v1": "vid1", "v2": "vid2"}
    # k caps output
    capped = clips_to_packets(clips, video_to_asset=v2a, clips_by_asset={}, words=[], k=1)
    assert len(capped) == 1
    # asset_ids restricts to vid2
    packets = clips_to_packets(
        clips, video_to_asset=v2a, clips_by_asset={}, words=[], k=8, asset_ids=["vid2"]
    )
    assert [p.asset_id for p in packets] == ["vid2"]


def test_chapter_packets_carry_only_the_words_under_the_placement() -> None:
    """A chapter of a stock clip on screen for 1.1 s reads back 1.1 s of narration.

    The captured run: every silent stock clip described over a talking head came back
    with the whole 50-second monologue as its transcript overlap.
    """
    words = [_Word(f"w{i}", i * 0.3, i * 0.3 + 0.22) for i in range(166)]
    stock = _Clip("vid")
    stock.start, stock.end, stock.source_start, stock.source_end = 20.0, 21.1, 0.5, 1.6
    packets = chapters_to_packets(
        [TLChapter(start=0.0, end=3.0, title="Skyline", summary="a city at dusk")],
        asset_id="vid",
        clips_by_asset={"vid": [stock]},
        words=words,
    )
    assert packets[0].caption == "Skyline — a city at dusk"
    assert packets[0].transcript_overlap == "w66 w67 w68 w69 w70"


# -- Pegasus chapters → shot ledger -----------------------------------------------


def _shot(index: int, t0: float, t1: float, *, keyframe: float | None = None) -> ShotRecord:
    return ShotRecord(
        asset_id="vid",
        content_hash="sha-vid",
        shot_index=index,
        t0=t0,
        t1=t1,
        keyframe_t=(t0 + t1) / 2.0 if keyframe is None else keyframe,
    )


def _summaries(rows: list[ShotRecord]) -> dict[int, str]:
    return {row.shot_index: row.described.summary for row in rows if row.described is not None}


def test_chapters_describe_the_shots_they_cover() -> None:
    chapters = [
        TLChapter(start=0.0, end=4.0, title="Intro", summary="a host at a desk"),
        TLChapter(start=4.0, end=10.0, title="Demo"),
    ]
    shots = [_shot(0, 0.0, 3.0), _shot(1, 3.0, 9.0), _shot(2, 9.0, 20.0)]
    rows = describe_shots_from_chapters(chapters, shots)
    # Shot 2 ([9, 20), keyframe 14.5) is 1/11 covered by "Demo" and its keyframe lies past
    # every chapter: no chapter honestly describes it, so it stays undescribed.
    assert _summaries(rows) == {0: "Intro — a host at a desk", 1: "Demo"}
    facts = rows[0].described
    assert facts is not None
    assert facts.model == TL_DESCRIBED_MODEL
    # Prose only: TwelveLabs said a sentence, not a shot size.
    assert facts.subject == "" and facts.camera.shot_size is None and facts.on_screen_text == []
    # Geometry is the measured shot's, untouched.
    assert (rows[1].t0, rows[1].t1, rows[1].keyframe_t) == (3.0, 9.0, 6.0)


def test_chapters_never_overwrite_an_existing_description() -> None:
    real = described_from_summary("A structured description.", model="local-pack")
    shots = [_shot(0, 0.0, 2.0).model_copy(update={"described": real}), _shot(1, 2.0, 4.0)]
    rows = describe_shots_from_chapters([TLChapter(start=0.0, end=4.0, title="All")], shots)
    assert [row.shot_index for row in rows] == [1]


def test_a_chapter_holding_the_keyframe_describes_a_shot_it_barely_covers() -> None:
    # "Wide" covers 40% of the shot but misses its keyframe; "Close" covers 3% and holds
    # it. The keyframe is the frame the row stands for, so "Close" is the honest answer.
    chapters = [
        TLChapter(start=0.0, end=4.0, title="Wide"),
        TLChapter(start=4.9, end=5.2, title="Close"),
    ]
    rows = describe_shots_from_chapters(chapters, [_shot(0, 0.0, 10.0, keyframe=5.0)])
    assert _summaries(rows) == {0: "Close"}


def test_most_coverage_wins_among_qualifying_chapters() -> None:
    chapters = [
        TLChapter(start=0.0, end=3.0, title="Early"),
        TLChapter(start=3.0, end=10.0, title="Late"),
    ]
    # Keyframe at 1.0 is held by "Early", but "Late" covers 70% of the shot.
    rows = describe_shots_from_chapters(chapters, [_shot(0, 0.0, 10.0, keyframe=1.0)])
    assert _summaries(rows) == {0: "Late"}


def test_a_zero_length_shot_is_matched_by_its_keyframe_alone() -> None:
    chapters = [TLChapter(start=0.0, end=2.0, title="Still")]
    assert _summaries(describe_shots_from_chapters(chapters, [_shot(0, 1.0, 1.0)])) == {0: "Still"}
    assert describe_shots_from_chapters(chapters, [_shot(0, 3.0, 3.0)]) == []


def test_a_chapter_with_no_words_describes_nothing() -> None:
    rows = describe_shots_from_chapters(
        [TLChapter(start=0.0, end=4.0, title="  ")], [_shot(0, 0.0, 4.0)]
    )
    assert rows == []


def test_is_twelvelabs_description_names_only_summary_only_rows() -> None:
    assert is_twelvelabs_description(described_from_summary("x", model=TL_DESCRIBED_MODEL))
    assert not is_twelvelabs_description(described_from_summary("x", model="local-pack"))
    assert not is_twelvelabs_description(None)
