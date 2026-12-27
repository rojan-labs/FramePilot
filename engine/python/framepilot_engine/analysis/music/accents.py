"""The hits of a track, and where its sound really ends."""

from __future__ import annotations

import numpy as np
from numpy.typing import NDArray

from framepilot_engine.analysis.music.features import (
    FRAME_RATE,
    SILENCE_DB,
    Array,
    Features,
    decibels,
    peak_near,
    smooth,
)
from framepilot_engine.analysis.music.models import MusicHit

#: A ringing tail this far under the track no longer reads as sound.
_TAIL_DB = -35.0
_HIT_GAP_SECONDS = 1.5
_END_SILENCE_SECONDS = 1.0


def find_hits(
    features: Features, onsets: NDArray[np.intp], track_db: float
) -> tuple[list[MusicHit], float | None]:
    """The track's strongest accents in time order, and the time of its last clear one."""
    if onsets.size == 0:
        return [], None
    strength = _accent_strength(features, onsets, track_db)
    seconds = features.power.size / FRAME_RATE
    chosen = _strongest(onsets, strength, int(np.clip(round(seconds / 10.0), 10, 20)))
    top = float(np.max(strength)) + 1e-12
    hits = [
        MusicHit(
            time=round(onsets[index] / FRAME_RATE, 3),
            strength=round(float(strength[index]) / top, 2),
        )
        for index in chosen
    ]
    clear = np.flatnonzero(strength >= 0.5 * float(np.median(strength[chosen])))
    return hits, round(onsets[clear[-1]] / FRAME_RATE, 3)


def pick_onsets(envelope: Array, sounding: NDArray[np.bool_]) -> NDArray[np.intp]:
    """Frames where a note clearly starts."""
    middle = envelope[1:-1]
    peak = (middle >= envelope[:-2]) & (middle > envelope[2:]) & (middle > 0.8)
    frames: NDArray[np.intp] = np.flatnonzero(peak) + 1
    return frames[sounding[frames]]


def _accent_strength(features: Features, onsets: NDArray[np.intp], track_db: float) -> Array:
    """Attack times how loud the note that follows is, so a soft click never wins."""
    after = decibels(smooth(features.power, 9))
    index = np.minimum(onsets + 5, after.size - 1)
    loudness = 10.0 ** (np.clip(after[index] - track_db, -40.0, 12.0) / 20.0)
    return peak_near(features.flux, onsets, 2) * loudness


def _strongest(onsets: NDArray[np.intp], strength: Array, count: int) -> list[int]:
    """Indices of the strongest onsets, at least ``_HIT_GAP_SECONDS`` apart."""
    kept: list[int] = []
    for index in np.argsort(-strength, kind="stable"):
        if all(
            abs(int(onsets[index]) - int(onsets[k])) >= _HIT_GAP_SECONDS * FRAME_RATE for k in kept
        ):
            kept.append(int(index))
        if len(kept) == count:
            break
    return sorted(kept)


def music_end(sounding: NDArray[np.bool_], final_hit: float) -> float:
    """Where the sound around the final hit dies away.

    Later noise is ignored once there has been a real silence: live recordings
    carry footsteps and switches after the last chord has gone.
    """
    heard = np.flatnonzero(sounding)
    heard = heard[heard >= min(round(final_hit * FRAME_RATE), heard[-1])]
    silences = np.flatnonzero(np.diff(heard) > _END_SILENCE_SECONDS * FRAME_RATE)
    last = heard[silences[0]] if silences.size else heard[-1]
    return round(int(last) / FRAME_RATE, 3)


def sounding(power: Array) -> tuple[NDArray[np.bool_], float]:
    """Which frames are audible, and the level of the audible part in dBFS."""
    level = decibels(smooth(power, 9))
    audible = level > SILENCE_DB
    if not audible.any():
        return audible, SILENCE_DB
    track_db = float(decibels(np.array([power[audible].mean()]))[0])
    return level > max(SILENCE_DB, track_db + _TAIL_DB), track_db
