"""FastAPI sidecar service for the FramePilot engine.

WHY: the Electron desktop shell offloads all rendering, validation, and media
inspection to this local HTTP service over typed IPC (PRD §10.2, plan 2.4).
Keeping render work out of the renderer process is a hard architecture rule
(PRD §9.2) — it keeps the UI responsive and the render path deterministic.

Routes delegate to the render/validation/inspection modules and use pydantic
request/response models so the IPC contract is concrete and self-documenting.

``/render`` (final export) is wired to the async ``RenderQueue`` (plan H1.3):
it submits the job and returns ``202`` immediately with a ``jobId`` to poll via
``GET /render/jobs/{job_id}``; it no longer blocks the HTTP request until
FFmpeg finishes. ``/render/preview`` stays synchronous — previews are cheap
(downscaled, short) and callers expect an immediate result, unlike a full
export (see ``render_preview_route``'s docstring for the full rationale).
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import functools
import hashlib
import json
import logging
import math
import os
import re
import signal
import sqlite3
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Iterable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic import ValidationError as PydanticValidationError

from framepilot_engine import __version__
from framepilot_engine.analysis.black import (
    DEFAULT_MIN_BLACK_SECONDS,
    DEFAULT_PICTURE_THRESHOLD,
    DEFAULT_PIXEL_THRESHOLD,
    detect_black,
)
from framepilot_engine.analysis.freeze import (
    DEFAULT_FREEZE_NOISE_DB,
    DEFAULT_MIN_FREEZE_SECONDS,
    detect_freezes,
)
from framepilot_engine.analysis.loudness import measure_loudness, measure_shot_loudness
from framepilot_engine.analysis.music import MusicMap, analyze_music
from framepilot_engine.analysis.pauses import PAUSES_VERSION, Pause, measure_pauses
from framepilot_engine.analysis.picture_area import (
    PICTURE_AREA_VERSION,
    PictureArea,
    SampledFrame,
    measure_picture_area,
)
from framepilot_engine.analysis.reference import (
    REFERENCE_STILL_MAX_DIMENSION,
    analysis_to_dict,
    analyze_reference_video,
    reference_still,
)
from framepilot_engine.analysis.reference import (
    analyze_reference_image as analyze_reference_image,
)
from framepilot_engine.analysis.scenes import DEFAULT_SCENE_THRESHOLD, SceneCut, detect_scenes
from framepilot_engine.analysis.shot_stats import ShotStats, measure_asset
from framepilot_engine.analysis.silence import (
    DEFAULT_MIN_SILENCE_SECONDS,
    DEFAULT_NOISE_FLOOR_DB,
    SILENCE_PROBE_FLOOR_SECONDS,
    SilentRange,
    detect_silence,
    summarize_silence,
)
from framepilot_engine.analysis.subject_track import (
    SUBJECT_TRACK_VERSION,
    UNAVAILABLE,
    SubjectTrack,
    SubjectTrackError,
    measure_subject_track,
    vision_helper,
)
from framepilot_engine.analysis.tiers import (
    ANALYZER_VERSIONS,
    AnalysisDepth,
    AnalysisKind,
    analysis_params_hash,
    kinds_for,
)
from framepilot_engine.analysis.visual_sampler import (
    SAMPLER_VERSION,
    VisualSpan,
)
from framepilot_engine.audio.asr import (
    DEFAULT_ASR_MODEL,
    AsrError,
    AsrModelChecksumError,
    AsrModelMissingError,
    AsrSetupBusyError,
    AsrSetupCancelledError,
    AsrSetupProgress,
    AsrSetupState,
    AsrSetupTracker,
    WhisperCliNotFoundError,
    extract_mono16k_wav,
    transcribe,
)
from framepilot_engine.audio.asr import get_status as get_status
from framepilot_engine.audio.word_times import settle_word_times
from framepilot_engine.brain.captioner import (
    CaptionProviderConfig,
    CaptionProviderKind,
    DescribeError,
    DescriberResolution,
    SceneDescriber,
    is_informative_caption,
    resolve_describer,
)
from framepilot_engine.brain.described import keyframe_times
from framepilot_engine.brain.duplicates import duplicate_groups, duplicate_of
from framepilot_engine.brain.embeddings import EmbedderResolution, resolve_embedder
from framepilot_engine.brain.entities import (
    FaceObservation,
    cluster_faces,
    seed_from_centroid,
)
from framepilot_engine.brain.fts import segment_utterances
from framepilot_engine.brain.governor import IndexGovernor
from framepilot_engine.brain.keyring import EXHAUSTED_REASON, KeyRingExhaustedError, parse_keys
from framepilot_engine.brain.ledger_models import (
    TIER0_VERSION,
    TIER1_VERSION,
    TIER2_VERSION,
    DescribedFacts,
    EntityRef,
    LabelledFacts,
    LedgerSnapshot,
    ShotRecord,
    SourcePauses,
)
from framepilot_engine.brain.ledger_models import AssetDigest as LedgerAssetDigest
from framepilot_engine.brain.ledger_models import TierCoverage as LedgerCoverage
from framepilot_engine.brain.ledger_store import digest_from_shots, shots_from_stats
from framepilot_engine.brain.local_visual_describe import (
    CAPABILITY_DESCRIBE,
    LocalVisualDescribeClient,
)
from framepilot_engine.brain.local_visual_describe import (
    MAX_SHOTS_PER_REQUEST as DESCRIBE_BATCH,
)
from framepilot_engine.brain.local_visual_embed import (
    CAPABILITY_EMBED,
    CAPABILITY_TEXT,
    LOCAL_MODEL_ID,
    MAX_SHOTS_PER_REQUEST,
    LocalVisualEmbedClient,
    ShotLabelling,
)
from framepilot_engine.brain.memory import (
    append_memory_entry,
    asset_section,
    bin_summary_path,
    latest_session_note,
    read_tier,
    tail_entries,
    write_bin_summary,
)
from framepilot_engine.brain.models import (
    AnalysisResultRow,
    AssetRow,
    BrainStatus,
    EntityRow,
    JobRow,
    JobState,
    MemoryEntry,
    MemoryTier,
    SearchHit,
    SessionContext,
    VisualCaptionRow,
    VisualSpanRow,
    VisualVectorRow,
)
from framepilot_engine.brain.pack_worker import PackWorkerError, parse_pack_handle
from framepilot_engine.brain.pauses import record_pauses, stored_pauses
from framepilot_engine.brain.picture_areas import record_picture_area, stored_picture_area
from framepilot_engine.brain.sidecars import export_asset_sidecar, import_sidecars
from framepilot_engine.brain.similar import (
    OWNER_TYPE_CAPTION,
    AssetDigest,
    blend_hits,
    build_embedding_rows,
    semantic_hits,
)
from framepilot_engine.brain.slice_work import Pending, SliceWork
from framepilot_engine.brain.soul import (
    SoulDoc,
    append_soul_note,
    note_correction,
    soul_digest,
    soul_root,
)
from framepilot_engine.brain.store import (
    BRAIN_FILENAME,
    BrainError,
    BrainSchemaError,
    BrainStore,
    brain_dir_for,
    brain_status,
    open_brain,
    shot_cursor,
)
from framepilot_engine.brain.subject_tracks import record_subject_track, stored_subject_track
from framepilot_engine.brain.twelvelabs import (
    PEGASUS_MAP_PROMPT_VERSION,
    PEGASUS_UNAVAILABLE_REASON,
    VISUAL_SEARCH_OPTIONS,
    TLChapter,
    TLHighlight,
    TwelveLabsAuthError,
    TwelveLabsClient,
    TwelveLabsError,
    TwelveLabsIndexInaccessibleError,
    TwelveLabsIndexNotGenerativeError,
    TwelveLabsPegasusUnavailableError,
    resolve_twelvelabs,
)
from framepilot_engine.brain.twelvelabs_index import (
    TL_REJECTED_STATUS,
    TL_SLICE_POLL_BUDGET_SECONDS,
    bind_index,
    chapters_to_packets,
    clips_to_packets,
    describe_shots_from_chapters,
    forget_index_key_fingerprint,
    is_twelvelabs_description,
    map_pegasus_chapters,
    map_pegasus_highlights,
    poll_index_asset,
    read_cached_pegasus,
    read_index_id,
    read_index_key_fingerprint,
    read_usable_index_id,
    read_video_mapping,
    store_cached_pegasus,
    store_video_mapping,
    video_to_asset_map,
)
from framepilot_engine.brain.vector_store import VisualVectorStore
from framepilot_engine.brain.visual_embed import (
    MODEL_ID,
    EmbeddingsUnavailableError,
    EmbedResult,
    VisualEmbedClient,
    VisualEmbedderResolution,
    VisualEmbedError,
    resolve_visual_embedder,
)
from framepilot_engine.brain.visual_outcomes import failed_outcomes, record_asset_outcome
from framepilot_engine.brain.visual_search import (
    EvidencePacket,
    build_evidence_packets,
    project_span_to_timeline,
    transcript_overlap,
)
from framepilot_engine.config import DEFAULT_VISUAL_INDEX_CONCURRENCY, Settings, get_settings
from framepilot_engine.masking.crop_colour import MAX_CROPS as CROP_COLOUR_MAX_CROPS
from framepilot_engine.masking.crop_colour import (
    CropBox,
    CropColourDeadline,
    CropColourError,
    measure_crops,
)
from framepilot_engine.masking.subject_layout import (
    DEFAULT_SAMPLES as SUBJECT_LAYOUT_DEFAULT_SAMPLES,
)
from framepilot_engine.masking.subject_layout import (
    MAX_SAMPLES as SUBJECT_LAYOUT_MAX_SAMPLES,
)
from framepilot_engine.masking.subject_layout import (
    SubjectLayoutError,
    measure_subject_layout,
    search_behind_size,
)
from framepilot_engine.media.derive import (
    PROXY_ENCODE_VERSION,
    PROXY_TIMEOUT_PER_SOURCE_SECOND,
    generate_proxy,
    generate_thumbnails,
    wrap_audio_in_video,
)
from framepilot_engine.media.ffmpeg import (
    FFmpegCancelledError,
    FFmpegError,
    NoAudioStreamError,
    whole_file_timeout,
)
from framepilot_engine.media.probe import MediaInfo, StreamInfo, inspect_media
from framepilot_engine.media.waveform import extract_waveform
from framepilot_engine.render.caption_legibility import (
    DEFAULT_SAMPLES as CAPTION_LEGIBILITY_DEFAULT_SAMPLES,
)
from framepilot_engine.render.caption_legibility import (
    LEGIBLE_CONTRAST as CAPTION_LEGIBLE_CONTRAST,
)
from framepilot_engine.render.caption_legibility import (
    MAX_SAMPLES as CAPTION_LEGIBILITY_MAX_SAMPLES,
)
from framepilot_engine.render.caption_legibility import (
    CaptionLegibilityError,
    caption_layout_report,
    check_caption_legibility,
)
from framepilot_engine.render.edit_sheet import (
    DEFAULT_EDIT_SHEET_MAX_DIMENSION,
    MAX_EDIT_SHEET_TILES,
    MAX_EDIT_SHEETS,
    grab_edit_sheets,
)
from framepilot_engine.render.export_settings import ExportSettings
from framepilot_engine.render.frame_grab import (
    DEFAULT_MAX_DIMENSION,
    FrameGrabError,
    grab_frame,
    source_view_project,
)
from framepilot_engine.render.frame_hashes import (
    FrameHashDeadline,
    FrameHashError,
    compare_locked_frames,
    frame_hashes_by_pts,
)
from framepilot_engine.render.matte_tier import (
    MatteTierChanged,
    MatteTierDeadline,
    MatteTierError,
)
from framepilot_engine.render.matte_tier_job import (
    MatteTierMissing,
    MatteTierUnsafePath,
    make_monitor_tier,
    monitor_tier_size,
)
from framepilot_engine.render.mattes import MATTE_FILE
from framepilot_engine.render.pipeline import RenderJob, RenderOptions, render
from framepilot_engine.render.preview_text import (
    MAX_CAPTION_FRAMES as PREVIEW_CAPTION_MAX_FRAMES,
)
from framepilot_engine.render.preview_text import (
    MAX_CUE_WORDS as PREVIEW_CAPTION_MAX_WORDS,
)
from framepilot_engine.render.preview_text import (
    PreviewTextError,
    baseline_caption_raster,
    encode_caption_frames,
    shape_raster,
    styled_caption_frames,
    styled_caption_raster,
    text_overlay_raster,
    typed_text_frames,
)
from framepilot_engine.render.queue import JobStatus, RenderQueue, RenderTask
from framepilot_engine.render.queue import RenderRequest as QueuedRenderRequest
from framepilot_engine.render.source_sheet import (
    DEFAULT_SHEET_MAX_DIMENSION,
    MAX_SHEET_SOURCES,
    SheetSource,
    grab_source_sheet,
)
from framepilot_engine.render.text_overlay import title_drawn_size
from framepilot_engine.render.text_shaping import shaping_available
from framepilot_engine.safety import (
    PathTraversalError,
    resolve_media_within,
    resolve_within,
)
from framepilot_engine.singleflight import (
    AsyncLeasedFlight,
    InFlight,
    LeasedWork,
    SingleFlight,
)
from framepilot_engine.timeline.models import (
    Asset,
    Project,
    ProjectFile,
    ProjectFileError,
    TranscriptWord,
)
from framepilot_engine.validation.render_validation import (
    ExpectedRender,
    ValidationReport,
    validate_render,
)
from framepilot_engine.validation.temporal_evidence import (
    TemporalEvidenceBatch,
    TemporalEvidenceError,
    TemporalEvidenceRequest,
    acquire_temporal_evidence,
)
from framepilot_engine.visual_indexing import (
    FrameExtractionError,
    extract_keyframe_jpeg,
    is_element_asset_id,
    keyframe_dhashes,
    sample_asset,
)

_log = logging.getLogger(__name__)

_LOGGING_CONFIGURED = False

#: Longest engine failure description handed back to a caller. The AI SDK trims again at
#: its own boundary; this one keeps a runaway ffmpeg stderr out of the response entirely.
MAX_FAILURE_DETAIL_CHARS = 600

#: Absolute POSIX-ish paths anywhere in an exception message. Reduced to their final
#: component before the message leaves this process — see `describe_engine_failure`.
_ABSOLUTE_PATH = re.compile(r"(?:/[^\s'\"]+)+/([^/\s'\"]+)")


def describe_engine_failure(exc: BaseException) -> str:
    """One line naming what failed, safe to show a model and a user.

    The exception TYPE is kept because it is the part that tells a caller what class of
    problem it hit — ``FileNotFoundError`` and ``UnicodeDecodeError`` demand different
    next moves, and ``Exception`` alone demands none. The message is kept because engine
    code writes it deliberately. The traceback is not, and absolute paths are reduced to
    a basename: this string is read by a model and echoed into a chat transcript, and
    neither needs this machine's directory layout.

    A message that is empty (``raise RuntimeError()``) still yields the type, which is
    strictly more than the bare ``Internal Server Error`` this replaces.
    """
    message = _ABSOLUTE_PATH.sub(r"\1", str(exc)).strip()
    named = f"{type(exc).__name__}: {message}" if message else type(exc).__name__
    single_line = " ".join(named.split())
    return (
        single_line
        if len(single_line) <= MAX_FAILURE_DETAIL_CHARS
        else f"{single_line[:MAX_FAILURE_DETAIL_CHARS]}… (truncated)"
    )


def configure_logging() -> None:
    """Install a console handler on the ``framepilot_engine`` logger tree (idempotent).

    WHY: the engine's modules log via ``logging.getLogger(__name__)`` but nothing
    installs a handler, so those lines are swallowed unless the host (uvicorn/pytest)
    happens to configure the root logger. This makes the engine log every action to
    stderr on its own. The level is ``FRAMEPILOT_LOG_LEVEL`` (default ``INFO``),
    matching the TypeScript logger's env var so the whole stack shares one control.
    """
    global _LOGGING_CONFIGURED
    if _LOGGING_CONFIGURED:
        return
    level_name = os.environ.get("FRAMEPILOT_LOG_LEVEL", "INFO").upper()
    level = getattr(logging, level_name, logging.INFO)
    engine_logger = logging.getLogger("framepilot_engine")
    engine_logger.setLevel(level)
    if not engine_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s"))
        engine_logger.addHandler(handler)
    engine_logger.propagate = False
    _LOGGING_CONFIGURED = True


# --- Request / response models (the IPC contract) ----------------------------


class HealthResponse(BaseModel):
    """Liveness payload for ``GET /health``."""

    status: str = "ok"
    version: str = __version__
    #: Whether an export from this engine joins and reorders letters (ADR 0210). The Export
    #: dialog and the assistant warn about Hindi, Arabic or Thai text only when it cannot.
    shapes_text: bool = Field(default_factory=shaping_available, alias="shapesText")

    model_config = {"populate_by_name": True}


class RenderRequest(BaseModel):
    """Request body for ``POST /render`` (final export, PRD §9.3)."""

    project_path: str = Field(description="Path to the project.fp.json to render.")
    settings: ExportSettings | None = Field(
        default=None,
        description=(
            "Quality-driven export settings; omit for 1080p / source fps / recommended / "
            "H.264 / MP4."
        ),
    )
    burn_captions: bool = Field(
        default=False, description="Burn caption-track text into the output (plan 3.3)."
    )
    denoise: bool = Field(default=False, description="Master-bus broadband de-noise (plan 6).")
    eq: str | None = Field(
        default=None, description="EQ preset: flat|warm|bright|voice-clarity (plan H1.4)."
    )
    compression: str | None = Field(
        default=None, description="Compression preset: voice (plan H1.4)."
    )
    loudness: str | None = Field(
        default=None, description="Loudness preset: social|podcast|broadcast (plan 6)."
    )
    limiter: bool = Field(default=False, description="Master-bus brick-wall limiter (plan 6).")


class RenderPreviewRequest(BaseModel):
    """Request body for ``POST /render/preview`` (fast, low-res)."""

    project_path: str = Field(description="Path to the project.fp.json to preview.")
    settings: ExportSettings | None = Field(
        default=None,
        description=(
            "Quality-driven export settings; omit for 1080p / source fps / recommended / "
            "H.264 / MP4."
        ),
    )
    burn_captions: bool = Field(
        default=False, description="Burn caption-track text into the output (plan 3.3)."
    )


class RenderAcceptedResponse(BaseModel):
    """Immediate ``202`` body for ``POST /render`` (plan H1.3).

    WHY a dedicated model instead of the old ``RenderJob``: the job hasn't run
    yet, so there is no state/output/validation to report — only an id to poll.
    Poll ``GET /render/jobs/{job_id}`` for progress and, on completion, the
    ``RenderJob``-compatible result.
    """

    job_id: str = Field(alias="jobId", description="Submitted render task id.")
    status: JobStatus = Field(default=JobStatus.QUEUED)

    model_config = {"populate_by_name": True}


class ValidateRenderRequest(BaseModel):
    """Request body for ``POST /validate-render`` (PRD §9.4)."""

    output_path: str = Field(description="Path to the rendered output to validate.")
    expected_duration_seconds: float | None = Field(
        default=None, description="Expected timeline duration for tolerance checks."
    )
    expect_audio: bool = Field(default=True, description="Whether an audio stream is expected.")
    expect_video: bool = Field(default=True, description="Whether a video stream is expected.")


class InspectMediaRequest(BaseModel):
    """Request body for ``POST /inspect-media`` (plan 2.1)."""

    input_path: str = Field(description="Path to the media file to probe.")


#: Total wall-clock budget for one /mattes/* request (BR4.12 M3).
MATTE_ROUTE_DEADLINE_SECONDS = 600.0
#: Extra budget per requested pts (one seek and decode each).
MATTE_DEADLINE_PER_PTS_SECONDS = 30.0
#: Extra budget per matte frame decoded up to the highest locked index (``select`` reads forward),
#: so a finished hours-long matte is not discarded by a fixed deadline (BR4.12 re-review).
MATTE_DEADLINE_PER_FRAME_SECONDS = 0.05
#: No single /mattes/* request may run longer than this.
MATTE_DEADLINE_MAX_SECONDS = 6 * 60 * 60.0


def matte_route_deadline(pts_count: int = 0, highest_frame: int = 0) -> float:
    """Seconds one /mattes/* request may take, sized from the work it asks for."""
    budget = (
        MATTE_ROUTE_DEADLINE_SECONDS
        + MATTE_DEADLINE_PER_PTS_SECONDS * pts_count
        + MATTE_DEADLINE_PER_FRAME_SECONDS * highest_frame
    )
    return min(MATTE_DEADLINE_MAX_SECONDS, budget)


#: PX5.9: a monitor tier decodes both masters and encodes two streams for every frame (84-205 ms
#: planes + 24-84 ms alpha per 4K frame on an M1 Pro), so its budget grows with the frame count:
#: a 3-minute 4K clip (5,400 frames) gets 600 + 2,700 s.
MATTE_TIER_DEADLINE_PER_FRAME_SECONDS = 0.5


def matte_tier_deadline(frame_count: int) -> float:
    """Seconds ``POST /mattes/monitor-tier`` may take for an artifact of ``frame_count`` frames."""
    budget = MATTE_ROUTE_DEADLINE_SECONDS + MATTE_TIER_DEADLINE_PER_FRAME_SECONDS * frame_count
    return min(MATTE_DEADLINE_MAX_SECONDS, budget)


class MatteTierFile(BaseModel):
    """One file the mask pins, by name and digest."""

    model_config = ConfigDict(extra="forbid")

    name: Literal[
        "matte.mkv",
        "foreground.mkv",
        "frames.json",
        "report.json",
        "preview.webm",
        "foreground.preview.webm",
    ]
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class MatteTierArtifact(BaseModel):
    """What the mask pins of its artifact: the tier is made only from exactly these masters."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(pattern=r"^[0-9a-f]{64}$")
    files: list[MatteTierFile] = Field(min_length=1, max_length=8)
    width: int = Field(ge=1, le=16384)
    height: int = Field(ge=1, le=16384)


class MatteMonitorTierRequest(BaseModel):
    """Request body for ``POST /mattes/monitor-tier`` (PX5.9, ADR 0181)."""

    model_config = ConfigDict(extra="forbid")

    project_dir: str = Field(description="The project folder, inside the projects root.")
    artifact: MatteTierArtifact
    proxy_path: str = Field(
        description="The picture the monitor decodes (the asset's proxy), inside the projects root."
    )
    rotation: Literal[0, 90, 180, 270] = 0


class MatteMonitorTierResponse(BaseModel):
    """Whether a tier was written or was already current, and at what size."""

    status: Literal["written", "current"]
    width: int
    height: int
    frame_count: int
    alpha: bool


class CropColourBoxModel(BaseModel):
    """One detection box to measure: normalised to the frame shown at ``time_seconds``."""

    model_config = ConfigDict(extra="forbid")

    time_seconds: float = Field(ge=0, le=7 * 24 * 3600)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class CropColourRequest(BaseModel):
    """Request body for ``POST /masking/crop-colour`` (AM2.7): colour of detection crops."""

    model_config = ConfigDict(extra="forbid")

    input_path: str = Field(description="The asset's media, inside the projects root.")
    fps: float = Field(gt=0, le=1000, description="The asset's frame rate.")
    crops: list[CropColourBoxModel] = Field(min_length=1, max_length=CROP_COLOUR_MAX_CROPS)


class CropColourMeasurement(BaseModel):
    """What one crop's centre-weighted pixels measure in CIELAB (``masking/crop_colour.py``)."""

    neutral_share: float
    neutral_lightness: float | None
    lightness: float
    chroma: float
    pixels: int


class CropColourResponse(BaseModel):
    """One measurement per requested crop, or ``None`` for a box too small to measure."""

    crops: list[CropColourMeasurement | None]


class MatteFrameHashesRequest(BaseModel):
    """Request body for ``POST /mattes/frame-hashes`` (BR4.13): decoded frames by exact pts."""

    model_config = ConfigDict(extra="forbid")

    input_path: str = Field(description="Media inside the projects root.")
    pts: list[Annotated[int, Field(ge=-(2**52), le=2**52)]] = Field(
        max_length=256, description="Source-stream pts to hash (bounded well inside int64)."
    )
    pixel_format: Literal["native", "gray", "rgb24"] = "native"


class MatteFrameHashesResponse(BaseModel):
    """One sha256 per requested pts, or ``None`` when that exact frame did not decode."""

    hashes: list[str | None]


class MatteLockedExpected(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int = Field(ge=0, le=2**31)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class MatteLockedCarried(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int = Field(ge=0, le=2**31)
    previous_index: int = Field(ge=0, le=2**31)


class MatteLockedFramesRequest(BaseModel):
    """Request body for ``POST /mattes/locked-frames`` (BR4.13)."""

    model_config = ConfigDict(extra="forbid")

    matte_path: str = Field(description="A staged or committed matte.mkv inside the projects root.")
    expected: list[MatteLockedExpected] = Field(default_factory=list, max_length=1024)
    previous_matte_path: str | None = None
    carried: list[MatteLockedCarried] = Field(default_factory=list, max_length=1024)


class MatteLockedFramesResponse(BaseModel):
    expected: list[bool]
    carried: list[bool]


class ReferenceAnalysisRequest(BaseModel):
    """Request body for ``POST /references/analyze`` (plan/system-mission P3.3)."""

    input_path: str = Field(description="Path to the reference file inside the projects sandbox.")
    kind: Literal["video", "image"] | None = Field(
        default=None, description="Override the kind inferred from the file extension."
    )
    refresh: bool = Field(default=False, description="Recompute even when a cached result exists.")


class ReferenceAnalysisResponse(BaseModel):
    """Measured reference facts (camelCase payloads mirror the TS ``ReferenceProfile``)."""

    kind: Literal["video", "image"]
    content_hash: str = Field(alias="contentHash")
    video: dict[str, Any] | None = None
    image: dict[str, Any] | None = None
    cached: bool = False

    model_config = ConfigDict(populate_by_name=True)


_IMAGE_SUFFIXES = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"})


class ReferenceStillRequest(BaseModel):
    """Request body for ``POST /references/still``: an attached image, sized for a model."""

    input_path: str = Field(description="Path to the reference image inside the projects sandbox.")
    max_dimension: int = Field(
        default=REFERENCE_STILL_MAX_DIMENSION,
        ge=1,
        description="Longest edge of the returned still, in pixels (clamped to 1280).",
    )


class ReferenceStillResponse(BaseModel):
    """The reference image, inline, as base64 bytes a provider accepts as an image part."""

    media_type: str = Field(description="'image/png' when the image has alpha, else 'image/jpeg'.")
    base64: str = Field(description="The image bytes, base64-encoded, with no data: prefix.")
    width: int
    height: int


class AssetMediaRequest(BaseModel):
    """Request body for ``POST /asset-media`` (plan Phase 8 — desktop import)."""

    input_path: str = Field(description="Path to the source media to import.")
    buckets: int = Field(default=400, ge=1, description="Waveform peak buckets to produce.")
    thumbnails: int = Field(
        default=5,
        ge=0,
        le=20,
        description="Number of timeline thumbnails to derive for video (0 = skip).",
    )
    proxy: bool = Field(
        default=False,
        description=(
            "Also derive a low-res preview proxy for video (H3). Idempotent: a "
            "previously derived proxy for the same source is reused; sources longer "
            "than the configured cap are skipped (background derivation follow-up)."
        ),
    )
    project_id: str | None = Field(
        default=None,
        alias="projectId",
        description=(
            "Project whose brain should record this import (plan B0.4). "
            "Requires asset_id; omitted → no brain write (back-compat)."
        ),
    )
    asset_id: str | None = Field(
        default=None,
        alias="assetId",
        description="The project asset id the imported media belongs to.",
    )
    wait_seconds: float | None = Field(
        default=None,
        alias="waitSeconds",
        ge=0,
        le=60,
        description=(
            "Answer after at most this long, with `pending` set and whatever is ready if "
            "the work is still running; repeat the same request to go on waiting. Work "
            "nobody asks for is stopped. Omitted → answer once, when all of it is done."
        ),
    )

    model_config = {"populate_by_name": True}


class AssetMediaResponse(BaseModel):
    """Engine-derived media for an imported asset (mirrors TS ``AssetMedia`` plus
    the probed duration/kind so the desktop import can build a schema ``Asset``).
    Serialized with the TS camelCase aliases the renderer expects."""

    duration_seconds: float | None = Field(default=None, alias="durationSeconds")
    kind: str | None = Field(
        default=None,
        description="One of 'video' | 'audio' | 'image'. Null only while not probed yet.",
    )
    pending: bool = Field(
        default=False, description="The work is still running; the fields so far are final."
    )
    proxy_progress: float | None = Field(
        default=None,
        alias="proxyProgress",
        description="How much of the proxy is transcoded, 0..1, while pending.",
    )
    #: Source pixel dimensions (schema v21). Absent for audio, and for anything ffprobe
    #: could not measure — never guessed. The renderer FITS a clip into the frame, so a
    #: landscape source in a portrait sequence letterboxes unless the clip is cropped, and
    #: this is what lets the editor and the agent know which assets those are.
    width: int | None = Field(default=None)
    height: int | None = Field(default=None)
    #: Display geometry (schema v22): non-square pixel aspect ratio and clockwise quarter-turn
    #: rotation. Absent means square and unrotated. Mask pixels are display-corrected, so an
    #: anamorphic or rotated phone clip needs these to be masked undistorted.
    pixel_aspect_ratio: float | None = Field(default=None, alias="pixelAspectRatio")
    rotation: Literal[0, 90, 180, 270] | None = Field(default=None)
    peaks: list[float] | None = Field(default=None)
    peaks_per_second: float | None = Field(default=None, alias="peaksPerSecond")
    thumbnail_paths: list[str] | None = Field(default=None, alias="thumbnailPaths")
    proxy_path: str | None = Field(default=None, alias="proxyPath")
    brain_recorded: bool = Field(
        default=False,
        alias="brainRecorded",
        description="Whether this import was persisted to the project brain (plan B0.4).",
    )

    model_config = {"populate_by_name": True}


class BrainRebuildRequest(BaseModel):
    """Request body for ``POST /brain/rebuild`` (plan B0.4)."""

    project_id: str = Field(alias="projectId", description="Project whose brain to rebuild.")

    model_config = {"populate_by_name": True}


class BrainRebuildResponse(BaseModel):
    """Result of dropping and re-deriving a project brain from its sidecars."""

    imported: int = Field(description="How many asset sidecars were re-imported.")
    status: BrainStatus

    model_config = {"populate_by_name": True}


class BrainAnalysisResponse(BaseModel):
    """Persisted analysis rows for ``GET /brain/analysis`` (plan B1.3/B1.4).

    ``available=False`` is the honest-unavailable shape: a missing sandbox
    root or brain reports *why* with zero rows, never an error or a fabricated
    empty success.
    """

    available: bool
    reason: str | None = None
    results: list[AnalysisResultRow] = Field(default_factory=list)


class BrainJobsResponse(BaseModel):
    """Journaled jobs for ``GET /brain/jobs`` (plan B5.1).

    Same honest-unavailable shape as :class:`BrainAnalysisResponse`: a missing
    sandbox root or unopenable brain reports ``available=False`` with the
    reason and zero jobs, never an error or a fabricated empty success. The
    listed jobs include any flagged ``interrupted`` by the sidecar-restart
    sweep, so work cut off by a crash/restart is visible rather than silently
    lost.
    """

    available: bool
    reason: str | None = None
    jobs: list[JobRow] = Field(default_factory=list)


class IdentityRequest(BaseModel):
    """Body of the two face-recognition writes (``/brain/identity/consent``, ``…/delete``)."""

    project_id: str = Field(alias="projectId", min_length=1)
    consent: bool | None = Field(
        default=None, description="The editor's choice. Required by the consent route only."
    )

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class IdentityResponse(BaseModel):
    """A project's face-recognition state (plan/background-removal-ai/12 P15, MD-7).

    ``people`` is how many identities are stored, so the editor can see what "Delete"
    would remove. ``deleted*`` are set only by the delete route. Honest-unavailable like
    every brain surface: ``available=False`` with a reason is "could not read", which a
    host must treat as NO consent — never as consent it failed to disprove.
    """

    available: bool
    reason: str | None = None
    consent: bool = False
    people: int = 0
    deleted_people: int | None = Field(default=None, alias="deletedPeople")
    deleted_shots: int | None = Field(default=None, alias="deletedShots")

    model_config = ConfigDict(populate_by_name=True)


class BrainMemoryRequest(BaseModel):
    """Request body for ``POST /brain/memory`` (plan B6.1/B6.2).

    One append to a project's narrative memory. A ``corrections`` entry is also
    offered to the cross-project promotion heuristic (B6.2) — the same
    correction in a second project promotes it to the soul. ``soulDoc`` is the
    explicit "remember this across projects" escape hatch, which writes the
    named soul document directly instead of waiting for a repeat.
    """

    project_id: str = Field(alias="projectId", description="Project whose memory to append to.")
    tier: MemoryTier
    title: str = Field(min_length=1, description="One-line summary — the entry's heading.")
    body: str = Field(default="", description="Free prose: the reason, the detail.")
    patch_id: str | None = Field(
        default=None,
        alias="patchId",
        description="Patch this entry refers to; keeps the prose traceable (B6.4).",
    )
    soul_doc: SoulDoc | None = Field(
        default=None,
        alias="soulDoc",
        description="Set to ALSO record this across projects (explicit remember, B6.2).",
    )

    model_config = {"populate_by_name": True}


class BrainMemoryResponse(BaseModel):
    """Result of a memory append.

    Same honest-unavailable shape as the other brain surfaces: no sandbox root
    means there is nowhere to write, reported with a reason rather than an
    error. ``promoted`` reports whether this correction crossed the
    repeated-in-N-projects threshold and reached the soul (B6.2).
    """

    available: bool
    reason: str | None = None
    path: str | None = Field(default=None, description="The tier file written.")
    promoted: bool = Field(
        default=False, description="Whether a correction was promoted to the cross-project soul."
    )
    soul_path: str | None = Field(
        default=None, alias="soulPath", description="The soul document written, if any."
    )

    model_config = {"populate_by_name": True}


class SessionContextRequest(BaseModel):
    """Request body for ``POST /brain/session-context`` (plan B6.3).

    Mirrors ``BrainSearchRequest``'s source handling: the agent loop knows its
    project id directly, while the MCP path knows only the saved project path
    and lets the loaded document supply its own id.
    """

    project_id: str | None = Field(
        default=None,
        alias="projectId",
        description=(
            "Project whose context to assemble. Optional when a project source is "
            "supplied — the loaded document's own id is used."
        ),
    )
    project_path: str | None = Field(
        default=None, description="Saved project to derive the id from (optional)."
    )
    project: dict[str, Any] | None = Field(
        default=None, description="Inline project document to derive the id from (optional)."
    )

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _at_most_one_source(self) -> SessionContextRequest:
        if self.project_path is not None and self.project is not None:
            raise ValueError("Provide at most one of project_path or project.")
        return self


def analyzer_effective_params(kind: AnalysisKind) -> dict[str, Any]:
    """The parameters the unified ``/analyze`` pass runs each analyzer with.

    These feed :func:`analysis_params_hash` — the cache key must reflect what
    actually ran, so this table and ``run_analyzer`` MUST stay in lockstep.
    The unified route always analyses with the defaults; callers needing custom
    parameters use the single-analyzer routes (which do not cache).
    """
    if kind is AnalysisKind.SILENCE:
        return {
            "noiseFloorDb": DEFAULT_NOISE_FLOOR_DB,
            "minSilenceSeconds": DEFAULT_MIN_SILENCE_SECONDS,
            # The decode runs at the probe floor and the threshold is applied after,
            # so the floor is part of what ran and must be part of the key.
            "probeFloorSeconds": SILENCE_PROBE_FLOOR_SECONDS,
        }
    if kind is AnalysisKind.SCENES:
        return {"threshold": DEFAULT_SCENE_THRESHOLD}
    if kind is AnalysisKind.BLACK:
        return {
            "minBlackSeconds": DEFAULT_MIN_BLACK_SECONDS,
            "pictureThreshold": DEFAULT_PICTURE_THRESHOLD,
            "pixelThreshold": DEFAULT_PIXEL_THRESHOLD,
        }
    if kind is AnalysisKind.FREEZE:
        return {
            "noiseDb": DEFAULT_FREEZE_NOISE_DB,
            "minFreezeSeconds": DEFAULT_MIN_FREEZE_SECONDS,
        }
    if kind is AnalysisKind.TRANSCRIPTION:
        return {"model": DEFAULT_ASR_MODEL}
    return {}  # probe / loudness take no tunables


class AnalysisProjectSource(BaseModel):
    """Shared project-source fields for the analysis routes.

    Callers supply EITHER a saved ``project_path`` (MCP / CLI) OR the live
    ``project`` document inline (the desktop/web agent loop analyses its
    in-memory WORKING copy, which may be unsaved). Media paths declared by an
    inline project are still sandbox-checked before any ffmpeg runs — inlining
    the document never widens what the engine may read.
    """

    project_path: str | None = Field(
        default=None, description="Path to the project.fp.json owning the asset."
    )
    project: dict[str, Any] | None = Field(
        default=None, description="The project document inline (alternative to project_path)."
    )

    @model_validator(mode="after")
    def _exactly_one_source(self) -> AnalysisProjectSource:
        if (self.project_path is None) == (self.project is None):
            raise ValueError("Provide exactly one of project_path or project.")
        return self


class RenderFrameSource(BaseModel):
    """One tile of a multi-source sheet: a source file as shot, at a moment in it."""

    model_config = ConfigDict(extra="forbid")

    asset_id: str = Field(min_length=1, description="The media file to show as shot.")
    source_seconds: float | None = Field(
        default=None,
        ge=0.0,
        description="The time in the SOURCE file; omitted = the middle of the source.",
    )


class RenderFrameRequest(AnalysisProjectSource):
    """Request body for ``POST /render/frame`` — one composited still.

    WHY a dedicated route rather than reusing ``/render/preview``: a preview is a
    whole encoded video file written to disk for a human to scrub. This is one
    picture, returned inline, for a model to look at. Sharing a route would mean
    encoding a video to answer "what does 12.4s look like?".

    WHY it takes an inline project like the analysis routes (rather than only a
    saved path): the agent asks for a frame to check work it has *just done*, and
    that work lives in an in-memory working copy that has not been saved. A
    path-only route would render the timeline as it was BEFORE the edit under
    review — the one picture guaranteed not to answer the question.
    """

    time_seconds: float | None = Field(
        default=None,
        description="Timeline time to grab, in seconds. Clamped into the timeline.",
    )
    asset_id: str | None = Field(
        default=None,
        description=(
            "Show this source file as shot instead of the timeline: its own frame size, "
            "uncropped, nothing over it (``frame_grab.source_view_project``)."
        ),
    )
    source_seconds: float | None = Field(
        default=None,
        description="With ``asset_id``: the time in the SOURCE file. Clamped into the file.",
    )
    sources: list[RenderFrameSource] | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_SHEET_SOURCES,
        description=(
            "Several source files as shot, tiled into ONE labelled image "
            "(``render.source_sheet``), numbered in this order."
        ),
    )
    times: list[float] | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_EDIT_SHEETS * MAX_EDIT_SHEET_TILES,
        description=(
            "Several moments of the timeline, tiled into labelled images of "
            f"{MAX_EDIT_SHEET_TILES} (``render.edit_sheet``), numbered in this order. Each is "
            "clamped into the timeline."
        ),
    )
    max_dimension: int | None = Field(
        default=None,
        description=(
            "Longest edge of each returned image, in pixels (of the whole sheet with "
            "``sources`` or ``times``). Default 512 for one frame, 1024 for a sheet of "
            "sources, 1280 for a sheet of the edit."
        ),
    )
    image_format: str = Field(default="jpeg", description="'jpeg' (small) or 'png' (lossless).")
    burn_captions: bool = Field(
        default=True,
        description="Draw caption text into the frame. Soft captions are invisible otherwise.",
    )

    @model_validator(mode="after")
    def _timeline_or_source(self) -> RenderFrameRequest:
        modes = (self.time_seconds, self.times, self.asset_id, self.sources)
        if sum(value is not None for value in modes) != 1:
            raise ValueError(
                "Provide exactly one of time_seconds (the edit), times (several moments of the "
                "edit on one sheet), asset_id (a source) or sources (several sources on one "
                "sheet)."
            )
        if self.source_seconds is not None and self.asset_id is None:
            raise ValueError("source_seconds needs asset_id.")
        return self


#: The share of the frame's width a title may take: 4 % margin each side, the same
#: ``MAX_BOX_WIDTH_PERCENT`` the AI title tools fit to.
TITLE_SAFE_WIDTH_FRACTION = 0.92
#: A title never shrinks below this (percent of frame height) to fit; smaller is not a title.
TITLE_MIN_SIZE_PERCENT = 3.0
#: The size a title has when its style names none (``text_overlay._FONT_HEIGHT_FRACTION``).
TITLE_DEFAULT_SIZE_PERCENT = 100.0 / 14.0


def _fit_title_size(
    text: str, style: dict[str, Any], width: int, height: int
) -> tuple[float, float | None]:
    """The size a title renders at inside the frame's safe width: ``(size, shrunk_from)``.

    Measured with the export's own rasterizer (font-aware), so "fits" means the pixels fit,
    not an estimate of them. A title that already fits keeps its size (``shrunk_from`` is
    ``None``); one that would run out of the frame — the 20 % "MOTION" of the captured runs —
    comes back at the largest size, in tenths of a percent, that does not.

    What is measured is what the title visibly draws (:func:`title_drawn_size`), not its
    raster: a title with typography is drawn on the caption rasterizer's canvas, whose
    transparent margin made it read up to 330 px too wide, so this sized it smaller than the
    AI layer's fit (``overlay-fit.ts`` ``largestFittingSizePercent``) does. Like that fit it
    judges every WORD, since the title tools write a box of the safe width and wrap inside it:
    the whole text probed on one 100 % line judged a line that the 92 % box would have broken,
    so "WEEKEND TRIP" asked for at 30 % came back at 9.1 % instead of 13.2 % (and the answer
    jumped about as the words joined and split). It walks the same tenths that fit walks, so
    the two land on the same number.
    """
    requested = style.get("fontSizePercent")
    size = (
        float(requested)
        if isinstance(requested, int | float) and not isinstance(requested, bool) and requested > 0
        else TITLE_DEFAULT_SIZE_PERCENT
    )
    limit = TITLE_SAFE_WIDTH_FRACTION * width
    words = list(dict.fromkeys(text.split())) or [text]

    def fits(percent: float) -> bool:
        probe = {**style, "fontSizePercent": percent, "boxWidthPercent": 100}
        return all(title_drawn_size(word, probe, width, height)[0] <= limit for word in words)

    if fits(size):
        return (round(size, 1), None)
    # Largest tenth that fits; below the smallest title size nothing is smaller to try.
    lo, hi = round(TITLE_MIN_SIZE_PERCENT * 10), math.ceil(size * 10) - 1
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if fits(mid / 10):
            lo = mid
        else:
            hi = mid - 1
    return (lo / 10, round(size, 1))


class SubjectLayoutRequest(AnalysisProjectSource):
    """Request body for ``POST /analyze/subject-layout`` — where a cut-out subject sits.

    Inline project like ``/render/frame``: the question is asked about the working copy the
    agent is editing, which has not been saved.
    """

    clip_id: str = Field(alias="clipId", description="A clip carrying a removed background.")
    start: float | None = Field(default=None, description="Timeline second; default clip start.")
    end: float | None = Field(default=None, description="Timeline second; default clip end.")
    samples: int = Field(
        default=SUBJECT_LAYOUT_DEFAULT_SAMPLES,
        ge=1,
        le=SUBJECT_LAYOUT_MAX_SAMPLES,
        description="Instants to sample across the range.",
    )
    text: str | None = Field(
        default=None,
        description="A title to place behind the subject; its box is measured as rendered.",
    )
    text_style: dict[str, Any] | None = Field(
        default=None,
        alias="textStyle",
        description="The title's `text` effect params (fontSizePercent, boxWidthPercent, ...).",
    )

    model_config = {"populate_by_name": True}


class CaptionLegibilityRequest(AnalysisProjectSource):
    """Request body for ``POST /review/caption-legibility`` — do the captions read?

    Inline project like ``/render/frame``: the working copy the agent has been captioning.
    """

    times: list[float] | None = Field(
        default=None,
        max_length=CAPTION_LEGIBILITY_MAX_SAMPLES,
        description="Timeline seconds to check; default: cues spread over the edit.",
    )
    samples: int = Field(
        default=CAPTION_LEGIBILITY_DEFAULT_SAMPLES,
        ge=1,
        le=CAPTION_LEGIBILITY_MAX_SAMPLES,
        description="Cues to sample when no times are given.",
    )

    model_config = {"populate_by_name": True}


class CaptionCueLegibilityPayload(BaseModel):
    """One sampled cue: how far its letters stand off what is behind them."""

    time: float
    clip_id: str = Field(alias="clipId")
    text: str
    #: WCAG contrast ratio of the letters' fill to their surround; ``None`` = nothing drawn.
    contrast: float | None
    fill_luminance: float | None = Field(alias="fillLuminance")
    surround_luminance: float | None = Field(alias="surroundLuminance")
    box: tuple[float, float, float, float] | None
    legible: bool

    model_config = {"populate_by_name": True}


class CaptionCueLayoutPayload(BaseModel):
    """One cue as the export lays it out: its rows, and its box against the frame width."""

    time: float
    clip_id: str = Field(alias="clipId")
    text: str
    rows: int
    #: The caption's box as a fraction of the frame width; above 1 it runs off the frame.
    width_fraction: float = Field(alias="widthFraction")

    model_config = {"populate_by_name": True}


class CaptionLegibilityResponse(BaseModel):
    """Every sampled cue, the contrast a cue needs to read at a glance, and every cue's layout."""

    threshold: float
    cues: list[CaptionCueLegibilityPayload]
    #: EVERY burned cue's rows and width — layout only, so the whole track, not a sample.
    layout: list[CaptionCueLayoutPayload] = Field(default_factory=list)
    #: See :attr:`HealthResponse.shapes_text`: contrast says nothing of a word drawn wrong.
    shapes_text: bool = Field(default_factory=shaping_available, alias="shapesText")

    model_config = {"populate_by_name": True}


class SubjectBandPayload(BaseModel):
    """One horizontal tenth of the frame and how much of its width the subject covers."""

    top: float
    bottom: float
    width_covered: float = Field(alias="widthCovered")
    span: tuple[float, float] | None = None

    model_config = {"populate_by_name": True}


class TextBehindPayload(BaseModel):
    """Where the requested title reads as behind the subject."""

    y_percent: float = Field(alias="yPercent")
    #: The box centre across the frame: off 50 when the subject is off-centre.
    x_percent: float = Field(default=50.0, alias="xPercent")
    occluded: float
    ends_visible: bool = Field(alias="endsVisible")
    #: Whether the placement reads as behind the subject; ``False`` is the best fallback.
    reads_behind: bool = Field(default=False, alias="readsBehind")
    note: str
    #: The title's rendered box as frame fractions, so the caller can see what was placed.
    width: float
    height: float
    #: The size the placement was solved at: the requested one, or the largest that fits.
    size_percent: float = Field(alias="sizePercent")
    #: The requested size when it would have run out of the frame and was reduced.
    shrunk_from: float | None = Field(default=None, alias="shrunkFrom")
    #: The size first measured when no position read as behind at it and another size did.
    resized_from: float | None = Field(default=None, alias="resizedFrom")

    model_config = {"populate_by_name": True}


class SubjectLayoutResponse(BaseModel):
    """The subject's geometry on the OUTPUT frame, in frame fractions (origin top-left)."""

    clip_id: str = Field(alias="clipId")
    mask_id: str = Field(alias="maskId")
    start: float
    end: float
    samples: int
    box: tuple[float, float, float, float] | None
    reach: tuple[float, float, float, float] | None
    head_top: float | None = Field(alias="headTop")
    shoulders: float | None
    bands: list[SubjectBandPayload]
    text_behind: TextBehindPayload | None = Field(default=None, alias="textBehind")

    model_config = {"populate_by_name": True}


class RenderFrameTile(BaseModel):
    """One tile of a multi-source sheet, numbered as the image labels it."""

    index: int = Field(description="1-based tile number, as printed on the sheet.")
    asset_id: str
    name: str = Field(description="The source file's name, as printed on the sheet.")
    source_seconds: float = Field(description="The source time shown, after clamping.")
    duration_seconds: float = Field(description="The source file's length.")
    error: str | None = Field(default=None, description="Why this tile has no picture.")


class RenderFrameEditTile(BaseModel):
    """One tile of a sheet of the edit, numbered as the image labels it."""

    index: int = Field(description="1-based tile number, running on from sheet to sheet.")
    sheet: int = Field(description="1-based sheet: 1 is the response's own image.")
    time_seconds: float = Field(description="The timeline time shown, after clamping.")
    error: str | None = Field(default=None, description="Why this tile has no picture.")


class RenderFrameSheet(BaseModel):
    """One further sheet of a look that did not fit on the first."""

    media_type: str = Field(description="'image/jpeg' or 'image/png'.")
    base64: str = Field(description="The encoded image, base64 (no data: prefix).")
    width: int
    height: int


class RenderFrameResponse(BaseModel):
    """One composited frame, inline, as base64 image bytes."""

    media_type: str = Field(description="Image media type, e.g. 'image/jpeg'.")
    base64: str = Field(description="The image bytes, base64-encoded, with no data: prefix.")
    width: int
    height: int
    time_seconds: float = Field(description="The time actually rendered, after clamping.")
    duration_seconds: float = Field(description="The timeline's full duration.")
    tiles: list[RenderFrameTile] | None = Field(
        default=None,
        description="With ``sources``: what each tile shows, in the order they are numbered.",
    )
    edit_tiles: list[RenderFrameEditTile] | None = Field(
        default=None,
        description="With ``times``: the time each tile shows, in the order they are numbered.",
    )
    more_sheets: list[RenderFrameSheet] | None = Field(
        default=None,
        description="With ``times``: the sheets after the first, in order (often none).",
    )


class PreviewTextRasterRequest(BaseModel):
    """Request body for ``POST /preview/text-raster`` (PX2.3): one text or caption layer."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["text", "caption", "shape"] = Field(
        description=(
            "'text': a text clip's `text` effect params; 'caption': an unstyled cue; "
            "'shape': a shape clip's `shape` effect params (schema v25)."
        )
    )
    params: dict[str, Any] | None = Field(
        default=None, description="The text or shape effect's params (kinds 'text', 'shape')."
    )
    rotates: bool = Field(
        default=False,
        description=(
            "Kinds 'text' and 'shape': the clip animates rotation, so draw the rotation-safe "
            "square."
        ),
    )
    text: str | None = Field(
        default=None, max_length=2000, description="The caption cue text (kind 'caption')."
    )
    frame_width: int = Field(ge=1, le=8192, description="Output frame width in pixels.")
    frame_height: int = Field(ge=1, le=8192, description="Output frame height in pixels.")
    # --- a STYLED caption (kind 'caption' with a track or clip style) ---------------------------
    track_style: dict[str, Any] | None = Field(
        default=None, description="The caption track's default style, as the project stores it."
    )
    clip_style: dict[str, Any] | None = Field(
        default=None, description="The cue's own style override."
    )
    words: list[dict[str, Any]] | None = Field(
        default=None,
        max_length=PREVIEW_CAPTION_MAX_WORDS,
        description="The cue's timed words (word, start, end), in timeline seconds.",
    )
    clip_start: float | None = Field(default=None, description="The cue's timeline start (s).")
    clip_end: float | None = Field(default=None, description="The cue's timeline end (s).")
    frame_time: float | None = Field(
        default=None, description="Timeline seconds of the frame to draw (motion, word states)."
    )


class PreviewTextRasterResponse(BaseModel):
    """A text raster as Pillow stores it (straight RGBA, row-major, top row first)."""

    width: int
    height: int
    rgba_base64: str = Field(description="width x height x 4 bytes, base64-encoded.")
    x: int | None = Field(
        default=None,
        description="Caption paste x, or a shape's untransformed left; None for a text clip.",
    )
    y: int | None = Field(
        default=None,
        description="Caption paste y, or a shape's untransformed top; None for a text clip.",
    )
    animated: bool = Field(
        default=False, description="True when the raster changes with the frame time."
    )
    backdrop_base64: str | None = Field(
        default=None,
        description="A frosted chip's coverage, width x height bytes, base64; None without one.",
    )
    backdrop_sigma_px: float = Field(
        default=0.0, description="The frost's Gaussian standard deviation, in output pixels."
    )


class PreviewCaptionFramesRequest(BaseModel):
    """Request body for ``POST /preview/caption-frames``: one styled cue at several frames.

    Or one text overlay typing itself in (``params``, #152), which also is a raster per frame.
    """

    model_config = ConfigDict(extra="forbid")

    text: str | None = Field(
        default=None, max_length=2000, description="A caption cue's resolved text."
    )
    params: dict[str, Any] | None = Field(
        default=None,
        description="A text overlay's `text` effect params, in place of a cue's text and style.",
    )
    rotates: bool = Field(
        default=False,
        description="With `params`: the clip animates rotation (the rotation-safe square).",
    )
    frame_width: int = Field(ge=1, le=8192, description="Output frame width in pixels.")
    frame_height: int = Field(ge=1, le=8192, description="Output frame height in pixels.")
    track_style: dict[str, Any] | None = Field(
        default=None, description="The caption track's default style, as the project stores it."
    )
    clip_style: dict[str, Any] | None = Field(
        default=None, description="The cue's own style override."
    )
    words: list[dict[str, Any]] = Field(
        default_factory=list,
        max_length=PREVIEW_CAPTION_MAX_WORDS,
        description="The cue's timed words (word, start, end), in timeline seconds.",
    )
    clip_start: float = Field(description="The cue's timeline start (s).")
    clip_end: float = Field(description="The cue's timeline end (s).")
    frame_times: list[float] = Field(
        min_length=1,
        max_length=PREVIEW_CAPTION_MAX_FRAMES,
        description="Timeline seconds of the frames to draw, in the order wanted.",
    )


class TemporalEvidenceBatchRequest(AnalysisProjectSource):
    """A bounded evidence batch against the live working project revision."""

    requests: list[TemporalEvidenceRequest] = Field(
        min_length=1,
        description="Versioned temporal evidence requests from the AI review planner.",
    )


class BrainIndexRequest(AnalysisProjectSource):
    """Request body for ``POST /brain/index`` (plan B2.1).

    The canonical project document (saved or inline) is the only input: the
    FTS tables are rebuilt to mirror it exactly (invariant 1 — the index is
    derived, never truth).
    """

    project_id: str = Field(alias="projectId", description="Project whose brain to index.")

    model_config = {"populate_by_name": True}


class BrainIndexResponse(BaseModel):
    """Result of one FTS ingest pass (plan B2.1).

    ``available=False`` is the honest-unavailable shape: no sandbox root, no
    FTS5 in this SQLite build, or an unopenable brain — with the reason, never
    a fabricated success.
    """

    available: bool
    reason: str | None = None
    utterances: int = Field(default=0, description="Transcript utterances indexed.")
    markers: int = Field(default=0, description="Markers indexed.")
    embedded: int = Field(
        default=0, description="Embedding rows built for similarity search (plan B3.2)."
    )
    embeddings_reason: str | None = Field(
        default=None,
        alias="embeddingsReason",
        description="Why embeddings were NOT built (no model configured/loadable).",
    )

    model_config = {"populate_by_name": True}


class BrainSearchRequest(BaseModel):
    """Request body for ``POST /brain/search`` (plan B2.2).

    A project source is OPTIONAL here (unlike the analysis routes): when the
    caller supplies one — the agent loop always posts its live working copy —
    the FTS index is rebuilt from it before matching, so hits can never be
    stale relative to what the model is editing. Without a source the existing
    index is searched as-is.
    """

    project_id: str | None = Field(
        default=None,
        alias="projectId",
        description=(
            "Project whose brain to search. Optional when a project source is "
            "supplied — the loaded document's own id is used (the MCP path knows "
            "only the saved project path)."
        ),
    )
    query: str = Field(description="Free-text query; reduced to safe FTS terms.")
    limit: int = Field(default=20, ge=1, le=100, description="Max hits to return.")
    project_path: str | None = Field(
        default=None, description="Saved project to re-index before searching (optional)."
    )
    project: dict[str, Any] | None = Field(
        default=None, description="Inline project document to re-index before searching."
    )

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _at_most_one_source(self) -> BrainSearchRequest:
        if self.project_path is not None and self.project is not None:
            raise ValueError("Provide at most one of project_path or project.")
        return self


class BrainSearchResponse(BaseModel):
    """Typed search hits over transcript/markers/asset names (plan B2.2)."""

    available: bool
    reason: str | None = None
    hits: list[SearchHit] = Field(default_factory=list)


class SimilarSearchMode(StrEnum):
    """How a ``/brain/similar`` response was ranked (plan B3.3)."""

    BLENDED = "blended"  # semantic cosine + keyword FTS, weighted merge
    KEYWORD = "keyword"  # no embeddings model → honest FTS-only degrade


class BrainSimilarRequest(BrainSearchRequest):
    """Request body for ``POST /brain/similar`` (plan B3.3).

    Same contract as ``/brain/search`` (optional project source → re-index
    before matching); only the ranking differs.
    """


class BrainSimilarResponse(BaseModel):
    """Similarity hits, blended with keyword matches when possible (plan B3.3).

    ``mode='keyword'`` is the honest degrade: no embeddings model configured
    (or loadable) means the hits are plain keyword matches, with the reason —
    never a fabricated similarity ranking.
    """

    available: bool
    mode: SimilarSearchMode = SimilarSearchMode.KEYWORD
    reason: str | None = None
    hits: list[SearchHit] = Field(default_factory=list)


#: Job ``kind`` for a chunked visual-index job (plan MI4.1); guards ``jobId`` reuse
#: the same way :data:`BATCH_JOB_KIND` does for analysis.
VISUAL_JOB_KIND = "visual-index"
#: Job payload key holding the reason once embeddings turned out to be unavailable.
#: On the job, not the process: later slices of this job skip the tier without asking
#: again, and the next job asks once, so access granted meanwhile is found.
EMBEDDINGS_UNAVAILABLE_KEY = "embeddingsUnavailable"
#: Default assets per ``/brain/visual/index`` slice. This was 1, which was the right
#: number while a slice prepared its assets one after another — sampling + embedding +
#: captioning is far heavier than an analysis pass, and one call had to stay well under
#: the request timeout. A slice now prepares its assets CONCURRENTLY
#: (``FRAMEPILOT_VISUAL_INDEX_CONCURRENCY``), so a slice of one leaves the pool empty and
#: the whole point unrealised. Matched to the concurrency default so the two move
#: together; a slice still costs about one asset's wall clock.
DEFAULT_VISUAL_SLICE = DEFAULT_VISUAL_INDEX_CONCURRENCY
#: Hard cap on assets per slice (a single call can't reintroduce a long block).
MAX_VISUAL_SLICE = 10
#: How many assets in a row may fail on the hosted (TwelveLabs) path before the
#: slice stops. One failure is a bad file and must not block the other assets;
#: a run of them is a bad index, account, or network, and continuing would upload
#: — and be billed for — every remaining asset just to fail identically.
#:
#: The slice's assets are prepared concurrently, so the ones already in flight when the
#: bound trips still complete: the real ceiling is this limit plus
#: ``FRAMEPILOT_VISUAL_INDEX_CONCURRENCY - 1`` uploads, once, before the job is marked
#: failed and no further slice runs. Bounded and small, against a 61-asset project that
#: would otherwise be uploaded in full.
#:
#: A file TwelveLabs REJECTS for what it is (too big, too long — ``rejected`` mapping) is
#: not counted at all: it says nothing about the index, account, or network, and a
#: project of five oversized clips is not "a broken index".
TL_CONSECUTIVE_FAILURE_LIMIT = 3
#: Lowest "frame rate" treated as an attached picture rather than footage. ffprobe reports
#: an audio file's embedded cover art at its 90 kHz timebase (90000 fps); real footage,
#: high-speed capture included, is stored at its playback rate, far below this.
_ATTACHED_PICTURE_MIN_FPS = 1000.0
#: Encode-time bound for the black-picture carrier of an audio-only TwelveLabs upload, per
#: second of audio. Measured at ~0.03 s/s (a 415 s voiceover encodes in ~14 s at 25 fps,
#: and the carrier is 1 fps); the margin covers a loaded machine. Floored by the media
#: timeout, so a short clip keeps the usual bound.
_TL_CARRIER_SECONDS_PER_MEDIA_SECOND = 0.25
#: How long an asset-media derivation goes on with nobody asking for it. The desktop asks
#: again the moment each bounded answer arrives, so a gap this long means the asset was
#: removed or the window is gone, and an hour-long 4K transcode should not finish for no one.
ASSET_MEDIA_LEASE_SECONDS = 30.0
#: How long one index slice waits on an asset's tier-0 decodes before yielding with the
#: cursor kept on that asset. The decodes run on their own thread (``SliceWork``) and
#: the next slice collects them, so a long source spans several slices instead of
#: holding one request open past the host's timeout. Long enough that a short clip still
#: finishes in the slice that started it, as it always did: at the measured 0.021 s/s the
#: measurement covers about twenty minutes of footage like that file in this time.
TIER0_SLICE_WAIT_SECONDS = 30.0
#: The ``pending`` reason while tier 0's decodes are still running.
TIER0_MEASURING_REASON = "measuring"
#: How long one read of the ledger waits for source facts (picture areas, subject tracks and
#: pauses) nobody has measured yet. The read opens an agent run, so this is a moment, not a budget:
#: whatever is still decoding reads as not measured now and is there for the next read.
SOURCE_FACTS_READ_WAIT_SECONDS = 4.0
#: Source-fact decodes a ledger read may run at once: a project opened after an upgrade
#: needs all of its sources at the same moment, and each one is an ffmpeg process.
SOURCE_FACTS_READ_DECODES = 2
#: Tier 1's share of the same bargain: how long one index slice waits on an asset's
#: built-in tier-1 work (scene detection, frame sampling and embedding, or the local
#: pack's per-shot keyframes) before it yields with the cursor kept on that asset.
TIER1_SLICE_WAIT_SECONDS = 30.0
#: The ``pending`` reason while tier 1's work is still running.
TIER1_LABELLING_REASON = "labelling"
#: Why a tier did not run when the CALLER left it out of ``tiers``. Distinct from every
#: capability reason: "you did not ask for this" is not a missing key.
NOT_REQUESTED_REASON = "tier not requested"
#: Why tier 2 could not run when neither of its two producers resolved. It replaces the
#: old "captioning needs an embedding key" reason, which described a coupling that no
#: longer exists: descriptions are a tier of the shot ledger with their own producers
#: (VU6), so a vision provider on its own — or a local pack on its own — is enough.
NO_VISION_PRODUCER_REASON = "no local visual-describe pack and no vision provider"
#: How long one footage-map or TwelveLabs describe request waits on Pegasus before it
#: answers with what it has. Pegasus reads the whole video before it answers, so its time
#: scales with the footage: a 58:51 reel's chapters alone outlasted a 120 s bound, and the
#: route used to hold the request for all of it, behind Node's 300 s headers timeout. The
#: map is now fetched on a `SliceWork` thread and a request waits at most this long — the
#: same per-asset budget tier 2 has in an index slice — so a short clip's map still
#: arrives in the call that asked for it and a long one arrives in a later call.
PEGASUS_MAP_WAIT_SECONDS = 90.0
#: The ``reason`` on a footage map or describe answer when nothing could be served yet
#: because the Pegasus map is still being generated. Not terminal: the next call collects
#: it. A partial map (some assets served) carries no reason and lists the rest in
#: ``pendingAssets`` instead.
MAPPING_IN_PROGRESS_REASON = "mapping"


#: The ledger's three provenance groups, as a request may name them (ADR 0175,
#: ``plan/visual-understanding/01-ARCHITECTURE.md`` §5). Kept as a ``Literal`` so an
#: unknown tier is a 422 at the boundary rather than a silently ignored field.
LedgerTierName = Literal["measured", "labelled", "described"]
#: What an index request runs when it does not say. All three: a tier that cannot run
#: records absent coverage, so asking for everything is never a reason for a job to fail.
DEFAULT_LEDGER_TIERS: tuple[LedgerTierName, ...] = ("measured", "labelled", "described")
#: Shot rows in one ``GET /brain/shots`` page when the caller does not say.
DEFAULT_LEDGER_PAGE = 500
#: Hard cap on shot rows one ``GET /brain/shots`` page may return. A run reads the shots
#: of the assets ITS timeline references and pages; nothing may pull a library into one
#: response.
MAX_LEDGER_PAGE = 5000


class VisualCaptionProviderPayload(BaseModel):
    """The host-resolved vision provider for captioning, in the request body.

    Mirrors :class:`~framepilot_engine.brain.captioner.CaptionProviderConfig`
    (plan D6/D7): the host reads the plaintext provider key and passes it here,
    the same channel MI0.1 established for the NVIDIA keys. Never logged.
    """

    kind: CaptionProviderKind
    model: str = Field(description="Vision-capable model id (e.g. claude-opus-4-8).")
    api_key: str = Field(alias="apiKey", description="Provider key; never logged or echoed.")
    base_url: str | None = Field(default=None, alias="baseUrl")

    model_config = {"populate_by_name": True}


class VisualIndexRequest(BaseModel):
    """Request body for ``POST /brain/visual/index`` (plan MI4.1).

    One bounded slice per call, paced across turns like ``/analyze/batch``: the
    worklist is fixed when the job is created (explicit ``assetIds`` or every
    video/image asset the brain knows) and stored in the job payload, so pacing
    is stable across turns. ``nvidiaKeys``/``captionProvider`` carry the host's
    plaintext credentials in the body (never read from disk, never logged);
    ``nvidiaKeys`` falls back to the ``FRAMEPILOT_NVIDIA_EMBEDDINGS_KEYS`` env.
    An optional project source lets caption text-embeddings rebuild the unified
    recall space (utterances + digests + captions) without a separate call.
    """

    project_id: str = Field(
        alias="projectId", description="Project whose brain journals this index job (required)."
    )
    project_path: str | None = Field(
        default=None, description="Saved project to embed captions against (optional)."
    )
    project: dict[str, Any] | None = Field(
        default=None, description="Inline project document to embed captions against (optional)."
    )
    asset_ids: list[str] | None = Field(
        default=None,
        alias="assetIds",
        description="Explicit worklist; omit to index every video/image asset in the brain. "
        "Fixed when the job is created — ignored on continuation calls.",
    )
    nvidia_keys: str | None = Field(
        default=None,
        alias="nvidiaKeys",
        description="Comma-separated NVIDIA embedding keys; falls back to the env setting.",
    )
    visual_embed_pack: str | None = Field(
        default=None,
        alias="visualEmbedPack",
        description="JSON handle for an installed, host-verified framepilot.visual-embed "
        "Capability Pack. When present and healthy the LOCAL tier-1 arm is used in "
        "preference to the hosted NVIDIA one: no key, no frames leaving the machine, and "
        "queries embedded in the same space as the stored vectors. Falls back to "
        "FRAMEPILOT_PACK_VISUAL_EMBED. Never logged beyond its pack id.",
    )
    twelve_labs_key: str | None = Field(
        default=None,
        alias="twelveLabsKey",
        description="TwelveLabs API key; when set, indexing is delegated to TwelveLabs "
        "instead of the built-in NVIDIA-embed pipeline. Falls back to TWELVELABS_API_KEY. "
        "Never logged.",
    )
    visual_describe_pack: str | None = Field(
        default=None,
        alias="visualDescribePack",
        description="JSON handle for an installed, host-verified framepilot.visual-describe "
        "Capability Pack. When present and healthy the LOCAL tier-2 arm is used in "
        "preference to the hosted vision provider: no key, no frames leaving the machine. "
        "Falls back to FRAMEPILOT_PACK_VISUAL_DESCRIBE. Never logged beyond its pack id.",
    )
    caption_provider: VisualCaptionProviderPayload | None = Field(
        default=None,
        alias="captionProvider",
        description="Hosted vision provider for structured per-shot descriptions (tier 2). "
        "Omit when a local visual-describe pack is installed, or to skip the tier.",
    )
    job_id: str | None = Field(
        default=None,
        alias="jobId",
        description="Omit to start a new job (id minted, returned); pass the returned id to "
        "continue an in-flight job from its persisted cursor.",
    )
    max_assets: int = Field(
        default=DEFAULT_VISUAL_SLICE,
        ge=1,
        le=MAX_VISUAL_SLICE,
        alias="maxAssets",
        description="Assets to index this slice (bounded so one call can't block long).",
    )
    tiers: list[LedgerTierName] = Field(
        default_factory=lambda: list(DEFAULT_LEDGER_TIERS),
        description="Which ledger tiers to run this slice. 'measured' is ffmpeg only and "
        "needs no key; 'labelled' needs an embedding key; 'described' needs a vision "
        "provider. A requested tier that cannot run is recorded as absent coverage, never "
        "an early return.",
    )
    priority: Literal["timeline", "bin", "all"] = Field(
        default="all",
        description="Which assets to put first in a NEW job's worklist: those the supplied "
        "project's timeline references ('timeline'), those it does not ('bin'), or the "
        "brain's own order ('all'). Ignored without a project document, and ignored on a "
        "continuation call — a job's worklist is fixed when it is created.",
    )

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _at_most_one_source(self) -> VisualIndexRequest:
        if self.project_path is not None and self.project is not None:
            raise ValueError("Provide at most one of project_path or project.")
        return self


class VisualIndexItem(BaseModel):
    """One asset's outcome within an index slice (plan MI4.1)."""

    asset_id: str = Field(alias="assetId")
    ok: bool = Field(description="False when the asset could not be indexed (see reason).")
    indexed: int = Field(default=0, description="New spans embedded + stored this slice.")
    captioned: int = Field(default=0, description="Scenes captioned this slice.")
    reason: str | None = Field(
        default=None, description="Why the asset was skipped, when ok=false."
    )
    tiers: dict[str, str] = Field(
        default_factory=dict,
        description="Per-tier disposition for THIS asset: 'ok', or 'skipped: <why>' / "
        "'failed: <why>'. Persisted on the asset's visual:outcome row, so a tier that "
        "never ran outlives the response that reported it.",
    )

    model_config = {"populate_by_name": True}


class VisualIndexResponse(BaseModel):
    """One index slice's progress + per-asset results (plan MI4.1).

    Honest-unavailable when the brain journal cannot be reached, or when no
    embedding key resolves (``reason`` set, nothing indexed). Otherwise the
    caller re-posts with ``jobId`` until ``done`` — ``cursor``/``total`` report
    how far the worklist has been consumed. ``reason`` also carries why a job stopped
    early: ``all_keys_failing``, or a sentence when it was not about the keys. An
    embeddings service nothing can use does not stop the job: it is a skip in ``tiers``.
    """

    available: bool
    reason: str | None = None
    job_id: str | None = Field(default=None, alias="jobId")
    cursor: int = 0
    total: int = 0
    done: bool = False
    indexed: int = Field(default=0, description="New spans embedded across the slice.")
    failed: int = Field(
        default=0,
        description="Assets in this slice that could not be indexed. A slice whose every "
        "processed asset failed is never reported done — see the route.",
    )
    captioned: int = Field(default=0, description="Scenes captioned across the slice.")
    captions_reason: str | None = Field(
        default=None,
        alias="captionsReason",
        description="Why captions were NOT written (no vision provider / no project doc).",
    )
    tiers: dict[str, str] = Field(
        default_factory=dict,
        description="Per-tier disposition for this SLICE: 'ok', or 'skipped: <why>'. A "
        "missing embedder or tier-2 producer shows up here instead of ending the job.",
    )
    coverage: LedgerCoverage | None = Field(
        default=None,
        description="Shot-ledger coverage across the job's worklist — 'measured 61/61, "
        "described 12/61' as counts. None when the brain could not be read.",
    )
    items: list[VisualIndexItem] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class VisualIndexCancelRequest(BaseModel):
    """Request body for ``POST /brain/visual/index/cancel`` (plan MI4.1)."""

    project_id: str = Field(alias="projectId")
    job_id: str = Field(alias="jobId", description="The visual-index job to cancel.")

    model_config = {"populate_by_name": True}


class VisualIndexCancelResponse(BaseModel):
    """Outcome of cancelling a visual-index job (plan MI4.1).

    Cancellation is cooperative: the flag is journaled in the job payload and
    the next ``/brain/visual/index`` slice short-circuits on it (the work is
    already paced across HTTP calls, so there is no background loop to interrupt).
    """

    available: bool
    reason: str | None = None
    job_id: str | None = Field(default=None, alias="jobId")
    state: JobState | None = None

    model_config = {"populate_by_name": True}


class VisualJobStatus(BaseModel):
    """The last visual-index job's journaled state (plan MI4.3)."""

    job_id: str = Field(alias="jobId")
    state: JobState
    progress: float = Field(ge=0.0, le=1.0)
    error: str | None = None
    cursor: int = 0
    total: int = 0
    updated_at: str = Field(alias="updatedAt")

    model_config = {"populate_by_name": True}


class VisualAssetFailure(BaseModel):
    """One asset the last preparation attempt could not handle, and why."""

    asset_id: str = Field(alias="assetId")
    reason: str | None = Field(
        default=None, description="The provider's or the engine's own wording."
    )

    model_config = {"populate_by_name": True}


class VisualStatusResponse(BaseModel):
    """Visual-index coverage/health for ``GET /brain/visual/status`` (plan MI4.3).

    Honest-unavailable like every brain surface: no sandbox root or an unusable
    brain reports ``available=False`` with the reason. ``keyConfigured`` is a
    plain bool derived from the env setting (this is a bodyless GET) — the key
    itself is NEVER returned. ``backend`` names the live vector backend
    (``sqlite-vec`` or the brute-force fallback). ``reason`` on an available report says
    why the last job found embeddings unavailable.
    """

    available: bool
    reason: str | None = None
    backend: str | None = None
    counts: dict[str, int] = Field(default_factory=dict)
    indexed_assets: int = Field(default=0, alias="indexedAssets")
    total_assets: int = Field(default=0, alias="totalAssets")
    failures: list[VisualAssetFailure] = Field(
        default_factory=list,
        description=(
            "Assets whose last preparation attempt failed, for their current bytes. "
            "Without this a job that prepared NOTHING still reported `done` and the "
            "project was silently unsearchable — the reasons lived only in a sidecar log "
            "line the user never sees. Empty is the normal case."
        ),
    )
    key_configured: bool = Field(default=False, alias="keyConfigured")
    coverage: LedgerCoverage | None = Field(
        default=None,
        description="Shot-ledger coverage over every visual asset in the project — what "
        "the Settings panel prints as 'measured 61/61 · labelled 61/61 · described 12/61'. "
        "Counts SHOTS, not assets: a tier that reached half an asset's shots is halfway.",
    )
    last_job: VisualJobStatus | None = Field(default=None, alias="lastJob")

    model_config = {"populate_by_name": True}


class ShotLedgerResponse(LedgerSnapshot):
    """One page of the shot ledger for ``GET /brain/shots`` (ADR 0175, VU1.4).

    Structurally a :class:`~framepilot_engine.brain.ledger_models.LedgerSnapshot` plus the
    availability pair every brain surface carries, so the host reads the snapshot fields
    with the schema it already mirrors and still gets a typed reason when the brain cannot
    be opened. ``digests`` are whole-asset aggregates and therefore page-independent: they
    are returned on the FIRST page only (``after`` unset) rather than repeated on every one.
    """

    available: bool
    reason: str | None = None


#: Default/max evidence packets returned by ``/brain/visual/search`` (plan MI5.1).
DEFAULT_VISUAL_SEARCH_K = 8
MAX_VISUAL_SEARCH_K = 50
#: Candidate pool fetched from each retriever before fusion. Over-fetching past
#: ``k`` gives reciprocal-rank fusion room to reward spans that several
#: retrievers agree on rather than truncating each list at ``k`` in isolation.
VISUAL_SEARCH_POOL = 50


class VisualSearchRequest(BaseModel):
    """Request body for ``POST /brain/visual/search`` (plan MI5.1/§3.4).

    ``nvidiaKeys`` carries the host's plaintext embedding keys (never read from
    disk here, never logged), falling back to ``FRAMEPILOT_NVIDIA_EMBEDDINGS_KEYS``
    — the same channel ``/brain/visual/index`` uses. A project source is
    OPTIONAL (mirroring ``/brain/search``): when supplied it provides the clips
    used to project spans onto timeline time and the transcript used for
    ``transcriptOverlap`` (plan MI5.2); without it those fields degrade honestly
    to empty, but visual + caption recall still works.
    """

    project_id: str = Field(
        alias="projectId", description="Project whose brain to search (required)."
    )
    query: str = Field(description="Free-text query; embedded cross-modally and reduced to FTS.")
    k: int = Field(
        default=DEFAULT_VISUAL_SEARCH_K,
        ge=1,
        le=MAX_VISUAL_SEARCH_K,
        description="Max evidence packets to return.",
    )
    asset_ids: list[str] | None = Field(
        default=None, alias="assetIds", description="Restrict recall to these assets."
    )
    time_range: tuple[float, float] | None = Field(
        default=None,
        alias="timeRange",
        description="``[start, end]`` asset seconds; keep spans overlapping it.",
    )
    nvidia_keys: str | None = Field(
        default=None,
        alias="nvidiaKeys",
        description="Comma-separated NVIDIA embedding keys; falls back to the env setting.",
    )
    twelve_labs_key: str | None = Field(
        default=None,
        alias="twelveLabsKey",
        description="TwelveLabs API key; when set, search is served by TwelveLabs instead of "
        "the built-in vector store. Falls back to TWELVELABS_API_KEY. Never logged.",
    )
    visual_embed_pack: str | None = Field(
        default=None,
        alias="visualEmbedPack",
        description="JSON handle for an installed, host-verified framepilot.visual-embed "
        "Capability Pack — the same handle `/brain/visual/index` takes. Footage indexed by "
        "the local pack lives in the pack's vector space, so only the pack can embed a "
        "query that searches it. Falls back to FRAMEPILOT_PACK_VISUAL_EMBED. Never logged "
        "beyond its pack id.",
    )
    project_path: str | None = Field(
        default=None, description="Saved project supplying clips + transcript (optional)."
    )
    project: dict[str, Any] | None = Field(
        default=None, description="Inline project document supplying clips + transcript."
    )

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _validate(self) -> VisualSearchRequest:
        if self.project_path is not None and self.project is not None:
            raise ValueError("Provide at most one of project_path or project.")
        if self.time_range is not None and self.time_range[0] > self.time_range[1]:
            raise ValueError("timeRange start must be <= end.")
        return self


class VisualDescribeRequest(BaseModel):
    """Enumerate one asset's indexed visual spans without semantic ranking.

    Unlike :class:`VisualSearchRequest`, this read needs neither a query nor an
    embedding key: it is a deterministic projection of already-indexed spans and
    captions. This is the executable contract behind the ``describe_footage`` tool.
    """

    project_id: str = Field(alias="projectId")
    asset_id: str = Field(alias="assetId")
    time_range: tuple[float, float] | None = Field(default=None, alias="timeRange")
    project_path: str | None = Field(default=None)
    project: dict[str, Any] | None = Field(default=None)
    twelve_labs_key: str | None = Field(
        default=None,
        alias="twelveLabsKey",
        description="TwelveLabs API key; falls back to TWELVELABS_API_KEY. Never logged.",
    )

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _validate(self) -> VisualDescribeRequest:
        if self.project_path is not None and self.project is not None:
            raise ValueError("Provide at most one of project_path or project.")
        if self.time_range is not None and self.time_range[0] > self.time_range[1]:
            raise ValueError("timeRange start must be <= end.")
        return self


class FootageMapRequest(BaseModel):
    """Request body for ``POST /brain/visual/footage-map`` (plan FI2.1).

    Produces a time-ordered structural digest of the project's footage with no
    query. Like :class:`VisualDescribeRequest` it needs neither a query nor an
    embedding key: the TwelveLabs arm calls Pegasus (cached by content hash), the
    built-in arm derives the map from already-indexed spans/captions. ``assetId``
    optionally narrows the map to one asset; omit it for the whole project.
    ``refresh`` forces a recompute past the cache (plan FI2.3); ``cachedOnly`` is its
    opposite and never calls the provider at all.
    """

    project_id: str = Field(alias="projectId")
    asset_id: str | None = Field(default=None, alias="assetId")
    refresh: bool = Field(
        default=False, description="Recompute past the cached map (re-fetch Pegasus)."
    )
    cached_only: bool = Field(
        default=False,
        alias="cachedOnly",
        description=(
            "Serve ONLY what is already cached: on a miss, return an empty map instead "
            "of calling the understanding provider. For callers that enrich something "
            "else (a run's context) and must never turn a cheap read into a slow, billed "
            "Pegasus fetch. Ignored when `refresh` is set — that is an explicit rebuild."
        ),
    )
    asset_time: bool = Field(
        default=False,
        alias="assetTime",
        description="Return chapter/highlight times in each asset's OWN source seconds "
        "(the footage's structure), not projected onto the timeline. The understanding "
        "panel uses this so the map reflects the footage, not the current edit; the AI "
        "keeps timeline projection (default) so it can act on the timeline.",
    )
    project_path: str | None = Field(default=None)
    project: dict[str, Any] | None = Field(default=None)
    twelve_labs_key: str | None = Field(
        default=None,
        alias="twelveLabsKey",
        description="TwelveLabs API key; falls back to TWELVELABS_API_KEY. Never logged.",
    )

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _validate(self) -> FootageMapRequest:
        if self.project_path is not None and self.project is not None:
            raise ValueError("Provide at most one of project_path or project.")
        return self


class VisualSearchResponse(BaseModel):
    """Fused visual-search evidence packets (plan MI5.1/§3.4e).

    Honest-unavailable like every brain surface: no sandbox root or an unusable
    brain reports ``available=False`` with the reason; no configured embedding
    key (or a mid-search key exhaustion) reports ``available=True`` with the
    typed reason and no packets — never a fabricated ranking. ``backend`` names
    the live vector backend (``sqlite-vec`` or the brute-force fallback).
    """

    available: bool
    reason: str | None = None
    backend: str | None = None
    packets: list[EvidencePacket] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class FootageChapter(BaseModel):
    """One time-ordered chapter of a video's structural digest (plan FI0.1).

    ``t0``/``t1`` are **timeline** seconds (asset spans are projected the same way
    evidence packets are). ``title`` is a short human label; ``summary`` is a
    one-to-two sentence description of what happens in the chapter. This is the
    unit the orchestrator walks to reason over long footage without a query.
    """

    t0: float = Field(description="Chapter start seconds (inclusive).")
    t1: float = Field(description="Chapter end seconds (exclusive).")
    title: str = Field(description="Short human-readable chapter label.")
    summary: str = Field(default="", description="One-to-two sentence description.")
    asset_id: str | None = Field(
        default=None,
        alias="assetId",
        description="Owning asset id. Set so the UI can label/group by footage and "
        "project onto the timeline when the asset is placed.",
    )
    similar_group: int | None = Field(
        default=None,
        alias="similarGroup",
        description=(
            "Chapters that LOOK the same share a group number; a chapter with nothing "
            "like it has none. Cutting two chapters from one group into the same edit "
            "repeats a shot — pick the best one per group. Derived from the perceptual "
            "hash already stored on each span, so it costs no extra analysis; absent on "
            "chapters from a hosted generative backend, which supplies no hash."
        ),
    )

    model_config = {"populate_by_name": True}


class FootageHighlight(BaseModel):
    """One salient moment worth acting on (plan FI0.1).

    ``t0``/``t1`` are seconds; ``label`` names the moment; ``score`` is a
    relevance/salience score (higher = stronger), used only to order highlights.
    """

    t0: float = Field(description="Highlight start seconds (inclusive).")
    t1: float = Field(description="Highlight end seconds (exclusive).")
    label: str = Field(description="Short human-readable highlight label.")
    score: float = Field(default=0.0, description="Salience score; higher is stronger.")
    asset_id: str | None = Field(default=None, alias="assetId", description="Owning asset id.")

    model_config = {"populate_by_name": True}


class FootageMapCoverage(BaseModel):
    """How much of a project a footage map was built from (plan phase 3.5).

    The map has always been progressive — it derives from whatever spans exist, so a
    10%-prepared project already returns a real 10% map. Nothing said so, which left
    every reader unable to tell a thin map from thin footage.
    """

    prepared: int = Field(description="Assets whose understanding is ready.")
    total: int = Field(description="Assets in the project eligible for understanding.")

    model_config = {"populate_by_name": True}


class FootageTimeBase(StrEnum):
    """Which clock a footage map's times are measured on.

    WHY this is on the wire rather than implied: ``map_footage`` promised "timeline
    seconds", but the projection needs a project document to project THROUGH. The
    per-run context read sent none, so ``project_span_to_timeline`` returned nothing
    and every chapter silently fell back to source seconds — labelled as timeline
    time. On a single-asset project starting at 0 the two coincide, which is how it
    survived; on any multi-asset project the model was reading boundaries that do not
    exist on the timeline. The response now states its own clock and the digest
    renders the label, so the two can never disagree silently again.
    """

    #: Projected onto the current edit through the supplied project document.
    TIMELINE = "timeline"
    #: The footage's own source seconds (asset-native).
    ASSET = "asset"


class FootageMapResponse(BaseModel):
    """Time-ordered structural digest of a project's footage (plan FI0.1/§4).

    The "give me a map of this video with no query" contract. Reuses the honest-
    unavailable shape of every brain surface: no key / no Pegasus entitlement / no
    sidecar → ``available`` may still be True but ``reason`` carries the typed
    cause and the lists are empty — never a fabricated map. ``backend`` names who
    produced it (``twelvelabs`` or the built-in span/caption derivation). The
    shape is kept byte-identical to the Zod mirror in
    ``packages/ai-sdk/src/footage-map.ts``.
    """

    available: bool
    reason: str | None = None
    backend: str | None = None
    time_base: FootageTimeBase = Field(
        default=FootageTimeBase.ASSET,
        alias="timeBase",
        description=(
            "Which clock every t0/t1 in this response is measured on. `timeline` means "
            "the times were projected onto the current edit; `asset` means they are the "
            "footage's own source seconds. A caller that sends no project document "
            "CANNOT be given timeline time, and gets `asset` — the response says which "
            "rather than leaving the reader to assume."
        ),
    )
    coverage: FootageMapCoverage | None = Field(
        default=None,
        description=(
            "How much of the project this map is built from. A map is USABLE long before "
            "preparation finishes — it derives from whatever spans exist — so this is the "
            "difference between 'the footage contains nothing else' and 'the rest has not "
            "been read yet'. Absent when coverage could not be determined."
        ),
    )
    unplaced_assets: list[str] = Field(
        default_factory=list,
        alias="unplacedAssets",
        description=(
            "Assets that are in the map but not on the timeline. Their chapters keep "
            "their own source seconds even when `timeBase` is `timeline`, because there "
            "is no timeline position to project onto — so a reader acting on those rows "
            "must place the asset first. Listing them beats silently mixing two clocks."
        ),
    )
    pending_assets: list[str] = Field(
        default_factory=list,
        alias="pendingAssets",
        description=(
            "Assets whose Pegasus map is still being generated, so they are NOT in this "
            "map yet. A long video takes minutes; the request waits a bounded time and "
            "answers with what it has. Call again to collect them — the work continues "
            "between calls and is never started twice."
        ),
    )
    duration_sec: float = Field(
        default=0.0, alias="durationSec", description="Total footage duration in seconds."
    )
    chapters: list[FootageChapter] = Field(default_factory=list)
    highlights: list[FootageHighlight] = Field(default_factory=list)
    summary: str = Field(default="", description="Whole-footage summary, one paragraph.")

    model_config = {"populate_by_name": True}


class AnalysisEntryStatus(StrEnum):
    """Outcome of one analyzer inside a unified ``/analyze`` pass (plan B1.2)."""

    OK = "ok"
    SKIPPED = "skipped"  # analyzer incompatible with this asset (e.g. scenes on audio)
    UNAVAILABLE = "unavailable"  # capability gate: whisper/model missing, no audio decoded
    FAILED = "failed"  # the analyzer ran and errored; other kinds still return


class AnalyzeRequest(AnalysisProjectSource):
    """Request body for ``POST /analyze`` — unified, depth-tiered analysis (plan B1.2)."""

    asset_id: str | None = Field(
        default=None,
        alias="assetId",
        description="Asset to analyse; omit for the first audio/video asset.",
    )
    depth: AnalysisDepth = Field(
        default=AnalysisDepth.STANDARD,
        description="quick = probe+silence; standard = +scenes+loudness+black; "
        "deep = +beats+freeze+transcription.",
    )
    kinds: list[AnalysisKind] | None = Field(
        default=None,
        description="Explicit analyzer selection; overrides the depth expansion.",
    )
    project_id: str | None = Field(
        default=None,
        alias="projectId",
        description=(
            "Project whose brain should persist/cache this pass (plan B1.3). "
            "Omitted → results are computed fresh and not persisted (back-compat)."
        ),
    )

    model_config = {"populate_by_name": True}


class AnalysisEntry(BaseModel):
    """One analyzer's outcome inside a unified ``/analyze`` response."""

    kind: AnalysisKind
    status: AnalysisEntryStatus
    result: dict[str, Any] | None = Field(
        default=None, description="The typed analyzer output (camelCase), when status=ok."
    )
    reason: str | None = Field(
        default=None, description="Why the analyzer was skipped/unavailable/failed."
    )
    cached: bool = Field(
        default=False,
        description="True when the result was served from the project brain (plan B1.3).",
    )


class AnalyzeResponse(BaseModel):
    """Unified analysis pass result (camelCase aliases for the IPC surface)."""

    asset_id: str = Field(alias="assetId")
    depth: AnalysisDepth
    results: list[AnalysisEntry]

    model_config = {"populate_by_name": True}


#: Job ``kind`` for a chunked batch analysis (plan B5.2); guards ``jobId`` reuse.
BATCH_JOB_KIND = "analyze-batch"
#: Asset kinds a batch pass enumerates when no explicit ``assetIds`` is given.
ANALYZABLE_ASSET_KINDS: frozenset[str] = frozenset({"video", "audio"})
#: Default assets analysed per ``/analyze/batch`` slice — small enough to stay
#: well under the per-request timeout on realistic camera files.
DEFAULT_BATCH_SLICE = 2
#: Hard cap on assets per slice, so a single call can't reintroduce the
#: long-blocking pass the chunking exists to avoid.
MAX_BATCH_SLICE = 25

#: How many recent corrections/decisions ``/brain/session-context`` returns (B6.3).
#: Session context is injected as a prompt tier, so it carries the RECENT
#: guidance, not a project's whole history — the files keep everything.
SESSION_CONTEXT_TAIL_ENTRIES = 5


class AnalyzeBatchRequest(AnalysisProjectSource):
    """Request body for ``POST /analyze/batch`` — chunked bin analysis (plan B5.2)."""

    project_id: str = Field(
        alias="projectId",
        description="Project whose brain journals this batch job (required — batch is durable).",
    )
    asset_ids: list[str] | None = Field(
        default=None,
        alias="assetIds",
        description="Explicit worklist; omit to analyse every video/audio asset in the project. "
        "Fixed when the job is created — ignored on continuation calls.",
    )
    depth: AnalysisDepth = Field(
        default=AnalysisDepth.QUICK,
        description="Tier run per asset; defaults to quick (the session-warmup default, B5.6).",
    )
    job_id: str | None = Field(
        default=None,
        alias="jobId",
        description="Omit to start a new job (id minted, returned); pass the returned id to "
        "continue an in-flight job from its persisted cursor.",
    )
    max_assets: int = Field(
        default=DEFAULT_BATCH_SLICE,
        ge=1,
        le=MAX_BATCH_SLICE,
        alias="maxAssets",
        description="Assets to analyse this slice (bounded so one call can't block long).",
    )

    model_config = {"populate_by_name": True}


class AnalyzeBatchItem(BaseModel):
    """One asset's outcome within a batch slice (plan B5.2)."""

    asset_id: str = Field(alias="assetId")
    ok: bool = Field(description="False when the asset could not be analysed (see reason).")
    depth: AnalysisDepth | None = None
    results: list[AnalysisEntry] = Field(default_factory=list)
    reason: str | None = Field(
        default=None, description="Why the asset was skipped, when ok=false."
    )

    model_config = {"populate_by_name": True}


class AnalyzeBatchResponse(BaseModel):
    """One batch slice's progress + results (plan B5.2).

    Honest-unavailable when the brain journal cannot be reached. Otherwise the
    caller re-posts with ``jobId`` until ``done`` — ``cursor``/``total`` report
    how far the worklist has been consumed.
    """

    available: bool
    reason: str | None = None
    job_id: str | None = Field(default=None, alias="jobId")
    cursor: int = 0
    total: int = 0
    done: bool = False
    items: list[AnalyzeBatchItem] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class AnalyzeSilenceRequest(AnalysisProjectSource):
    """Request body for ``POST /analyze-silence`` (plan Phase 9.2)."""

    asset_id: str | None = Field(
        default=None, description="Asset to analyse; omit for the first audio-bearing asset."
    )
    noise_floor_db: float | None = Field(
        default=None, description="silencedetect RMS floor in dB (negative)."
    )
    min_silence_seconds: float | None = Field(
        default=None, ge=0.0, description="Minimum gap length to report."
    )


class SilenceAnalysisResponse(BaseModel):
    """Detected silent ranges for an asset (serialized with camelCase aliases).

    ``ranges`` answers "what can I cut at the threshold I asked for". The
    measurement fields answer "and what was there below it" — without them an empty
    ``ranges`` is indistinguishable from a recording with no dead air, because the
    threshold is applied inside ffmpeg (see ``SILENCE_PROBE_FLOOR_SECONDS``).
    """

    asset_id: str = Field(alias="assetId")
    ranges: list[SilentRange]
    #: Every silence the probe saw, including the ones below the requested threshold.
    measured_count: int = Field(default=0, ge=0, alias="measuredCount")
    #: The longest measured silence in seconds — the highest threshold that can hit.
    longest_seconds: float = Field(default=0.0, ge=0.0, alias="longestSeconds")
    #: Seconds of silence sitting in gaps too short to report at this threshold.
    below_threshold_seconds: float = Field(default=0.0, ge=0.0, alias="belowThresholdSeconds")
    #: The shortest gap the measurement could see at all.
    probe_floor_seconds: float = Field(
        default=SILENCE_PROBE_FLOOR_SECONDS, ge=0.0, alias="probeFloorSeconds"
    )
    #: The level that counted as silent, and the shortest gap reported — the two numbers a
    #: reader needs to know what "N silent ranges" is a count OF (see
    #: ``analysis/silence.py#SilenceMeasurement.noise_floor_db``).
    noise_floor_db: float = Field(default=DEFAULT_NOISE_FLOOR_DB, alias="noiseFloorDb")
    min_silence_seconds: float = Field(
        default=DEFAULT_MIN_SILENCE_SECONDS, ge=0.0, alias="minSilenceSeconds"
    )
    #: Why the result is empty, when the media itself has nothing to detect (no
    #: audio track). ``None`` on a real detection — an empty ``ranges`` with no
    #: reason means silencedetect ran over real audio and found no gaps.
    reason: str | None = None

    model_config = {"populate_by_name": True}


class DetectScenesRequest(AnalysisProjectSource):
    """Request body for ``POST /detect-scenes`` (plan Phase 9.2)."""

    asset_id: str | None = Field(
        default=None, description="Asset to analyse; omit for the first video asset."
    )
    threshold: float | None = Field(
        default=None, ge=0.0, le=1.0, description="Scene-score threshold in [0, 1]."
    )


class SceneAnalysisResponse(BaseModel):
    """Detected scene cuts for an asset (serialized with camelCase aliases)."""

    asset_id: str = Field(alias="assetId")
    cuts: list[SceneCut]

    model_config = {"populate_by_name": True}


class DetectBeatsRequest(AnalysisProjectSource):
    """Request body for ``POST /detect-beats`` (plan AGENT-NATIVE-UX T6)."""

    asset_id: str | None = Field(
        default=None, description="Asset to analyse; omit for the first audio-bearing asset."
    )


class BeatAnalysisResponse(MusicMap):
    """An asset's music map (camelCase aliases)."""

    asset_id: str
    #: Why the result is empty, when the media itself has nothing to detect (silent
    #: footage). ``None`` on a real detection: empty ``beats`` with no reason means the
    #: track was mapped and has no steady beat.
    reason: str | None = None


class AsrStatusResponse(BaseModel):
    """Local ASR (whisper-cli) readiness for a settings/status UI (plan H0.1)."""

    binary_available: bool = Field(alias="binaryAvailable")
    binary_path: str | None = Field(default=None, alias="binaryPath")
    model: str
    model_present: bool = Field(alias="modelPresent")
    model_path: str = Field(alias="modelPath")
    download_size_bytes: int = Field(alias="downloadSizeBytes")

    model_config = {"populate_by_name": True}


class AsrSetupRequest(BaseModel):
    """Request body for ``POST /asr/setup`` — explicit model download+verify."""

    model: str = Field(default=DEFAULT_ASR_MODEL, description="ASR model name to install.")


class AsrSetupResponse(BaseModel):
    """Result of installing an ASR model."""

    model: str
    path: str
    installed: bool = True


class AsrSetupProgressResponse(BaseModel):
    """Live progress of the in-flight (or most recent) ``POST /asr/setup``.

    Polled by the settings UI while its setup request is still in flight — the
    awaited POST cannot stream its own progress, and the model download is long
    enough (~141MB) that a bare spinner is not an acceptable answer.
    """

    state: AsrSetupState
    model: str
    downloaded_bytes: int = Field(alias="downloadedBytes")
    total_bytes: int | None = Field(default=None, alias="totalBytes")
    error: str | None = None

    model_config = {"populate_by_name": True}

    @classmethod
    def of(cls, progress: AsrSetupProgress) -> AsrSetupProgressResponse:
        """Project a tracker snapshot onto the wire model."""
        return cls(
            state=progress.state,
            model=progress.model,
            downloaded_bytes=progress.downloaded_bytes,
            total_bytes=progress.total_bytes,
            error=progress.error,
        )


class TranscribeRequest(AnalysisProjectSource):
    """Request body for ``POST /transcribe`` (plan H0.1).

    ``provider`` alone decides who transcribes. A TwelveLabs key changes nothing while it
    says ``whisper-cli``. ``project_id`` is needed only for TwelveLabs, to read the asset's
    video mapping from the project brain.
    """

    asset_id: str | None = Field(
        default=None, description="Asset to transcribe; omit for the first audio-bearing asset."
    )
    provider: Literal["whisper-cli", "twelvelabs"] = Field(
        default="whisper-cli",
        description=(
            "Explicit engine-owned ASR provider. Never silently falls back across providers."
        ),
    )
    model: str = Field(default=DEFAULT_ASR_MODEL, description="ASR model to use.")
    use_cache: bool = Field(
        default=True, description="Reuse a prior content-hash-cached transcription when available."
    )
    project_id: str | None = Field(
        default=None,
        alias="projectId",
        description="Project whose brain holds the TwelveLabs mapping (TwelveLabs backend only).",
    )
    twelve_labs_key: str | None = Field(
        default=None,
        alias="twelveLabsKey",
        description="Key for the `twelvelabs` provider. Falls back to TWELVELABS_API_KEY. "
        "Never logged.",
    )

    model_config = {"populate_by_name": True}


class TranscribeResponse(BaseModel):
    """Word-level transcript produced for an asset (camelCase aliases)."""

    asset_id: str = Field(alias="assetId")
    words: list[dict[str, Any]]

    model_config = {"populate_by_name": True}


# --- App factory -------------------------------------------------------------


def create_app(
    settings: Settings | None = None,
    *,
    render_queue: RenderQueue | None = None,
    asr_setup: AsrSetupTracker | None = None,
    slice_work: SliceWork | None = None,
) -> FastAPI:
    """Construct the FastAPI application.

    :param settings: Engine settings; defaults to :func:`get_settings`.
    :param render_queue: Async render queue backing ``/render``; defaults to a
        real :class:`RenderQueue` (subprocess executor). Tests inject a queue
        built with a fake executor for deterministic, fast job transitions —
        see ``render/queue.py`` and ``test_render_queue.py`` for that pattern.
    :param asr_setup: Single-slot tracker backing the ``/asr/setup`` routes.
        Scoped to the app (not a module global) so each process/TestClient gets
        its own; tests inject one built with a fake downloader.
    :param slice_work: Registry of the long steps a ``/brain/visual/index`` slice starts
        and a later slice collects (tier-0 decodes, TwelveLabs uploads). Scoped to the
        app for the same reason as ``asr_setup``; tests inject one whose work runs on
        demand, so a "still running" slice needs no sleep.
    :returns: A configured :class:`fastapi.FastAPI` instance.
    """
    settings = settings or get_settings()
    configure_logging()
    render_queue = render_queue or RenderQueue(
        default_timeout=float(settings.render_timeout_seconds)
    )
    asr_setup = asr_setup or AsrSetupTracker()
    slice_work = slice_work or SliceWork()

    # Which project brains have had their non-terminal jobs swept this process
    # lifetime (plan B5.1). Scoped to this app instance so a fresh process
    # (a real sidecar restart, or a new TestClient) sweeps again — that is
    # exactly the "restart re-lists interrupted jobs" contract. Populated lazily
    # on first job-touch of a project rather than by scanning every brain on
    # boot (brains are per-project and the derived dir may hold many).
    _swept_brain_jobs: set[str] = set()
    # Routes run in the threadpool (ADR 0117), so two requests can reach the
    # check-then-add in `sweep_interrupted_jobs_once` at once — without a lock
    # both would sweep and double-log, breaking the "idempotent per process"
    # contract its docstring promises. Same pattern as `_embedder_lock` below.
    _swept_brain_jobs_lock = threading.Lock()

    # Per-project locks for `/brain/visual/index`, which reads → processes →
    # writes a job's cursor across three separate `open_brain` sessions (plan
    # MI4.1's paced-slice pattern). Now that routes run in the threadpool, two
    # concurrent slices for the SAME project could otherwise both read the
    # same starting cursor, both process the same assets, and have the second
    # write clobber the first's advance with a stale base. Keyed by project
    # id — not a single lock — so unrelated projects still index in parallel;
    # created lazily and never removed, bounded by the distinct projects this
    # process touches.
    _visual_index_locks: dict[str, threading.Lock] = {}
    _visual_index_locks_guard = threading.Lock()

    # One temporal-evidence batch at a time, process-wide. Unlike the per-project
    # index locks above, this is deliberately NOT keyed: the resource it protects is
    # the machine's memory, which unrelated projects contend for just as much as
    # related ones. See the route for the measurements behind it.
    _temporal_evidence_gate = asyncio.Semaphore(1)

    # The same bargain for `/asset-media`, which had none: a derivation is a probe, a
    # full waveform decode, five thumbnail extractions and a proxy transcode of the
    # ORIGINAL source. Not keyed by project for the same reason — the contended
    # resource is the machine, not the project. See the route.
    _asset_media_gate = asyncio.Semaphore(settings.asset_media_concurrency)

    def _render_queue_busy() -> str | None:
        """The label for an export in flight, or ``None`` when the queue is idle.

        The governor cannot bracket an export with a context manager the way it brackets
        a preview or a frame grab: ``/render`` returns the moment the job is QUEUED and
        the work happens on a queue worker thread, outliving the request by minutes. So
        the queue is asked instead. Terminal tasks are retained for polling, hence the
        explicit non-terminal filter rather than "any task exists".
        """
        for task in render_queue.list():
            if task.status in (JobStatus.QUEUED, JobStatus.RUNNING):
                return "an export"
        return None

    # The one resource governor for background footage indexing (plan VU8 §8.3). It hooks
    # exactly the four foreground surfaces named there — export, preview, frame grab and
    # the temporal-evidence batch — and its rules live in `brain/governor.py`, not here.
    index_governor = IndexGovernor(external_busy=_render_queue_busy)
    # The governor's tier-0 CPU bound is the MEASURED pass's pool size
    # (`tier_workers("measured")`, see the built-in route). Tier 0's decodes now run on
    # `SliceWork` threads that outlive the pool worker that started them (a long source
    # spans several slices), so a worker that moves on from a still-decoding asset could
    # start another ffmpeg beside it and the pool would no longer bound the decodes. This
    # gate restores exactly that bound, for that pass only, and is sized to the pass's
    # own pool ceiling so it never binds tighter than the pool did.
    #
    # Deliberately NOT applied to the deep pass or the TwelveLabs path. There, tier 0
    # sits in front of a provider call in the same worker (tier 1/2, the upload), and
    # those pools are sized for overlapping network waits. A global gate made every
    # tier-0 decode there queue on the CPU bound, and each provider call queued behind
    # its asset's decode: on a few-core runner the embeds went strictly serial.
    _measured_pass_decode_gate = threading.BoundedSemaphore(
        min(index_governor.tier_workers("measured"), settings.visual_index_concurrency)
    )
    # Concurrent Pegasus maps. A map used to be fetched inside its request, one asset after
    # another; each asset's map now runs as its own `SliceWork` unit, and a project of
    # eleven unmapped assets would otherwise send eleven `/analyze` calls at once to a
    # rate-limited endpoint. Sized by the configured concurrency of hosted understanding
    # work, the bound an index slice already puts on TwelveLabs uploads and polls.
    _pegasus_map_gate = threading.BoundedSemaphore(settings.visual_index_concurrency)
    _source_facts_gate = threading.BoundedSemaphore(SOURCE_FACTS_READ_DECODES)
    # P5.4: identical requests that arrive while one is already running share its answer
    # instead of spawning their own ffmpeg. Keyed on the request's inputs; nothing cached.
    # A long proxy outlives the request that started it, on a lease (see the route).
    _asset_media_flight: AsyncLeasedFlight[AssetMediaResponse] = AsyncLeasedFlight(
        ASSET_MEDIA_LEASE_SECONDS
    )
    _analysis_flight: SingleFlight[Any] = SingleFlight()

    def _visual_index_lock(project_id: str) -> threading.Lock:
        with _visual_index_locks_guard:
            lock = _visual_index_locks.get(project_id)
            if lock is None:
                lock = threading.Lock()
                _visual_index_locks[project_id] = lock
            return lock

    @asynccontextmanager
    async def lifespan(_app: FastAPI):  # type: ignore[no-untyped-def]
        """Stop the queue's worker threads when the sidecar process shuts down."""
        yield
        # A transcode is minutes of work the exit would otherwise sit behind.
        _asset_media_flight.close()
        render_queue.shutdown(wait=False)  # pragma: no cover - exercised via process exit

    app = FastAPI(
        title="FramePilot Engine",
        version=__version__,
        summary="Local render/validation/inspection sidecar for the FramePilot desktop app.",
        lifespan=lifespan,
    )

    # The desktop renderer calls this sidecar with the browser's fetch(), which
    # is cross-origin (renderer origin is the Vite dev server or "null" for a
    # packaged file:// load; this service is its own http://127.0.0.1 origin).
    # A JSON POST triggers a CORS preflight; without this middleware Starlette
    # has no OPTIONS route registered and answers 405, which is what surfaced
    # to users as "Method Not Allowed" clicking "Set up" in Settings.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_allowed_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def _log_requests(request: Request, call_next):  # type: ignore[no-untyped-def]
        """Log every HTTP action the engine handles: method, path, status, duration.

        This is the engine-wide "log all actions" surface — one line in, one line out
        per request, so the desktop app's sidecar calls (render/analyze/inspect) are
        always visible in the engine console when debugging.
        """
        start = time.monotonic()
        # The desktop app polls /health every 5s for the whole time it is open. At INFO
        # that is three lines every five seconds (in, out, and uvicorn's own access line)
        # forever, which buries the render/analyze/transcribe calls this log exists to
        # show — an idle hour of logs is ~2000 heartbeat lines and nothing else. A
        # liveness probe is only worth a line when it says something: a SUCCEEDING probe
        # goes to DEBUG, while a failing or slow one stays at INFO below, because "health
        # started returning 503" is exactly the signal someone reads these logs for.
        probe = request.url.path == "/health"
        (_log.debug if probe else _log.info)("ACT → %s %s", request.method, request.url.path)
        try:
            response = await call_next(request)
        except Exception:  # pragma: no cover - re-raised after logging
            _log.exception("ERR ✗ %s %s raised", request.method, request.url.path)
            raise
        elapsed_ms = (time.monotonic() - start) * 1000
        quiet = probe and response.status_code == status.HTTP_200_OK
        (_log.debug if quiet else _log.info)(
            "ACT ← %s %s → %s (%.0f ms)",
            request.method,
            request.url.path,
            response.status_code,
            elapsed_ms,
        )
        return response

    @app.exception_handler(Exception)
    def _unhandled_route_error(request: Request, exc: Exception) -> Response:
        """Answer an unexpected route failure with something the caller can act on.

        WHY THIS EXISTS. Without it FastAPI answers every unhandled exception with the
        literal body ``Internal Server Error``, and the cause survives only in this
        process's stderr. That body is what the AI SDK puts in front of the model
        (``sidecar-executor.ts`` surfaces the response text verbatim), so a run whose
        engine call failed was told nothing about why and could do nothing but call
        again. Measured in ``framepilot.runs.jsonl``: **132 of 388 ``get_frame`` calls
        failed, 100 of them with exactly that bare sentence** — the agent's only way to
        LOOK at its own edit, failing a third of the time with no diagnosis for the model
        or for us. Every route in this file was equally silent; ``get_frame`` is simply
        the one called most.

        What goes back is the exception's type and message — the actionable part, and the
        part an engine author writes deliberately (``FileNotFoundError``, an ffmpeg
        stderr tail, an unsupported codec). What does NOT go back is the traceback, and
        absolute paths are reduced to their final component: the response is read by a
        model and echoed into a chat transcript, and neither needs this machine's
        directory layout. The full traceback is logged against ``errorId`` so a developer
        can still find it.

        ``HTTPException`` and request-validation failures are deliberately untouched —
        they are answered by FastAPI's own handlers, which is where every deliberate
        4xx in this file already goes.

        Declared ``def``, not ``async def``, for the reason
        ``test_no_route_blocks_the_event_loop`` states: rendering a traceback is real work
        and belongs in the threadpool, where Starlette runs a sync exception handler.
        """
        error_id = uuid4().hex[:12]
        _log.exception(
            "ERR ✗ unhandled %s %s [%s]",
            request.method,
            request.url.path,
            error_id,
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "detail": describe_engine_failure(exc),
                "errorId": error_id,
            },
        )

    def sandbox(candidate: str) -> Path:
        """Resolve a caller-supplied path inside the configured sandbox root.

        Security boundary for the sidecar (PRD §18.1): every route that accepts a
        filesystem path MUST route it through here BEFORE any disk access, so a
        local process cannot probe or render arbitrary files (e.g. ``/etc/passwd``
        or ``../../`` traversal) via the IPC surface.

        WHY the ``projects_root is None`` branch fails closed: ``Settings.projects_root``
        is sourced from the optional ``FRAMEPILOT_PROJECTS_ROOT`` env var and
        defaults to ``None`` (see ``config.py``). The packaged desktop shell
        always sets it. Without a root there is no sandbox boundary to enforce,
        so accepting caller-supplied paths would let any local process probe or
        render arbitrary files through the IPC surface — the exact path-injection
        class PRD §18.1 forbids. We therefore refuse the request with 503
        (a server-side misconfiguration, not a bad client request) and log an
        error so the missing configuration is observable. When a root IS
        configured, containment is strict.

        :raises HTTPException: 400 if the path escapes a configured
            ``projects_root``; 503 if no ``projects_root`` is configured.
        """
        root = settings.projects_root
        if root is None:
            _log.error(
                "projects_root is not configured; refusing path %r because sandbox "
                "containment cannot be enforced. Set FRAMEPILOT_PROJECTS_ROOT.",
                candidate,
            )
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "projects_root is not configured; path-based operations are unavailable. "
                "Set FRAMEPILOT_PROJECTS_ROOT.",
            )
        try:
            return resolve_within(root, candidate)
        except PathTraversalError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    def sandbox_media(candidate: str) -> Path:
        """:func:`sandbox` for a route that only READS a clip's bytes (ADR 0201).

        Also admits a clip linked in place — a symlink in the project's media folder
        pointing at the user's original — via :func:`resolve_media_within`. Never use
        it for a path the engine writes to: a write through the link would land on
        the user's footage.
        """
        root = settings.projects_root
        if root is None:
            return sandbox(candidate)  # refuses with sandbox()'s 503
        try:
            return resolve_media_within(root, candidate)
        except PathTraversalError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    def derive_thumbnails(
        input_path: Path, kind: str, duration: float | None, count: int, *, timeout: float
    ) -> list[str] | None:
        """Derive project-relative thumbnail paths for an imported asset (plan Phase 8).

        Thumbnails are *derived preview data*, written UNDER ``projects_root`` so the
        render-vs-preview boundary (PRD §9.2) holds: the renderer never re-derives
        them. Output lives in a deterministic per-source directory keyed by a stable
        hash of the source path relative to the root, so re-importing the same file is
        idempotent (no timestamps/randomness). Returns POSIX paths relative to the
        project root, or ``None`` when generation is skipped or fails — peaks/duration
        /kind still return so import never blocks on thumbnails.

        ``timeout`` bounds every ffmpeg/ffprobe subprocess this triggers (the
        duration probe and each frame extraction) so a crafted/looping source
        cannot hang derivation; on timeout the FFmpegError degrades to ``None``.
        """
        root = settings.projects_root
        if root is None:
            # Unsandboxed dev/CLI mode: no contained location to write under, so we
            # cannot return project-relative paths. Degrade rather than crash.
            _log.warning(
                "projects_root is not configured; skipping thumbnail derivation for %r.",
                str(input_path),
            )
            return None

        resolved_root = root.resolve()

        if kind == "image":
            # An image is its own single-frame preview; no ffmpeg work needed.
            return [input_path.relative_to(resolved_root).as_posix()]

        if kind != "video" or not duration or count <= 0:
            # Audio, durationless video, or thumbnails disabled.
            return None

        # Stable, collision-resistant dir name from the in-sandbox relative path.
        rel_source = input_path.relative_to(resolved_root).as_posix()
        digest = hashlib.sha1(rel_source.encode("utf-8")).hexdigest()[:12]
        try:
            out_dir = resolve_within(
                resolved_root, str(Path(".framepilot-derived") / digest / "thumbs")
            )
        except PathTraversalError as exc:  # pragma: no cover - digest is always safe
            _log.warning("Thumbnail output dir escaped sandbox; skipping: %s", exc)
            return None

        try:
            out_dir.mkdir(parents=True, exist_ok=True)
            thumb_paths = generate_thumbnails(input_path, out_dir, count=count, timeout=timeout)
        except (FFmpegError, OSError) as exc:
            _log.warning("Thumbnail derivation failed for %r; continuing: %s", rel_source, exc)
            return None

        return [p.relative_to(resolved_root).as_posix() for p in thumb_paths]

    def derive_proxy_path(
        input_path: Path,
        kind: str,
        duration: float | None,
        *,
        video: StreamInfo | None,
        on_progress: Callable[[float], None],
        cancelled: threading.Event,
    ) -> str | None:
        """Derive (or reuse) a low-res preview proxy for a video asset (H3).

        The proxy lives beside the other derived data
        (``.framepilot-derived/<digest>/proxy.mp4``) so re-importing the same
        source reuses the existing transcode instead of paying it again. The
        digest is salted with ``PROXY_ENCODE_VERSION`` (preview WebCodecs
        compositor plan, P-1) so bumping the encode settings in
        :func:`generate_proxy` lands every source at a fresh, unwritten path
        instead of silently reusing a stale transcode under the old settings.
        Sources longer than ``settings.proxy_max_duration_seconds`` (4 h) are
        skipped. The desktop bin asks for this AFTER the card is in (ADR 0201), so
        a long transcode delays only the proxy, never the import. Any failure
        degrades to ``None`` — the preview then plays the original. A cancelled
        transcode raises instead: nobody is waiting for an answer.

        :param video: The probed video stream, which picks the decoder.
        :param on_progress: Called with the fraction transcoded, 0..1.
        :param cancelled: Once set, the transcode stops.
        """
        root = settings.projects_root
        if root is None:
            _log.warning(
                "projects_root is not configured; skipping proxy derivation for %r.",
                str(input_path),
            )
            return None
        if kind != "video" or not duration:
            return None
        if duration > settings.proxy_max_duration_seconds:
            _log.warning(
                "Source %r is %.0fs (> %ss cap); skipping proxy derivation.",
                str(input_path),
                duration,
                settings.proxy_max_duration_seconds,
            )
            return None

        resolved_root = root.resolve()
        rel_source = input_path.relative_to(resolved_root).as_posix()
        digest = hashlib.sha1(f"{rel_source}|{PROXY_ENCODE_VERSION}".encode()).hexdigest()[:12]
        try:
            output = resolve_within(
                resolved_root, str(Path(".framepilot-derived") / digest / "proxy.mp4")
            )
        except PathTraversalError as exc:  # pragma: no cover - digest is always safe
            _log.warning("Proxy output path escaped sandbox; skipping: %s", exc)
            return None

        rel_output = output.relative_to(resolved_root).as_posix()
        if output.exists():
            return rel_output  # idempotent reuse — same source, same proxy
        try:
            # Scaled with the source: a fixed 300 s killed every long 4K transcode half way.
            timeout = max(
                float(settings.proxy_timeout_seconds),
                duration * PROXY_TIMEOUT_PER_SOURCE_SECOND,
            )
            generate_proxy(
                input_path,
                output,
                video=video,
                timeout=timeout,
                on_progress=lambda seconds: on_progress(min(1.0, seconds / duration)),
                cancelled=cancelled,
            )
        except FFmpegCancelledError:
            _log.info("ACT proxy stopped, no longer wanted: %r", rel_source)
            raise
        except (FFmpegError, OSError) as exc:
            _log.warning("Proxy derivation failed for %r; continuing: %s", rel_source, exc)
            return None
        return rel_output

    def record_asset_in_brain(
        input_path: Path, project_id: str | None, asset_id: str | None, info: MediaInfo
    ) -> bool:
        """Persist an imported asset's probe into the project brain (plan B0.4).

        Honest degradation (B0.5): a missing sandbox root, missing ids, or any
        brain failure logs a warning and returns False — the import result the
        renderer depends on is NEVER blocked by the brain, which is a derived
        cache, not truth.
        """
        root = settings.projects_root
        if root is None or project_id is None or asset_id is None:
            return False
        try:
            resolved_root = root.resolve()
            content_sha256 = _sha256_file(input_path)
            with open_brain(resolved_root, project_id) as store:
                store.upsert_asset(
                    asset_id,
                    path=input_path.relative_to(resolved_root).as_posix(),
                    content_sha256=content_sha256,
                    probe=info.model_dump(mode="json"),
                )
                export_asset_sidecar(store, brain_dir_for(resolved_root, project_id), asset_id)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError, ValueError) as exc:
            _log.warning(
                "Brain write failed for asset %r in project %r; import continues: %s",
                asset_id,
                project_id,
                exc,
            )
            return False
        _log.info(
            "ACT brain record: project=%s asset=%s sha=%s",
            project_id,
            asset_id,
            content_sha256[:12],
        )
        return True

    @app.get("/brain/status", response_model=BrainStatus)
    def brain_status_route(projectId: str) -> BrainStatus:
        """Report a project brain's existence/schema/FTS5/counts (plan B0.4).

        Never creates the database and never fails: every unusable state comes
        back as ``available=False`` with a reason (honest-unavailable, B0.5).
        """
        return brain_status(settings.projects_root, projectId)

    @app.post("/brain/rebuild", response_model=BrainRebuildResponse)
    def brain_rebuild_route(req: BrainRebuildRequest) -> BrainRebuildResponse:
        """Drop a project's brain.sqlite and re-derive it from its JSON sidecars.

        Safe because the brain is a derived cache (invariant 1): rebuilding
        loses nothing canonical. FTS/project-derived rows are re-ingested on
        the next save or search (B2.1).
        """
        root = settings.projects_root
        if root is None:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "The project brain requires a configured sandbox root "
                "(set FRAMEPILOT_PROJECTS_ROOT).",
            )
        try:
            brain_dir = brain_dir_for(root, req.project_id)
        except PathTraversalError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        db_path = brain_dir / BRAIN_FILENAME
        # The WAL journal files must go with the database or SQLite replays them.
        for suffix in ("", "-wal", "-shm"):
            Path(str(db_path) + suffix).unlink(missing_ok=True)
        try:
            with open_brain(root, req.project_id) as store:
                imported = import_sidecars(store, brain_dir)
                rebuilt_status = store.status()
        except (BrainError, BrainSchemaError) as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        _log.info("ACT brain rebuild: project=%s imported=%d sidecars", req.project_id, imported)
        return BrainRebuildResponse(imported=imported, status=rebuilt_status)

    def load_project_document(project_path: str | None, project: dict[str, Any] | None) -> Project:
        """Load a project document from a saved path OR an inline payload.

        Same validation contract as ``resolve_asset_media`` (saved → sandboxed
        ``ProjectFile.load``; inline → envelope-stripped ``model_validate``),
        shared by the brain index/search routes, which need the whole document
        (transcript + markers) rather than one asset's media.

        :raises HTTPException: 400 on load/validation failure.
        """
        if project_path is not None:
            return _load_project(sandbox(project_path))
        payload = {k: v for k, v in (project or {}).items() if k != "schemaVersion"}
        try:
            return Project.model_validate(payload)
        except PydanticValidationError as exc:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, f"Invalid inline project: {exc}"
            ) from exc

    def reindex_project_fts(store: BrainStore, project: Project) -> tuple[int, int]:
        """Rebuild both FTS tables from one canonical project document (B2.1).

        :returns: ``(utterances, markers)`` counts actually indexed.
        """
        utterances = segment_utterances(list(project.transcript))
        store.reindex_transcript(utterances)
        store.reindex_markers(list(project.markers))
        return len(utterances), len(project.markers)

    # Loading an ONNX model is not free; resolve once per process and reuse.
    # A list, not a bare variable, so the closure can write without `nonlocal`
    # gymnastics across the nested route functions.
    _embedder_cache: list[EmbedderResolution] = []
    # Routes run in the threadpool (see `create_app`), so two requests can reach
    # the gate at once. Without the lock both would load the model.
    _embedder_lock = threading.Lock()

    def embedder_resolution() -> EmbedderResolution:
        """The process-wide embedder capability gate result (plan B3.1)."""
        with _embedder_lock:
            if not _embedder_cache:
                _embedder_cache.append(resolve_embedder(settings.embeddings_model_dir))
            return _embedder_cache[0]

    def reindex_project_embeddings(store: BrainStore, project: Project) -> tuple[int, str | None]:
        """Rebuild the embeddings for one project document (plan B3.2/MI3.2).

        Embeds the transcript's utterances, each brain-known asset's bin-summary digest,
        and every INFORMATIVE indexed visual caption, in one batch. Honest degradation:
        with no embedder the rows are left untouched and the reason is reported, never a
        fabricated count.

        Captions matter here specifically for ``find_similar`` (R4.4): a keyless,
        pack-only brain (the local ``framepilot.visual-describe`` pack, no hosted key, no
        image-vector search per ADR 0064) can answer "moments like X" about its footage
        ONLY through this text-embedded caption channel — there is no other route from a
        visual fact into this function's space. ``replace_embeddings`` swaps ALL rows for
        the model, so this MUST run captions alongside utterances/digests every time: a
        caller that reindexed without them (as this used to, and as ``/brain/similar``
        calls on every turn because the agent loop always posts its live working copy)
        was silently deleting the caption rows a visual-index pass had just written,
        making a pack-only brain's footage unfindable again within one turn of being
        indexed. ``is_informative_caption`` keeps a placeholder/invented caption
        (R4.1) out of this recall space exactly as it already keeps one out of
        ``search_visual``'s caption FTS lane.

        :returns: ``(rows_written, unavailable_reason)``.
        """
        resolution = embedder_resolution()
        if resolution.embedder is None:
            return 0, resolution.reason
        utterances = segment_utterances(list(project.transcript))
        digests = [
            AssetDigest(
                asset_id=asset.id,
                path=asset.path,
                text=asset_section(asset, store.list_analysis(asset.id)),
            )
            for asset in store.list_assets()
        ]
        captions = [
            caption
            for caption in store.list_visual_captions()
            if is_informative_caption(caption.text)
        ]
        rows = build_embedding_rows(resolution.embedder, utterances, digests, captions)
        return store.replace_embeddings(resolution.embedder.model_id, rows), None

    @app.post("/brain/index", response_model=BrainIndexResponse)
    def brain_index_route(req: BrainIndexRequest) -> BrainIndexResponse:
        """Rebuild a project brain's FTS tables from the canonical document (B2.1).

        Called on project save (desktop shell) and implicitly by
        ``POST /brain/search`` when a project source rides along. Honest-
        unavailable: no sandbox root, no FTS5, or an unusable brain reports
        ``available=False`` with the reason — never a fabricated success.
        """
        project = load_project_document(req.project_path, req.project)
        root = settings.projects_root
        if root is None:
            return BrainIndexResponse(
                available=False,
                reason="projects_root is not configured (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        try:
            with open_brain(root.resolve(), req.project_id) as store:
                if not store.fts_available:
                    return BrainIndexResponse(
                        available=False,
                        reason="This runtime's SQLite build lacks FTS5; search is unavailable.",
                    )
                utterances, markers = reindex_project_fts(store, project)
                embedded, embeddings_reason = reindex_project_embeddings(store, project)
        except (BrainError, BrainSchemaError, PathTraversalError) as exc:
            return BrainIndexResponse(available=False, reason=str(exc))
        _log.info(
            "ACT brain index: project=%s utterances=%d markers=%d embedded=%d",
            req.project_id,
            utterances,
            markers,
            embedded,
        )
        return BrainIndexResponse(
            available=True,
            utterances=utterances,
            markers=markers,
            embedded=embedded,
            embeddings_reason=embeddings_reason,
        )

    @app.post("/brain/search", response_model=BrainSearchResponse)
    def brain_search_route(req: BrainSearchRequest) -> BrainSearchResponse:
        """Full-text search over transcript, markers, and asset names (B2.2).

        When the request carries a project source (the agent loop always posts
        its live working copy), the FTS index is rebuilt from it first so hits
        are never stale. Hits are merged best-score-first: bm25-ranked
        transcript/marker matches, then asset-name substring matches (0.0).
        Without FTS5 the FTS-backed hit types honestly degrade to asset-name
        matches only, with the reason reported.
        """
        root = settings.projects_root
        if root is None:
            return BrainSearchResponse(
                available=False,
                reason="projects_root is not configured (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)
        project_id = req.project_id or (project_doc.id if project_doc is not None else None)
        if project_id is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "projectId is required when no project source is supplied.",
            )
        try:
            with open_brain(root.resolve(), project_id) as store:
                reason: str | None = None
                if not store.fts_available:
                    reason = (
                        "This runtime's SQLite build lacks FTS5; transcript/marker "
                        "search degraded to asset-name matches only."
                    )
                elif project_doc is not None:
                    reindex_project_fts(store, project_doc)
                hits = [
                    *store.search_transcript(req.query, limit=req.limit),
                    *store.search_markers(req.query, limit=req.limit),
                    *store.search_assets(req.query, limit=req.limit),
                ]
        except (BrainError, BrainSchemaError, PathTraversalError) as exc:
            return BrainSearchResponse(available=False, reason=str(exc))
        # Best score first; deterministic tie-break by type, position, then id.
        hits.sort(key=lambda h: (-h.score, h.type, h.start or 0.0, h.asset_id or h.marker_id or ""))
        hits = hits[: req.limit]
        _log.info("ACT brain search: project=%s query=%r hits=%d", project_id, req.query, len(hits))
        return BrainSearchResponse(available=True, reason=reason, hits=hits)

    @app.post("/brain/similar", response_model=BrainSimilarResponse)
    def brain_similar_route(req: BrainSimilarRequest) -> BrainSimilarResponse:
        """Semantic similarity search, blended with keyword matches (plan B3.3).

        With an embeddings model: cosine-rank the stored utterance/asset
        vectors against the query and merge with the FTS keyword hits
        (agreement outranks either signal alone — see ``brain.similar``).
        Without one: honest ``mode='keyword'`` degrade to exactly what
        ``/brain/search`` would return, with the reason.
        """
        root = settings.projects_root
        if root is None:
            return BrainSimilarResponse(
                available=False,
                reason="projects_root is not configured (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)
        project_id = req.project_id or (project_doc.id if project_doc is not None else None)
        if project_id is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "projectId is required when no project source is supplied.",
            )
        resolution = embedder_resolution()
        try:
            with open_brain(root.resolve(), project_id) as store:
                if project_doc is not None and store.fts_available:
                    reindex_project_fts(store, project_doc)
                if project_doc is not None and resolution.embedder is not None:
                    reindex_project_embeddings(store, project_doc)
                keyword = [
                    *store.search_transcript(req.query, limit=req.limit),
                    *store.search_markers(req.query, limit=req.limit),
                    *store.search_assets(req.query, limit=req.limit),
                ]
                if resolution.embedder is None:
                    keyword.sort(
                        key=lambda h: (
                            -h.score,
                            h.type,
                            h.start or 0.0,
                            h.asset_id or h.marker_id or "",
                        )
                    )
                    return BrainSimilarResponse(
                        available=True,
                        mode=SimilarSearchMode.KEYWORD,
                        reason=resolution.reason,
                        hits=keyword[: req.limit],
                    )
                rows = store.list_embeddings(resolution.embedder.model_id)
                semantic = semantic_hits(resolution.embedder, req.query, rows, limit=req.limit)
        except (BrainError, BrainSchemaError, PathTraversalError) as exc:
            return BrainSimilarResponse(available=False, reason=str(exc))
        hits = blend_hits(semantic, keyword, limit=req.limit)
        _log.info(
            "ACT brain similar: project=%s query=%r semantic=%d keyword=%d hits=%d",
            project_id,
            req.query,
            len(semantic),
            len(keyword),
            len(hits),
        )
        return BrainSimilarResponse(available=True, mode=SimilarSearchMode.BLENDED, hits=hits)

    # -- visual index (plan MI4.1/MI4.3) ------------------------------------------

    def _asset_is_visual(asset: AssetRow) -> bool:
        """Whether a brain asset has video frames to sample (video or still image).

        Classified from the stored ffprobe result; an asset with no probe (or an
        audio-only one) is not part of the visual worklist. Neither is a sticker: it
        is an element laid over footage, not footage (plan/elements EL6a.6).
        """
        if asset.probe is None or is_element_asset_id(asset.id):
            return False
        try:
            return MediaInfo.model_validate(asset.probe).has_video
        except PydanticValidationError:  # pragma: no cover - probe is engine-written
            return False

    def _asset_is_still_image(asset: AssetRow) -> bool:
        """Whether a brain asset is a single still photo rather than moving footage.

        WHY this is a routing decision and not a cosmetic one: TwelveLabs' index is
        a *video/audio* index. A still uploads fine (``POST /assets`` accepts
        images, for entity search) but cannot be attached to a Marengo index, so
        the attach/poll step answers ``404 resource_not_exists`` — observed on a
        real 61-photo project, where it froze preparation at cursor 0 forever. The
        built-in sample->embed path already understands stills
        (``sample_asset(is_image=True)``), so stills are routed there instead.
        """
        if asset.probe is None:
            return False
        try:
            return MediaInfo.model_validate(asset.probe).is_image
        except PydanticValidationError:  # pragma: no cover - probe is engine-written
            return False

    def _audio_only_media(asset: AssetRow, media_path: Path, timeout: float) -> MediaInfo | None:
        """The asset's probe when it is sound without moving picture, else ``None``.

        TwelveLabs refuses to attach such an upload to an index (``404
        resource_not_exists``, for every audio container), so it is uploaded under a
        black picture instead (:func:`wrap_audio_in_video`). An audio file's embedded
        cover art is a video stream to ffprobe, but not footage: ffprobe reports the
        attached picture's 90 kHz timebase as its frame rate, which no real footage
        approaches, so a stream at or above :data:`_ATTACHED_PICTURE_MIN_FPS` (or with
        no rate at all) does not count as picture.
        """
        try:
            info = (
                MediaInfo.model_validate(asset.probe)
                if asset.probe is not None
                else inspect_media(media_path, timeout=timeout)
            )
        except (PydanticValidationError, FFmpegError, FileNotFoundError):
            return None
        moving_picture = any(
            stream.fps is not None and stream.fps < _ATTACHED_PICTURE_MIN_FPS
            for stream in info.video_streams
        )
        return info if info.has_audio and not moving_picture else None

    def _scene_cuts_for(
        store: BrainStore,
        asset_id: str,
        media_path: Path,
        content_hash: str,
        timeout: float,
        *,
        budget: float,
    ) -> list[float] | Pending:
        """Scene-cut times for an asset, reusing the cached analysis when present.

        Keyed by the same ``analysis_params_hash`` the ``/analyze`` scenes pass
        uses, so an already-analysed asset never re-runs ffmpeg; a fresh detect
        is cached back so a later analysis pass hits the same row.

        :param timeout: The whole-file bound for the detection decode.
        :param budget: Seconds this slice may wait for a detection it has to run.
        """
        params_hash = analysis_params_hash(
            AnalysisKind.SCENES,
            analyzer_effective_params(AnalysisKind.SCENES),
            content_sha256=content_hash,
        )
        cached = store.get_analysis(asset_id, kind=AnalysisKind.SCENES, params_hash=params_hash)
        if cached is not None:
            return [float(c["time"]) for c in cached.result.get("cuts", [])]
        cuts = slice_work.run(
            ("tier1-scenes", str(media_path), content_hash, params_hash),
            lambda: detect_scenes(media_path, timeout=timeout),
            budget=budget,
        )
        if isinstance(cuts, Pending):
            return cuts
        store.record_analysis(
            asset_id,
            kind=AnalysisKind.SCENES,
            depth=AnalysisDepth.STANDARD,
            params_hash=params_hash,
            result={"cuts": [c.model_dump(mode="json") for c in cuts]},
            tool=f"scenes@v{ANALYZER_VERSIONS[AnalysisKind.SCENES]}",
        )
        return [c.time for c in cuts]

    def _index_one_asset(
        store: BrainStore,
        vstore: VisualVectorStore,
        embedder: VisualEmbedClient,
        asset_id: str,
        resolved_root: Path,
        timeout: float,
    ) -> VisualIndexItem | Pending:
        """Sample → embed → store one asset's NEW spans (plan MI4.1).

        Embedding ONLY. Tier 2 used to ride on this pass — the same keyframes were sent to
        a vision provider for a prose caption — which is why a machine with a local tier-1
        pack described nothing at all: it never reached this function. Descriptions are now
        a tier of the shot LEDGER (``_describe_tier2``), keyed by shot rather than by
        sampler span, and produced by either the local pack or the hosted describer.

        Idempotent: spans already embedded for the asset's current bytes are
        skipped (resume), and a changed ``content_hash`` wipes the stale index
        first (re-index). Raises :class:`KeyRingExhaustedError` up to the route so
        a mid-batch key failure stops the slice without corrupting progress.

        Scene detection, sampling and embedding all scale with the media, so they run on
        :class:`SliceWork` threads and this call waits at most
        :data:`TIER1_SLICE_WAIT_SECONDS` for them together. The threads touch the file
        and the network only; every brain write stays here.

        :returns: The asset's item, or :data:`PENDING` while the work is still running
            (the caller keeps the cursor on the asset).
        """
        asset = store.get_asset(asset_id)
        if asset is None:
            return VisualIndexItem(asset_id=asset_id, ok=False, reason="asset not known to brain")
        try:
            media_path = resolve_media_within(resolved_root, asset.path)
        except PathTraversalError as exc:
            return VisualIndexItem(asset_id=asset_id, ok=False, reason=str(exc))
        info = (
            MediaInfo.model_validate(asset.probe)
            if asset.probe is not None
            else inspect_media(media_path, timeout=timeout)
        )
        if not info.has_video:
            return VisualIndexItem(asset_id=asset_id, ok=False, reason="asset has no video frames")
        is_image = info.is_image
        duration = info.duration_seconds or 0.0
        if not is_image and not duration:
            return VisualIndexItem(asset_id=asset_id, ok=False, reason="asset has no duration")
        content_hash = asset.content_sha256 or _sha256_file(media_path)

        # Re-index on a content change; otherwise resume-skip already-embedded spans.
        stored = store.list_visual_spans(asset_id, model=MODEL_ID)
        if any(s.content_hash != content_hash for s in stored):
            store.delete_visual_asset(asset_id)
            existing_keys: set[float] = set()
        else:
            existing_keys = store.existing_visual_span_keys(
                asset_id, content_hash, MODEL_ID, SAMPLER_VERSION
            )

        # A single undecodable frame (corrupt/unusual source, a seek ffmpeg can't
        # honour, an ffmpeg exit failure, …) must fail only THIS asset, not the
        # whole slice — otherwise one bad file in a project permanently blocks
        # indexing every other asset, since a re-run always hits the same asset
        # first (cursor order). Scene-cut detection (`detect_scenes`, invoked via
        # `_scene_cuts_for`) shares this failure mode, so it's covered by the
        # same try — both `FrameExtractionError` (ffmpeg exited 0 with no frame,
        # e.g. the still-image `-ss` decode quirk) and `FFmpegError` (a non-zero
        # exit, timeout, or missing binary — `media/ffmpeg.py`'s `run_bytes`)
        # are per-asset failures, never a reason to crash the request.
        deadline = time.monotonic() + TIER1_SLICE_WAIT_SECONDS
        try:
            scene_cuts = (
                []
                if is_image
                else _scene_cuts_for(
                    store,
                    asset_id,
                    media_path,
                    content_hash,
                    whole_file_timeout(duration, timeout),
                    budget=TIER1_SLICE_WAIT_SECONDS,
                )
            )
            if isinstance(scene_cuts, Pending):
                return scene_cuts
            cuts = scene_cuts

            def _sample_and_embed() -> tuple[list[VisualSpan], EmbedResult | None]:
                spans = sample_asset(
                    media_path,
                    duration_seconds=duration,
                    scene_cuts=cuts,
                    is_image=is_image,
                    timeout=timeout,
                )
                fresh = [s for s in spans if s.t0 not in existing_keys]
                if not fresh:
                    return [], None
                keyframes = [
                    extract_keyframe_jpeg(media_path, s.keyframe_t, timeout=timeout) for s in fresh
                ]
                return fresh, embedder.embed_passages(keyframes)

            embedded = slice_work.run(
                ("tier1-embed", asset_id, str(media_path), content_hash, SAMPLER_VERSION),
                _sample_and_embed,
                budget=deadline - time.monotonic(),
            )
        except (FrameExtractionError, FFmpegError) as exc:
            return VisualIndexItem(asset_id=asset_id, ok=False, reason=str(exc))
        if isinstance(embedded, Pending):
            return embedded
        todo, result = embedded
        if result is None:
            return VisualIndexItem(asset_id=asset_id, ok=True, indexed=0)
        if result.dim is None:  # pragma: no cover - non-empty input always sets dim
            return VisualIndexItem(asset_id=asset_id, ok=False, reason="embedder returned no dim")
        dim = result.dim
        store.upsert_visual_spans(
            [
                VisualSpanRow(
                    asset_id=asset_id,
                    model=MODEL_ID,
                    sampler_version=SAMPLER_VERSION,
                    t0=s.t0,
                    t1=s.t1,
                    scene_index=s.scene_index,
                    keyframe_t=s.keyframe_t,
                    phash=s.phash,
                    content_hash=content_hash,
                    frame_count=s.frame_count,
                )
                for s in todo
            ]
        )
        vstore.upsert(
            [
                VisualVectorRow(
                    asset_id=asset_id,
                    model=MODEL_ID,
                    sampler_version=SAMPLER_VERSION,
                    t0=s.t0,
                    dim=dim,
                    vector=vector,
                )
                for s, vector in zip(todo, result.vectors, strict=True)
            ]
        )
        return VisualIndexItem(asset_id=asset_id, ok=True, indexed=len(todo))

    @dataclass(frozen=True)
    class _TierOutcome:
        """What one ledger tier did to one asset.

        Distinct states, because they are genuinely different facts and collapsing them
        is the defect ADR 0175 exists to fix: ``ok`` ran, ``skipped`` could not run (no
        key, no pack, not asked for), ``failed`` tried and could not finish. Only
        ``failed`` is an error; a skipped tier is coverage the agent is allowed to read.
        ``pending`` is the fourth: the work is running and this slice will not wait for
        it (always with ``complete`` False). Neither an error nor coverage.
        """

        state: Literal["ok", "skipped", "failed", "pending"]
        reason: str | None = None
        shots: int = 0
        #: False when the tier has work still to do that this slice must not wait for. No
        #: index slice may hold its HTTP request open for as long as the MEDIA takes — the
        #: host abandons a request at 300 s — so each long step gets a budget instead:
        #:
        #: - tier 2 when its per-asset budget expires (a VLM call is seconds, and an asset
        #:   with sixty shots would otherwise take minutes);
        #: - tier 0, as ``pending``, while its whole-file decodes are still running past
        #:   :data:`TIER0_SLICE_WAIT_SECONDS` (72.7 s for a 58:51 source, and it scales
        #:   with the media). They run on their own thread and a later slice collects them.
        #:
        #: The caller keeps the job cursor on this asset so the next slice resumes it —
        #: exactly the mechanism the hosted "still indexing" case already uses — rather
        #: than advancing past work nobody has finished.
        complete: bool = True

        @property
        def ok(self) -> bool:
            return self.state != "failed"

        def label(self) -> str:
            """The one-line disposition carried in ``tiers`` and journaled per asset."""
            return self.state if self.reason is None else f"{self.state}: {self.reason}"

    @dataclass(frozen=True)
    class _SourceToMeasure:
        """One file a ledger read may have to measure, with the hash of its current bytes."""

        asset_id: str
        content_hash: str
        media_path: Path
        info: MediaInfo

    @dataclass(frozen=True)
    class _MissingFact:
        """A fact about a source that nobody measured yet: how to get it and where it goes."""

        source: _SourceToMeasure
        #: Kind and detector version, part of what identifies the work in flight.
        identity: tuple[str, int]
        measure: Callable[[Path, MediaInfo, str, float], Any]
        record: Callable[[BrainStore, str, str, Any], None]
        answers: dict[str, Any]

    def _asset_shots(store: BrainStore, asset_id: str) -> list[ShotRecord]:
        """Every shot of one asset, read a page at a time and bounded.

        The digest is an aggregate over ALL of an asset's shots including the tiers this
        pass did not write, so it cannot be built from the rows just measured. Paged
        because ``list_shots`` is paged, and capped because a digest is a summary: an
        asset that somehow produced more shots than :data:`MAX_LEDGER_PAGE` has a
        measurement bug, and loading them all would turn it into a memory bug too.
        """
        out: list[ShotRecord] = []
        after: str | None = None
        while len(out) < MAX_LEDGER_PAGE:
            page = store.list_shots([asset_id], limit=DEFAULT_LEDGER_PAGE, after=after)
            out.extend(page)
            if len(page) < DEFAULT_LEDGER_PAGE:
                break
            after = shot_cursor(page[-1])
        return out

    def _measure_tier0(
        store: BrainStore,
        asset_id: str,
        resolved_root: Path,
        timeout: float,
        *,
        decode_gate: threading.Semaphore | None = None,
    ) -> _TierOutcome:
        """Run tier 0 for one asset unless the current bytes already carry it (VU1.4).

        This is the floor under every backend. It resolves no embedder, reads no key and
        opens no socket — ffmpeg is a hard dependency, so measurement is available on a
        clean install where every hosted tier is not. It therefore runs BEFORE tier 1 and
        tier 2 are even resolved, and its failure is this asset's failure, never the
        slice's.

        Idempotent by the same rule ``_index_one_asset`` uses for spans: shots that
        describe other bytes are dropped, and shots already carrying
        :data:`~framepilot_engine.brain.ledger_models.TIER0_VERSION` for the current hash
        are a resume, not repeated work. Bumping that version is what re-measures a
        library without touching the other two tiers.

        The decodes themselves (:func:`_tier0_measurements`) cost time proportional to
        the media — 72.7 s for a 58:51 source — so they run on a :class:`SliceWork`
        thread and this call waits for them at most :data:`TIER0_SLICE_WAIT_SECONDS`.
        Still running after that is ``pending`` with ``complete`` False: the caller keeps
        the cursor on the asset, and the next slice's call joins the SAME decode rather
        than starting another. Every brain read and write stays here, on the slice
        thread, under the route's per-project lock.

        :param decode_gate: Held by the decode for its whole run, when the caller's pass
            bounds tier 0's CPU (the built-in measured pass); ``None`` leaves the decode
            bounded by the caller's pool alone, as it always was. A resumed asset returns
            before any decode, so it never touches the gate.
        :returns: The tier's disposition; ``shots`` counts rows written THIS call, so a
            resumed asset reports ``ok`` with zero.
        """
        asset = store.get_asset(asset_id)
        if asset is None:
            return _TierOutcome("failed", "asset not known to brain")
        try:
            media_path = resolve_media_within(resolved_root, asset.path)
        except PathTraversalError as exc:
            return _TierOutcome("failed", str(exc))
        try:
            info = (
                MediaInfo.model_validate(asset.probe)
                if asset.probe is not None
                else inspect_media(media_path, timeout=timeout)
            )
        except (PydanticValidationError, FFmpegError, OSError) as exc:
            return _TierOutcome("failed", str(exc))
        if not info.has_video:
            return _TierOutcome("skipped", "asset has no video frames")
        is_image = info.is_image
        duration = info.duration_seconds or 0.0
        if not is_image and not duration:
            return _TierOutcome("skipped", "asset has no duration")
        try:
            content_hash = asset.content_sha256 or _sha256_file(media_path)
        except OSError as exc:
            return _TierOutcome("failed", str(exc))
        try:
            # Re-encoded or replaced bytes keep the asset id but are, to the ledger,
            # different footage — the same invalidation `_index_one_asset` does for spans.
            store.drop_stale_shots(asset_id, content_hash)
            if store.existing_shot_tier_keys(asset_id, content_hash, "measured", TIER0_VERSION):
                return _TierOutcome("ok")
        except BrainError as exc:
            return _TierOutcome("failed", str(exc))
        try:
            # Keyed by everything the result depends on — above all the bytes' hash, so a
            # file replaced mid-decode is measured again rather than answered with the
            # old file's shots.
            measured = slice_work.run(
                ("tier0", str(media_path), content_hash, TIER0_VERSION, duration, is_image),
                lambda: _tier0_measurements(media_path, info, asset_id, timeout, decode_gate),
                budget=TIER0_SLICE_WAIT_SECONDS,
            )
        except (FFmpegError, OSError) as exc:
            _log.warning("tier 0 measurement failed: asset=%s reason=%s", asset_id, exc)
            return _TierOutcome("failed", str(exc))
        if isinstance(measured, Pending):
            _log.info(
                "tier 0 still measuring: asset=%s duration=%.0fs (yielding to re-post)",
                asset_id,
                duration,
            )
            return _TierOutcome("pending", TIER0_MEASURING_REASON, complete=False)
        stats, phashes, loudness, picture_area, subject_track = measured
        rows = shots_from_stats(
            asset_id, content_hash, stats, phashes=phashes, loudness_lufs=loudness
        )
        try:
            store.upsert_shots(asset_id, content_hash, "measured", rows)
            if picture_area is not None:
                record_picture_area(store, asset_id, content_hash, picture_area)
            record_subject_track(store, asset_id, content_hash, subject_track)
            # Rebuilt from the asset's whole ledger, not from `rows`: a digest that
            # dropped the tiers this pass did not write would describe less footage after
            # a re-measure than before it.
            store.upsert_asset_digest(
                digest_from_shots(
                    asset_id,
                    content_hash,
                    _asset_shots(store, asset_id),
                    duration_s=duration,
                    has_speech=bool(store.list_analysis(asset_id, kind=AnalysisKind.TRANSCRIPTION)),
                )
            )
        except BrainError as exc:
            return _TierOutcome("failed", str(exc))
        return _TierOutcome("ok", shots=len(rows))

    def _tier0_measurements(
        media_path: Path,
        info: MediaInfo,
        asset_id: str,
        timeout: float,
        decode_gate: threading.Semaphore | None,
    ) -> tuple[list[ShotStats], dict[int, str], dict[int, float], PictureArea | None, SubjectTrack]:
        """Tier 0's ffmpeg passes over one asset — and nothing else.

        Runs on a :class:`SliceWork` thread, so it touches the FILE only: no brain, no
        store. The store's connection belongs to the slice thread that opened it, and
        the writes must happen under the route's per-project lock, which a background
        thread outliving its request does not hold. Holds ``decode_gate``, when given,
        for the whole of it.

        :param timeout: The media timeout. The whole-file passes are bounded by
            :func:`whole_file_timeout` instead; per-frame seeks keep this one.
        :returns: ``(stats, phashes, loudness)`` for :func:`shots_from_stats`, then the
            source's picture area (``None`` when it could not be measured) and its
            subject track (measured from the picture area's own frames where they suffice).
        :raises FFmpegError: When the measurement decode cannot run (the asset's
            failure, collected by the slice that asks next).
        """
        is_image = info.is_image
        duration = info.duration_seconds or 0.0
        decode_timeout = whole_file_timeout(duration, timeout)
        loudness: dict[int, float] = {}
        with decode_gate if decode_gate is not None else contextlib.nullcontext():
            stats = measure_asset(
                media_path, duration=duration, is_image=is_image, timeout=decode_timeout
            )
            # VU5.3's duplicate detection needs a keyframe hash, and the measurement pass
            # above computes none — it reads `signalstats` off a 160px decode and never
            # looks at a frame as pixels. Without this, `MeasuredFacts.phash` had no
            # producer at all, so `_link_duplicate_shots` filtered on `phash is not None`
            # and matched nothing on every project. One 9x8 grayscale frame per shot, and a
            # frame that will not decode yields no entry rather than a zero every other
            # shot would look like. Each frame is its own short seek, so the per-call
            # bound stays the media timeout.
            phashes = keyframe_dhashes(media_path, [s.keyframe_t for s in stats], timeout=timeout)
            # `MeasuredFacts.loudnessLufs` had a schema field, a store parameter and no
            # producer: null for every shot of every asset, including assets with an
            # audio stream, which is indistinguishable from "this asset is silent". One
            # `ebur128` pass over the whole asset yields momentary loudness every 100ms;
            # the shot spans bucket it. Skipped for an asset with no audio stream (`-vn`
            # would leave ffmpeg nothing to output) and for a still, and never fatal: a
            # measurement that fails leaves the field null, exactly as it was. A
            # whole-file pass, so it takes the duration-scaled bound like the measurement.
            if info.has_audio and not is_image:
                try:
                    loudness = measure_shot_loudness(
                        media_path, [(s.t0, s.t1) for s in stats], timeout=decode_timeout
                    )
                except (FFmpegError, OSError) as exc:
                    _log.warning("tier 0 loudness failed: asset=%s reason=%s", asset_id, exc)
            seen: list[SampledFrame] = []
            picture_area = _try_picture_area(
                media_path, info, asset_id, timeout, on_frame=seen.append
            )
            subject_track = _try_subject_track(media_path, info, asset_id, timeout, seen=seen)
        return stats, phashes, loudness, picture_area, subject_track

    def _try_picture_area(
        media_path: Path,
        info: MediaInfo,
        asset_id: str,
        timeout: float,
        *,
        on_frame: Callable[[SampledFrame], None] | None = None,
    ) -> PictureArea | None:
        """Measure one source's picture area; a failure is logged and reads as not measured.

        Never fatal: a source whose bars nobody could measure is still a source whose shots
        were. File only, no store, for the same reason as :func:`_tier0_measurements`.
        """
        try:
            return measure_picture_area(
                media_path,
                duration=info.duration_seconds or 0.0,
                is_image=info.is_image,
                timeout=timeout,
                on_frame=on_frame,
            )
        except (FFmpegError, OSError) as exc:
            _log.warning("picture area not measured: asset=%s reason=%s", asset_id, exc)
            return None

    def _try_subject_track(
        media_path: Path,
        info: MediaInfo,
        asset_id: str,
        timeout: float,
        *,
        seen: Sequence[SampledFrame] = (),
    ) -> SubjectTrack:
        """Find one source's subjects; a failure is logged and reads as unavailable.

        Unavailable rather than ``None``: ``None`` tells the host to ask again, and asking a
        file that cannot be looked at again on every turn would be answered the same way.
        """
        try:
            return measure_subject_track(
                media_path,
                duration=info.duration_seconds or 0.0,
                helper=vision_helper(),
                is_image=info.is_image,
                seen=seen,
                frame_timeout=timeout,
            )
        except (SubjectTrackError, FFmpegError, OSError) as exc:
            _log.warning("subject not measured: asset=%s reason=%s", asset_id, exc)
            return UNAVAILABLE

    def _try_pauses(
        media_path: Path, info: MediaInfo, asset_id: str, timeout: float
    ) -> list[Pause] | None:
        """Measure one source's pauses; a failure is logged and reads as not measured."""
        duration = info.duration_seconds
        try:
            return measure_pauses(
                media_path,
                duration=duration,
                timeout=whole_file_timeout(duration or 0.0, timeout),
            )
        except (FFmpegError, OSError) as exc:
            _log.warning("pauses not measured: asset=%s reason=%s", asset_id, exc)
            return None

    def _settled_transcript(
        words: list[TranscriptWord], media_path: Path, asset_id: str | None, timeout: float
    ) -> list[TranscriptWord]:
        """One asset's words as they enter the project: timed against its sound, and named.

        Every transcriber's words pass here, whoever asked for them. When the pauses cannot be
        measured the words keep the times the transcriber gave them.
        """
        try:
            info = inspect_media(media_path, timeout=timeout)
        except (FFmpegError, OSError) as exc:
            _log.warning("word times not settled: asset=%s reason=%s", asset_id, exc)
            pauses = None
        else:
            pauses = _try_pauses(media_path, info, asset_id or media_path.name, timeout)
        return [
            word.model_copy(update={"asset_id": asset_id})
            for word in settle_word_times(words, pauses or [])
        ]

    def _read_source_facts(
        store: BrainStore,
        asset_ids: Sequence[str],
        digests: list[LedgerAssetDigest],
        resolved_root: Path,
    ) -> tuple[list[LedgerAssetDigest], list[SourcePauses]]:
        """Each digest's picture area and subject track, and each asset's pauses.

        What was never measured is measured here. The pauses are listed apart from the digests
        because a recording with no picture has no digest, and a narration is one.

        The desktop indexes media at import only, so a project prepared before one of these
        measurements existed is reached HERE or never. The decodes run on :class:`SliceWork`
        threads: this read waits :data:`SOURCE_FACTS_READ_WAIT_SECONDS` for all of them
        together, and one still running is collected by the next read rather than started
        again.
        """
        areas: dict[str, PictureArea | None] = {}
        tracks: dict[str, SubjectTrack | None] = {}
        pauses: dict[str, list[Pause] | None] = {}
        missing: list[_MissingFact] = []
        for asset_id in asset_ids:
            content_hash = _current_bytes(store.get_asset(asset_id))
            source = _source_to_measure(store, asset_id, resolved_root, content_hash)
            if source is None or not source.info.has_audio:
                continue
            pauses[asset_id] = stored_pauses(store, asset_id, source.content_hash)
            if pauses[asset_id] is None:
                missing.append(
                    _MissingFact(
                        source, ("pauses", PAUSES_VERSION), _try_pauses, record_pauses, pauses
                    )
                )
        can_see = vision_helper() is not None
        for digest in digests:
            asset_id = digest.asset_id
            content_hash = _current_bytes(store.get_asset(asset_id)) or digest.content_hash
            source = _source_to_measure(store, asset_id, resolved_root, content_hash)
            areas[asset_id] = stored_picture_area(store, asset_id, content_hash)
            tracks[asset_id] = stored_subject_track(store, asset_id, content_hash)
            if tracks[asset_id] is None and (source is None or not can_see):
                tracks[asset_id] = UNAVAILABLE
            if source is None:
                continue
            if areas[asset_id] is None:
                missing.append(
                    _MissingFact(
                        source,
                        ("picture-area", PICTURE_AREA_VERSION),
                        _try_picture_area,
                        record_picture_area,
                        areas,
                    )
                )
            if tracks[asset_id] is None:
                missing.append(
                    _MissingFact(
                        source,
                        ("subject-track", SUBJECT_TRACK_VERSION),
                        _try_subject_track,
                        record_subject_track,
                        tracks,
                    )
                )
        deadline = time.monotonic() + SOURCE_FACTS_READ_WAIT_SECONDS
        # Every decode is started before any is waited for, so they overlap.
        for wait in (False, True):
            still_missing: list[_MissingFact] = []
            for fact in missing:
                answer = _measure_missing_fact(fact, deadline - time.monotonic() if wait else 0.0)
                if isinstance(answer, Pending):
                    still_missing.append(fact)
                    continue
                fact.answers[fact.source.asset_id] = answer
                if answer is not None:
                    fact.record(store, fact.source.asset_id, fact.source.content_hash, answer)
            missing = still_missing
        attached = [
            digest.model_copy(
                update={
                    "picture_area": areas[digest.asset_id],
                    "subject_track": tracks[digest.asset_id],
                }
            )
            for digest in digests
        ]
        return attached, [
            SourcePauses(asset_id=asset_id, ranges=ranges) for asset_id, ranges in pauses.items()
        ]

    def _current_bytes(asset: AssetRow | None) -> str | None:
        """The hash of the bytes the asset holds NOW, which may be newer than its digest."""
        return (asset.content_sha256 or None) if asset is not None else None

    def _source_to_measure(
        store: BrainStore, asset_id: str, resolved_root: Path, content_hash: str | None
    ) -> _SourceToMeasure | None:
        """The file behind an asset, or ``None`` when it cannot be measured at all."""
        asset = store.get_asset(asset_id)
        if asset is None or asset.probe is None or content_hash is None:
            return None
        try:
            media_path = resolve_media_within(resolved_root, asset.path)
            info = MediaInfo.model_validate(asset.probe)
        except (PathTraversalError, PydanticValidationError) as exc:
            _log.warning("source facts not measured: asset=%s reason=%s", asset.id, exc)
            return None
        return _SourceToMeasure(asset.id, content_hash, media_path, info)

    def _measure_missing_fact(fact: _MissingFact, budget: float) -> Any:
        """Measure one source fact off the request, waiting at most ``budget`` seconds."""
        source = fact.source

        def measure() -> Any:
            with _source_facts_gate:
                return fact.measure(
                    source.media_path,
                    source.info,
                    source.asset_id,
                    float(settings.asset_media_timeout_seconds),
                )

        kind, version = fact.identity
        return slice_work.run(
            (kind, str(source.media_path), source.content_hash, version), measure, budget=budget
        )

    #: Nudge a keyframe that lands exactly on the asset's last second back inside the
    #: media handle. The worker refuses a keyframe outside the approved range rather than
    #: clamping it (a clamped timestamp labels the wrong picture), and a shot whose span
    #: ends at the duration would otherwise be refused for a rounding difference between
    #: the probe's duration and the measurement pass's last boundary.
    _KEYFRAME_EPSILON = 0.05

    def _spans_model_id(store: BrainStore, asset_id: str | None = None) -> str:
        """Which vector space this brain's spans actually live in (VU5.3).

        Tier 1 has two producers writing two spaces: the hosted NVIDIA embedder under
        :data:`MODEL_ID` and the local Capability Pack under :data:`LOCAL_MODEL_ID`. Every
        READ — footage map, visual search, describe — used to be hard-coded to the hosted
        one, so on a pack-only machine indexing wrote rows that no query could ever see:
        the arm that owns the vectors did not own the lookup.

        Hosted wins when both spaces carry rows, because that is the space the hosted
        embedder can also embed a QUERY into; the local space is served when it is the only
        one there. This is a read-side resolution on purpose — it needs no new request field
        and no pack handle on a search, and a brain knows perfectly well what is in it.
        """
        try:
            if store.list_visual_spans(asset_id, model=MODEL_ID):
                return MODEL_ID
            if store.list_visual_spans(asset_id, model=LOCAL_MODEL_ID):
                return LOCAL_MODEL_ID
        except BrainError:
            # A read that cannot answer degrades to the hosted default rather than failing
            # the request: this only decides WHICH rows to look at.
            return MODEL_ID
        return MODEL_ID

    def _visual_query_space(
        resolved_root: Path, project_id: str, *, hosted_ready: bool, local_ready: bool
    ) -> str:
        """Which vector space a search QUERY must be embedded into.

        A query vector is only comparable with vectors from the model that embedded it.
        :func:`_spans_model_id` answers "what is stored", which is enough for reads that
        need no query; a search also needs an arm that can embed into that space, and on a
        pack-only machine the hosted one never can. So: the space that holds rows AND has
        a ready embedder, hosted winning a tie as it does there. A brain with nothing
        indexed yet gets the space its next index slice will write — the local pack's when
        one is installed, because indexing prefers the pack too.
        """
        try:
            with open_brain(resolved_root, project_id) as store:
                hosted_rows = bool(store.list_visual_spans(model=MODEL_ID))
                local_rows = bool(store.list_visual_spans(model=LOCAL_MODEL_ID))
        except (BrainError, BrainSchemaError, PathTraversalError, OSError):
            # The search's own brain read reports the failure honestly; this only picks a space.
            hosted_rows = local_rows = False
        if hosted_rows and hosted_ready:
            return MODEL_ID
        if local_ready and (local_rows or not hosted_rows):
            return LOCAL_MODEL_ID
        return MODEL_ID

    def _shot_phash(shot: ShotRecord) -> int:
        """The shot's keyframe dHash as an integer for its ``visual_spans`` row.

        Tier 0 computes this now (``keyframe_dhashes``), so the real hash is present for
        every shot whose keyframe decoded. When one did not, this column still has to carry
        something — it is NOT NULL — and what it carries must be UNIQUE to the shot.

        This used to return a shared ``0``, with a comment warning that nothing may start
        comparing local span hashes because "every unhashed shot would be a duplicate of
        every other". Making the local vector space readable is exactly that change, so the
        trap is removed rather than re-documented: an unhashed shot gets a value derived
        from its own identity, which two different shots cannot collide on and which sits
        ~32 bits from any real hash — far outside any dedupe threshold. Absent still reads
        as absent through ``MeasuredFacts.phash``, which stays ``None``.
        """
        if shot.measured and shot.measured.phash:
            return int(shot.measured.phash)
        key = f"{shot.asset_id}#{shot.shot_index}".encode()
        return int.from_bytes(hashlib.sha256(key).digest()[:8], "big")

    def _label_tier1_local(
        store: BrainStore,
        client: LocalVisualEmbedClient,
        asset_id: str,
        resolved_root: Path,
        timeout: float,
    ) -> _TierOutcome:
        """Run tier 1 for one asset through the local Capability Pack (VU5.3).

        The local arm of tier 1, and the reason a default install has labels at all. It
        labels the shots tier 0 already found: no sampler, no second scene detection, one
        keyframe decode per shot inside the pack.

        Four things are written, in one transaction each:

        - ``shots.labelled`` — the shot size / subject / setting / screen content and the
          face count, under :data:`TIER1_VERSION`;
        - ``visual_spans`` + ``visual_vectors`` under :data:`LOCAL_MODEL_ID` — the local
          vector space, never mixed with NVIDIA's (the spans row exists because the vector
          table is foreign-keyed onto it, and because ``search_visual`` reads spans);
        - ``entities`` — identity clusters, seeded from the ones already stored so a
          person keeps their id and their human-authored name across passes;
        - the asset digest, rebuilt from the whole ledger.

        Idempotent on the same rule tier 0 uses: shots already carrying the current
        ``TIER1_VERSION`` for the current bytes are a resume, not repeated work. Bumping
        the prompt bank version is what re-labels a library without re-measuring it.

        Worked through one worker request (:data:`MAX_SHOTS_PER_REQUEST` shots) at a
        time, each on a :class:`SliceWork` thread and written as it lands, so a long
        asset spans several slices instead of holding one request open.

        :returns: The tier's disposition; ``shots`` counts rows written THIS call, and
            ``pending`` with ``complete`` False means shots are still being labelled.
        """
        asset = store.get_asset(asset_id)
        if asset is None:
            return _TierOutcome("failed", "asset not known to brain")
        try:
            media_path = resolve_media_within(resolved_root, asset.path)
        except PathTraversalError as exc:
            return _TierOutcome("failed", str(exc))
        try:
            info = (
                MediaInfo.model_validate(asset.probe)
                if asset.probe is not None
                else inspect_media(media_path, timeout=timeout)
            )
        except (PydanticValidationError, FFmpegError, OSError) as exc:
            return _TierOutcome("failed", str(exc))
        if not info.has_video:
            return _TierOutcome("skipped", "asset has no video frames")
        try:
            content_hash = asset.content_sha256 or _sha256_file(media_path)
        except OSError as exc:
            return _TierOutcome("failed", str(exc))
        shots = [
            shot for shot in _asset_shots(store, asset_id) if shot.content_hash == content_hash
        ]
        if not shots:
            # Tier 0 is the floor under tier 1: without measured shots there is no shot
            # list to label. Said plainly rather than silently producing nothing.
            return _TierOutcome("skipped", "no measured shots for the current bytes")
        try:
            done = store.existing_shot_tier_keys(asset_id, content_hash, "labelled", TIER1_VERSION)
        except BrainError as exc:
            return _TierOutcome("failed", str(exc))
        pending = [shot for shot in shots if shot.shot_index not in done]
        if not pending:
            return _TierOutcome("ok")
        # A still has no duration; the handle still needs a positive span, and one frame is
        # what the pack will decode from it.
        duration = info.duration_seconds or (1.0 if info.is_image else 0.0)
        if duration <= 0.0:
            return _TierOutcome("skipped", "asset has no duration")
        fps = info.fps or 1.0
        deadline = time.monotonic() + TIER1_SLICE_WAIT_SECONDS
        written = 0
        for start in range(0, len(pending), MAX_SHOTS_PER_REQUEST):
            batch = pending[start : start + MAX_SHOTS_PER_REQUEST]
            keyframes = [
                (shot.shot_index, min(shot.keyframe_t, max(duration - _KEYFRAME_EPSILON, 0.0)))
                for shot in batch
            ]
            embed_batch = functools.partial(
                client.embed_shots,
                asset_id=asset_id,
                media_path=str(media_path),
                shots=keyframes,
                duration_seconds=duration,
                fps=fps,
            )
            try:
                labelled = slice_work.run(
                    # The keyframes too: a re-measure can move a shot without changing
                    # the bytes, and the old picture's labels must not land on it.
                    ("tier1-local", asset_id, content_hash, TIER1_VERSION, tuple(keyframes)),
                    embed_batch,
                    budget=deadline - time.monotonic(),
                )
            except PackWorkerError as exc:
                _log.warning(
                    "tier 1 labelling failed: asset=%s code=%s reason=%s", asset_id, exc.code, exc
                )
                return _TierOutcome("failed", f"{exc.code}: {exc}", shots=written)
            if isinstance(labelled, Pending):
                return _TierOutcome(
                    "pending", TIER1_LABELLING_REASON, shots=written, complete=False
                )
            try:
                _persist_tier1_local(store, asset_id, content_hash, batch, labelled, duration)
            except BrainError as exc:
                return _TierOutcome("failed", str(exc), shots=written)
            written += len(labelled)
        return _TierOutcome("ok", shots=written)

    def _persist_tier1_local(
        store: BrainStore,
        asset_id: str,
        content_hash: str,
        shots: Sequence[ShotRecord],
        labelled: Sequence[ShotLabelling],
        duration: float,
    ) -> None:
        """Write one labelled batch: ledger rows, local vector space, entities, digest.

        :param shots: The measured shots the batch was asked about.
        :raises BrainError: If the store refuses a write.
        """
        by_index = {shot.shot_index: shot for shot in shots}
        entities_by_shot = _cluster_local_entities(store, asset_id, labelled)
        rows = [
            by_index[item.shot_index].model_copy(
                update={
                    "labelled": LabelledFacts(
                        tier1_version=TIER1_VERSION,
                        model=LOCAL_MODEL_ID,
                        shot_size=item.labels.get("shotSize"),
                        subject_kind=item.labels.get("subjectKind"),
                        setting=item.labels.get("setting"),
                        screen_content=item.labels.get("screenContent"),
                        faces=item.faces,
                        entities=entities_by_shot.get(item.shot_index, []),
                    )
                }
            )
            for item in labelled
        ]
        store.upsert_shots(asset_id, content_hash, "labelled", rows)
        store.upsert_visual_spans(
            [
                VisualSpanRow(
                    asset_id=asset_id,
                    model=LOCAL_MODEL_ID,
                    sampler_version=SAMPLER_VERSION,
                    t0=by_index[item.shot_index].t0,
                    t1=by_index[item.shot_index].t1,
                    scene_index=item.shot_index,
                    keyframe_t=by_index[item.shot_index].keyframe_t,
                    phash=_shot_phash(by_index[item.shot_index]),
                    content_hash=content_hash,
                    frame_count=1,
                )
                for item in labelled
            ]
        )
        store.upsert_visual_vectors(
            [
                VisualVectorRow(
                    asset_id=asset_id,
                    model=LOCAL_MODEL_ID,
                    sampler_version=SAMPLER_VERSION,
                    t0=by_index[item.shot_index].t0,
                    dim=len(item.vector),
                    vector=item.vector,
                )
                for item in labelled
            ]
        )
        store.upsert_asset_digest(
            digest_from_shots(
                asset_id,
                content_hash,
                _asset_shots(store, asset_id),
                duration_s=duration,
                has_speech=bool(store.list_analysis(asset_id, kind=AnalysisKind.TRANSCRIPTION)),
            )
        )

    def _cluster_local_entities(
        store: BrainStore, asset_id: str, labelled: Sequence[ShotLabelling]
    ) -> dict[int, list[EntityRef]]:
        """Fold this asset's faces into the project's identity clusters (VU5.3).

        Incremental by construction: every stored cluster is fed back in as a SEED (its
        centroid stands in for its members), so a face that matches one joins that person
        and keeps their id — and therefore their human-authored label. A new face that
        matches nobody starts a new ``person_NN``, numbered by first appearance.

        Face vectors are NOT stored: the ledger keeps a count and an id per shot, and the
        ``entities`` table keeps one centroid per person. So the merged centroid is a
        running mean rather than an exact one. That trade is deliberate — keeping every
        face vector of every shot would be a second vector table the size of the first, to
        make a re-cluster marginally more accurate than a threshold that is itself a first
        calibration.

        :returns: ``{shot_index: [EntityRef]}`` for the shots that had faces.
        """
        observations: list[FaceObservation] = []
        stored = store.list_entities(model=LOCAL_MODEL_ID, kind="person")
        prior_counts = {row.id: row.shot_count for row in stored}
        observations.extend(seed_from_centroid(row.id, row.centroid) for row in stored)
        for item in labelled:
            observations.extend(
                FaceObservation(asset_id=asset_id, shot_index=item.shot_index, vector=tuple(vector))
                for vector in item.face_vectors
            )
        if not any(observation.shot_index >= 0 for observation in observations):
            return {}
        clusters = cluster_faces(observations, kind="person")
        refs: dict[int, list[EntityRef]] = {}
        for cluster in clusters:
            for _member_asset, shot_index in set(cluster.members):
                # `p` is 1.0 by construction, not by measurement: membership here is a
                # threshold decision, not a probability the model reported. It is recorded
                # so the ledger's uniform "value plus confidence" shape holds, and it must
                # never be read as "the model was certain".
                refs.setdefault(shot_index, []).append(
                    EntityRef(id=cluster.id, kind="person", p=1.0)
                )
        rows = [
            EntityRow(
                id=cluster.id,
                kind="person",
                centroid=list(cluster.centroid),
                dim=len(cluster.centroid),
                model=LOCAL_MODEL_ID,
                shot_count=prior_counts.get(cluster.id, 0) + cluster.shot_count,
            )
            for cluster in clusters
        ]
        store.upsert_entities(rows, model=LOCAL_MODEL_ID)
        return {index: sorted(items, key=lambda ref: ref.id) for index, items in refs.items()}

    #: Wall clock one asset's tier-2 pass may spend inside a single index slice. A VLM
    #: call is seconds per shot, so a long asset is deliberately described across several
    #: slices: the host's paced loop stays responsive, the governor keeps getting asked
    #: whether foreground work has started, and `existing_shot_tier_keys` makes the resume
    #: free. Nothing is lost when the budget expires — the shots already written are
    #: written.
    TIER2_ASSET_BUDGET_SECONDS = 90.0

    Tier2Producer = LocalVisualDescribeClient | SceneDescriber

    def _describe_tier2(
        store: BrainStore,
        producer: Tier2Producer,
        asset_id: str,
        resolved_root: Path,
        timeout: float,
    ) -> _TierOutcome:
        """Run tier 2 for one asset — local pack or hosted provider, one schema (VU6).

        Symmetric with :func:`_label_tier1_local`, and for the same reason: a description
        is a fact about a SHOT, so it is produced against the shot list tier 0 already
        measured rather than against the sampler's spans. That is the change VU6 makes.
        Before it, descriptions rode on the hosted embed pass, which meant a machine with a
        local tier-1 pack — the machine this whole plan exists to serve — described nothing
        at all, and the prose it produced elsewhere had nowhere in the ledger to live.

        Three things are written, in one transaction each:

        - ``shots.described`` — the structured document, under :data:`TIER2_VERSION`;
        - ``visual_captions`` + its FTS index — the ``summary`` only, keyed by the SHOT
          (``scene_index`` is the shot index, ``t0`` the shot's own start), which is the
          same geometry the local tier-1 arm writes its spans under;
        - the asset digest, rebuilt from the whole ledger.

        Idempotent on the rule tiers 0 and 1 use: shots already carrying the current
        :data:`TIER2_VERSION` for the current bytes are a resume, not repeated work — and
        repeated work here costs either money or minutes.

        Best-effort per shot on the HOSTED arm only: a provider failure leaves that shot
        undescribed and the pass continues, because a description is evidence, not truth.
        The LOCAL arm has no such tolerance — a pack that cannot answer is not speaking its
        contract, and a short answer would be written as coverage.

        :returns: The tier's disposition; ``shots`` counts rows written THIS call, and
            ``complete`` is False when the time budget expired with shots still pending.
        """
        asset = store.get_asset(asset_id)
        if asset is None:
            return _TierOutcome("failed", "asset not known to brain")
        try:
            media_path = resolve_media_within(resolved_root, asset.path)
        except PathTraversalError as exc:
            return _TierOutcome("failed", str(exc))
        try:
            info = (
                MediaInfo.model_validate(asset.probe)
                if asset.probe is not None
                else inspect_media(media_path, timeout=timeout)
            )
        except (PydanticValidationError, FFmpegError, OSError) as exc:
            return _TierOutcome("failed", str(exc))
        if not info.has_video:
            return _TierOutcome("skipped", "asset has no video frames")
        try:
            content_hash = asset.content_sha256 or _sha256_file(media_path)
        except OSError as exc:
            return _TierOutcome("failed", str(exc))
        shots = [
            shot for shot in _asset_shots(store, asset_id) if shot.content_hash == content_hash
        ]
        if not shots:
            # Tier 0 is the floor under tier 2 as well: with no measured shots there is no
            # shot list to describe. Said plainly rather than silently producing nothing.
            return _TierOutcome("skipped", "no measured shots for the current bytes")
        try:
            done = store.existing_shot_tier_keys(asset_id, content_hash, "described", TIER2_VERSION)
        except BrainError as exc:
            return _TierOutcome("failed", str(exc))
        # A Pegasus chapter summary (`_ledger_tl_chapters`) counts as a description for
        # reading, never as a reason to skip: it fills one field of nine, and this pass is
        # what fills the rest.
        pending = [
            shot
            for shot in shots
            if shot.shot_index not in done or is_twelvelabs_description(shot.described)
        ]
        if not pending:
            return _TierOutcome("ok")
        duration = info.duration_seconds or (1.0 if info.is_image else 0.0)
        if duration <= 0.0:
            return _TierOutcome("skipped", "asset has no duration")
        started = time.monotonic()
        if isinstance(producer, LocalVisualDescribeClient):
            outcome = _describe_local(
                producer, media_path, asset_id, pending, duration, info.fps or 1.0, started
            )
        else:
            outcome = _describe_hosted(producer, media_path, asset_id, pending, timeout, started)
        described, complete, failure = outcome
        if failure is not None:
            return _TierOutcome("failed", failure)
        if not described:
            # Nothing written and nothing to write. Reported as a failure of THIS tier for
            # THIS asset, never as coverage, and never as a failure of the slice — but the
            # REASON matters to whoever reads the journal. `complete` false means the
            # per-asset time budget expired before the first shot came back, which points
            # at a slow provider or a long asset; saying "described no shot" there sends an
            # operator looking for a provider that refused, which is a different problem.
            return _TierOutcome(
                "failed",
                "the vision provider described no shot of this asset"
                if complete
                else (
                    "the tier-2 time budget for this asset expired before any shot was "
                    f"described ({TIER2_ASSET_BUDGET_SECONDS:.0f}s)"
                ),
            )
        by_index = {shot.shot_index: shot for shot in pending}
        rows = [
            by_index[index].model_copy(update={"described": facts})
            for index, facts in sorted(described.items())
        ]
        try:
            _persist_tier2(store, asset_id, content_hash, rows, duration_s=duration)
        except BrainError as exc:
            return _TierOutcome("failed", str(exc))
        return _TierOutcome("ok", shots=len(rows), complete=complete)

    def _persist_tier2(
        store: BrainStore,
        asset_id: str,
        content_hash: str,
        rows: Sequence[ShotRecord],
        *,
        duration_s: float | None,
    ) -> None:
        """Write tier-2 rows the way every producer must: ledger, caption FTS, digest.

        One writer for every tier-2 producer — the local pack, the hosted captioner, and a
        TwelveLabs chapter map — so a description reads back identically whoever made it:

        - ``shots.described`` — the structured document, under its own tier-2 version;
        - ``visual_captions`` + its FTS index — the ``summary`` only, keyed by the SHOT
          (``scene_index`` is the shot index, ``t0`` the shot's own start), the same
          geometry the local tier-1 arm writes its spans under;
        - the asset digest, rebuilt from the whole ledger so its coverage counts the rows
          just written. Skipped when ``duration_s`` is unknown, because the digest's
          duration comes from the probe and a guessed one would be stored as measured.

        :param rows: Shots of ``asset_id``/``content_hash``, each with ``described`` set.
        :raises BrainError: If the store refuses a write.
        """
        if not rows:
            return
        store.upsert_shots(asset_id, content_hash, "described", rows)
        store.upsert_visual_captions(
            [
                VisualCaptionRow(
                    asset_id=asset_id,
                    # The SHOT is the caption's key now. `visual_captions.text` keeps the
                    # summary for FTS (plan VU6.3); the structured document lives in
                    # `shots.described` and is the thing a filter or a solver reads.
                    scene_index=row.shot_index,
                    t0=row.t0,
                    t1=row.t1,
                    text=row.described.summary,
                    model=row.described.model,
                )
                for row in rows
                if row.described is not None
            ]
        )
        store.reindex_captions(store.list_visual_captions(asset_id), asset_id=asset_id)
        if duration_s is None:
            return
        store.upsert_asset_digest(
            digest_from_shots(
                asset_id,
                content_hash,
                _asset_shots(store, asset_id),
                duration_s=duration_s,
                has_speech=bool(store.list_analysis(asset_id, kind=AnalysisKind.TRANSCRIPTION)),
            )
        )

    def _ledger_duration(store: BrainStore, asset_id: str, content_hash: str) -> float | None:
        """The asset duration a digest rebuild may use, or ``None`` when none is known.

        The stored probe first, as tier 2 reads it; failing that, the duration tier 0
        already put in this asset's digest for the SAME bytes. Never the shot spans — they
        stop at the last detected cut — and never a decode: this runs inside a request.
        """
        asset = store.get_asset(asset_id)
        if asset is not None and asset.probe is not None:
            try:
                probed = MediaInfo.model_validate(asset.probe).duration_seconds
            except PydanticValidationError:
                probed = None
            if probed:
                return probed
        for digest in store.get_asset_digests([asset_id]):
            if digest.content_hash == content_hash:
                return digest.duration_s
        return None

    def _ledger_tl_chapters(
        store: BrainStore, asset_id: str, content_hash: str, chapters: Sequence[TLChapter]
    ) -> int:
        """Record a Pegasus chapter map as tier-2 descriptions of the asset's shots.

        ``/brain/visual/describe`` on TwelveLabs costs 25-38 s of Pegasus per asset, and its
        answer used to reach one turn and no ledger row: every later run read the same
        clips as ``described: null`` and asked — and paid — again. Only shots of the bytes
        the map was computed from, and only shots with no description yet
        (:func:`describe_shots_from_chapters`), so a real tier-2 record is never replaced.

        Best-effort: the describe answer is already in hand, and a ledger write that fails
        must not turn it into an error. Logged and dropped instead.

        :returns: The number of shots described.
        """
        try:
            shots = [
                shot for shot in _asset_shots(store, asset_id) if shot.content_hash == content_hash
            ]
            rows = describe_shots_from_chapters(chapters, shots)
            duration = _ledger_duration(store, asset_id, content_hash)
            _persist_tier2(store, asset_id, content_hash, rows, duration_s=duration)
        except (BrainError, sqlite3.Error) as exc:
            _log.warning(
                "twelvelabs describe: ledger write failed: asset=%s reason=%s", asset_id, exc
            )
            return 0
        if rows:
            _log.info(
                "ACT twelvelabs describe → ledger: asset=%s shots=%d/%d",
                asset_id,
                len(rows),
                len(shots),
            )
        return len(rows)

    def _describe_local(
        client: LocalVisualDescribeClient,
        media_path: Path,
        asset_id: str,
        pending: Sequence[ShotRecord],
        duration: float,
        fps: float,
        started: float,
    ) -> tuple[dict[int, DescribedFacts], bool, str | None]:
        """Describe shots through the installed pack, in worker-sized batches.

        The budget is honoured BETWEEN batches: one worker process describes up to
        ``MAX_SHOTS_PER_REQUEST`` shots and cannot be interrupted from here without
        discarding its whole answer.
        """
        described: dict[int, DescribedFacts] = {}
        spans = [
            (shot.shot_index, shot.t0, min(shot.t1, duration))
            for shot in pending
            if shot.t1 > shot.t0
        ]
        for start in range(0, len(spans), DESCRIBE_BATCH):
            if start and time.monotonic() - started > TIER2_ASSET_BUDGET_SECONDS:
                return described, False, None
            batch = spans[start : start + DESCRIBE_BATCH]
            try:
                answers = client.describe_shots(
                    asset_id=asset_id,
                    media_path=str(media_path),
                    shots=batch,
                    duration_seconds=duration,
                    fps=fps,
                )
            except PackWorkerError as exc:
                _log.warning(
                    "tier 2 description failed: asset=%s code=%s reason=%s", asset_id, exc.code, exc
                )
                return described, False, f"{exc.code}: {exc}"
            for answer in answers:
                described[answer.shot_index] = answer.facts
        return described, True, None

    def _describe_hosted(
        describer: SceneDescriber,
        media_path: Path,
        asset_id: str,
        pending: Sequence[ShotRecord],
        timeout: float,
        started: float,
    ) -> tuple[dict[int, DescribedFacts], bool, str | None]:
        """Describe shots through the configured hosted vision provider, one call each.

        The keyframes are chosen by the SAME rule the local pack uses
        (:func:`~framepilot_engine.brain.described.keyframe_times`), because "hosted and
        local produce schema-identical rows on the same shots" (VU6.5) is only a testable
        claim if both arms looked at the same pictures.
        """
        described: dict[int, DescribedFacts] = {}
        for shot in pending:
            if described and time.monotonic() - started > TIER2_ASSET_BUDGET_SECONDS:
                return described, False, None
            if shot.t1 <= shot.t0:
                continue
            try:
                frames = [
                    extract_keyframe_jpeg(media_path, moment, timeout=timeout)
                    for moment in keyframe_times(shot.t0, shot.t1)
                ]
            except (FrameExtractionError, FFmpegError) as exc:
                # One undecodable shot must not end the asset: the rest of it is still
                # describable, and a hole is reported as a hole by the coverage counts.
                _log.warning(
                    "tier 2 keyframes unavailable: asset=%s shot=%d reason=%s",
                    asset_id,
                    shot.shot_index,
                    exc,
                )
                continue
            try:
                described[shot.shot_index] = describer.describe_scene(frames)
            except DescribeError as exc:
                _log.warning(
                    "tier 2 description skipped: asset=%s shot=%d reason=%s",
                    asset_id,
                    shot.shot_index,
                    exc,
                )
        return described, True, None

    def _link_duplicate_shots(store: BrainStore, asset_ids: Sequence[str]) -> int:
        """Populate ``labelled.duplicateOf`` across a project's labelled shots (VU5.3).

        Run once per slice rather than per asset, because "this is a repeat of that" is a
        statement about the whole project: the second take of a shot usually lives in a
        different file from the first.

        Only shots that already carry a ``labelled`` group participate — ``duplicateOf``
        is a field of that group, and a measured-only shot has nowhere to put it. Shots
        with no keyframe hash are skipped rather than treated as identical, which is the
        whole reason ``MeasuredFacts.phash`` is nullable instead of defaulted.

        :returns: The number of shots whose duplicate link changed.
        """
        shots: list[ShotRecord] = []
        for asset_id in asset_ids:
            shots.extend(_asset_shots(store, asset_id))
        hashed = [
            shot
            for shot in shots
            if shot.labelled is not None
            and shot.measured is not None
            and shot.measured.phash is not None
        ]
        if len(hashed) < 2:
            return 0
        keys = [
            (f"{shot.asset_id}#{shot.shot_index}", int(measured.phash))
            for shot in hashed
            if (measured := shot.measured) is not None and measured.phash is not None
        ]
        links = duplicate_of(keys)
        by_asset: dict[tuple[str, str], list[ShotRecord]] = {}
        changed = 0
        for shot in hashed:
            assert shot.labelled is not None  # filtered above
            target = links.get(f"{shot.asset_id}#{shot.shot_index}")
            if shot.labelled.duplicate_of == target:
                continue
            changed += 1
            updated = shot.model_copy(
                update={"labelled": shot.labelled.model_copy(update={"duplicate_of": target})}
            )
            by_asset.setdefault((shot.asset_id, shot.content_hash), []).append(updated)
        for (asset_id, content_hash), rows in by_asset.items():
            store.upsert_shots(asset_id, content_hash, "labelled", rows)
        return changed

    def _timeline_order(req: VisualIndexRequest) -> dict[str, float] | None:
        """Each timeline asset's first appearance in seconds, or ``None`` without a project.

        The FIRST appearance, over every track, because "in timeline order" is the order
        the editor sees the footage in, not the order the tracks happen to be stored in.
        """
        if req.project is None and req.project_path is None:
            return None
        try:
            project = load_project_document(req.project_path, req.project)
        except HTTPException:
            # A worklist ORDER is not worth failing an index job over; a project that
            # cannot be loaded simply cannot say which assets are on its timeline.
            return None
        first: dict[str, float] = {}
        for track in project.timeline.tracks:
            for clip in track.clips:
                start = float(clip.start)
                if clip.asset_id not in first or start < first[clip.asset_id]:
                    first[clip.asset_id] = start
        return first

    def _import_recency(store: BrainStore) -> dict[str, str]:
        """Each asset's import timestamp, for "most recently imported first"."""
        return {asset.id: asset.created_at for asset in store.list_assets()}

    def _prioritise_worklist(
        store: BrainStore, asset_ids: Sequence[str], req: VisualIndexRequest
    ) -> list[str]:
        """Order a NEW job's worklist so the assets that matter first are measured first.

        Indexing is paced across calls, so the order is the only thing that decides what
        the agent can see in the first minute of a session. The order
        (``plan/visual-understanding/07-SCALE-AND-OPERATIONS.md`` §8.2) is:

        1. assets the supplied project's timeline references, **in timeline order**;
        2. the rest of the bin, **most recently imported first** — the clip someone just
           dropped in is the one they are about to cut with;
        3. anything whose import time the brain does not know, in the brain's own order.

        ``priority='bin'`` reverses the first two groups, for a background sweep that must
        not delay the timeline; ``priority='all'`` — and the case where no project document
        was supplied to tell the two apart — keeps the brain's order untouched, which is
        what an explicit ``assetIds`` list from a caller that already chose an order needs.
        """
        ordered = list(asset_ids)
        if req.priority == "all":
            return ordered
        timeline = _timeline_order(req)
        if timeline is None:
            return ordered
        recency = _import_recency(store)
        on_timeline = [a for a in ordered if a in timeline]
        on_timeline.sort(key=lambda a: (timeline[a], a))
        # Newest first, ties broken by id so two assets imported in the same millisecond
        # never swap places between runs. Two passes because `sort` is stable and the two
        # keys run in opposite directions; an unknown import time sorts last, which is the
        # "brain's own order" group.
        in_bin = sorted(a for a in ordered if a not in timeline)
        in_bin.sort(key=lambda a: recency.get(a) or "", reverse=True)
        return on_timeline + in_bin if req.priority == "timeline" else in_bin + on_timeline

    def _resolve_visual_job(
        store: BrainStore, req: VisualIndexRequest, *, require_existing: bool = False
    ) -> JobRow:
        """Get the caller's in-flight index job, or create one with a fixed worklist.

        A continuation call (``jobId`` names an existing job) resumes it as-is;
        a fresh job's worklist is the explicit ``assetIds`` (deduped, order
        preserved) or every video/image asset the brain knows.

        ``require_existing`` decides what an UNKNOWN ``jobId`` means, and the two routes
        want different answers. The built-in route leaves it false: minting a job under a
        caller-supplied id is a deliberate idempotency-key pattern, and the worst case is
        re-running a local ffmpeg pass. The HOSTED arm passes true, because there the same
        fall-through is expensive — a stale or mistyped id silently started a full re-upload
        and re-bill of the entire worklist, with nothing in the response to say that a
        continuation had quietly become a new job. There, "the thing you named is not here"
        is the honest answer, and it is the same 409 the wrong-kind check already gives.

        :param require_existing: Refuse an unknown ``jobId`` rather than creating one.
        """
        if req.job_id is not None:
            existing = store.get_job(req.job_id)
            if existing is None and require_existing:
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    f"Job {req.job_id!r} does not exist or has expired. Omit jobId to start "
                    "a new index — re-using an unknown id here would re-upload and re-bill "
                    "the whole worklist.",
                )
            if existing is not None:
                if existing.kind != VISUAL_JOB_KIND:
                    raise HTTPException(
                        status.HTTP_409_CONFLICT,
                        f"Job {req.job_id!r} exists but is not a {VISUAL_JOB_KIND} job.",
                    )
                return existing
        explicit = req.asset_ids is not None
        if req.asset_ids is not None:
            # Named ids too: a sticker the agent asks for is still not footage.
            asset_ids = [a for a in dict.fromkeys(req.asset_ids) if not is_element_asset_id(a)]
        else:
            asset_ids = [a.id for a in store.list_assets() if _asset_is_visual(a)]
        asset_ids = _prioritise_worklist(store, asset_ids, req)
        # A bumped tier version means that column was produced by a model whose fields
        # mean something else. Nulling it at job creation — one UPDATE per tier, not one
        # per slice — is what makes "bump the version to re-queue that tier" a mechanism
        # rather than a claim (ADR 0175). The other two columns and the shot geometry are
        # untouched, so a model swap never re-measures a frame.
        _invalidate_stale_tiers(store, req.tiers)
        job_id = req.job_id or f"{VISUAL_JOB_KIND}-{uuid4().hex}"
        job = store.create_job(
            job_id,
            kind=VISUAL_JOB_KIND,
            payload={
                "assetIds": asset_ids,
                "cursor": 0,
                "deepCursor": 0,
                "explicit": explicit,
            },
        )
        _log.info(
            "ACT visual index job start: project=%s job=%s assets=%d order=%s tiers=%s",
            req.project_id,
            job.id,
            len(asset_ids),
            req.priority,
            ",".join(req.tiers),
        )
        return job

    def _invalidate_stale_tiers(store: BrainStore, tiers: Sequence[LedgerTierName]) -> None:
        """Null every requested tier's column wherever an older version produced it.

        Best-effort: a ledger that cannot be invalidated is a re-run that costs money, not
        a job that must fail, and the tier's own resume check still refuses to trust a
        version it does not recognise.
        """
        versions: dict[str, int] = {
            "measured": TIER0_VERSION,
            "labelled": TIER1_VERSION,
            "described": TIER2_VERSION,
        }
        for tier in tiers:
            try:
                cleared = store.clear_stale_shot_tier(tier, versions[tier])
            except BrainError as exc:  # pragma: no cover - unknown tier is a 422 upstream
                _log.warning("could not invalidate stale %s rows: %s", tier, exc)
                continue
            if cleared:
                _log.info(
                    "ACT ledger tier re-queued: tier=%s version=%d cleared=%d",
                    tier,
                    versions[tier],
                    cleared,
                )

    #: The two passes a built-in index job makes over its worklist. Tier 0 sweeps the WHOLE
    #: worklist before the slow tiers start anywhere (plan §8.2), so cheap facts exist for
    #: every asset before any single asset gets described.
    MEASURED_PHASE = "measured"
    DEEP_PHASE = "deep"
    #: Why tiers 1 and 2 are skipped during the first pass. Said out loud, because a
    #: coverage line reading "described 0/61" needs to distinguish "not yet" from "never".
    TIER0_FIRST_REASON = "tier 0 runs across the whole worklist first"

    @dataclass(frozen=True)
    class _SlicePlan:
        """Which pass this slice is, where in the worklist it starts, and what to persist.

        Two cursors, one per pass, because a newly imported asset must preempt at tier 0
        without throwing away how far the slow pass has already got. Appending the new
        asset drops the measured cursor below the worklist length, which flips the job
        back to the measured pass automatically — there is no separate preemption path to
        get wrong, and the deep cursor is exactly where it was when the pass resumes.
        """

        asset_ids: list[str]
        total: int
        phase: str
        cursor: int
        done: bool
        deep_possible: bool
        payload: dict[str, Any]
        progress: float

    def _plan_slice(
        store: BrainStore,
        job: JobRow,
        *,
        deep_possible: bool,
        want_measured: bool,
        max_assets: int,
    ) -> _SlicePlan:
        """Decide this slice's pass and starting cursor, preempting for new imports.

        :param deep_possible: Whether the second pass has anything to do: tier 1 or
            tier 2 has a producer, or this job must record on every asset that the
            embeddings are unavailable. Otherwise the job finishes at the end of the
            measured pass rather than sweeping the worklist a second time doing nothing.
        :param want_measured: Whether the caller asked for tier 0. A request for the slow
            tiers alone skips the measured pass entirely.
        """
        payload = dict(job.payload)
        asset_ids = [str(a) for a in payload.get("assetIds", [])]
        measured_cursor = int(payload.get("cursor", 0))
        # A legacy job (one pass, one cursor) has already run the slow tiers as far as its
        # cursor; starting its deep pass at 0 would re-caption — and re-bill — that prefix.
        deep_cursor = int(payload.get("deepCursor", measured_cursor))
        if not payload.get("explicit"):
            known = [a for a in store.list_assets() if _asset_is_visual(a)]
            seen = set(asset_ids)
            fresh = sorted(
                (a for a in known if a.id not in seen), key=lambda a: (a.created_at, a.id)
            )
            # Most recently imported first, so a burst of imports is measured newest-first.
            asset_ids += [a.id for a in reversed(fresh)]
        payload["assetIds"] = asset_ids
        payload["cursor"] = measured_cursor
        payload["deepCursor"] = deep_cursor
        return _plan_from_payload(payload, deep_possible=deep_possible, want_measured=want_measured)

    def _plan_from_payload(
        payload: dict[str, Any], *, deep_possible: bool, want_measured: bool
    ) -> _SlicePlan:
        """The same decision, from a payload alone — no store, so a slice can re-plan.

        Pure, because a slice that finishes the tier-0 pass mid-call re-plans in place to
        continue into the deep pass; going back to SQLite to ask "what now" would make
        that continuation cost a second connection for an answer already in hand.
        """
        asset_ids = [str(a) for a in payload.get("assetIds", [])]
        total = len(asset_ids)
        measured_cursor = int(payload.get("cursor", 0))
        deep_cursor = int(payload.get("deepCursor", measured_cursor))
        measured_pending = want_measured and measured_cursor < total
        deep_pending = deep_possible and deep_cursor < total
        return _SlicePlan(
            asset_ids=asset_ids,
            total=total,
            phase=MEASURED_PHASE if measured_pending else DEEP_PHASE,
            cursor=measured_cursor if measured_pending else deep_cursor,
            done=not measured_pending and not deep_pending,
            deep_possible=deep_possible,
            payload=payload,
            progress=_job_progress(payload, total, deep_possible),
        )

    def _pass_states(base: dict[str, str], phase: str) -> dict[str, str]:
        """This pass's per-tier disposition, from the job-wide one.

        Two overrides, and they are the two rules a reader of a stalled coverage line
        needs: during the tier-0 pass the slow tiers have not been reached yet (§8.2), and
        tier 2 stands down when memory is short (§8.3). Both are ``skipped``, never
        ``failed`` — neither is an error, and only ``reason`` ends a job.
        """
        states = dict(base)
        if phase == MEASURED_PHASE:
            for tier in ("labelled", "described"):
                if states[tier] == "ok":
                    states[tier] = f"skipped: {TIER0_FIRST_REASON}"
        elif states["described"] == "ok":
            low_memory = index_governor.tier2_skip_reason()
            if low_memory is not None:
                states["described"] = f"skipped: {low_memory}"
        return states

    def _advanced_payload(plan: _SlicePlan, new_cursor: int) -> dict[str, Any]:
        """The job payload with THIS pass's cursor advanced and the other left alone."""
        key = "cursor" if plan.phase == MEASURED_PHASE else "deepCursor"
        return {**plan.payload, key: new_cursor}

    def _job_progress(payload: dict[str, Any], total: int, deep_possible: bool) -> float:
        """Fraction of the job's work done, counting BOTH passes as work.

        A single-cursor progress would jump to 1.0 at the end of the measured pass and
        then sit there for the whole (much longer) deep pass, which reads as a stall.
        """
        if total <= 0:
            return 1.0
        passes = 2 if deep_possible else 1
        advanced = min(int(payload.get("cursor", 0)), total)
        if deep_possible:
            advanced += min(int(payload.get("deepCursor", 0)), total)
        return advanced / (total * passes)

    def _asset_failures(store: BrainStore) -> list[VisualAssetFailure]:
        """Assets whose last preparation attempt failed, for their current bytes."""
        return [
            VisualAssetFailure(asset_id=record.asset_id, reason=record.reason)
            for record in failed_outcomes(store)
        ]

    def _last_visual_job_row(store: BrainStore) -> JobRow | None:
        jobs = [j for j in store.list_jobs() if j.kind == VISUAL_JOB_KIND]
        return jobs[-1] if jobs else None  # list_jobs is oldest-first

    def _embeddings_unavailable_reason(store: BrainStore) -> str | None:
        """Why nothing was embedded, when the last job found embeddings unavailable.

        The job itself ends DONE, so without this the readers of its result say footage
        is "not indexed yet" about footage no further indexing will embed.
        """
        job = _last_visual_job_row(store)
        return None if job is None else job.payload.get(EMBEDDINGS_UNAVAILABLE_KEY)

    def _last_visual_job(store: BrainStore) -> VisualJobStatus | None:
        """The most recent visual-index job's journaled state (plan MI4.3)."""
        job = _last_visual_job_row(store)
        if job is None:
            return None
        return VisualJobStatus(
            job_id=job.id,
            state=job.state,
            progress=job.progress,
            error=job.error,
            cursor=int(job.payload.get("cursor", 0)),
            total=len(job.payload.get("assetIds", [])),
            updated_at=job.updated_at,
        )

    @dataclass(frozen=True)
    class _AssetOutcome:
        """What preparing one asset decided about the job's cursor.

        ``advanced`` is whether the cursor may move past this asset — False while a
        hosted upload is still indexing, so the slice is re-posted to keep polling.
        ``stop_reason`` is a SYSTEMIC failure (an exhausted key ring, a broken index):
        the slice stops at this asset rather than paying for the rest of the worklist.
        """

        item: VisualIndexItem
        advanced: bool
        stop_reason: str | None = None

    def _labelling_outcome(asset_id: str, tiers: dict[str, str]) -> _AssetOutcome:
        """An asset whose built-in tier 1 is still running: not failed, cursor kept."""
        return _AssetOutcome(
            item=VisualIndexItem(
                asset_id=asset_id,
                ok=True,
                reason=TIER1_LABELLING_REASON,
                tiers={**tiers, "labelled": f"pending: {TIER1_LABELLING_REASON}"},
            ),
            advanced=False,
        )

    def _prepare_slice(
        slice_ids: Sequence[str],
        prepare: Callable[[BrainStore, VisualVectorStore, str], _AssetOutcome],
        *,
        resolved_root: Path,
        project_id: str,
        max_workers: int | None = None,
    ) -> tuple[list[VisualIndexItem], int, str | None]:
        """Prepare a slice's assets concurrently, then commit an ordered PREFIX.

        ## Why concurrently

        Preparation was strictly serial and, measured on real projects, ~98% of its wall
        clock was waiting on the understanding provider — 60 photos cost 92.7s against
        about 1.5s of local CPU. The assets are independent, so they are prepared
        together, bounded by ``FRAMEPILOT_VISUAL_INDEX_CONCURRENCY``. Each worker opens
        its OWN brain connection: the store is not thread-safe, but the database is WAL
        with a busy timeout and was designed for exactly this (two request handlers hold
        their own connection already).

        ## Why a prefix, and not "everything that succeeded"

        The job's durable state is a single cursor, so resume is only correct if the
        completed set is a prefix of the worklist. If asset 3 fails while asset 4 has
        already succeeded, the cursor stops at 3 — asset 4's work is persisted and its
        re-run is a cheap no-op (``existing_visual_span_keys``), and correctness does not
        depend on remembering a hole. Concurrency must never make resume ambiguous.

        :returns: ``(items, advanced, stop_reason)`` — all three describe the prefix only.
        """
        # The governor sizes the pool per tier (plan VU8 §8.3): a whole quarter of the
        # machine for the ffmpeg-only tier 0, one worker for the tiers that are dominated
        # by a provider round trip or a resident model. The configured concurrency stays
        # the ceiling, so a machine that was told to index gently still does.
        budget = settings.visual_index_concurrency if max_workers is None else max_workers
        concurrency = max(1, min(budget, settings.visual_index_concurrency, len(slice_ids)))
        outcomes: dict[int, _AssetOutcome] = {}

        def run(index: int) -> tuple[int, _AssetOutcome]:
            with open_brain(resolved_root, project_id) as store:
                return index, prepare(store, VisualVectorStore(store), slice_ids[index])

        if concurrency == 1:
            # One asset, or concurrency switched off: no pool, so a single-asset slice
            # costs exactly what it did before and stack traces stay direct.
            for index in range(len(slice_ids)):
                _, outcomes[index] = run(index)
        else:
            with ThreadPoolExecutor(max_workers=concurrency) as pool:
                for index, outcome in pool.map(run, range(len(slice_ids))):
                    outcomes[index] = outcome

        items: list[VisualIndexItem] = []
        advanced = 0
        stop_reason: str | None = None
        for index in range(len(slice_ids)):
            outcome = outcomes[index]
            if outcome.stop_reason is not None:
                stop_reason = outcome.stop_reason
                break
            items.append(outcome.item)
            if not outcome.advanced:
                break
            advanced += 1
        return items, advanced, stop_reason

    def _journal_outcomes(
        items: Sequence[VisualIndexItem], *, resolved_root: Path, project_id: str
    ) -> None:
        """Persist what happened to each asset, so a failure outlives the response.

        Before this, ``VisualIndexItem`` was returned once over HTTP and dropped — which
        is how a real 55-asset project came to hold ~100 ``done`` jobs, zero index rows,
        and no record anywhere of why. Best-effort: journalling an outcome must never
        fail the slice that produced it.
        """
        if not items:
            return
        try:
            with open_brain(resolved_root, project_id) as store:
                for item in items:
                    asset = store.get_asset(item.asset_id)
                    content_hash = asset.content_sha256 if asset is not None else None
                    if content_hash is None:
                        continue
                    record_asset_outcome(
                        store,
                        item.asset_id,
                        content_hash=content_hash,
                        ok=item.ok,
                        reason=item.reason,
                        indexed=item.indexed,
                        captioned=item.captioned,
                        tiers=item.tiers,
                    )
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            _log.warning("could not journal per-asset outcomes: %s", exc)

    def _tl_still_image_item(
        store: BrainStore,
        vstore: VisualVectorStore,
        still_res: VisualEmbedderResolution,
        asset_id: str,
        resolved_root: Path,
        timeout: float,
    ) -> VisualIndexItem | Pending:
        """Prepare one still photo on the built-in path while TwelveLabs is active.

        TwelveLabs cannot index a still into its video index, so a photo project
        would otherwise be understood by nothing at all even with both keys set.
        The built-in sampler already handles ``is_image``, so a still is embedded
        here and becomes searchable + mappable exactly like a built-in-indexed
        video. Its DESCRIPTION is no longer produced here: tier 2 is a tier of the shot
        ledger now (``_describe_tier2``, VU6), and the caller runs it for the same asset
        immediately afterwards — a photo's summary IS its chapter title in the footage
        map, and without one a photo project's map is sixty identical "Scene 1" rows the
        model cannot tell apart.

        Honest-degrade: without an on-device embedding key the item reports why,
        and the cursor still advances — an unpreparable asset must never freeze
        the assets behind it.

        :raises EmbeddingsUnavailableError: Up to the route, which remembers it for the
            job so the remaining stills are not each decoded to ask a missing service.
        """
        if still_res.client is None:
            return VisualIndexItem(
                asset_id=asset_id,
                ok=False,
                reason=(
                    "still images are not indexable by TwelveLabs and need an "
                    f"on-device embedding key: {still_res.reason}"
                ),
            )
        try:
            return _index_one_asset(
                store,
                vstore,
                still_res.client,
                asset_id,
                resolved_root,
                timeout,
            )
        except EmbeddingsUnavailableError:
            raise
        except (KeyRingExhaustedError, VisualEmbedError) as exc:
            reason = getattr(exc, "last_error", None) or str(exc)
            _log.warning("still-image embed failed: asset=%s reason=%s", asset_id, reason)
            return VisualIndexItem(asset_id=asset_id, ok=False, reason=reason)

    def _tl_labelled_state(embed_res: VisualEmbedderResolution, *, wanted: bool) -> str:
        """Tier 1's disposition for videos on the TwelveLabs route.

        Only the LOCAL pack labels here. The hosted NVIDIA embedder writes the built-in
        backend's vector index, which nothing reads while TwelveLabs owns search, so a
        machine with only an NVIDIA key is told why it has no labels instead of paying for
        vectors no query will touch.
        """
        if not wanted:
            return f"skipped: {NOT_REQUESTED_REASON}"
        if embed_res.local is not None:
            return "ok"
        if embed_res.client is not None:
            return (
                "skipped: tier-1 labels on the TwelveLabs route come from the local embed "
                "pack; the hosted embedder indexes the built-in backend only"
            )
        return f"skipped: {embed_res.reason or 'no tier-1 producer'}"

    def _tl_described_state(producer: Tier2Producer | None, *, wanted: bool) -> str:
        """Tier 2's disposition for videos on the TwelveLabs route.

        Pegasus chapter summaries are not a tier-2 description (they fill the summary and
        nothing else), so "no describer" is said as a skip, never as coverage.
        """
        if not wanted:
            return f"skipped: {NOT_REQUESTED_REASON}"
        if producer is None:
            return (
                "skipped: no describer configured (install the visual-describe pack or set a "
                "caption provider); TwelveLabs chapter summaries stand in"
            )
        low_memory = index_governor.tier2_skip_reason()
        return "ok" if low_memory is None else f"skipped: {low_memory}"

    def _tl_index_slice(
        client: TwelveLabsClient, req: VisualIndexRequest, resolved_root: Path
    ) -> VisualIndexResponse:
        """Index one paced slice through TwelveLabs (the ``twelveLabsKey`` backend).

        Mirrors the built-in route's journaled-job pacing (``_resolve_visual_job``
        + cursor), but each asset is uploaded to a TwelveLabs index and its
        ``video_id`` recorded in the brain. An asset still measuring, uploading or
        indexing does NOT advance the cursor — the slice is re-posted (like the built-in
        loop) until every asset is terminal. Honest-unavailable: an auth failure reports
        ``invalid_api_key``; other API failures surface their message; no key never
        reaches here.

        Once a video's TwelveLabs outcome is terminal, the ledger's own tiers 1 and 2 run
        for it, with the local embed pack and the configured describer. TwelveLabs search
        does not replace them (ADR 0175: Pegasus is an optional tier-2 producer only).
        When this route skipped them, three real projects held 272 "described" shots out
        of 273, every one a Pegasus chapter summary with no subject, action, setting or
        camera, and not one labelled shot. The hosted NVIDIA embedder still never runs
        here: it writes the built-in vector index, and on this route TwelveLabs owns search.

        Those three "still working" states surface ONLY as an un-advanced item (its
        ``reason`` is ``measuring``/``uploading``/``indexing``), never as the response's
        ``reason``: the host's loop treats a response-level reason on a not-done slice as
        terminal (``visual-index-client.ts``), and these are the opposite of terminal.
        """
        # The governor's pause, on this route too (plan VU8 §8.3). "Hosted means network"
        # is true for tiers 1 and 2 and FALSE for tier 0: the measurement below is a local
        # ffmpeg decode, and without this wait a TwelveLabs user's export competed for
        # cores with it — the exact symptom the governor exists to remove, on the one route
        # that skipped it. Waited before the brain is opened, like the built-in route.
        index_governor.wait_until_clear()
        # The ledger's producers, resolved once per slice with the built-in route's
        # preference order: an installed local pack beats a hosted key, because it needs
        # neither the key nor the network. Both resolvers share the process HTTP client,
        # so resolving costs no connection. Stills use them for everything (TwelveLabs
        # cannot index a photo); videos use them for tiers 1 and 2 only.
        describe_pack = parse_pack_handle(
            req.visual_describe_pack or settings.visual_describe_pack,
            require=(CAPABILITY_DESCRIBE,),
        )
        provider = req.caption_provider
        describe_producer: Tier2Producer | None = (
            LocalVisualDescribeClient(describe_pack)
            if describe_pack is not None
            else resolve_describer(
                CaptionProviderConfig(
                    kind=provider.kind,
                    model=provider.model,
                    api_key=provider.api_key,
                    base_url=provider.base_url,
                )
                if provider is not None
                else None
            ).describer
        )
        embed_res = resolve_visual_embedder(
            req.nvidia_keys or settings.nvidia_embeddings_keys,
            pack=parse_pack_handle(
                req.visual_embed_pack or settings.visual_embed_pack,
                require=(CAPABILITY_EMBED, CAPABILITY_TEXT),
            ),
            # The job's first call; its slice of stills would otherwise ask together.
            first_request_alone=req.job_id is None,
        )
        # Tier 0 is the floor under EVERY backend, hosted included (ADR 0175): the hosted
        # index answers questions about footage, but nothing in it is a measurement the
        # local solvers can read, and it is gone the moment the key is.
        want_measured = "measured" in req.tiers
        tier_states = {
            "measured": "ok" if want_measured else f"skipped: {NOT_REQUESTED_REASON}",
            "labelled": _tl_labelled_state(embed_res, wanted="labelled" in req.tiers),
            "described": _tl_described_state(describe_producer, wanted="described" in req.tiers),
        }
        tl_captions_reason = (
            None
            if tier_states["described"] == "ok"
            else tier_states["described"].removeprefix("skipped: ")
        )
        # Phase 1 — resolve/create the job + ensure the project's TL index exists.
        try:
            with open_brain(resolved_root, req.project_id) as store:
                sweep_interrupted_jobs_once(store, req.project_id)
                job = _resolve_visual_job(store, req, require_existing=True)
                asset_ids = [str(a) for a in job.payload.get("assetIds", [])]
                cursor = int(job.payload.get("cursor", 0))
                total = len(asset_ids)
                if job.payload.get("cancelled"):
                    return VisualIndexResponse(
                        available=True,
                        reason="cancelled",
                        job_id=job.id,
                        cursor=cursor,
                        total=total,
                        tiers=tier_states,
                        coverage=store.tier_coverage(asset_ids),
                    )
                if cursor >= total:
                    store.update_job(job.id, state=JobState.DONE, progress=1.0)
                    return VisualIndexResponse(
                        available=True,
                        job_id=job.id,
                        cursor=cursor,
                        total=total,
                        done=True,
                        tiers=tier_states,
                        coverage=store.tier_coverage(asset_ids),
                    )
                store.update_job(
                    job.id, state=JobState.RUNNING, progress=cursor / total if total else 1.0
                )
                # Whether THIS slice establishes that the key can use the index (a new
                # index, a legacy one checked now, or a rebind after a key change). Only
                # an index that was NOT checked this slice may be re-checked on the next
                # one when a call says it is unreadable — at most one rebind per slice.
                index_checked_this_slice = (
                    read_index_key_fingerprint(store) != client.key_fingerprint
                )
                index_id = bind_index(client, store, project_id=req.project_id)
        except TwelveLabsAuthError:
            return VisualIndexResponse(available=True, reason="invalid_api_key")
        except TwelveLabsError as exc:
            return VisualIndexResponse(available=True, reason=str(exc))
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualIndexResponse(available=False, reason=str(exc))

        # Phase 2 — upload/poll this slice's assets. An asset still indexing stops
        # the slice without advancing past it (resumable); the caller re-posts.
        slice_ids = asset_ids[cursor : cursor + req.max_assets]
        timeout = float(settings.asset_media_timeout_seconds)
        # Stills never reach TwelveLabs (see `_asset_is_still_image`); they are
        # embedded on the built-in path instead, so the hosted key does not withdraw
        # image understanding from a photo project.
        # Journaled on the job, not counted per slice: a slice is one asset by
        # default (`DEFAULT_VISUAL_SLICE`), so a per-slice counter could never
        # reach the bound and a broken index would upload every asset in the
        # project one call at a time.
        consecutive_failures = int(job.payload.get("consecutiveFailures", 0))
        # Assets TwelveLabs refused for what the FILE is (a remembered `rejected`
        # mapping). Kept beside the items rather than on them so the response schema is
        # unchanged; filled from the slice's worker threads, hence the lock.
        rejected_ids: set[str] = set()
        rejected_lock = threading.Lock()
        #: Why the embeddings service cannot embed this job's stills, once one asset has
        #: found out. At most one distinct reason; a list so the workers can append.
        embeddings_off: list[str] = [
            str(reason) for reason in (job.payload.get(EMBEDDINGS_UNAVAILABLE_KEY),) if reason
        ]

        def prepare_hosted(
            store: BrainStore, vstore: VisualVectorStore, asset_id: str
        ) -> _AssetOutcome:
            # Measured first, and its failure is NEVER the hosted arm's failure: a local
            # ffmpeg problem must not count toward `TL_CONSECUTIVE_FAILURE_LIMIT` and stop
            # a paid upload run. It is reported in `tiers` instead.
            tier0 = (
                _measure_tier0(store, asset_id, resolved_root, timeout)
                if want_measured
                else _TierOutcome("skipped", NOT_REQUESTED_REASON)
            )
            tiers = {**tier_states, "measured": tier0.label()}
            if not tier0.complete:
                # Tier 0 is still decoding on its own thread: keep the cursor here and
                # leave TwelveLabs alone until it finishes. Running the hosted step
                # alongside would be worse than waiting — a terminal TwelveLabs failure
                # is recorded as a `failed` mapping, which the next slice reads as
                # "upload afresh", so every re-post until the measurement finished would
                # send the whole file again. Not a failure, so it counts toward nothing.
                return _AssetOutcome(
                    item=VisualIndexItem(
                        asset_id=asset_id, ok=True, reason=tier0.reason, tiers=tiers
                    ),
                    advanced=False,
                )
            asset = store.get_asset(asset_id)
            if asset is None:
                return _AssetOutcome(
                    item=VisualIndexItem(
                        asset_id=asset_id,
                        ok=False,
                        reason="asset not known to brain",
                        tiers=tiers,
                    ),
                    advanced=True,
                )
            if _asset_is_still_image(asset):
                # The routing decision the reported defect turned on. Logged per asset so
                # the next instance of this class of failure is diagnosable from the log
                # alone, without reading the source.
                _log.debug(
                    "visual index route: asset=%s kind=still → on-device (TwelveLabs "
                    "cannot index a photo)",
                    asset_id,
                )
                still_item: VisualIndexItem | Pending
                try:
                    still_item = (
                        VisualIndexItem(asset_id=asset_id, ok=False, reason=embeddings_off[0])
                        if embeddings_off
                        else _tl_still_image_item(
                            store, vstore, embed_res, asset_id, resolved_root, timeout
                        )
                    )
                except EmbeddingsUnavailableError as exc:
                    _log.warning("still-image embedding is off for this job: %s", exc)
                    embeddings_off.append(str(exc))
                    still_item = VisualIndexItem(
                        asset_id=asset_id, ok=False, reason=embeddings_off[0]
                    )
                if isinstance(still_item, Pending):
                    return _labelling_outcome(asset_id, tiers)
                if still_item.reason in embeddings_off:
                    tiers = {**tiers, "labelled": f"skipped: {embeddings_off[0]}"}
                # A still is the one asset the hosted backend cannot describe at all, so
                # tier 2 runs locally for it — the same producer the built-in route uses,
                # writing the same `shots.described` rows.
                if describe_producer is not None:
                    tier2 = _describe_tier2(
                        store, describe_producer, asset_id, resolved_root, timeout
                    )
                    tiers = {**tiers, "described": tier2.label()}
                    still_item.captioned = tier2.shots
                still_item.tiers = tiers
                return _AssetOutcome(item=still_item, advanced=True)

            def _with_ledger_tiers(item: VisualIndexItem) -> _AssetOutcome:
                """Tiers 1 and 2 for a video TwelveLabs has finished with, either way.

                Run on every terminal outcome, a refusal included: a file TwelveLabs will
                not take for its size can still be labelled and described on this machine.
                The item's ``ok`` stays the hosted arm's verdict; a tier's own failure is
                reported in ``tiers``, like tier 0's. An asset whose tier-2 budget expired
                keeps the cursor, exactly as on the built-in route.
                """
                advanced = True
                if tier_states["labelled"] == "ok" and embed_res.local is not None:
                    tier1 = _label_tier1_local(
                        store, embed_res.local, asset_id, resolved_root, timeout
                    )
                    item.tiers = {**item.tiers, "labelled": tier1.label()}
                    if not tier1.complete:
                        # Tier 2 waits, as on the built-in route: two local models at once
                        # is what the governor exists to prevent.
                        return _AssetOutcome(item=item, advanced=False)
                if tier_states["described"] == "ok" and describe_producer is not None:
                    tier2 = _describe_tier2(
                        store, describe_producer, asset_id, resolved_root, timeout
                    )
                    item.tiers = {**item.tiers, "described": tier2.label()}
                    item.captioned = tier2.shots
                    advanced = tier2.complete
                return _AssetOutcome(item=item, advanced=advanced)

            try:
                media_path = resolve_media_within(resolved_root, asset.path)
            except PathTraversalError as exc:
                return _AssetOutcome(
                    item=VisualIndexItem(asset_id=asset_id, ok=False, reason=str(exc), tiers=tiers),
                    advanced=True,
                )
            content_hash = asset.content_sha256 or _sha256_file(media_path)

            def _send(idx: str, path: Path) -> str:
                # Runs on the `SliceWork` thread: the file and the network only, never the
                # brain (the mapping is written by the slice that collects the task id).
                # Classified here, not up front: only a fresh upload needs it, and a
                # probe-less asset would otherwise pay an ffprobe on every slice.
                audio_only = _audio_only_media(asset, path, timeout)
                if audio_only is None:
                    return client.create_index_task(idx, path)
                carrier_timeout = max(
                    timeout,
                    (audio_only.duration_seconds or 0.0) * _TL_CARRIER_SECONDS_PER_MEDIA_SECOND,
                )
                _log.info(
                    "ACT twelvelabs audio-only asset → black-picture carrier: asset=%s file=%s",
                    asset_id,
                    path.name,
                )
                # A temp dir, never beside the media: the footage folder is the user's.
                with tempfile.TemporaryDirectory(prefix="framepilot-tl-carrier-") as tmp:
                    carrier = Path(tmp) / f"{path.stem}.mp4"
                    try:
                        wrap_audio_in_video(path, carrier, timeout=carrier_timeout)
                    except FFmpegError as exc:
                        raise TwelveLabsError(
                            f"Could not prepare {path.name} for TwelveLabs: {exc}"
                        ) from exc
                    return client.create_index_task(idx, carrier)

            def _upload(idx: str = index_id, path: Path = media_path) -> str | Pending:
                # The upload is minutes for a long source (a 1.05 GB file is 100 x 10 MB
                # chunks, 5.3 min on the measured link) and scales with the user's
                # bandwidth, so it runs on its own thread. This slice waits on it for the
                # poll budget; a later slice's call collects the SAME upload. Keyed by the
                # bytes as well as the asset, so a file re-exported mid-upload is uploaded
                # anew rather than answered with the old bytes' task.
                return slice_work.run(
                    ("tl-upload", idx, asset_id, content_hash),
                    lambda: _send(idx, path),
                    budget=TL_SLICE_POLL_BUDGET_SECONDS,
                )

            try:
                outcome = poll_index_asset(
                    client,
                    store,
                    index_id,
                    asset_id,
                    media_path.name,
                    upload=_upload,
                    content_hash=content_hash,
                )
                if outcome.status == TL_REJECTED_STATUS:
                    with rejected_lock:
                        rejected_ids.add(asset_id)
            except TwelveLabsAuthError:
                # Auth is a property of the key, not of this file: every remaining
                # asset would fail identically. Stop the run.
                return _AssetOutcome(
                    item=VisualIndexItem(
                        asset_id=asset_id, ok=False, reason="invalid_api_key", tiers=tiers
                    ),
                    advanced=False,
                    stop_reason="invalid_api_key",
                )
            except TwelveLabsIndexInaccessibleError as exc:
                # The key works; the index it was believed to own does not answer it (deleted,
                # or another account's). Never `invalid_api_key`. If this slice did not just
                # check the index, forget its owner and keep the cursor: the re-post checks
                # it and rebinds. If it did, a second rebind would only loop — stop and say so.
                reason = str(exc)
                _log.warning(
                    "twelvelabs index not readable mid-slice: asset=%s index=%s checked=%s",
                    asset_id,
                    index_id,
                    index_checked_this_slice,
                )
                item = VisualIndexItem(asset_id=asset_id, ok=False, reason=reason, tiers=tiers)
                if index_checked_this_slice:
                    return _AssetOutcome(item=item, advanced=False, stop_reason=reason)
                forget_index_key_fingerprint(store)
                return _AssetOutcome(item=item, advanced=False)
            except TwelveLabsError as exc:
                # One asset the provider could not take this time must NOT freeze the
                # project. Before this, any TwelveLabsError broke the slice without
                # advancing the cursor, so every re-post hit the same asset again and
                # coverage stayed at 0/N forever — the reported defect. Record it as
                # failed (the next job retries it — it may be transient) and advance; a
                # RUN of them is caught below. A refusal of the FILE itself never lands
                # here: `poll_index_asset` remembers it as `rejected` and returns it.
                reason = str(exc)
                # A request that failed while polling an upload TwelveLabs already holds
                # leaves that upload's task in the mapping: the next job resumes the poll.
                # Writing `failed` here would drop the task, so the next job uploaded the
                # whole file again (a 228 MB clip, after one poll read timed out).
                mapping = read_video_mapping(store, asset_id)
                in_flight = (
                    mapping is not None
                    and mapping.content_hash == content_hash
                    and mapping.task_id is not None
                    and mapping.status not in ("ready", "failed", TL_REJECTED_STATUS)
                )
                if not in_flight:
                    store_video_mapping(store, asset_id, content_hash=content_hash, status="failed")
                _log.warning(
                    "twelvelabs index asset failed: asset=%s reason=%s upload_kept=%s",
                    asset_id,
                    reason,
                    in_flight,
                )
                return _with_ledger_tiers(
                    VisualIndexItem(asset_id=asset_id, ok=False, reason=reason, tiers=tiers)
                )
            item = VisualIndexItem(
                asset_id=asset_id,
                ok=outcome.ok,
                indexed=outcome.newly_indexed,
                reason=outcome.reason,
                tiers=tiers,
            )
            if not outcome.advanced:
                # Still uploading or indexing — yield the slice and keep the cursor, so the
                # caller's re-post keeps polling this asset rather than skipping it. The
                # ledger tiers wait for a terminal outcome rather than racing the upload.
                return _AssetOutcome(item=item, advanced=False)
            return _with_ledger_tiers(item)

        try:
            items, advanced, stop_reason = _prepare_slice(
                slice_ids,
                prepare_hosted,
                resolved_root=resolved_root,
                project_id=req.project_id,
            )
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualIndexResponse(available=False, reason=str(exc))
        indexed = sum(item.indexed for item in items)
        _journal_outcomes(items, resolved_root=resolved_root, project_id=req.project_id)
        # A RUN of refusals is a bad index, account, or network — not a bad file — and
        # continuing would upload (and bill for) every remaining asset just to fail
        # identically. Counted over the committed prefix and carried on the job, because
        # a slice is one asset by default: a per-slice counter could never reach the bound.
        for position, item in enumerate(items[:advanced]):
            if item.asset_id in rejected_ids:
                # Neither evidence of a broken index nor of a working one: leave the run
                # count exactly where it was.
                continue
            if item.reason in embeddings_off:
                # Another service's outage says nothing about this index. Counted, three
                # photos in a row stopped the job in front of the footage behind them.
                continue
            consecutive_failures = 0 if item.ok else consecutive_failures + 1
            if not item.ok and consecutive_failures >= TL_CONSECUTIVE_FAILURE_LIMIT:
                stop_reason = item.reason
                advanced = position + 1
                items = items[:advanced]
                break

        # A slice that indexed NOTHING is not a slice that succeeded.
        #
        # `stop_reason` is only set once `TL_CONSECUTIVE_FAILURE_LIMIT` consecutive
        # assets fail, so a batch of one — the common case — could never reach it: the
        # cursor advanced past the failure and the job was filed DONE at progress 1.0 in
        # 14-20ms having written zero shots. The desktop enroller decides whether to
        # retry from exactly that state (`main.ts`), so those assets were remembered as
        # enrolled permanently and never measured again. Every processed asset failing
        # is a terminal condition of its own, whatever the consecutive count says.
        #
        # Except mid-job when every failure was a REJECTED file: that is a property of
        # those files, so the run moves on to the assets behind them (a re-run answers
        # them from the brain, instantly and without uploading). Once the worklist is
        # exhausted the rule applies again, so a job — a one-asset transcribe above all —
        # never ends `done` having indexed nothing, and its `reason` is the sentence that
        # says why (the desktop shows `last.reason` verbatim).
        #
        # Mid-job, one failed asset is NOT that condition. A slice is one asset by
        # default, so applying the rule mid-job made every failure terminal: one poll
        # read timeout on the first of 11 assets stopped the job, and the other 10 were
        # never tried. Mid-job, the run-of-failures bound above decides; the failures are
        # carried on the job, and the job that reaches the end of its worklist with any
        # of them is FAILED, not done, so the enroller hands the ids back for a retry
        # (the assets that did index answer that retry from the brain, without uploading).
        processed = items[:advanced]
        failed_count = sum(1 for item in processed if not item.ok)
        job_failures = [
            *job.payload.get("failedAssets", []),
            *(
                {"assetId": item.asset_id, "reason": item.reason}
                for item in processed
                if not item.ok and item.asset_id not in rejected_ids
            ),
        ]
        more_to_do = cursor + advanced < total
        if stop_reason is None and not more_to_do:
            if processed and failed_count == len(processed):
                stop_reason = processed[-1].reason or "every asset in this slice failed to index"
            elif job_failures:
                stop_reason = (
                    f"{len(job_failures)} of {total} assets failed to index; last: "
                    f"{job_failures[-1]['reason'] or 'no reason given'}"
                )

        # Phase 3 — persist the advanced cursor + terminal state.
        new_cursor = cursor + advanced
        done = new_cursor >= total and stop_reason is None
        coverage: LedgerCoverage | None = None
        try:
            with open_brain(resolved_root, req.project_id) as store:
                store.update_job(
                    job.id,
                    # A job that stopped on a provider error is FAILED, not
                    # "running". It sat at `running` 0% for three retries in the
                    # reported defect, so the panel showed a blue progress badge
                    # for work that had already given up.
                    state=(
                        JobState.FAILED
                        if stop_reason is not None
                        else JobState.DONE
                        if done
                        else JobState.RUNNING
                    ),
                    progress=new_cursor / total if total else 1.0,
                    payload={
                        **job.payload,
                        "cursor": new_cursor,
                        "consecutiveFailures": consecutive_failures,
                        "failedAssets": job_failures,
                        **(
                            {EMBEDDINGS_UNAVAILABLE_KEY: embeddings_off[0]}
                            if embeddings_off
                            else {}
                        ),
                    },
                    error=stop_reason,
                )
                coverage = store.tier_coverage(asset_ids)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualIndexResponse(available=False, reason=f"cursor not persisted: {exc}")

        _log.info(
            "ACT twelvelabs index: project=%s job=%s cursor=%d/%d done=%s indexed=%d "
            "failed=%d stopped=%s",
            req.project_id,
            job.id,
            new_cursor,
            total,
            done,
            indexed,
            sum(1 for item in items if not item.ok),
            stop_reason or "-",
        )
        return VisualIndexResponse(
            available=True,
            reason=stop_reason,
            job_id=job.id,
            cursor=new_cursor,
            total=total,
            done=done,
            indexed=indexed,
            failed=failed_count,
            captions_reason=tl_captions_reason,
            tiers=tier_states,
            coverage=coverage,
            items=items,
        )

    @app.post("/brain/visual/index", response_model=VisualIndexResponse)
    def brain_visual_index_route(req: VisualIndexRequest) -> VisualIndexResponse:
        """Index a project's footage one bounded slice per call (plan MI4.1).

        The paced-slice journaled-job pattern (copying ``/analyze/batch``, not a
        background worker): each call resolves/advances a durable job, processes
        up to ``maxAssets`` assets (sample → embed → optionally caption → store),
        persists the advanced cursor, and returns ``{jobId, cursor, total, done}``;
        the caller re-posts until ``done``. Idempotent + resumable via
        ``existing_visual_span_keys``; cancellable via the payload flag. Honest-
        unavailable: no sandbox root, no embedding key, or a mid-batch key
        exhaustion all report a typed ``reason`` instead of crashing. Keys are
        never logged.

        ## How long one call may take

        Bounded by per-step budgets, not by the media. A step whose cost scales with
        the file — tier 0's whole-file decode, a TwelveLabs upload — is started by a
        slice on its own thread (``SliceWork``) and waited on for a budget
        (:data:`TIER0_SLICE_WAIT_SECONDS`, :data:`TIER1_SLICE_WAIT_SECONDS` for the
        built-in tier 1's scene detection, sampling and embedding, then
        :data:`~framepilot_engine.brain.twelvelabs_index.TL_SLICE_POLL_BUDGET_SECONDS`
        for the upload and the same again for task polling; tier 2 has its own
        per-asset budget). Still running when the budget expires, the asset keeps the
        cursor and the next call collects the same work. So a TwelveLabs call costs
        tens of seconds whatever the file's length or the user's bandwidth. Before, a
        58:51, 1.05 GB source held one request open through a 72.7 s decode (which
        failed its flat 60 s bound) and a 5.3-minute upload, the host gave up at 300 s,
        and the asset was never indexed.
        """
        with _visual_index_lock(req.project_id):
            root = settings.projects_root
            if root is None:
                return VisualIndexResponse(
                    available=False,
                    reason="Visual indexing journals jobs in the brain, which requires a "
                    "configured sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
                )
            # TwelveLabs backend: when a key is configured, delegate understanding to
            # the hosted index instead of the built-in NVIDIA-embed pipeline.
            tl = resolve_twelvelabs(req.twelve_labs_key or settings.twelvelabs_api_key)
            _log.info(
                "ACT visual index backend: project=%s backend=%s",
                req.project_id,
                "twelvelabs" if tl.client is not None else "builtin",
            )
            if tl.client is not None:
                return _tl_index_slice(tl.client, req, root.resolve())
            # Tier 0 is the floor under every backend: ffmpeg is a hard dependency, so it
            # runs with no key, no model and no network. There is DELIBERATELY no early
            # return when the hosted tiers cannot be resolved — that short circuit is why
            # a default install indexed nothing at all, and why ten recorded golden runs
            # never once called a footage surface (ADR 0175). A tier that cannot run is
            # recorded as absent coverage.
            want_measured = "measured" in req.tiers
            want_labelled = "labelled" in req.tiers
            want_described = "described" in req.tiers
            # The local pack is resolved from the handle the host supplied (or the env
            # fallback) and wins over the hosted arm — see `resolve_visual_embedder`. A
            # malformed handle is "no pack", never a failed slice: a machine WITH a pack
            # must never index less than a machine without one.
            visual_pack = parse_pack_handle(
                req.visual_embed_pack or settings.visual_embed_pack,
                require=(CAPABILITY_EMBED, CAPABILITY_TEXT),
            )

            def _job_embedder(job: JobRow) -> VisualEmbedderResolution:
                """The embedder for this job, honouring what an earlier slice learned."""
                if not want_labelled:
                    return VisualEmbedderResolution(client=None, reason=NOT_REQUESTED_REASON)
                resolution = resolve_visual_embedder(
                    req.nvidia_keys or settings.nvidia_embeddings_keys,
                    pack=visual_pack,
                    first_request_alone=not job.payload.get("deepCursor"),
                )
                unavailable_reason = job.payload.get(EMBEDDINGS_UNAVAILABLE_KEY)
                if unavailable_reason is None or resolution.local is not None:
                    return resolution
                return VisualEmbedderResolution(client=None, reason=str(unavailable_reason))

            caption_config = (
                CaptionProviderConfig(
                    kind=req.caption_provider.kind,
                    model=req.caption_provider.model,
                    api_key=req.caption_provider.api_key,
                    base_url=req.caption_provider.base_url,
                )
                if req.caption_provider is not None and want_described
                else None
            )
            # The local tier-2 pack wins over the hosted provider for the same three
            # reasons the tier-1 pack wins over NVIDIA: no key, no frame leaves the
            # machine, and the answer is free. A malformed handle is "no pack", never a
            # failed slice.
            describe_pack = (
                parse_pack_handle(
                    req.visual_describe_pack or settings.visual_describe_pack,
                    require=(CAPABILITY_DESCRIBE,),
                )
                if want_described
                else None
            )
            local_describer = (
                LocalVisualDescribeClient(describe_pack) if describe_pack is not None else None
            )
            describer_res = (
                DescriberResolution(describer=None, reason=NOT_REQUESTED_REASON)
                if not want_described
                else DescriberResolution(describer=None)
                if local_describer is not None
                else resolve_describer(caption_config)
            )
            if local_describer is not None:
                _log.info(
                    "ACT visual describer resolved: backend=local pack=%s",
                    local_describer.pack_id,
                )
            describe_producer: Tier2Producer | None = (
                local_describer if local_describer is not None else describer_res.describer
            )
            resolved_root = root.resolve()
            # Tier 2 no longer rides on the hosted embed pass. It is a tier of the shot
            # ledger with two producers of its own (VU6), so a machine with the local pack
            # and no key describes its footage, and a machine with a vision key and no
            # embedding key does too. Neither depends on tier 1 any more.
            tier_states = {
                "measured": "ok" if want_measured else f"skipped: {NOT_REQUESTED_REASON}",
                "described": (
                    "ok"
                    if describe_producer is not None
                    else f"skipped: {describer_res.reason or NO_VISION_PRODUCER_REASON}"
                ),
            }

            def _tiered(
                response: VisualIndexResponse, *, override: dict[str, str] | None = None
            ) -> VisualIndexResponse:
                """Attach this slice's per-tier disposition to any response it returns.

                Deliberately NOT in ``reason``: on this route ``reason`` is a TERMINAL
                signal — the host's paced loop stops re-posting the moment it is set
                (``visual-index-client.ts``: "a reason on an available, not-done slice is
                a terminal signal"). A skipped tier is the opposite of terminal, so it
                belongs in ``tiers``, which is exactly the field the host added to read it.
                Writing "no_api_key" into ``reason`` and ending the job is the defect this
                task removes; writing "labelled skipped" there would reintroduce it under
                a friendlier name.
                """
                response.tiers = override if override is not None else tier_states
                return response

            # The governor's pause (plan VU8 §8.3). Waited out BEFORE the brain is opened,
            # so a slice deferred behind an export never holds a SQLite handle while it
            # waits, and the host's delay-free paced loop is throttled to one poll every
            # couple of seconds instead of spinning for the length of the render.
            deferred = index_governor.wait_until_clear()

            # Phase 1 — resolve/create the job, read its worklist + cursors. Opened and
            # CLOSED before any sampling so the per-slice connection never contends.
            try:
                with open_brain(resolved_root, req.project_id) as store:
                    sweep_interrupted_jobs_once(store, req.project_id)
                    job = _resolve_visual_job(store, req)
                    embedder_res = _job_embedder(job)
                    tier_states["labelled"] = (
                        "ok"
                        if embedder_res.available
                        else f"skipped: {embedder_res.reason or 'no embedder'}"
                    )
                    plan = _plan_slice(
                        store,
                        job,
                        deep_possible=embedder_res.available
                        or describe_producer is not None
                        or EMBEDDINGS_UNAVAILABLE_KEY in job.payload,
                        want_measured=want_measured,
                        max_assets=req.max_assets,
                    )
                    asset_ids, total = plan.asset_ids, plan.total
                    cursor = plan.cursor
                    if job.payload.get("cancelled"):
                        return _tiered(
                            VisualIndexResponse(
                                available=True,
                                reason="cancelled",
                                job_id=job.id,
                                cursor=cursor,
                                total=total,
                                coverage=store.tier_coverage(asset_ids),
                            )
                        )
                    if deferred is not None:
                        # NOT a `reason`: on this route `reason` is the host loop's
                        # terminal signal, and "your export is running" is the opposite of
                        # terminal. The pause is a per-tier skip, which is exactly what
                        # `tiers` is for, and the cursors do not move.
                        _log.debug("visual index slice deferred: %s", deferred)
                        return _tiered(
                            VisualIndexResponse(
                                available=True,
                                job_id=job.id,
                                cursor=cursor,
                                total=total,
                                coverage=store.tier_coverage(asset_ids),
                            ),
                            override={tier: f"skipped: {deferred}" for tier in tier_states},
                        )
                    if plan.done:
                        store.update_job(job.id, state=JobState.DONE, progress=1.0)
                        return _tiered(
                            VisualIndexResponse(
                                available=True,
                                job_id=job.id,
                                cursor=cursor,
                                total=total,
                                done=True,
                                coverage=store.tier_coverage(asset_ids),
                            )
                        )
                    store.update_job(
                        job.id, state=JobState.RUNNING, progress=plan.progress, payload=plan.payload
                    )
            except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
                return VisualIndexResponse(available=False, reason=str(exc))

            # Phase 2 — index this slice. The assets go together (see `_prepare_slice`);
            # a key exhaustion stops the slice cleanly before advancing past the
            # unprocessed asset, and the cursor only ever advances over a prefix.
            timeout = float(settings.asset_media_timeout_seconds)
            embed_client: VisualEmbedClient | None = embedder_res.client
            local_client: LocalVisualEmbedClient | None = embedder_res.local
            base_states = dict(tier_states)
            current = plan
            #: The tier-2 producer for the CURRENT pass. None during the tier-0 sweep and
            #: whenever the governor has stood tier 2 down for low memory (§8.3), which is
            #: the whole of the scheduling rule as far as this route is concerned.
            slice_describer: Tier2Producer | None = None
            #: Why the embeddings service cannot embed anything, once an asset of this
            #: slice has found out. At most one distinct reason; a list so the workers
            #: can append.
            embeddings_off: list[str] = []

            def prepare_builtin(
                store: BrainStore, vstore: VisualVectorStore, asset_id: str
            ) -> _AssetOutcome:
                # Tier 0 FIRST and unconditionally: it needs neither of the clients
                # resolved above, and running it after them would make the keyless floor
                # depend on the keyed tiers again.
                tier0 = (
                    _measure_tier0(
                        store,
                        asset_id,
                        resolved_root,
                        timeout,
                        # Only the measured pass carries the governor's tier-0 CPU bound
                        # (its pool is `tier_workers("measured")`). The deep pass is sized
                        # for overlapping provider waits, and a tier-0 decode there sits
                        # in front of this asset's tier-1 call: gating it would serialise
                        # the provider calls behind the CPU bound.
                        decode_gate=(
                            _measured_pass_decode_gate if current.phase == MEASURED_PHASE else None
                        ),
                    )
                    if want_measured
                    else _TierOutcome("skipped", NOT_REQUESTED_REASON)
                )
                tiers = {**tier_states, "measured": tier0.label()}
                if not tier0.complete:
                    # Tier 0 is still decoding on its own thread; the next slice collects
                    # it. Tiers 1 and 2 wait with the cursor: tier 2 and the local tier-1
                    # arm work from the shots tier 0 writes, so they would find none yet,
                    # and the cursor cannot advance past an asset whose floor is not laid.
                    return _AssetOutcome(
                        item=VisualIndexItem(
                            asset_id=asset_id, ok=True, reason=tier0.reason, tiers=tiers
                        ),
                        advanced=False,
                    )

                def _with_tier2(item: VisualIndexItem, advanced: bool) -> _AssetOutcome:
                    """Run tier 2 for this asset, after whichever tier-1 arm ran.

                    Tier 2 is INDEPENDENT of tier 1 now: it describes the shots tier 0
                    measured, so it runs on a keyless machine with a local pack, on a
                    machine with a vision key and no embedding key, and on one with both.
                    An asset whose per-asset budget expired keeps the job cursor where it
                    is, so the next slice resumes the same asset rather than advancing past
                    shots nobody has described.
                    """
                    if slice_describer is None:
                        return _AssetOutcome(item=item, advanced=advanced)
                    tier2 = _describe_tier2(
                        store, slice_describer, asset_id, resolved_root, timeout
                    )
                    item.tiers = {**item.tiers, "described": tier2.label()}
                    item.captioned = tier2.shots
                    return _AssetOutcome(item=item, advanced=advanced and tier2.complete)

                if local_client is not None and current.phase != MEASURED_PHASE:
                    # The local arm labels the shots tier 0 just found, in the same slice
                    # and the same brain connection. It never touches the hosted span
                    # pipeline: two vector spaces, two code paths, one project.
                    tier1 = _label_tier1_local(
                        store, local_client, asset_id, resolved_root, timeout
                    )
                    tiers = {**tiers, "labelled": tier1.label()}
                    labelled_item = VisualIndexItem(
                        asset_id=asset_id,
                        ok=tier0.ok and tier1.ok,
                        reason=None if tier1.ok and tier1.complete else tier1.reason,
                        indexed=tier1.shots,
                        tiers=tiers,
                    )
                    if not tier1.complete:
                        # Tier 2 waits: two local models at once is what the governor
                        # exists to prevent.
                        return _AssetOutcome(item=labelled_item, advanced=False)
                    return _with_tier2(labelled_item, advanced=True)

                def _without_embedding(tiers: dict[str, str]) -> _AssetOutcome:
                    """Tier 1 is absent coverage here, not a dead job.

                    The cursor still advances, so a keyless project, and one whose
                    embeddings are unavailable, measures end to end — and, with a
                    describer, describes too.
                    """
                    return _with_tier2(
                        VisualIndexItem(
                            asset_id=asset_id,
                            ok=tier0.ok,
                            reason=None if tier0.ok else tier0.reason,
                            tiers=tiers,
                        ),
                        advanced=True,
                    )

                if embed_client is None or current.phase == MEASURED_PHASE:
                    return _without_embedding(tiers)
                if embeddings_off:
                    return _without_embedding(
                        {**tiers, "labelled": f"skipped: {embeddings_off[0]}"}
                    )
                try:
                    item = _index_one_asset(
                        store,
                        vstore,
                        embed_client,
                        asset_id,
                        resolved_root,
                        timeout,
                    )
                except KeyRingExhaustedError as exc:
                    reason = exc.last_error or EXHAUSTED_REASON
                    _log.warning("Visual index stopped: embedding keys exhausted (%s)", reason)
                    return _AssetOutcome(
                        item=VisualIndexItem(
                            asset_id=asset_id, ok=False, reason=reason, tiers=tiers
                        ),
                        advanced=False,
                        stop_reason=EXHAUSTED_REASON,
                    )
                except EmbeddingsUnavailableError as exc:
                    embeddings_off.append(str(exc))
                    _log.warning("Visual embedding is off for this job: %s", exc)
                    return _without_embedding({**tiers, "labelled": f"skipped: {exc}"})
                except VisualEmbedError as exc:
                    # Non-retryable across every key (bad payload, malformed response) —
                    # rotating keys can't fix it, so stop the slice honestly rather than
                    # crash. The reason is the failure's own: calling it a key problem
                    # sent people to replace keys that worked.
                    reason = str(exc)
                    _log.warning(
                        "Visual index stopped: embedding request failed (%s: %s)",
                        reason,
                        exc.detail or "-",
                    )
                    return _AssetOutcome(
                        item=VisualIndexItem(
                            asset_id=asset_id, ok=False, reason=reason, tiers=tiers
                        ),
                        advanced=False,
                        stop_reason=reason,
                    )
                if isinstance(item, Pending):
                    return _labelling_outcome(asset_id, tiers)
                # `ok` keeps meaning "this asset's indexing produced something", so a
                # tier-0 failure alongside a successful embed does NOT flip it: the tiers
                # degrade independently, and a measured hole is reported as a hole
                # (`tiers`, journaled per asset, and the coverage counts) rather than
                # rewritten as a whole-asset failure. Where tier 0 is the ONLY tier that
                # ran — the keyless and tier-0-pass paths above — its failure IS the asset's.
                item.tiers = tiers
                return _with_tier2(item, advanced=True)

            slice_started = time.monotonic()
            budget = req.max_assets
            payload = plan.payload
            merged: dict[str, VisualIndexItem] = {}
            order: list[str] = []
            indexed = captioned = measured_ok = 0
            stopped: str | None = None
            new_cursor, last_phase = plan.cursor, plan.phase
            # A slice runs ONE bounded pass, and continues into the next pass only when
            # this one has just finished the WHOLE worklist. §8.2 is a rule about ORDER,
            # not about round trips: tier 0 has still covered every asset before the first
            # description either way, and a two-asset project should not need a second
            # HTTP call to be fully indexed. Each pass gets its own ``maxAssets`` budget,
            # so a call still costs at most one pass's worth of wall clock per pass, and
            # at most one transition — a long worklist paces exactly as it did.
            while not current.done and stopped is None:
                slice_ids = current.asset_ids[current.cursor : current.cursor + budget]
                if not slice_ids:
                    break
                tier_states = _pass_states(base_states, current.phase)
                # `_pass_states` is where §8.2 (tier 0 sweeps the worklist first) and §8.3
                # (tier 2 stands down under the low-memory rule) are applied. Reading the
                # disposition it produced, rather than re-deciding here, is what keeps the
                # governor the single scheduling mechanism.
                slice_describer = (
                    describe_producer
                    if current.phase == DEEP_PHASE and tier_states["described"] == "ok"
                    else None
                )
                try:
                    items, completed, stopped = _prepare_slice(
                        slice_ids,
                        prepare_builtin,
                        resolved_root=resolved_root,
                        project_id=req.project_id,
                        # `hosted` must describe what the pass actually DOES, not what
                        # phase it is in. The deep pass is a hosted round trip only when
                        # the NVIDIA embedder is the producer; on a pack-only machine it is
                        # `_label_tier1_local`, a local subprocess with a resident model per
                        # worker. Keying on the phase name gave that four concurrent
                        # workers — precisely the oversubscription `tier_workers` exists to
                        # prevent, on the only install where it matters most.
                        max_workers=index_governor.tier_workers(
                            "measured" if current.phase == MEASURED_PHASE else "labelled",
                            hosted=current.phase == DEEP_PHASE and embedder_res.client is not None,
                        ),
                    )
                except (
                    BrainError,
                    BrainSchemaError,
                    PathTraversalError,
                    OSError,
                    FFmpegError,
                ) as exc:
                    return VisualIndexResponse(available=False, reason=str(exc))
                _journal_outcomes(items, resolved_root=resolved_root, project_id=req.project_id)
                indexed += sum(item.indexed for item in items)
                captioned += sum(item.captioned for item in items)
                measured_ok += sum(1 for item in items if item.tiers.get("measured") == "ok")
                # `items` describes the pass whose cursor this response reports, so a
                # call that ran two passes reports the second one's prefix — the same
                # "items are the advanced prefix" contract resume depends on. The first
                # pass's outcomes are journaled per asset, which is the durable record.
                merged, order = {}, []
                for item in items:
                    if item.asset_id not in merged:
                        order.append(item.asset_id)
                    merged[item.asset_id] = item
                new_cursor = current.cursor + completed
                last_phase = current.phase
                payload = _advanced_payload(current, new_cursor)
                following = _plan_from_payload(
                    payload, deep_possible=plan.deep_possible, want_measured=want_measured
                )
                same_pass = following.phase == current.phase
                current = following
                if completed == 0 or following.done or same_pass:
                    break
                budget = req.max_assets
            items = [merged[asset_id] for asset_id in order]
            if embeddings_off:
                payload = {**payload, EMBEDDINGS_UNAVAILABLE_KEY: embeddings_off[0]}
                tier_states = {**tier_states, "labelled": f"skipped: {embeddings_off[0]}"}

            # Phase 3 — persist the advanced cursors + terminal state; embed captions.
            #
            # Same rule as the hosted arm: a pass whose every asset failed is not done,
            # however far the cursor got, and the reason has to be SET rather than
            # implied — a not-done slice with no reason is one the client re-posts, and
            # the cursor is already at the end.
            failed_count = sum(1 for item in items if not item.ok)
            all_failed_reason = (
                (items[-1].reason or "every asset in this slice failed to index")
                if items and failed_count == len(items)
                else None
            )
            terminal_reason = stopped or all_failed_reason
            done = current.done and terminal_reason is None
            captions_reason = (
                None
                if describe_producer is not None
                else describer_res.reason or NO_VISION_PRODUCER_REASON
            )
            coverage: LedgerCoverage | None = None
            try:
                with open_brain(resolved_root, req.project_id) as store:
                    store.update_job(
                        job.id,
                        # Same honesty rule as the hosted path: a slice that gave
                        # up on an exhausted key ring is FAILED, never "running".
                        state=(
                            JobState.FAILED
                            if terminal_reason is not None
                            else JobState.DONE
                            if done
                            else JobState.RUNNING
                        ),
                        progress=_job_progress(payload, total, plan.deep_possible),
                        payload=payload,
                        error=terminal_reason,
                    )
                    if captioned and (req.project is not None or req.project_path is not None):
                        reindex_project_embeddings(
                            store, load_project_document(req.project_path, req.project)
                        )
                    elif captioned:
                        captions_reason = (
                            "no project document supplied; caption text-embeddings skipped"
                        )
                    if indexed and embedder_res.local is not None:
                        # "This is a repeat of that" is a statement about the whole
                        # project, not one asset, so it is linked once per slice over
                        # everything labelled so far.
                        _link_duplicate_shots(store, asset_ids)
                    coverage = store.tier_coverage(asset_ids)
            except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
                return VisualIndexResponse(available=False, reason=f"cursor not persisted: {exc}")

            # Per-tier counts and a duration, never pixels and never a key (§8.7). This is
            # the line that answers "why has coverage not moved" from a log alone.
            _log.info(
                "ACT visual index slice: project=%s job=%s pass=%s cursor=%d/%d done=%s "
                "measured=%d labelled=%d described=%d failed=%d elapsed=%.2fs stopped=%s",
                req.project_id,
                job.id,
                last_phase,
                new_cursor,
                total,
                done,
                measured_ok,
                indexed,
                captioned,
                sum(1 for item in items if not item.ok),
                time.monotonic() - slice_started,
                stopped or "-",
            )
            return _tiered(
                VisualIndexResponse(
                    available=True,
                    reason=terminal_reason,
                    job_id=job.id,
                    cursor=new_cursor,
                    total=total,
                    done=done,
                    indexed=indexed,
                    failed=failed_count,
                    captioned=captioned,
                    captions_reason=captions_reason,
                    coverage=coverage,
                    items=items,
                )
            )

    @app.post("/brain/visual/index/cancel", response_model=VisualIndexCancelResponse)
    def brain_visual_index_cancel_route(
        req: VisualIndexCancelRequest,
    ) -> VisualIndexCancelResponse:
        """Cancel an in-flight visual-index job (plan MI4.1).

        Journals a ``cancelled`` flag on the job payload and marks it failed; the
        next ``/brain/visual/index`` slice short-circuits on the flag (the work is
        paced across HTTP calls, so there is no background loop to interrupt).
        """
        root = settings.projects_root
        if root is None:
            return VisualIndexCancelResponse(
                available=False,
                reason="projects_root is not configured (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        try:
            with open_brain(root.resolve(), req.project_id) as store:
                job = store.get_job(req.job_id)
                if job is None or job.kind != VISUAL_JOB_KIND:
                    return VisualIndexCancelResponse(
                        available=False,
                        reason=f"No {VISUAL_JOB_KIND} job {req.job_id!r} to cancel.",
                    )
                updated = store.update_job(
                    job.id,
                    state=JobState.FAILED,
                    error="cancelled by user",
                    payload={**job.payload, "cancelled": True},
                )
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualIndexCancelResponse(available=False, reason=str(exc))
        _log.info("ACT visual index cancel: project=%s job=%s", req.project_id, job.id)
        return VisualIndexCancelResponse(available=True, job_id=updated.id, state=updated.state)

    @app.get("/brain/visual/status", response_model=VisualStatusResponse)
    def brain_visual_status_route(projectId: str) -> VisualStatusResponse:
        """Report visual-index coverage, counts, backend, and key/job health (MI4.3).

        Honest-unavailable: no sandbox root or an unusable brain reports
        ``available=False`` with the reason. ``keyConfigured`` is derived from what
        is persisted — the env setting, or a stored TwelveLabs index id, which proves
        a key was used on the index POST (this GET carries no body). The key itself
        is never returned.
        """
        # This GET carries no request body, so the TwelveLabs key (host-owned,
        # forwarded only on the index/search POSTs) is not visible here. Detect a
        # TwelveLabs-backed project from a signal that IS persisted: the project's
        # stored TL index id. Without this, a project indexed via a Settings key
        # (env unset) mislabels its backend as ``sqlite-vec`` and shows the NVIDIA
        # hint even while a TwelveLabs job runs — the "stuck on sqlite-vec" report.
        nvidia_key_configured = bool(parse_keys(settings.nvidia_embeddings_keys))
        env_tl_key = settings.twelvelabs_api_key is not None
        report = brain_status(settings.projects_root, projectId)
        if not report.available or settings.projects_root is None:
            # Brain unopenable: fall back to env-only backend detection.
            if env_tl_key:
                return VisualStatusResponse(
                    available=False,
                    reason=report.reason,
                    backend="twelvelabs",
                    key_configured=True,
                )
            return VisualStatusResponse(
                available=False, reason=report.reason, key_configured=nvidia_key_configured
            )
        try:
            with open_brain(settings.projects_root.resolve(), projectId) as store:
                visual_asset_ids = [a.id for a in store.list_assets() if _asset_is_visual(a)]
                total_assets = len(visual_asset_ids)
                last_job = _last_visual_job(store)
                # Ledger coverage is backend-independent by construction: tier 0 is the
                # floor under the built-in and hosted arms alike, so this line reads the
                # same either way.
                ledger_coverage = store.tier_coverage(visual_asset_ids)
                # A stored TL index id (or the env key) means this project's
                # coverage is TwelveLabs-owned; the built-in vector store is empty.
                tl_active = env_tl_key or read_index_id(store) is not None
                if tl_active:
                    # Coverage is the UNION of both backends. A TwelveLabs project
                    # containing stills has them prepared on the built-in path
                    # (TwelveLabs cannot index a photo), so counting only the
                    # hosted mappings reported 0/61 on an all-photo project even
                    # once every photo was understood.
                    # Only footage in the project's CURRENT index: after a rebind (key
                    # changed), the old index's videos are not this key's to search.
                    hosted = set(video_to_asset_map(store, index_id=read_index_id(store)).values())
                    builtin = store.visual_indexed_asset_ids()
                    indexed = len(hosted | builtin)
                    return VisualStatusResponse(
                        available=True,
                        backend="twelvelabs",
                        counts={"videos": len(hosted), "images": len(builtin - hosted)},
                        indexed_assets=indexed,
                        total_assets=total_assets,
                        failures=_asset_failures(store),
                        # A stored TL index id PROVES a key was used: the desktop
                        # forwards the Settings key on the index/search POSTs and never
                        # via env, so `env_tl_key` alone reported keyConfigured:false on
                        # a project that is fully indexed on TwelveLabs. The agent then
                        # read "no embeddings key configured, search returns nothing"
                        # and stopped asking the footage anything (run a53b7c1f).
                        key_configured=tl_active,
                        coverage=ledger_coverage,
                        last_job=last_job,
                    )
                counts = store.visual_index_counts()
                failures = _asset_failures(store)
                unavailable_reason = _embeddings_unavailable_reason(store)
                backend = VisualVectorStore(store).backend()
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualStatusResponse(
                available=False,
                reason=str(exc),
                backend="twelvelabs" if env_tl_key else None,
                key_configured=True if env_tl_key else nvidia_key_configured,
            )
        return VisualStatusResponse(
            available=True,
            reason=unavailable_reason,
            backend=backend,
            counts=counts,
            indexed_assets=counts["assets"],
            total_assets=total_assets,
            failures=failures,
            key_configured=nvidia_key_configured,
            coverage=ledger_coverage,
            last_job=last_job,
        )

    @app.get("/brain/shots", response_model=ShotLedgerResponse)
    def brain_shots_route(
        projectId: str,
        assetIds: Annotated[list[str] | None, Query()] = None,
        limit: int = DEFAULT_LEDGER_PAGE,
        after: str | None = None,
    ) -> ShotLedgerResponse:
        """One page of the shot ledger — what the run reads instead of looking (ADR 0175).

        The host fetches this once at run start (and after an apply that adds an asset)
        for the assets its timeline references, and projects it onto the timeline as text.
        That is the whole point of the ledger: perception is paid once per asset at import
        and read as words on every turn, so it scales with FOOTAGE rather than decisions.

        Paged and hard-capped at :data:`MAX_LEDGER_PAGE` rows. ``assetIds`` may be repeated
        (``?assetIds=a&assetIds=b``) or comma-joined (``?assetIds=a,b``) — the host client
        sends the second form and a browser sends the first, and a route that understood
        only one of them would silently read one asset named ``"a,b"``. Omitting it reads
        every visual asset the brain knows, which is why the cap is not optional. ``after``
        is the opaque cursor from the previous page's ``nextCursor``. ``digests`` are
        whole-asset aggregates and, like ``pauses``, come back on the first page only.

        Honest-unavailable like every brain surface: no sandbox root, an unopenable brain,
        or a cursor this store did not produce reports ``available=False`` with the reason
        rather than a plausible empty ledger — "no shots" and "could not read the shots"
        are different facts and the agent acts differently on each.
        """
        root = settings.projects_root
        if root is None:
            return ShotLedgerResponse(
                available=False,
                reason="The shot ledger lives in the project brain, which requires a "
                "configured sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        page = max(1, min(limit, MAX_LEDGER_PAGE))
        try:
            with open_brain(root.resolve(), projectId) as store:
                requested = [
                    part.strip()
                    for raw in (assetIds or [])
                    for part in raw.split(",")
                    if part.strip()
                ]
                asset_ids = (
                    list(dict.fromkeys(requested))
                    if requested
                    else [a.id for a in store.list_assets() if _asset_is_visual(a)]
                )
                # One more than the page, so "is there another page" is a fact rather
                # than an inference from a full page (see `next_cursor` below).
                probed = store.list_shots(asset_ids, limit=page + 1, after=after)
                has_more = len(probed) > page
                shots = probed[:page]
                digests: list[LedgerAssetDigest] = []
                pauses: list[SourcePauses] = []
                if after is None:
                    digests, pauses = _read_source_facts(
                        store, asset_ids, store.get_asset_digests(asset_ids), root.resolve()
                    )
                coverage = store.tier_coverage(asset_ids)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return ShotLedgerResponse(available=False, reason=str(exc))
        return ShotLedgerResponse(
            available=True,
            shots=shots,
            digests=digests,
            pauses=pauses,
            coverage=coverage,
            # Only when a further row actually EXISTS. A full page used to emit a cursor
            # unconditionally, so a worklist that is an exact multiple of the page size
            # always cost one extra round trip that came back empty. `page + 1` is fetched
            # above and the extra row trimmed, so this is knowledge rather than a guess.
            next_cursor=shot_cursor(shots[-1]) if has_more else None,
        )

    def _tl_search(
        client: TwelveLabsClient, req: VisualSearchRequest, resolved_root: Path
    ) -> VisualSearchResponse:
        """Serve visual search through TwelveLabs (the ``twelveLabsKey`` backend).

        Asks for the ``visual`` modality only (:data:`VISUAL_SEARCH_OPTIONS`): this route
        answers what is ON SCREEN, and the speech and audio modalities made narrated
        footage answer from its words instead. Ranked clips map straight onto the
        evidence-packet contract (no local vector KNN / FTS). A project doc still
        supplies the clips + transcript used to enrich ``transcriptOverlap`` (plan
        MI5.2). Honest-unavailable: an unindexed
        project reports ``not_indexed``; an auth failure ``invalid_api_key``; a
        transport failure is ``available=False`` so the caller degrades cleanly.
        """
        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)
        try:
            with open_brain(resolved_root, req.project_id) as store:
                # An index made under a different key is another account's: the project
                # is not indexed for THIS key yet (the index run rebinds it).
                index_id = read_usable_index_id(store, client.key_fingerprint)
                video_to_asset = video_to_asset_map(store)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualSearchResponse(available=False, reason=str(exc))
        if index_id is None:
            return VisualSearchResponse(available=True, backend="twelvelabs", reason="not_indexed")
        try:
            clips = client.search(
                index_id, req.query, options=VISUAL_SEARCH_OPTIONS, page_limit=max(req.k, 10)
            )
        except TwelveLabsIndexInaccessibleError:
            return VisualSearchResponse(available=True, backend="twelvelabs", reason="not_indexed")
        except TwelveLabsAuthError:
            return VisualSearchResponse(
                available=True, backend="twelvelabs", reason="invalid_api_key"
            )
        except TwelveLabsError as exc:
            return VisualSearchResponse(available=False, reason=str(exc))

        clips_by_asset: dict[str, list[Any]] = {}
        words: list[Any] = []
        if project_doc is not None:
            for track in project_doc.timeline.tracks:
                for clip in track.clips:
                    clips_by_asset.setdefault(clip.asset_id, []).append(clip)
            words = list(project_doc.transcript)
        packets = clips_to_packets(
            clips,
            video_to_asset=video_to_asset,
            clips_by_asset=clips_by_asset,
            words=words,
            k=req.k,
            asset_ids=req.asset_ids,
        )
        _log.info(
            "ACT twelvelabs search: project=%s clips=%d packets=%d",
            req.project_id,
            len(clips),
            len(packets),
        )
        return VisualSearchResponse(available=True, backend="twelvelabs", packets=packets)

    def _tl_transcribe(
        client: TwelveLabsClient, resolved_root: Path, project_id: str, asset_id: str
    ) -> list[TranscriptWord] | None:
        """TwelveLabs' native transcription for one asset, or ``None`` if not indexed.

        A TwelveLabs API failure raises so the route surfaces it honestly rather than
        silently degrading to a different backend.
        """
        try:
            with open_brain(resolved_root, project_id) as store:
                index_id = read_usable_index_id(store, client.key_fingerprint)
                mapping = read_video_mapping(store, asset_id)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError):
            return None
        if (
            index_id is None
            or mapping is None
            or not mapping.ready_in(index_id)
            or mapping.video_id is None
        ):
            return None
        try:
            words = client.get_transcription(index_id, mapping.video_id)
        except TwelveLabsIndexInaccessibleError:
            # Another account's index: not indexed for this key yet (not a bad key).
            return None
        _log.info(
            "ACT twelvelabs transcribe: project=%s asset=%s → %d words",
            project_id,
            asset_id,
            len(words),
        )
        return [TranscriptWord(word=w.value, start=w.start, end=w.end) for w in words]

    @dataclass(frozen=True)
    class _PegasusFetch:
        """An asset's Pegasus map that has to be asked for: no cache, a live mapping."""

        asset_ref: str
        content_hash: str
        duration_seconds: float | None

    PegasusMap = tuple[list[Any], list[Any], str]

    def _asset_duration(store: BrainStore, asset_id: str) -> float | None:
        """The asset's probed duration, or ``None`` when it has no usable probe."""
        asset = store.get_asset(asset_id)
        if asset is None or asset.probe is None:
            return None
        try:
            return MediaInfo.model_validate(asset.probe).duration_seconds
        except PydanticValidationError:
            return None

    def _pegasus_asset_map(
        client: TwelveLabsClient,
        store: Any,
        asset_id: str,
        *,
        content_hash: str,
        video_id: str | None,
        source_asset_id: str | None,
        index_id: str | None,
        can_fetch: bool,
        refresh: bool,
    ) -> PegasusMap | _PegasusFetch | None:
        """One asset's Pegasus map (asset time): the CACHE is authoritative.

        Cache-first and index-INDEPENDENT (plan FI2.3): a stored map for the current
        ``content_hash`` is served without touching TwelveLabs, so a reopened project
        keeps its map even if the live index/mapping is gone (pruned server-side, a
        lost ``ready`` flag) — the very failure that made the map vanish on reopen.
        This is also what stops the re-billing: unchanged bytes → cache hit → zero
        Pegasus calls; only a genuine miss (new/changed footage) pays.

        A miss can be fetched only when ``can_fetch`` (a ready live mapping with a
        ``video_id``); otherwise ``None`` (no cache, nothing to charge for). ``refresh``
        forces a re-fetch past the cache — the explicit "rebuild" escape hatch, never
        the default. A fetchable miss is returned as a :class:`_PegasusFetch` for
        :func:`_collect_pegasus_map`, which runs it without holding the request.

        Pegasus 1.5 generates from the UPLOADED asset, so a fetch needs
        ``source_asset_id``. Mappings written before that id was persisted fall back to
        looking it up from the index once (``index_id`` + ``video_id``); a mapping we
        cannot resolve is an honest miss rather than a fabricated map.
        """
        if not refresh:
            cached = read_cached_pegasus(store, asset_id, content_hash=content_hash)
            if cached is not None:
                _log.debug("twelvelabs pegasus map cache hit: asset=%s", asset_id)
                return list(cached[0]), list(cached[1]), cached[2]
        if not can_fetch or video_id is None:
            # No cache and no live index to fetch from: honest miss, no API call.
            return None
        asset_ref = source_asset_id
        if asset_ref is None and index_id is not None:
            asset_ref = client.source_asset_id(index_id, video_id)
            if asset_ref is not None:
                # Backfill so the next miss (new bytes) needs no extra round trip.
                store_video_mapping(
                    store,
                    asset_id,
                    content_hash=content_hash,
                    status="ready",
                    video_id=video_id,
                    source_asset_id=asset_ref,
                    index_id=index_id,
                )
        if asset_ref is None:
            _log.info(
                "twelvelabs pegasus map: no uploaded asset id for asset=%s — re-index to map it",
                asset_id,
            )
            return None
        return _PegasusFetch(
            asset_ref=asset_ref,
            content_hash=content_hash,
            duration_seconds=_asset_duration(store, asset_id),
        )

    def _collect_pegasus_map(
        client: TwelveLabsClient,
        store: Any,
        asset_id: str,
        fetch: _PegasusFetch,
        *,
        wait: float,
    ) -> PegasusMap | Pending:
        """Start (or join) one asset's Pegasus map and wait for it at most ``wait`` seconds.

        Pegasus reads the whole video before it answers, so a map takes time in
        proportion to the footage — minutes for an hour of it. The three calls therefore
        run as one :class:`SliceWork` unit, shared by every request that asks while it
        runs, and a request that runs out of ``wait`` gets :data:`PENDING` and leaves the
        work running for the next call to collect. Keyed by the uploaded asset, the bytes
        and :data:`~framepilot_engine.brain.twelvelabs.PEGASUS_MAP_PROMPT_VERSION`, so a
        re-export or a changed prompt is a new map, never the old answer.

        The cache is written HERE, on the request's thread, never on the unit's: the
        store's connection belongs to this thread. Even an empty-but-successful result is
        cached, so an unchanged asset is never re-charged on the next open (plan FI2.3).

        :raises TwelveLabsError: Whatever the unit raised, to the call that collects it —
            the typed errors the routes already degrade on.
        """
        fetched = slice_work.run(
            ("pegasus-map", fetch.asset_ref, fetch.content_hash, PEGASUS_MAP_PROMPT_VERSION),
            lambda: _fetch_pegasus_map(client, fetch),
            budget=wait,
        )
        if isinstance(fetched, Pending):
            return fetched
        chapters, highlights, summary = fetched
        store_cached_pegasus(
            store,
            asset_id,
            content_hash=fetch.content_hash,
            chapters=chapters,
            highlights=highlights,
            summary=summary,
        )
        return list(chapters), list(highlights), summary

    def _fetch_pegasus_map(
        client: TwelveLabsClient, fetch: _PegasusFetch
    ) -> tuple[list[TLChapter], list[TLHighlight], str]:
        """The three Pegasus calls for one asset: the network only, never the brain.

        Runs on a :class:`SliceWork` thread, holding a :data:`_pegasus_map_gate` slot.
        Each call's read bound scales with the asset's duration
        (:func:`~framepilot_engine.brain.twelvelabs.pegasus_timeout_seconds`).
        """
        with _pegasus_map_gate:
            chapters = client.summarize_chapters(
                fetch.asset_ref, duration_seconds=fetch.duration_seconds
            )
            highlights = client.summarize_highlights(
                fetch.asset_ref, duration_seconds=fetch.duration_seconds
            )
            gist = client.summarize_gist(fetch.asset_ref, duration_seconds=fetch.duration_seconds)
        return chapters, highlights, gist.summary

    def _clips_by_asset(project_doc: Project | None) -> dict[str, list[Any]]:
        """Group a working project's clips by asset id (for span→timeline projection)."""
        out: dict[str, list[Any]] = {}
        if project_doc is None:
            return out
        for track in project_doc.timeline.tracks:
            for clip in track.clips:
                out.setdefault(clip.asset_id, []).append(clip)
        return out

    def _tl_footage_map(
        client: TwelveLabsClient,
        req: FootageMapRequest,
        resolved_root: Path,
        project_doc: Project | None,
    ) -> FootageMapResponse:
        """Build the footage map from Pegasus (the ``twelveLabsKey`` backend, plan FI2.1).

        Walks every asset the brain has mapped to a TwelveLabs video (or the one
        requested asset) and, per asset, serves the content-hash cache first —
        independent of the live index — so a reopened project keeps its map and an
        unchanged asset is never re-charged. Only a genuine cache miss on a still-ready
        mapping calls Pegasus (chapters/highlights/summary), which is then cached. Each
        asset's map is projected onto timeline time and merged in time order.

        ## How long one call may take

        At most :data:`PEGASUS_MAP_WAIT_SECONDS` of waiting on Pegasus, whatever the
        footage's length or the number of assets. Every miss is STARTED first, as its own
        :class:`SliceWork` unit (bounded by ``_pegasus_map_gate``), and then all of them
        share one deadline. An asset still mapping when it passes is listed in
        ``pendingAssets`` and left running; the next call collects it. Before, the route
        held the request for every asset's three Pegasus calls in turn, and a 58:51 reel's
        chapters alone outlasted the client's 120 s read bound, so an hour of footage
        never got a map.

        Honest-unavailable: nothing cached and nothing live to fetch → ``not_indexed``;
        nothing cached yet but a map on its way → ``mapping``; no Pegasus entitlement →
        ``pegasus_unavailable``; auth failure → ``invalid_api_key``; transport failure →
        ``available=False``.
        """
        clips_by_asset = _clips_by_asset(project_doc)
        chapters: list[FootageChapter] = []
        highlights: list[FootageHighlight] = []
        summaries: list[str] = []
        pending_assets: list[str] = []
        coverage: FootageMapCoverage | None = None

        def serve(asset_id: str, pegasus: PegasusMap) -> None:
            """Merge one asset's map into the response, in the clock the caller asked for."""
            tl_chapters, tl_highlights, gist = pegasus
            if req.asset_time:
                # Asset-native: the footage's OWN structure, independent of the
                # timeline (so it is complete even when the asset is unplaced or
                # trimmed). The UI projects onto the timeline itself when editing.
                for c in tl_chapters:
                    chapters.append(
                        FootageChapter(
                            t0=c.start,
                            t1=c.end,
                            title=c.title,
                            summary=c.summary,
                            asset_id=asset_id,
                        )
                    )
                for rank, h in enumerate(tl_highlights, start=1):
                    highlights.append(
                        FootageHighlight(
                            t0=h.start,
                            t1=h.end,
                            label=h.label,
                            score=1.0 / rank,
                            asset_id=asset_id,
                        )
                    )
            else:
                for mc in map_pegasus_chapters(
                    tl_chapters, asset_id=asset_id, clips_by_asset=clips_by_asset
                ):
                    chapters.append(
                        FootageChapter(
                            t0=mc.t0,
                            t1=mc.t1,
                            title=mc.title,
                            summary=mc.summary,
                            asset_id=asset_id,
                        )
                    )
                for mh in map_pegasus_highlights(
                    tl_highlights, asset_id=asset_id, clips_by_asset=clips_by_asset
                ):
                    highlights.append(
                        FootageHighlight(
                            t0=mh.t0,
                            t1=mh.t1,
                            label=mh.label,
                            score=mh.score,
                            asset_id=asset_id,
                        )
                    )
            if gist:
                summaries.append(gist)

        try:
            with open_brain(resolved_root, req.project_id) as store:
                coverage = _map_coverage(store)
                index_id = read_usable_index_id(store, client.key_fingerprint)
                # Every asset the brain has ever mapped to a TwelveLabs video — the
                # `tl:video` rows persist even if the live index is gone, so they still
                # give us (asset_id, content_hash) to serve the cache from on reopen.
                targets = sorted(set(video_to_asset_map(store).values()))
                if req.asset_id is not None:
                    targets = [a for a in targets if a == req.asset_id]
                served_assets = 0
                waiting: list[tuple[str, _PegasusFetch]] = []
                for asset_id in targets:
                    mapping = read_video_mapping(store, asset_id)
                    # content_hash falls back to the asset row so the cache is reachable
                    # even when only the mapping's hash is missing.
                    content_hash = mapping.content_hash if mapping is not None else None
                    if content_hash is None:
                        asset_row = store.get_asset(asset_id)
                        content_hash = asset_row.content_sha256 if asset_row is not None else None
                    if content_hash is None:
                        continue
                    # A live fetch is possible only with a ready mapping + a real index.
                    can_fetch = (
                        index_id is not None
                        and mapping is not None
                        and mapping.ready_in(index_id)
                        and mapping.video_id is not None
                    )
                    planned = _pegasus_asset_map(
                        client,
                        store,
                        asset_id,
                        content_hash=content_hash,
                        video_id=mapping.video_id if mapping is not None else None,
                        source_asset_id=(mapping.source_asset_id if mapping is not None else None),
                        index_id=index_id,
                        # `cached_only` withdraws permission to fetch: a miss returns
                        # nothing rather than paying Pegasus for a caller that only
                        # wanted whatever was already there.
                        can_fetch=can_fetch and not req.cached_only,
                        refresh=req.refresh,
                    )
                    if planned is None:
                        # No cache and no live index to fetch from — skip this asset
                        # rather than charge for or fabricate a map.
                        _log.debug(
                            "footage-map: asset=%s not served (no cache, fetch=%s)",
                            asset_id,
                            can_fetch and not req.cached_only,
                        )
                        continue
                    if isinstance(planned, _PegasusFetch):
                        # Started now and waited on below, so every miss runs while the
                        # others do and the request waits one budget, not one per asset.
                        # A map that finished since an earlier call is collected here.
                        started = _collect_pegasus_map(client, store, asset_id, planned, wait=0.0)
                        if isinstance(started, Pending):
                            waiting.append((asset_id, planned))
                            continue
                        planned = started
                    served_assets += 1
                    serve(asset_id, planned)
                deadline = time.monotonic() + PEGASUS_MAP_WAIT_SECONDS
                for asset_id, fetch in waiting:
                    collected = _collect_pegasus_map(
                        client,
                        store,
                        asset_id,
                        fetch,
                        wait=max(0.0, deadline - time.monotonic()),
                    )
                    if isinstance(collected, Pending):
                        pending_assets.append(asset_id)
                        continue
                    served_assets += 1
                    serve(asset_id, collected)
                # Assets the hosted backend never mapped are understood by the
                # built-in index instead — stills are routed there because
                # TwelveLabs cannot index a photo. Their chapters ARE the entire
                # footage map of a photo project, so merge them here; without this
                # a 61-photo project answered `not_indexed` no matter how much of
                # it had been prepared.
                builtin_only = store.visual_indexed_asset_ids() - set(targets)
                builtin_chapters = _builtin_chapters_for(
                    store, req, clips_by_asset, only_assets=builtin_only
                )
                chapters.extend(builtin_chapters)
                served_assets += len({c.asset_id for c in builtin_chapters if c.asset_id})
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return FootageMapResponse(available=False, reason=str(exc))
        except TwelveLabsIndexNotGenerativeError:
            # The account's index predates Pegasus (Marengo-only), so /analyze can't
            # run — but its Marengo spans/captions are indexed, so the built-in
            # derivation gives a real, working map. Degrade to it rather than error;
            # recreating the index with Pegasus restores the richer Pegasus map.
            _log.info(
                "twelvelabs footage-map: index lacks Pegasus, using built-in map: project=%s",
                req.project_id,
            )
            return _builtin_footage_map(req, resolved_root, project_doc)
        except TwelveLabsPegasusUnavailableError:
            return FootageMapResponse(
                available=True, backend="twelvelabs", reason=PEGASUS_UNAVAILABLE_REASON
            )
        except TwelveLabsIndexInaccessibleError:
            # Another account's index or upload: not indexed for THIS key yet.
            return FootageMapResponse(
                available=True,
                backend="twelvelabs",
                reason="not_indexed",
                time_base=_map_time_base(req, project_doc),
                coverage=coverage,
            )
        except TwelveLabsAuthError:
            return FootageMapResponse(
                available=True, backend="twelvelabs", reason="invalid_api_key"
            )
        except TwelveLabsError as exc:
            return FootageMapResponse(available=False, reason=str(exc))

        if served_assets == 0 and pending_assets:
            # Nothing to show YET, which is not the same as nothing indexed: a `not_indexed`
            # here would tell the model to give up on footage whose map is minutes away.
            _log.info(
                "twelvelabs footage-map: project=%s still mapping=%s",
                req.project_id,
                ",".join(pending_assets),
            )
            return FootageMapResponse(
                available=True,
                backend="twelvelabs",
                reason=MAPPING_IN_PROGRESS_REASON,
                time_base=_map_time_base(req, project_doc),
                coverage=coverage,
                pending_assets=pending_assets,
            )
        if served_assets == 0:
            return FootageMapResponse(
                available=True,
                backend="twelvelabs",
                reason="not_indexed",
                time_base=_map_time_base(req, project_doc),
                coverage=coverage,
            )
        if req.asset_time:
            # Group by footage, then by source time — asset-native times from different
            # videos would interleave meaninglessly if sorted on time alone.
            chapters.sort(key=lambda c: (c.asset_id or "", c.t0, c.t1))
            highlights.sort(key=lambda h: (h.asset_id or "", -h.score, h.t0))
        else:
            chapters.sort(key=lambda c: (c.t0, c.t1))
            highlights.sort(key=lambda h: (-h.score, h.t0))
        duration = max([c.t1 for c in chapters] + [h.t1 for h in highlights] + [0.0])
        _log.info(
            "ACT twelvelabs footage-map: project=%s assets=%d chapters=%d highlights=%d pending=%d",
            req.project_id,
            served_assets,
            len(chapters),
            len(highlights),
            len(pending_assets),
        )
        return FootageMapResponse(
            available=True,
            backend="twelvelabs",
            time_base=_map_time_base(req, project_doc),
            coverage=coverage,
            unplaced_assets=(
                []
                if req.asset_time or project_doc is None
                else _unplaced_assets([c.asset_id for c in chapters if c.asset_id], clips_by_asset)
            ),
            pending_assets=pending_assets,
            duration_sec=duration,
            chapters=chapters,
            highlights=highlights,
            summary=" ".join(summaries),
        )

    def _map_coverage(store: BrainStore) -> FootageMapCoverage:
        """How much of this project's footage the map could have been built from.

        The union of both backends, exactly as `GET /brain/visual/status` counts it —
        one definition of "prepared", not two that can disagree.
        """
        prepared = set(video_to_asset_map(store).values()) | store.visual_indexed_asset_ids()
        total = sum(1 for a in store.list_assets() if _asset_is_visual(a))
        return FootageMapCoverage(prepared=len(prepared), total=total)

    def _map_time_base(req: FootageMapRequest, project_doc: Project | None) -> FootageTimeBase:
        """Which clock this map's times will actually be on.

        `assetTime` asks for source seconds outright. Without a project document
        there is nothing to project THROUGH, so source seconds are all we can
        honestly return — this is the case the per-run context read was silently in.
        """
        if req.asset_time or project_doc is None:
            return FootageTimeBase.ASSET
        return FootageTimeBase.TIMELINE

    def _unplaced_assets(
        asset_ids: Iterable[str], clips_by_asset: dict[str, list[Any]]
    ) -> list[str]:
        """The mapped assets that have no clip on the timeline, sorted."""
        return sorted({a for a in asset_ids if not clips_by_asset.get(a)})

    def _similar_groups(spans: Sequence[VisualSpanRow]) -> dict[tuple[str, int], int]:
        """Group spans that LOOK the same, keyed by ``(asset_id, scene_index)``.

        WHY this is worth having: the two situations where a montage repeats itself are a
        photo dump of one moment and a multi-take shoot, and nothing in the index told the
        model which of its candidates were the same picture twice. The signal costs no new
        analysis — every span already stores the dHash of its keyframe
        (``visual_spans.phash``), computed at index time and, until now, read by nothing
        for this. Two spans within :data:`DEFAULT_HAMMING_THRESHOLD` bits are the same
        content; that is the same threshold the sampler uses to decide a span has not
        drifted, reused rather than invented.

        The grouping itself is
        :func:`~framepilot_engine.brain.duplicates.duplicate_groups` — a multi-index hash
        bucket, exact and cheap. It replaced a pairwise scan that was bounded by GIVING UP
        above 1,200 spans, which meant the projects with the most repeated takes were
        exactly the ones that never got the signal. There is no cap here any more, and
        nothing is approximated.
        """
        return duplicate_groups([((span.asset_id, span.scene_index), span.phash) for span in spans])

    def _captions_by_asset(
        rows: Sequence[VisualCaptionRow],
    ) -> dict[str, list[VisualCaptionRow]]:
        """Group informative caption rows per asset, dropping legacy status strings."""
        grouped: dict[str, list[VisualCaptionRow]] = {}
        for row in rows:
            if is_informative_caption(row.text):
                grouped.setdefault(row.asset_id, []).append(row)
        return grouped

    def _caption_for_span(captions: Sequence[VisualCaptionRow], t0: float, t1: float) -> str | None:
        """The stored summary that best covers ``[t0, t1)``, by TIME overlap.

        Captions used to be joined to spans by ``scene_index``, which worked only while
        one producer wrote both. Tier 2 now writes its rows against the SHOT ledger
        (VU6.3) while the hosted NVIDIA arm's spans come from the sampler, so the two
        index spaces are different numbers for different segmentations and matching them
        by index would attach a description of shot 7 to span 7 — a confident, invisible
        lie about the footage. Overlap is the only relation that holds across both
        segmentations, and the local tier-1 arm (whose spans ARE shots) is unaffected
        because its overlap is exact.

        :returns: The most-overlapping caption's text, or ``None`` when nothing overlaps.
        """
        best: str | None = None
        best_overlap = -1.0
        for caption in captions:
            low = max(t0, caption.t0)
            high = min(t1, caption.t1)
            if high < low:
                continue
            overlap = high - low
            # A still is a ZERO-length span (`t0 == t1 == 0`) on both sides, so a
            # positive-overlap rule would leave every photo project's chapters untitled —
            # which is the exact defect the still-image routing fix existed to remove.
            # Degenerate intervals therefore match on touching; real ones need real
            # overlap, so a caption that merely abuts a span is not attached to it.
            if overlap <= 0.0 and t1 > t0 and caption.t1 > caption.t0:
                continue
            if overlap > best_overlap:
                best, best_overlap = caption.text, overlap
        return best

    def _builtin_chapters_for(
        store: BrainStore,
        req: FootageMapRequest,
        clips_by_asset: dict[str, list[Any]],
        *,
        only_assets: set[str] | None = None,
    ) -> list[FootageChapter]:
        """Chapters derived from the BUILT-IN visual index, for an open brain.

        Shared by the built-in map and the hosted map: a TwelveLabs project can
        still contain assets only the built-in index understands (stills), and
        those chapters are the whole footage map for a photo project. ``only_assets``
        narrows the derivation to the assets the hosted arm did not already serve,
        so a merged map never lists an asset twice.
        """
        spans = [
            span
            for span in store.list_visual_spans(model=_spans_model_id(store))
            if (req.asset_id is None or span.asset_id == req.asset_id)
            and (only_assets is None or span.asset_id in only_assets)
        ]
        captions = _captions_by_asset(store.list_visual_captions(req.asset_id))
        similar = _similar_groups(spans)
        chapters: list[FootageChapter] = []
        for span in spans:
            if req.asset_time:
                # Asset-native: the span's own source seconds, independent of the edit.
                t0, t1 = span.t0, span.t1
            else:
                ranges = project_span_to_timeline(
                    span.t0, span.t1, clips_by_asset.get(span.asset_id, [])
                )
                t0, t1 = (ranges[0][0], ranges[-1][1]) if ranges else (span.t0, span.t1)
            caption = _caption_for_span(captions.get(span.asset_id, []), span.t0, span.t1)
            chapters.append(
                FootageChapter(
                    t0=t0,
                    t1=t1,
                    title=caption or f"Scene {span.scene_index + 1}",
                    summary=caption or "",
                    asset_id=span.asset_id,
                    similar_group=similar.get((span.asset_id, span.scene_index)),
                )
            )
        return chapters

    def _builtin_footage_map(
        req: FootageMapRequest, resolved_root: Path, project_doc: Project | None
    ) -> FootageMapResponse:
        """Derive the footage map from indexed spans/captions (built-in parity, D3).

        No key or network call: chapters are the already-indexed visual spans
        (captioned where a caption exists), projected onto timeline time. Highlights
        are left empty — the built-in index has no salience signal, and an honest
        empty list beats a fabricated one. Honest-absent when nothing is indexed.
        """
        clips_by_asset = _clips_by_asset(project_doc)
        coverage: FootageMapCoverage | None = None
        try:
            with open_brain(resolved_root, req.project_id) as store:
                coverage = _map_coverage(store)
                backend = VisualVectorStore(store).backend()
                chapters = _builtin_chapters_for(store, req, clips_by_asset)
                unavailable_reason = _embeddings_unavailable_reason(store)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return FootageMapResponse(available=False, reason=str(exc))

        if not chapters:
            return FootageMapResponse(
                available=True,
                backend=backend,
                reason=unavailable_reason or "not_indexed",
                time_base=_map_time_base(req, project_doc),
                coverage=coverage,
            )
        if req.asset_time:
            chapters.sort(key=lambda c: (c.asset_id or "", c.t0, c.t1))
        else:
            chapters.sort(key=lambda c: (c.t0, c.t1))
        duration = max([c.t1 for c in chapters] + [0.0])
        _log.info(
            "ACT visual footage-map: project=%s backend=%s chapters=%d",
            req.project_id,
            backend,
            len(chapters),
        )
        return FootageMapResponse(
            available=True,
            backend=backend,
            time_base=_map_time_base(req, project_doc),
            coverage=coverage,
            unplaced_assets=(
                []
                if req.asset_time or project_doc is None
                else _unplaced_assets([c.asset_id for c in chapters if c.asset_id], clips_by_asset)
            ),
            duration_sec=duration,
            chapters=chapters,
            highlights=[],
            summary="",
        )

    @app.post("/brain/visual/footage-map", response_model=FootageMapResponse)
    def brain_visual_footage_map_route(req: FootageMapRequest) -> FootageMapResponse:
        """Time-ordered structural digest of a project's footage (plan FI2.1/§4).

        The "map this video with no query" surface. The TwelveLabs arm calls Pegasus
        (cached, content-hash keyed); the built-in arm derives the map from indexed
        spans/captions. Honest-unavailable at every gate — no sandbox root / no key /
        no Pegasus entitlement / not indexed → a typed reason, never a fabricated map.

        Bounded whatever the footage's length: a Pegasus fetch runs off the request and
        the call waits at most :data:`PEGASUS_MAP_WAIT_SECONDS`, answering with what is
        cached plus ``pendingAssets`` (or ``reason="mapping"`` when nothing is ready).
        The next call collects the rest. See :func:`_tl_footage_map`.
        """
        root = settings.projects_root
        if root is None:
            return FootageMapResponse(
                available=False,
                reason="The footage map reads the project brain, which requires a configured "
                "sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)
        tl = resolve_twelvelabs(req.twelve_labs_key or settings.twelvelabs_api_key)
        if tl.client is not None:
            return _tl_footage_map(tl.client, req, root.resolve(), project_doc)
        return _builtin_footage_map(req, root.resolve(), project_doc)

    @app.post("/brain/visual/search", response_model=VisualSearchResponse)
    def brain_visual_search_route(req: VisualSearchRequest) -> VisualSearchResponse:
        """Fused visual search over frame vectors + frame captions (plan MI5.1/§3.4).

        Embeds the query cross-modally (nemotron ``input_type='query'`` — never
        stored), runs the visual KNN, caption FTS, and text-vector recall over
        CAPTIONS in one brain session, then fuses them by reciprocal rank into
        evidence packets (:mod:`framepilot_engine.brain.visual_search`). The
        transcript is deliberately not a lane: this route answers what is on screen,
        and a narrated video's words used to rank its spans by when something was
        SAID (desktop run 001be135). ``transcriptOverlap`` still reports the words
        under each span, labelled as such. An
        optional project source supplies the clips that project spans onto
        timeline time and the transcript for ``transcriptOverlap`` (plan MI5.2).
        Honest-unavailable: no sandbox root or unusable brain → ``available=False``;
        no key / key exhaustion → ``available=True`` with the typed reason and no
        packets. Keys and query text are never logged.
        """
        root = settings.projects_root
        if root is None:
            return VisualSearchResponse(
                available=False,
                reason="Visual search reads the project brain, which requires a configured "
                "sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        tl = resolve_twelvelabs(req.twelve_labs_key or settings.twelvelabs_api_key)
        if tl.client is not None:
            return _tl_search(tl.client, req, root.resolve())
        local_pack = parse_pack_handle(
            req.visual_embed_pack or settings.visual_embed_pack,
            require=(CAPABILITY_EMBED, CAPABILITY_TEXT),
        )
        embedder_res = resolve_visual_embedder(req.nvidia_keys or settings.nvidia_embeddings_keys)
        query_space = _visual_query_space(
            root.resolve(),
            req.project_id,
            hosted_ready=embedder_res.client is not None,
            local_ready=local_pack is not None,
        )
        query_vector: list[float]
        if query_space == LOCAL_MODEL_ID and local_pack is not None:
            try:
                query_vector = LocalVisualEmbedClient(local_pack).embed_query(req.query)
            except PackWorkerError as exc:
                _log.warning("Visual search stopped: local pack failed (%s)", exc.code)
                return VisualSearchResponse(
                    available=False,
                    reason=f"The local visual-embed pack could not embed the query: {exc.detail}",
                )
        elif embedder_res.client is not None:
            try:
                query_vector = embedder_res.client.embed_query(req.query)
            except KeyRingExhaustedError as exc:
                _log.warning("Visual search stopped: embedding keys exhausted")
                return VisualSearchResponse(
                    available=True, reason=exc.last_error or EXHAUSTED_REASON
                )
            except VisualEmbedError as exc:
                return VisualSearchResponse(available=False, reason=str(exc))
        else:
            # Neither arm can embed a query into the space this brain holds — reported honestly.
            return VisualSearchResponse(available=True, reason=embedder_res.reason)

        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)

        text_res = embedder_resolution()
        try:
            with open_brain(root.resolve(), req.project_id) as store:
                if project_doc is not None and store.fts_available:
                    reindex_project_fts(store, project_doc)
                vstore = VisualVectorStore(store)
                backend = vstore.backend()
                visual_hits = vstore.search(
                    query_vector,
                    VISUAL_SEARCH_POOL,
                    asset_ids=req.asset_ids,
                    time_range=req.time_range,
                    model=query_space,
                )
                caption_fts = store.search_captions(req.query, limit=VISUAL_SEARCH_POOL)
                semantic: list[SearchHit] = []
                if text_res.embedder is not None:
                    rows = store.list_embeddings(
                        text_res.embedder.model_id, owner_type=OWNER_TYPE_CAPTION
                    )
                    semantic = semantic_hits(
                        text_res.embedder, req.query, rows, limit=VISUAL_SEARCH_POOL
                    )
                spans = store.list_visual_spans(model=query_space)
                captions = [
                    caption
                    for caption in store.list_visual_captions()
                    if is_informative_caption(caption.text)
                ]
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualSearchResponse(available=False, reason=str(exc))

        clips = (
            [clip for track in project_doc.timeline.tracks for clip in track.clips]
            if project_doc is not None
            else []
        )
        words = list(project_doc.transcript) if project_doc is not None else []
        packets = build_evidence_packets(
            visual_hits=visual_hits,
            caption_fts_hits=caption_fts,
            transcript_fts_hits=[],
            semantic_hits=semantic,
            spans=spans,
            captions=captions,
            clips=clips,
            words=words,
            k=req.k,
            asset_ids=req.asset_ids,
            time_range=req.time_range,
        )
        _log.info(
            "ACT visual search: project=%s backend=%s visual=%d caption=%d semantic=%d packets=%d",
            req.project_id,
            backend,
            len(visual_hits),
            len(caption_fts),
            len(semantic),
            len(packets),
        )
        return VisualSearchResponse(available=True, backend=backend, packets=packets)

    def _describe_uses_twelvelabs(resolved_root: Path, req: VisualDescribeRequest) -> bool:
        """Which backend actually HOLDS evidence for this asset?

        Three cases, and the middle one is the bug this answers:

        - a ready ``tl:video`` mapping → TwelveLabs holds it;
        - no mapping, but local spans exist → the on-device path holds it. This is a
          still photo, which the INDEXER deliberately routed there because TwelveLabs
          cannot attach one to a Marengo index;
        - neither → TwelveLabs, so the honest ``not_indexed`` still comes from the
          backend that WOULD index it. "Nothing found locally" would read as "there is
          nothing in this footage" for an asset that is merely still uploading.

        Fails OPEN — an unreadable brain answers True — so a genuine store problem
        surfaces through ``_tl_describe``'s own honest reasons rather than being
        silently rerouted to a local store that is equally unreadable.
        """
        try:
            with open_brain(resolved_root, req.project_id) as store:
                mapping = read_video_mapping(store, req.asset_id)
                if mapping is not None and mapping.ready:
                    return True
                return not any(
                    span.asset_id == req.asset_id
                    for span in store.list_visual_spans(model=_spans_model_id(store))
                )
        except (BrainError, BrainSchemaError, PathTraversalError, OSError):
            return True

    def _tl_describe(
        client: TwelveLabsClient, req: VisualDescribeRequest, resolved_root: Path
    ) -> VisualSearchResponse:
        """Enumerate one asset on TwelveLabs via Pegasus' cached chapter map (FI2.2).

        Walks the asset's Pegasus chapters (cached, content-hash keyed) in time
        order into evidence packets — the describe contract, now backed by real
        comprehension instead of a "not supported" stub. Honest-unavailable:
        unindexed → ``not_indexed``; no entitlement → ``pegasus_unavailable``.

        The chapters are also written into the shot ledger as tier-2 descriptions
        (:func:`_ledger_tl_chapters`), so what this paid for reaches every later
        run's clip rows instead of dying with the turn that asked.

        A map that is not cached yet is fetched exactly as the footage-map route fetches
        it — the same :class:`SliceWork` unit, so the two routes never pay for one asset
        twice — and this request waits at most :data:`PEGASUS_MAP_WAIT_SECONDS` for it.
        Still running after that answers ``mapping`` and leaves the work running for the
        next call to collect.
        """
        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)
        clips_by_asset = _clips_by_asset(project_doc)
        words = list(project_doc.transcript) if project_doc is not None else []
        try:
            with open_brain(resolved_root, req.project_id) as store:
                index_id = read_usable_index_id(store, client.key_fingerprint)
                mapping = read_video_mapping(store, req.asset_id)
                if (
                    index_id is None
                    or mapping is None
                    or not mapping.ready_in(index_id)
                    or mapping.video_id is None
                    or mapping.content_hash is None
                ):
                    return VisualSearchResponse(
                        available=True, backend="twelvelabs", reason="not_indexed"
                    )
                planned = _pegasus_asset_map(
                    client,
                    store,
                    req.asset_id,
                    content_hash=mapping.content_hash,
                    video_id=mapping.video_id,
                    source_asset_id=mapping.source_asset_id,
                    index_id=index_id,
                    can_fetch=True,
                    refresh=False,
                )
                pegasus: PegasusMap | Pending | None = (
                    _collect_pegasus_map(
                        client, store, req.asset_id, planned, wait=PEGASUS_MAP_WAIT_SECONDS
                    )
                    if isinstance(planned, _PegasusFetch)
                    else planned
                )
                if isinstance(pegasus, Pending):
                    _log.info(
                        "twelvelabs describe: project=%s asset=%s still mapping",
                        req.project_id,
                        req.asset_id,
                    )
                    return VisualSearchResponse(
                        available=True, backend="twelvelabs", reason=MAPPING_IN_PROGRESS_REASON
                    )
                # The guard above guarantees a live mapping, so the cache miss is
                # always fetchable — `None` cannot occur here, but stay honest if it does.
                if pegasus is None:
                    return VisualSearchResponse(
                        available=True, backend="twelvelabs", reason="not_indexed"
                    )
                chapters, _highlights, _gist = pegasus
                # The WHOLE map, not the `time_range` slice below: it is already paid
                # for, and every shot it describes is one no later run has to ask about.
                _ledger_tl_chapters(store, req.asset_id, mapping.content_hash, chapters)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualSearchResponse(available=False, reason=str(exc))
        except TwelveLabsPegasusUnavailableError:
            return VisualSearchResponse(
                available=True, backend="twelvelabs", reason=PEGASUS_UNAVAILABLE_REASON
            )
        except TwelveLabsIndexInaccessibleError:
            return VisualSearchResponse(available=True, backend="twelvelabs", reason="not_indexed")
        except TwelveLabsAuthError:
            return VisualSearchResponse(
                available=True, backend="twelvelabs", reason="invalid_api_key"
            )
        except TwelveLabsError as exc:
            return VisualSearchResponse(available=False, reason=str(exc))

        if req.time_range is not None:
            lo, hi = req.time_range
            chapters = [c for c in chapters if c.start <= hi and lo <= c.end]
        packets = chapters_to_packets(
            chapters,
            asset_id=req.asset_id,
            clips_by_asset=clips_by_asset,
            words=words,
        )
        _log.info(
            "ACT twelvelabs describe: project=%s asset=%s chapters=%d",
            req.project_id,
            req.asset_id,
            len(packets),
        )
        return VisualSearchResponse(available=True, backend="twelvelabs", packets=packets)

    @app.post("/brain/visual/describe", response_model=VisualSearchResponse)
    def brain_visual_describe_route(req: VisualDescribeRequest) -> VisualSearchResponse:
        """Walk one asset's complete indexed visual record in asset-time order.

        This is intentionally not implemented as a semantic search with a neutral
        query. A ranked top-k search can omit spans and its result changes with the
        embedding model, so it cannot satisfy ``describe_footage``'s enumeration
        contract. Existing derived rows are enough; no NVIDIA key or network call is
        required.
        """
        root = settings.projects_root
        if root is None:
            return VisualSearchResponse(
                available=False,
                reason="Visual description reads the project brain, which requires a configured "
                "sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        # The TwelveLabs backend has no local per-scene span store, but Pegasus'
        # cached chapter map IS a time-ordered walk of the footage — exactly what
        # describe enumerates (plan FI2.2, fixes G1). Serve that instead of the old
        # "not supported" stub; still honest when the map is unavailable.
        #
        # PER ASSET, not per project. Indexing already routes per asset: a still photo
        # cannot be attached to a Marengo index (TwelveLabs answers 404
        # `resource_not_exists`), so `_asset_is_still_image` sends stills to the on-device
        # embedder and their evidence lands in `visual_spans`/`visual_captions`. Reading
        # did not mirror that. Any project with a TwelveLabs key configured sent EVERY
        # describe to `_tl_describe`, which only knows `tl:video` mappings — so an asset
        # that had been indexed perfectly well, on the path the indexer deliberately chose
        # for it, was reported `not_indexed`.
        #
        # Measured on this machine: `project_champadevi_hike` holds **60 indexed spans**
        # and answered `describe_footage` with `not_indexed` and zero packets. So did every
        # other photo project — the ones where the built-in path is the ONLY path that can
        # work. A routing decision made at write time has to be honoured at read time, or
        # the store is written to and never read from.
        tl = resolve_twelvelabs(req.twelve_labs_key or settings.twelvelabs_api_key)
        if tl.client is not None and _describe_uses_twelvelabs(root.resolve(), req):
            return _tl_describe(tl.client, req, root.resolve())

        project_doc: Project | None = None
        if req.project_path is not None or req.project is not None:
            project_doc = load_project_document(req.project_path, req.project)

        try:
            with open_brain(root.resolve(), req.project_id) as store:
                backend = VisualVectorStore(store).backend()
                asset_spans = [
                    span
                    for span in store.list_visual_spans(model=_spans_model_id(store))
                    if span.asset_id == req.asset_id
                ]
                # Read only for an asset with nothing indexed: an empty time range of an
                # indexed asset is an ordinary empty answer.
                unavailable_reason = None if asset_spans else _embeddings_unavailable_reason(store)
                spans = [
                    span
                    for span in asset_spans
                    if req.time_range is None
                    or (span.t0 <= req.time_range[1] and req.time_range[0] <= span.t1)
                ]
                captions = [
                    caption
                    for caption in store.list_visual_captions(req.asset_id)
                    if is_informative_caption(caption.text)
                ]
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return VisualSearchResponse(available=False, reason=str(exc))

        clips = (
            [
                clip
                for track in project_doc.timeline.tracks
                for clip in track.clips
                if clip.asset_id == req.asset_id
            ]
            if project_doc is not None
            else []
        )
        words = list(project_doc.transcript) if project_doc is not None else []
        described_spans = {
            span.t0: text
            for span in spans
            if (text := _caption_for_span(captions, span.t0, span.t1)) is not None
        }
        packets = [
            EvidencePacket(
                asset_id=span.asset_id,
                t0=span.t0,
                t1=span.t1,
                scene_index=span.scene_index,
                # Enumeration has no relevance ranking. A constant keeps the existing
                # evidence-packet wire shape without pretending to be confidence.
                score=1.0,
                caption=described_spans.get(span.t0),
                transcript_overlap=transcript_overlap(
                    project_span_to_timeline(span.t0, span.t1, clips), words
                ),
                sources=["visual-index"],
            )
            for span in sorted(spans, key=lambda item: (item.t0, item.t1, item.scene_index))
        ]
        _log.info(
            "ACT visual describe: project=%s asset=%s backend=%s packets=%d",
            req.project_id,
            req.asset_id,
            backend,
            len(packets),
        )
        # Spans with no captions are indexed for SEARCH, not for reading. `describe`'s
        # whole deliverable is the description, and a packet whose caption is empty is
        # noise the model has to reason about: it reads as "this moment contains nothing",
        # which is a claim about the footage rather than about our coverage. Say what is
        # actually true, and name what DOES work — `get_frame` renders any moment through
        # the export compiler and needs no index at all.
        # The guard asks whether this ASSET has been described at all — not whether the
        # filtered time range happens to overlap a description. A range with no
        # description in it is a legitimately empty answer, not "this footage was never
        # looked at", and conflating the two is how a filtered describe came to report
        # that a fully described asset had nothing to read.
        if packets and not captions:
            return VisualSearchResponse(
                available=True,
                backend=backend,
                packets=[],
                reason=(
                    f"indexed_without_descriptions: {len(packets)} span(s) of this asset are "
                    "embedded for search but none has been described, so there is nothing to "
                    "read in order. Look at a moment with get_frame, or search_visual by "
                    "content."
                ),
            )
        return VisualSearchResponse(
            available=True, backend=backend, packets=packets, reason=unavailable_reason
        )

    @app.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        """Liveness probe used by the desktop shell on sidecar startup."""
        return HealthResponse()

    @app.post(
        "/render", status_code=status.HTTP_202_ACCEPTED, response_model=RenderAcceptedResponse
    )
    def render_route(req: RenderRequest) -> RenderAcceptedResponse:
        """Submit a final export to the async render queue (plan H1.3, PRD §9.3/§18.3).

        Returns immediately with the queued job id instead of blocking until
        FFmpeg finishes; poll ``GET /render/jobs/{job_id}`` for progress and the
        final result. This is an engine-only contract change: the desktop/
        web-editor callers still expect the old synchronous 200+``RenderJob``
        shape and need a follow-up to switch to polling (see CHANGELOG.md).
        """
        project_path = sandbox(req.project_path)
        project = _load_project(project_path)
        opts = RenderOptions(
            settings=req.settings or ExportSettings(),
            preview=False,
            burn_captions=req.burn_captions,
            denoise=req.denoise,
            eq=req.eq,
            compression=req.compression,
            loudness=req.loudness,
            limiter=req.limiter,
        )
        task_id = render_queue.submit(
            QueuedRenderRequest(project=project, opts=opts, base_dir=str(project_path.parent))
        )
        _log.info(
            "ACT export queued: job=%s settings=%s burn_captions=%s path=%s",
            task_id,
            (req.settings or ExportSettings()).model_dump(),
            req.burn_captions,
            project_path.name,
        )
        return RenderAcceptedResponse(job_id=task_id, status=JobStatus.QUEUED)

    @app.get("/render/jobs/{job_id}", response_model=RenderTask)
    def render_job_status_route(job_id: str) -> RenderTask:
        """Poll a submitted render's status/result (plan H1.3).

        ``RenderTask.result`` carries the same :class:`RenderJob` shape the old
        synchronous ``/render`` response used, so callers can treat it as a
        compatible view once the job reaches ``completed``/``failed``.
        """
        task = render_queue.get(job_id)
        if task is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"No render job {job_id!r}.")
        return task

    @app.post("/render/jobs/{job_id}/cancel", response_model=RenderTask)
    def render_job_cancel_route(job_id: str) -> RenderTask:
        """Cancel a queued or running render (plan H1.3).

        Idempotent: cancelling an already-terminal (completed/failed/cancelled)
        job is a no-op that returns its unchanged, final state rather than
        erroring. Unknown ``job_id`` is a 404.
        """
        task = render_queue.get(job_id)
        if task is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"No render job {job_id!r}.")
        render_queue.cancel(job_id)
        return render_queue.get(job_id)  # type: ignore[return-value]

    @app.post("/render/preview", response_model=RenderJob)
    def render_preview_route(req: RenderPreviewRequest) -> RenderJob:
        """Render a fast, downscaled preview and return the completed/failed job.

        Deliberately kept SYNCHRONOUS, unlike ``/render`` (plan H1.3): previews
        are downscaled to half-resolution (see ``_PREVIEW_SCALE`` in
        ``render/pipeline.py``) and used for short-lived scrub/inspect flows
        where the caller wants an immediate result, not a job to poll. A full
        export has no such bound, which is why it moved to the async queue.
        """
        # Foreground work: background indexing steps aside for it and stays aside for a
        # short idle afterwards (plan VU8 §8.3).
        with index_governor.foreground("a preview render"):
            return _run_render(
                sandbox(req.project_path),
                req.settings,
                preview=True,
                burn_captions=req.burn_captions,
            )

    def _source_sheet_response(
        project: Project, media_base: Path, req: RenderFrameRequest, label: str
    ) -> RenderFrameResponse:
        """Several sources as shot on one labelled sheet (``get_frame { sources }``)."""
        assert req.sources is not None
        sheet = grab_source_sheet(
            project,
            media_base,
            [SheetSource(source.asset_id, source.source_seconds) for source in req.sources],
            max_dimension=req.max_dimension or DEFAULT_SHEET_MAX_DIMENSION,
            image_format=req.image_format,
        )
        _log.info(
            "ACT source sheet served: %d tiles size=%dx%d source=%s",
            len(sheet.tiles),
            sheet.width,
            sheet.height,
            label,
        )
        return RenderFrameResponse(
            media_type=sheet.media_type,
            base64=base64.b64encode(sheet.data).decode("ascii"),
            width=sheet.width,
            height=sheet.height,
            # A sheet is many instants of many files; each tile carries its own time.
            time_seconds=0.0,
            duration_seconds=0.0,
            tiles=[
                RenderFrameTile(
                    index=tile.index,
                    asset_id=tile.asset_id,
                    name=tile.name,
                    source_seconds=tile.seconds,
                    duration_seconds=tile.duration_seconds,
                    error=tile.error,
                )
                for tile in sheet.tiles
            ],
        )

    def _edit_sheet_response(
        project: Project, media_base: Path, req: RenderFrameRequest, times: list[float]
    ) -> RenderFrameResponse:
        """Several moments of the edit on labelled sheets (``get_frame { shots }``)."""
        sheets = grab_edit_sheets(
            project,
            media_base,
            times,
            max_dimension=req.max_dimension or DEFAULT_EDIT_SHEET_MAX_DIMENSION,
            image_format=req.image_format,
            burn_captions=req.burn_captions,
        )
        first = sheets[0]
        return RenderFrameResponse(
            media_type=first.media_type,
            base64=base64.b64encode(first.data).decode("ascii"),
            width=first.width,
            height=first.height,
            # A sheet is many instants; each tile carries its own time.
            time_seconds=0.0,
            duration_seconds=first.duration_seconds,
            edit_tiles=[
                RenderFrameEditTile(
                    index=tile.index, sheet=number, time_seconds=tile.seconds, error=tile.error
                )
                for number, sheet in enumerate(sheets, start=1)
                for tile in sheet.tiles
            ],
            more_sheets=[
                RenderFrameSheet(
                    media_type=sheet.media_type,
                    base64=base64.b64encode(sheet.data).decode("ascii"),
                    width=sheet.width,
                    height=sheet.height,
                )
                for sheet in sheets[1:]
            ],
        )

    @app.post("/render/frame", response_model=RenderFrameResponse)
    def render_frame_route(req: RenderFrameRequest) -> RenderFrameResponse:
        """Composite ONE frame of the timeline and return it inline as base64.

        Synchronous, like ``/render/preview`` and for the same reason: the caller
        wants the picture now, not a job to poll. See
        :mod:`framepilot_engine.render.frame_grab` for why this goes through the
        real compiler rather than drawing a frame some cheaper way.
        """
        project, media_base, label = resolve_project_source(req)
        try:
            # Same bargain as `/render/preview`: this compiles the timeline and decodes at
            # project resolution, so indexing pauses around it (plan VU8 §8.3).
            with index_governor.foreground("a frame grab"):
                if req.times is not None:
                    return _edit_sheet_response(project, media_base, req, req.times)
                if req.sources is not None:
                    return _source_sheet_response(project, media_base, req, label)
                if req.asset_id is not None:
                    view, _length = source_view_project(project, req.asset_id)
                    frame = grab_frame(
                        view,
                        media_base,
                        req.source_seconds or 0.0,
                        max_dimension=req.max_dimension or DEFAULT_MAX_DIMENSION,
                        image_format=req.image_format,
                        burn_captions=False,
                    )
                else:
                    assert req.time_seconds is not None  # the validator's exactly-one rule
                    frame = grab_frame(
                        project,
                        media_base,
                        req.time_seconds,
                        max_dimension=req.max_dimension or DEFAULT_MAX_DIMENSION,
                        image_format=req.image_format,
                        burn_captions=req.burn_captions,
                    )
        except FrameGrabError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        _log.info(
            "ACT frame served: t=%.3fs size=%dx%d source=%s",
            frame.time_seconds,
            frame.width,
            frame.height,
            label,
        )
        return RenderFrameResponse(
            media_type=frame.media_type,
            base64=frame.base64,
            width=frame.width,
            height=frame.height,
            time_seconds=frame.time_seconds,
            duration_seconds=frame.duration_seconds,
        )

    @app.post("/analyze/subject-layout", response_model=SubjectLayoutResponse)
    def subject_layout_route(req: SubjectLayoutRequest) -> SubjectLayoutResponse:
        """Where a cut-out subject sits on the delivered frame, from its matte.

        Measures; never edits. With ``text`` it also answers where that title reads as
        BEHIND the subject — partly covered, both ends visible — measured from the title's
        own rendered box (the export's rasterizer), not an estimate of its width.
        """
        project, media_base, label = resolve_project_source(req)
        width = int(project.resolution.width)
        height = int(project.resolution.height)
        text_box: tuple[float, float] | None = None
        fitted: tuple[float, float | None] | None = None
        style: dict[str, Any] = dict(req.text_style or {})
        text = req.text if req.text is not None and req.text.strip() else None

        def box_at(size: float) -> tuple[float, float]:
            # What the title visibly draws, not its raster: a typed title's canvas has a
            # transparent margin that is no part of the word the subject must cover.
            assert text is not None
            drawn_w, drawn_h = title_drawn_size(
                text, {**style, "fontSizePercent": size}, width, height
            )
            return (drawn_w / width, drawn_h / height)

        if text is not None:
            fitted = _fit_title_size(text, style, width, height)
            text_box = box_at(fitted[0])
        try:
            layout = measure_subject_layout(
                project,
                media_base,
                req.clip_id,
                start=req.start,
                end=req.end,
                samples=req.samples,
                text_box=text_box,
            )
        except SubjectLayoutError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        _log.info(
            "ACT subject layout served: clip=%s samples=%d source=%s",
            req.clip_id,
            len(layout.samples),
            label,
        )
        placement = layout.text_behind
        resized_from: float | None = None
        if (
            text is not None
            and fitted is not None
            and placement is not None
            and not placement.reads_behind
            and placement.wants is not None
        ):
            # Where the word is the wrong width for this subject, try the direction the solver
            # names — within the frame — rather than hand back a size known not to work.
            largest = _fit_title_size(text, {**style, "fontSizePercent": 100.0}, width, height)[0]
            found = search_behind_size(
                layout.grids,
                box_at,
                fitted[0],
                wants=placement.wants,
                smallest=max(TITLE_MIN_SIZE_PERCENT, fitted[0] / 2),
                largest=largest,
            )
            if found is not None:
                resized_from = fitted[0]
                fitted = (found[0], fitted[1])
                placement = found[1]
                text_box = found[2]
        return SubjectLayoutResponse(
            clip_id=layout.clip_id,
            mask_id=layout.mask_id,
            start=layout.start,
            end=layout.end,
            samples=len(layout.samples),
            box=layout.box,
            reach=layout.reach,
            head_top=layout.head_top,
            shoulders=layout.shoulders,
            bands=[
                SubjectBandPayload(
                    top=band.top,
                    bottom=band.bottom,
                    width_covered=band.width_covered,
                    span=band.span,
                )
                for band in layout.bands
            ],
            text_behind=(
                None
                if placement is None or text_box is None
                else TextBehindPayload(
                    y_percent=placement.y_percent,
                    x_percent=placement.x_percent,
                    occluded=placement.occluded,
                    ends_visible=placement.ends_visible,
                    reads_behind=placement.reads_behind,
                    note=placement.note,
                    width=round(text_box[0], 3),
                    height=round(text_box[1], 3),
                    size_percent=fitted[0] if fitted is not None else 0.0,
                    shrunk_from=fitted[1] if fitted is not None else None,
                    resized_from=resized_from,
                )
            ),
        )

    @app.post("/review/caption-legibility", response_model=CaptionLegibilityResponse)
    def caption_legibility_route(req: CaptionLegibilityRequest) -> CaptionLegibilityResponse:
        """How well each sampled caption reads against the picture it is burned over.

        Renders each cue with and without captions through the export's compositor and
        measures the contrast of the letters against what immediately surrounds them —
        outline, box, shadow or bare picture. Measures; never edits.
        """
        project, media_base, label = resolve_project_source(req)
        try:
            checked = check_caption_legibility(
                project, media_base, times=req.times, samples=req.samples
            )
        except CaptionLegibilityError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        except FrameGrabError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        layout = caption_layout_report(project)
        _log.info(
            "ACT caption legibility served: cues=%d laid_out=%d source=%s",
            len(checked),
            len(layout),
            label,
        )
        return CaptionLegibilityResponse(
            threshold=CAPTION_LEGIBLE_CONTRAST,
            layout=[
                CaptionCueLayoutPayload(
                    time=entry.time,
                    clip_id=entry.clip_id,
                    text=entry.text,
                    rows=entry.rows,
                    width_fraction=entry.width_fraction,
                )
                for entry in layout
            ],
            cues=[
                CaptionCueLegibilityPayload(
                    time=cue.time,
                    clip_id=cue.clip_id,
                    text=cue.text,
                    contrast=cue.contrast,
                    fill_luminance=cue.fill_luminance,
                    surround_luminance=cue.surround_luminance,
                    box=cue.box,
                    legible=cue.legible,
                )
                for cue in checked
            ],
        )

    @app.post("/preview/text-raster", response_model=PreviewTextRasterResponse)
    def preview_text_raster_route(req: PreviewTextRasterRequest) -> PreviewTextRasterResponse:
        """Rasterise one text clip or unstyled caption through the export's own Pillow calls.

        The desktop program monitor composites the result on the GPU, so its glyphs are the
        export's glyphs (see :mod:`framepilot_engine.render.preview_text`). Pure CPU on a
        single layer; no project, media or MoviePy.
        """
        try:
            if req.kind == "text" and req.frame_time is not None:
                if req.clip_start is None or req.clip_end is None:
                    raise PreviewTextError(
                        "Text at a frame time needs its clip_start and clip_end."
                    )
                raster = typed_text_frames(
                    req.params or {},
                    req.frame_width,
                    req.frame_height,
                    clip_start=req.clip_start,
                    clip_end=req.clip_end,
                    frame_times=[req.frame_time],
                    rotates=req.rotates,
                ).rasters[0]
            elif req.kind == "text":
                raster = text_overlay_raster(
                    req.params or {}, req.frame_width, req.frame_height, rotates=req.rotates
                )
            elif req.kind == "shape":
                raster = shape_raster(
                    req.params or {}, req.frame_width, req.frame_height, rotates=req.rotates
                )
            elif req.track_style or req.clip_style:
                if req.clip_start is None or req.clip_end is None:
                    raise PreviewTextError("A styled caption needs its clip_start and clip_end.")
                raster = styled_caption_raster(
                    text=req.text or "",
                    words=req.words or [],
                    track_style=req.track_style,
                    clip_style=req.clip_style,
                    clip_start=req.clip_start,
                    clip_end=req.clip_end,
                    frame_width=req.frame_width,
                    frame_height=req.frame_height,
                    frame_time=req.frame_time if req.frame_time is not None else req.clip_start,
                )
            else:
                raster = baseline_caption_raster(req.text or "", req.frame_width, req.frame_height)
        except PreviewTextError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        return PreviewTextRasterResponse(
            width=raster.width,
            height=raster.height,
            rgba_base64=raster.base64(),
            x=raster.x,
            y=raster.y,
            animated=raster.animated,
            backdrop_base64=raster.backdrop_base64(),
            backdrop_sigma_px=raster.backdrop_sigma_px,
        )

    @app.post("/preview/caption-frames")
    def preview_caption_frames_route(req: PreviewCaptionFramesRequest) -> Response:
        """A styled caption at a window of frames, from one build of the export's caption layer.

        The desktop monitor prefetches the frames playback is about to show (every caption
        template moves with time), so it never waits on a raster per frame. The body is binary
        (see :func:`~framepilot_engine.render.preview_text.encode_caption_frames`): distinct
        rasters once each, and which one each requested frame shows. A text overlay typing itself
        in is asked for the same way, by its ``params``.
        """
        styled = bool(req.track_style or req.clip_style)
        if styled == (req.params is not None):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Frames are for a styled caption or a text overlay's params, one of the two; "
                "an unstyled cue is one raster.",
            )
        try:
            if req.params is not None:
                frames = typed_text_frames(
                    req.params,
                    req.frame_width,
                    req.frame_height,
                    clip_start=req.clip_start,
                    clip_end=req.clip_end,
                    frame_times=req.frame_times,
                    rotates=req.rotates,
                )
            else:
                frames = styled_caption_frames(
                    text=req.text or "",
                    words=req.words,
                    track_style=req.track_style,
                    clip_style=req.clip_style,
                    clip_start=req.clip_start,
                    clip_end=req.clip_end,
                    frame_width=req.frame_width,
                    frame_height=req.frame_height,
                    frame_times=req.frame_times,
                )
        except PreviewTextError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        return Response(
            content=encode_caption_frames(frames), media_type="application/octet-stream"
        )

    @app.post("/review/temporal-evidence", response_model=TemporalEvidenceBatch)
    async def temporal_evidence_route(
        req: TemporalEvidenceBatchRequest,
        request: Request,
    ) -> TemporalEvidenceBatch:
        """Measure requested frames, scopes, motion, and audio from one revision.

        This route returns evidence, never an editorial verdict. The AI SDK's
        deterministic reviewer owns thresholds and refuses missing/stale results.
        """
        project, media_base, label = resolve_project_source(req)
        cancelled = threading.Event()

        async def watch_disconnect() -> None:
            while not cancelled.is_set():
                if await request.is_disconnected():
                    cancelled.set()
                    return
                await asyncio.sleep(0.05)

        disconnect_watcher = asyncio.create_task(watch_disconnect())
        try:
            # Serialized on purpose. A batch compiles the timeline (an ffmpeg reader
            # per source clip) and decodes frames at project resolution, so its cost
            # is measured in GB, not MB. Routes run in Starlette's 40-slot threadpool,
            # so without this gate N callers each allocate a full budget at once —
            # which is exactly how a fast multi-turn agent run took a machine down.
            # The client-side bound in `review-findings.ts` is the other half; this
            # one holds for every caller, including the MCP server.
            async with _temporal_evidence_gate:
                # The gate says "one heavy batch at a time"; the governor says "and
                # nothing cheap runs behind it". Same mechanism, one layer out, so the
                # two never drift apart (plan VU8 §8.3).
                with index_governor.foreground("a temporal-evidence batch"):
                    batch = await run_in_threadpool(
                        acquire_temporal_evidence,
                        project,
                        media_base,
                        req.requests,
                        cancelled.is_set,
                    )
        except TemporalEvidenceError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        finally:
            cancelled.set()
            disconnect_watcher.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await disconnect_watcher
        _log.info(
            "ACT temporal evidence served: requests=%d source=%s",
            len(req.requests),
            label,
        )
        return batch

    @app.post("/validate-render", response_model=ValidationReport)
    def validate_render_route(req: ValidateRenderRequest) -> ValidationReport:
        """Validate a rendered output (PRD §9.4)."""
        output_path = sandbox(req.output_path)
        expected = ExpectedRender(
            duration_seconds=req.expected_duration_seconds,
            expect_audio=req.expect_audio,
            expect_video=req.expect_video,
        )
        return validate_render(output_path, expected)

    @app.post("/inspect-media", response_model=MediaInfo)
    def inspect_media_route(req: InspectMediaRequest) -> MediaInfo:
        """Probe a media file (plan 2.1)."""
        input_path = sandbox_media(req.input_path)
        try:
            return inspect_media(input_path)
        except FileNotFoundError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
        except FFmpegError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc

    # BR4.12 M3: each /mattes/* route decodes untrusted media, so it runs one request at a time
    # (a second concurrent one gets 503 busy), under one total deadline, and never echoes a
    # path back (L1: sandbox refusals and decode errors carry at most a base name).
    matte_route_locks = {
        "frame-hashes": threading.BoundedSemaphore(1),
        "locked-frames": threading.BoundedSemaphore(1),
        "monitor-tier": threading.BoundedSemaphore(1),
    }

    def matte_path(candidate: str, *, media: bool = False) -> Path:
        try:
            return sandbox_media(candidate) if media else sandbox(candidate)
        except HTTPException as exc:
            if exc.status_code == status.HTTP_400_BAD_REQUEST:
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST, "The file is outside the projects folder."
                ) from None
            raise

    def matte_busy() -> HTTPException:
        return HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "A frame check is already running; try again."
        )

    def matte_decode_failure(exc: Exception) -> HTTPException:
        if isinstance(exc, FrameHashDeadline):
            return HTTPException(
                status.HTTP_504_GATEWAY_TIMEOUT, "The frame check ran out of time."
            )
        return HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "The frames could not be decoded."
        )

    @app.post("/mattes/frame-hashes", response_model=MatteFrameHashesResponse)
    def matte_frame_hashes_route(req: MatteFrameHashesRequest) -> MatteFrameHashesResponse:
        """Decoded-frame sha256 by exact pts, for the host's media re-check (BR4.13)."""
        input_path = matte_path(req.input_path, media=True)
        if not input_path.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Media file not found.")
        lock = matte_route_locks["frame-hashes"]
        if not lock.acquire(blocking=False):
            raise matte_busy()
        try:
            deadline = time.monotonic() + matte_route_deadline(pts_count=len(req.pts))
            return MatteFrameHashesResponse(
                hashes=frame_hashes_by_pts(input_path, req.pts, req.pixel_format, deadline=deadline)
            )
        except (FrameHashError, subprocess.SubprocessError, ValueError) as exc:
            _log.info("matte frame hashes refused: %s", type(exc).__name__)
            raise matte_decode_failure(exc) from None
        finally:
            lock.release()

    @app.post("/mattes/locked-frames", response_model=MatteLockedFramesResponse)
    def matte_locked_frames_route(req: MatteLockedFramesRequest) -> MatteLockedFramesResponse:
        """Whether locked matte frames are bit-identical to their inputs and previous matte."""
        matte = matte_path(req.matte_path)
        previous = None if req.previous_matte_path is None else matte_path(req.previous_matte_path)
        for candidate in (matte, previous):
            if candidate is not None and (candidate.name != MATTE_FILE or not candidate.is_file()):
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST, "Only matte.mkv files can be compared."
                )
        if req.carried and previous is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, "Carried frames need a previous matte."
            )
        lock = matte_route_locks["locked-frames"]
        if not lock.acquire(blocking=False):
            raise matte_busy()
        try:
            result = compare_locked_frames(
                matte,
                [(item.index, item.sha256) for item in req.expected],
                previous,
                [(item.index, item.previous_index) for item in req.carried],
                deadline=time.monotonic()
                + matte_route_deadline(
                    highest_frame=max(
                        [item.index for item in req.expected]
                        + [max(item.index, item.previous_index) for item in req.carried]
                        + [0]
                    )
                ),
            )
        except (FrameHashError, subprocess.SubprocessError, ValueError) as exc:
            _log.info("matte locked frames refused: %s", type(exc).__name__)
            raise matte_decode_failure(exc) from None
        finally:
            lock.release()
        return MatteLockedFramesResponse(expected=result.expected, carried=result.carried)

    @app.post("/mattes/monitor-tier", response_model=MatteMonitorTierResponse)
    def matte_monitor_tier_route(req: MatteMonitorTierRequest) -> MatteMonitorTierResponse:
        """Make a committed artifact's monitor tier beside it (PX5.9, ADR 0181).

        One request at a time (503 busy), one total deadline sized from the frame count (504),
        hardened decodes, real folders only, digests against the pins before and after the
        pixels (409 when they differ), staged and renamed into place. No path is ever echoed.
        """
        project = matte_path(req.project_dir)
        proxy = matte_path(req.proxy_path)
        lock = matte_route_locks["monitor-tier"]
        if not lock.acquire(blocking=False):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "A monitor tier is already being made."
            )
        try:
            size = monitor_tier_size(proxy, req.rotation)
            result = make_monitor_tier(
                project,
                req.artifact.model_dump(),
                size,
                budget_seconds=matte_tier_deadline,
            )
        except MatteTierUnsafePath:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, "The matte folder is not a plain folder."
            ) from None
        except MatteTierMissing:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, "The background removal data is missing."
            ) from None
        except MatteTierChanged:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "The background removal data is not what the mask pins.",
            ) from None
        except MatteTierDeadline:
            raise HTTPException(
                status.HTTP_504_GATEWAY_TIMEOUT, "The monitor tier ran out of time."
            ) from None
        except (MatteTierError, OSError, subprocess.SubprocessError, ValueError) as exc:
            _log.info("matte monitor tier refused: %s", type(exc).__name__)
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, "The monitor tier could not be made."
            ) from None
        finally:
            lock.release()
        return MatteMonitorTierResponse(
            status=result.status,
            width=result.width,
            height=result.height,
            frame_count=result.frame_count,
            alpha=result.alpha,
        )

    #: Seconds one crop-colour request may spend decoding, in total.
    crop_colour_deadline_seconds = 60.0
    crop_colour_lock = threading.BoundedSemaphore(1)

    @app.post("/masking/crop-colour", response_model=CropColourResponse)
    def masking_crop_colour_route(req: CropColourRequest) -> CropColourResponse:
        """The CIELAB colour of each detection crop, decoded as the export decodes (AM2.7).

        The desktop's colour re-ranker asks this next to Visual Embed, so "the white car" is
        decided by a measurement of lightness and chroma as well as by SigLIP. Same hardening as
        the ``/mattes/*`` routes: sandboxed path, one request at a time (503 busy), one total
        deadline (504), hardened decodes, and no path echoed back.
        """
        media = matte_path(req.input_path, media=True)
        if not media.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Media file not found.")
        if not crop_colour_lock.acquire(blocking=False):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "A colour measurement is already running."
            )
        try:
            measured = measure_crops(
                media,
                req.fps,
                [
                    CropBox(box.time_seconds, box.x, box.y, box.width, box.height)
                    for box in req.crops
                ],
                deadline=time.monotonic() + crop_colour_deadline_seconds,
            )
        except CropColourDeadline:
            raise HTTPException(
                status.HTTP_504_GATEWAY_TIMEOUT, "The colour measurement ran out of time."
            ) from None
        except (CropColourError, subprocess.SubprocessError, ValueError) as exc:
            _log.info("crop colour refused: %s", type(exc).__name__)
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, "The frames could not be decoded."
            ) from None
        finally:
            crop_colour_lock.release()
        return CropColourResponse(
            crops=[
                None
                if colour is None
                else CropColourMeasurement(
                    neutral_share=colour.neutral_share,
                    neutral_lightness=colour.neutral_lightness,
                    lightness=colour.lightness,
                    chroma=colour.chroma,
                    pixels=colour.pixels,
                )
                for colour in measured
            ]
        )

    @app.post("/references/still", response_model=ReferenceStillResponse)
    def references_still_route(req: ReferenceStillRequest) -> ReferenceStillResponse:
        """An attached reference IMAGE, re-encoded for a vision model to look at.

        The measured profile (``/references/analyze``) is what the planner cites; this is
        the picture itself, so a model that reads images sees the logo's lettering or the
        face it was asked to keep in frame rather than a palette and a size. Same sandbox
        as the analysis — the host copied the attachment under the project's media dir.
        """
        media_path = sandbox(req.input_path)
        if not media_path.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Reference not found: {req.input_path}")
        if media_path.suffix.lower() not in _IMAGE_SUFFIXES:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Only image references have a still; {media_path.name} is not an image.",
            )
        try:
            still = reference_still(media_path, max_dimension=req.max_dimension)
        except (OSError, ValueError) as exc:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Could not read {media_path.name} as an image: {exc}",
            ) from exc
        _log.info(
            "ACT references/still: %s %dx%d %s",
            media_path.name,
            still.width,
            still.height,
            still.media_type,
        )
        return ReferenceStillResponse(**still.model_dump())

    @app.post("/references/analyze", response_model=ReferenceAnalysisResponse)
    def references_analyze_route(req: ReferenceAnalysisRequest) -> ReferenceAnalysisResponse:
        """Measure a reference video/image once (plan/system-mission P3.3).

        The file must live inside the projects sandbox (the host copies attachments
        under the project's media dir). The result is cached beside the file, keyed by
        the file's content hash, so re-attaching or re-asking never re-analyzes.
        """
        # `media_path` is `sandbox()`-resolved (PRD §18.1 boundary — see its docstring):
        # every use below is a file already proven to live inside the projects root, not
        # the raw `req.input_path`.
        media_path = sandbox(req.input_path)
        if not media_path.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Reference not found: {req.input_path}")
        content_hash = _sha256_file(media_path)
        cache_path = media_path.with_name(f"{media_path.name}.reference.json")
        # The sandbox proved the MEDIA path lives inside the root, not its sibling: a
        # cache planted as a symlink (shared zip, git clone) points wherever it likes.
        # Treat it as a miss; the write below replaces the link with a real file.
        cache_is_link = cache_path.is_symlink()
        if cache_is_link:
            _log.warning(
                "reference cache for %s is a symlink; ignoring it and re-analyzing",
                media_path.name,
            )
        if not req.refresh and not cache_is_link and cache_path.is_file():
            try:
                cached = json.loads(cache_path.read_text(encoding="utf-8"))
                if cached.get("contentHash") == content_hash:
                    _log.info("ACT references/analyze: cache hit %s", media_path.name)
                    return ReferenceAnalysisResponse.model_validate({**cached, "cached": True})
            except (OSError, ValueError) as exc:
                _log.warning("reference cache unreadable for %s: %s", media_path.name, exc)
        timeout = float(settings.asset_media_timeout_seconds)
        kind = req.kind or ("image" if media_path.suffix.lower() in _IMAGE_SUFFIXES else "video")
        try:
            if kind == "image":
                payload = analysis_to_dict(analyze_reference_image(media_path))
                response = ReferenceAnalysisResponse(
                    kind="image", content_hash=content_hash, image=payload, cached=False
                )
            else:
                payload = analysis_to_dict(analyze_reference_video(media_path, timeout=timeout))
                response = ReferenceAnalysisResponse(
                    kind="video", content_hash=content_hash, video=payload, cached=False
                )
        except (FFmpegError, OSError, ValueError) as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        try:
            _replace_file_text(
                cache_path, json.dumps(response.model_dump(by_alias=True, exclude_none=True))
            )
        except OSError as exc:
            _log.warning("reference cache not written for %s: %s", media_path.name, exc)
        _log.info("ACT references/analyze: %s %s analyzed", kind, media_path.name)
        return response

    @app.post("/asset-media", response_model=AssetMediaResponse)
    async def asset_media_route(req: AssetMediaRequest) -> AssetMediaResponse:
        """Probe an imported asset and derive read-only media for the timeline
        (duration + kind + waveform peaks). Drives the desktop import path so the
        renderer never computes media itself (plan Phase 8; render-vs-preview).

        Every ffmpeg/ffprobe subprocess spawned here (probe, waveform decode,
        thumbnail extraction) is bounded by ``settings.asset_media_timeout_seconds``
        (env ``FRAMEPILOT_ASSET_MEDIA_TIMEOUT_SECONDS``) so a crafted or looping
        input cannot hang the import path (security follow-up, plan Phase 9.5).

        CONCURRENCY-GATED (``settings.asset_media_concurrency``, env
        ``FRAMEPILOT_ASSET_MEDIA_CONCURRENCY``). A per-call timeout bounds how long
        ONE derivation may take; it says nothing about how many may run together, and
        this route had no answer to that at all. Each call spawns real ffmpeg work
        against an untouched original, so N simultaneous callers allocate N 4K decode
        pipelines and hold N of Starlette's 40 threadpool slots — the same shape as the
        temporal-evidence gate above, and the same failure it was added to stop. The
        wait happens in the event loop, NOT on a threadpool thread: a queued caller
        costs nothing while it waits, which is the whole point of gating here rather
        than with a blocking semaphore inside the sync body.

        BOUNDED per request when the caller sets ``waitSeconds``. A proxy's cost scales
        with the footage, and an hour of it held one silent request open for 302.7 s,
        past the 300 s at which Node's fetch gives up. The work runs on its own task:
        each call waits its share, answers ``pending`` with the waveform and thumbnails as
        soon as they exist, and the next call goes on waiting for the same work."""

        async def _derive(work: LeasedWork[AssetMediaResponse]) -> AssetMediaResponse:
            async with _asset_media_gate:
                if work.cancelled.is_set():
                    raise FFmpegCancelledError("Asset-media was dropped before it started.")
                return await run_in_threadpool(_derive_asset_media, req, work)

        key = req.model_dump_json(exclude={"wait_seconds"})
        answer = await _asset_media_flight.join(key, _derive, budget=req.wait_seconds)
        if isinstance(answer, InFlight):
            return answer.latest or AssetMediaResponse(pending=True)
        return answer

    def _derive_asset_media(
        req: AssetMediaRequest, work: LeasedWork[AssetMediaResponse]
    ) -> AssetMediaResponse:
        """The derivation itself, run on a threadpool thread under the gate above."""
        # Loopback-only route; the path is sandbox-checked before any disk access.
        derive_timeout = float(settings.asset_media_timeout_seconds)
        input_path = sandbox_media(req.input_path)
        try:
            info = inspect_media(input_path, timeout=derive_timeout)
        except FileNotFoundError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
        except FFmpegError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc

        has_video = len(info.video_streams) > 0
        duration = info.duration_seconds
        # A still image is a single-frame video stream that ffprobe reports with a
        # bogus ~0.04s duration; classify it on the container format, not duration
        # (see MediaInfo.is_image), or every photo imports as a zero-length "video"
        # and the timeline chases filmstrip frames that were never derived — the
        # fp-media ENOENT flood. Images take the own-source thumbnail path and get
        # no proxy (see derive_thumbnails / derive_proxy_path).
        kind = "image" if info.is_image else "video" if has_video else "audio"

        peaks: list[float] | None = None
        peaks_per_second: float | None = None
        try:
            # Reads the whole file, so its bound follows the footage like the proxy's.
            waveform = extract_waveform(
                input_path,
                buckets=req.buckets,
                timeout=whole_file_timeout(duration or 0.0, derive_timeout),
            )
            peaks = waveform.peaks
            if waveform.duration_seconds > 0:
                peaks_per_second = waveform.bucket_count / waveform.duration_seconds
        except (FFmpegError, FileNotFoundError):
            # No audio track (image / silent video) or a decode that timed out:
            # peaks stay None — the timeline falls back to a skeleton. Not an error.
            peaks = None

        thumbnail_paths = derive_thumbnails(
            input_path, kind, duration, req.thumbnails, timeout=derive_timeout
        )
        ready = AssetMediaResponse(
            pending=True,
            durationSeconds=duration,
            kind=kind,
            # Already probed above for `has_video`/`is_image`; carrying the two numbers
            # costs nothing and is the whole of schema v21.
            width=info.width,
            height=info.height,
            pixelAspectRatio=info.pixel_aspect_ratio,
            rotation=info.rotation,
            peaks=peaks,
            peaksPerSecond=peaks_per_second,
            thumbnailPaths=thumbnail_paths,
        )
        work.latest = ready

        def report(fraction: float) -> None:
            work.latest = ready.model_copy(update={"proxy_progress": fraction})

        proxy_path = (
            derive_proxy_path(
                input_path,
                kind,
                duration,
                video=info.video_streams[0] if has_video else None,
                on_progress=report,
                cancelled=work.cancelled,
            )
            if req.proxy
            else None
        )
        brain_recorded = record_asset_in_brain(input_path, req.project_id, req.asset_id, info)
        return ready.model_copy(
            update={"pending": False, "proxy_path": proxy_path, "brain_recorded": brain_recorded}
        )

    def inline_media_base() -> Path:
        """Media base directory for an INLINE project document, or fail closed.

        An inline document carries project-RELATIVE asset paths and no project
        file to resolve them against, so the base can only be the sandbox root.

        WHY this refuses instead of falling back to :func:`Path.cwd`: the old
        ``settings.projects_root or Path.cwd()`` made the engine's read base
        depend on where the process happened to be launched, and when
        ``projects_root`` was unset it turned every inline analysis/render into
        an opaque 500 — ``Path.cwd()`` itself raises ``FileNotFoundError`` once
        the launch directory is replaced (a `git checkout` in a long-running dev
        session is enough), and that unhandled error preempted the actionable
        503 :func:`sandbox` would have raised a few lines later. Sharing
        :func:`sandbox`'s failure means one misconfiguration has one diagnosis.

        :raises HTTPException: 503 if no ``projects_root`` is configured.
        """
        root = settings.projects_root
        if root is None:
            _log.error(
                "projects_root is not configured; refusing an inline project because "
                "its relative media paths have no sandbox root to resolve against. "
                "Set FRAMEPILOT_PROJECTS_ROOT."
            )
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "projects_root is not configured; path-based operations are unavailable. "
                "Set FRAMEPILOT_PROJECTS_ROOT.",
            )
        return root

    def resolve_project_source(source: AnalysisProjectSource) -> tuple[Project, Path, str]:
        """Load the project a request names — saved path OR inline document.

        The same either/or contract :func:`resolve_asset_media` implements, but
        for callers that need the whole PROJECT rather than one asset's media
        (rendering composites every clip, so there is no single asset to resolve).
        Media paths are still sandbox-checked downstream by ``index_assets``, so
        inlining a document never widens what the engine may read.

        :returns: ``(project, media_base_dir, label)`` — the label is for logs
            only, never for the response.
        :raises HTTPException: 400 on a load/validation failure; 503 when an
            inline document arrives with no ``projects_root`` configured.
        """
        if source.project_path is not None:
            resolved = sandbox(source.project_path)
            try:
                return ProjectFile.load(resolved), resolved.parent, resolved.name
            except ProjectFileError as exc:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        payload = {k: v for k, v in (source.project or {}).items() if k != "schemaVersion"}
        try:
            project = Project.model_validate(payload)
        except PydanticValidationError as exc:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, f"Invalid inline project: {exc}"
            ) from exc
        return project, inline_media_base(), "inline"

    def resolve_asset_media(
        source: AnalysisProjectSource,
        asset_id: str | None,
        *,
        need_audio: bool,
        prefer_kind: str | None = None,
    ) -> tuple[str, Path]:
        """Load a project (saved or inline) and resolve the media to analyse.

        Analysis reads a raw source, so it resolves the asset's declared path
        relative to the project file's directory — or, for an INLINE project
        document (the agent loop's unsaved working copy), relative to the
        configured projects root — and sandbox-checks it before any ffmpeg
        runs. When ``asset_id`` is omitted the first asset of a compatible kind
        is chosen (audio-bearing for silence/beats, video for scenes) so the
        common "analyse my clip" call needs no id.

        :param prefer_kind: Tried first when picking that default asset. Beat
            detection wants the soundtrack: in a bin holding both footage and a
            music file, "first compatible asset" is document order, which lands on
            silent footage as often as on the track the caller meant.
        :returns: The resolved ``(asset_id, media_path)``.
        :raises HTTPException: 400 on project-load/validation failure, 404 when
            no matching asset exists, 503 when an inline document arrives with no
            ``projects_root`` configured.
        """
        if source.project_path is not None:
            resolved_project = sandbox(source.project_path)
            try:
                project = ProjectFile.load(resolved_project)
            except ProjectFileError as exc:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
            media_base = resolved_project.parent
        else:
            # Inline document: strip the schemaVersion envelope (as ProjectFile.load
            # does) and validate. Media paths still go through sandbox() below —
            # an inline project cannot widen what the engine may read.
            payload = {k: v for k, v in (source.project or {}).items() if k != "schemaVersion"}
            try:
                project = Project.model_validate(payload)
            except PydanticValidationError as exc:
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST, f"Invalid inline project: {exc}"
                ) from exc
            media_base = inline_media_base()

        compatible = {"video", "audio"} if need_audio else {"video"}
        asset = None
        if asset_id is not None:
            asset = next((a for a in project.assets if a.id == asset_id), None)
            if asset is None:
                # List the real, analysable asset ids in the error so a caller that
                # passed a hallucinated/mistyped id (a known LLM failure mode — e.g.
                # appending a scene index to the id) can self-correct on the next
                # turn instead of dead-ending on a bare 404. Bounded so a huge bin
                # never bloats the message.
                known = [a.id for a in project.assets if a.kind in compatible]
                shown = ", ".join(known[:10]) or "(none)"
                more = f" (+{len(known) - 10} more)" if len(known) > 10 else ""
                raise HTTPException(
                    status.HTTP_404_NOT_FOUND,
                    f"Asset {asset_id!r} not found in project. Known asset ids: {shown}{more}.",
                )
        else:
            preferred = (
                next((a for a in project.assets if a.kind == prefer_kind), None)
                if prefer_kind in compatible
                else None
            )
            asset = preferred or next((a for a in project.assets if a.kind in compatible), None)
            if asset is None:
                raise HTTPException(
                    status.HTTP_404_NOT_FOUND,
                    "No asset with the required media kind to analyse.",
                )
        # Resolve the declared (project-relative) path inside the sandbox.
        media_path = sandbox_media(str(media_base / asset.path))
        return asset.id, media_path

    #: Bound on how many candidates §S5's wrong-kind reason will actually probe —
    #: even a bin with dozens of same-kind assets pays for at most this many
    #: ffprobes on the (rare) wrong-kind path before giving up on finding more.
    _COMPATIBLE_ASSET_PROBE_LIMIT = 8
    #: How many verified-compatible ids the reason names.
    _COMPATIBLE_ASSET_NAME_LIMIT = 5

    def _make_asset_media_prober(
        brain: BrainStore | None,
        assets_by_id: Mapping[str, Asset],
        media_base: Path,
        timeout: float,
    ) -> Callable[[str], MediaInfo | None]:
        """Build a cheap ``asset_id -> MediaInfo | None`` lookup for §S5 candidates.

        Checks the brain's cached probe first (already paid for by an earlier
        ``/analyze`` pass on that asset); only falls back to a fresh ffprobe when
        there is no cache and no brain. Returns ``None`` (never guesses) when the
        asset is unknown or its file cannot be probed — a candidate this can't
        verify is never named as "would work".
        """

        def probe(asset_id: str) -> MediaInfo | None:
            if brain is not None:
                row = brain.get_asset(asset_id)
                if row is not None and row.probe is not None:
                    try:
                        return MediaInfo.model_validate(row.probe)
                    except PydanticValidationError:
                        pass
            asset = assets_by_id.get(asset_id)
            if asset is None:
                return None
            try:
                path = sandbox_media(str(media_base / asset.path))
                return inspect_media(path, timeout=timeout)
            except (FileNotFoundError, FFmpegError, OSError, PathTraversalError):
                return None

        return probe

    def _assets_compatible_with(
        assets: list[Asset],
        *,
        exclude_id: str,
        needs_audio: bool,
        needs_video: bool,
        probe: Callable[[str], MediaInfo | None] | None,
    ) -> str:
        """Name up to a few other project assets *verified* to fit this analyzer.

        Used to turn a wrong-media-kind skip/unavailable reason into something
        actionable (§S5): a caller who tried a video-only asset on an
        audio-only analyzer should be told *which* asset would actually work, not
        just that this one doesn't. Declared ``kind`` only narrows the search —
        a ``kind: "video"`` asset can itself be video-only, which is exactly the
        failure that triggered this reason, so nothing is named without a real
        probe (cached or fresh) confirming it actually has the needed stream.
        """
        declared_compatible = (a for a in assets if a.id != exclude_id)
        if needs_audio:
            declared_compatible = (a for a in declared_compatible if a.kind in {"video", "audio"})
        if needs_video:
            declared_compatible = (a for a in declared_compatible if a.kind == "video")

        verified: list[str] = []
        if probe is not None:
            probed = 0
            for asset in declared_compatible:
                if (
                    probed >= _COMPATIBLE_ASSET_PROBE_LIMIT
                    or len(verified) >= _COMPATIBLE_ASSET_NAME_LIMIT
                ):
                    break
                info = probe(asset.id)
                probed += 1
                if info is None:
                    continue
                if needs_audio and not info.has_audio:
                    continue
                if needs_video and (not info.has_video or info.is_image):
                    continue
                verified.append(asset.id)

        if not verified:
            return "No other asset in this project would work for this analysis either."
        return f"Assets that would work instead: {', '.join(verified)}."

    def run_analyzer(
        kind: AnalysisKind,
        media_path: Path,
        info: MediaInfo,
        *,
        timeout: float,
        asset_id: str | None = None,
        other_assets: list[Asset] | None = None,
        probe_asset: Callable[[str], MediaInfo | None] | None = None,
    ) -> AnalysisEntry:
        """Run one analyzer for the unified pass, mapping every outcome to a
        typed :class:`AnalysisEntry` (plan B1.2).

        Per-kind failures never abort the pass: an incompatible asset is
        ``skipped``, a missing capability (whisper binary/model, no decodable
        audio) is ``unavailable`` (honest-unavailable, never fabricated), and a
        runtime error is ``failed`` with the reason — the remaining analyzers
        still return.
        """
        needs_audio = kind in {
            AnalysisKind.SILENCE,
            AnalysisKind.LOUDNESS,
            AnalysisKind.BEATS,
            AnalysisKind.TRANSCRIPTION,
        }
        needs_video = kind in {AnalysisKind.SCENES, AnalysisKind.BLACK, AnalysisKind.FREEZE}
        if needs_audio and not info.has_audio:
            # UNAVAILABLE, not SKIPPED: this is the same fact the per-analysis routes report
            # when the analyzer raises NoAudioStreamError, and the agent host settles it as a
            # warning there. As SKIPPED it settled as a hard failure — and stock video, which
            # is usually video-only, is exactly what "detect beats on the stock clip" targets.
            reason = f"{media_path.name} has no audio track, so there is nothing to analyse."
            if other_assets is not None and asset_id is not None:
                reason += " " + _assets_compatible_with(
                    other_assets,
                    exclude_id=asset_id,
                    needs_audio=True,
                    needs_video=False,
                    probe=probe_asset,
                )
            return AnalysisEntry(kind=kind, status=AnalysisEntryStatus.UNAVAILABLE, reason=reason)
        if needs_video and (not info.has_video or info.is_image):
            reason = "Asset has no video timeline to analyse."
            if other_assets is not None and asset_id is not None:
                reason += " " + _assets_compatible_with(
                    other_assets,
                    exclude_id=asset_id,
                    needs_audio=False,
                    needs_video=True,
                    probe=probe_asset,
                )
            return AnalysisEntry(kind=kind, status=AnalysisEntryStatus.SKIPPED, reason=reason)

        duration = info.duration_seconds
        try:
            if kind is AnalysisKind.PROBE:
                result: dict[str, Any] = info.model_dump(mode="json")
            elif kind is AnalysisKind.SILENCE:
                # Same MEASURE-low / REPORT-at-threshold split as `/analyze-silence`: the
                # entry carries what sat below the tier default so a filtered-empty
                # `ranges` can never be read as "this recording has no dead air".
                measured = detect_silence(
                    media_path,
                    min_silence_seconds=SILENCE_PROBE_FLOOR_SECONDS,
                    total_duration=duration,
                    timeout=timeout,
                )
                result = summarize_silence(
                    measured, min_silence_seconds=DEFAULT_MIN_SILENCE_SECONDS
                ).model_dump(mode="json", by_alias=True)
            elif kind is AnalysisKind.SCENES:
                cuts = detect_scenes(media_path, timeout=timeout)
                result = {"cuts": [c.model_dump(mode="json") for c in cuts]}
            elif kind is AnalysisKind.LOUDNESS:
                loudness = measure_loudness(media_path, timeout=timeout)
                if loudness is None:
                    return AnalysisEntry(
                        kind=kind,
                        status=AnalysisEntryStatus.UNAVAILABLE,
                        reason="ffmpeg decoded no measurable audio (ebur128 reported nothing).",
                    )
                result = loudness.model_dump(mode="json", by_alias=True)
            elif kind is AnalysisKind.BLACK:
                blacks = detect_black(media_path, timeout=timeout)
                result = {"ranges": [r.model_dump(mode="json") for r in blacks]}
            elif kind is AnalysisKind.BEATS:
                try:
                    music = analyze_music(media_path, timeout=timeout)
                except NoAudioStreamError as exc:
                    # Silent footage has nothing to detect — UNAVAILABLE (the analyzer had
                    # no input), not FAILED (the analyzer broke). Same shape as LOUDNESS
                    # above, and it keeps a caller's run alive on a video-only asset.
                    return AnalysisEntry(
                        kind=kind, status=AnalysisEntryStatus.UNAVAILABLE, reason=str(exc)
                    )
                result = music.model_dump(mode="json", by_alias=True)
            elif kind is AnalysisKind.FREEZE:
                freezes = detect_freezes(media_path, total_duration=duration, timeout=timeout)
                result = {"ranges": [r.model_dump(mode="json") for r in freezes]}
            else:  # AnalysisKind.TRANSCRIPTION
                words = _settled_transcript(
                    transcribe(media_path, timeout=timeout), media_path, asset_id, timeout
                )
                result = {"words": [w.model_dump(mode="json", by_alias=True) for w in words]}
        except (WhisperCliNotFoundError, AsrModelMissingError) as exc:
            return AnalysisEntry(kind=kind, status=AnalysisEntryStatus.UNAVAILABLE, reason=str(exc))
        except (FFmpegError, AsrError, FileNotFoundError) as exc:
            _log.warning("Analyzer %s failed for %s: %s", kind, media_path.name, exc)
            return AnalysisEntry(kind=kind, status=AnalysisEntryStatus.FAILED, reason=str(exc))
        return AnalysisEntry(kind=kind, status=AnalysisEntryStatus.OK, result=result)

    def run_analyze_pass(req: AnalyzeRequest) -> AnalyzeResponse:
        """Run one asset's depth-tiered analysis pass, cache-through the brain.

        Extracted from the ``/analyze`` route so the chunked ``/analyze/batch``
        runner (plan B5.2) reuses the exact same per-asset semantics — cache
        lookup, provenance-tracked persistence, sidecar export, bin-summary
        regeneration — one asset at a time.
        """
        timeout = float(settings.asset_media_timeout_seconds)
        resolved_id, media_path = resolve_asset_media(req, req.asset_id, need_audio=True)
        try:
            info = inspect_media(media_path, timeout=timeout)
        except FileNotFoundError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
        except FFmpegError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc

        # Loaded once so a wrong-media-kind skip/unavailable reason (§S5) can name
        # other assets in the project that would work for that analyzer, instead
        # of only saying this one doesn't. Best-effort: a load failure here must
        # never block the pass itself, since resolve_asset_media already proved
        # the project loads.
        other_assets: list[Asset] | None
        probe_asset: Callable[[str], MediaInfo | None] | None
        try:
            other_project, other_media_base, _label = resolve_project_source(req)
            other_assets = other_project.assets
        except HTTPException:
            other_assets = None
            other_media_base = None

        # Brain persistence is best-effort (plan B0.5/B1.3): any failure to open
        # or hash degrades to a fresh, unpersisted pass — never a request error.
        root = settings.projects_root
        brain: BrainStore | None = None
        content_sha: str | None = None
        if req.project_id is not None and root is not None:
            try:
                content_sha = _sha256_file(media_path)
                brain = open_brain(root.resolve(), req.project_id)
            except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
                _log.warning(
                    "Brain unavailable for /analyze (project=%s); computing fresh: %s",
                    req.project_id,
                    exc,
                )
                brain = None

        probe_asset = (
            _make_asset_media_prober(
                brain,
                {a.id: a for a in other_assets},
                other_media_base,
                timeout,
            )
            if other_assets is not None and other_media_base is not None
            else None
        )

        entries: list[AnalysisEntry] = []
        persisted = False
        try:
            if brain is not None and content_sha is not None:
                # The asset row is the cache anchor: keep its content hash and
                # probe current so a re-encoded source visibly invalidates.
                brain.upsert_asset(
                    resolved_id,
                    path=media_path.relative_to(root.resolve()).as_posix()
                    if root is not None and media_path.is_relative_to(root.resolve())
                    else str(media_path),
                    content_sha256=content_sha,
                    probe=info.model_dump(mode="json"),
                )
            for kind in kinds_for(req.depth, req.kinds):
                params_hash = analysis_params_hash(
                    kind, analyzer_effective_params(kind), content_sha256=content_sha
                )
                if brain is not None and content_sha is not None:
                    row = brain.get_analysis(resolved_id, kind=kind, params_hash=params_hash)
                    if row is not None:
                        entries.append(
                            AnalysisEntry(
                                kind=kind,
                                status=AnalysisEntryStatus.OK,
                                result=row.result,
                                cached=True,
                            )
                        )
                        continue
                entry = run_analyzer(
                    kind,
                    media_path,
                    info,
                    timeout=timeout,
                    asset_id=resolved_id,
                    other_assets=other_assets,
                    probe_asset=probe_asset,
                )
                entries.append(entry)
                if (
                    brain is not None
                    and content_sha is not None
                    and entry.status is AnalysisEntryStatus.OK
                    and entry.result is not None
                ):
                    brain.record_analysis(
                        resolved_id,
                        kind=kind,
                        depth=req.depth,
                        params_hash=params_hash,
                        result=entry.result,
                        tool=f"{kind}@v{ANALYZER_VERSIONS[kind]}",
                    )
                    persisted = True
            if (
                brain is not None
                and content_sha is not None
                and info.has_audio
                and stored_pauses(brain, resolved_id, content_sha) is None
            ):
                # Measured with the import, because a run reads them as it opens and will not
                # wait out the decode of a long recording.
                pauses = _try_pauses(media_path, info, resolved_id, timeout)
                if pauses is not None:
                    record_pauses(brain, resolved_id, content_sha, pauses)
            if persisted and brain is not None and root is not None:
                # Keep the portable JSON export in lockstep with the DB (B0.3).
                export_asset_sidecar(
                    brain, brain_dir_for(root.resolve(), str(req.project_id)), resolved_id
                )
            if brain is not None and root is not None:
                # Regenerate the media-bin digest after every pass (B1.5) — even a
                # pure cache-hit pass, so a deleted/missing digest self-heals.
                write_bin_summary(brain, brain_dir_for(root.resolve(), str(req.project_id)))
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            _log.warning(
                "Brain write failed during /analyze (project=%s); results still returned: %s",
                req.project_id,
                exc,
            )
        finally:
            if brain is not None:
                brain.close()

        _log.info(
            "ACT analyze: asset=%s depth=%s persisted=%s → %s",
            resolved_id,
            req.depth,
            persisted,
            ", ".join(f"{e.kind}:{'cache' if e.cached else e.status}" for e in entries),
        )
        return AnalyzeResponse(asset_id=resolved_id, depth=req.depth, results=entries)

    @app.post("/analyze", response_model=AnalyzeResponse)
    def analyze_route(req: AnalyzeRequest) -> AnalyzeResponse:
        """Run a depth-tiered analysis pass over one asset (plan B1.2).

        quick = probe+silence; standard = +scenes+loudness+black;
        deep = +beats+freeze+transcription. An explicit ``kinds`` list
        overrides the tier. The single-analyzer routes remain for callers
        that need custom parameters (back-compat).
        """
        return run_analyze_pass(req)

    def _resolve_batch_job(store: BrainStore, req: AnalyzeBatchRequest) -> JobRow:
        """Get the caller's in-flight batch job, or create one with a fixed worklist.

        A continuation call (``jobId`` names an existing job) resumes it as-is —
        the worklist and depth are whatever the job was created with, never
        re-derived, so pacing is stable across turns. A fresh job's worklist is
        the explicit ``assetIds`` (deduped, order preserved) or every analysable
        asset in the project; its id is minted when the caller supplied none.
        """
        if req.job_id is not None:
            existing = store.get_job(req.job_id)
            if existing is not None:
                if existing.kind != BATCH_JOB_KIND:
                    raise HTTPException(
                        status.HTTP_409_CONFLICT,
                        f"Job {req.job_id!r} exists but is not an {BATCH_JOB_KIND} job.",
                    )
                return existing
        # Stickers are elements, not footage: there is nothing in one to analyse (EL6a.6).
        if req.asset_ids is not None:
            asset_ids = [a for a in dict.fromkeys(req.asset_ids) if not is_element_asset_id(a)]
        else:
            project = load_project_document(req.project_path, req.project)
            asset_ids = [
                a.id
                for a in project.assets
                if a.kind in ANALYZABLE_ASSET_KINDS and not is_element_asset_id(a.id)
            ]
        job_id = req.job_id or f"{BATCH_JOB_KIND}-{uuid4().hex}"
        return store.create_job(
            job_id,
            kind=BATCH_JOB_KIND,
            payload={"assetIds": asset_ids, "depth": str(req.depth), "cursor": 0},
        )

    @app.post("/analyze/batch", response_model=AnalyzeBatchResponse)
    def analyze_batch_route(req: AnalyzeBatchRequest) -> AnalyzeBatchResponse:
        """Analyse a media bin one bounded slice per call (plan B5.2).

        The davinci ``media_analysis_jobs`` pattern: instead of one call that
        risks the 120s timeout on a bin of many assets, the agent loop *paces*
        the work across turns. Each call processes up to ``maxAssets`` assets
        starting at the job's persisted cursor, advances the cursor in the
        brain ``jobs`` journal, and returns ``{jobId, cursor, total, done}``.
        The caller repeats with the returned ``jobId`` until ``done``.

        The asset worklist is fixed when the job is created (from an explicit
        ``assetIds`` or every analysable asset in the project) and stored in
        the job payload, so pacing is stable even if the working copy changes
        mid-run. Per-asset failures never abort the batch: the asset is
        reported ``ok=false`` with the reason and the cursor still advances
        (no silent loss, no infinite retry). Honest-unavailable: no sandbox
        root reports ``available=false`` with the reason.
        """
        root = settings.projects_root
        if root is None:
            return AnalyzeBatchResponse(
                available=False,
                reason="Batch analysis journals jobs in the brain, which requires a "
                "configured sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )

        # Phase 1 — resolve or create the job, read its worklist + cursor. The
        # brain is opened only for this bookkeeping and CLOSED before any
        # analysis runs, so run_analyze_pass's own per-asset brain connection
        # never contends with this one (single-writer, one connection at a time).
        try:
            with open_brain(root.resolve(), req.project_id) as store:
                sweep_interrupted_jobs_once(store, req.project_id)
                job = _resolve_batch_job(store, req)
                asset_ids = [str(a) for a in job.payload.get("assetIds", [])]
                depth = AnalysisDepth(job.payload.get("depth", req.depth))
                cursor = int(job.payload.get("cursor", 0))
                total = len(asset_ids)
                if cursor >= total:
                    # Already finished (idempotent re-poll of a completed job).
                    return AnalyzeBatchResponse(
                        available=True,
                        job_id=job.id,
                        cursor=cursor,
                        total=total,
                        done=True,
                    )
                store.update_job(
                    job.id, state=JobState.RUNNING, progress=cursor / total if total else 1.0
                )
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return AnalyzeBatchResponse(available=False, reason=str(exc))

        # Phase 2 — analyse this slice. Each asset reuses run_analyze_pass, which
        # opens/persists its own brain pass; a per-asset error is captured, never
        # fatal to the batch.
        slice_ids = asset_ids[cursor : cursor + req.max_assets]
        items: list[AnalyzeBatchItem] = []
        for asset_id in slice_ids:
            asset_req = AnalyzeRequest.model_validate(
                {
                    **({"project_path": req.project_path} if req.project_path else {}),
                    **({"project": req.project} if req.project is not None else {}),
                    "projectId": req.project_id,
                    "assetId": asset_id,
                    "depth": depth,
                }
            )
            try:
                pass_result = run_analyze_pass(asset_req)
                items.append(
                    AnalyzeBatchItem(
                        asset_id=asset_id, ok=True, depth=depth, results=pass_result.results
                    )
                )
            except HTTPException as exc:
                _log.warning("Batch analyse skipped asset %s: %s", asset_id, exc.detail)
                items.append(AnalyzeBatchItem(asset_id=asset_id, ok=False, reason=str(exc.detail)))

        # Phase 3 — persist the advanced cursor + terminal state.
        new_cursor = cursor + len(slice_ids)
        done = new_cursor >= total
        try:
            with open_brain(root.resolve(), req.project_id) as store:
                store.update_job(
                    job.id,
                    state=JobState.DONE if done else JobState.RUNNING,
                    progress=new_cursor / total if total else 1.0,
                    payload={**job.payload, "cursor": new_cursor},
                )
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            # The analysis itself is persisted per asset; only the journal cursor
            # could not advance. Report honestly so the caller can retry rather
            # than loop forever thinking it never progressed.
            return AnalyzeBatchResponse(available=False, reason=f"cursor not persisted: {exc}")

        _log.info(
            "ACT analyze batch: project=%s job=%s cursor=%d/%d done=%s slice=%d",
            req.project_id,
            job.id,
            new_cursor,
            total,
            done,
            len(slice_ids),
        )
        return AnalyzeBatchResponse(
            available=True,
            job_id=job.id,
            cursor=new_cursor,
            total=total,
            done=done,
            items=items,
        )

    @app.get("/brain/analysis", response_model=BrainAnalysisResponse)
    def brain_analysis_route(
        projectId: str, assetId: str | None = None, kind: str | None = None
    ) -> BrainAnalysisResponse:
        """Read persisted analysis rows from a project's brain (plan B1.3/B1.4).

        The TS orchestrator warms its ``AnalysisResultsBag`` from this route at
        run start instead of re-running ffmpeg. Honest-unavailable: a missing
        root/brain reports ``available=False`` with the reason and zero rows.
        """
        report = brain_status(settings.projects_root, projectId)
        if not report.available:
            return BrainAnalysisResponse(available=False, reason=report.reason)
        root = settings.projects_root
        assert root is not None  # available=True implies a configured root
        try:
            with open_brain(root.resolve(), projectId) as store:
                rows = store.list_analysis(assetId, kind=kind)
        except (BrainError, BrainSchemaError, PathTraversalError) as exc:
            return BrainAnalysisResponse(available=False, reason=str(exc))
        return BrainAnalysisResponse(available=True, results=rows)

    def sweep_interrupted_jobs_once(store: BrainStore, project_id: str) -> int:
        """Flag a project's non-terminal jobs ``interrupted`` on first touch (B5.1).

        The durable job journal only earns its keep if work cut off by a
        sidecar crash/restart is *visible* instead of silently stuck as
        ``queued``/``running`` forever. On the first time this process opens a
        given project's brain for job work, any still-non-terminal job is
        flagged ``interrupted`` — it cannot be making progress, because no job
        runs in the background here (each ``/analyze/batch`` slice completes
        within its request). Idempotent per process, so a job created *after*
        the sweep in this same process is never touched.
        """
        with _swept_brain_jobs_lock:
            if project_id in _swept_brain_jobs:
                return 0
            _swept_brain_jobs.add(project_id)
        flagged = store.mark_interrupted_jobs()
        if flagged:
            _log.info(
                "ACT brain jobs sweep: project=%s flagged %d interrupted", project_id, flagged
            )
        return flagged

    @app.get("/brain/jobs", response_model=BrainJobsResponse)
    def brain_jobs_route(projectId: str, state: str | None = None) -> BrainJobsResponse:
        """List a project's journaled jobs, oldest first (plan B5.1).

        On the first touch this process, non-terminal jobs left over from a
        prior run are flagged ``interrupted`` first (see
        :func:`sweep_interrupted_jobs_once`) so a restart never hides lost work.
        Honest-unavailable: a missing root/brain reports ``available=False``
        with the reason and zero jobs. An unknown ``state`` filter is a 422.
        """
        parsed_state: JobState | None = None
        if state is not None:
            try:
                parsed_state = JobState(state)
            except ValueError as exc:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    f"Unknown job state {state!r}; expected one of "
                    f"{', '.join(s.value for s in JobState)}.",
                ) from exc
        report = brain_status(settings.projects_root, projectId)
        if not report.available:
            return BrainJobsResponse(available=False, reason=report.reason)
        root = settings.projects_root
        assert root is not None  # available=True implies a configured root
        try:
            with open_brain(root.resolve(), projectId) as store:
                sweep_interrupted_jobs_once(store, projectId)
                jobs = store.list_jobs(state=parsed_state)
        except (BrainError, BrainSchemaError, PathTraversalError) as exc:
            return BrainJobsResponse(available=False, reason=str(exc))
        return BrainJobsResponse(available=True, jobs=jobs)

    def resolve_brain_dir(project_id: str) -> Path:
        """The sandboxed brain directory for a project id (plan B6.1).

        :raises HTTPException: 503 with no configured root, 400 on traversal.
        """
        root = settings.projects_root
        if root is None:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Project memory requires a configured sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        try:
            return brain_dir_for(root, project_id)
        except PathTraversalError as exc:  # untrusted project_id
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    def resolve_soul_root() -> Path:
        """The cross-project soul directory (plan B6.2).

        Settings win over the ``~/.framepilot/soul`` default so a test or a
        portable install never writes the real home directory.
        """
        return settings.soul_root if settings.soul_root is not None else soul_root()

    def _identity(
        project_id: str, act: Callable[[BrainStore], IdentityResponse]
    ) -> IdentityResponse:
        """Open the project brain for one identity call, honest-unavailable on any failure."""
        root = settings.projects_root
        if root is None:
            return IdentityResponse(
                available=False,
                reason="Face recognition lives in the project brain, which requires a "
                "configured sandbox root (set FRAMEPILOT_PROJECTS_ROOT).",
            )
        try:
            with open_brain(root.resolve(), project_id) as store:
                return act(store)
        except (BrainError, BrainSchemaError, PathTraversalError, OSError) as exc:
            return IdentityResponse(available=False, reason=str(exc))

    def _identity_state(store: BrainStore) -> IdentityResponse:
        return IdentityResponse(
            available=True,
            consent=store.face_recognition_consent(),
            people=len(store.list_entities(kind="person")),
        )

    @app.get("/brain/identity", response_model=IdentityResponse)
    def brain_identity_route(projectId: str) -> IdentityResponse:
        """Whether this project opted in to face recognition, and how many people it knows."""
        return _identity(projectId, _identity_state)

    @app.post("/brain/identity/consent", response_model=IdentityResponse)
    def brain_identity_consent_route(req: IdentityRequest) -> IdentityResponse:
        """Record the editor's opt-in or opt-out. Off by default; per project; local only."""
        if req.consent is None:
            raise HTTPException(status_code=422, detail="consent is required.")
        consent = req.consent

        def act(store: BrainStore) -> IdentityResponse:
            store.set_face_recognition_consent(consent, actor="editor")
            return _identity_state(store)

        return _identity(req.project_id, act)

    @app.post("/brain/identity/delete", response_model=IdentityResponse)
    def brain_identity_delete_route(req: IdentityRequest) -> IdentityResponse:
        """Delete every stored identity in one action, and withdraw consent with it."""

        def act(store: BrainStore) -> IdentityResponse:
            removed = store.delete_identity_data(actor="editor")
            state = _identity_state(store)
            return state.model_copy(
                update={"deleted_people": removed.people, "deleted_shots": removed.shots}
            )

        return _identity(req.project_id, act)

    @app.post("/brain/memory", response_model=BrainMemoryResponse)
    def brain_memory_route(req: BrainMemoryRequest) -> BrainMemoryResponse:
        """Append one entry to a project's narrative memory (plan B6.1/B6.2).

        Fed by the host's ``recordRejected``/``recordAccepted`` and run
        summaries. A ``corrections`` entry also feeds the cross-project
        promotion heuristic: the same correction in a second project promotes it
        to the soul (B6.2). Passing ``soulDoc`` is the explicit "remember this
        across projects" path and writes the soul directly.

        Writes only markdown — no project mutation, so nothing here needs the
        patch engine.
        """
        brain_dir = resolve_brain_dir(req.project_id)
        ts = datetime.now(UTC).isoformat()
        entry = MemoryEntry(
            tier=req.tier, title=req.title, body=req.body, patch_id=req.patch_id, ts=ts
        )
        path = append_memory_entry(brain_dir, entry)
        root = resolve_soul_root()
        promoted = False
        if req.tier is MemoryTier.CORRECTIONS:
            promoted = note_correction(root, req.title, req.project_id, ts=ts)
        soul_path: Path | None = None
        if req.soul_doc is not None:
            soul_path = append_soul_note(
                root,
                req.soul_doc,
                title=req.title,
                ts=ts,
                body=req.body,
                project_id=req.project_id,
            )
        return BrainMemoryResponse(
            available=True,
            path=str(path),
            promoted=promoted,
            soul_path=str(soul_path) if soul_path is not None else None,
        )

    @app.post("/brain/session-context", response_model=SessionContext)
    def brain_session_context_route(req: SessionContextRequest) -> SessionContext:
        """Assemble everything a model should know at session start (plan B6.3).

        The davinci ``session_start_context`` idea, budget-aware: the media
        digest, the last session's note, the recent corrections/decisions, and
        the cross-project soul — bounded to their tails so this can be injected
        as a context tier rather than dumped.

        ``available=False`` only when we genuinely cannot look (no sandbox root,
        traversal-rejected id). A project with no brain yet is available with
        empty sections and a ``status`` that says ``exists: false`` — a first
        run is not an error.
        """
        root = settings.projects_root
        if root is None:
            return SessionContext(
                available=False,
                reason=(
                    "projects_root is not configured (set FRAMEPILOT_PROJECTS_ROOT); "
                    "session context lives under the sandboxed derived directory."
                ),
            )
        project_id = req.project_id
        if project_id is None:
            if req.project_path is None and req.project is None:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "projectId is required when no project source is supplied.",
                )
            project_id = load_project_document(req.project_path, req.project).id
        try:
            brain_dir = brain_dir_for(root, project_id)
        except PathTraversalError as exc:  # untrusted project_id
            return SessionContext(available=False, reason=str(exc))
        summary_path = bin_summary_path(brain_dir)
        bin_summary = summary_path.read_text(encoding="utf-8") if summary_path.exists() else ""
        context = SessionContext(
            available=True,
            status=brain_status(root, project_id),
            bin_summary=bin_summary,
            session_note=latest_session_note(brain_dir),
            corrections=tail_entries(
                read_tier(brain_dir, MemoryTier.CORRECTIONS), SESSION_CONTEXT_TAIL_ENTRIES
            ),
            decisions=tail_entries(
                read_tier(brain_dir, MemoryTier.DECISIONS), SESSION_CONTEXT_TAIL_ENTRIES
            ),
            soul=soul_digest(resolve_soul_root()),
        )
        _log.info("ACT session context: project=%s", project_id)
        return context

    @app.post("/analyze-silence", response_model=SilenceAnalysisResponse)
    def analyze_silence_route(req: AnalyzeSilenceRequest) -> SilenceAnalysisResponse:
        """Detect silent ranges in an asset's audio (ffmpeg silencedetect, plan 9.2)."""
        timeout = float(settings.asset_media_timeout_seconds)
        resolved_id, media_path = resolve_asset_media(req, req.asset_id, need_audio=True)
        # Omitted optionals fall back to the analysis defaults (no None override).
        noise = req.noise_floor_db if req.noise_floor_db is not None else DEFAULT_NOISE_FLOOR_DB
        min_gap = (
            req.min_silence_seconds
            if req.min_silence_seconds is not None
            else DEFAULT_MIN_SILENCE_SECONDS
        )
        # MEASURE low, REPORT at the requested threshold. silencedetect applies `d=`
        # inside ffmpeg, so measuring at `min_gap` makes a sub-threshold gap physically
        # unreportable and the empty list that comes back cannot be told apart from
        # silent-free audio. Probing at the floor costs the same single decode.
        probe_floor = min(min_gap, SILENCE_PROBE_FLOOR_SECONDS)
        try:
            measured = _analysis_flight.join(
                # Keyed by what actually RAN (the floor), so two callers asking for
                # different thresholds share one decode and each filters it themselves.
                f"silence:{media_path}:{noise}:{probe_floor}",
                lambda: detect_silence(
                    media_path,
                    noise_floor_db=noise,
                    min_silence_seconds=probe_floor,
                    timeout=timeout,
                ),
            )
        except NoAudioStreamError as exc:
            # A video-only asset is a fact about the file, not a decode fault — and "this
            # media has no silence to report" is a RESULT, exactly like the empty `beats`
            # a silent asset returns from /detect-beats. Reporting it as an error would
            # terminate a whole agent run over one silent-video asset.
            _log.info("ACT analyze-silence: asset=%s → no audio track (%s)", resolved_id, exc)
            return SilenceAnalysisResponse(asset_id=resolved_id, ranges=[], reason=str(exc))
        except (FFmpegError, FileNotFoundError) as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        summary = summarize_silence(
            measured,
            min_silence_seconds=min_gap,
            probe_floor_seconds=probe_floor,
            noise_floor_db=noise,
        )
        _log.info(
            "ACT analyze-silence: asset=%s → %d of %d measured silences at >=%.2fs "
            "(longest %.3fs, %.2fs below)",
            resolved_id,
            len(summary.ranges),
            summary.measured_count,
            min_gap,
            summary.longest_seconds,
            summary.below_threshold_seconds,
        )
        return SilenceAnalysisResponse(
            asset_id=resolved_id,
            ranges=summary.ranges,
            measured_count=summary.measured_count,
            longest_seconds=summary.longest_seconds,
            below_threshold_seconds=summary.below_threshold_seconds,
            probe_floor_seconds=summary.probe_floor_seconds,
            # Echo the thresholds the measurement actually USED. Omitting them let the
            # response fall back to the model defaults, so a -40 dB request came back
            # labelled -30 dB and the agent told the editor "9 stretches under -30 dB"
            # for a measurement taken somewhere else entirely (run a53b7c1f).
            noise_floor_db=summary.noise_floor_db,
            min_silence_seconds=summary.min_silence_seconds,
        )

    @app.post("/detect-scenes", response_model=SceneAnalysisResponse)
    def detect_scenes_route(req: DetectScenesRequest) -> SceneAnalysisResponse:
        """Detect scene-cut timestamps in an asset's video (ffmpeg scene score, plan 9.2)."""
        timeout = float(settings.asset_media_timeout_seconds)
        resolved_id, media_path = resolve_asset_media(req, req.asset_id, need_audio=False)
        threshold = req.threshold if req.threshold is not None else DEFAULT_SCENE_THRESHOLD
        try:
            cuts = detect_scenes(media_path, threshold=threshold, timeout=timeout)
        except (FFmpegError, FileNotFoundError) as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        _log.info("ACT detect-scenes: asset=%s → %d scene cuts", resolved_id, len(cuts))
        return SceneAnalysisResponse(asset_id=resolved_id, cuts=cuts)

    @app.post("/detect-beats", response_model=BeatAnalysisResponse)
    def detect_beats_route(req: DetectBeatsRequest) -> BeatAnalysisResponse:
        """Map an asset's music: tempo, beats, bars, sections, hits and ending (ADR 0212)."""
        timeout = float(settings.asset_media_timeout_seconds)
        resolved_id, media_path = resolve_asset_media(
            req, req.asset_id, need_audio=True, prefer_kind="audio"
        )
        try:
            music = _analysis_flight.join(
                f"beats:{media_path}", lambda: analyze_music(media_path, timeout=timeout)
            )
        except NoAudioStreamError as exc:
            # A silent clip is a fact about the asset, not a decode fault — and "this media
            # has no beats" is a RESULT, exactly like the empty `ranges` a fully-loud clip
            # returns from /analyze-silence. Reporting it as an error made a single silent
            # asset terminate a whole agent run; reporting it as an empty analysis with the
            # reason attached lets the caller pick a music asset or edit without a grid.
            _log.info("ACT detect-beats: asset=%s → no audio track (%s)", resolved_id, exc)
            return BeatAnalysisResponse(asset_id=resolved_id, duration=0.0, reason=str(exc))
        except (FFmpegError, FileNotFoundError) as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        _log.info(
            "ACT detect-beats: asset=%s → %d beats, bpm=%s, %d sections",
            resolved_id,
            len(music.beats),
            f"{music.tempo_bpm:.1f}" if music.tempo_bpm is not None else "not steady",
            len(music.sections),
        )
        return BeatAnalysisResponse(asset_id=resolved_id, **music.model_dump())

    @app.get("/asr/status", response_model=AsrStatusResponse)
    def asr_status_route(model: str = DEFAULT_ASR_MODEL) -> AsrStatusResponse:
        """Report local whisper-cli binary + model readiness (plan H0.1)."""
        status = get_status(model)
        return AsrStatusResponse(
            binary_available=status.binary_available,
            binary_path=status.binary_path,
            model=status.model,
            model_present=status.model_present,
            model_path=status.model_path,
            download_size_bytes=status.download_size_bytes,
        )

    @app.post("/asr/setup", response_model=AsrSetupResponse)
    async def asr_setup_route(req: AsrSetupRequest) -> AsrSetupResponse:
        """Download + SHA256-verify the local ASR model (explicit step, plan H0.1).

        Runs on a worker thread rather than inline: the download takes tens of
        seconds to minutes, and awaiting it on the event loop would freeze every
        other route — including ``GET /asr/setup/progress``, the one the UI needs
        most while this is running.
        """
        try:
            path = await run_in_threadpool(asr_setup.run, req.model)
        except AsrSetupBusyError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
        except AsrSetupCancelledError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
        except AsrModelChecksumError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        except AsrError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        _log.info("ACT asr setup: model=%s path=%s", req.model, path)
        return AsrSetupResponse(model=req.model, path=str(path))

    @app.get("/asr/setup/progress", response_model=AsrSetupProgressResponse)
    def asr_setup_progress_route() -> AsrSetupProgressResponse:
        """Real byte-level progress of the in-flight (or last) model download."""
        return AsrSetupProgressResponse.of(asr_setup.snapshot())

    @app.post("/asr/setup/cancel", response_model=AsrSetupProgressResponse)
    def asr_setup_cancel_route() -> AsrSetupProgressResponse:
        """Abort an in-flight model download; the partial file is discarded.

        Idempotent: cancelling when nothing is running is a no-op that reports
        the current state, not an error.
        """
        asr_setup.cancel()
        return AsrSetupProgressResponse.of(asr_setup.snapshot())

    @app.post("/transcribe", response_model=TranscribeResponse)
    def transcribe_route(req: TranscribeRequest) -> TranscribeResponse:
        """Transcribe an asset's audio with the chosen provider (plan H0.1).

        Honest-unavailable: a missing binary/model is reported as 503 (never a
        fabricated transcript) so the caller can surface an actionable "run
        setup" message instead of silently producing empty/fake captions.
        """
        timeout = float(settings.asset_media_timeout_seconds)
        resolved_id, media_path = resolve_asset_media(req, req.asset_id, need_audio=True)

        # Provider selection is explicit. Falling from TwelveLabs to local whisper
        # would make Settings lie, change privacy/cost behavior, and make accuracy
        # unpredictable. The desktop host indexes the requested asset first; this
        # route then reads TwelveLabs' native word-level transcript.
        if req.provider == "twelvelabs":
            tl = resolve_twelvelabs(req.twelve_labs_key or settings.twelvelabs_api_key)
            root = settings.projects_root
            if tl.client is None:
                raise HTTPException(
                    status.HTTP_503_SERVICE_UNAVAILABLE,
                    tl.reason or "TwelveLabs is not configured.",
                )
            if req.project_id is None or root is None:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "TwelveLabs transcription needs a saved project and configured projects root.",
                )
            try:
                tl_words = _tl_transcribe(tl.client, root.resolve(), req.project_id, resolved_id)
            except TwelveLabsAuthError as exc:
                raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(exc)) from exc
            except TwelveLabsError as exc:
                raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
            if tl_words is None:
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    "TwelveLabs has not finished indexing this asset yet. "
                    "Retry after indexing completes.",
                )
            # Without the nulls: their absence is how the editor tells a hosted transcript
            # from a local one (editor-core `transcript-timing.ts`, #179).
            return TranscribeResponse(
                asset_id=resolved_id,
                words=[
                    w.model_dump(by_alias=True, exclude_none=True)
                    for w in _settled_transcript(tl_words, media_path, resolved_id, timeout)
                ],
            )

        try:
            words = transcribe(
                media_path, model=req.model, timeout=timeout, use_cache=req.use_cache
            )
        except (WhisperCliNotFoundError, AsrModelMissingError) as exc:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from exc
        except AsrError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        except FileNotFoundError as exc:
            # The content-hash cache opens the media first, so a file removed from disk used
            # to escape as a 500 carrying a raw traceback message.
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                f"The media for asset {resolved_id} is missing from disk ({media_path.name}). "
                "Relink or re-import it, then transcribe again.",
            ) from exc
        _log.info("ACT transcribe: asset=%s → %d words", resolved_id, len(words))
        # Stamp the attribution here (schema v12, ADR 0076): this is the one place
        # that knows which asset was transcribed, and an unattributed transcript is
        # ambiguous the moment a project has two camera files. `by_alias` because
        # the TS contract reads camelCase — a bare model_dump() would emit
        # `asset_id` and the mapper would never see it.
        # Nulls stay in: `confidence: null` and `speaker: null` are how the editor tells a
        # local transcript from a hosted one (editor-core `transcript-timing.ts`, #179).
        return TranscribeResponse(
            asset_id=resolved_id,
            words=[
                w.model_dump(by_alias=True)
                for w in _settled_transcript(words, media_path, resolved_id, timeout)
            ],
        )

    @app.post("/asr/prepare-audio")
    def asr_prepare_audio_route(req: TranscribeRequest) -> Response:
        """Decode an asset's audio to a mono-16k PCM WAV for host-side chunking.

        The hosted ASR providers (groq/nvidia) run in the desktop host — their API
        keys never reach the sidecar — so long audio is split into fixed windows and
        uploaded from there. The only place that can decode arbitrary media is the
        engine, so it returns the canonical WAV and the host slices + transcribes it.
        Same sandbox contract as ``/transcribe`` (saved project, need_audio).
        """
        timeout = float(settings.asset_media_timeout_seconds)
        _resolved_id, media_path = resolve_asset_media(req, req.asset_id, need_audio=True)
        try:
            wav = extract_mono16k_wav(media_path, timeout=timeout)
        except AsrError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
        return Response(content=wav, media_type="audio/wav")

    return app


def _sha256_file(path: Path, *, chunk_bytes: int = 1 << 20) -> str:
    """Streaming SHA256 of a file — the brain's cache-invalidation key (B1.3).

    Chunked so a minutes-long camera original never loads into memory at once.
    """
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(chunk_bytes):
            digest.update(chunk)
    return digest.hexdigest()


def _replace_file_text(path: Path, text: str) -> None:
    """Write ``text`` to ``path`` by swapping a fresh sibling file into place.

    WHY not ``path.write_text``: this writes beside user media, in a folder a shared
    zip or a git clone controls. ``write_text`` follows a symlink planted at ``path``
    and CREATES the target of a dangling one, so the engine would write outside the
    projects root. ``Path.replace`` (``os.replace``) swaps the directory entry itself:
    a link at ``path`` is replaced, never written through. The temp file is created
    exclusively in the same directory (same filesystem, so the swap is atomic) and
    removed if anything fails before the swap.

    :param path: Destination file; its parent must already be a sandboxed directory.
    :param text: UTF-8 text to store.
    :raises OSError: If the temp file cannot be created, written, or swapped in.
    """
    descriptor, temp_name = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
    )
    temp_path = Path(temp_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(text)
        temp_path.replace(path)
    except BaseException:
        # A failed cleanup must not mask the failure the caller needs to see.
        with contextlib.suppress(OSError):
            temp_path.unlink(missing_ok=True)
        raise


def _load_project(project_path: Path) -> Project:
    """Load a project file, mapping load failures to HTTP 400.

    ``project_path`` is already sandbox-resolved by the route (see
    ``create_app.sandbox``); this function never re-derives it from raw input.
    Shared by the async ``/render`` submit path and the synchronous preview
    path so the "is this project loadable" validation lives in one place.
    """
    try:
        return ProjectFile.load(project_path)
    except ProjectFileError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


def _run_render(
    project_path: Path,
    settings: ExportSettings | None,
    *,
    preview: bool,
    burn_captions: bool = False,
    denoise: bool = False,
    loudness: str | None = None,
    limiter: bool = False,
) -> RenderJob:
    """Load a project and render it synchronously (used by the preview route only).

    The render driver itself never raises (failures become a ``FAILED`` job), so
    only project-load errors surface as HTTP errors here.
    """
    path = project_path
    project = _load_project(path)
    opts = RenderOptions(
        settings=settings or ExportSettings(),
        preview=preview,
        burn_captions=burn_captions,
        denoise=denoise,
        loudness=loudness,
        limiter=limiter,
    )
    _log.info(
        "ACT render start: settings=%s preview=%s burn_captions=%s path=%s",
        opts.settings.model_dump(),
        preview,
        burn_captions,
        path.name,
    )
    job = render(project, opts, base_dir=path.parent)
    _log.info("ACT render done: state=%s output=%s", job.state, getattr(job, "output_path", None))
    return job


PARENT_PID_ENV = "FRAMEPILOT_PARENT_PID"
_PARENT_WATCH_INTERVAL_SECONDS = 2.0
_PARENT_WATCH_GRACE_SECONDS = 10.0


def _parent_is_alive(pid: int) -> bool:
    """Is ``pid`` still a live process this user can signal?"""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # Alive, owned by someone else (a pid the OS has already recycled). Treat as
        # alive: exiting on a recycled pid would kill a healthy engine.
        return True
    return True


class ParentWatchdog:
    """A running parent watchdog, and the means to call it off.

    WHY this is stoppable: the watcher is a daemon thread whose last act is ``os._exit``.
    A thread like that left running after its purpose is served does not merely leak — it
    takes the whole process down at an arbitrary later moment, with no traceback and no
    exit handlers, killing whatever happens to be running then. That is exactly what a
    test which starts a real watchdog and returns does, and the victim is unrelated code
    a minute later.
    """

    def __init__(self, thread: threading.Thread, stopped: threading.Event) -> None:
        self.thread = thread
        self._stopped = stopped

    def stop(self, timeout: float | None = 5.0) -> None:
        """Call the watchdog off and wait for its thread to end.

        :param timeout: Seconds to wait for the thread; ``None`` waits forever.
        """
        self._stopped.set()
        self.thread.join(timeout)

    def __enter__(self) -> ParentWatchdog:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.stop()


def start_parent_watchdog(
    pid: int | None = None,
    *,
    interval_seconds: float = _PARENT_WATCH_INTERVAL_SECONDS,
    grace_seconds: float = _PARENT_WATCH_GRACE_SECONDS,
) -> ParentWatchdog | None:
    """Exit when the process that spawned this engine is gone.

    WHY: the desktop app spawns the engine detached, in its own process group, so that a
    running encode can be signalled as a group. The cost of that is that a hard death of
    the app — ``kill -9``, Force Quit, a crash — leaves the engine alive and still holding
    its port. The next launch then cannot bind: the sidecar manager burns its whole restart
    budget losing to a process nobody owns, and the user's app comes back with no engine at
    all (no render, no analysis, no agent). The engine is the only process that can notice
    this, because it is the one that outlived its owner.

    Deliberately a poll on ``os.kill(pid, 0)`` rather than reading stdin or ``os.getppid``:
    the immediate parent in dev is the ``uv`` wrapper, not the app, so ``getppid`` watches
    the wrong process; and the engine's stdio is inherited, not a pipe we can watch.

    :param pid: The pid to watch; defaults to ``FRAMEPILOT_PARENT_PID``.
    :returns: The running watchdog, or ``None`` when no parent pid was configured.
    """
    raw = str(pid) if pid is not None else os.environ.get(PARENT_PID_ENV, "").strip()
    if not raw.isdigit() or int(raw) <= 1:
        return None
    watched = int(raw)
    stopped = threading.Event()

    def _watch() -> None:
        # Every wait below is on the stop event rather than `time.sleep`, so `stop()`
        # takes effect immediately instead of after a full interval or grace period.
        while _parent_is_alive(watched):
            if stopped.wait(interval_seconds):
                return
        if stopped.is_set():
            return
        _log.warning(
            "ACT parent process %d is gone; shutting the engine down so its port is freed",
            watched,
        )
        # SIGTERM first so uvicorn runs its shutdown (in-flight renders get their own
        # cleanup); _exit only if that does not finish, because an engine that refuses to
        # die is the exact failure this watchdog exists to prevent.
        os.kill(os.getpid(), signal.SIGTERM)
        # A stop during the grace means someone else has taken over the shutdown, so do
        # not hard-exit out from under them.
        if stopped.wait(grace_seconds):
            return
        os._exit(1)

    thread = threading.Thread(target=_watch, name="framepilot-parent-watchdog", daemon=True)
    thread.start()
    return ParentWatchdog(thread, stopped)


def serve(host: str | None = None, port: int | None = None) -> None:
    """Run the sidecar via uvicorn using configured host/port.

    :param host: Override bind host; defaults to ``settings.python_api_host``.
    :param port: Override bind port; defaults to ``settings.python_api_port``.
    """
    import uvicorn  # Local import keeps CLI --help fast and import graph lean.

    start_parent_watchdog()
    settings = get_settings()
    uvicorn.run(
        create_app(settings),
        host=host or settings.python_api_host,
        port=port or settings.python_api_port,
        log_level=settings.log_level,
    )
