"""Acquire revision-bound temporal evidence from the deterministic render path.

Perceptual evidence is intentionally bounded, while technical colour scopes are measured from a
captionless full-resolution composition so resize/caption pixels cannot change legal-range data.
Every rendered result carries the exact composition identity that produced it. A caller-supplied
cancellation predicate is checked between expensive units of work.

WHY frames are composited from the clips on screen: a review samples a handful of instants
(representative frames and a few frames either side of each changed boundary), and compiling
the whole timeline for them opened a reader for every clip — 32.8s of a 36.2s batch on a
29-clip, 60-second edit, which is how a desktop run's (``d8d2e445``) review of its last edit
arrived after the run had ended. Each sampled instant is composited from the clips that can be
playing there (:mod:`framepilot_engine.render.picture_window`, the single-frame grab's window),
which is the full compile's frame to the pixel; instants the window cannot reproduce, and every
batch that needs the programme's sound anyway, keep the whole-timeline composition.
"""

from __future__ import annotations

import logging
import math
import tempfile
import wave
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import ExitStack, contextmanager
from dataclasses import asdict, dataclass
from itertools import chain, pairwise
from pathlib import Path
from typing import Annotated, Any, ClassVar, Literal, Protocol, cast

import numpy as np
import numpy.typing as npt
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

from framepilot_engine.analysis.loudness import (
    SpeechPassage,
    measure_loudness,
    measure_speech_levels,
)
from framepilot_engine.analysis.neutrals import read_neutrals
from framepilot_engine.analysis.shot_stats import measure_rendered_frames
from framepilot_engine.audio.asr import (
    AsrError,
    AsrModelMissingError,
    WhisperCliNotFoundError,
    transcribe,
)
from framepilot_engine.audio.listening import SpokenEdge, listen_at_edges
from framepilot_engine.effects.keyframes import evaluate_keyframes
from framepilot_engine.media.assets import AssetIndex, index_assets
from framepilot_engine.render.color import skin_qualifier_mask
from framepilot_engine.render.compiler import (
    PREVIEW_DECODER_THREADS,
    PictureWindowMiss,
    compile_timeline,
    timeline_duration,
    window_answers,
)
from framepilot_engine.render.composition_cache import (
    COMPOSITION_CACHE as COMPOSITION_CACHE,
)
from framepilot_engine.render.composition_cache import (
    HEAVY_BUILD_GATE,
    CompositionBuildCancelled,
    composition_key,
    read_frame,
)
from framepilot_engine.render.composition_cache import (
    REVIEW_WINDOW_CACHE as REVIEW_WINDOW_CACHE,
)
from framepilot_engine.render.frame_plan import clip_kind
from framepilot_engine.render.masks import clip_source_clock, mask_frame_box, mask_scalar_at
from framepilot_engine.render.picture_window import PictureWindow, picture_window_at
from framepilot_engine.render.presets import ExportPreset
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.timeline.models import Clip, Effect, Project, TrackType
from framepilot_engine.validation.perceptual_thresholds import (
    AUDIBLE_RMS_FLOOR_DBFS,
    AUDIO_ONSET_SECONDS,
)

_log = logging.getLogger(__name__)

TEMPORAL_EVIDENCE_VERSION: Literal[1] = 1
MAX_REQUESTS = 64
MAX_WINDOW_FRAMES = 300
#: A loudness window is sound only — no frame is rendered — and integrated loudness is a
#: property of the WHOLE programme (EBU R128 gates relative to the programme's own level),
#: so it cannot be assembled from 300-frame pieces. Thirty minutes at 60 fps; the audio is
#: streamed to disk a chunk at a time, so the window's length costs time, not memory.
MAX_LOUDNESS_WINDOW_FRAMES = 30 * 60 * 60
#: A shot-colour reading renders three frames of its window whatever the length, so the window
#: is bounded like a loudness one: a take longer than ten seconds is still one shot to read.
MAX_SHOT_COLOR_WINDOW_FRAMES = MAX_LOUDNESS_WINDOW_FRAMES
#: Listening to the mix is sound only too, but the words are recognised as well as decoded.
#: Ten minutes at 60 fps.
MAX_SPEECH_WINDOW_FRAMES = 10 * 60 * 60
#: Edges in one request, about 1 s of recognition each (2 s where a word is missing).
MAX_SPEECH_EDGES = 16
#: Words the transcript puts at one edge.
MAX_SPEECH_EDGE_WORDS = 4
MAX_RENDERED_FRAMES = 400
_FRAME_CHANNELS = 3
REVIEW_MAX_DIMENSION = 960
MAX_RESIDENT_FRAME_BYTES = 512 * 1024 * 1024
#: A pixel is black when its BRIGHTEST channel is at most 10%, the render QC's rule
#: (analysis/black.py). Luma would call a saturated blue card black: BT.709 weights blue 7%.
_BLACK_VALUE_THRESHOLD = 0.10
_AUDIO_SAMPLE_RATE = 48_000
_AUDIO_CHUNK_SAMPLES = 32_768
_MIN_DBFS = -120.0
CancelCheck = Callable[[], bool]


def _to_camel(value: str) -> str:
    head, *tail = value.split("_")
    return head + "".join(part.title() for part in tail)


class _ContractModel(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")


class _RequestBase(_ContractModel):
    schema_version: Literal[1]
    request_id: str = Field(min_length=1, max_length=256)
    project_revision: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=512)


class FrameEvidenceRequest(_RequestBase):
    kind: Literal["frame"]
    at_frame: int = Field(ge=0)
    metrics: list[Literal["luma", "black_ratio", "perceptual_hash"]] = Field(min_length=1)
    # What the caller will ASSERT on the measurements, mirroring the TS request contract
    # (`temporal-review.ts`). This side only measures; the judgement is made where the
    # report is built. Accepted rather than ignored because `extra="forbid"` would
    # otherwise reject the whole request, and optional because a caller may still want a
    # measurement with nothing riding on it.
    checks: list[Literal["black_frames"]] | None = None


class _WindowRequest(_RequestBase):
    #: The widest window this kind of request may span.
    max_window_frames: ClassVar[int] = MAX_WINDOW_FRAMES

    start_frame: int = Field(ge=0)
    end_frame: int = Field(ge=0)

    @model_validator(mode="after")
    def _valid_window(self) -> _WindowRequest:
        width = self.end_frame - self.start_frame
        if width <= 0:
            raise ValueError("endFrame must be greater than startFrame")
        if width > self.max_window_frames:
            raise ValueError(f"evidence windows may span at most {self.max_window_frames} frames")
        return self


class RangeEvidenceRequest(_WindowRequest):
    kind: Literal["range"]
    sample_every_frames: int = Field(gt=0)
    checks: list[Literal["black_frames", "flash_frames"]] = Field(min_length=1)


class ComparisonEvidenceRequest(_RequestBase):
    kind: Literal["comparison"]
    left_frame: int = Field(ge=0)
    right_frame: int = Field(ge=0)
    check: Literal["transition_continuity", "shot_match"]
    max_difference: float = Field(ge=0, le=1)

    @model_validator(mode="after")
    def _different_frames(self) -> ComparisonEvidenceRequest:
        if self.left_frame == self.right_frame:
            raise ValueError("comparison frames must differ")
        return self


class ScopeEvidenceRequest(_WindowRequest):
    kind: Literal["scope"]
    channels: list[
        Literal[
            "luma",
            "red",
            "green",
            "blue",
            "saturation",
            "skin_red",
            "skin_green",
            "skin_blue",
        ]
    ] = Field(min_length=1)
    legal_min: float
    legal_max: float

    @model_validator(mode="after")
    def _valid_legal_range(self) -> ScopeEvidenceRequest:
        if self.legal_max <= self.legal_min:
            raise ValueError("legalMax must be greater than legalMin")
        return self


class ShotColorEvidenceRequest(_WindowRequest):
    """The shot ledger's own colour facts for the picture in a window, graded as it renders.

    ``scope`` reads the float RGB frame at full size for legal-range judgements. This reads the
    composite the way tier-0 enrolment reads a source file (``analysis/shot_stats.py``), so a
    solved grade can be compared with the ledger facts it was solved from. Rendered at review
    size, because those facts are measured at 160 px wide.
    """

    max_window_frames: ClassVar[int] = MAX_SHOT_COLOR_WINDOW_FRAMES

    kind: Literal["shot_color"]


class MotionEvidenceRequest(_WindowRequest):
    kind: Literal["motion"]
    target_id: str = Field(min_length=1, max_length=256)
    target_kind: Literal["clip_transform", "tracker", "mask"]
    property: str = Field(min_length=1, max_length=128)
    max_acceleration_per_frame: float | None = Field(default=None, ge=0)
    max_jitter_per_frame: float | None = Field(default=None, ge=0)
    require_inside_frame: bool = False


#: How many tracks or clips one splice may name; a boundary is a handful of clip edges.
MAX_SPLICE_IDS = 16
_SpliceId = Annotated[str, Field(min_length=1, max_length=256)]


