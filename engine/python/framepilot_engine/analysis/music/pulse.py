"""The pulse of a track: how fast it goes, whether it is steady, and where the beats fall."""

from __future__ import annotations

from typing import NamedTuple

import numpy as np
from numpy.typing import NDArray

from framepilot_engine.analysis.music.features import FRAME_RATE, Array, peak_near

_BPM_MIN, _BPM_MAX = 50.0, 210.0
_TEMPO_STATES = 144  # about 1 % apart
#: Listeners prefer a pulse near 2 Hz; the prior only has to break octave ties.
_PRIOR_BPM, _PRIOR_OCTAVES = 115.0, 1.1
#: Fastest tempo worth preferring over its half.
_BPM_DOUBLE_MAX = 190.0
_TEMPOGRAM_SECONDS, _TEMPOGRAM_HOP_SECONDS = 10.0, 1.0
_TIGHTNESS = 100.0
#: Tempogram clarity of an unmistakable pulse. Measured: produced music 0.55-0.95,
#: a live guitar duo 0.24, speech, noise and rubato below 0.07.
_FULL_CLARITY = 0.4
_TEMPO_DRIFT_ALLOWED = 0.08
#: Below this pulse clarity a grid would be invented rather than heard.
STEADY_CONFIDENCE = 0.5
_MIN_BEATS = 8


class Pulse(NamedTuple):
    """The tracked beat, or no frames and no tempo when there is none to follow."""

    frames: NDArray[np.intp]
    bpm: float | None
    confidence: float


