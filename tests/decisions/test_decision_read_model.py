"""决策读模型聚合（契约 docs/plans/matters-assistant/decision-read-model-contract.md 第 3、5、6、7、8、10 节）。

期望值一律手写。Gateway 用 ``httpx.MockTransport`` 模拟，测试不会连真实的本机 Gateway。
"""

from __future__ import annotations

import json
import sqlite3

import httpx
import pytest

from src.api.schemas.decisions import DecisionListData
from src.decisions import read_model
from src.decisions.read_model import build_decisions

from tests.decisions.conftest import (
    DAY_MS,
    HOUR_MS,
    NOW_MS,
    FakeGateway,
    connect_error,
    find,
    hit,
    ids,
    marker,
)


def run(world, *, gateway=None, agents=True, now_ms=NOW_MS, **kwargs):
    return build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=world.chat_db,
        custom_agents_enabled=agents,
        now_ms=now_ms,
        transport=(gateway or FakeGateway()).transport,
        **kwargs,
    )


# ── 第 3 节：每个来源的进入条件 ────────────────────────────────────────────────


def test_review_only_pending_fresh_proposals_of_live_matters(world):
    mid, pid = world.matter("供应商比价", version=9)
    live = world.update(mid, anchored_version=8, summary="把截止日改到周五", changes=[{"id": "a"}, {"id": "b"}])
    world.update(mid, is_stale=1)
    world.update(mid, review_status="accepted")
    archived_mid, _ = world.matter(archived=True)
    world.update(archived_mid)
    deleted_mid, _ = world.matter(deleted=True)
    world.update(deleted_mid)

    data = run(world)

    assert ids(data["items"]) == [f"proposal:{live}"]
    item = data["items"][0]
    assert item == {
        "id": f"proposal:{live}",
        "kind": "review",
        "bucket": "waiting",
        "urgency": "info",
        "waiting_since_ms": NOW_MS - HOUR_MS,
        "answerable": "yes",
        "answerable_reason": None,
        "matter": {"public_id": pid, "title": "供应商比价", "priority": "p1", "builtin": None},
        "basis": {
            "matter_version": 9,
            "anchored_matter_version": 8,
            "source_updated_at_ms": NOW_MS - HOUR_MS,
            "attempt": None,
        },
        "answer_via": {
            "route": "matter_update_review",
            "matter_public_id": pid,
            "update_id": live,
            "signal_id": None,
            "dispatch_id": None,
            "session_id": None,
            "expected_version": 9,
            "suggestion_id": None,
            "draft_id": None,
        },
        "source_ref": {"table": "matter_update", "row_id": live},
        "review": {
            "update_id": live,
            "summary": "把截止日改到周五",
            # 两条改动 + 摘要算一项。
            "change_count": 3,
            "confidence": 0.8,
            "created_by_kind": "agent",
            "agent_run_id": 7,
        },
        "reminder": None,
        "answer": None,
        "approve": None,
        "start": None,
        "close": None,
        "send": None,
    }


def test_review_empty_summary_becomes_null_and_is_not_counted(world):
    mid, _ = world.matter()
    uid = world.update(mid, summary="", changes=[{"id": "a"}])

    review = find(run(world)["items"], f"proposal:{uid}")["review"]

    assert review["summary"] is None
    assert review["change_count"] == 1


def test_reminder_only_open_signals_of_live_matters(world):
    mid, pid = world.matter(version=4)
    open_id = world.attention(
        mid,
        severity="critical",
        payload={"reason": {"code": "wait_overdue", "params": {"days": 9, "title": "等法务回复"}}},
        recurrence_no=2,
    )
    for state in ("snoozed", "resolved", "dismissed"):
        world.attention(mid, state=state)
    archived_mid, _ = world.matter(archived=True)
    world.attention(archived_mid, kind="run_failed")

    data = run(world)

    assert ids(data["items"]) == [f"signal:{open_id}"]
    item = data["items"][0]
    assert item["urgency"] == "critical"
    assert item["waiting_since_ms"] == NOW_MS - 2 * HOUR_MS
    assert item["basis"] == {
        "matter_version": 4,
        "anchored_matter_version": None,
        "source_updated_at_ms": NOW_MS - HOUR_MS,
        "attempt": None,
    }
    assert item["answer_via"]["route"] == "matter_attention_triage"
    assert item["answer_via"]["signal_id"] == open_id
    assert item["answer_via"]["matter_public_id"] == pid
    assert item["answer_via"]["expected_version"] is None
    assert item["reminder"] == {
        "signal_id": open_id,
        "attention_kind": "wait_overdue",
        "reason": {"code": "wait_overdue", "params": {"days": 9, "title": "等法务回复"}},
        "recurrence_no": 2,
        "last_observed_at_ms": NOW_MS - HOUR_MS,
    }
    assert "why" not in json.dumps(data)


