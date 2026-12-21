"""建规则、撤销、列表、清理（契约 3.9、第 7、8 节、12.1）。"""

from __future__ import annotations

import json
import sqlite3
import time

import pytest

import src.standing_rules.service as service_mod
from src.services import scheduled_send
from src.standing_rules.models import MAX_ACTIVE_RULES
from src.standing_rules.service import StandingRuleError, purge_expired
from tests.standing_rules._helpers import (
    EXTERNAL,
    INTERNAL,
    INTERNAL_2,
    add_agent,
    add_matter,
    count,
    make_rule,
    rows,
)

DAY_MS = 24 * 3600 * 1000


def _code(excinfo) -> str:
    return excinfo.value.code


# ── 建：档位 ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("level", ["allow", "allow_if"])
def test_release_levels_are_refused_for_classes_that_cannot_be_released(svc, db_path, level):
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, level=level, action_class="teams.send")
    assert _code(exc) == "E_RULE_LEVEL_NOT_ALLOWED"
    assert count(db_path, "standing_rule") == 0


def test_unknown_level_is_invalid(svc, db_path):
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, level="sometimes")
    assert _code(exc) == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0


@pytest.mark.parametrize("level", ["deny", "ask"])
def test_deny_and_ask_are_accepted(svc, events, level):
    rule = make_rule(svc, level=level)
    assert rule["level"] == level
    assert rule["hit_count"] == 0 and rule["revoked_at"] is None
    assert events == [("standing_rule.changed", {"rule_id": rule["id"], "change": "created"})]


# ── 建：范围引用 ──────────────────────────────────────────────────────────────


def test_matter_scope_must_reference_a_live_matter(svc, db_path):
    deleted = add_matter(db_path, "MAT-T-DEL", deleted=True)
    for matter_id in (deleted, 99999):
        with pytest.raises(StandingRuleError) as exc:
            make_rule(svc, scope_kind="matter", scope_matter_id=matter_id)
        assert _code(exc) == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0
    live = add_matter(db_path, "MAT-T-LIVE")
    rule = make_rule(svc, scope_kind="matter", scope_matter_id=live)
    assert rule["scope_matter_id"] == live
    assert rule["scope_matter_public_id"] == "MAT-T-LIVE"


def test_agent_scope_must_reference_an_existing_agent(svc, db_path):
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, scope_kind="agent", scope_agent_id="ghost")
    assert _code(exc) == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0
    add_agent(db_path, "agent-a")
    assert make_rule(svc, scope_kind="agent", scope_agent_id="agent-a")["scope_agent_id"] == "agent-a"


@pytest.mark.parametrize(
    "overrides",
    [
        {"scope_kind": "global", "scope_matter_id": 1},
        {"scope_kind": "global", "scope_agent_id": "agent-a"},
        {"scope_kind": "matter"},
        {"scope_kind": "agent"},
        {"scope_kind": "agent", "scope_agent_id": "agent-a", "scope_matter_id": 1},
        {"scope_kind": "everywhere"},
        {"action_class": "email.send"},
        {"created_via": "model"},
        {"created_via": "approval_card", "created_ref": "发给 Ann 的那封"},
    ],
)
def test_malformed_fields_are_invalid(svc, db_path, overrides):
    add_agent(db_path, "agent-a")
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, **overrides)
    assert _code(exc) == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0


def test_created_ref_keeps_only_the_tool_call_id(svc, db_path):
    rule = make_rule(svc, created_via="approval_card", created_ref="toolu_01AbC-9.x:y")
    stored = rows(db_path, "SELECT created_ref, created_via FROM standing_rule WHERE id = ?", (rule["id"],))
    assert dict(stored[0]) == {"created_ref": "toolu_01AbC-9.x:y", "created_via": "approval_card"}


# ── 建：收件人 ────────────────────────────────────────────────────────────────


def test_recipients_are_normalized_deduped_and_sorted(svc, db_path):
    rule = make_rule(
        svc,
        recipients=[" Bob <BOB@corp.example.test> ", INTERNAL.upper(), "bob@corp.example.test"],
    )
    assert rule["recipients"] == [INTERNAL, INTERNAL_2]
    stored = rows(db_path, "SELECT recipients_json FROM standing_rule")[0]["recipients_json"]
    assert json.loads(stored) == [INTERNAL, INTERNAL_2]


@pytest.mark.parametrize(
    "recipients",
    [
        ["ann"],
        [INTERNAL, "<b>x</b>@corp.example.test"],
        [f"user{i}@corp.example.test" for i in range(21)],
    ],
)
def test_bad_or_too_many_recipients_are_invalid(svc, db_path, recipients):
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, recipients=recipients)
    assert _code(exc) == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0


def test_twenty_recipients_are_fine(svc):
    rule = make_rule(svc, recipients=[f"user{i}@corp.example.test" for i in range(20)])
    assert len(rule["recipients"]) == 20


