"""Leases keep the Mac and the phone's deployment from writing the same questions at once."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db import leases


def test_one_holder_at_a_time_until_released_or_lapsed(db):
    now = datetime.now(UTC)
    assert leases.acquire("items|py-loops|1", "mac", now)
    assert not leases.acquire("items|py-loops|1", "phone", now)
    assert leases.held_elsewhere("items|py-loops|1", holder="phone")
    leases.release("items|py-loops|1", ok=True, holder="mac", now=now)
    assert leases.acquire("items|py-loops|1", "phone", now)
    # A holder that died: its lease lapses.
    assert leases.acquire("items|py-loops|1", "mac", now + leases.TTL + timedelta(seconds=1))


def test_a_failing_job_backs_off(db):
    now = datetime.now(UTC)
    assert leases.acquire("k", "mac", now)
    leases.release("k", ok=False, holder="mac", now=now)
    assert not leases.acquire("k", "phone", now + timedelta(minutes=1))
    assert leases.acquire("k", "phone", now + timedelta(minutes=3))
    leases.release("k", ok=False, holder="phone", now=now + timedelta(minutes=3))
    assert not leases.acquire("k", "mac", now + timedelta(minutes=5))  # second failure: 4 minutes
    assert leases.acquire("k", "mac", now + timedelta(minutes=8))
    leases.release("k", ok=True, holder="mac", now=now + timedelta(minutes=8))
    assert leases.acquire("k", "phone", now + timedelta(minutes=8))  # success resets it


def test_a_leased_job_is_skipped_while_someone_else_runs_it(db):
    ran = []
    assert leases.acquire(leases.key_str(("items", "x")), "phone")
    leases.leased(("items", "x"), lambda: ran.append(1))()
    assert ran == []
    leases.release(leases.key_str(("items", "x")), ok=True, holder="phone")
    leases.leased(("items", "x"), lambda: ran.append(1))()
    assert ran == [1]