@pytest.mark.parametrize(
    "payload",
    [None, {"reason": {"code": "not_a_known_code", "params": {}}}, {"other": 1}],
)
def test_reminder_reason_is_null_without_a_known_code(world, payload):
    mid, _ = world.matter()
    sid = world.attention(mid, payload=payload)

    assert find(run(world)["items"], f"signal:{sid}")["reminder"]["reason"] is None


def test_answer_only_latest_awaiting_dispatch_of_live_matter_and_item(world):
    mid, pid = world.matter(version=9)
    item = world.item(mid)
    awaiting = world.dispatch(mid, item, attempt_count=2, answers=[{"text": "用户写的旧回答"}])

    failed_item = world.item(mid, "failed 行动项")
    world.dispatch(mid, failed_item, state="failed", ended=True)
    proposed_item = world.item(mid, "proposed 行动项")
    world.dispatch(mid, proposed_item, state="proposed")
    # 旧派发停在 awaiting_input，同一行动项又派了一次：只看最新那次。
    redispatched = world.item(mid, "重派过的行动项")
    world.dispatch(mid, redispatched, ended=True)
    world.dispatch(mid, redispatched, state="queued")
    deleted_item = world.item(mid, "已删除的行动项", deleted=True)
    world.dispatch(mid, deleted_item)
    archived_mid, _ = world.matter(archived=True)
    world.dispatch(archived_mid, world.item(archived_mid))

    data = run(world)

    assert ids(data["items"]) == [f"dispatch:{awaiting}"]
    got = data["items"][0]
    assert got["urgency"] == "warn"
    assert got["waiting_since_ms"] == NOW_MS - 3 * HOUR_MS
    assert got["basis"] == {
        "matter_version": 9,
        "anchored_matter_version": None,
        "source_updated_at_ms": NOW_MS - 2 * HOUR_MS,
        "attempt": 2,
    }
    assert got["answer_via"] == {
        "route": "matter_dispatch_answer",
        "matter_public_id": pid,
        "update_id": None,
        "signal_id": None,
        "dispatch_id": awaiting,
        "session_id": None,
        "expected_version": None,
        "suggestion_id": None,
        "draft_id": None,
    }
    assert got["answer"] == {
        "dispatch_id": awaiting,
        "item_id": item,
        "item_title": "把报价单发给财务",
        "item_kind": "action",
        "question": "要按哪一版报价发？",
        "options": ["第 2 版", "第 3 版"],
        "attempt_count": 2,
        "executor_id": "matter_followup",
    }
    assert "用户写的旧回答" not in json.dumps(data, ensure_ascii=False)


def test_answer_waiting_since_falls_back_to_updated_at_and_question_defaults(world):
    mid, _ = world.matter()
    did = world.dispatch(mid, world.item(mid), awaiting_since=None, question={"question": None})

    got = find(run(world)["items"], f"dispatch:{did}")

    assert got["waiting_since_ms"] == NOW_MS - 2 * HOUR_MS
    assert got["answer"]["question"] is None
    assert got["answer"]["options"] == []


def test_agent_run_only_paused_states_enter(world):
    world.agent("inbox_helper", "  收件箱助手  ")
    pending = world.paused_job(session_id=501)
    expired = world.paused_job(
        session_id=502,
        finished_at=(NOW_MS - 2 * DAY_MS) / 1000,
        created_at=(NOW_MS - 2 * DAY_MS - 60_000) / 1000,
    )
    # 七个不进读模型的读态。
    world.job(status="queued", finished_at=None)
    world.job(status="running", finished_at=None)
    world.job(result={"outcome": "done"})
    world.job(result={"outcome": "skipped"})
    world.job(result={"outcome": "paused_handoff", "approval_state": "approved", "sessionId": 503})
    world.job(result={"outcome": "paused_handoff", "approval_state": "rejected", "sessionId": 504})
    world.job(status="failed")
    # 事项跟进运行不进读模型（D7）。
    world.job(
        job_type="matter_followup",
        result={"outcome": "paused_handoff", "approval_state": "pending", "sessionId": 505},
    )
    gateway = FakeGateway({501: hit(jobId=pending)})

    data = run(world, gateway=gateway)

    assert ids(data["items"]) == [f"run:{pending}", f"run:{expired}"]
    waiting, gone = data["items"]
    assert waiting["bucket"] == "waiting"
    assert waiting["approve"]["run_state"] == "paused_pending"
    assert waiting["approve"]["agent_title"] == "收件箱助手"
    assert waiting["approve"]["agent_id"] == "inbox_helper"
    assert waiting["approve"]["job_id"] == pending
    assert waiting["approve"]["session_id"] == 501
    assert waiting["approve"]["paused_at_ms"] == NOW_MS - HOUR_MS
    assert waiting["source_ref"] == {"table": "async_jobs", "row_id": pending}
    assert waiting["matter"] is None
    assert gone["bucket"] == "expired"
    assert gone["approve"]["run_state"] == "paused_expired"
    # 只探测 paused_pending 那一条。
    assert gateway.probed_sessions == [501]


