"""规则预筛（阶段 2 契约 3.3、3.4）：`evaluate_intake_rules` 和 `screen_pending_intakes`。

规则表每一条一个用例（E0 的等待和超时、E1 到 E7、T1 到 T3），加上快速通道的判据和
落库的条件更新。测试数据全部虚构。
"""

from __future__ import annotations

import json
import sqlite3

import pytest

from src.mail.sync_store import SyncStore
from src.matters import intake as intake_module
from src.matters.intake import (
    RULE_LABEL_WAIT_MS,
    evaluate_intake_rules,
    queue_backlog_intakes,
    screen_pending_intakes,
)
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

NOW = 1_800_000_000_000


def _email_facts(**overrides) -> dict:
    facts = {
        "v": 1,
        "sender_kind": "person",
        "direct_to_me": True,
        "cc_only": False,
        "mention": False,
        "watched": False,
        "importance_high": False,
        "thread_subscribed_matter_ids": [],
        "stakeholder_matter_ids": [],
        "core_stakeholder_matter_ids": [],
        "linked_matter_ids": [],
        "p0_matter_ids": [],
        "teams_chat_type": None,
        "teams_trigger_reason": None,
        "llm_expected": False,
    }
    facts.update(overrides)
    return facts


def _teams_facts(**overrides) -> dict:
    facts = _email_facts(direct_to_me=False, teams_chat_type="group", teams_trigger_reason="no_trigger_rule")
    facts.update(overrides)
    return facts


def _email(facts, labels=None, *, age_ms=60_000):
    return evaluate_intake_rules("email", facts, created_at=NOW - age_ms, now_ms=NOW, labels=labels)


def _teams(facts):
    return evaluate_intake_rules("teams", facts, created_at=NOW, now_ms=NOW, labels=None)


LABELS_TODO = {"action_type": "需要回复", "action_required": True, "priority": "🟢 一般"}
LABELS_FYI = {"action_type": "仅供参考", "action_required": False, "priority": "⚪ 低"}


# ── 邮件规则表 ──────────────────────────────────────────────────────────────


def test_e0_waits_for_labels_within_ten_minutes():
    outcome = _email(_email_facts(llm_expected=True), None, age_ms=RULE_LABEL_WAIT_MS - 1)
    assert (outcome.state, outcome.rule_code) == ("pending", "E0")


def test_e0_times_out_and_falls_through_as_unlabelled():
    outcome = _email(_email_facts(llm_expected=True), None, age_ms=RULE_LABEL_WAIT_MS)
    # 没有标签、直接发给我 → E6 放行
    assert (outcome.state, outcome.rule_code) == ("queued", "E6")


def test_e0_does_not_wait_when_preprocessing_is_not_expected():
    outcome = _email(_email_facts(llm_expected=False), None, age_ms=0)
    assert outcome.rule_code == "E6"


def test_e0_does_not_wait_once_labels_exist():
    outcome = _email(_email_facts(llm_expected=True), LABELS_FYI, age_ms=0)
    assert outcome.rule_code == "E4"


def test_e1_subscribed_thread_attaches_to_the_first_matter():
    outcome = _email(_email_facts(thread_subscribed_matter_ids=[7, 9], sender_kind="self"))
    assert outcome == ("done", "E1", "attach", 7, False)


def test_e2_self_sender_is_ignored():
    assert _email(_email_facts(sender_kind="self")) == ("done", "E2", "ignore", None, False)


@pytest.mark.parametrize("kind", ["robot", "list"])
def test_e3_robot_and_list_are_ignored(kind):
    assert _email(_email_facts(sender_kind=kind), LABELS_TODO).rule_code == "E3"
    assert _email(_email_facts(sender_kind=kind), None).rule_code == "E3"


def test_e3_lets_an_urgent_action_from_a_robot_through():
    urgent = {"action_type": "需要回复", "action_required": True, "priority": "🔴 紧急"}
    outcome = _email(_email_facts(sender_kind="robot"), urgent)
    assert (outcome.state, outcome.rule_code) == ("queued", "E6")


def test_e4_fyi_and_closed_are_ignored_unless_action_required():
    assert _email(_email_facts(), LABELS_FYI).rule_code == "E4"
    closed = {"action_type": "已完结", "action_required": False}
    assert _email(_email_facts(), closed).rule_code == "E4"
    fyi_but_required = {"action_type": "仅供参考", "action_required": True}
    assert _email(_email_facts(), fyi_but_required).rule_code == "E6"


def test_e5_stakeholder_queues_even_when_not_addressed_to_me():
    outcome = _email(_email_facts(direct_to_me=False, stakeholder_matter_ids=[3]))
    assert (outcome.state, outcome.rule_code, outcome.fast_lane) == ("queued", "E5", False)


@pytest.mark.parametrize(
    "labels",
    [None, LABELS_TODO, {"action_type": "需要会议", "action_required": False}],
)
def test_e6_direct_mail_needing_action_is_queued(labels):
    assert _email(_email_facts(), labels).rule_code == "E6"


