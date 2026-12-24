"""P5.4: identical concurrent requests run the work once."""

from __future__ import annotations

import asyncio
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from framepilot_engine.singleflight import AsyncLeasedFlight, InFlight, LeasedWork, SingleFlight


def test_five_concurrent_identical_calls_compute_once() -> None:
    flight: SingleFlight[int] = SingleFlight()
    calls = 0
    started = threading.Barrier(5)

    def compute() -> int:
        nonlocal calls
        calls += 1
        time.sleep(0.05)
        return 42

    def caller() -> int:
        started.wait()
        return flight.join("silence:/a.wav:-30:0.5", compute)

    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(lambda _: caller(), range(5)))
    assert results == [42] * 5
    assert calls == 1
    assert flight.coalesced == 4
    assert flight.in_flight() == 0


def test_different_keys_do_not_coalesce_and_the_key_is_released_after() -> None:
    flight: SingleFlight[str] = SingleFlight()
    assert flight.join("a", lambda: "first") == "first"
    assert flight.join("a", lambda: "second") == "second"  # not memoised
    assert flight.join("b", lambda: "other") == "other"
    assert flight.coalesced == 0


def test_followers_see_the_leaders_exception() -> None:
    flight: SingleFlight[int] = SingleFlight()
    gate = threading.Event()

    def compute() -> int:
        gate.wait()
        raise ValueError("boom")

    with ThreadPoolExecutor(max_workers=2) as pool:
        leader = pool.submit(flight.join, "k", compute)
        time.sleep(0.02)
        follower = pool.submit(flight.join, "k", compute)
        time.sleep(0.02)
        gate.set()
        with pytest.raises(ValueError, match="boom"):
            leader.result()
        with pytest.raises(ValueError, match="boom"):
            follower.result()


def test_async_flavour_coalesces_awaiters() -> None:
    async def scenario() -> tuple[list[int | InFlight[int]], int]:
        flight: AsyncLeasedFlight[int] = AsyncLeasedFlight(lease_seconds=1.0)
        calls = 0

        async def compute(_work: LeasedWork[int]) -> int:
            nonlocal calls
            calls += 1
            await asyncio.sleep(0.02)
            return 7

        results = await asyncio.gather(*(flight.join("media:/x.mov", compute) for _ in range(5)))
        return list(results), calls

    results, calls = asyncio.run(scenario())
    assert results == [7] * 5
    assert calls == 1


def test_a_bounded_wait_reports_the_snapshot_and_a_later_call_collects() -> None:
    async def scenario() -> tuple[object, object, int]:
        flight: AsyncLeasedFlight[str] = AsyncLeasedFlight(lease_seconds=5.0)
        release = asyncio.Event()
        calls = 0

        async def compute(work: LeasedWork[str]) -> str:
            nonlocal calls
            calls += 1
            work.latest = "half"
            await release.wait()
            return "whole"

        first = await flight.join("k", compute, budget=0.02)
        release.set()
        await asyncio.sleep(0.02)  # it finishes while nobody is waiting
        return first, await flight.join("k", compute, budget=0.02), calls

    first, second, calls = asyncio.run(scenario())
    assert first == InFlight("half")
    assert second == "whole"
    assert calls == 1


def test_work_nobody_asks_for_is_told_to_stop_and_forgotten() -> None:
    async def scenario() -> tuple[bool, object, int]:
        flight: AsyncLeasedFlight[str] = AsyncLeasedFlight(lease_seconds=0.03)
        works: list[LeasedWork[str]] = []

        async def compute(work: LeasedWork[str]) -> str:
            works.append(work)
            while len(works) == 1 and not work.cancelled.is_set():
                await asyncio.sleep(0.005)
            return f"run {len(works)}"

        assert await flight.join("k", compute, budget=0.0) == InFlight(None)
        await asyncio.sleep(0.1)
        return works[0].cancelled.is_set(), await flight.join("k", compute), len(works)

    cancelled, answer, runs = asyncio.run(scenario())
    assert cancelled
    assert answer == "run 2"  # started again, never the abandoned run's answer
    assert runs == 2


def test_a_caller_still_waiting_keeps_the_work_alive() -> None:
    async def scenario() -> object:
        flight: AsyncLeasedFlight[str] = AsyncLeasedFlight(lease_seconds=0.02)

        async def compute(work: LeasedWork[str]) -> str:
            await asyncio.sleep(0.1)
            return "stopped" if work.cancelled.is_set() else "finished"

        waiting = asyncio.create_task(flight.join("k", compute))
        await flight.join("k", compute, budget=0.0)  # a poller that comes and goes
        return await waiting

    assert asyncio.run(scenario()) == "finished"


def test_a_caller_arriving_in_the_hand_off_window_still_joins() -> None:
    """The leader must signal completion before it releases the key.

    A caller landing between those two steps used to see an empty ``_flights``, become a
    second leader, and start a duplicate compute (issue #87).
    """
    flight: SingleFlight[int] = SingleFlight()
    calls = 0
    late_result: list[int] = []

    def compute() -> int:
        nonlocal calls
        calls += 1
        return 9

    def late_caller() -> None:
        late_result.append(flight.join("k", compute))

    def arm_the_window() -> int:
        # Drive a second caller through the exact instant between "leader done" and
        # "key released" by hooking the leader's own completion signal.
        pending = flight._flights["k"]
        real_set = pending.done.set

        def set_then_let_a_late_caller_in() -> None:
            real_set()
            late = threading.Thread(target=late_caller)
            late.start()
            late.join(timeout=1.0)
            assert not late.is_alive()

        pending.done.set = set_then_let_a_late_caller_in  # type: ignore[method-assign]
        return compute()

    assert flight.join("k", arm_the_window) == 9
    assert late_result == [9]
    assert calls == 1  # the late caller joined instead of computing again
    assert flight.coalesced == 1
    assert flight.in_flight() == 0