def test_agent_run_title_falls_back_to_agent_id_and_paused_at_to_created_at(world):
    job = world.paused_job(
        target_key="no_such_agent",
        finished_at=None,
        created_at=(NOW_MS - HOUR_MS) / 1000,
    )
    # finished_at 缺失时 derive 用 updated_at 推龄；这里 updated_at 回落为 created_at。
    got = find(run(world)["items"], f"run:{job}")

    assert got["approve"]["agent_title"] == "no_such_agent"
    assert got["approve"]["paused_at_ms"] == NOW_MS - HOUR_MS
    assert got["waiting_since_ms"] == NOW_MS - HOUR_MS


def test_agent_run_trigger_fields_follow_run_history_projection(world):
    cron = world.paused_job(params={"trigger_kind": "cron", "fire_key": "20251219T050000Z"})
    email = world.paused_job(
        params={"trigger_kind": "email_filter"}, created_at=1_766_120_400.0
    )
    plain = world.paused_job()

    items = run(world)["items"]

    assert find(items, f"run:{cron}")["approve"]["trigger_kind"] == "cron"
    assert find(items, f"run:{cron}")["approve"]["trigger_fired_at_iso"] == "2025-12-19T05:00:00+00:00"
    assert find(items, f"run:{email}")["approve"]["trigger_fired_at_iso"] == "2025-12-19T05:00:00+00:00"
    assert find(items, f"run:{plain}")["approve"]["trigger_kind"] is None
    assert find(items, f"run:{plain}")["approve"]["trigger_fired_at_iso"] is None


def test_agent_run_state_uses_the_request_now(world):
    # approvalTtlSec=86400：恰好 24 小时仍是 pending，多 1 秒就过期 —— 都按传进来的 now 算。
    on_edge = world.paused_job(finished_at=(NOW_MS - DAY_MS) / 1000)
    past_edge = world.paused_job(finished_at=(NOW_MS - DAY_MS - 1000) / 1000)

    items = run(world)["items"]

    assert find(items, f"run:{on_edge}")["approve"]["run_state"] == "paused_pending"
    assert find(items, f"run:{past_edge}")["approve"]["run_state"] == "paused_expired"


def test_agent_run_source_disabled_when_flag_off(world):
    world.paused_job()

    data = run(world, agents=False)

    assert data["items"] == []
    assert data["sources"][3] == {
        "source": "agent_run",
        "status": "disabled",
        "error_code": None,
        "truncated": False,
    }


def test_chat_session_entry_conditions(world):
    mid, pid = world.matter("事项锚定", priority="p0")
    good = world.chat(marker("appr-1"), anchor_type="matter", anchor_id=mid)
    im = world.chat(marker("appr-im"), origin="im", title="飞书会话")
    team = world.chat(marker("appr-team"), origin="team")
    world.chat(marker("appr-agent"), origin="agent")
    world.chat(marker("appr-job"), agent_job_id="77")
    world.chat(marker("appr-arch"), archived=1)
    for bad in (
        "{not json",
        json.dumps(["list"]),
        json.dumps({"toolCallId": "c", "toolName": "t", "destructive": False, "pausedAt": NOW_MS}),
        marker(destructive="no"),
        marker(paused_at=0),
        marker(paused_at="1766120000000"),
        marker(tool_name=""),
    ):
        world.chat(bad)
    world.chat(marker("appr-old", paused_at=NOW_MS - 7 * DAY_MS - 1))
    edge = world.chat(marker("appr-edge", paused_at=NOW_MS - 7 * DAY_MS))
    gateway = FakeGateway({good: hit("appr-1"), im: hit("appr-im"), team: hit("appr-team")})

    items = run(world, gateway=gateway)["items"]

    assert sorted(ids(items)) == sorted(
        [
            f"chat:{good}:{NOW_MS - HOUR_MS}",
            f"chat:{im}:{NOW_MS - HOUR_MS}",
            f"chat:{team}:{NOW_MS - HOUR_MS}",
            f"chat:{edge}:{NOW_MS - 7 * DAY_MS}",
        ]
    )
    got = find(items, f"chat:{good}:{NOW_MS - HOUR_MS}")
    assert got["matter"] == {"public_id": pid, "title": "事项锚定", "priority": "p0", "builtin": None}
    assert got["source_ref"] == {"table": "ai_chat_sessions", "row_id": good}
    assert got["answer_via"] == {
        "route": "approval_session",
        "matter_public_id": None,
        "update_id": None,
        "signal_id": None,
        "dispatch_id": None,
        "session_id": good,
        "expected_version": None,
        "suggestion_id": None,
        "draft_id": None,
    }
    assert got["approve"] == {
        "approval_source": "chat_session",
        "session_id": good,
        "tool_name": "email_draft_reply",
        "destructive": False,
        "paused_at_ms": NOW_MS - HOUR_MS,
        "job_id": None,
        "agent_id": None,
        "agent_title": None,
        "run_state": None,
        "trigger_kind": None,
        "trigger_fired_at_iso": None,
        "session_title": "回复供应商报价",
        "session_origin": "interactive",
    }
    assert find(items, f"chat:{im}:{NOW_MS - HOUR_MS}")["approve"]["session_origin"] == "im"
    assert find(items, f"chat:{team}:{NOW_MS - HOUR_MS}")["approve"]["session_origin"] == "team"


