"""行动项运行的费用账本 `src/agents/cost_ledger.py`（阶段 3 契约 3.6、8.5）。

钉这些行为：按任务号幂等、只吞任务号重复；本地日按设置时区（含跨午夜、设置为空时用系统
时区）；按本地日、按派发求和；清理只删 90 天前的；全仓只有账本文件写这张表。测试数据全部虚构。
"""

from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from src.agents import cost_ledger
from src.mail.sync_store import SyncStore
from src.proactive.settings import save_proactive_settings

ROOT = Path(__file__).resolve().parents[2]
DAY_MS = 24 * 60 * 60 * 1000


def utc_ms(stamp: str) -> int:
    return int(datetime.fromisoformat(stamp).replace(tzinfo=timezone.utc).timestamp() * 1000)


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    save_proactive_settings(path, {"timezone": "America/Los_Angeles"})
    return path


def _record(db, job_id, *, dispatch_id=1, cost=0.5, source="catalog", now_ms=None):
    return cost_ledger.record_job_cost(
        db, job_id=job_id, matter_id=1, dispatch_id=dispatch_id, model="claude-sonnet-5-5",
        cost_usd=cost, cost_source=source, now_ms=now_ms or utc_ms("2027-01-18T20:00:00"),
    )


def _rows(db) -> list:
    with sqlite3.connect(db) as conn:
        return conn.execute(
            "SELECT job_id, local_day, cost_usd, cost_source FROM agent_job_cost ORDER BY job_id"
        ).fetchall()


def test_record_is_idempotent_per_job_id(db):
    assert _record(db, 7, cost=1.25) is True
    # 重放（哪怕数不同）不重复记、不覆盖。
    assert _record(db, 7, cost=9.0, source="fallback_flat") is False
    assert _rows(db) == [(7, "2027-01-18", 1.25, "catalog")]


@pytest.mark.parametrize("cost,source", [(-0.01, "catalog"), (0.5, "gateway")])
def test_invalid_rows_raise_instead_of_being_swallowed_as_replays(db, cost, source):
    with pytest.raises(sqlite3.IntegrityError):
        _record(db, 8, cost=cost, source=source)
    assert _rows(db) == []


def test_local_day_follows_the_settings_timezone_across_midnight(db):
    # 洛杉矶冬令时 UTC-8：当地午夜是 UTC 08:00。
    _record(db, 1, now_ms=utc_ms("2027-01-19T07:59:00"))
    _record(db, 2, now_ms=utc_ms("2027-01-19T08:01:00"))
    assert [(job, day) for job, day, _, _ in _rows(db)] == [
        (1, "2027-01-18"),
        (2, "2027-01-19"),
    ]


def test_local_day_follows_a_changed_timezone_and_falls_back_to_the_system_zone(
    db, monkeypatch
):
    at = utc_ms("2027-01-18T17:00:00")  # 上海已是 1 月 19 日凌晨 1 点
    save_proactive_settings(db, {"timezone": "Asia/Shanghai"})
    _record(db, 1, now_ms=at)
    save_proactive_settings(db, {"timezone": None})
    monkeypatch.setattr("src.matters.triggers.local_timezone_name", lambda: "UTC")
    _record(db, 2, now_ms=at)
    assert [(job, day) for job, day, _, _ in _rows(db)] == [
        (1, "2027-01-19"),
        (2, "2027-01-18"),
    ]


def test_sums_by_local_day_and_by_dispatch(db):
    assert cost_ledger.spent_today_usd(db, "2027-01-18") == 0.0
    assert cost_ledger.dispatch_spent_usd(db, 1) == 0.0
    _record(db, 1, dispatch_id=1, cost=0.5, now_ms=utc_ms("2027-01-18T20:00:00"))
    _record(db, 2, dispatch_id=2, cost=1.25, now_ms=utc_ms("2027-01-18T21:00:00"))
    _record(db, 3, dispatch_id=1, cost=2.0, now_ms=utc_ms("2027-01-19T20:00:00"))
    _record(db, 4, dispatch_id=1, cost=0.0, source="unknown")
    assert cost_ledger.spent_today_usd(db, "2027-01-18") == 1.75
    assert cost_ledger.spent_today_usd(db, "2027-01-19") == 2.0
    # 派发跨天、跨轮累计。
    assert cost_ledger.dispatch_spent_usd(db, 1) == 2.5
    assert cost_ledger.dispatch_spent_usd(db, 2) == 1.25


def test_cleanup_deletes_only_rows_older_than_90_days(db):
    now = utc_ms("2027-04-30T12:00:00")
    _record(db, 1, now_ms=now - 90 * DAY_MS - 1)
    _record(db, 2, now_ms=now - 90 * DAY_MS)
    _record(db, 3, now_ms=now - DAY_MS)
    assert cost_ledger.cleanup(db, now) == 1
    assert [job for job, *_ in _rows(db)] == [2, 3]
    assert cost_ledger.cleanup(db, now) == 0


_WRITE_SQL = re.compile(
    r"\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)"
    r"\s+[\"`\[]?agent_job_cost\b",
    re.IGNORECASE,
)


def test_only_the_ledger_module_writes_agent_job_cost():
    """契约 3.6、3.11、13.1：这张表的唯一写者是 `src/agents/cost_ledger.py`。"""
    writers = sorted(
        str(path.relative_to(ROOT))
        for path in (ROOT / "src").rglob("*.py")
        if _WRITE_SQL.search(path.read_text(encoding="utf-8"))
    )
    assert writers == ["src/agents/cost_ledger.py"]
