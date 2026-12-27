"""What the music map says about a track. All times are seconds from the start of the file."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

LevelWord = Literal["silent", "quiet", "medium", "full", "peak", "building", "falling"]


class _CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class MusicSection(_CamelModel):
    """One contiguous span of the arrangement."""

    start: float
    end: float
    level_db: float = Field(description="Loudness relative to the whole track.")
    level: LevelWord


class MusicHit(_CamelModel):
    """One of the track's strongest accents."""

    time: float
    strength: float = Field(ge=0.0, le=1.0, description="Relative to the strongest hit.")


class MusicMap(_CamelModel):
    """Everything an editor needs to cut picture to a track.

    ``tempo_bpm``, ``beats`` and ``downbeats`` are empty when the evidence is too weak: a
    grid nobody can hear is worse than none. One tempo is reported for the whole track, and
    slow music (below about 75 BPM) can read at double its felt tempo.
    """

    duration: float
    tempo_bpm: float | None = None
    tempo_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    beats: list[float] = []
    beats_per_bar: int | None = None
    downbeats: list[float] = Field(default=[], description="The beats that start a bar.")
    downbeat_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    sections: list[MusicSection] = []
    loudest_section: int | None = Field(default=None, description="Index into sections.")
    hits: list[MusicHit] = []
    final_hit: float | None = Field(default=None, description="Last clear accent.")
    music_end: float | None = Field(default=None, description="When the last sound has died away.")