def test_chat_session_anchored_to_deleted_matter_has_no_matter(world):
    mid, _ = world.matter(deleted=True)
    sid = world.chat(anchor_type="matter", anchor_id=mid)

    assert find(run(world)["items"], f"chat:{sid}:{NOW_MS - HOUR_MS}")["matter"] is None


def test_chat_session_with_unrecognized_origin_keeps_the_card(world):
    # 返回模型不认识的 origin 只把这一个字段置空；原样返回会让整份响应通不过校验。
    sid = world.chat(origin="mcp")

    data = run(world)

    DecisionListData.model_validate(data)
    assert find(data["items"], f"chat:{sid}:{NOW_MS - HOUR_MS}")["approve"]["session_origin"] is None


def test_chat_db_missing_or_without_marker_column_is_ok_and_empty(world, tmp_path):
    data = build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=str(tmp_path / "missing.db"),
        custom_agents_enabled=True,
        now_ms=NOW_MS,
        transport=FakeGateway().transport,
    )
    assert not (tmp_path / "missing.db").exists()

    old = tmp_path / "old_chat.db"
    with sqlite3.connect(old) as conn:
        conn.execute("CREATE TABLE ai_chat_sessions (id INTEGER PRIMARY KEY, title TEXT)")
    data_old = build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=str(old),
        custom_agents_enabled=True,
        now_ms=NOW_MS,
        transport=FakeGateway().transport,
    )

    for got in (data, data_old):
        assert got["items"] == []
        assert got["sources"][4] == {
            "source": "chat_session",
            "status": "ok",
            "error_code": None,
            "truncated": False,
        }


# ── 第 5 节：能否作答 ─────────────────────────────────────────────────────────


def test_chat_hit_with_matching_approval_is_answerable(world):
    sid = world.chat(marker("appr-1"))
    gateway = FakeGateway({sid: hit("appr-1")})

    data = run(world, gateway=gateway)

    got = data["items"][0]
    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == ("waiting", "yes", None)
    # 手动审批的工具名取自标记，不取探测返回。
    assert got["approve"]["tool_name"] == "email_draft_reply"
    assert got["approve"]["destructive"] is False
    assert data["gateway"] == "reachable"
    request = gateway.requests[0]
    assert request.method == "GET"
    assert request.url.host == "127.0.0.1"
    assert request.url.path == "/api/ai/approval/pending"
    assert request.url.params["sessionId"] == str(sid)


def test_chat_hit_with_other_approval_is_mismatch(world):
    sid = world.chat(marker("appr-1"))

    got = run(world, gateway=FakeGateway({sid: hit("appr-other")}))["items"][0]

    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
        "waiting",
        "unknown",
        "approval_mismatch",
    )


def test_chat_404_is_gone_and_expired(world):
    sid = world.chat(marker("appr-1"))

    data = run(world, gateway=FakeGateway())

    got = data["items"][0]
    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
        "expired",
        "no",
        "approval_gone",
    )
    assert data["gateway"] == "reachable"
    assert got["id"] == f"chat:{sid}:{NOW_MS - HOUR_MS}"


def test_chat_older_than_24h_is_expired_without_probe(world):
    world.chat(marker("appr-1", paused_at=NOW_MS - DAY_MS - 1))
    at_edge = world.chat(marker("appr-2", paused_at=NOW_MS - DAY_MS))
    gateway = FakeGateway({at_edge: hit("appr-2")})

    data = run(world, gateway=gateway)

    expired = [i for i in data["items"] if i["answerable_reason"] == "approval_expired"]
    assert len(expired) == 1
    assert (expired[0]["bucket"], expired[0]["answerable"]) == ("expired", "no")
    assert gateway.probed_sessions == [at_edge]


def test_agent_run_expired_state_is_expired_without_probe(world):
    job = world.paused_job(finished_at=(NOW_MS - 2 * DAY_MS) / 1000)
    gateway = FakeGateway()

    got = find(run(world, gateway=gateway)["items"], f"run:{job}")

    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
        "expired",
        "no",
        "approval_expired",
    )
    assert gateway.requests == []


