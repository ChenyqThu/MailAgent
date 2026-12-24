"""判定（契约 5.2 第 1 到 5、7 步，5.6，6.1，6.2）。收紧批只有 deny / ask / none。"""

from __future__ import annotations

import itertools
import sqlite3
import threading
import time

import pytest

import src.standing_rules.service as service_mod
from tests.standing_rules._helpers import (
    EXTERNAL,
    INTERNAL,
    INTERNAL_2,
    add_agent,
    add_matter,
    add_session,
    count,
    email_request,
    make_rule,
    rows,
    tool_request,
)


def _hits(db_path):
    return [dict(r) for r in rows(db_path, "SELECT * FROM standing_rule_hit ORDER BY id")]


def _rule(db_path, rule_id):
    return dict(rows(db_path, "SELECT * FROM standing_rule WHERE id = ?", (rule_id,))[0])


def _mail(*to):
    return {"to": list(to), "cc": [], "bcc": [], "internalId": None}


# ── 第 1、2 步：不去问的情形 ────────────────────────────────────────────────


@pytest.mark.parametrize("mode", ["matter_followup", "contact_governance"])
def test_non_evaluated_modes_answer_none_without_records(svc, db_path, mode):
    make_rule(svc)
    verdict = svc.evaluate(email_request(context_mode=mode))
    assert verdict["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 0


def test_unknown_mode_is_treated_as_untrusted_trigger(svc, db_path):
    make_rule(svc)
    verdict = svc.evaluate(email_request(context_mode="something_new"))
    assert verdict["decision"] == "deny"
    assert _hits(db_path)[0]["context_mode"] == "untrusted_trigger"


@pytest.mark.parametrize("mode", ["manual_chat", "untrusted_trigger", "cron_headless", "im_chat"])
def test_every_evaluated_mode_is_judged(svc, mode):
    make_rule(svc)
    assert svc.evaluate(email_request(context_mode=mode))["decision"] == "deny"


def test_unmapped_tool_answers_none(svc, db_path):
    make_rule(svc)
    verdict = svc.evaluate(tool_request("email_draft_reply", _mail(INTERNAL)))
    assert verdict["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 0


def test_computer_use_stopping_before_submit_answers_none(svc, db_path):
    make_rule(svc, action_class="browser.submit")
    for payload in ({"stopBeforeSubmit": True}, None, {}):
        assert svc.evaluate(tool_request("computer_use_run", payload))["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 0
    verdict = svc.evaluate(tool_request("computer_use_run", {"stopBeforeSubmit": False}))
    assert verdict["decision"] == "deny"


def test_zero_rules_answers_none(svc, db_path):
    verdict = svc.evaluate(email_request())
    assert verdict == {
        "decision": "none",
        "basis": None,
        "ruleId": None,
        "grantId": None,
        "hitId": None,
        "floor": None,
        "windowSeconds": None,
    }
    assert count(db_path, "standing_rule_hit") == 0


# ── 第 4、5 步：deny、ask ───────────────────────────────────────────────────


def test_deny_writes_denied_and_counts(svc, db_path, events):
    rule = make_rule(svc)
    events.clear()
    verdict = svc.evaluate(email_request(session_id=None, job_id=7, agent_id="agent-a"))
    hits = _hits(db_path)
    assert verdict == {
        "decision": "deny",
        "basis": "rule",
        "ruleId": rule["id"],
        "grantId": None,
        "hitId": hits[0]["id"],
        "floor": None,
        "windowSeconds": None,
    }
    assert len(hits) == 1
    hit = hits[0]
    assert (hit["outcome"], hit["basis"], hit["rule_id"], hit["grant_id"]) == (
        "denied", "rule", rule["id"], None
    )
    assert (hit["tool_name"], hit["action_class"], hit["job_id"], hit["agent_id"]) == (
        "email_prepare_send", "email.send.internal", 7, "agent-a"
    )
    assert hit["recipients_json"] == f'["{INTERNAL}"]'
    stored = _rule(db_path, rule["id"])
    assert stored["hit_count"] == 1 and stored["last_hit_at"] == hit["created_at"]
    assert events == [
        ("standing_rule.hit", {"hit_id": hit["id"], "rule_id": rule["id"], "grant_id": None, "outcome": "denied"})
    ]


def test_ask_writes_asked(svc, db_path):
    rule = make_rule(svc, level="ask", action_class="teams.send")
    verdict = svc.evaluate(tool_request("teams_prepare_send"))
    assert (verdict["decision"], verdict["ruleId"]) == ("ask", rule["id"])
    assert [h["outcome"] for h in _hits(db_path)] == ["asked"]
    assert _rule(db_path, rule["id"])["hit_count"] == 1


def test_deny_wins_over_ask(svc, db_path):
    make_rule(svc, level="ask")
    deny = make_rule(svc, level="deny", recipients=[INTERNAL])
    verdict = svc.evaluate(email_request())
    assert (verdict["decision"], verdict["ruleId"]) == ("deny", deny["id"])
    assert [h["outcome"] for h in _hits(db_path)] == ["denied"]


def test_rule_for_another_class_does_not_match(svc, db_path):
    make_rule(svc, action_class="email.send.external")
    assert svc.evaluate(email_request())["decision"] == "none"
    assert svc.evaluate(email_request(payload=_mail(EXTERNAL), tool_call_id="c2"))["decision"] == "deny"


# ── 作用范围 ────────────────────────────────────────────────────────────────


def test_matter_scope_matches_only_a_session_anchored_on_that_matter(svc, db_path, chat_db_path):
    matter = add_matter(db_path, "MAT-T-1")
    other = add_matter(db_path, "MAT-T-2")
    make_rule(svc, scope_kind="matter", scope_matter_id=matter)
    anchored = add_session(chat_db_path, anchor_type="matter", anchor_id=matter)
    elsewhere = add_session(chat_db_path, anchor_type="matter", anchor_id=other)
    plain = add_session(chat_db_path)

    assert svc.evaluate(email_request(session_id=anchored, tool_call_id="a"))["decision"] == "deny"
    for i, session_id in enumerate((elsewhere, plain, None, 99999)):
        assert svc.evaluate(email_request(session_id=session_id, tool_call_id=f"n{i}"))["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 1


def test_matter_scope_does_not_match_when_the_chat_db_cannot_be_read(db_path, tmp_path, events):
    from src.standing_rules.service import StandingRuleService

    matter = add_matter(db_path)
    broken = StandingRuleService(db_path, chat_db_path=str(tmp_path / "missing.db"))
    make_rule(broken, scope_kind="matter", scope_matter_id=matter)
    assert broken.evaluate(email_request(session_id=1))["decision"] == "none"

    garbage = tmp_path / "garbage.db"
    garbage.write_bytes(b"not a sqlite file at all" * 100)
    broken2 = StandingRuleService(db_path, chat_db_path=str(garbage))
    assert broken2.evaluate(email_request(session_id=1))["decision"] == "none"
    assert not (tmp_path / "missing.db").exists()


def test_agent_scope_matches_only_that_agent(svc, db_path):
    add_agent(db_path, "agent-a")
    add_agent(db_path, "agent-b")
    make_rule(svc, scope_kind="agent", scope_agent_id="agent-a", level="ask")
    assert svc.evaluate(email_request(agent_id="agent-a", tool_call_id="1"))["decision"] == "ask"
    assert svc.evaluate(email_request(agent_id="agent-b", tool_call_id="2"))["decision"] == "none"
    assert svc.evaluate(email_request(agent_id=None, tool_call_id="3"))["decision"] == "none"


def test_global_scope_matches_everywhere(svc, chat_db_path):
    make_rule(svc, level="ask")
    session = add_session(chat_db_path, origin="agent", anchor_type="email", anchor_id=3)
    assert svc.evaluate(email_request(session_id=session, agent_id="x"))["decision"] == "ask"


# ── 收件人 ──────────────────────────────────────────────────────────────────


def test_internal_or_external_by_recipients(svc, db_path):
    make_rule(svc, action_class="email.send.external", level="deny")
    make_rule(svc, action_class="email.send.internal", level="ask")
    assert svc.evaluate(email_request(payload=_mail(INTERNAL, INTERNAL_2), tool_call_id="1"))["decision"] == "ask"
    assert svc.evaluate(email_request(payload=_mail(INTERNAL, EXTERNAL), tool_call_id="2"))["decision"] == "deny"


def test_empty_self_addresses_make_everything_external(svc, monkeypatch):
    monkeypatch.setattr(service_mod, "_resolve_self_addresses", lambda conn: frozenset())
    make_rule(svc, action_class="email.send.external")
    assert svc.evaluate(email_request(payload=_mail(INTERNAL)))["decision"] == "deny"


def test_recipient_list_rule_matches_when_any_recipient_is_listed(svc, db_path):
    """收紧类规则带清单：任一收件人在清单里就命中（抄送多一个人不能让「不做」失效）。"""
    rule = make_rule(svc, recipients=[INTERNAL])
    a_plus_c = svc.evaluate(email_request(payload=_mail(INTERNAL_2, f"Ann <{INTERNAL.upper()}>"), tool_call_id="1"))
    assert (a_plus_c["decision"], a_plus_c["ruleId"]) == ("deny", rule["id"])
    assert svc.evaluate(email_request(payload=_mail(INTERNAL_2), tool_call_id="2"))["decision"] == "none"


@pytest.mark.parametrize("payload", [_mail("not an address"), _mail(INTERNAL_2, "x@@y"), _mail()])
def test_recipient_list_rule_matches_when_unsure(svc, payload):
    """有解析不出的地址、或没有收件人：拿不准时从严，带清单的规则也算命中。"""
    make_rule(svc, action_class="email.send.external", recipients=[EXTERNAL], level="ask")
    assert svc.evaluate(email_request(payload=payload))["decision"] == "ask"


def test_internal_deny_hits_a_mixed_mail(svc, db_path):
    rule = make_rule(svc, action_class="email.send.internal", level="deny")
    verdict = svc.evaluate(email_request(payload=_mail(INTERNAL, EXTERNAL)))
    assert (verdict["decision"], verdict["ruleId"]) == ("deny", rule["id"])
    assert _hits(db_path)[0]["action_class"] == "email.send.internal"


def test_external_ask_hits_a_mixed_mail_and_records_its_own_class(svc, db_path):
    rule = make_rule(svc, action_class="email.send.external", level="ask")
    verdict = svc.evaluate(email_request(payload=_mail(INTERNAL, EXTERNAL)))
    assert (verdict["decision"], verdict["ruleId"]) == ("ask", rule["id"])
    assert _hits(db_path)[0]["action_class"] == "email.send.external"


def test_mixed_mail_with_both_classes_of_rules_is_denied(svc, db_path):
    make_rule(svc, action_class="email.send.external", level="ask")
    deny = make_rule(svc, action_class="email.send.internal", level="deny")
    verdict = svc.evaluate(email_request(payload=_mail(INTERNAL, EXTERNAL)))
    assert (verdict["decision"], verdict["ruleId"]) == ("deny", deny["id"])
    assert [(h["outcome"], h["action_class"]) for h in _hits(db_path)] == [("denied", "email.send.internal")]


def test_external_rule_does_not_hit_an_all_internal_mail(svc):
    make_rule(svc, action_class="email.send.external")
    assert svc.evaluate(email_request(payload=_mail(INTERNAL, INTERNAL_2)))["decision"] == "none"


def test_internal_rule_does_not_hit_an_all_external_or_unparsable_mail(svc):
    make_rule(svc, action_class="email.send.internal")
    assert svc.evaluate(email_request(payload=_mail(EXTERNAL, "garbage"), tool_call_id="1"))["decision"] == "none"
    assert svc.evaluate(email_request(payload=_mail(), tool_call_id="2"))["decision"] == "none"


def test_write_phase_rereads_rules_of_both_mail_classes(svc, db_path, monkeypatch):
    """只读阶段命中的是外部类，写阶段也要读到它（不能只按 derive 出的类别重读）。"""
    rule = make_rule(svc, action_class="email.send.external", level="deny")
    calls: list[tuple] = []
    real = service_mod.StandingRuleService._load_live_rules

    def spy(conn, classes):
        calls.append(tuple(classes))
        return real(conn, classes)

    monkeypatch.setattr(service_mod.StandingRuleService, "_load_live_rules", staticmethod(spy))
    verdict = svc.evaluate(email_request(payload=_mail(INTERNAL, EXTERNAL)))
    assert (verdict["decision"], verdict["ruleId"]) == ("deny", rule["id"])
    assert calls == [("email.send.internal", "email.send.external")] * 2


# ── fullAccess、phase ───────────────────────────────────────────────────────


def test_full_access_skips_ask_without_record_or_count(svc, db_path):
    rule = make_rule(svc, level="ask")
    verdict = svc.evaluate(email_request(full_access=True))
    assert verdict["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 0
    assert _rule(db_path, rule["id"])["hit_count"] == 0


def test_full_access_does_not_soften_deny(svc, db_path):
    make_rule(svc, level="ask")
    make_rule(svc, level="deny")
    assert svc.evaluate(email_request(full_access=True))["decision"] == "deny"
    assert [h["outcome"] for h in _hits(db_path)] == ["denied"]


def test_resume_only_honours_deny(svc, db_path):
    ask = make_rule(svc, level="ask")
    verdict = svc.evaluate(email_request(phase="resume"))
    assert verdict["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 0
    assert _rule(db_path, ask["id"])["hit_count"] == 0
    # 暂停期间新建的「不做」在恢复那一轮立即生效。
    make_rule(svc, level="deny")
    assert svc.evaluate(email_request(phase="resume"))["decision"] == "deny"
    assert [h["outcome"] for h in _hits(db_path)] == ["denied"]


# ── 5.6：同一次调用判定两次 ───────────────────────────────────────────────────


@pytest.mark.parametrize("level", ["deny", "ask"])
def test_same_call_twice_records_once(svc, db_path, events, level):
    rule = make_rule(svc, level=level)
    events.clear()
    first = svc.evaluate(email_request(session_id=5, job_id=None))
    second = svc.evaluate(email_request(session_id=5, job_id=None))
    assert first == second
    assert count(db_path, "standing_rule_hit") == 1
    assert _rule(db_path, rule["id"])["hit_count"] == 1
    assert len(events) == 1


def test_same_call_id_in_another_session_or_job_is_another_call(svc, db_path):
    make_rule(svc)
    svc.evaluate(email_request(session_id=5))
    svc.evaluate(email_request(session_id=6))
    svc.evaluate(email_request(session_id=None, job_id=9))
    svc.evaluate(email_request(session_id=None, job_id=None))
    assert count(db_path, "standing_rule_hit") == 4


def test_first_then_resume_of_a_denied_call_records_once(svc, db_path):
    make_rule(svc)
    svc.evaluate(email_request())
    assert svc.evaluate(email_request(phase="resume"))["decision"] == "deny"
    assert count(db_path, "standing_rule_hit") == 1


# ── 收紧批永不放行 ──────────────────────────────────────────────────────────


def _insert_release_rule(db_path, level, action_class="email.send.internal", recipients=None):
    """绕过服务层，直接往表里塞放行档规则（模拟手工改库或放宽批的残留）。"""
    now = int(time.time() * 1000)
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT INTO standing_rule (action_class, level, scope_kind, recipients_json, digest, "
        "created_via, created_at, updated_at) VALUES (?, ?, 'global', ?, ?, 'settings', ?, ?)",
        (action_class, level, recipients, (level + action_class).ljust(64, "0")[:64], now, now),
    )
    conn.commit()
    conn.close()


_TOOLS = [
    ("email_prepare_send", _mail(INTERNAL)),
    ("email_prepare_send", _mail(EXTERNAL)),
    ("teams_prepare_send", None),
    ("calendar_event_delete", None),
    ("computer_use_run", {"stopBeforeSubmit": False}),
]


@pytest.mark.parametrize(
    ("tool", "mode", "phase", "full_access", "extra_rule"),
    list(
        itertools.product(
            range(len(_TOOLS)),
            ["manual_chat", "im_chat", "cron_headless", "bogus"],
            ["first", "resume"],
            [False, True],
            [None, "deny", "ask"],
        )
    ),
)
def test_never_allow_without_a_saved_session_even_with_release_rules(svc, db_path, tool, mode, phase, full_access, extra_rule):
    for action_class in ("email.send.internal", "email.send.external"):
        _insert_release_rule(db_path, "allow", action_class)
        _insert_release_rule(db_path, "allow_if", action_class, f'["{INTERNAL}","{EXTERNAL}"]')
    _insert_release_rule(db_path, "allow", "teams.send")
    if extra_rule:
        make_rule(svc, level=extra_rule, action_class="calendar.delete")
    tool_name, payload = _TOOLS[tool]
    verdict = svc.evaluate(
        tool_request(tool_name, payload, context_mode=mode, phase=phase, full_access=full_access)
    )
    assert verdict["decision"] != "allow"
    assert verdict["windowSeconds"] is None and verdict["grantId"] is None
    if tool_name != "calendar_event_delete" or extra_rule is None:
        assert verdict["decision"] == "none"
    outcomes = {h["outcome"] for h in _hits(db_path)}
    assert outcomes <= {"denied", "asked", "floored"}
    assert "allowed" not in outcomes


# ── 6.2：零规则不开写事务；事务里重读 ─────────────────────────────────────────


def _hold_write_lock(db_path):
    conn = sqlite3.connect(db_path, timeout=0.1, check_same_thread=False)
    conn.execute("BEGIN IMMEDIATE")
    return conn


def test_zero_rules_answers_in_time_while_another_writer_holds_the_lock(svc, db_path):
    blocker = _hold_write_lock(db_path)
    try:
        started = time.monotonic()
        verdict = svc.evaluate(email_request())
        elapsed = time.monotonic() - started
    finally:
        blocker.rollback()
        blocker.close()
    assert verdict["decision"] == "none"
    assert elapsed < 2.5


def test_rules_of_other_classes_also_stay_read_only(svc, db_path):
    make_rule(svc, action_class="teams.send")
    make_rule(svc, level="ask")
    blocker = _hold_write_lock(db_path)
    try:
        started = time.monotonic()
        mail = svc.evaluate(email_request(full_access=True))
        cal = svc.evaluate(tool_request("calendar_event_rsvp"))
        elapsed = time.monotonic() - started
    finally:
        blocker.rollback()
        blocker.close()
    assert mail["decision"] == "none" and cal["decision"] == "none"
    assert elapsed < 2.5


def test_with_a_matching_rule_the_lock_wait_is_bounded_and_fails_closed(svc, db_path):
    make_rule(svc)
    blocker = _hold_write_lock(db_path)
    try:
        started = time.monotonic()
        with pytest.raises(sqlite3.OperationalError):
            svc.evaluate(email_request())
        elapsed = time.monotonic() - started
    finally:
        blocker.rollback()
        blocker.close()
    # 上限是 2 秒，缺省要等 30 秒；共享的 CI 机器会把 2 秒拖到 4 秒左右。
    assert elapsed < 10
    assert count(db_path, "standing_rule_hit") == 0


def test_rule_revoked_after_the_read_phase_no_longer_hits(svc, db_path, monkeypatch):
    rule = make_rule(svc)
    real = service_mod.StandingRuleService._load_live_rules
    calls = {"n": 0}

    def revoke_between(conn, classes):
        calls["n"] += 1
        result = real(conn, classes)
        if calls["n"] == 1:
            # 只读阶段读到了规则；写事务开始之前它被另一个连接撤销。
            revoker = threading.Thread(target=svc.revoke_rule, args=(rule["id"],))
            revoker.start()
            revoker.join(timeout=10)
        return result

    monkeypatch.setattr(service_mod.StandingRuleService, "_load_live_rules", staticmethod(revoke_between))
    verdict = svc.evaluate(email_request())
    assert calls["n"] == 2
    assert verdict["decision"] == "none"
    assert count(db_path, "standing_rule_hit") == 0
    assert _rule(db_path, rule["id"])["hit_count"] == 0


# ── 6.2：记录先于回答 ──────────────────────────────────────────────────────


def test_commit_failure_means_no_answer_and_no_record(svc, db_path, events, monkeypatch):
    rule = make_rule(svc)
    events.clear()

    def broken_commit(conn):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(service_mod, "_commit", broken_commit)
    with pytest.raises(sqlite3.OperationalError):
        svc.evaluate(email_request())
    assert count(db_path, "standing_rule_hit") == 0
    assert _rule(db_path, rule["id"])["hit_count"] == 0
    assert events == []


def test_record_is_committed_before_the_answer_is_returned(svc, db_path, events, monkeypatch):
    make_rule(svc)
    seen: list[int] = []
    real_commit = service_mod._commit

    def commit_then_check(conn):
        real_commit(conn)
        # 另一个连接在提交之后、回答之前就能看见这条记录。
        seen.append(count(db_path, "standing_rule_hit"))

    monkeypatch.setattr(service_mod, "_commit", commit_then_check)
    verdict = svc.evaluate(email_request())
    assert verdict["decision"] == "deny"
    assert seen == [1]


def test_every_connection_of_a_judgement_waits_at_most_two_seconds(svc, monkeypatch):
    """只读阶段和写阶段等锁都不超过 2 秒：超过 Gateway 的 2.5 秒它已经出卡。"""
    make_rule(svc)
    seen: list[int] = []
    real = service_mod.StandingRuleService._connect

    def spy(self, busy_timeout_ms=30000):
        seen.append(busy_timeout_ms)
        return real(self, busy_timeout_ms)

    monkeypatch.setattr(service_mod.StandingRuleService, "_connect", spy)
    assert svc.evaluate(email_request())["decision"] == "deny"
    assert len(seen) == 2 and all(ms <= 2000 for ms in seen)