class AudioSplice(_ContractModel):
    """The source a splice is made of: the tracks whose clip edges meet at ``boundaryFrame``.

    Mirrors ``temporal-review.ts#AudioSpliceSchema``. The engine judges ``track_ids`` as the
    source, heard over what the other tracks play held at its quieter side
    (:func:`_boundary_levels`). A sound starting on ANOTHER track near the cut (run x59-1: a
    radio call inside a continuous clip, 35 dB up, at the music bed's first frame) is not this
    splice's discontinuity, and a stop that another track's sound masks is not one either. The
    clip ids name the clips in the reviewer's finding; this side only carries them.
    """

    track_ids: list[_SpliceId] = Field(min_length=1, max_length=MAX_SPLICE_IDS)
    from_clip_ids: list[_SpliceId] = Field(default_factory=list, max_length=MAX_SPLICE_IDS)
    to_clip_ids: list[_SpliceId] = Field(default_factory=list, max_length=MAX_SPLICE_IDS)


class AudioEvidenceRequest(_WindowRequest):
    kind: Literal["audio"]
    channels: Literal["mix", "dialogue", "music", "sfx"]
    max_peak_dbfs: float = Field(default=-0.1, le=0)
    max_boundary_jump_db: float = Field(default=12, ge=0)
    boundary_frame: int | None = Field(default=None, ge=0)
    #: Absent on a request from before the splice was named: its jump is measured on the mix.
    splice: AudioSplice | None = None

    @model_validator(mode="after")
    def _valid_boundary(self) -> AudioEvidenceRequest:
        if self.splice is not None:
            if self.boundary_frame is None:
                raise ValueError("splice names the source of a boundary, so it needs boundaryFrame")
            if self.channels != "mix":
                raise ValueError("splice isolates its own tracks, so channels must be 'mix'")
        if self.boundary_frame is None:
            return self
        if not self.start_frame < self.boundary_frame < self.end_frame:
            raise ValueError("boundaryFrame must sit strictly inside the window")
        return self


class VoicePassage(_ContractModel):
    """One clip that speaks, and when, in timeline seconds."""

    clip_id: _SpliceId
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    speech: list[tuple[float, float]] = Field(min_length=1)


class VoicesQuery(_ContractModel):
    """The speaking clips to level against each other, heard on their own tracks alone."""

    track_ids: list[_SpliceId] = Field(min_length=1)
    passages: list[VoicePassage] = Field(min_length=1)


class LoudnessEvidenceRequest(_WindowRequest):
    max_window_frames: ClassVar[int] = MAX_LOUDNESS_WINDOW_FRAMES

    kind: Literal["loudness"]
    channels: Literal["mix", "dialogue", "music", "sfx"]
    target_lufs: float = Field(default=-14.0, le=0)
    tolerance_lu: float = Field(default=1.0, ge=0)
    voices: VoicesQuery | None = None


class SpeechEvidenceRequest(_WindowRequest):
    """The words the timeline's mix is heard to say in a window."""

    max_window_frames: ClassVar[int] = MAX_SPEECH_WINDOW_FRAMES

    kind: Literal["speech"]


class SpeechEdge(_ContractModel):
    """One clip edge, in the recording it plays (``audio/listening.py``)."""

    asset_id: str = Field(min_length=1, max_length=256)
    side: Literal["start", "end"]
    source_seconds: float = Field(ge=0)
    #: The last few words the transcript says the clip plays there (the first few at a start).
    words: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        min_length=1, max_length=MAX_SPEECH_EDGE_WORDS
    )
    #: The part of the same recording the clip against this edge plays.
    beside: tuple[float, float] | None = None


class SpeechEdgesEvidenceRequest(_RequestBase):
    """Whether the words at clip edges are heard whole. Read off the source, never rendered."""

    kind: Literal["speech_edges"]
    edges: list[SpeechEdge] = Field(min_length=1, max_length=MAX_SPEECH_EDGES)


TemporalEvidenceRequest = Annotated[
    FrameEvidenceRequest
    | RangeEvidenceRequest
    | ComparisonEvidenceRequest
    | ScopeEvidenceRequest
    | ShotColorEvidenceRequest
    | MotionEvidenceRequest
    | AudioEvidenceRequest
    | LoudnessEvidenceRequest
    | SpeechEvidenceRequest
    | SpeechEdgesEvidenceRequest,
    Field(discriminator="kind"),
]


#: The requests that need the whole timeline's sound composed.
_MixRequest = AudioEvidenceRequest | LoudnessEvidenceRequest | SpeechEvidenceRequest


class FrameSample(_ContractModel):
    frame: int = Field(ge=0)
    luma: float = Field(ge=0, le=1)
    black_ratio: float = Field(ge=0, le=1)
    perceptual_hash: str | None = None


class ScopeSample(_ContractModel):
    frame: int = Field(ge=0)
    channel: str
    min: float
    max: float
    mean: float | None = None
    p10: float | None = None
    p50: float | None = None
    p90: float | None = None
    near_black_ratio: float | None = Field(default=None, ge=0, le=1)
    near_white_ratio: float | None = Field(default=None, ge=0, le=1)
    coverage_ratio: float | None = Field(default=None, ge=0, le=1)


class SkinColorSample(_ContractModel):
    """The mean colour of a shot's skin-coloured pixels, and how much of the frame they are."""

    red: float = Field(ge=0, le=1)
    green: float = Field(ge=0, le=1)
    blue: float = Field(ge=0, le=1)
    coverage: float = Field(gt=0, le=1)


class NeutralColorSample(_ContractModel):
    """The lean of one tonal zone's greys (``analysis.neutrals.NeutralReading``)."""

    zone: Literal["shadows", "mids", "highlights"]
    warmth: float = Field(ge=-1, le=1)
    green_magenta: float = Field(ge=-1, le=1)
    coverage: float = Field(gt=0, le=1)


class ShotColorSample(_ContractModel):
    """The colour half of a ledger row, in the units ``shot_stats.ShotStats`` stores."""

    luma_mean: float = Field(ge=0, le=1)
    luma_p10: float = Field(ge=0, le=1)
    luma_p90: float = Field(ge=0, le=1)
    u_mean: float = Field(ge=0, le=255)
    v_mean: float = Field(ge=0, le=255)
    sat_mean: float = Field(ge=0, le=1)
    warmth: float = Field(ge=-1, le=1)
    contrast_idx: float = Field(ge=0, le=1)
    #: ``None`` when no pixel qualified as skin, which is not a reading of black skin.
    skin: SkinColorSample | None = None
    #: The zones that show something grey. Empty is "nothing neutral here", never "no cast".
    neutrals: list[NeutralColorSample] = Field(default_factory=list)


class Point(_ContractModel):
    x: float
    y: float


class Bounds(_ContractModel):
    x: float
    y: float
    width: float
    height: float


class MotionSample(_ContractModel):
    frame: int = Field(ge=0)
    value: float | None = None
    point: Point | None = None
    bounds: Bounds | None = None


class AudioSample(_ContractModel):
    start_frame: int = Field(ge=0)
    end_frame: int = Field(ge=0)
    #: The MIX's peak and RMS over the window, whatever the boundary was measured on.
    peak_dbfs: float
    rms_dbfs: float
    boundary_jump_db: float | None = Field(default=None, ge=0)
    #: The level heard each side of the boundary (dBFS RMS): the spliced source over the held
    #: background, raised to the audibility floor (:func:`_boundary_levels`). ``None`` without
    #: a boundary.
    boundary_before_dbfs: float | None = None
    boundary_after_dbfs: float | None = None


class VoiceLevel(_ContractModel):
    clip_id: str
    #: ``None`` when nothing audible is said in the clip.
    lufs: float | None = None


class LoudnessSample(_ContractModel):
    integrated_lufs: float
    loudness_range_lu: float | None = None
    #: ebur128's 4x-oversampled TRUE peak (dBTP) of the window as 16-bit PCM — the samples
    #: clipped at full scale, as an export writes them.
    true_peak_dbfs: float | None = None
    #: The highest SAMPLE of the composed mix before any clipping (dBFS). Above 0 means the
    #: mix is over full scale and an export will clip it — which the true peak, measured
    #: after the clip, cannot show.
    sample_peak_dbfs: float | None = None
    #: In the order the request's voices were asked about; ``None`` when it asked for none.
    voices: list[VoiceLevel] | None = None


class HeardWord(_ContractModel):
    word: str
    #: Timeline seconds.
    start: float
    end: float


class SpeechEdgeSample(_ContractModel):
    """What was heard at one edge, in the order the edges were asked about."""

    #: The kept side's words nearest the edge.
    heard: list[str]
    #: The words the cut leaves out of the clip.
    missing: list[str]
    #: Where in the recording an edge would keep them.
    whole_at: float | None = None


class TemporalRenderSettings(_ContractModel):
    identity: str
    preset_id: str
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    fps: float = Field(gt=0)
    burn_captions: bool

    @model_validator(mode="after")
    def _identity_matches_settings(self) -> TemporalRenderSettings:
        expected = (
            f"{self.preset_id}:{self.width}x{self.height}@{self.fps:g}:"
            f"captions={str(self.burn_captions).lower()}"
        )
        if self.identity != expected:
            raise ValueError(f"identity must be {expected}")
        return self


class _ResultBase(_ContractModel):
    schema_version: Literal[1] = TEMPORAL_EVIDENCE_VERSION
    request_id: str
    project_revision: int = Field(ge=0)
    # Exact composition that produced this result. Motion is timeline/keyframe evidence and has
    # no render provenance, so it explicitly carries None.
    render_settings: TemporalRenderSettings | None = None


class FrameEvidenceResult(_ResultBase):
    kind: Literal["frame"] = "frame"
    sample: FrameSample