def test_agent_run_without_session_is_session_missing(world):
    job = world.paused_job(session_id=None)
    gateway = FakeGateway()

    data = run(world, gateway=gateway)

    got = find(data["items"], f"run:{job}")
    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
        "waiting",
        "unknown",
        "session_missing",
    )
    assert gateway.requests == []
    assert data["gateway"] == "not_probed"


def test_agent_run_404_stays_waiting_but_not_answerable(world):
    job = world.paused_job(session_id=501)

    got = find(run(world, gateway=FakeGateway())["items"], f"run:{job}")

    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
        "waiting",
        "no",
        "approval_gone",
    )


def test_agent_run_hit_fills_tool_name_and_destructive(world):
    job = world.paused_job(session_id=501)

    got = find(run(world, gateway=FakeGateway({501: hit(jobId=job)}))["items"], f"run:{job}")

    assert (got["answerable"], got["answerable_reason"]) == ("yes", None)
    assert got["approve"]["tool_name"] == "email_send"
    assert got["approve"]["destructive"] is True


def test_agent_run_hit_without_job_id_is_answerable(world):
    job = world.paused_job(session_id=501)

    got = find(run(world, gateway=FakeGateway({501: hit(jobId=None)}))["items"], f"run:{job}")

    assert got["answerable"] == "yes"


def test_agent_run_hit_for_another_job_is_mismatch(world):
    job = world.paused_job(session_id=501)

    got = find(
        run(world, gateway=FakeGateway({501: hit(jobId=job + 1000)}))["items"], f"run:{job}"
    )

    assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
        "waiting",
        "unknown",
        "approval_mismatch",
    )
    assert got["approve"]["tool_name"] is None
    assert got["approve"]["destructive"] is None


@pytest.mark.parametrize(
    "respond",
    [
        lambda: httpx.Response(500, json={"error": "boom"}),
        lambda: httpx.Response(400, json={"error": "E_INVALID_ARG"}),
        lambda: httpx.Response(200, text="not json"),
        lambda: httpx.Response(200, json={"pending": False}),
        lambda: httpx.Response(200, json={"pending": True, "toolName": "x"}),
        lambda: httpx.Response(200, json={"pending": True, "approvalId": "appr-1", "toolName": 3}),
        lambda: httpx.Response(200, json=["pending"]),
    ],
)
def test_bad_status_or_body_is_probe_failed(world, respond):
    sid = world.chat(marker("appr-1"))
    job = world.paused_job(session_id=501)

    data = run(world, gateway=FakeGateway({sid: respond, 501: respond}))

    for item_id in (f"chat:{sid}:{NOW_MS - HOUR_MS}", f"run:{job}"):
        got = find(data["items"], item_id)
        assert (got["bucket"], got["answerable"], got["answerable_reason"]) == (
            "waiting",
            "unknown",
            "probe_failed",
        )
    assert data["gateway"] == "reachable"


@pytest.mark.parametrize(
    "error",
    [
        connect_error,
        lambda: (_ for _ in ()).throw(httpx.ConnectTimeout("connect timeout")),
        lambda: (_ for _ in ()).throw(httpx.ReadTimeout("read timeout")),
    ],
)
def test_unreachable_gateway_is_unknown_never_gone_and_stops_probing(world, error):
    chats = [
        world.chat(marker(f"appr-{n}", paused_at=NOW_MS - (n + 1) * HOUR_MS)) for n in range(3)
    ]
    job = world.paused_job(session_id=501, finished_at=(NOW_MS - 10 * HOUR_MS) / 1000)
    gateway = FakeGateway({sid: error for sid in [*chats, 501]})

    data = run(world, gateway=gateway)

    # 只连了一次：第一次连不上之后其余条目不再逐条等超时。
    assert len(gateway.requests) == 1
    assert data["gateway"] == "unreachable"
    assert len(data["items"]) == 4
    for got in data["items"]:
        assert got["bucket"] == "waiting"
        assert got["answerable"] == "unknown"
        assert got["answerable_reason"] == "gateway_unreachable"
    # 来源本身没有失败。
    assert [s["status"] for s in data["sources"]] == ["ok"] * 8
    assert find(data["items"], f"run:{job}")["approve"]["tool_name"] is None


def test_probe_cap_skips_the_oldest_pauses(world):
    sessions = [
        world.chat(marker(f"appr-{n}", paused_at=NOW_MS - (n + 1) * 60_000)) for n in range(21)
    ]
    gateway = FakeGateway({sid: hit(f"appr-{n}") for n, sid in enumerate(sessions)})

    data = run(world, gateway=gateway)

    assert len(gateway.requests) == 20
    skipped = [i for i in data["items"] if i["answerable_reason"] == "probe_skipped"]
    assert ids(skipped) == [f"chat:{sessions[20]}:{NOW_MS - 21 * 60_000}"]
    assert skipped[0]["answerable"] == "unknown"
    assert skipped[0]["bucket"] == "waiting"
    assert sessions[20] not in gateway.probed_sessions


