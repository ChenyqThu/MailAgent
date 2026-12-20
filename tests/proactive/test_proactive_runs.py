"""`proactive_run` 的读写（阶段 2 契约 2.4、6.7、7.1）：`src/proactive/runs.py`。"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore
from src.proactive import runs

NOW = 1_800_000_000_000
DAY = "2027-01-15"


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    return path


def _rows(path) -> list[dict]:
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(row) for row in conn.execute("SELECT * FROM proactive_run ORDER BY id")]


def test_start_and_finish_a_triage_run(db):
    run_id = runs.start_run(db, kind="triage", local_day=DAY, now_ms=NOW, model="m-1", intake_count=3)
    assert runs.finish_run(
        db, run_id, status="ok", now_ms=NOW + 5, cost_usd=0.12, cost_source="gateway",
        input_tokens=10, output_tokens=20, cache_read_tokens=1, cache_write_tokens=2,
        output={"prompt_version": 1},
    )
    [row] = _rows(db)
    assert (row["kind"], row["status"], row["counts_toward_budget"], row["model"]) == (
        "triage", "ok", 1, "m-1"
    )
    assert (row["intake_count"], row["cost_usd"], row["cost_source"], row["finished_at"]) == (
        3, 0.12, "gateway", NOW + 5
    )
    assert row["output_json"] == '{"prompt_version":1}'
    # 收过尾的行不再被改
    assert not runs.finish_run(db, run_id, status="failed", now_ms=NOW + 9, error_code="E_X")


@pytest.mark.parametrize("kind", ["brief", "check_in", "direct", "quick_add"])
def test_only_triage_counts_toward_budget(db, kind):
    run_id = runs.start_run(db, kind=kind, local_day=DAY, now_ms=NOW)
    runs.finish_run(db, run_id, status="ok", now_ms=NOW, cost_usd=1.0, cost_source="catalog")
    assert _rows(db)[0]["counts_toward_budget"] == 0
    assert runs.spent_today_usd(db, DAY) == 0


def test_slot_key_is_claimed_once(db):
    first = runs.start_run(db, kind="brief", local_day=DAY, now_ms=NOW, slot_key=f"brief:{DAY}")
    second = runs.start_run(db, kind="brief", local_day=DAY, now_ms=NOW + 1, slot_key=f"brief:{DAY}")
    assert first is not None and second is None
    assert len(_rows(db)) == 1


def test_spent_today_sums_only_that_local_day(db):
    for day, cost in ((DAY, 0.4), (DAY, 0.35), ("2027-01-16", 5.0)):
        run_id = runs.start_run(db, kind="triage", local_day=day, now_ms=NOW)
        runs.finish_run(db, run_id, status="ok", now_ms=NOW, cost_usd=cost, cost_source="fallback")
    assert runs.spent_today_usd(db, DAY) == pytest.approx(0.75)
    assert runs.spent_today_usd(db, "2027-01-17") == 0


def test_blocked_is_written_once_per_day_and_kind(db):
    assert runs.record_blocked_once(db, kind="triage", local_day=DAY, reason="budget", now_ms=NOW)
    assert not runs.record_blocked_once(db, kind="triage", local_day=DAY, reason="budget", now_ms=NOW + 1)
    assert runs.record_blocked_once(db, kind="triage", local_day="2027-01-16", reason="budget", now_ms=NOW)
    rows = _rows(db)
    assert [(r["local_day"], r["status"], r["reason"]) for r in rows] == [
        (DAY, "blocked", "budget"),
        ("2027-01-16", "blocked", "budget"),
    ]