def test_recipients_only_make_sense_for_mail(svc, db_path):
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, action_class="teams.send", recipients=[INTERNAL])
    assert _code(exc) == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0


def test_empty_recipient_list_means_unrestricted(svc):
    assert make_rule(svc, recipients=[])["recipients"] is None


def test_error_messages_do_not_echo_addresses(svc):
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, recipients=[INTERNAL, "secret-name@@corp.example.test"])
    assert "secret-name" not in exc.value.message


# ── 建：去重和上限 ────────────────────────────────────────────────────────────


def test_duplicate_of_a_live_rule_is_refused(svc, db_path):
    make_rule(svc, recipients=[INTERNAL, INTERNAL_2])
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, recipients=[INTERNAL_2, f"Ann <{INTERNAL.upper()}>"])
    assert _code(exc) == "E_RULE_DUPLICATE"
    assert count(db_path, "standing_rule") == 1


def test_rules_that_differ_in_one_field_are_not_duplicates(svc, db_path):
    add_agent(db_path, "agent-a")
    make_rule(svc)
    make_rule(svc, level="ask")
    make_rule(svc, action_class="email.send.external")
    make_rule(svc, recipients=[INTERNAL])
    make_rule(svc, scope_kind="agent", scope_agent_id="agent-a")
    assert count(db_path, "standing_rule") == 5


def test_revoked_rule_can_be_recreated(svc, db_path):
    rule = make_rule(svc)
    svc.revoke_rule(rule["id"])
    assert make_rule(svc)["id"] != rule["id"]


def test_active_rule_limit(svc, db_path):
    for i in range(MAX_ACTIVE_RULES):
        make_rule(svc, recipients=[f"user{i}@corp.example.test"])
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, recipients=["one-more@corp.example.test"])
    assert _code(exc) == "E_RULE_LIMIT"
    assert count(db_path, "standing_rule") == MAX_ACTIVE_RULES
    # 撤一条就有位置了：上限只数有效规则。
    first = rows(db_path, "SELECT id FROM standing_rule ORDER BY id LIMIT 1")[0]["id"]
    svc.revoke_rule(first)
    make_rule(svc, recipients=["one-more@corp.example.test"])


# ── 撤销 ────────────────────────────────────────────────────────────────────


def _queue_row(db_path: str, schedule_id: str, hit_id: int, *, status: str = "pending", basis: str = "rule"):
    now = time.time()
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT INTO email_scheduled_send (schedule_id, internal_id, request_json, send_at, "
        "status, created_at, updated_at, release_basis, release_hit_id) "
        "VALUES (?, -1, ?, ?, ?, ?, ?, ?, ?)",
        (
            schedule_id,
            json.dumps({"internal_id": -1, "mode": "new", "to": INTERNAL, "subject": "周报"}),
            now + 60,
            status,
            now,
            now,
            basis,
            hit_id,
        ),
    )
    conn.commit()
    conn.close()


def _allowed_hit(db_path: str, rule_id: int, key: str) -> int:
    conn = sqlite3.connect(db_path)
    cur = conn.execute(
        "INSERT INTO standing_rule_hit (basis, rule_id, outcome, action_class, tool_name, "
        "context_mode, tool_call_id, content_hash, idempotency_key, created_at, schedule_id) "
        "VALUES ('rule', ?, 'allowed', 'email.send.internal', 'email_prepare_send', "
        "'manual_chat', ?, ?, ?, ?, ?)",
        (rule_id, f"call-{key}", "b" * 64, key, int(time.time() * 1000), f"sch-{key}"),
    )
    conn.commit()
    conn.close()
    return int(cur.lastrowid)


@pytest.fixture()
def reported(monkeypatch):
    calls: list = []
    monkeypatch.setattr(
        service_mod, "report_cancelled_releases", lambda db, items: calls.append(list(items))
    )
    return calls


def test_revoke_sets_revoked_at_and_cancels_the_rules_queued_releases(svc, db_path, events, reported):
    rule = make_rule(svc)
    other = make_rule(svc, level="ask")
    hit = _allowed_hit(db_path, rule["id"], "k1")
    sent_hit = _allowed_hit(db_path, rule["id"], "k2")
    other_hit = _allowed_hit(db_path, other["id"], "k3")
    _queue_row(db_path, "sch-k1", hit)
    _queue_row(db_path, "sch-k2", sent_hit, status="sending")
    _queue_row(db_path, "sch-k3", other_hit)
    events.clear()

    revoked, cancelled = svc.revoke_rule(rule["id"])

    assert revoked["revoked_at"] is not None
    assert cancelled == ["sch-k1"]
    state = {
        r["schedule_id"]: (r["status"], r["cancel_reason"])
        for r in rows(db_path, "SELECT schedule_id, status, cancel_reason FROM email_scheduled_send")
    }
    assert state == {
        "sch-k1": ("cancelled", "rule_revoked"),
        "sch-k2": ("sending", None),
        "sch-k3": ("pending", None),
    }
    assert [[item.schedule_id for item in batch] for batch in reported] == [["sch-k1"]]
    assert events == [("standing_rule.changed", {"rule_id": rule["id"], "change": "revoked"})]


