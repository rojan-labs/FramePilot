"""Hearing what a cut left of the word beside it (ADR 0218).

The recogniser is faked as a listener with a known script: it hears the words of the recording
that are inside the sound it is given, so each case states only what was said and where.
"""

from __future__ import annotations

import wave
from collections.abc import Sequence
from pathlib import Path

import numpy as np
import pytest

from framepilot_engine.audio.asr import AsrTranscriptionError
from framepilot_engine.audio.listening import EdgeHearing, Samples, SpokenEdge, listen_at_edges
from framepilot_engine.timeline.models import TranscriptWord

RATE = 16_000
MEDIA = Path("talk.wav")

#: "you're human. Actually, thanks" with 0.2 s of quiet after "human.".
SAID = [("do", 9.0, 9.3), ("know", 9.3, 9.6), ("you're", 9.6, 10.0), ("human.", 10.1, 10.8)]
AFTER = [("Actually,", 11.0, 11.5), ("thanks", 11.5, 11.9)]


class _Room:
    """A recording, and someone who hears exactly the words that are whole in what is played."""

    def __init__(self, said: Sequence[tuple[str, float, float]]) -> None:
        self.said = said
        self.listens: list[int] = []
        self._offsets: dict[int, float] = {}
        # Each sample carries its own time, so the fake can tell which stretch it was handed.
        self.seconds = 20.0

    def decode(self, _media: Path, stretch: tuple[float, float]) -> Samples:
        first, last = (round(edge * RATE) for edge in stretch)
        times = np.arange(first, min(last, round(self.seconds * RATE))) / RATE
        loud = np.zeros(len(times), dtype=bool)
        for _word, start, end in self.said:
            loud |= (times >= start) & (times < end)
        # The low bits tag the time in 10 ms steps; speech is far above them.
        samples: Samples = (np.where(loud, 16_384, 0) + (times * 100).astype(int)).astype(np.int16)
        return samples

    def listen(self, paths: Sequence[Path]) -> list[list[TranscriptWord]]:
        self.listens.append(len(paths))
        return [self._hear(path) for path in paths]

    def _hear(self, path: Path) -> list[TranscriptWord]:
        with wave.open(str(path), "rb") as handle:
            samples = np.frombuffer(handle.readframes(handle.getnframes()), dtype=np.int16)
        tag = int(samples[0])
        opens = (tag - 16_384 if tag >= 16_384 else tag) / 100
        closes = opens + len(samples) / RATE
        return [
            TranscriptWord(word=word, start=start - opens, end=end - opens)
            for word, start, end in self.said
            if start >= opens - 0.02 and end <= closes + 0.02
        ]


def _hear(room: _Room, *edges: SpokenEdge) -> list[EdgeHearing]:
    return listen_at_edges(edges, listen=room.listen, decode=room.decode)


def test_a_word_the_cut_loses_is_named_with_where_it_really_ends() -> None:
    room = _Room([*SAID, *AFTER])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 10.3, ["human"]))

    assert hearing.heard == ["do", "know", "you're"]
    assert hearing.missing == ["human."]
    # In the quiet between "human." and "Actually,", so one trim finishes the sentence.
    assert hearing.whole_at is not None and 10.8 <= hearing.whole_at <= 11.0


def test_a_word_heard_whole_needs_no_second_listen() -> None:
    room = _Room([*SAID, *AFTER])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 10.85, ["human"]))

    assert hearing.missing == []
    assert hearing.whole_at is None
    # The second pass is handed nothing.
    assert room.listens == [1, 0]


def test_the_recogniser_spelling_the_word_differently_is_not_a_lost_word() -> None:
    room = _Room([("make", 9.0, 9.4), ("croutons", 9.4, 9.9)])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 10.0, ["crutons"]))

    assert hearing.missing == []


