"""Close the source decoders an export has read past, so a long edit does not hold one per cut.

WHY. Every video and sound reader is an ffmpeg process, and MoviePy keeps it until the clip is
closed, which for an export is the end of the render. Sixty one-second cuts of 1080p footage with
sound held 120 processes and 3 GB; the same edit at a few hundred cuts exhausted the machine.

A reader nothing has asked for in a while goes back to its unopened state. That is safe for any
timeline because an unopened reader is what the compiler built in the first place: if the clip is
read again, it opens as it did the first time. "A while" is counted in reads, not seconds: with
``n`` decoders open, a layer still playing is read at least once every ``n`` reads, however many
layers play together, so only a clip the playhead has left can go unread for longer.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Protocol
from weakref import WeakKeyDictionary

#: Unread for this many reads per open decoder, plus the floor below, is idle. Twice the ``n`` a
#: playing layer needs, so a clip read a little unevenly is not closed under the playhead.
_IDLE_READS_PER_OPEN = 2
_IDLE_READS_FLOOR = 32


class _Reader(Protocol):
    def release(self) -> None:
        """Stop the decoder and forget what it read, as if the reader had never been read."""


class IdleDecoders:
    """The open readers of one composition, by the read that last used each."""

    def __init__(self) -> None:
        self._last_read: WeakKeyDictionary[_Reader, int] = WeakKeyDictionary()
        self._reads = 0

    def used(self, reader: _Reader) -> None:
        """``reader`` is about to be read. A newly opened one closes those gone idle."""
        self._reads += 1
        opening = reader not in self._last_read
        self._last_read[reader] = self._reads
        if not opening:
            return
        allowed = _IDLE_READS_FLOOR + _IDLE_READS_PER_OPEN * len(self._last_read)
        for other, last in list(self._last_read.items()):
            if self._reads - last > allowed:
                del self._last_read[other]
                other.release()


_CURRENT: ContextVar[IdleDecoders | None] = ContextVar("idle_decoders", default=None)


@contextmanager
def close_idle_decoders() -> Iterator[None]:
    """Readers built inside this block share one :class:`IdleDecoders`.

    For a render that plays the timeline through (the export). A preview composition is read at
    scattered instants, where keeping a decoder open is what makes the next look fast.
    """
    token = _CURRENT.set(IdleDecoders())
    try:
        yield
    finally:
        _CURRENT.reset(token)


def current_idle_decoders() -> IdleDecoders | None:
    """The group a reader being built now belongs to, or ``None`` to stay open until closed."""
    return _CURRENT.get()


__all__ = ["IdleDecoders", "close_idle_decoders", "current_idle_decoders"]
