"""关注信号的结构化原因：reason = {code, params}，句子由前端按界面语言组织（R3-COPY-API）。

``why`` 仍然写进 matter_attention（给 Agent 和 LLM 读），这里只钉新增的结构化字段。
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

import pytest

from src.mail.sync_store import SyncStore
from src.matters.attention import ATTENTION_REASON_CODES, AttentionService
from src.matters.repository import MatterRepository
from src.matters.service import MatterError, MatterService

DAY = 24 * 60 * 60 * 1000
NOW = int(datetime(2026, 8, 11, 12, tzinfo=timezone.utc).timestamp() * 1000)


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "attention.db"
    SyncStore(str(path))
    repo = MatterRepository(path)
    base = MatterService(repo, clock_ms=lambda: NOW)
    attention = AttentionService(repo, clock_ms=lambda: NOW)
    return str(path), base, attention


def _create(base, title, **fields):
    return base.create_matter(
        {"title": title, **fields}, idempotency_key=f"create:{title}", source="test"
    )["matter"]


def _action(path, matter_id, *, title, status, due_at=None, updated_at=NOW):
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO matter_item(matter_id,kind,title,status,due_at,checklist_json,"
            "created_by_kind,version,created_at,updated_at) VALUES (?,'action',?,?,?,'[]','user',1,?,?)",
            (matter_id, title, status, due_at, updated_at, updated_at),
        )
        conn.commit()


def _reasons_by_kind(attention):
    return {row["kind"]: row for row in attention.list_attention(state="open")}


def _assert_param_shape(params):
    # params 只放数字、id 和用户自己写的标题 —— 不放后端拼好的句子。
    for value in params.values():
        assert isinstance(value, (int, str)), params


def test_collected_facts_carry_a_reason_code_and_params(env):
    path, base, attention = env
    wait = _create(base, "wait")
    _action(path, wait["id"], title="客户回复", status="waiting", updated_at=NOW - 8 * DAY)
    action = _create(base, "action")
    _action(path, action["id"], title="提交方案", status="open", due_at=NOW - 2 * DAY)
    _create(base, "deadline", due_at=NOW + 2 * DAY)
    _create(base, "health", health="at_risk")
    review = _create(base, "review")
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO matter_update(matter_id,review_status,anchored_matter_version,"
            "original_proposal_json,changes_json,citations_json,created_by_kind,created_at) "
            "VALUES (?,'pending',1,'{}','[]','[]','agent',?)",
            (review["id"], NOW),
        )
        conn.commit()

    attention.reconcile()
    rows = _reasons_by_kind(attention)

    assert rows["health_down"]["reason"] == {"code": "health_down_at_risk", "params": {}}
    assert rows["deadline_near"]["reason"] == {"code": "deadline_near", "params": {"days": 2}}
    wait_reason = rows["wait_overdue"]["reason"]
    assert wait_reason["code"] == "wait_overdue"
    assert wait_reason["params"]["days"] == 8
    assert wait_reason["params"]["title"] == "客户回复"
    action_reason = rows["action_overdue"]["reason"]
    assert action_reason["code"] == "action_overdue"
    assert action_reason["params"]["days"] == 2
    assert action_reason["params"]["title"] == "提交方案"
    assert rows["needs_review"]["reason"]["code"] == "needs_review"
    # 老字段原样保留（给 Agent 读，前端迁完前也还在用）。
    assert rows["needs_review"]["why"]
    assert rows["needs_review"]["payload"]["update_id"]
    for row in rows.values():
        assert row["reason"]["code"] in ATTENTION_REASON_CODES
        _assert_param_shape(row["reason"]["params"])


def test_off_track_and_due_today_have_their_own_codes(env):
    _, base, attention = env
    _create(base, "today", due_at=NOW)
    _create(base, "off", health="off_track")
    attention.reconcile()
    codes = {row["reason"]["code"] for row in attention.list_attention(state="open")}
    assert {"deadline_today", "health_down_off_track"} <= codes


def test_signal_opened_before_reason_existed_gets_it_on_the_next_tick(env):
    path, base, attention = env
    matter = _create(base, "health", health="at_risk")
    attention.reconcile()
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE matter_attention SET payload_json=NULL WHERE matter_id=?", (matter["id"],))
        conn.commit()
    (legacy,) = attention.list_attention(public_id=matter["public_id"])
    assert legacy["reason"] is None

    attention.reconcile()
    (signal,) = attention.list_attention(public_id=matter["public_id"])
    assert signal["reason"] == {"code": "health_down_at_risk", "params": {}}


def test_system_resolution_keeps_the_reason(env):
    path, base, attention = env
    matter = _create(base, "health", health="off_track")
    attention.reconcile()
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE matter SET health='on_track' WHERE id=?", (matter["id"],))
        conn.commit()
    attention.reconcile()
    (signal,) = attention.list_attention(public_id=matter["public_id"], state="resolved")
    assert signal["payload"]["resolved_by"] == "system"
    assert signal["reason"] == {"code": "health_down_off_track", "params": {}}


def test_open_signal_accepts_a_reason(env):
    _, base, attention = env
    matter = _create(base, "run")
    signal = attention.open_signal(
        matter_id=matter["id"],
        kind="run_failed",
        subject_key="run:1",
        severity="critical",
        why="手动跟进运行失败，需要检查后重试",
        payload={"run_id": 1},
        reason_code="run_failed_manual",
    )
    assert signal["reason"] == {"code": "run_failed_manual", "params": {}}
    assert signal["payload"]["run_id"] == 1


def test_unknown_reason_code_is_rejected(env):
    _, base, attention = env
    matter = _create(base, "run")
    with pytest.raises(MatterError):
        attention.open_signal(
            matter_id=matter["id"],
            kind="run_failed",
            subject_key="run:2",
            severity="critical",
            why="x",
            reason_code="made_up",
        )
