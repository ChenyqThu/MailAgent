"""今日页开头和「已替你做的」：`src/proactive/activity.py`。

钉这些行为：
1. 从上一个工作日的下班时刻数起，按设置时区；邮件按封，Teams 按会话，两类结论不重叠；
2. 四种没有先问就做的事各自的样子，用户撤销过、改过状态、自己做的都不列；
3. 同一条任务一天只列最后一件；日界按设置时区；
4. 聊天库不在或读不了时只少智能体那一类，留一条日志；
5. 查询条数不随任务数增加。
全程临时库，数据虚构。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from loguru import logger

from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import Actor
from src.matters.suggestions import MatterSuggestionService
from src.proactive.activity import build_activity
from src.proactive.clock import previous_work_end_at
from src.proactive.settings import load_proactive_settings, save_proactive_settings

ZONE = ZoneInfo("America/Los_Angeles")
USER = Actor(kind="user")
HOUR = 60 * 60 * 1000


def at(text: str) -> int:
    """设置时区的墙钟时刻。2027-01-18 是周一。"""
    return int(datetime.fromisoformat(text).replace(tzinfo=ZONE).timestamp() * 1000)


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "activity.db"
    SyncStore(str(path))
    save_proactive_settings(path, {"timezone": "America/Los_Angeles"})
    clock = SimpleNamespace(now=at("2027-01-19T10:00"))
    repository = MatterRepository(path)
    out = SimpleNamespace(
        path=path,
        chat=tmp_path / "chat.db",
        clock=clock,
        service=MatterSuggestionService(repository, clock_ms=lambda: clock.now),
        runs=MatterRunService(repository, clock_ms=lambda: clock.now),
        seq=iter(range(1, 100_000)),
    )
    created = out.service.create_matter({"title": "年会筹备"}, idempotency_key="m", source="desktop_ui")
    out.pid = str(created["matter"]["public_id"])
    _chat_db(out.chat)
    return out


def _activity(env) -> dict:
    return build_activity(env.path, env.chat, load_proactive_settings(env.path), now_ms=env.clock.now)


def _done(env) -> list[dict]:
    return _activity(env)["done"]


def _kinds(env) -> list[str]:
    return [entry["kind"] for entry in _done(env)]


def _mutation(env, **extra) -> dict:
    version = int(env.service.get_matter(env.pid)["matter"]["version"])
    return {
        "idempotency_key": f"k-{next(env.seq)}", "source": "desktop_ui",
        "expected_version": version, **extra,
    }


def _add(env, title: str = "回复供应商") -> tuple[int, int]:
    """助手自己加进清单，返回 (任务, 建议)。"""
    created = env.service.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind="email", dedupe_key=f"s-{next(env.seq)}",
        title=title, matter_public_id=env.pid,
    )
    sid = int(created["suggestion"]["id"])
    return int(env.service.auto_start_suggestion(sid, owner="me")["item"]["id"]), sid


def _own(env, title: str = "自己加的") -> int:
    data = {"kind": "action", "title": title}
    return int(env.service.create_item(env.pid, data, **_mutation(env))["item"]["id"])


def _finish(env, item_id: int, *, reason="replied_email", key: str | None = None) -> None:
    """`auto_done.finish_handled_items` 的写法。"""
    env.service.update_item(
        env.pid, item_id, {"status": "done", "completed_at": env.clock.now},
        **_mutation(
            env, idempotency_key=key or f"item_replied:{item_id}", source="assistant_auto",
            actor=Actor(kind="system"), reason=reason,
        ),
    )


def _deliver(env, item_id: int, after: str | None = "done") -> int:
    dispatch = env.runs.dispatch_item(
        env.pid, item_id, idempotency_key=f"k-{next(env.seq)}", source="desktop_ui"
    )["dispatch"]
    assert env.runs.mark_dispatch_started(int(dispatch["id"]), async_job_id=next(env.seq)) == "started"
    changes = [] if after is None else [
        {"id": "c1", "kind": "action", "target": {"entity": "item", "id": item_id}, "after": after}
    ]
    result = env.runs.report_item_dispatch(
        env.pid, int(dispatch["id"]), {"summary": "办好了。", "changes": changes}
    )
    assert result["accepted"] is True
    return int(result["update_id"])


def _status(env, item_id: int, status: str) -> None:
    env.service.update_item(env.pid, item_id, {"status": status}, **_mutation(env))


def _sql(path, sql: str, *args) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute(sql, args)


# ── 1. 看过多少 ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        ("2027-01-19T10:00", "2027-01-18T18:00"),
        ("2027-01-18T09:00", "2027-01-15T18:00"),  # 周一回到周五
        ("2027-01-17T09:00", "2027-01-15T18:00"),
        ("2027-01-19T23:30", "2027-01-18T18:00"),  # 今天已经下班，仍从昨天数
        ("2027-03-15T09:00", "2027-03-12T18:00"),  # 周末换夏令时
    ],
)
def test_counts_start_at_the_end_of_the_previous_work_day(env, now, expected):
    env.clock.now = at(now)
    assert _activity(env)["since_ms"] == at(expected)


def test_the_previous_work_day_follows_the_settings(env):
    settings = load_proactive_settings(env.path)
    now = at("2027-01-18T09:00")
    custom = {**settings, "work_days": [3], "work_end": "17:30"}
    assert previous_work_end_at(now, custom) == at("2027-01-13T17:30")
    assert previous_work_end_at(at("2027-01-20T09:00"), custom) == at("2027-01-13T17:30")
    assert previous_work_end_at(now, {**settings, "work_days": []}) == at("2027-01-17T18:00")
    # 同一时刻在上海已经是周二。
    shanghai = {**settings, "timezone": "Asia/Shanghai"}
    monday_end = datetime(2027, 1, 18, 18, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000
    assert previous_work_end_at(now, shanghai) == monday_end


def _signal(env, source: str, ref: str, verdict: str | None, *, decided="2027-01-19T08:00", **extra):
    row = {
        "source_kind": source, "source_ref": ref, "dedupe_key": f"{source}:{ref}",
        "occurred_at": 1, "facts_json": "{}", "state": "done" if verdict else "queued",
        "verdict": verdict, "verdict_by": "model" if verdict else None,
        "created_at": 1, "updated_at": 1, "decided_at": at(decided) if verdict else None, **extra,
    }
    _sql(
        env.path,
        f"INSERT INTO matter_intake ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
        *row.values(),
    )


def test_looked_counts_mails_and_teams_conversations(env):
    _, sid = _add(env)
    _signal(env, "email", "1", "suggest_task", suggestion_id=sid)
    _signal(env, "email", "2", "attach")
    _signal(env, "email", "3", "ignore")
    _signal(env, "email", "4", "attach", downgrade_code="backlog_capped")  # 归了但没挂上
    _signal(env, "email", "5", "suggest_task", downgrade_code="backlog_capped")  # 没建出建议
    _signal(env, "email", "6", None)  # 还没看
    _signal(env, "email", "7", "ignore", decided="2027-01-18T17:59")  # 下班前看的
    for ref, state in (("8", "failed"), ("9", "expired")):  # 没有结论就收场了
        _signal(env, "email", ref, None, state=state, decided_at=at("2027-01-19T08:00"))
    # 同一个会话三条消息：算一个，有变成任务的就不再算归进事项。
    _signal(env, "teams", "acc|conv|a|100", "suggest_task", suggestion_id=sid)
    _signal(env, "teams", "acc|conv|a|101", "attach")
    _signal(env, "teams", "acc|conv|a|102", "ignore")
    _signal(env, "teams", "acc|conv|b|100", "attach")
    _signal(env, "calendar", "9", "suggest_task", suggestion_id=sid)
    assert _activity(env)["looked"] == {
        "email": {"seen": 5, "tasks": 1, "attached": 1},
        "teams": {"seen": 2, "tasks": 1, "attached": 1},
    }


def test_nothing_yet(env):
    none = {"seen": 0, "tasks": 0, "attached": 0}
    assert _activity(env) == {
        "since_ms": at("2027-01-18T18:00"), "looked": {"email": none, "teams": none}, "done": [],
    }


# ── 2. 四种事 ───────────────────────────────────────────────────────────────


def test_an_added_task_can_be_undone_through_its_suggestion(env):
    item_id, sid = _add(env)
    assert _done(env) == [{
        "key": f"task_added:{item_id}", "kind": "task_added", "at_ms": env.clock.now,
        "title": "回复供应商", "matter_public_id": env.pid, "matter_title": "年会筹备",
        "matter_builtin": None, "item_id": item_id,
        "undo": {"type": "suggestion", "suggestion_id": sid},
        "reason": None, "agent_id": None, "agent_name": None, "tool_name": None, "count": None,
    }]
    env.service.undo_suggestion(sid, actor=USER)
    assert _done(env) == []


@pytest.mark.parametrize("status", ["done", "canceled", "waiting"])
def test_an_added_task_is_gone_once_the_user_sets_its_status(env, status):
    item_id, _ = _add(env)
    env.clock.now += HOUR
    _status(env, item_id, status)
    assert _done(env) == []


def test_renaming_an_added_task_keeps_it_listed(env):
    item_id, _ = _add(env)
    env.service.update_item(env.pid, item_id, {"title": "回复供应商报价"}, **_mutation(env))
    assert [entry["title"] for entry in _done(env)] == ["回复供应商报价"]


def test_tasks_the_user_started_or_wrote_are_not_listed(env):
    created = env.service.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind="email", dedupe_key="by-hand",
        title="点了开始", matter_public_id=env.pid,
    )
    env.service.start_suggestion(int(created["suggestion"]["id"]), owner="me", actor=USER)
    _own(env)
    assert _done(env) == []


def test_a_finished_task_says_why_and_can_be_reopened(env):
    item_id = _own(env)
    _finish(env, item_id, reason="replied_teams")
    [entry] = _done(env)
    assert (entry["key"], entry["kind"], entry["reason"]) == (
        f"task_finished:{item_id}", "task_finished", "replied_teams",
    )
    assert entry["undo"] == {"type": "reopen", "item_id": item_id}
    _status(env, item_id, "open")
    assert _done(env) == []
    # 重新打开后用户自己做完：是用户做的。
    _status(env, item_id, "done")
    assert _done(env) == []


def test_a_finished_task_the_assistant_picked_up_again_is_not_listed(env):
    item_id = _own(env)
    _finish(env, item_id)
    env.service.update_item(
        env.pid, item_id, {"status": "in_progress"}, **_mutation(env, actor=Actor(kind="agent"))
    )
    assert _done(env) == []


def test_a_task_finished_by_the_users_own_send_is_not_listed(env):
    """用户点「发送」之后的收尾用同一个幂等键，不算没有先问。"""
    item_id = _own(env)
    _sql(
        env.path,
        "INSERT INTO matter_item_draft (matter_id, item_id, channel, source_ref, body, state, "
        "created_at, updated_at) SELECT matter_id, id, 'email', '1', '好的', 'sent', 1, 1 "
        "FROM matter_item WHERE id=?",
        item_id,
    )
    _finish(env, item_id)
    assert _done(env) == []


def test_a_delivery_the_assistant_accepted_can_be_taken_back(env):
    item_id = _own(env)
    update_id = _deliver(env, item_id)
    [entry] = _done(env)
    assert (entry["key"], entry["kind"]) == (f"task_delivered:{item_id}", "task_delivered")
    assert entry["title"] == "自己加的"
    assert entry["undo"] == {"type": "update", "matter_public_id": env.pid, "update_id": update_id}


def test_a_delivery_is_gone_once_the_user_sets_the_status(env):
    item_id = _own(env)
    _deliver(env, item_id)
    _status(env, item_id, "open")
    assert _done(env) == []


def test_a_report_can_be_taken_back_while_it_is_what_the_matter_shows(env):
    """只有总结的交付写的是事项近况；被后一份换掉之后，前一份就没有可撤的了。"""
    first, second = _own(env, "先交的"), _own(env, "后交的")
    _deliver(env, first, after=None)
    env.clock.now += HOUR
    update_id = _deliver(env, second, after=None)
    assert [(entry["item_id"], entry["undo"]) for entry in _done(env)] == [
        (second, {"type": "update", "matter_public_id": env.pid, "update_id": update_id}),
        (first, None),
    ]


def test_a_delivery_taken_back_is_not_listed(env):
    item_id, sid = _add(env)
    env.clock.now += HOUR
    update_id = _deliver(env, item_id)
    env.runs.undo_auto_accepted(env.pid, update_id, idempotency_key="undo", source="desktop_ui")
    # 任务本身还是助手加的，这件事仍然算数。
    [entry] = _done(env)
    assert (entry["kind"], entry["undo"]) == (
        "task_added", {"type": "suggestion", "suggestion_id": sid},
    )


@pytest.mark.parametrize("state", ["ready", "sending", "sent", "dropped", "stale"])
def test_a_delivery_that_wrote_a_reply_is_not_listed(env, state):
    item_id, other = _own(env), _own(env, "没写回信的")
    _deliver(env, item_id, after=None)
    _deliver(env, other, after=None)
    _sql(
        env.path,
        "INSERT INTO matter_item_draft (matter_id, item_id, dispatch_id, channel, source_ref, body, "
        "state, created_at, updated_at) SELECT matter_id, item_id, id, 'email', 'email:1', '好的', "
        "?, 1, 1 FROM matter_item_dispatch WHERE item_id=?",
        state, item_id,
    )
    assert [entry["item_id"] for entry in _done(env)] == [other]


def test_a_delivery_the_user_accepted_is_not_listed(env):
    save_proactive_settings(env.path, {"autonomy": "careful"})
    item_id = _own(env)
    dispatch = env.runs.dispatch_item(
        env.pid, item_id, idempotency_key="d", source="desktop_ui"
    )["dispatch"]
    env.runs.mark_dispatch_started(int(dispatch["id"]), async_job_id=1)
    result = env.runs.report_item_dispatch(
        env.pid, int(dispatch["id"]), {"summary": "办好了。", "changes": []}
    )
    env.runs.accept_update(env.pid, int(result["update_id"]), **_mutation(env))
    assert _done(env) == []


@pytest.mark.parametrize("make", [_add, _own])
def test_deleted_tasks_and_matters_are_not_listed(env, make):
    made = make(env)
    item_id = made[0] if isinstance(made, tuple) else made
    if make is _own:
        _finish(env, item_id)
    assert len(_done(env)) == 1
    _sql(env.path, "UPDATE matter SET deleted_at=1")
    assert _done(env) == []
    _sql(env.path, "UPDATE matter SET deleted_at=NULL")
    env.service.delete_item(env.pid, item_id, **_mutation(env))
    assert _done(env) == []


# ── 3. 去重、日界、次序 ──────────────────────────────────────────────────────


@pytest.mark.parametrize(("then", "kind"), [(_finish, "task_finished"), (_deliver, "task_delivered")])
def test_a_task_added_and_done_the_same_day_is_listed_once(env, then, kind):
    item_id, _ = _add(env)
    env.clock.now += HOUR
    then(env, item_id)
    assert [(e["kind"], e["item_id"], e["at_ms"]) for e in _done(env)] == [(kind, item_id, env.clock.now)]


def test_the_last_of_two_endings_wins(env):
    item_id = _own(env)
    _deliver(env, item_id, after="in_progress")
    env.clock.now += HOUR
    _finish(env, item_id)
    assert _kinds(env) == ["task_finished"]


def test_only_today_in_the_settings_timezone_newest_first(env):
    # 洛杉矶 1 月 18 日 23:59 是 UTC 的 19 日。
    env.clock.now = at("2027-01-18T23:59")
    old, _ = _add(env, "昨天加的")
    env.clock.now = at("2027-01-19T00:00")
    first, _ = _add(env, "零点加的")
    env.clock.now = at("2027-01-19T10:00")
    second, _ = _add(env, "上午加的")
    assert [entry["item_id"] for entry in _done(env)] == [second, first]
    # 昨天加、今天做完：今天只有做完这一件。
    _finish(env, old)
    assert [(e["kind"], e["item_id"]) for e in _done(env)][:2] == [
        ("task_added", second), ("task_finished", old),
    ]


# ── 4. 智能体的写操作 ────────────────────────────────────────────────────────


def _chat_db(path) -> None:
    with sqlite3.connect(path) as conn:
        conn.executescript(
            """
            CREATE TABLE ai_chat_sessions (
              id INTEGER PRIMARY KEY, agent_id TEXT, trigger_kind TEXT, updated_at INTEGER NOT NULL);
            CREATE TABLE ai_chat_messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL);
            CREATE TABLE chat_tool_call (
              id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL, tool_name TEXT NOT NULL,
              output_json TEXT, status TEXT NOT NULL, approval_status TEXT, created_at INTEGER NOT NULL);
            """
        )


def _write(
    env, agent="mail_agent", tool="email_flag", *, when="2027-01-19T09:00", status="ok",
    approval="auto_autonomy", output: object = None, trigger="schedule", session_at=None,
) -> None:
    ms = at(when)
    with sqlite3.connect(env.chat) as conn:
        session_id = conn.execute(
            "INSERT INTO ai_chat_sessions (agent_id, trigger_kind, updated_at) VALUES (?, ?, ?)",
            (agent, trigger, at(session_at) if session_at else ms),
        ).lastrowid
        message_id = conn.execute(
            "INSERT INTO ai_chat_messages (session_id) VALUES (?)", (session_id,)
        ).lastrowid
        conn.execute(
            "INSERT INTO chat_tool_call (message_id, tool_name, output_json, status, approval_status, "
            "created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (message_id, tool, None if output is None else json.dumps(output), status, approval, ms),
        )


def _agent(env, agent_id: str, title: str) -> None:
    _sql(
        env.path,
        "INSERT INTO report_agent (id, type, title, enabled) VALUES (?, 'custom', ?, 1)",
        agent_id, title,
    )


def test_agent_writes_are_merged_per_agent_and_tool(env):
    _agent(env, "mail_agent", "邮件管家")
    _write(env, when="2027-01-19T08:00", output={"ok": True})
    _write(env, when="2027-01-19T09:30")
    _write(env, tool="email_archive")
    _write(env, agent="deleted_agent")
    entries = _done(env)
    assert [(e["agent_id"], e["agent_name"], e["tool_name"], e["count"], e["at_ms"]) for e in entries] == [
        ("mail_agent", "邮件管家", "email_flag", 2, at("2027-01-19T09:30")),
        ("deleted_agent", None, "email_flag", 1, at("2027-01-19T09:00")),
        ("mail_agent", "邮件管家", "email_archive", 1, at("2027-01-19T09:00")),
    ]
    assert {e["kind"] for e in entries} == {"agent_write"}
    assert {e["key"] for e in entries} == {
        "agent_write:mail_agent:email_flag", "agent_write:mail_agent:email_archive",
        "agent_write:deleted_agent:email_flag",
    }
    assert all(e["undo"] is None and e["title"] is None and e["item_id"] is None for e in entries)


@pytest.mark.parametrize(
    "case",
    [
        {"status": "error"},
        {"output": {"ok": False, "not_found": [1]}},
        {"approval": "approved"},
        {"approval": "auto_whitelist"},
        {"when": "2027-01-18T23:59"},
        {"trigger": "matter_item_run"},
        {"trigger": "matter_followup"},
    ],
)
def test_other_tool_calls_are_not_agent_writes(env, case):
    _write(env, **case)
    assert _done(env) == []


def test_a_run_resumed_after_approval_still_counts(env):
    _write(env, session_at="2027-01-17T09:00")
    assert _kinds(env) == ["agent_write"]


@pytest.mark.parametrize("broken", ["missing", "no_tables"])
def test_without_the_chat_db_only_agent_writes_are_missing(env, broken):
    env.chat.unlink()
    if broken == "no_tables":
        sqlite3.connect(env.chat).close()
        env.chat.touch()
    _add(env, "不能写进日志的标题")
    lines: list[str] = []
    sink = logger.add(lines.append, level="WARNING")
    try:
        assert _kinds(env) == ["task_added"]
    finally:
        logger.remove(sink)
    [line] = [line for line in lines if "[activity]" in line]
    assert "chat db" in line and "标题" not in line
    assert env.chat.exists() is (broken == "no_tables")


# ── 5. 查询条数 ─────────────────────────────────────────────────────────────


def _count_queries(env, monkeypatch) -> int:
    seen: list[str] = []
    connect = MatterRepository.connect

    def traced(self):
        conn = connect(self)
        conn.set_trace_callback(seen.append)
        return conn

    with monkeypatch.context() as patch:
        patch.setattr(MatterRepository, "connect", traced)
        _activity(env)
    return sum(sql.lstrip().upper().startswith("SELECT") for sql in seen)


def test_the_number_of_queries_does_not_grow(env, monkeypatch):
    _write(env)
    _finish(env, _own(env))
    before = _count_queries(env, monkeypatch)
    for _ in range(8):
        _add(env)
        _finish(env, _own(env))
        _deliver(env, _own(env))
        _write(env)
    assert _count_queries(env, monkeypatch) == before == 8
    assert len(_done(env)) == 26