def test_e7_everything_else_is_ignored():
    assert _email(_email_facts(direct_to_me=False)) == ("done", "E7", "ignore", None, False)
    # 直接发给我，但标签说不用动手
    no_action = {"action_type": "其他", "action_required": False}
    assert _email(_email_facts(), no_action).rule_code == "E7"


@pytest.mark.parametrize(
    "facts, fast",
    [
        ({"importance_high": True, "stakeholder_matter_ids": [2]}, True),
        ({"core_stakeholder_matter_ids": [2], "stakeholder_matter_ids": [2]}, True),
        ({"p0_matter_ids": [4], "stakeholder_matter_ids": [4]}, True),
        ({"stakeholder_matter_ids": [2]}, False),
        ({}, False),
        # 快速通道要求直接发给我
        ({"direct_to_me": False, "importance_high": True, "stakeholder_matter_ids": [2]}, False),
        # 陌生人：收件人和「重要」都由发件人自己定，不够进快速通道
        ({"importance_high": True}, False),
    ],
)
def test_email_fast_lane(facts, fast):
    assert _email(_email_facts(**facts)).fast_lane is fast


# ── Teams 规则表 ────────────────────────────────────────────────────────────


def test_t1_linked_conversation_is_queued():
    outcome = _teams(_teams_facts(linked_matter_ids=[5]))
    assert (outcome.state, outcome.rule_code) == ("queued", "T1")


@pytest.mark.parametrize("reason", ["watched_conversation", "mention", "direct_message"])
def test_t2_trigger_reasons_are_queued(reason):
    assert _teams(_teams_facts(teams_trigger_reason=reason)).rule_code == "T2"


@pytest.mark.parametrize("reason", ["no_trigger_rule", "policy_disabled", None])
def test_t3_everything_else_is_ignored(reason):
    assert _teams(_teams_facts(teams_trigger_reason=reason)) == ("done", "T3", "ignore", None, False)


@pytest.mark.parametrize(
    "facts, fast",
    [
        ({"teams_trigger_reason": "mention", "importance_high": True}, True),
        ({"teams_trigger_reason": "direct_message", "p0_matter_ids": [1], "linked_matter_ids": [1]}, True),
        ({"teams_trigger_reason": "mention"}, False),
        ({"teams_trigger_reason": "watched_conversation", "importance_high": True}, False),
    ],
)
def test_teams_fast_lane(facts, fast):
    assert _teams(_teams_facts(**facts)).fast_lane is fast


# ── 落库 ────────────────────────────────────────────────────────────────────


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    return path


def _insert(path, ref: int, facts: dict, *, source_kind="email", created_at=NOW - 60_000) -> int:
    source_ref = str(ref) if source_kind == "email" else f"acct|19:c@thread.v2|{ref}"
    with sqlite3.connect(path) as conn:
        return int(
            conn.execute(
                "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, occurred_at, "
                "facts_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                (source_kind, source_ref, f"{source_kind}:{ref}", created_at, json.dumps(facts),
                 created_at, created_at),
            ).lastrowid
        )


def _labels(path, internal_id: int, labels: dict, status: str = "success") -> None:
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO llm_processing (internal_id, status, labels_json) VALUES (?,?,?)",
            (internal_id, status, json.dumps(labels, ensure_ascii=False)),
        )


def _row(path, intake_id: int) -> dict:
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return dict(conn.execute("SELECT * FROM matter_intake WHERE id=?", (intake_id,)).fetchone())


def test_stranger_marked_important_is_queued_but_not_fast():
    outcome = _email(_email_facts(importance_high=True))
    assert (outcome.state, outcome.rule_code, outcome.fast_lane) == ("queued", "E6", False)


def test_known_sender_marked_important_takes_the_fast_lane():
    outcome = _email(_email_facts(importance_high=True, stakeholder_matter_ids=[2]))
    assert (outcome.state, outcome.rule_code, outcome.fast_lane) == ("queued", "E5", True)


def test_screen_writes_rule_results_and_leaves_e0_pending(db):
    matter = MatterService(MatterRepository(db)).create_matter(
        {"title": "订阅线程"}, idempotency_key="m", source="desktop_ui"
    )["matter"]
    attach = _insert(db, 1, _email_facts(thread_subscribed_matter_ids=[matter["id"]]))
    waiting = _insert(db, 2, _email_facts(llm_expected=True), created_at=NOW - 1000)
    fast = _insert(db, 3, _email_facts(importance_high=True, stakeholder_matter_ids=[matter["id"]]))
    stranger = _insert(db, 5, _email_facts(importance_high=True))
    ignored = _insert(db, 4, _email_facts(direct_to_me=False))

    counts = screen_pending_intakes(db, now_ms=NOW)

    assert counts == {"done": 2, "queued": 2, "fast_lane": 1, "waiting": 1}
    row = _row(db, attach)
    assert (row["state"], row["rule_code"], row["verdict"], row["verdict_by"], row["matter_id"]) == (
        "done", "E1", "attach", "rule", matter["id"]
    )
    assert row["decided_at"] == NOW
    assert _row(db, waiting)["state"] == "pending"
    row = _row(db, fast)
    assert (row["state"], row["rule_code"], row["fast_lane"], row["verdict"], row["decided_at"]) == (
        "queued", "E5", 1, None, None
    )
    assert (_row(db, stranger)["state"], _row(db, stranger)["fast_lane"]) == ("queued", 0)
    assert (_row(db, ignored)["state"], _row(db, ignored)["verdict"]) == ("done", "ignore")


