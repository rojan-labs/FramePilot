"""Where each source's measured picture area is kept.

Storage reuses what exists (no schema change): one ``analysis_results`` row per source,
``kind='picture-area'``. Kept out of the shots and the digest JSON because it is one fact about
the file, not about a shot, and the digest is rebuilt from the shots by every tier: a field
carried inside it would have to survive three separate rebuilds. The route attaches it on read.

The key names the bytes AND the detector's version, so a replaced file or a changed detector is
a miss rather than an old answer, and a miss always means "not measured", never "no bars".
"""

from __future__ import annotations

from framepilot_engine.analysis.picture_area import PICTURE_AREA_VERSION, PictureArea
from framepilot_engine.brain.store import BrainStore

__all__ = ["PICTURE_AREA_KIND", "record_picture_area", "stored_picture_area"]

#: ``analysis_results.kind`` for one source's picture area.
PICTURE_AREA_KIND = "picture-area"
_PICTURE_AREA_TOOL = "ffmpeg"


def _params_hash(content_hash: str) -> str:
    return f"v{PICTURE_AREA_VERSION}:{content_hash}"


def record_picture_area(
    store: BrainStore, asset_id: str, content_hash: str, area: PictureArea
) -> None:
    """Persist one source's measured picture area for the bytes it was measured on."""
    store.record_analysis(
        asset_id,
        kind=PICTURE_AREA_KIND,
        depth="",
        params_hash=_params_hash(content_hash),
        result=area.model_dump(mode="json"),
        tool=_PICTURE_AREA_TOOL,
    )


def stored_picture_area(store: BrainStore, asset_id: str, content_hash: str) -> PictureArea | None:
    """The measured picture area for these bytes, or ``None`` when it was never measured."""
    row = store.get_analysis(
        asset_id, kind=PICTURE_AREA_KIND, params_hash=_params_hash(content_hash)
    )
    return PictureArea.model_validate(row.result) if row is not None else None