def test_gateway_not_probed_without_approvals(world):
    mid, _ = world.matter()
    world.update(mid)
    gateway = FakeGateway()

    data = run(world, gateway=gateway)

    assert data["gateway"] == "not_probed"
    assert gateway.requests == []


def test_review_reminder_answer_are_always_answerable(world):
    mid, _ = world.matter()
    world.update(mid)
    world.attention(mid)
    world.dispatch(mid, world.item(mid))

    for got in run(world)["items"]:
        assert (got["answerable"], got["answerable_reason"], got["bucket"]) == ("yes", None, "waiting")


# ── 第 6 节：排序 ─────────────────────────────────────────────────────────────


def test_waiting_sorts_by_urgency_then_age_then_priority_then_id(world):
    p0, _ = world.matter(priority="p0")
    p2, _ = world.matter(priority="p2")
    info = world.update(p2, created_at=NOW_MS - 10 * DAY_MS)
    critical = world.attention(p2, severity="critical", first_opened_at=NOW_MS - HOUR_MS)
    warn_old = world.attention(p2, severity="warn", first_opened_at=NOW_MS - 5 * HOUR_MS)
    # 下面三条同为 warn、等待时刻同一毫秒：按事项优先级排，没有事项的按 p1 计，夹在中间。
    tie = NOW_MS - 2 * HOUR_MS
    warn_p2 = world.attention(p2, severity="warn", first_opened_at=tie)
    warn_p0 = world.dispatch(p0, world.item(p0), awaiting_since=tie)
    no_matter = world.chat(marker("appr-1", paused_at=tie))
    # 再加一条完全并列（同 urgency、同时刻、同优先级）：按 id 码位升序。
    warn_p0_b = world.attention(p0, severity="warn", first_opened_at=tie)

    gateway = FakeGateway({no_matter: hit("appr-1")})
    order = ids(run(world, gateway=gateway)["items"])

    assert order == [
        f"signal:{critical}",
        f"signal:{warn_old}",
        f"dispatch:{warn_p0}",
        f"signal:{warn_p0_b}",
        f"chat:{no_matter}:{tie}",
        f"signal:{warn_p2}",
        f"proposal:{info}",
    ]
    # 码位序："dispatch:" < "signal:"。
    assert f"dispatch:{warn_p0}" < f"signal:{warn_p0_b}"


def test_seconds_and_milliseconds_mix_by_real_time(world):
    # 运行的时间是秒（1766120005 s = 1766120005000 ms），派发是毫秒（1766120001000 ms）。
    # 按原始数值比较，秒级的运行会排在前面；换算之后派发更早，应在前。
    mid, _ = world.matter()
    dispatch = world.dispatch(mid, world.item(mid), awaiting_since=1_766_120_001_000)
    job = world.paused_job(session_id=501, finished_at=1_766_120_005.0, created_at=1_766_120_000.0)

    order = ids(run(world, gateway=FakeGateway({501: hit(jobId=job)}))["items"])

    assert order == [f"dispatch:{dispatch}", f"run:{job}"]
    assert order != [f"run:{job}", f"dispatch:{dispatch}"]


def test_expired_group_is_after_waiting_and_newest_first(world):
    mid, _ = world.matter()
    waiting = world.update(mid, created_at=NOW_MS - 30 * DAY_MS)
    older = world.chat(marker("appr-1", paused_at=NOW_MS - 3 * DAY_MS))
    newer = world.chat(marker("appr-2", paused_at=NOW_MS - 2 * DAY_MS))
    run_expired = world.paused_job(
        finished_at=(NOW_MS - 2 * DAY_MS - 1000) / 1000,
        created_at=(NOW_MS - 3 * DAY_MS) / 1000,
    )

    order = ids(run(world)["items"])

    assert order == [
        f"proposal:{waiting}",
        f"chat:{newer}:{NOW_MS - 2 * DAY_MS}",
        f"run:{run_expired}",
        f"chat:{older}:{NOW_MS - 3 * DAY_MS}",
    ]


# ── 第 7 节：去重 ─────────────────────────────────────────────────────────────


def test_d1_needs_review_dropped_when_matter_has_live_proposal(world):
    reviewed, _ = world.matter()
    proposal = world.update(reviewed)
    dropped = world.attention(reviewed, kind="needs_review")
    kept_other_kind = world.attention(reviewed, kind="wait_overdue")
    other, _ = world.matter()
    kept_other_matter = world.attention(other, kind="needs_review")

    got = set(ids(run(world)["items"]))

    assert f"proposal:{proposal}" in got
    assert f"signal:{dropped}" not in got
    assert {f"signal:{kept_other_kind}", f"signal:{kept_other_matter}"} <= got


