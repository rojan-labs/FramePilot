"""Which beat of a tracked pulse is the "one", and how many beats make a bar."""

from __future__ import annotations

import numpy as np
from numpy.typing import NDArray

from framepilot_engine.analysis.music.features import COARSE, Array, Features, peak_near, span_means

#: Below this the bar phase is a guess and must not be reported.
BAR_CONFIDENCE = 0.5
_DISPUTED_BAR = 0.4  # keeps a disputed bar line below BAR_CONFIDENCE


def _change_across(rows: Array, reach: int) -> Array:
    """How different the ``reach`` beats after each beat are from those before it."""
    change = np.zeros(rows.shape[0])
    at = np.arange(reach, rows.shape[0] - reach + 1)
    total = np.vstack([np.zeros(rows.shape[1]), np.cumsum(rows, axis=0)])
    step = (total[at + reach] - 2.0 * total[at] + total[at - reach]) / reach
    change[at] = np.linalg.norm(step, axis=1)
    return change


def _standardised(curve: Array) -> Array:
    """Deviations in spreads, clipped so a single freak beat cannot decide the bar."""
    spread = float(curve.std())
    if spread <= 1e-9:
        return np.zeros(curve.size)
    out: Array = np.clip((curve - curve.mean()) / spread, -2.0, 3.0)
    return out


def _bar_evidence(features: Features, beats: NDArray[np.intp], meter: int) -> tuple[Array, Array]:
    """Per beat, how much it sounds like a "one", heard two independent ways.

    Returns ``(attack, change)``: how hard the beat is struck, and how far harmony and
    tone colour move from one bar's worth of beats to the next.
    """
    edges = (np.append(beats, 2 * beats[-1] - beats[-2]) // COARSE).astype(np.intp)
    low, broad = (peak_near(curve, beats) for curve in (features.low_flux, features.flux))
    harmony, colour = (
        _change_across(span_means(rows, edges), meter)
        for rows in (features.chroma, features.timbre)
    )
    return (
        _standardised(low) + _standardised(broad),
        _standardised(harmony) + _standardised(colour),
    )


def _phase_means(evidence: Array, meter: int) -> Array:
    return np.array([evidence[phase::meter].mean() for phase in range(meter)])


def _meter_fit(evidence: Array, meter: int) -> float:
    """Share of the beat-to-beat variation explained by a bar of ``meter`` beats."""
    explained = float(np.var(_phase_means(evidence, meter)))
    chance = (meter - 1) / evidence.size * float(np.var(evidence))
    return (explained - chance) / (float(np.var(evidence)) + 1e-9)


def find_bars(features: Features, beats: NDArray[np.intp]) -> tuple[int, int, float]:
    """Return ``(beats per bar, first downbeat index, confidence)``.

    Confidence is how often a short passage, judged alone, puts the "one" where
    the whole track does, rescaled so that guessing scores 0. A backbeat fools every
    passage the same way, so it is cut when attacks and changes name different beats.
    """
    waltz, common = (_bar_evidence(features, beats, meter) for meter in (3, 4))
    # Four is by far the likelier bar, so three has to be clearly better.
    is_waltz = _meter_fit(waltz[0] + waltz[1], 3) > 1.5 * max(
        0.02, _meter_fit(common[0] + common[1], 4)
    )
    meter, (attack, change) = (3, waltz) if is_waltz else (4, common)
    evidence = attack + change
    phase = int(np.argmax(_phase_means(evidence, meter)))
    span = 8 * meter
    if evidence.size < span:
        return meter, phase, 0.0
    starts = range(0, evidence.size - span + 1, span // 2)
    votes = [int(np.argmax(_phase_means(evidence[s : s + span], meter))) for s in starts]
    # Windows start a whole number of bars in, so phases are directly comparable.
    agree = float(np.mean([vote == phase for vote in votes]))
    confidence = max(0.0, (agree - 1.0 / meter) / (1.0 - 1.0 / meter))
    if np.argmax(_phase_means(attack, meter)) != np.argmax(_phase_means(change, meter)):
        confidence *= _DISPUTED_BAR
    return meter, phase, confidence