def test_a_word_nobody_said_is_not_claimed() -> None:
    # The transcript wrote "make those" where the recording says "make it".
    room = _Room([("people", 9.0, 9.5), ("make", 9.5, 9.8), ("it.", 9.8, 10.0), *AFTER])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 10.0, ["those"]))

    assert hearing.missing == []


def test_words_the_next_clip_goes_on_to_play_are_not_lost() -> None:
    room = _Room([*SAID, *AFTER])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 10.05, ["human"], beside=(10.05, 14.0)))

    assert hearing.missing == []


def test_the_first_word_of_a_clip_is_heard_the_same_way() -> None:
    room = _Room([*SAID, *AFTER])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "start", 10.5, ["human"]))

    assert hearing.heard == ["Actually,", "thanks"]
    assert hearing.missing == ["human."]
    assert hearing.whole_at is not None and 9.85 <= hearing.whole_at <= 10.1


def test_several_lost_words_read_in_the_order_they_were_said() -> None:
    room = _Room([*SAID, *AFTER])

    [end, start] = _hear(
        room,
        SpokenEdge(MEDIA, "end", 9.65, ["human"]),
        SpokenEdge(MEDIA, "start", 10.5, ["you're"]),
    )

    assert end.missing == ["you're", "human."]
    assert start.missing == ["you're", "human."]


def test_an_edge_at_the_very_start_of_the_recording_can_be_heard() -> None:
    room = _Room([("Hello", 0.0, 0.5), ("there", 0.5, 1.0)])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 0.55, ["there"]))

    assert hearing.heard == ["Hello"]
    assert hearing.missing == ["there"]


def test_nobody_waiting_for_the_answer_stops_the_listening() -> None:
    room = _Room(SAID)

    def stop() -> None:
        raise AsrTranscriptionError("stopped")

    with pytest.raises(AsrTranscriptionError, match="stopped"):
        listen_at_edges(
            [SpokenEdge(MEDIA, "end", 10.3, ["human"])],
            listen=room.listen,
            decode=room.decode,
            check_cancelled=stop,
        )
    assert room.listens == []


def test_the_same_word_said_earlier_is_not_the_one_at_the_edge() -> None:
    room = _Room(
        [("human,", 8.0, 8.5), ("I", 9.7, 9.8), ("am", 9.8, 10.0), ("human.", 10.1, 10.8), *AFTER]
    )

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 10.05, ["human"]))

    assert hearing.missing == ["human."]


def test_another_use_of_the_word_past_the_edge_is_not_the_lost_one() -> None:
    # The transcript opens the clip on "I agree"; before the edge somebody says "I, just because".
    said = [("I", 8.6, 8.8), ("just", 8.8, 9.2), ("because", 9.2, 9.8), ("we", 10.0, 10.4)]
    room = _Room([*said, ("agree", 10.4, 11.0)])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "start", 9.9, ["I", "agree", "with", "you"]))

    assert hearing.missing == []


def test_a_lost_phrase_is_recognised_through_a_different_spelling() -> None:
    said = [("make", 9.0, 9.4), ("croutons", 9.6, 10.3), ("at", 10.3, 10.5), ("least", 10.5, 11.0)]
    room = _Room(said)

    [hearing] = _hear(room, SpokenEdge(MEDIA, "end", 9.8, ["make", "crutons", "at", "least"]))

    assert hearing.missing == ["croutons", "at", "least"]


def test_a_phrase_said_twice_is_kept_when_the_clip_plays_it_the_second_time() -> None:
    # "just trying to keep everything, just trying to keep the plates spinning", opening late.
    once = [("just", 8.0, 8.4), ("trying", 8.4, 8.6), ("to", 8.6, 8.8), ("keep", 8.8, 9.0)]
    twice = [(word, start + 2.0, end + 2.0) for word, start, end in once]
    room = _Room([*once, ("everything,", 9.1, 9.8), *twice])

    [hearing] = _hear(room, SpokenEdge(MEDIA, "start", 9.0, ["just", "trying", "to", "keep"]))

    assert hearing.missing == []