def test_d2_only_stale_proposal_keeps_needs_review(world):
    mid, _ = world.matter()
    world.update(mid, is_stale=1)
    signal = world.attention(mid, kind="needs_review")

    assert ids(run(world)["items"]) == [f"signal:{signal}"]


def test_d3_dedupe_computed_before_kind_filter(world):
    mid, _ = world.matter()
    world.update(mid)
    world.attention(mid, kind="needs_review")
    kept = world.attention(mid, kind="deadline_near")

    data = run(world, kinds=frozenset({"reminder"}))

    assert ids(data["items"]) == [f"signal:{kept}"]
    assert data["total"] == 1


def test_d4_failed_proposal_source_keeps_needs_review(world, monkeypatch):
    mid, _ = world.matter()
    world.update(mid)
    signal = world.attention(mid, kind="needs_review")

    def boom(_path):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(read_model, "_read_proposals", boom)
    data = run(world)

    assert ids(data["items"]) == [f"signal:{signal}"]
    assert data["sources"][0]["status"] == "failed"


def test_d4_truncated_proposal_source_dedupes_with_what_was_read(world, monkeypatch):
    real_read = read_model._read_proposals

    def read_one_proposal(path):
        # 只给提案来源设上限 1；另外两个事项来源照常读。
        original = read_model.MATTER_SOURCE_LIMIT
        read_model.MATTER_SOURCE_LIMIT = 1
        try:
            return real_read(path)
        finally:
            read_model.MATTER_SOURCE_LIMIT = original

    monkeypatch.setattr(read_model, "_read_proposals", read_one_proposal)
    read_matter, _ = world.matter()
    unread_matter, _ = world.matter()
    world.update(read_matter, created_at=NOW_MS - 2 * HOUR_MS)
    world.update(unread_matter, created_at=NOW_MS - HOUR_MS)
    dropped = world.attention(read_matter, kind="needs_review")
    kept = world.attention(unread_matter, kind="needs_review")

    data = run(world)
    got = set(ids(data["items"]))

    assert data["sources"][0]["truncated"] is True
    assert f"signal:{dropped}" not in got
    assert f"signal:{kept}" in got


# ── 第 8 节：过滤、total、has_more、truncated ─────────────────────────────────


def test_limit_total_and_has_more(world):
    mid, _ = world.matter()
    first = world.update(mid, created_at=NOW_MS - 3 * HOUR_MS)
    second = world.update(mid, created_at=NOW_MS - 2 * HOUR_MS)
    world.update(mid, created_at=NOW_MS - HOUR_MS)

    data = run(world, limit=2)

    assert ids(data["items"]) == [f"proposal:{first}", f"proposal:{second}"]
    assert data["total"] == 3
    assert data["has_more"] is True
    assert data["next_cursor"] is None
    assert [s["truncated"] for s in data["sources"]] == [False] * 8

    exact = run(world, limit=3)
    assert exact["total"] == 3
    assert exact["has_more"] is False


@pytest.mark.parametrize(
    ("limit_name", "source_index", "seed"),
    [
        ("MATTER_SOURCE_LIMIT", 0, lambda w, m: w.update(m)),
        ("MATTER_SOURCE_LIMIT", 1, lambda w, m: w.attention(m)),
        ("MATTER_SOURCE_LIMIT", 2, lambda w, m: w.dispatch(m, w.item(m))),
        ("CHAT_SOURCE_LIMIT", 4, lambda w, m: w.chat(marker("appr-x"))),
    ],
)
def test_source_cap_marks_truncated_and_has_more(world, monkeypatch, limit_name, source_index, seed):
    monkeypatch.setattr(read_model, limit_name, 2)
    for _ in range(3):
        mid, _ = world.matter()
        seed(world, mid)

    data = run(world)

    assert data["sources"][source_index]["truncated"] is True
    assert data["total"] == 2
    assert data["has_more"] is True


def test_agent_run_window_is_never_truncated(world, monkeypatch):
    monkeypatch.setattr(read_model, "AGENT_RUN_WINDOW", 1)
    world.paused_job()
    world.paused_job()

    data = run(world)

    assert data["total"] == 1
    assert data["sources"][3]["truncated"] is False
    assert data["has_more"] is False