class RangeEvidenceResult(_ResultBase):
    kind: Literal["range"] = "range"
    samples: list[FrameSample]


class ComparisonEvidenceResult(_ResultBase):
    kind: Literal["comparison"] = "comparison"
    left_frame: int
    right_frame: int
    difference: float = Field(ge=0, le=1)


class ScopeEvidenceResult(_ResultBase):
    kind: Literal["scope"] = "scope"
    samples: list[ScopeSample]


class ShotColorEvidenceResult(_ResultBase):
    kind: Literal["shot_color"] = "shot_color"
    sample: ShotColorSample


class MotionEvidenceResult(_ResultBase):
    kind: Literal["motion"] = "motion"
    samples: list[MotionSample]


class AudioEvidenceResult(_ResultBase):
    kind: Literal["audio"] = "audio"
    samples: list[AudioSample]


class LoudnessEvidenceResult(_ResultBase):
    kind: Literal["loudness"] = "loudness"
    sample: LoudnessSample


class SpeechEvidenceResult(_ResultBase):
    kind: Literal["speech"] = "speech"
    words: list[HeardWord]


class SpeechEdgesEvidenceResult(_ResultBase):
    kind: Literal["speech_edges"] = "speech_edges"
    samples: list[SpeechEdgeSample]


TemporalEvidenceResult = (
    FrameEvidenceResult
    | RangeEvidenceResult
    | ComparisonEvidenceResult
    | ScopeEvidenceResult
    | ShotColorEvidenceResult
    | MotionEvidenceResult
    | AudioEvidenceResult
    | LoudnessEvidenceResult
    | SpeechEvidenceResult
    | SpeechEdgesEvidenceResult
)


class TemporalEvidenceBatch(_ContractModel):
    # Backward-compatible default only. Consumers must use per-result render_settings for lineage.
    render_settings: TemporalRenderSettings
    results: list[TemporalEvidenceResult]


class TemporalEvidenceError(RuntimeError):
    """Evidence cannot be acquired without violating the request contract."""


class TemporalEvidenceCancelled(TemporalEvidenceError):
    """The caller no longer needs this evidence batch."""


class _AudioLike(Protocol):
    def get_frame(self, time: npt.NDArray[np.float64]) -> object: ...


class _CompositionLike(Protocol):
    audio: _AudioLike | None
    #: Where the composition's picture ends; a windowed one is the full frame only before it.
    duration: float | None

    def get_frame(self, time: float) -> object: ...

    def close(self) -> None: ...


def _check_cancelled(cancelled: CancelCheck | None) -> None:
    if cancelled is not None and cancelled():
        raise TemporalEvidenceCancelled("Temporal evidence acquisition was cancelled.")


def _settings(preset: ExportPreset, burn_captions: bool) -> TemporalRenderSettings:
    return TemporalRenderSettings(
        identity=(
            f"{preset.id}:{preset.width}x{preset.height}@{preset.fps:g}:"
            f"captions={str(burn_captions).lower()}"
        ),
        preset_id=preset.id,
        width=preset.width,
        height=preset.height,
        fps=preset.fps,
        burn_captions=burn_captions,
    )


def _dbfs(amplitude: float) -> float:
    if amplitude <= 0:
        return _MIN_DBFS
    return max(_MIN_DBFS, 20.0 * math.log10(amplitude))


def _frame_sample(frame_index: int, pixels: npt.NDArray[np.uint8]) -> FrameSample:
    rgb = pixels[..., :3] / 255.0
    luma_pixels = rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722
    image = Image.fromarray(np.asarray(pixels[..., :3], dtype=np.uint8))
    grayscale = np.asarray(image.resize((9, 8)).convert("L"), dtype=np.uint8)
    hash_value = 0
    for row in grayscale:
        for left, right in pairwise(row):
            hash_value = (hash_value << 1) | int(left > right)
    return FrameSample(
        frame=frame_index,
        luma=float(np.mean(luma_pixels)),
        black_ratio=float(np.mean(rgb.max(axis=-1) <= _BLACK_VALUE_THRESHOLD)),
        perceptual_hash=str(hash_value),
    )


def _scope_values(
    frame_index: int,
    pixels: npt.NDArray[np.uint8],
    channels: Sequence[str],
) -> list[ScopeSample]:
    rgb = pixels[..., :3] / 255.0
    values: dict[str, npt.NDArray[np.float64]] = {
        "red": rgb[..., 0],
        "green": rgb[..., 1],
        "blue": rgb[..., 2],
        "luma": rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722,
        "saturation": np.max(rgb, axis=2) - np.min(rgb, axis=2),
    }
    samples: list[ScopeSample] = []
    skin_mask: npt.NDArray[np.bool_] | None = None
    for channel in channels:
        coverage: float | None = None
        if channel.startswith("skin_"):
            if skin_mask is None:
                skin_mask = skin_qualifier_mask(rgb)
            coverage = float(np.mean(skin_mask))
            channel_values = values[channel.removeprefix("skin_")][skin_mask]
            if channel_values.size == 0:
                samples.append(
                    ScopeSample(
                        frame=frame_index, channel=channel, min=0.0, max=0.0, coverage_ratio=0.0
                    )
                )
                continue
        else:
            channel_values = values[channel]
        p10, p50, p90 = np.percentile(channel_values, [10, 50, 90])
        samples.append(
            ScopeSample(
                frame=frame_index,
                channel=channel,
                min=float(np.min(channel_values)),
                max=float(np.max(channel_values)),
                mean=float(np.mean(channel_values)),
                p10=float(p10),
                p50=float(p50),
                p90=float(p90),
                near_black_ratio=float(np.mean(channel_values <= 1.0 / 255.0)),
                near_white_ratio=float(np.mean(channel_values >= 254.0 / 255.0)),
                coverage_ratio=coverage,
            )
        )
    return samples


def _skin_sample(frames: Sequence[npt.NDArray[np.uint8]]) -> SkinColorSample | None:
    """The skin in a shot's sampled instants, so a solve can hold a face's hue."""
    rgb = np.stack([pixels[..., :_FRAME_CHANNELS] for pixels in frames]) / 255.0
    qualified = skin_qualifier_mask(rgb)
    if not qualified.any():
        return None
    red, green, blue = rgb[qualified].mean(axis=0)
    return SkinColorSample(
        red=float(red), green=float(green), blue=float(blue), coverage=float(np.mean(qualified))
    )


def _shot_color_sample(frames: Sequence[npt.NDArray[np.uint8]]) -> ShotColorSample:
    """``frames`` (one shot's sampled instants) through the ledger's own signalstats chain."""
    height, width = frames[0].shape[:2]
    with tempfile.TemporaryDirectory(prefix="framepilot-shot-color-") as directory:
        raw = Path(directory) / "frames.rgb"
        with raw.open("wb") as sink:
            for pixels in frames:
                sink.write(np.ascontiguousarray(pixels[..., :_FRAME_CHANNELS]).tobytes())
        stats = measure_rendered_frames(
            raw, frame_count=len(frames), frame_width=width, frame_height=height
        )
    return ShotColorSample(
        luma_mean=stats.luma_mean,
        luma_p10=stats.luma_p10,
        luma_p90=stats.luma_p90,
        u_mean=stats.u_mean,
        v_mean=stats.v_mean,
        sat_mean=stats.sat_mean,
        warmth=stats.warmth,
        contrast_idx=stats.contrast_idx,
        skin=_skin_sample(frames),
        neutrals=[
            NeutralColorSample.model_validate(asdict(reading)) for reading in read_neutrals(frames)
        ],
    )


def _find_clip(project: Project, target_id: str) -> Clip:
    for track in project.timeline.tracks:
        for clip in track.clips:
            if clip.id == target_id:
                return clip
    raise TemporalEvidenceError(f"No clip {target_id!r} exists for motion evidence.")


def _find_tracker(project: Project, target_id: str) -> tuple[Clip, Effect]:
    for track in project.timeline.tracks:
        for clip in track.clips:
            for effect in clip.effects:
                if effect.id == target_id and effect.type == "object_track":
                    return clip, effect
    raise TemporalEvidenceError(f"No tracker effect {target_id!r} exists for motion evidence.")


def _find_mask(project: Project, target_id: str) -> tuple[Clip, Any]:
    """The clip mask a motion request names (schema v22: ``Clip.masks``, not an effect)."""
    for track in project.timeline.tracks:
        for clip in track.clips:
            for mask in clip.masks or []:
                if mask.id == target_id:
                    return clip, mask
    raise TemporalEvidenceError(f"No mask {target_id!r} exists for motion evidence.")


def _mask_motion_samples(
    project: Project,
    request: MotionEvidenceRequest,
    cancelled: CancelCheck | None,
) -> list[MotionSample]:
    """Box motion of a rectangle/ellipse mask, as frame fractions, at each sequence frame.

    The mask is stored in source pixels on the source clock; motion evidence speaks the
    tracker's vocabulary (``x``/``y``/``width``/``height`` fractions), so each frame maps
    sequence time → the source instant the clip plays there → the mask's box.
    """
    clip, mask = _find_mask(project, request.target_id)
    asset = next((a for a in project.assets if a.id == clip.asset_id), None)
    media = asset.media if asset is not None else None
    size = media.display_size() if media is not None else None
    clock = clip_source_clock(clip)
    samples: list[MotionSample] = []
    for frame_index in range(request.start_frame, request.end_frame):
        _check_cancelled(cancelled)
        local_time = frame_index / project.fps - clip.start
        box = mask_frame_box(mask, size, clock(local_time))
        if box is None:
            raise TemporalEvidenceError(
                f"Mask {request.target_id!r} has no box to measure: it is not a rectangle or "
                "ellipse, or its media was never measured. Measure this media first."
            )
        x, y, width, height = box
        named = {"x": x, "y": y, "width": width, "height": height}
        value = named.get(request.property)
        if value is None:
            value = mask_scalar_at(mask, request.property, clock(local_time))
        samples.append(
            MotionSample(
                frame=frame_index,
                value=value,
                point=Point(x=x, y=y),
                bounds=Bounds(x=x, y=y, width=width, height=height),
            )
        )
    return samples