def test_screen_reads_labels_only_when_preprocessing_succeeded(db):
    ok = _insert(db, 11, _email_facts(llm_expected=True))
    failed = _insert(db, 12, _email_facts(llm_expected=True))
    _labels(db, 11, LABELS_FYI)
    _labels(db, 12, LABELS_FYI, status="failed")

    screen_pending_intakes(db, now_ms=NOW)

    assert _row(db, ok)["rule_code"] == "E4"
    # 失败的预处理不算有标签：还在 10 分钟内，继续等
    assert _row(db, failed)["state"] == "pending"


def test_screen_skips_rows_already_moved_elsewhere(db, monkeypatch):
    """条件更新带原状态：读出来之后、写回之前被别处改成 expired 的行不被覆盖。"""
    intake = _insert(db, 21, _email_facts())
    original = intake_module.evaluate_intake_rules

    def racing(*args, **kwargs):
        with sqlite3.connect(db) as other:
            other.execute("UPDATE matter_intake SET state='expired' WHERE id=?", (intake,))
        return original(*args, **kwargs)

    monkeypatch.setattr(intake_module, "evaluate_intake_rules", racing)
    counts = screen_pending_intakes(db, now_ms=NOW)
    assert counts["queued"] == 0
    assert _row(db, intake)["state"] == "expired"


def test_screen_handles_teams_rows(db):
    queued = _insert(db, 31, _teams_facts(teams_trigger_reason="mention"), source_kind="teams")
    ignored = _insert(db, 32, _teams_facts(), source_kind="teams")
    screen_pending_intakes(db, now_ms=NOW)
    assert (_row(db, queued)["state"], _row(db, queued)["rule_code"]) == ("queued", "T2")
    assert (_row(db, ignored)["state"], _row(db, ignored)["rule_code"]) == ("done", "T3")


def _meeting(path, internal_id: int) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute(
            "INSERT INTO email_meeting (internal_id, ical_uid, method, created_at, updated_at) "
            "VALUES (?, 'uid-1@example.test', 'REQUEST', 1, 1)",
            (internal_id,),
        )


@pytest.mark.parametrize(("synced", "state", "code"), [(True, "done", "E8"), (False, "queued", "E6")])
def test_meeting_mail_is_left_to_the_calendar(db, monkeypatch, synced, state, code):
    """日历同步关着时没有日程信号，会议邮件照旧分诊。"""
    monkeypatch.setattr("src.config.config.calendar_caldav_sync_enabled", synced)
    meeting = _insert(db, 41, _email_facts())
    _meeting(db, 41)
    plain = _insert(db, 42, _email_facts())
    screen_pending_intakes(db, now_ms=NOW)
    assert (_row(db, meeting)["state"], _row(db, meeting)["rule_code"]) == (state, code)
    assert _row(db, plain)["rule_code"] == "E6"


def test_meeting_mail_in_a_subscribed_thread_still_goes_to_its_matter(db, monkeypatch):
    monkeypatch.setattr("src.config.config.calendar_caldav_sync_enabled", True)
    matter = MatterService(MatterRepository(db)).create_matter(
        {"title": "订阅线程"}, idempotency_key="m", source="desktop_ui"
    )["matter"]
    intake = _insert(db, 43, _email_facts(thread_subscribed_matter_ids=[matter["id"]]))
    _meeting(db, 43)
    screen_pending_intakes(db, now_ms=NOW)
    assert (_row(db, intake)["rule_code"], _row(db, intake)["verdict"]) == ("E1", "attach")


@pytest.mark.parametrize(("synced", "inserted"), [(True, 1), (False, 2)])
def test_lookback_leaves_meeting_mail_to_the_calendar(db, monkeypatch, synced, inserted):
    monkeypatch.setattr("src.config.config.calendar_caldav_sync_enabled", synced)
    with sqlite3.connect(db) as conn:
        conn.executemany(
            "INSERT INTO email_metadata (internal_id, message_id, sender, to_addr, created_at, updated_at) "
            "VALUES (?, ?, 'amy@example.test', 'me@example.test', 1, 1)",
            [(51, "<51@example.test>"), (52, "<52@example.test>")],
        )
    _meeting(db, 51)
    counts = queue_backlog_intakes(
        db, emails=[(51, NOW - 2000), (52, NOW - 1000)], teams=[], now_ms=NOW, limit=10
    )
    assert counts["inserted"] == inserted
