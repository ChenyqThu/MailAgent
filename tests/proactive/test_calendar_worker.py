"""日程从扫描到任务完成的整条线：`ProactiveWorker` 的日程一段、自动开工、自动完成。

钉这些行为：
1. 最多五分钟扫一遍；暂停不扫；扫描失败不影响其他段；
2. 有把握的会前准备自动派给助手，不发「来了新消息」；同一场会议的准备和跟进互不挡；会议开始前
   没轮到分诊的不再分诊；
3. 邀请回过、冲突没了，任务自动标完成并写明原因；谨慎档、用户改过状态的、别的日程任务不动。
分诊用桩，测试数据全部虚构（example.test 域）。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

import pytest

from src.matters.intake import CalendarRef
from src.matters.service import Actor
from src.proactive import worker as worker_mod
from tests.proactive.test_proactive_worker import (  # noqa: F401 — env 是夹具
    _brief_already_done,
    _intake,
    _notifications,
    _rows,
    _settings,
    _tick,
    at,
    env,
)

pytestmark = pytest.mark.asyncio

USER = Actor(kind="user")
HOUR = 3600


@pytest.fixture
def ready(env, monkeypatch):  # noqa: F811
    from src.config import config

    monkeypatch.setattr(config, "calendar_caldav_sync_enabled", True)
    monkeypatch.setattr(config, "user_email", "me@example.test")
    _brief_already_done(env)
    return env


def _event(env, uid: str, start: str, *, hours=1, response="ACCEPTED", title=None) -> int:  # noqa: F811
    begin = at(start) / 1000
    people = [{"email": "me@example.test"}, {"email": "amy@example.test", "name": "Amy Chen"}]
    with sqlite3.connect(env.path) as conn:
        return int(
            conn.execute(
                "INSERT INTO calendar_event (ical_uid, sequence, calendar_name, summary, description, "
                "location, organizer, attendees_json, dtstart_utc, dtend_utc, is_all_day, rrule, "
                "exdates_json, rdates_json, status, response_status, url, ics_raw, source, "
                "last_synced_at, created_at, updated_at) VALUES (?,0,'日历',?,'','','',?,?,?,0,'','[]',"
                "'[]','CONFIRMED',?,'','','caldav',1,1,1)",
                (uid, title or f"虚构会议 {uid}", json.dumps(people), begin, begin + hours * HOUR, response),
            ).lastrowid
        )


def _set(env, event_id: int, column: str, value) -> None:  # noqa: F811
    with sqlite3.connect(env.path) as conn:
        conn.execute(f"UPDATE calendar_event SET {column}=? WHERE id=?", (value, event_id))


def _signals(env) -> dict[tuple[str, str], dict]:  # noqa: F811
    """``{(种类, 第一场的 uid): 信号行}``。"""
    out = {}
    for row in _rows(env, "SELECT * FROM matter_intake WHERE source_kind='calendar' ORDER BY id"):
        ref = CalendarRef.parse(row["source_ref"])
        out[ref.kind, ref.meetings[0][0]] = row
    return out


def _verdict(env, title: str, owner: str = "me") -> dict:  # noqa: F811
    return {
        "verdict": "suggest_task", "matter_public_id": env.p1["public_id"], "title": title,
        "owner_hint": owner, "confidence": 0.9,
    }


def _item(env, title: str) -> dict:  # noqa: F811
    [item] = _rows(env, "SELECT * FROM matter_item WHERE title=?", (title,))
    return item


# ── 1. 扫描的节奏 ───────────────────────────────────────────────────────────


async def test_the_calendar_is_scanned_at_most_every_five_minutes(ready):
    _event(ready, "a", "15:00")
    await _tick(ready, "09:01")
    _event(ready, "b", "17:00")
    await _tick(ready, "09:05")
    assert set(_signals(ready)) == {("prep", "a")}
    await _tick(ready, "09:06")
    assert set(_signals(ready)) == {("prep", "a"), ("prep", "b")}
    assert {row["state"] for row in _signals(ready).values()} <= {"queued", "done"}


async def test_nothing_is_scanned_while_paused(ready):
    _settings(ready, paused=True)
    _event(ready, "a", "15:00")
    await _tick(ready, "09:01")
    assert _signals(ready) == {}


async def test_a_failing_scan_leaves_the_other_steps_running(ready, monkeypatch):
    def broken(*_args):
        raise RuntimeError("boom")

    monkeypatch.setattr(worker_mod, "scan_calendar", broken)
    pending = _intake(ready, state="pending")
    await _tick(ready, "09:01")
    assert _rows(ready, "SELECT state FROM matter_intake WHERE id=?", (pending,))[0]["state"] == "done"


# ── 2. 分诊和开工 ───────────────────────────────────────────────────────────


async def test_preparation_is_handed_to_the_assistant_without_a_notification(ready):
    with sqlite3.connect(ready.path) as conn:
        conn.execute(
            "INSERT INTO matter_stakeholder (matter_id, person_key, display_name, email_normalized, tier, "
            "created_at, updated_at) VALUES (?,'amy','虚构干系人','amy@example.test','core',1,1)",
            (ready.p1["id"],),
        )
    _event(ready, "a", "15:00")
    await _tick(ready, "09:01")
    ready.client.verdicts[_signals(ready)["prep", "a"]["id"]] = _verdict(ready, "准备会议资料", "agent")
    await _tick(ready, "09:05")

    item = _item(ready, "准备会议资料")
    assert (item["owner_kind"], item["created_by_kind"]) == ("agent", "system")
    [dispatch] = _rows(ready, "SELECT state FROM matter_item_dispatch")
    assert dispatch["state"] == "queued"
    [resource] = _rows(
        ready, "SELECT kind, external_key, title FROM resource WHERE id=?", (item["source_resource_id"],)
    )
    assert resource == {"kind": "event", "external_key": "event:a", "title": "虚构会议 a"}
    assert _notifications(ready) == []


async def test_open_preparation_does_not_block_the_follow_up(ready):
    _event(ready, "a", "10:00")
    await _tick(ready, "09:01")
    ready.client.verdicts[_signals(ready)["prep", "a"]["id"]] = _verdict(ready, "准备会议资料")
    await _tick(ready, "09:05")
    await _tick(ready, "11:02")
    ready.client.verdicts[_signals(ready)["follow_up", "a"]["id"]] = _verdict(ready, "发会议纪要")
    await _tick(ready, "11:06")
    assert _item(ready, "准备会议资料")["status"] == "open"
    assert _item(ready, "发会议纪要")["status"] == "open"


async def test_a_meeting_that_began_before_triage_is_not_sent_to_the_model(ready):
    _event(ready, "a", "09:03")
    await _tick(ready, "09:01")
    await _tick(ready, "09:05")
    assert _signals(ready)["prep", "a"]["state"] == "expired"
    assert ready.client.calls == []


# ── 3. 自动完成 ─────────────────────────────────────────────────────────────


async def _started(env) -> dict[str, int]:  # noqa: F811
    """没回的邀请、撞上的两场会议、刚结束的会议各有一条助手自己加的任务。返回日程行的 id。"""
    events = {
        "invite": _event(env, "invite", "20:00", response="NEEDS-ACTION"),
        "left": _event(env, "left", "14:00"),
        "right": _event(env, "right", "14:30"),
        "past": _event(env, "past", "08:00", hours=0.5),
    }
    await _tick(env, "09:01")
    signals = _signals(env)
    env.client.verdicts.update({
        signals["invite", "invite"]["id"]: _verdict(env, "回应邀请"),
        signals["conflict", "left"]["id"]: _verdict(env, "处理时间冲突"),
        signals["follow_up", "past"]["id"]: _verdict(env, "跟进会议"),
    })
    await _tick(env, "09:05")
    return events


def _statuses(env) -> dict[str, str]:  # noqa: F811
    return {r["title"]: r["status"] for r in _rows(env, "SELECT title, status FROM matter_item")}


def _reasons(env) -> list[tuple]:  # noqa: F811
    rows = _rows(
        env,
        "SELECT actor_kind, source, json_extract(payload_json, '$.reason') AS reason FROM matter_event "
        "WHERE kind='item_updated' ORDER BY id",
    )
    return [(r["actor_kind"], r["source"], r["reason"]) for r in rows]


async def test_handled_calendar_tasks_are_finished_with_a_reason(ready):
    events = await _started(ready)
    await _tick(ready, "09:06")
    assert _statuses(ready) == {"回应邀请": "open", "处理时间冲突": "open", "跟进会议": "open"}

    _set(ready, events["invite"], "response_status", "TENTATIVE")
    await _tick(ready, "09:07")
    assert _statuses(ready) == {"回应邀请": "done", "处理时间冲突": "open", "跟进会议": "open"}
    _set(ready, events["right"], "response_status", "DECLINED")
    await _tick(ready, "09:08")
    assert _statuses(ready) == {"回应邀请": "done", "处理时间冲突": "done", "跟进会议": "open"}
    assert _reasons(ready) == [
        ("system", "assistant_auto", "invite_answered"),
        ("system", "assistant_auto", "conflict_gone"),
    ]


async def test_careful_mode_finishes_nothing(ready):
    events = await _started(ready)
    _settings(ready, autonomy="careful")
    _set(ready, events["invite"], "response_status", "ACCEPTED")
    await _tick(ready, "09:06")
    assert _statuses(ready)["回应邀请"] == "open"


async def test_nothing_is_finished_once_calendar_sync_is_off(ready, monkeypatch):
    from src.config import config

    events = await _started(ready)
    monkeypatch.setattr(config, "calendar_caldav_sync_enabled", False)
    _set(ready, events["invite"], "deleted_at", datetime.now(timezone.utc).timestamp())
    _set(ready, events["right"], "deleted_at", datetime.now(timezone.utc).timestamp())
    await _tick(ready, "09:06")
    assert set(_statuses(ready).values()) == {"open"}


async def test_a_task_the_user_reopened_stays_open(ready):
    events = await _started(ready)
    _set(ready, events["invite"], "response_status", "ACCEPTED")
    await _tick(ready, "09:06")
    item = _item(ready, "回应邀请")
    assert item["status"] == "done"
    ready.service.update_item(
        ready.p1["public_id"], item["id"], {"status": "open", "completed_at": None},
        expected_version=ready.service.get_matter(ready.p1["public_id"])["matter"]["version"],
        idempotency_key="undo", source="desktop_ui", actor=USER,
    )
    await _tick(ready, "09:07")
    assert _statuses(ready)["回应邀请"] == "open"


async def test_an_invite_task_merged_with_a_message_waits_for_the_user(ready):
    """同一条建议里还有一封邮件要处理，回了邀请不等于全办完。"""
    events = await _started(ready)
    [suggestion] = _rows(ready, "SELECT id FROM matter_suggestion WHERE title='回应邀请'")
    mail = _intake(ready, state="queued")
    with sqlite3.connect(ready.path) as conn:
        conn.execute(
            "UPDATE matter_intake SET state='done', verdict='suggest_task', verdict_by='model', "
            "suggestion_id=? WHERE id=?", (suggestion["id"], mail),
        )
    _set(ready, events["invite"], "response_status", "ACCEPTED")
    await _tick(ready, "09:06")
    assert _statuses(ready)["回应邀请"] == "open"
