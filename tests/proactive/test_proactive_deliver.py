"""主动通知的投递函数（阶段 2 契约 6.5、7.3）：`src/proactive/deliver.py`。

钉这些行为：四种返回；上限为 6 时第 7 条 `deferred_limit` 且没有通知行；上限为 0 时一条
都不发；免打扰时段内不发；简报在工作时段外、不在免打扰时可以发；当天计数只数主动层自己的
通知、按设置时区的本地日、按行不按计次；不设 `payload.delivery`；标题截到 60 个字符。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

import pytest

from src.mail.sync_store import SyncStore
from src.notify.center import NotifyCenter
from src.proactive.deliver import count_sent, day_bounds_ms, deliver
from src.proactive.settings import sanitize_proactive_settings

DAY = "2027-01-18"  # 周一


def at(hhmm: str, day: str = DAY) -> int:
    return int(datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc).timestamp() * 1000)


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    return path


def _settings(**patch):
    return sanitize_proactive_settings({"timezone": "UTC", **patch})


def _send(db, settings, now, key, kind="direct", **kwargs):
    values = {
        "dedupe_key": key, "title": "「示例事项」来了新消息", "body": "",
        "link": {"type": "route", "to": "/today"}, "category": "action_required", "severity": "warn",
    }
    values.update(kwargs)
    return deliver(db, settings, kind, now_ms=now, **values)


def _rows(db) -> list[dict]:
    with sqlite3.connect(db) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM notification ORDER BY id")]


def test_sent_writes_one_row_without_a_delivery_override(db):
    assert _send(db, _settings(), at("10:00"), "k-1") == "sent"
    [row] = _rows(db)
    assert (row["source"], row["category"], row["severity"], row["dedupe_key"]) == (
        "proactive.direct", "action_required", "warn", "k-1"
    )
    payload = json.loads(row["payload_json"])
    assert payload == {"link": {"type": "route", "to": "/today"}, "proactive": {"kind": "direct"}}
    assert "delivery" not in payload


def test_paused_comes_first(db):
    assert _send(db, _settings(paused=True), at("10:00"), "k-1") == "paused"
    assert _send(db, _settings(paused=True), at("23:00"), "k-2") == "paused"
    assert _rows(db) == []


@pytest.mark.parametrize("when", [at("23:00"), at("07:59")])
def test_quiet_hours_defer_even_for_briefs(db, when):
    assert _send(db, _settings(), when, "k-1", kind="brief", allow_off_hours=True) == "deferred_zone"
    assert _rows(db) == []


@pytest.mark.parametrize("when", [at("08:30"), at("19:00"), at("12:00", "2027-01-16")])
def test_outside_work_hours_only_the_brief_goes_out(db, when):
    assert _send(db, _settings(), when, "k-1") == "deferred_zone"
    assert _send(db, _settings(), when, "k-2", kind="brief", allow_off_hours=True) == "sent"
    assert [r["source"] for r in _rows(db)] == ["proactive.brief"]


def test_the_seventh_is_deferred_with_a_limit_of_six(db):
    settings = _settings()
    results = [_send(db, settings, at("10:00") + i, f"k-{i}") for i in range(7)]
    assert results == ["sent"] * 6 + ["deferred_limit"]
    assert len(_rows(db)) == 6


def test_limit_zero_sends_nothing(db):
    settings = _settings(daily_notification_limit=0)
    assert _send(db, settings, at("10:00"), "k-1") == "deferred_limit"
    assert _send(db, settings, at("08:30"), "k-2", kind="brief", allow_off_hours=True) == "deferred_limit"
    assert _rows(db) == []


def test_only_proactive_rows_count_and_other_sources_are_untouched(db):
    center = NotifyCenter(str(db), clock_ms=lambda: at("09:30"))
    for index in range(3):
        center.publish(category="action_required", source="matter", title="虚构提醒", dedupe_key=f"m-{index}")
    settings = _settings(daily_notification_limit=1)
    assert _send(db, settings, at("10:00"), "k-1") == "sent"
    assert _send(db, settings, at("10:01"), "k-2") == "deferred_limit"


def test_count_is_by_local_day_and_rows_not_recurrences(db):
    la = sanitize_proactive_settings({"timezone": "America/Los_Angeles"})
    center = NotifyCenter(str(db), clock_ms=lambda: at("07:30"))  # 洛杉矶前一天 23:30
    center.publish(category="results", source="proactive.brief", title="t", dedupe_key="a")
    center = NotifyCenter(str(db), clock_ms=lambda: at("09:00"))  # 洛杉矶 01:00
    center.publish(category="results", source="proactive.check_in", title="t", dedupe_key="b")
    center.publish(category="results", source="proactive.check_in", title="t", dedupe_key="b")  # 计次
    start, end = day_bounds_ms(DAY, la)
    assert (start, end) == (at("08:00"), at("08:00", "2027-01-19"))
    assert count_sent(db, start, end) == 1


def test_title_is_cut_to_sixty_characters(db):
    _send(db, _settings(), at("10:00"), "k-1", title="长" * 80)
    assert _rows(db)[0]["title"] == "长" * 60
