"""Word times settled against the pauses in the sound (ADR 0219)."""

from __future__ import annotations

import random
from itertools import pairwise

import pytest

from framepilot_engine.audio.word_times import _constant_offset, settle_word_times
from framepilot_engine.timeline.models import TranscriptWord

Span = tuple[float, float]


def _speech(sentences: int, seed: int = 1) -> tuple[list[TranscriptWord], list[Span]]:
    """Sentences of four words with a pause of varying length after each."""
    rng = random.Random(seed)
    words: list[TranscriptWord] = []
    pauses: list[Span] = []
    at = 0.0
    for sentence in range(sentences):
        for word in range(4):
            length = round(rng.uniform(0.1, 0.4), 2)
            words.append(
                TranscriptWord(word=f"w{sentence}-{word}", start=at, end=round(at + length, 2))
            )
            at = round(at + length, 2)
        gap = round(rng.uniform(0.3, 1.2), 2)
        pauses.append((at, round(at + gap, 2)))
        at = round(at + gap, 2)
    return words, pauses


def _moved(words: list[TranscriptWord], by: float) -> list[TranscriptWord]:
    return [
        w.model_copy(update={"start": max(w.start + by, 0.0), "end": max(w.end + by, 0.05)})
        for w in words
    ]


def _word(start: float, end: float, word: str = "word") -> TranscriptWord:
    return TranscriptWord(word=word, start=start, end=end)


def _times(words: list[TranscriptWord]) -> list[Span]:
    return [(w.start, w.end) for w in words]


@pytest.mark.parametrize("offset", [-0.8, -0.3, 0.24, 0.6])
def test_a_transcript_that_is_early_or_late_throughout_is_put_back(offset: float) -> None:
    spoken, pauses = _speech(40)

    settled = settle_word_times(_moved(spoken, offset), pauses)

    assert [w.word for w in settled] == [w.word for w in spoken]
    # The first words may have run off the start of the recording; the rest are back in place.
    for heard, said in zip(settled[8:], spoken[8:], strict=True):
        assert heard.start == pytest.approx(said.start, abs=0.041)
        assert heard.end == pytest.approx(said.end, abs=0.041)


def test_no_word_starts_ends_or_runs_on_in_a_pause() -> None:
    spoken, pauses = _speech(30, seed=5)
    rng = random.Random(7)
    wrong = [
        w.model_copy(
            update={
                "start": max(w.start + rng.uniform(-0.3, 0.3), 0.0),
                "end": w.end + rng.uniform(0.3, 0.6),
            }
        )
        for w in spoken
    ]

    settled = settle_word_times(wrong, pauses)

    assert len(settled) == len(wrong)
    for word in settled:
        assert word.end > word.start
        assert all(word.end <= a + 1e-6 or word.start >= b - 1e-6 for a, b in pauses)
    assert all(a.end <= b.start + 1e-6 for a, b in pairwise(settled))


def test_two_or_three_pauses_do_not_move_a_whole_transcript() -> None:
    # A trailer with music under the speech has seven pauses in twelve minutes.
    settled = settle_word_times([_word(4.0, 4.4), _word(8.0, 8.4)], [(2.0, 3.0), (6.0, 7.0)])

    assert _times(settled) == [(4.0, 4.4), (8.0, 8.4)]


def test_halves_that_disagree_do_not_move_a_whole_transcript() -> None:
    spoken, pauses = _speech(40)
    # The words around every second pause are late, those around the others early.
    mixed: list[TranscriptWord] = []
    for index, word in enumerate(spoken):
        nearest_pause = (index + 2) // 4
        mixed += _moved([word], 0.24 if nearest_pause % 2 else -0.24)

    assert _constant_offset(_moved(spoken, 0.24), pauses) == pytest.approx(-0.24, abs=0.03)
    assert _constant_offset(mixed, pauses) == 0.0


def test_a_word_drawn_across_a_pause_stays_where_most_of_it_is() -> None:
    settled = settle_word_times([_word(0.4, 2.1, "over"), _word(2.2, 2.6)], [(1.0, 2.0)])

    assert _times(settled) == [(0.4, 1.0), (2.0, 2.6)]


def test_words_wholly_in_a_pause_get_room_beside_it_in_their_order() -> None:
    words = [_word(0.2, 0.9, "one"), _word(1.02, 1.1, "two"), _word(1.1, 1.2, "three")]

    settled = settle_word_times(words, [(1.0, 3.0)])

    assert [w.word for w in settled] == ["one", "two", "three"]
    assert _times(settled) == [(0.0, 0.88), (0.88, 0.94), (0.94, 1.0)]


def test_a_word_far_from_any_sound_is_left_alone() -> None:
    settled = settle_word_times([_word(0.2, 0.9), _word(10.0, 10.3, "quiet")], [(1.0, 30.0)])

    assert _times(settled)[1] == (10.0, 10.3)


def test_a_gap_too_long_to_be_an_error_is_not_filled() -> None:
    settled = settle_word_times([_word(2.0, 2.4), _word(3.0, 3.2)], [(0.5, 1.0), (5.0, 6.0)])

    assert _times(settled) == [(2.0, 2.4), (3.0, 3.2)]


def test_words_out_of_time_order_are_sorted_and_keep_what_they_carry() -> None:
    late = TranscriptWord(word="b", start=1.0, end=1.2, confidence=0.5, speaker="S1")

    settled = settle_word_times([late, _word(0.5, 0.8, "a")], [])

    assert [w.word for w in settled] == ["a", "b"]
    assert settled[1] == late


def test_moved_starts_stay_on_whispers_alignment_step() -> None:
    # `editor-core/src/transcript-timing.ts` reads starts off the step as estimated times.
    spoken, pauses = _speech(30)
    uneven = [(a + 0.007, b + 0.013) for a, b in pauses]
    aligned = [
        w.model_copy(update={"start": round(w.start / 0.02) * 0.02, "end": w.end}) for w in spoken
    ]

    settled = settle_word_times(aligned, uneven)

    off_step = [w for w in settled if round(w.start * 1000) % 20 != 0]
    assert len(off_step) <= len(settled) * 0.05


def test_an_empty_transcript_stays_empty() -> None:
    assert settle_word_times([], [(0.0, 1.0)]) == []
