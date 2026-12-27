"""Audio to the few curves every later stage of the music map works from.

Memory is bounded for long recordings: audio is read in blocks (int16 PCM is only
converted a block at a time) and what is kept is a few small numbers per 12 ms frame.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import NamedTuple

import numpy as np
from numpy.typing import NDArray

Array = NDArray[np.float64]

#: Beats live well below 11 kHz, so 22.05 kHz mono is plenty.
SAMPLE_RATE = 22_050
#: 12 ms steps place a beat well inside one video frame (42 ms at 24 fps).
WINDOW, HOP = 1_024, 256
FRAME_RATE = SAMPLE_RATE / HOP
#: Pitch needs a longer window than onsets do; one chroma frame spans 8 hops.
CHROMA_WINDOW = 4_096
COARSE = 8
#: Window samples analysed per block; bounds the spectrum buffers to about 20 MB.
_BLOCK_SAMPLES = 2**20

BANDS = 30
_LOW_BANDS = 6  # up to about 160 Hz: kick and bass, which carry the bar.
_FLUX_LAG = 2
#: Nothing below this is music, however quiet the rest of the track is.
SILENCE_DB = -65.0


class Features(NamedTuple):
    """Per-frame (12 ms) and per-coarse-frame (93 ms) description of the signal."""

    flux: Array  # broadband onset strength
    low_flux: Array  # the same below ~160 Hz
    power: Array  # loudness-weighted mean square
    timbre: Array  # coarse frames x bands, log energy
    chroma: Array  # coarse frames x 12


def _blocks(samples: NDArray[np.generic], window: int, hop: int) -> Iterator[NDArray[np.float32]]:
    """Yield windowed frames block by block, centred so frame ``i`` sits at ``i*hop``."""
    scale = 1.0 / 32_768.0 if samples.dtype == np.int16 else 1.0
    taper = np.hanning(window + 1)[:-1].astype(np.float32)
    total = samples.size // hop + 1
    # A multiple of COARSE, so per-block averages line up across blocks.
    per_block = _BLOCK_SAMPLES // window
    for first in range(0, total, per_block):
        count = min(per_block, total - first)
        begin = first * hop - window // 2
        end = begin + (count - 1) * hop + window
        block = samples[max(0, begin) : min(end, samples.size)].astype(np.float32) * scale
        block = np.pad(block, (max(0, -begin), max(0, end - samples.size)))
        yield np.lib.stride_tricks.sliding_window_view(block, window)[::hop] * taper


def _band_matrix() -> NDArray[np.float32]:
    """Rectangular log-spaced bands, 40 Hz to 10 kHz, each at least one bin wide."""
    bins = WINDOW // 2 + 1
    edges = np.geomspace(40.0, 10_000.0, BANDS + 1) * WINDOW / SAMPLE_RATE
    matrix = np.zeros((bins, BANDS), dtype=np.float32)
    low = 1
    for band in range(BANDS):
        high = max(low + 1, round(edges[band + 1]))
        matrix[low:high, band] = 1.0 / (high - low)
        low = high
    return matrix


def _loudness_weights() -> NDArray[np.float32]:
    """Approximate K-weighting: bass counts less and presence more, as ears do."""
    freq = np.fft.rfftfreq(WINDOW, 1.0 / SAMPLE_RATE)
    highpass = freq**2 / (freq**2 + 60.0**2)
    shelf = 1.0 + 1.5 * freq**2 / (freq**2 + 1_500.0**2)
    # 2/(N * sum(w^2)) turns one-sided |X|^2 into mean square.
    norm = 2.0 / (WINDOW * float(np.sum(np.hanning(WINDOW + 1)[:-1] ** 2)))
    weights: NDArray[np.float32] = (highpass * shelf * norm).astype(np.float32)
    return weights


def _coarsen(rows: Array) -> Array:
    """Mean of every ``COARSE`` rows; the last group may be shorter."""
    starts = np.arange(0, rows.shape[0], COARSE)
    counts = np.diff(np.append(starts, rows.shape[0]))
    out: Array = np.add.reduceat(rows, starts, axis=0) / counts.reshape(-1, *[1] * (rows.ndim - 1))
    return out


def _chroma_matrix() -> NDArray[np.float32]:
    """Map spectrum bins (80 Hz to 2 kHz) to the 12 pitch classes."""
    freq = np.fft.rfftfreq(CHROMA_WINDOW, 1.0 / SAMPLE_RATE)
    matrix = np.zeros((freq.size, 12), dtype=np.float32)
    used = np.flatnonzero((freq >= 80.0) & (freq <= 2_000.0))
    matrix[used, np.round(12 * np.log2(freq[used] / 440.0)).astype(int) % 12] = 1.0
    return matrix


def extract(samples: NDArray[np.generic]) -> Features:
    """Reduce audio to the few curves every later stage works from."""
    bands, weights = _band_matrix(), _loudness_weights()
    flux, low_flux, power, timbre = [], [], [], []
    carry = np.zeros((_FLUX_LAG, BANDS), dtype=np.float32)
    for index, frames in enumerate(_blocks(samples, WINDOW, HOP)):
        spectrum = np.abs(np.fft.rfft(frames, axis=1)).astype(np.float32)
        # Log compression makes a soft note's attack comparable to a loud one's,
        # which is what lets the pulse be followed through a quiet passage.
        logs = np.log1p(20.0 * (spectrum @ bands))
        if index == 0:
            carry[:] = logs[0]
        joined = np.concatenate([carry, logs])
        rise = np.maximum(0.0, joined[_FLUX_LAG:] - joined[:-_FLUX_LAG])
        carry = joined[-_FLUX_LAG:]
        flux.append(rise.mean(axis=1))
        low_flux.append(rise[:, :_LOW_BANDS].mean(axis=1))
        power.append((spectrum**2) @ weights)
        timbre.append(_coarsen(logs.astype(np.float64)))
    to_chroma = _chroma_matrix()
    chroma = [
        np.abs(np.fft.rfft(f, axis=1)).astype(np.float32) @ to_chroma
        for f in _blocks(samples, CHROMA_WINDOW, HOP * COARSE)
    ]
    pitch = np.concatenate(chroma).astype(np.float64)
    pitch /= np.linalg.norm(pitch, axis=1, keepdims=True) + 1e-3
    return Features(
        np.concatenate(flux).astype(np.float64),
        np.concatenate(low_flux).astype(np.float64),
        np.concatenate(power).astype(np.float64),
        np.concatenate(timbre),
        pitch,
    )


def smooth(curve: Array, width: int) -> Array:
    """Centred moving average that shrinks its window at the edges."""
    total = np.concatenate([[0.0], np.cumsum(curve)])
    index = np.arange(curve.size)
    low = np.maximum(0, index - width // 2)
    high = np.minimum(curve.size, index + width // 2 + 1)
    out: Array = (total[high] - total[low]) / (high - low)
    return out


def onset_envelope(flux: Array) -> Array:
    """Flux above its local mean, in units of local spread.

    Local scaling is what keeps a breakdown's soft pulse visible next to a chorus;
    the floor stops it from amplifying near-silence into activity.
    """
    width = round(4.0 * FRAME_RATE)
    excess = np.maximum(0.0, flux - smooth(flux, round(0.4 * FRAME_RATE)))
    spread = np.sqrt(smooth(excess**2, width))
    floor = 0.1 * float(np.sqrt(np.mean(excess**2))) + 1e-9
    taper = np.hanning(7)[1:-1]
    return np.convolve(excess / np.maximum(spread, floor), taper / taper.sum(), "same")


def decibels(power: Array) -> Array:
    out: Array = 10.0 * np.log10(np.maximum(power, 1e-12))
    return out


def peak_near(curve: Array, frames: NDArray[np.intp], reach: int = 4) -> Array:
    """Largest value within ``reach`` frames of each given frame."""
    offsets = np.arange(-reach, reach + 1)
    index = np.clip(frames[:, None] + offsets, 0, curve.size - 1)
    out: Array = curve[index].max(axis=1)
    return out


def span_means(rows: Array, edges: NDArray[np.intp]) -> Array:
    """Mean of ``rows`` between consecutive ``edges`` (each span at least one row)."""
    total = np.concatenate([np.zeros((1, rows.shape[1])), np.cumsum(rows, axis=0)])
    low = np.clip(edges[:-1], 0, rows.shape[0] - 1)
    high = np.clip(np.maximum(edges[1:], low + 1), 1, rows.shape[0])
    out: Array = (total[high] - total[low]) / (high - low)[:, None]
    return out
