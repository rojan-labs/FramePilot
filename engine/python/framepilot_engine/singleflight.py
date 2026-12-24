"""In-flight request coalescing (plan/system-mission P5.4).

Five identical analysis requests arriving together — the sidebar, the agent, a retry and
two panels asking for the same waveform — used to spawn five ffmpeg pipelines that all
produced the same answer. Everything here is keyed on the request's *inputs* (route, media
path, parameters); callers that ask the same question while the first answer is still
being computed wait for that answer instead of starting their own.

Two flavours share one contract, ``join(key, compute)``:

* :class:`SingleFlight` — for sync route bodies that run on Starlette's threadpool. The
  first caller runs ``compute`` on its own thread; later callers block on the leader's
  :class:`threading.Event` and receive the same result (or the same exception).
* :class:`AsyncLeasedFlight` — for ``async def`` routes whose work can outlast a request.
  Callers wait on one :class:`asyncio.Task` without holding a threadpool slot, each for as
  long as it chooses; a caller whose budget ends gets the latest snapshot and asks again.
  Work nobody has asked for within the lease is told to stop.

Results are NOT cached: the first call after the work ends collects the answer, the key is
released and the next caller computes afresh. Coalescing is about concurrent duplicates, not
memoisation — the per-endpoint caches (asset media, footage map) own the persistent case.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any, Generic, TypeVar

T = TypeVar("T")


@dataclass
class _Flight(Generic[T]):
    done: threading.Event = field(default_factory=threading.Event)
    result: T | None = None
    error: BaseException | None = None
    followers: int = 0


class SingleFlight(Generic[T]):
    """Thread-safe coalescing for synchronous work."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._flights: dict[str, _Flight[T]] = {}
        self.coalesced = 0
        """How many callers received a leader's answer instead of computing their own."""

    def in_flight(self) -> int:
        with self._lock:
            return len(self._flights)

    def join(self, key: str, compute: Callable[[], T]) -> T:
        with self._lock:
            flight = self._flights.get(key)
            if flight is not None:
                flight.followers += 1
                self.coalesced += 1
                leader = False
            else:
                flight = _Flight()
                self._flights[key] = flight
                leader = True
        if not leader:
            flight.done.wait()
            if flight.error is not None:
                raise flight.error
            return flight.result  # type: ignore[return-value]
        try:
            flight.result = compute()
            return flight.result
        except BaseException as exc:
            flight.error = exc
            raise
        finally:
            # Signal completion *before* releasing the key: a caller that arrives between
            # the pop and the set would otherwise see no in-flight flight, become a second
            # leader, and start a duplicate compute — the very thing this class prevents.
            flight.done.set()
            with self._lock:
                self._flights.pop(key, None)


class LeasedWork(Generic[T]):
    """What a running unit of work shares with the calls that wait on it."""

    def __init__(self) -> None:
        self.cancelled = threading.Event()
        """Set once nobody wants the answer; the work should stop at its next chance."""
        self.latest: T | None = None
        """The newest partial answer. The work replaces it, and never mutates it."""


@dataclass(frozen=True)
class InFlight(Generic[T]):
    """The answer of a :meth:`AsyncLeasedFlight.join` whose budget ended first."""

    latest: T | None


@dataclass
class _LeasedUnit(Generic[T]):
    task: asyncio.Task[T]
    work: LeasedWork[T]
    waiting: int = 0
    lease: asyncio.TimerHandle | None = None


class AsyncLeasedFlight(Generic[T]):
    """Coalescing for ``async`` work on one event loop, which may outlive the calls for it.

    WHY a lease and not a cancel call: the caller that stops asking may have crashed,
    reloaded or closed its project, and none of those send anything. Asking again IS the
    interest, so silence for ``lease_seconds`` is the cancellation.

    :param lease_seconds: How long unattended work (running, or finished and uncollected)
        is kept.
    """

    def __init__(self, lease_seconds: float) -> None:
        self._lease_seconds = lease_seconds
        self._units: dict[str, _LeasedUnit[T]] = {}

    async def join(
        self,
        key: str,
        compute: Callable[[LeasedWork[T]], Coroutine[Any, Any, T]],
        *,
        budget: float | None = None,
    ) -> T | InFlight[T]:
        """Start ``compute`` under ``key``, or join the unit already running, and wait.

        :param key: Identifies the work; equal keys share one unit.
        :param compute: The work. Ignored when a unit for ``key`` is in flight.
        :param budget: Seconds this call may wait; ``None`` waits until the work ends.
        :returns: The result, or :class:`InFlight` when the budget ended first.
        :raises BaseException: Whatever ``compute`` raised, to every call waiting for it.
        """
        unit = self._units.get(key)
        while unit is not None and unit.work.cancelled.is_set():
            # Let the abandoned run leave before starting again: both write the same files.
            await asyncio.wait({unit.task})
            self._forget(key, unit)
            unit = self._units.get(key)
        if unit is None:
            work: LeasedWork[T] = LeasedWork()
            unit = _LeasedUnit(asyncio.create_task(compute(work)), work)
            self._units[key] = unit
        unit.waiting += 1
        if unit.lease is not None:
            unit.lease.cancel()
            unit.lease = None
        try:
            await asyncio.wait({unit.task}, timeout=budget)
        finally:
            unit.waiting -= 1
            if unit.waiting == 0:
                unit.lease = asyncio.get_running_loop().call_later(
                    self._lease_seconds, self._abandon, key, unit
                )
        if not unit.task.done():
            return InFlight(unit.work.latest)
        self._forget(key, unit)
        return unit.task.result()

    def close(self) -> None:
        """Tell all running work to stop; the process is shutting down."""
        for key, unit in list(self._units.items()):
            self._abandon(key, unit)

    def _abandon(self, key: str, unit: _LeasedUnit[T]) -> None:
        unit.work.cancelled.set()

        def leave(task: asyncio.Task[T]) -> None:
            if not task.cancelled():
                task.exception()  # nobody is left to collect it, and asyncio would complain
            self._forget(key, unit)

        unit.task.add_done_callback(leave)

    def _forget(self, key: str, unit: _LeasedUnit[T]) -> None:
        if unit.lease is not None:
            unit.lease.cancel()
            unit.lease = None
        if self._units.get(key) is unit:
            del self._units[key]