def test_bucket_and_matter_filters(world):
    mid, pid = world.matter()
    proposal = world.update(mid)
    world.attention(world.matter()[0])
    anchored = world.chat(marker("appr-1"), anchor_type="matter", anchor_id=mid)
    world.chat(marker("appr-2"))

    by_matter = run(world, matter=pid)
    expired = run(world, bucket="expired")
    missing = run(world, matter="MAT-9999")

    assert sorted(ids(by_matter["items"])) == sorted(
        [f"proposal:{proposal}", f"chat:{anchored}:{NOW_MS - HOUR_MS}"]
    )
    # 两条手动审批 Gateway 都查不到 → expired。
    assert {i["kind"] for i in expired["items"]} == {"approve"}
    assert expired["total"] == 2
    assert missing["items"] == [] and missing["total"] == 0


# ── 第 10 节：部分失败 ───────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("reader", "index"),
    [
        ("_read_proposals", 0),
        ("_read_attention", 1),
        ("_read_dispatches", 2),
        ("_read_agent_runs", 3),
        ("_read_chat_sessions", 4),
        ("_read_suggestions", 5),
        ("_read_item_drafts", 7),
    ],
)
def test_each_source_fails_alone(world, monkeypatch, reader, index):
    mid, _ = world.matter()
    world.update(mid)
    world.attention(mid)
    world.dispatch(mid, world.item(mid))
    world.paused_job()
    world.chat(marker("appr-1"))
    world.suggestion(mid)
    world.item_draft(mid, world.item(mid, "回复报价"))

    def boom(*_args):
        raise sqlite3.OperationalError("no such table at /Users/someone/secret/sync_store.db")

    monkeypatch.setattr(read_model, reader, boom)
    data = run(world)

    statuses = [s["status"] for s in data["sources"]]
    assert statuses == ["failed" if i == index else "ok" for i in range(8)]
    assert data["sources"][index] == {
        "source": [
            "proposal", "attention", "dispatch", "agent_run", "chat_session", "suggestion",
            "closure", "item_draft",
        ][index],
        "status": "failed",
        "error_code": "E_SOURCE_READ_FAILED",
        "truncated": False,
    }
    kinds = {i["source_ref"]["table"] for i in data["items"]}
    all_tables = [
        "matter_update",
        "matter_attention",
        "matter_item_dispatch",
        "async_jobs",
        "ai_chat_sessions",
        "matter_suggestion",
        None,  # 确认关闭读的也是派发表，这里没有造
        "matter_item_draft",
    ]
    assert kinds == set(all_tables) - {all_tables[index], None}
    assert "secret" not in json.dumps(data)


def test_all_sources_failing_returns_empty(world, monkeypatch):
    def boom(*_args):
        raise RuntimeError("x")

    for reader in (
        "_read_proposals",
        "_read_attention",
        "_read_dispatches",
        "_read_agent_runs",
        "_read_chat_sessions",
        "_read_suggestions",
        "_read_closures",
        "_read_item_drafts",
    ):
        monkeypatch.setattr(read_model, reader, boom)

    data = run(world)

    assert data["items"] == [] and data["total"] == 0 and data["has_more"] is False
    assert [s["status"] for s in data["sources"]] == ["failed"] * 8


def test_real_read_failure_on_corrupt_chat_db_is_source_failure(world, tmp_path):
    bad = tmp_path / "corrupt.db"
    bad.write_bytes(b"this is not a sqlite database at all" * 100)

    data = build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=str(bad),
        custom_agents_enabled=True,
        now_ms=NOW_MS,
        transport=FakeGateway().transport,
    )

    assert data["sources"][4]["status"] == "failed"
    assert [s["status"] for s in data["sources"][:4]] == ["ok"] * 4


# ── 第 12 节：只读，不带可执行的东西 ─────────────────────────────────────────


def test_build_does_not_change_either_database(world):
    mid, _ = world.matter()
    world.update(mid)
    world.attention(mid, kind="needs_review")
    world.attention(mid)
    world.dispatch(mid, world.item(mid))
    world.paused_job(session_id=501)
    sid = world.chat(marker("appr-1"))
    before = world.snapshot()

    run(world, gateway=FakeGateway({sid: hit("appr-1"), 501: hit()}))

    assert world.snapshot() == before


@pytest.mark.parametrize(
    ("trigger_kind", "fire_key", "created_at"),
    [
        ("cron", "20251219T050000Z", 1_766_000_000.0),
        ("cron", "not-a-key", 1_766_000_000.5),
        ("cron", None, 1_766_000_000.0),
        ("email_filter", "20251219T050000Z", 1_766_120_400.0),
        (None, None, 1_766_120_400.0),
    ],
)
def test_fired_at_iso_matches_run_history_projection(trigger_kind, fire_key, created_at):
    import src.api.app  # noqa: F401 — 路由模块只能在应用加载之后导入
    from src.api.routers.agent_runs import _fired_at_iso as run_history_fired_at_iso

    assert read_model._fired_at_iso(trigger_kind, fire_key, created_at) == run_history_fired_at_iso(
        trigger_kind, fire_key, created_at
    )