def _motion_samples(
    project: Project,
    request: MotionEvidenceRequest,
    cancelled: CancelCheck | None,
) -> list[MotionSample]:
    if request.target_kind == "mask":
        return _mask_motion_samples(project, request, cancelled)
    if request.target_kind == "clip_transform":
        clip = _find_clip(project, request.target_id)
        keyframes = clip.keyframes
    else:
        clip, effect = _find_tracker(project, request.target_id)
        keyframes = effect.keyframes
    samples: list[MotionSample] = []
    for frame_index in range(request.start_frame, request.end_frame):
        _check_cancelled(cancelled)
        time_seconds = frame_index / project.fps
        local_time = time_seconds - clip.start
        value = evaluate_keyframes(keyframes, request.property, local_time)
        x = evaluate_keyframes(keyframes, "x", local_time)
        y = evaluate_keyframes(keyframes, "y", local_time)
        width = evaluate_keyframes(keyframes, "width", local_time)
        height = evaluate_keyframes(keyframes, "height", local_time)
        point = Point(x=x, y=y) if x is not None and y is not None else None
        bounds = (
            Bounds(x=x, y=y, width=width, height=height)
            if x is not None and y is not None and width is not None and height is not None
            else None
        )
        samples.append(MotionSample(frame=frame_index, value=value, point=point, bounds=bounds))
    return samples


def _review_frame_size(width: int, height: int) -> tuple[int, int]:
    longest = max(width, height)
    if longest <= REVIEW_MAX_DIMENSION:
        return width, height
    scale = REVIEW_MAX_DIMENSION / longest
    return (
        max(2, round(width * scale / 2) * 2),
        max(2, round(height * scale / 2) * 2),
    )


