"""Where each source's measured pauses are kept.

One ``analysis_results`` row per source, the way the picture area is
(:mod:`framepilot_engine.brain.picture_areas`): keyed by the bytes and the measurement's
version, so a miss means "not measured", never "no pauses".
"""

from __future__ import annotations

from collections.abc import Sequence

from framepilot_engine.analysis.pauses import PAUSES_VERSION, Pause
from framepilot_engine.brain.store import BrainStore

__all__ = ["PAUSES_KIND", "record_pauses", "stored_pauses"]

#: ``analysis_results.kind`` for one source's pauses.
PAUSES_KIND = "pauses"
_PAUSES_TOOL = "ffmpeg"


def _params_hash(content_hash: str) -> str:
    return f"v{PAUSES_VERSION}:{content_hash}"


def record_pauses(
    store: BrainStore, asset_id: str, content_hash: str, pauses: Sequence[Pause]
) -> None:
    """Persist one source's pauses for the bytes they were measured on."""
    store.record_analysis(
        asset_id,
        kind=PAUSES_KIND,
        depth="",
        params_hash=_params_hash(content_hash),
        result={"ranges": [list(pause) for pause in pauses]},
        tool=_PAUSES_TOOL,
    )


def stored_pauses(store: BrainStore, asset_id: str, content_hash: str) -> list[Pause] | None:
    """The pauses measured in these bytes, or ``None`` when nobody measured them."""
    row = store.get_analysis(asset_id, kind=PAUSES_KIND, params_hash=_params_hash(content_hash))
    if row is None:
        return None
    return [(float(start), float(end)) for start, end in row.result["ranges"]]