def test_revoke_is_idempotent(svc, db_path, events, reported):
    rule = make_rule(svc)
    first, _ = svc.revoke_rule(rule["id"])
    events.clear()
    again, cancelled = svc.revoke_rule(rule["id"])
    assert again["revoked_at"] == first["revoked_at"]
    assert cancelled == [] and events == [] and reported == []


def test_revoke_unknown_rule_is_not_found(svc):
    with pytest.raises(StandingRuleError) as exc:
        svc.revoke_rule(424242)
    assert _code(exc) == "E_NOT_FOUND"


def test_failed_revoke_rolls_back_both_sides_and_reports_nothing(svc, db_path, events, reported, monkeypatch):
    rule = make_rule(svc)
    hit = _allowed_hit(db_path, rule["id"], "k1")
    _queue_row(db_path, "sch-k1", hit)
    events.clear()

    def broken_commit(conn):
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(service_mod, "_commit", broken_commit)
    with pytest.raises(sqlite3.OperationalError):
        svc.revoke_rule(rule["id"])

    assert rows(db_path, "SELECT revoked_at FROM standing_rule")[0]["revoked_at"] is None
    assert rows(db_path, "SELECT status FROM email_scheduled_send")[0]["status"] == "pending"
    assert reported == [] and events == []


def test_revoke_reports_after_commit_with_the_real_reporter(svc, db_path, monkeypatch):
    """不桩 report_cancelled_releases：撤回的那一行真的发出事件（提交之后）。"""
    published: list = []
    monkeypatch.setattr(scheduled_send, "safe_publish", lambda event, **kw: published.append(event))
    rule = make_rule(svc)
    _queue_row(db_path, "sch-k1", _allowed_hit(db_path, rule["id"], "k1"))
    svc.revoke_rule(rule["id"])
    assert published == ["email.send.cancelled"]


# ── 列表 ────────────────────────────────────────────────────────────────────


def test_list_splits_live_and_recently_revoked(svc, db_path):
    live = make_rule(svc)
    recent = make_rule(svc, level="ask")
    old = make_rule(svc, action_class="teams.send")
    svc.revoke_rule(recent["id"])
    svc.revoke_rule(old["id"])
    conn = sqlite3.connect(db_path)
    conn.execute(
        "UPDATE standing_rule SET revoked_at = ? WHERE id = ?",
        (int(time.time() * 1000) - 31 * DAY_MS, old["id"]),
    )
    conn.commit()
    conn.close()

    data = svc.list_rules()
    assert [r["id"] for r in data["items"]] == [live["id"]]
    assert [r["id"] for r in data["revoked"]] == [recent["id"]]


# ── 清理 ────────────────────────────────────────────────────────────────────


def test_purge_drops_old_hits_and_long_revoked_rules(svc, db_path):
    now = int(time.time() * 1000)
    keep = make_rule(svc)
    gone = make_rule(svc, level="ask")
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE standing_rule SET revoked_at = ? WHERE id = ?", (now - 31 * DAY_MS, gone["id"]))
    for tool_call_id, age_days in (("old", 91), ("new", 89)):
        conn.execute(
            "INSERT INTO standing_rule_hit (basis, rule_id, outcome, action_class, tool_name, "
            "context_mode, tool_call_id, created_at) VALUES ('rule', ?, 'denied', "
            "'email.send.internal', 'email_prepare_send', 'manual_chat', ?, ?)",
            (keep["id"], tool_call_id, now - age_days * DAY_MS),
        )
    conn.commit()
    purge_expired(conn, now)
    conn.commit()
    conn.close()

    assert [r["id"] for r in rows(db_path, "SELECT id FROM standing_rule")] == [keep["id"]]
    assert [r["tool_call_id"] for r in rows(db_path, "SELECT tool_call_id FROM standing_rule_hit")] == ["new"]


def test_purge_runs_inside_service_writes(svc, db_path):
    now = int(time.time() * 1000)
    old = make_rule(svc, level="ask")
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE standing_rule SET revoked_at = ? WHERE id = ?", (now - 31 * DAY_MS, old["id"]))
    conn.commit()
    conn.close()
    service_mod._last_purge_ms.clear()
    make_rule(svc)
    assert old["id"] not in [r["id"] for r in rows(db_path, "SELECT id FROM standing_rule")]


def test_deny_rule_for_external_recipients_is_fine(svc):
    """「不做」「先问我」对外部收件人也能建（放行档才有 F5）。"""
    assert make_rule(svc, action_class="email.send.external", recipients=[EXTERNAL])["recipients"] == [EXTERNAL]
