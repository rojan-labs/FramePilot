"""``remove_filler_words``: which phrases are filler, what is cut (as filler-words.test.ts)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from framepilot_engine.ai_tools import ToolContext, ToolError, run_tool
from framepilot_engine.timeline.models import Project

FIXTURE = json.loads(
    (Path(__file__).parents[3] / "tests/fixtures/spoken-fillers.json").read_text(encoding="utf-8")
)
WORD_SECONDS = 0.3
PAUSE_SECONDS = 0.5


def _transcript(said: str) -> list[dict[str, Any]]:
    at = 0.0
    words = []
    for word in said.split(" "):
        if word == "(pause)":
            at += PAUSE_SECONDS
            continue
        words.append({"word": word, "start": at, "end": at + WORD_SECONDS, "assetId": "interview"})
        at += WORD_SECONDS
    return words


def _saying(
    transcript: list[dict[str, Any]], start: float = 0, source: float = 0, length: float = 20
) -> ToolContext:
    clip = {
        "id": "a",
        "assetId": "interview",
        "trackId": "v1",
        "start": start,
        "end": start + length,
        "sourceStart": source,
        "sourceEnd": source + length,
    }
    return ToolContext(
        project=Project.model_validate(
            {
                "id": "p",
                "name": "Interview",
                "fps": 30,
                "assets": [{"id": "interview", "path": "interview.mp4"}],
                "timeline": {"tracks": [{"id": "v1", "type": "video", "clips": [clip]}]},
                "transcript": transcript,
            }
        )
    )


def _interview() -> ToolContext:
    heard = [
        ("it's", 160.68, 160.86),
        ("kind", 160.86, 160.98),
        ("of", 160.98, 161.08),
        ("like", 161.08, 161.26),
        ("it", 161.26, 161.4),
        ("was", 161.4, 161.56),
        ("our,", 161.56, 161.76),
        ("you", 162.0, 162.1),
        ("know,", 162.1, 162.28),
        ("our", 162.42, 162.6),
        ("Super", 162.6, 162.9),
        ("Bowl", 162.9, 163.2),
    ]
    words = [{"word": w, "start": s, "end": e, "assetId": "interview"} for w, s, e in heard]
    return _saying(words, start=10, source=160, length=5)


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda case: str(case["said"])[:40])
def test_which_spoken_phrases_are_filler(case: dict[str, Any]) -> None:
    with pytest.raises(ToolError) as nothing:
        run_tool("remove_filler_words", {}, _saying(_transcript(case["said"])))
    named = re.findall(r"\d+(?:\.\d+)?s \"([^\"]+)\" \(", str(nothing.value))
    assert named == case["filler"]


def test_a_plain_call_cuts_no_spoken_filler_and_says_how_to() -> None:
    with pytest.raises(ToolError) as nothing:
        run_tool("remove_filler_words", {}, _interview())
    assert (
        "No hesitation sounds on the timeline (um, umm, uh, uhh, uhm, er, erm, ah, ahh, hmm, hm, "
        'mm, mhm), so nothing was cut. 2 spoken-filler phrases found: 10.86s "kind of" '
        '(it\'s [kind of] like it was); 12s "you know" (it was our, [you know,] our Super Bowl). '
        "To cut them, pass spokenFillers with the seconds of the ones that are only filler here, "
        'or "all".'
    ) in str(nothing.value)


def test_named_spoken_filler_is_cut_on_the_words_either_side() -> None:
    assert run_tool("remove_filler_words", {"spokenFillers": [12]}, _interview()).operations == [
        {"type": "ripple_delete", "trackId": "v1", "start": 359 / 30, "end": 370 / 30}
    ]
    every = run_tool("remove_filler_words", {"spokenFillers": "all"}, _interview()).operations
    assert every == [
        {"type": "ripple_delete", "trackId": "v1", "start": 359 / 30, "end": 370 / 30},
        {"type": "ripple_delete", "trackId": "v1", "start": 326 / 30, "end": 332 / 30},
    ]
    with pytest.raises(ToolError, match="no spoken filler at 14s"):
        run_tool("remove_filler_words", {"spokenFillers": [14]}, _interview())


def test_a_word_list_in_another_script_matches_only_its_words() -> None:
    context = _saying(_transcript("तो यह मतलब अच्छा है"))
    assert run_tool("remove_filler_words", {"words": ["मतलब"]}, context).operations == [
        {"type": "ripple_delete", "trackId": "v1", "start": 18 / 30, "end": 27 / 30}
    ]


def test_overlapping_breaths_never_cut_into_the_next_word() -> None:
    words = [("um", 1, 1.2), ("uh", 1.25, 1.5), ("we", 1.5, 1.8)]
    context = _saying(
        [{"word": w, "start": s, "end": e, "assetId": "interview"} for w, s, e in words]
    )
    assert run_tool("remove_filler_words", {}, context).operations == [
        {"type": "ripple_delete", "trackId": "v1", "start": 29 / 30, "end": 45 / 30}
    ]


def test_reads_the_sound_that_is_heard_and_cuts_the_picture_with_it() -> None:
    """A line's separated sound opens under the shot before; that shot's muted um is not heard."""
    fixture = json.loads(
        (
            Path(__file__).parents[3] / "tests/fixtures/sound-alone/filler-in-overhang.json"
        ).read_text(encoding="utf-8")
    )
    context = ToolContext(project=Project.model_validate(fixture["project"]))
    assert run_tool("remove_filler_words", {}, context).operations == fixture["cuts"]