def _representative_frames(start: int, end: int) -> list[int]:
    return sorted({start, (start + end - 1) // 2, end - 1})


def _role_isolated_project(project: Project, role: str) -> Project:
    isolated = project.model_copy(deep=True)
    labelled = 0
    for track in isolated.timeline.tracks:
        # A video track carries its clips' own sound and may be labelled like an audio
        # track (mirrors `set_track_flags` / `resolveDuckRoles` in ai-sdk): the GoPro's
        # wind IS the "sfx" bed when the brief says "duck the wind under the music".
        carries_sound = track.type in (TrackType.AUDIO, TrackType.VIDEO)
        if carries_sound and track.role is not None and track.role.value == role:
            labelled += 1
        else:
            track.muted = True
    if labelled == 0:
        raise TemporalEvidenceError(
            f"No track is labelled {role!r}, so that role cannot be measured. Roles are authored, "
            "never inferred from track names; label the track or request mix evidence instead."
        )
    return isolated


def _audio_frames(
    composition: _CompositionLike,
    start_seconds: float,
    end_seconds: float,
    cancelled: CancelCheck | None,
) -> npt.NDArray[np.float64]:
    if composition.audio is None:
        raise TemporalEvidenceError("The compiled timeline has no audio for audio evidence.")
    count = max(2, math.ceil((end_seconds - start_seconds) * _AUDIO_SAMPLE_RATE))
    times = np.linspace(start_seconds, end_seconds, count, endpoint=False, dtype=np.float64)
    chunks: list[npt.NDArray[np.float64]] = []
    for offset in range(0, times.size, _AUDIO_CHUNK_SAMPLES):
        _check_cancelled(cancelled)
        block = np.asarray(
            composition.audio.get_frame(times[offset : offset + _AUDIO_CHUNK_SAMPLES]),
            dtype=np.float64,
        )
        chunks.append(block if block.ndim > 1 else block[:, np.newaxis])
    samples = np.concatenate(chunks) if chunks else np.empty((0, 1), dtype=np.float64)
    if samples.size == 0:
        raise TemporalEvidenceError("The compiled timeline returned no audio samples.")
    return samples


def _window_wav(
    composition: _CompositionLike,
    start_frame: int,
    end_frame: int,
    fps: int,
    destination: Path,
    cancelled: CancelCheck | None,
) -> float:
    """Write the window's sound to ``destination`` as 16-bit PCM, one chunk at a time.

    Streamed rather than materialised: a loudness window may be a whole programme, and
    holding thirty minutes of float64 stereo (plus its sample clock) is gigabytes.

    :returns: The highest absolute sample BEFORE the full-scale clip, so a caller can tell
        an over-full-scale mix from one that merely peaks at 0 dBFS.
    """
    audio = composition.audio
    if audio is None:
        raise TemporalEvidenceError("The compiled timeline has no audio for audio evidence.")
    start_seconds = start_frame / fps
    end_seconds = end_frame / fps
    count = max(2, math.ceil((end_seconds - start_seconds) * _AUDIO_SAMPLE_RATE))
    # The same sample clock `_audio_frames` builds with `np.linspace(..., endpoint=False)`.
    step = (end_seconds - start_seconds) / count

    def blocks() -> Iterator[npt.NDArray[np.float64]]:
        for offset in range(0, count, _AUDIO_CHUNK_SAMPLES):
            _check_cancelled(cancelled)
            indices = np.arange(offset, min(offset + _AUDIO_CHUNK_SAMPLES, count), dtype=np.float64)
            times: npt.NDArray[np.float64] = start_seconds + indices * step
            block = np.asarray(audio.get_frame(times), dtype=np.float64)
            if block.size > 0:
                yield block if block.ndim > 1 else block[:, np.newaxis]

    chunks = blocks()
    first = next(chunks, None)
    if first is None:
        raise TemporalEvidenceError("The compiled timeline returned no audio samples.")
    peak = 0.0
    with wave.open(str(destination), "wb") as handle:
        handle.setnchannels(first.shape[1])
        handle.setsampwidth(2)
        handle.setframerate(_AUDIO_SAMPLE_RATE)
        for block in chain([first], chunks):
            peak = max(peak, float(np.max(np.abs(block))))
            handle.writeframes((np.clip(block, -1.0, 1.0) * 32767.0).astype("<i2").tobytes())
    return peak


def _voices_play_alone(
    project: Project,
    request: LoudnessEvidenceRequest,
    voices: VoicesQuery,
    asset_kinds: Mapping[str, str | None],
) -> bool:
    """Whether the measured mix (or stem) holds the voices' tracks and nothing else."""
    measured = (
        project if request.channels == "mix" else _role_isolated_project(project, request.channels)
    )
    others = [
        track.id for track in measured.timeline.tracks if track.id not in set(voices.track_ids)
    ]
    return not _splice_is_heard(measured, others, asset_kinds)


def _voice_levels(
    wav: Path, request: LoudnessEvidenceRequest, voices: VoicesQuery, fps: int
) -> list[VoiceLevel]:
    offset = request.start_frame / fps
    levels = measure_speech_levels(
        wav,
        [
            SpeechPassage(
                start=passage.start - offset,
                end=passage.end - offset,
                speech=[(start - offset, end - offset) for start, end in passage.speech],
            )
            for passage in voices.passages
        ],
    )
    return [
        VoiceLevel(clip_id=passage.clip_id, lufs=level)
        for passage, level in zip(voices.passages, levels, strict=True)
    ]


def _loudness_sample(
    composition: _CompositionLike,
    request: LoudnessEvidenceRequest,
    fps: int,
    cancelled: CancelCheck | None,
    voice_composition: _CompositionLike | None = None,
) -> LoudnessSample:
    """Meter the window, and the voices in it.

    ``voice_composition`` is the voices' tracks alone, given when something else plays with
    them; without it the voices are read off the window itself.
    """
    with tempfile.TemporaryDirectory(prefix="fp-loudness-") as directory:
        wav = Path(directory) / "window.wav"
        peak = _window_wav(composition, request.start_frame, request.end_frame, fps, wav, cancelled)
        _check_cancelled(cancelled)
        analysis = measure_loudness(wav)
        voices = None
        if request.voices is not None:
            if voice_composition is not None:
                _window_wav(
                    voice_composition,
                    request.start_frame,
                    request.end_frame,
                    fps,
                    wav,
                    cancelled,
                )
            _check_cancelled(cancelled)
            voices = _voice_levels(wav, request, request.voices, fps)
    if analysis is None:
        raise TemporalEvidenceError("ebur128 reported no loudness summary for the window.")
    return LoudnessSample(
        integrated_lufs=analysis.integrated_lufs,
        loudness_range_lu=analysis.loudness_range_lu,
        true_peak_dbfs=analysis.true_peak_dbfs,
        sample_peak_dbfs=_dbfs(peak),
        voices=voices,
    )


def _audio_sample(
    composition: _CompositionLike,
    request: AudioEvidenceRequest,
    fps: int,
    cancelled: CancelCheck | None,
    spliced: _CompositionLike | None = None,
) -> AudioSample:
    """Peak and RMS of the mix over the window, and the jump across its boundary, if named.

    ``spliced`` is the composition of the request's splice tracks alone
    (:func:`_track_isolated_project`). The boundary is judged on that source, heard over
    everything else the programme plays there (:func:`_boundary_levels`). Without it (a request
    from before the splice was named) the boundary is measured on the mix, as it always was.
    The peak stays the mix's either way: a sum over full scale is what that ceiling catches.

    The background is ``mix - source``, sample by sample, and that is exact, not an estimate.
    MoviePy's ``CompositeAudioClip`` is a plain broadcast sum of its layers, with no limiter
    and no clip (an over-full-scale mix is what ``LoudnessSample.sample_peak_dbfs`` reports).
    Every clip's chain (normalize, EQ, dynamics, gain, fades) is its own. Ducking reads the
    duck track's clip POSITIONS (``compiler._duck_intervals``), so muting the other tracks for
    the isolated compile leaves the source's samples identical to its share of the mix. It costs
    no compile beyond the isolated one.
    """
    start_seconds, end_seconds = request.start_frame / fps, request.end_frame / fps
    samples = _audio_frames(composition, start_seconds, end_seconds, cancelled)
    amplitudes = np.abs(samples)
    peak = float(np.max(amplitudes))
    rms = float(np.sqrt(np.mean(np.square(samples))))
    source, background = samples, None
    if spliced is not None and request.boundary_frame is not None:
        source = (
            np.zeros((samples.shape[0], 1), dtype=np.float64)
            if spliced.audio is None
            else _audio_frames(spliced, start_seconds, end_seconds, cancelled)
        )
        background = samples - source
    levels = _boundary_levels(source, request, background)
    return AudioSample(
        start_frame=request.start_frame,
        end_frame=request.end_frame,
        peak_dbfs=_dbfs(peak),
        rms_dbfs=_dbfs(rms),
        boundary_jump_db=None if levels is None else abs(levels[1] - levels[0]),
        boundary_before_dbfs=None if levels is None else levels[0],
        boundary_after_dbfs=None if levels is None else levels[1],
    )


def _rms(samples: npt.NDArray[np.float64]) -> float:
    """Linear RMS of ``samples`` (0 for none)."""
    return float(np.sqrt(np.mean(np.square(samples)))) if samples.size else 0.0


def _heard_dbfs(source_rms: float, background_rms: float) -> float:
    """A source over a background, as power adds (dBFS), raised to the audibility floor."""
    return max(AUDIBLE_RMS_FLOOR_DBFS, _dbfs(math.hypot(source_rms, background_rms)))


def _boundary_levels(
    samples: npt.NDArray[np.float64],
    request: AudioEvidenceRequest,
    background: npt.NDArray[np.float64] | None = None,
) -> tuple[float, float] | None:
    """The level heard each side of the boundary, compared to give the jump.

    ``samples`` is the spliced source S, and ``background`` B is what everything else plays in
    the window (``None``: nothing is set apart, as for a mix-measured request). Each side is
    ``dB(sqrt(S² + B_ref²))``, raised to :data:`AUDIBLE_RMS_FLOOR_DBFS`:

    - S is the source's RMS over its side: 2 frames before, 3 after, as the planner asks.
      When the source is below the floor on one side only, the boundary is an ENTRY from
      silence (or an EXIT into it). The other side is then read over its first (last)
      :data:`AUDIO_ONSET_SECONDS` at the splice. A clip that starts at its level steps
      straight up; one that fades in is still near silence there. The three-frame mean cannot
      tell them apart, because a 0.5 s fade is at a fifth of its level by the end of it.
    - B_ref is B's RMS on its QUIETER side, held on both. A sound already playing masks a
      step under it: a lifted clip's stop under a cover shot's sound reads 3 dB, not 36. B's
      own changes never count: the X-59 radio call starting on another track at the music
      bed's first frame is B rising, and B is held at its level before. Taking the quieter
      side makes the masking conservative.

    Both sides below the floor: nothing audible either side, no jump.
    """
    boundary = request.boundary_frame
    if boundary is None:
        return None
    span = request.end_frame - request.start_frame
    split = round(samples.shape[0] * (boundary - request.start_frame) / span)
    split = min(max(split, 1), samples.shape[0] - 1)
    before, after = _rms(samples[:split]), _rms(samples[split:])
    floor = AUDIBLE_RMS_FLOOR_DBFS
    onset = max(1, round(AUDIO_ONSET_SECONDS * _AUDIO_SAMPLE_RATE))
    if _dbfs(before) <= floor < _dbfs(after):
        after = _rms(samples[split : split + onset])
    elif _dbfs(after) <= floor < _dbfs(before):
        before = _rms(samples[max(0, split - onset) : split])
    held = 0.0 if background is None else min(_rms(background[:split]), _rms(background[split:]))
    return _heard_dbfs(before, held), _heard_dbfs(after, held)


def _boundary_jump_db(
    samples: npt.NDArray[np.float64],
    request: AudioEvidenceRequest,
    background: npt.NDArray[np.float64] | None = None,
) -> float | None:
    """How far the heard level steps across the boundary, in dB (:func:`_boundary_levels`)."""
    levels = _boundary_levels(samples, request, background)
    return None if levels is None else abs(levels[1] - levels[0])


def _track_isolated_project(project: Project, track_ids: Sequence[str]) -> Project:
    """``project`` with every track but ``track_ids`` muted and hidden, for its sound alone.

    Hidden as well as muted so the compile opens no reader for a track it would only draw:
    this composition is read for the splice's sound, never for a frame. Ducking still follows
    the other tracks' clips (``compiler._duck_intervals`` reads positions, not levels), so the
    spliced track sounds exactly as it does in the mix.
    """
    wanted = set(track_ids)
    unknown = wanted - {track.id for track in project.timeline.tracks}
    if unknown:
        raise TemporalEvidenceError(
            f"Splice names track(s) {sorted(unknown)!r} that this project does not have."
        )
    isolated = project.model_copy(deep=True)
    for track in isolated.timeline.tracks:
        if track.id not in wanted:
            track.muted = True
            track.hidden = True
    return isolated


def _splice_is_heard(
    project: Project, track_ids: Sequence[str], asset_kinds: Mapping[str, str | None]
) -> bool:
    """Whether any splice track can put sound in the mix: unmuted, with an audio or video clip.

    Asked before compiling the isolated composition because one with no sound and no picture
    is a compile error, not silence. A muted track, or one of only titles and stills, is heard
    as nothing, so its boundary steps from silence to silence.
    """
    wanted = set(track_ids)
    return any(
        clip_kind(clip, track, asset_kinds) in ("audio", "video")
        for track in project.timeline.tracks
        if track.id in wanted and not track.muted
        for clip in track.clips
    )


class _UnheardSplice:
    """The composition of a splice no one hears: no sound, nothing compiled, nothing to close."""

    audio: _AudioLike | None = None
    duration: float | None = None

    def get_frame(self, time: float) -> object:
        raise TemporalEvidenceError(f"An unheard splice has no picture to read at {time:.3f}s.")

    def close(self) -> None:
        return None


def _compile_splice(
    project: Project,
    track_ids: frozenset[str],
    assets: AssetIndex,
    preset: ExportPreset,
    cancelled: CancelCheck | None,
) -> _CompositionLike:
    """The splice tracks' own sound, compiled uncached under a slot of the heavy-build gate.

    Uncached like the role compositions: it is read for a few boundaries and its key is this
    edit's. The other tracks are hidden, so it opens readers for the splice's clips only.
    """
    isolated = _track_isolated_project(project, sorted(track_ids))
    kinds = {entry.asset_id: entry.kind for entry in assets.entries}
    if not _splice_is_heard(isolated, sorted(track_ids), kinds):
        return _UnheardSplice()
    try:
        with HEAVY_BUILD_GATE.slot(cancelled):
            return cast(
                _CompositionLike,
                compile_timeline(
                    isolated,
                    assets,
                    preset,
                    burn_captions=False,
                    max_decode_dimension=REVIEW_MAX_DIMENSION,
                    decoder_threads=PREVIEW_DECODER_THREADS,
                ),
            )
    except CompositionBuildCancelled as exc:
        raise TemporalEvidenceCancelled("Temporal evidence acquisition was cancelled.") from exc


@dataclass(frozen=True)
class _FramePlan:
    sample_frames: frozenset[int]
    comparison_frames: frozenset[int]


def _plan_visual_frames(requests: Sequence[TemporalEvidenceRequest]) -> _FramePlan:
    sample_frames: set[int] = set()
    comparison_frames: set[int] = set()
    for request in requests:
        if isinstance(request, FrameEvidenceRequest):
            sample_frames.add(request.at_frame)
        elif isinstance(request, RangeEvidenceRequest):
            sample_frames.update(
                range(request.start_frame, request.end_frame, request.sample_every_frames)
            )
        elif isinstance(request, ComparisonEvidenceRequest):
            comparison_frames.update((request.left_frame, request.right_frame))
    return _FramePlan(
        sample_frames=frozenset(sample_frames),
        comparison_frames=frozenset(comparison_frames),
    )


def _ordinary_visual_frames(requests: Sequence[TemporalEvidenceRequest]) -> set[int]:
    plan = _plan_visual_frames(requests)
    return set(plan.sample_frames | plan.comparison_frames)


def _scope_plan(requests: Sequence[TemporalEvidenceRequest]) -> dict[int, set[tuple[str, ...]]]:
    scope_channels: dict[int, set[tuple[str, ...]]] = {}
    for request in requests:
        if not isinstance(request, ScopeEvidenceRequest):
            continue
        channels = tuple(request.channels)
        for frame_index in _representative_frames(request.start_frame, request.end_frame):
            scope_channels.setdefault(frame_index, set()).add(channels)
    return scope_channels


def _shot_color_frames(requests: Sequence[TemporalEvidenceRequest]) -> set[int]:
    return {
        frame_index
        for request in requests
        if isinstance(request, ShotColorEvidenceRequest)
        for frame_index in _representative_frames(request.start_frame, request.end_frame)
    }


def _validate_requests(project: Project, requests: Sequence[TemporalEvidenceRequest]) -> int:
    if not requests:
        raise TemporalEvidenceError("At least one temporal evidence request is required.")
    if len(requests) > MAX_REQUESTS:
        raise TemporalEvidenceError(f"At most {MAX_REQUESTS} evidence requests are allowed.")
    request_ids = [request.request_id for request in requests]
    if len(set(request_ids)) != len(request_ids):
        raise TemporalEvidenceError("Temporal evidence request ids must be unique.")
    revisions = {request.project_revision for request in requests}
    if len(revisions) != 1:
        raise TemporalEvidenceError("Temporal evidence requests must target one revision.")
    project_revision = project.timeline.revision or 0
    if revisions != {project_revision}:
        requested = next(iter(revisions))
        raise TemporalEvidenceError(
            f"Requested revision {requested} does not match project revision {project_revision}."
        )
    duration_frames = math.ceil(timeline_duration(project.timeline) * project.fps)
    for request in requests:
        if isinstance(request, SpeechEdgesEvidenceRequest):
            continue
        requested_end = (
            request.at_frame + 1
            if isinstance(request, FrameEvidenceRequest)
            else max(request.left_frame, request.right_frame) + 1
            if isinstance(request, ComparisonEvidenceRequest)
            else request.end_frame
        )
        if requested_end > duration_frames:
            raise TemporalEvidenceError(
                f"Request {request.request_id!r} reaches frame {requested_end - 1}, "
                f"but the timeline ends at frame {max(0, duration_frames - 1)}."
            )
    return project_revision


@contextmanager
def _speech_failures() -> Iterator[None]:
    """Say what went wrong with listening in the words of someone who can fix it."""
    try:
        yield
    except (AsrModelMissingError, WhisperCliNotFoundError) as exc:
        _log.warning("speech evidence unavailable: %s", exc)
        raise TemporalEvidenceError(
            "Nothing was listened to: the speech model is not set up on this computer. It is "
            "set up under Settings, AI, Speech-to-text, and it runs locally."
        ) from exc
    except AsrError as exc:
        raise TemporalEvidenceError(f"Could not listen to the speech: {exc}") from exc


def _mix_words(
    composition: _CompositionLike,
    request: SpeechEvidenceRequest,
    fps: int,
    cancelled: CancelCheck | None,
) -> list[HeardWord]:
    """The words heard in a window of the mix, in timeline seconds.

    ``transcribe`` caches by the file's bytes, so a mix that did not change is heard for the
    cost of composing it.
    """
    with tempfile.TemporaryDirectory(prefix="framepilot-speech-") as tmp, _speech_failures():
        path = Path(tmp) / "mix.wav"
        _window_wav(composition, request.start_frame, request.end_frame, fps, path, cancelled)
        _check_cancelled(cancelled)
        offset = request.start_frame / fps
        return [
            HeardWord(word=word.word, start=offset + word.start, end=offset + word.end)
            for word in transcribe(path)
        ]


def _speech_edge_samples(
    request: SpeechEdgesEvidenceRequest, assets: AssetIndex, cancelled: CancelCheck | None
) -> list[SpeechEdgeSample]:
    edges: list[SpokenEdge] = []
    for edge in request.edges:
        entry = assets.by_id(edge.asset_id)
        if entry is None or entry.resolved_path is None or not entry.exists:
            raise TemporalEvidenceError(
                f"Asset {edge.asset_id!r} is missing, so its speech cannot be listened to."
            )
        edges.append(
            SpokenEdge(
                media=Path(entry.resolved_path),
                side=edge.side,
                at=edge.source_seconds,
                words=edge.words,
                beside=edge.beside,
            )
        )
    with _speech_failures():
        hearings = listen_at_edges(edges, check_cancelled=lambda: _check_cancelled(cancelled))
    return [
        SpeechEdgeSample(heard=h.heard, missing=h.missing, whole_at=h.whole_at) for h in hearings
    ]


def _hold_uncached(
    stack: ExitStack, build: Callable[[], _CompositionLike], cancelled: CancelCheck | None
) -> _CompositionLike:
    """Compile under a slot of the process-wide gate, and close it when ``stack`` unwinds.

    For the full-resolution scope composites (``measure_color``): each is looked at for three
    frames and then, almost always, never again — the grade it measures changes the project and
    so its key. Cached, they sat in the review cache with full-resolution readers of every clip
    they hold until six later composites pushed them out (run-3).
    """
    with HEAVY_BUILD_GATE.slot(cancelled):
        composition = build()
    stack.callback(close_clip_tree, composition)
    return composition


def _borrow_programme(
    stack: ExitStack,
    project: Project,
    base_dir: Path,
    assets: AssetIndex,
    preset: ExportPreset,
    *,
    burn_captions: bool,
    max_decode_dimension: int | None,
    cancelled: CancelCheck | None,
    cached: bool = True,
) -> _CompositionLike:
    """The whole timeline's composite; ``cached=False`` compiles one closed with ``stack``."""

    def build() -> _CompositionLike:
        return cast(
            _CompositionLike,
            compile_timeline(
                project,
                assets,
                preset,
                burn_captions=burn_captions,
                max_decode_dimension=max_decode_dimension,
                decoder_threads=PREVIEW_DECODER_THREADS,
            ),
        )

    if not cached:
        return _hold_uncached(stack, build, cancelled)
    return cast(
        _CompositionLike,
        stack.enter_context(
            COMPOSITION_CACHE.borrow(
                composition_key(
                    project,
                    base_dir,
                    preset,
                    burn_captions=burn_captions,
                    max_decode_dimension=max_decode_dimension,
                ),
                build,
                cancelled=cancelled,
            )
        ),
    )


def _as_pixels(frame: object) -> npt.NDArray[np.uint8]:
    pixels = np.asarray(frame)
    if pixels.dtype != np.uint8:
        pixels = pixels.astype(np.uint8)
    return cast(npt.NDArray[np.uint8], pixels)


def _contiguous_runs(frames: Sequence[int]) -> list[list[int]]:
    """``frames`` (ascending, distinct) split wherever a frame is skipped."""
    runs: list[list[int]] = []
    for frame_index in frames:
        if runs and frame_index == runs[-1][-1] + 1:
            runs[-1].append(frame_index)
        else:
            runs.append([frame_index])
    return runs


def _review_windows(
    project: Project,
    frames: Sequence[int],
    asset_kinds: Mapping[str, str | None],
    *,
    merge_runs: bool = False,
) -> dict[int, PictureWindow]:
    """One window per contiguous run of ``frames``: the clips any of its instants can show.

    A range request is a run of consecutive frames, usually across the cut it checks. Each
    instant's window is a superset of the layers playing then, so their union is too, and one
    composite answers the whole run — the frame at each instant is still the full compile's.
    An instant the window cannot reproduce (``picture_window_at`` answers ``None``) is left out
    and reads the whole timeline. ``merge_runs`` treats every frame as one run, for frames that
    all belong to one shot (:func:`_shot_windows`).
    """
    planned: dict[int, PictureWindow] = {}
    runs = [sorted(frames)] if merge_runs and frames else _contiguous_runs(frames)
    for run in runs:
        instants = {
            frame_index: picture_window_at(project, frame_index / project.fps, asset_kinds)
            for frame_index in run
        }
        clip_ids = frozenset(
            clip_id
            for window in instants.values()
            if window is not None
            for clip_id in window.clip_ids
        )
        for frame_index, window in instants.items():
            if window is not None:
                planned[frame_index] = PictureWindow(time=window.time, clip_ids=clip_ids)
    return planned


def _shot_windows(
    project: Project,
    requests: Sequence[ScopeEvidenceRequest | ShotColorEvidenceRequest],
    asset_kinds: Mapping[str, str | None],
) -> dict[int, PictureWindow]:
    """One window per request over one shot: the clips any of its sampled instants can show.

    A scope samples three instants of one shot (:func:`_representative_frames`) — its first
    frame, which a transition or the outgoing clip may share, its middle, and its last, which
    the next clip's transition may share. Planned per contiguous run (:func:`_review_windows`)
    those are three runs, so three full-resolution composites of the same shot were compiled
    and cached, each opening its own reader of the shot (run-3: 6 readers, ~2 GB resident, for
    one ``measure_color``). Their union is still a superset of the layers playing at every one
    of the instants, so one composite answers all three with the full compile's frame.
    """
    planned: dict[int, PictureWindow] = {}
    for request in requests:
        frames = [
            frame_index
            for frame_index in _representative_frames(request.start_frame, request.end_frame)
            if frame_index not in planned
        ]
        planned.update(_review_windows(project, frames, asset_kinds, merge_runs=True))
    return planned


class _ReviewFrames:
    """Frames of one review composition, each composited from the clips on screen at its instant.

    ``frames`` is every instant the batch will ask for, in ascending order, planned into one
    window per contiguous run (:func:`_review_windows`). The windowed composite is borrowed
    once per run of frames naming the same clips and released when the next frame needs other
    clips. An instant the window cannot give the full compile's frame for — the project uses a
    construct the window cannot reproduce, no picture plays there, the window builds no picture
    layer, or its picture ends at or before the instant — reads the whole-timeline composition
    from ``whole``, which is borrowed only then. ``cached=False`` compiles each window outside
    the review cache and closes it as soon as the frames that need it are read.
    """

    def __init__(
        self,
        project: Project,
        base_dir: Path,
        assets: AssetIndex,
        preset: ExportPreset,
        frames: Sequence[int],
        *,
        burn_captions: bool,
        max_decode_dimension: int | None,
        whole: Callable[[], _CompositionLike],
        use_windows: bool,
        windows: Mapping[int, PictureWindow] | None = None,
        cancelled: CancelCheck | None = None,
        cached: bool = True,
    ) -> None:
        self._project = project
        self._cached = cached
        self._base_dir = base_dir
        self._assets = assets
        self._preset = preset
        self._burn_captions = burn_captions
        self._max_decode_dimension = max_decode_dimension
        self._whole = whole
        self._cancelled = cancelled
        if not use_windows:
            self._windows: Mapping[int, PictureWindow] = {}
        elif windows is not None:
            self._windows = windows
        else:
            kinds = {entry.asset_id: entry.kind for entry in assets.entries}
            self._windows = _review_windows(project, frames, kinds)
        self._held = ExitStack()
        self._held_ids: frozenset[str] | None = None
        self._held_composition: _CompositionLike | None = None
        self.windowed_frames = 0

    def frame(self, frame_index: int) -> npt.NDArray[np.uint8]:
        """The composited picture of ``frame_index``, as the export draws it.

        Decoded under a slot of the process-wide gate, like the build (AL33,
        ``composition_cache.read_frame``): a batch's reads must not stack on every grab's.
        """
        at = frame_index / self._project.fps
        composition = self._window_at(frame_index, at)
        if composition is None:
            composition = self._whole()
        else:
            self.windowed_frames += 1
        return _as_pixels(
            read_frame(composition, at, gate=HEAVY_BUILD_GATE, cancelled=self._cancelled)
        )

    def close(self) -> None:
        self._held.close()

    def _window_at(self, frame_index: int, at: float) -> _CompositionLike | None:
        window = self._windows.get(frame_index)
        if window is None:
            return None
        if window.clip_ids != self._held_ids:
            self._held.close()
            self._held = ExitStack()
            self._held_ids = window.clip_ids
            self._held_composition = self._borrow_window(window)
        composition = self._held_composition
        if composition is None:
            return None
        # A composite borrowed for an earlier instant of these clips may not answer this one:
        # past its end only the full compile knows whether the picture goes on
        # (``compiler.window_answers``).
        if not window_answers(composition, at):
            return None
        return composition

    def _borrow_window(self, window: PictureWindow) -> _CompositionLike | None:
        def build() -> _CompositionLike:
            return cast(
                _CompositionLike,
                compile_timeline(
                    self._project,
                    self._assets,
                    self._preset,
                    burn_captions=self._burn_captions,
                    max_decode_dimension=self._max_decode_dimension,
                    decoder_threads=PREVIEW_DECODER_THREADS,
                    window=window,
                ),
            )

        key = composition_key(
            self._project,
            self._base_dir,
            self._preset,
            burn_captions=self._burn_captions,
            max_decode_dimension=self._max_decode_dimension,
            window=window.clip_ids,
        )
        try:
            if not self._cached:
                return _hold_uncached(self._held, build, self._cancelled)
            return cast(
                _CompositionLike,
                self._held.enter_context(
                    REVIEW_WINDOW_CACHE.borrow(key, build, cancelled=self._cancelled)
                ),
            )
        except PictureWindowMiss as exc:
            _log.debug("temporal evidence: %s", exc)
            return None


def acquire_temporal_evidence(
    project: Project,
    base_dir: Path,
    requests: Sequence[TemporalEvidenceRequest],
    cancelled: CancelCheck | None = None,
) -> TemporalEvidenceBatch:
    """Acquire one bounded evidence batch, aborting cooperatively when no longer needed."""
    _check_cancelled(cancelled)
    project_revision = _validate_requests(project, requests)
    plan = _plan_visual_frames(requests)
    ordinary_frames = _ordinary_visual_frames(requests)
    scope_plan = _scope_plan(requests)
    scope_frames = set(scope_plan)
    shot_color_frames = _shot_color_frames(requests)
    if len(ordinary_frames | scope_frames | shot_color_frames) > MAX_RENDERED_FRAMES:
        raise TemporalEvidenceError(
            f"A batch may render at most {MAX_RENDERED_FRAMES} distinct frames."
        )

    review_width, review_height = _review_frame_size(
        project.resolution.width, project.resolution.height
    )
    resident_bytes = len(plan.comparison_frames) * review_width * review_height * _FRAME_CHANNELS
    if resident_bytes > MAX_RESIDENT_FRAME_BYTES:
        raise TemporalEvidenceError(
            f"This batch would hold {resident_bytes // (1024 * 1024)} MB of comparison "
            f"frames at {review_width}x{review_height}; the limit "
            f"is {MAX_RESIDENT_FRAME_BYTES // (1024 * 1024)} MB. Ask for fewer comparisons."
        )

    ordinary_preset = ExportPreset(
        id="temporal-evidence",
        label="Temporal evidence",
        width=review_width,
        height=review_height,
        fps=project.fps,
    )
    scope_preset = ExportPreset(
        id="temporal-scope",
        label="Temporal technical scope",
        width=project.resolution.width,
        height=project.resolution.height,
        fps=project.fps,
    )
    ordinary_settings = _settings(ordinary_preset, True)
    scope_settings = _settings(scope_preset, False)
    role_settings = _settings(ordinary_preset, False)
    render_settings = (
        ordinary_settings
        if ordinary_frames or any(isinstance(r, _MixRequest) for r in requests)
        else scope_settings
    )

    assets: AssetIndex | None = None
    programme: _CompositionLike | None = None
    scope_composition: _CompositionLike | None = None
    role_compositions: dict[str, _CompositionLike] = {}
    #: One sound-only composition per distinct splice track set, shared by every boundary on it.
    splice_compositions: dict[frozenset[str], _CompositionLike] = {}
    frame_cache: dict[int, npt.NDArray[np.uint8]] = {}
    frame_samples: dict[int, FrameSample] = {}
    scope_cache: dict[tuple[int, tuple[str, ...]], list[ScopeSample]] = {}
    shot_color_samples: dict[str, ShotColorSample] = {}
    results: list[TemporalEvidenceResult] = []
    borrowed = ExitStack()
    scope_borrowed = ExitStack()

    ordinary_source: _ReviewFrames | None = None
    scope_source: _ReviewFrames | None = None
    shot_color_source: _ReviewFrames | None = None

    def whole_programme() -> _CompositionLike:
        nonlocal programme
        if programme is None:
            assert assets is not None
            programme = _borrow_programme(
                borrowed,
                project,
                base_dir,
                assets,
                ordinary_preset,
                burn_captions=True,
                max_decode_dimension=REVIEW_MAX_DIMENSION,
                cancelled=cancelled,
            )
        return programme

    def whole_scope() -> _CompositionLike:
        nonlocal scope_composition
        if scope_composition is None:
            assert assets is not None
            scope_composition = _borrow_programme(
                scope_borrowed,
                project,
                base_dir,
                assets,
                scope_preset,
                burn_captions=False,
                max_decode_dimension=None,
                cancelled=cancelled,
                cached=False,
            )
        return scope_composition

    def isolated_tracks(track_ids: Sequence[str]) -> _CompositionLike:
        if assets is None:
            raise TemporalEvidenceError("Track evidence requires indexed assets.")
        tracks = frozenset(track_ids)
        if tracks not in splice_compositions:
            _check_cancelled(cancelled)
            splice_compositions[tracks] = _compile_splice(
                project, tracks, assets, ordinary_preset, cancelled
            )
        return splice_compositions[tracks]

    try:
        # The programme's sound is the whole timeline's, so audio evidence compiles it all;
        # a batch that pays for that reads its frames from the same composition.
        needs_audio = any(isinstance(request, _MixRequest) for request in requests)
        needs_edges = any(isinstance(request, SpeechEdgesEvidenceRequest) for request in requests)
        if ordinary_frames or needs_audio or needs_edges or scope_frames or shot_color_frames:
            _check_cancelled(cancelled)
            assets = index_assets(
                [asset.model_dump() for asset in project.assets], base_dir=base_dir
            )

        if ordinary_frames or needs_audio:
            assert assets is not None
            _check_cancelled(cancelled)
            try:
                if needs_audio:
                    whole_programme()
                ordinary_source = _ReviewFrames(
                    project,
                    base_dir,
                    assets,
                    ordinary_preset,
                    sorted(ordinary_frames),
                    burn_captions=True,
                    max_decode_dimension=REVIEW_MAX_DIMENSION,
                    whole=whole_programme,
                    use_windows=not needs_audio,
                    cancelled=cancelled,
                )
                for frame_index in sorted(ordinary_frames):
                    _check_cancelled(cancelled)
                    pixels = ordinary_source.frame(frame_index)
                    if frame_index in plan.sample_frames:
                        frame_samples[frame_index] = _frame_sample(frame_index, pixels)
                    if frame_index in plan.comparison_frames:
                        frame_cache[frame_index] = pixels
            except TemporalEvidenceCancelled:
                raise
            except CompositionBuildCancelled as exc:
                raise TemporalEvidenceCancelled(
                    "Temporal evidence acquisition was cancelled."
                ) from exc
            except Exception as exc:
                raise TemporalEvidenceError(
                    f"Could not compile or sample temporal evidence: {exc}"
                ) from exc
            finally:
                if ordinary_source is not None:
                    ordinary_source.close()

        if scope_frames:
            assert assets is not None
            _check_cancelled(cancelled)
            try:
                scope_source = _ReviewFrames(
                    project,
                    base_dir,
                    assets,
                    scope_preset,
                    sorted(scope_frames),
                    burn_captions=False,
                    max_decode_dimension=None,
                    whole=whole_scope,
                    use_windows=True,
                    windows=_shot_windows(
                        project,
                        [r for r in requests if isinstance(r, ScopeEvidenceRequest)],
                        {entry.asset_id: entry.kind for entry in assets.entries},
                    ),
                    cancelled=cancelled,
                    # Frames are read in order and each scope's three share one window, so a
                    # window is released once, when the next scope's frames need other clips;
                    # two scopes of one shot in a batch share it.
                    cached=False,
                )
                for frame_index in sorted(scope_frames):
                    _check_cancelled(cancelled)
                    pixels = scope_source.frame(frame_index)
                    for channels in scope_plan.get(frame_index, ()):
                        scope_cache[frame_index, channels] = _scope_values(
                            frame_index, pixels, channels
                        )
            except TemporalEvidenceCancelled:
                raise
            except CompositionBuildCancelled as exc:
                raise TemporalEvidenceCancelled(
                    "Temporal evidence acquisition was cancelled."
                ) from exc
            except Exception as exc:
                raise TemporalEvidenceError(
                    f"Could not compile or sample technical scope evidence: {exc}"
                ) from exc
            finally:
                if scope_source is not None:
                    scope_source.close()

        if shot_color_frames:
            assert assets is not None
            shot_requests = [r for r in requests if isinstance(r, ShotColorEvidenceRequest)]
            try:
                shot_color_source = _ReviewFrames(
                    project,
                    base_dir,
                    assets,
                    ordinary_preset,
                    sorted(shot_color_frames),
                    burn_captions=False,
                    max_decode_dimension=max(review_width, review_height),
                    whole=whole_programme,
                    use_windows=True,
                    windows=_shot_windows(
                        project,
                        shot_requests,
                        {entry.asset_id: entry.kind for entry in assets.entries},
                    ),
                    cancelled=cancelled,
                    # Each graded shot is looked at once and never again, like a scope's.
                    cached=False,
                )
                for shot_request in shot_requests:
                    _check_cancelled(cancelled)
                    shot_color_samples[shot_request.request_id] = _shot_color_sample(
                        [
                            shot_color_source.frame(frame_index)
                            for frame_index in _representative_frames(
                                shot_request.start_frame, shot_request.end_frame
                            )
                        ]
                    )
            except TemporalEvidenceCancelled:
                raise
            except CompositionBuildCancelled as exc:
                raise TemporalEvidenceCancelled(
                    "Temporal evidence acquisition was cancelled."
                ) from exc
            except Exception as exc:
                raise TemporalEvidenceError(
                    f"Could not render or measure shot colour evidence: {exc}"
                ) from exc
            finally:
                if shot_color_source is not None:
                    shot_color_source.close()

        for request in requests:
            _check_cancelled(cancelled)
            common = {"request_id": request.request_id, "project_revision": project_revision}
            if isinstance(request, FrameEvidenceRequest):
                results.append(
                    FrameEvidenceResult(
                        **common,
                        render_settings=ordinary_settings,
                        sample=frame_samples[request.at_frame],
                    )
                )
            elif isinstance(request, RangeEvidenceRequest):
                frames = range(request.start_frame, request.end_frame, request.sample_every_frames)
                results.append(
                    RangeEvidenceResult(
                        **common,
                        render_settings=ordinary_settings,
                        samples=[frame_samples[frame_index] for frame_index in frames],
                    )
                )
            elif isinstance(request, ComparisonEvidenceRequest):
                left = frame_cache[request.left_frame][..., :3] / 255.0
                right = frame_cache[request.right_frame][..., :3] / 255.0
                results.append(
                    ComparisonEvidenceResult(
                        **common,
                        render_settings=ordinary_settings,
                        left_frame=request.left_frame,
                        right_frame=request.right_frame,
                        difference=float(np.mean(np.abs(left - right))),
                    )
                )
            elif isinstance(request, ScopeEvidenceRequest):
                samples: list[ScopeSample] = []
                channels = tuple(request.channels)
                for frame_index in _representative_frames(request.start_frame, request.end_frame):
                    samples.extend(scope_cache[frame_index, channels])
                results.append(
                    ScopeEvidenceResult(
                        **common,
                        render_settings=scope_settings,
                        samples=samples,
                    )
                )
            elif isinstance(request, ShotColorEvidenceRequest):
                results.append(
                    ShotColorEvidenceResult(
                        **common,
                        render_settings=role_settings,
                        sample=shot_color_samples[request.request_id],
                    )
                )
            elif isinstance(request, MotionEvidenceRequest):
                results.append(
                    MotionEvidenceResult(
                        **common,
                        render_settings=None,
                        samples=_motion_samples(project, request, cancelled),
                    )
                )
            elif isinstance(request, SpeechEdgesEvidenceRequest):
                assert assets is not None
                results.append(
                    SpeechEdgesEvidenceResult(
                        **common,
                        render_settings=None,
                        samples=_speech_edge_samples(request, assets, cancelled),
                    )
                )
            elif isinstance(request, SpeechEvidenceRequest):
                assert programme is not None
                results.append(
                    SpeechEvidenceResult(
                        **common,
                        render_settings=ordinary_settings,
                        words=_mix_words(programme, request, project.fps, cancelled),
                    )
                )
            else:
                if programme is None:
                    raise TemporalEvidenceError("Audio evidence requires a compiled timeline.")
                if request.channels == "mix":
                    source = programme
                    audio_settings = ordinary_settings
                else:
                    if request.channels not in role_compositions:
                        _check_cancelled(cancelled)
                        if assets is None:
                            raise TemporalEvidenceError("Role evidence requires indexed assets.")
                        # Uncached, but a whole-timeline compile all the same: it takes a
                        # slot of the process-wide gate like every cached build.
                        try:
                            with HEAVY_BUILD_GATE.slot(cancelled):
                                role_compositions[request.channels] = cast(
                                    _CompositionLike,
                                    compile_timeline(
                                        _role_isolated_project(project, request.channels),
                                        assets,
                                        ordinary_preset,
                                        burn_captions=False,
                                        max_decode_dimension=REVIEW_MAX_DIMENSION,
                                        decoder_threads=PREVIEW_DECODER_THREADS,
                                    ),
                                )
                        except CompositionBuildCancelled as exc:
                            raise TemporalEvidenceCancelled(
                                "Temporal evidence acquisition was cancelled."
                            ) from exc
                    source = role_compositions[request.channels]
                    audio_settings = role_settings
                if isinstance(request, LoudnessEvidenceRequest):
                    assert assets is not None
                    kinds = {entry.asset_id: entry.kind for entry in assets.entries}
                    voices = request.voices
                    alone = voices is None or _voices_play_alone(project, request, voices, kinds)
                    results.append(
                        LoudnessEvidenceResult(
                            **common,
                            render_settings=audio_settings,
                            sample=_loudness_sample(
                                source,
                                request,
                                project.fps,
                                cancelled,
                                None
                                if voices is None or alone
                                else isolated_tracks(voices.track_ids),
                            ),
                        )
                    )
                else:
                    spliced: _CompositionLike | None = None
                    if request.splice is not None:
                        spliced = isolated_tracks(request.splice.track_ids)
                    results.append(
                        AudioEvidenceResult(
                            **common,
                            render_settings=audio_settings,
                            samples=[
                                _audio_sample(source, request, project.fps, cancelled, spliced)
                            ],
                        )
                    )
    finally:
        for isolated in role_compositions.values():
            close_clip_tree(isolated)
        for spliced_composition in splice_compositions.values():
            if not isinstance(spliced_composition, _UnheardSplice):
                close_clip_tree(spliced_composition)
        scope_borrowed.close()
        borrowed.close()

    _log.info(
        "ACT temporal evidence acquired: revision=%d requests=%d review_frames=%d "
        "scope_frames=%d shot_color_frames=%d windowed_frames=%d whole_timeline=%s",
        project_revision,
        len(requests),
        len(ordinary_frames),
        len(scope_frames),
        len(shot_color_frames),
        sum(
            source.windowed_frames
            for source in (ordinary_source, scope_source, shot_color_source)
            if source is not None
        ),
        programme is not None or scope_composition is not None,
    )
    return TemporalEvidenceBatch(render_settings=render_settings, results=results)
