"""Where each source's measured subject track is kept.

Stored the way the picture area is (:mod:`framepilot_engine.brain.picture_areas`): one
``analysis_results`` row per source, keyed by the file's bytes and the detector's version, and
attached to the asset digest on read. Only a real measurement is stored. "This machine has
nothing to look with" is an answer about the machine, and the next one to open the project may
have it.
"""

from __future__ import annotations

from framepilot_engine.analysis.subject_track import SUBJECT_TRACK_VERSION, SubjectTrack
from framepilot_engine.brain.store import BrainStore

__all__ = ["SUBJECT_TRACK_KIND", "record_subject_track", "stored_subject_track"]

#: ``analysis_results.kind`` for one source's subject track.
SUBJECT_TRACK_KIND = "subject-track"
_SUBJECT_TRACK_TOOL = "apple-vision"


def _params_hash(content_hash: str) -> str:
    return f"v{SUBJECT_TRACK_VERSION}:{content_hash}"


def record_subject_track(
    store: BrainStore, asset_id: str, content_hash: str, track: SubjectTrack
) -> None:
    """Persist one source's measured subject track; an unavailable one is not a measurement."""
    if not track.available:
        return
    store.record_analysis(
        asset_id,
        kind=SUBJECT_TRACK_KIND,
        depth="",
        params_hash=_params_hash(content_hash),
        result=track.model_dump(mode="json"),
        tool=_SUBJECT_TRACK_TOOL,
    )


def stored_subject_track(
    store: BrainStore, asset_id: str, content_hash: str
) -> SubjectTrack | None:
    """The measured subject track for these bytes, or ``None`` when it was never measured."""
    row = store.get_analysis(
        asset_id, kind=SUBJECT_TRACK_KIND, params_hash=_params_hash(content_hash)
    )
    return SubjectTrack.model_validate(row.result) if row is not None else None