def find_pulse(envelope: Array, sounding: NDArray[np.bool_]) -> Pulse:
    """Track one steady tempo through the track, or say that there is not one.

    :param envelope: Onset strength per frame, locally scaled.
    :param sounding: Which frames are audible.
    """
    support, clarity = _tempogram(_autocorrelation(envelope))
    path = _tempo_path(support)
    centres = np.round(np.arange(path.size) * _TEMPOGRAM_HOP_SECONDS * FRAME_RATE).astype(int)
    audible = sounding[np.minimum(centres, sounding.size - 1)]
    confidence = round(_tempo_confidence(clarity, path, audible), 2)
    none = np.zeros(0, dtype=np.intp)
    if confidence < STEADY_CONFIDENCE:
        return Pulse(none, None, confidence)
    period = 60.0 / _tempo_grid()[path] * FRAME_RATE
    tracked = _track_beats(envelope, np.interp(np.arange(envelope.size), centres, period))
    heard = np.flatnonzero(sounding)
    beats: NDArray[np.intp] = tracked[(tracked >= heard[0] - 4) & (tracked <= heard[-1])]
    if beats.size < _MIN_BEATS:
        return Pulse(none, None, confidence)
    confidence = round(confidence * _beat_lead(envelope, beats), 2)
    if confidence < STEADY_CONFIDENCE:
        return Pulse(none, None, confidence)
    span = min(32, beats.size // 2)
    return Pulse(beats, round(60.0 * FRAME_RATE * span / _median_step(beats, span), 1), confidence)


def _autocorrelation(envelope: Array) -> Array:
    """Local normalised autocorrelation of the envelope, one row per second."""
    size = round(_TEMPOGRAM_SECONDS * FRAME_RATE)
    hop = round(_TEMPOGRAM_HOP_SECONDS * FRAME_RATE)
    padded = np.pad(envelope, size // 2)
    lags = round(4 * 60.0 / _BPM_MIN * FRAME_RATE) + 2
    windows = np.lib.stride_tricks.sliding_window_view(padded, size)[::hop]
    # Divide out the shrinking overlap, or long lags always look weak.
    overlap = 1.0 - np.arange(lags) / size
    rows = []
    for first in range(0, windows.shape[0], 256):
        part = windows[first : first + 256]
        part = part - part.mean(axis=1, keepdims=True)
        spectrum = np.abs(np.fft.rfft(part, 2 * size, axis=1)) ** 2
        corr = np.fft.irfft(spectrum, axis=1)[:, :lags]
        rows.append(corr / (corr[:, :1] + 1e-9) / overlap)
    return np.concatenate(rows)


def _tempo_grid() -> Array:
    return np.geomspace(_BPM_MIN, _BPM_MAX, _TEMPO_STATES)


def _sample_lags(corr: Array, lags: Array) -> Array:
    """Linear interpolation of every correlation row at fractional ``lags``."""
    low = np.minimum(lags.astype(int), corr.shape[1] - 2)
    part = lags - low
    out: Array = corr[:, low] * (1.0 - part) + corr[:, low + 1] * part
    return out


def _tempogram(corr: Array) -> tuple[Array, Array]:
    """Score every tempo in every window.

    Returns ``(support, clarity)``. A real period repeats at 1-4 multiples; one that
    is twice too long also repeats half-way between, which is subtracted.
    """
    period = 60.0 / _tempo_grid() * FRAME_RATE
    clarity = np.mean([_sample_lags(corr, k * period) for k in (1, 2, 3, 4)], axis=0)
    between = np.mean([_sample_lags(corr, (k - 0.5) * period) for k in (1, 2, 3, 4)], axis=0)
    octaves = np.log2(_tempo_grid() / _PRIOR_BPM) / _PRIOR_OCTAVES
    # Only where the double could itself be the beat: at 120 BPM the notes half-way
    # are plain eighths, and charging for them would favour a false 3:2 tempo.
    doubtful = np.where(2.0 * _tempo_grid() <= _BPM_DOUBLE_MAX, 0.5, 0.0)
    support = (clarity - doubtful * np.maximum(0.0, between)) * np.exp(-0.5 * octaves**2)
    return support, clarity


def _tempo_confidence(clarity: Array, path: NDArray[np.intp], sounding: NDArray[np.bool_]) -> float:
    """How far this is from inventing a grid, 0..1, over the windows that have sound.

    Repetition alone is not enough: a score that hops between tempos repeats
    locally, yet no single grid fits it, so windows far from the main tempo count 0.
    """
    if not sounding.any():
        return 0.0
    bpm = _tempo_grid()[path]
    near = np.abs(bpm / np.median(bpm[sounding]) - 1.0) < _TEMPO_DRIFT_ALLOWED
    heard = np.clip(clarity[np.arange(path.size), path] / _FULL_CLARITY, 0.0, 1.0)
    return float(np.mean((heard * near)[sounding]) * np.mean(near[sounding]))


def _tempo_path(support: Array) -> NDArray[np.intp]:
    """Best tempo per window, allowed to drift but charged for jumping."""
    # The whole track votes too, so one ambiguous window cannot flip an octave.
    support = support + support.mean(axis=0)
    octave = np.log2(_tempo_grid())
    jump = np.minimum(4.0 * np.abs(octave[:, None] - octave[None, :]), 1.5)
    score = support[0].copy()
    back = np.zeros(support.shape, dtype=np.intp)
    for row in range(1, support.shape[0]):
        options = score[None, :] - jump
        back[row] = options.argmax(axis=1)
        score = options[np.arange(score.size), back[row]] + support[row]
    path = np.zeros(support.shape[0], dtype=np.intp)
    path[-1] = int(np.argmax(score))
    for row in range(support.shape[0] - 1, 0, -1):
        path[row - 1] = back[row, path[row]]
    return path


def _track_beats(envelope: Array, period: Array) -> NDArray[np.intp]:
    """Frames of the beat sequence that best trades onset strength for evenness."""
    n = envelope.size
    score = envelope.copy()
    back = np.full(n, -1, dtype=np.intp)
    # The penalty only depends on the rounded period, so each table is built once.
    tables: dict[int, tuple[int, int, Array]] = {}
    for frame in range(n):
        beat = round(period[frame])
        if beat not in tables:
            gaps = np.arange(beat * 2, beat // 2, -1)
            tables[beat] = (beat * 2, beat // 2, _TIGHTNESS * np.log(gaps / beat) ** 2)
        far, near, penalty = tables[beat]
        if frame < far:
            continue
        options = score[frame - far : frame - near] - penalty
        best = int(np.argmax(options))
        score[frame] += options[best]
        back[frame] = frame - far + best
    last = n - 1 - int(np.argmax(score[::-1][: round(period[-1]) + 1]))
    beats = [last]
    while back[beats[-1]] >= 0:
        beats.append(int(back[beats[-1]]))
    return _extend_to_start(np.array(beats[::-1], dtype=np.intp), envelope)


def _extend_to_start(beats: NDArray[np.intp], envelope: Array) -> NDArray[np.intp]:
    """Continue the grid backwards over the opening the recursion cannot reach."""
    if beats.size < 5:
        return beats
    step = float(np.median(np.diff(beats[:9])))
    head: list[int] = []
    at = float(beats[0]) - step
    reach = round(0.1 * step)
    while at >= 0:
        low = max(0, round(at) - reach)
        window = envelope[low : round(at) + reach + 1]
        frame = low + int(np.argmax(window)) if np.max(window) > 1.0 else round(at)
        head.append(frame)
        at = frame - step
    return np.array(head[::-1] + beats.tolist(), dtype=np.intp)


def _beat_lead(envelope: Array, beats: NDArray[np.intp]) -> float:
    """0..1: can the beat be told from the gap between beats?

    Free playing over a steady click repeats without favouring any position; its
    tempo is real but a grid laid over it lands beside the notes half the time.
    """
    marked = peak_near(envelope, beats, 3)[1:]
    between = peak_near(envelope, (beats[1:] + beats[:-1]) // 2, 3)
    return float(np.clip((np.mean(marked > between) - 0.5) / 0.25, 0.0, 1.0))


def _median_step(beats: NDArray[np.intp], span: int) -> float:
    """Frames covered by ``span`` beats; long spans average out frame rounding."""
    return float(np.median(beats[span:] - beats[:-span]))
