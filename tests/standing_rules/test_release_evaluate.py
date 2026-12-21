# ruff: noqa: F811  — 夹具从 _release_env 按名字 import，用作参数时 ruff 当成重定义
"""放行判定：硬性清单 F1 到 F7、放行的「全部」匹配、先留痕再放行、重复判定（阶段 4 契约
4.4、4.5、5.2 第 6 步、5.4 后端一层、5.5、5.6、6.2）。

每条硬性清单的测试都有一条匹配的放行规则、其余判据全部满足，只差被测的那一条。
"""

from __future__ import annotations

import sqlite3
import time

import pytest

import src.standing_rules.service as service_mod
from src.standing_rules.models import RELEASE_RATE_PER_HOUR
from src.standing_rules.service import GatewayFacts, StandingRuleError
from tests.standing_rules._helpers import EXTERNAL, INTERNAL, INTERNAL_2, count, make_rule, rows
from tests.standing_rules._release_env import (  # noqa: F401  夹具
    CLEAN,
    _fresh_boot,
    add_clean_session,
    add_tool_call,
    chat_db_path,
    hits,
    mail_payload,
    mark_former,
    memory,
    received_from,
    release_request,
    sent_to,
)

EXTERNAL_2 = "dave@partner.example.test"


def _allow(svc, **kw):
    return make_rule(svc, level="allow", **kw)


def _insert_rule(db_path, level, action_class, recipients=None):
    """绕过服务层的校验直接写一条规则（模拟手工改库，或建立之后情况变了）。"""
    now = int(time.time() * 1000)
    conn = sqlite3.connect(db_path)
    cur = conn.execute(
        "INSERT INTO standing_rule (action_class, level, scope_kind, recipients_json, digest, "
        "created_via, created_at, updated_at) VALUES (?, ?, 'global', ?, ?, 'settings', ?, ?)",
        (action_class, level, recipients, (level + action_class + str(recipients)).ljust(64, "0")[:64], now, now),
    )
    conn.commit()
    conn.close()
    return int(cur.lastrowid)


def _floored(db_path, code):
    found = hits(db_path)
    assert [(h["outcome"], h["floor_code"]) for h in found] == [("floored", code)]
    return found[0]


def _assert_floor(verdict, code):
    assert verdict["decision"] == "none"
    assert verdict["floor"] == code
    assert verdict["windowSeconds"] is None


# ── 放行本身 ────────────────────────────────────────────────────────────────


def test_clean_session_internal_mail_is_released_and_recorded_first(svc, db_path, chat_db_path, events):
    rule = _allow(svc)
    session = add_clean_session(chat_db_path)
    events.clear()

    verdict = svc.evaluate(release_request(session, payload=mail_payload(INTERNAL, cc=(INTERNAL_2,))))

    assert verdict["decision"] == "allow"
    assert (verdict["basis"], verdict["ruleId"], verdict["grantId"]) == ("rule", rule["id"], None)
    assert verdict["windowSeconds"] == 60 and verdict["floor"] is None
    [hit] = hits(db_path)
    assert hit["id"] == verdict["hitId"]
    assert (hit["outcome"], hit["basis"], hit["rule_id"]) == ("allowed", "rule", rule["id"])
    assert (hit["content_hash"], hit["idempotency_key"]) == ("c" * 64, "idem-1")
    assert hit["consumed_at"] is None and hit["schedule_id"] is None
    assert rows(db_path, "SELECT hit_count FROM standing_rule")[0]["hit_count"] == 1
    assert events == [
        ("standing_rule.hit", {"hit_id": hit["id"], "rule_id": rule["id"], "grant_id": None, "outcome": "allowed"})
    ]


def test_window_comes_from_the_setting(svc, db_path, chat_db_path):
    from src.proactive.settings import save_proactive_settings

    save_proactive_settings(db_path, {"rule_send_window_seconds": 120})
    _allow(svc)
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path)))
    assert (verdict["decision"], verdict["windowSeconds"]) == ("allow", 120)


def test_record_is_committed_before_allow_is_answered(svc, db_path, chat_db_path, monkeypatch):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    seen = []
    real = service_mod._commit

    def commit_then_look(conn):
        real(conn)
        seen.append([h["outcome"] for h in hits(db_path)])

    monkeypatch.setattr(service_mod, "_commit", commit_then_look)
    assert svc.evaluate(release_request(session))["decision"] == "allow"
    assert seen == [["allowed"]]


def test_commit_failure_never_answers_allow(svc, db_path, chat_db_path, monkeypatch):
    _allow(svc)
    session = add_clean_session(chat_db_path)

    def broken(conn):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(service_mod, "_commit", broken)
    with pytest.raises(sqlite3.OperationalError):
        svc.evaluate(release_request(session))
    assert hits(db_path) == []


def test_release_needs_content_hash_and_idempotency_key(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    assert svc.evaluate(release_request(session, content_hash=None))["decision"] == "none"
    assert svc.evaluate(release_request(session, idempotency_key=None, tool_call_id="c2"))["decision"] == "none"
    assert hits(db_path) == []


# ── F1 到 F7 ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("tool", "action_class", "payload"),
    [
        ("teams_prepare_send", "teams.send", None),
        ("calendar_event_delete", "calendar.delete", None),
        ("computer_use_run", "browser.submit", {"stopBeforeSubmit": False}),
    ],
)
def test_f1_class_not_releasable(svc, db_path, chat_db_path, tool, action_class, payload):
    _insert_rule(db_path, "allow", action_class)
    session = add_clean_session(chat_db_path)
    verdict = svc.evaluate(
        release_request(session, tool_name=tool, payload=payload, content_hash="c" * 64)
    )
    _assert_floor(verdict, "class_not_releasable")
    _floored(db_path, "class_not_releasable")


@pytest.mark.parametrize("mode", ["untrusted_trigger", "cron_headless", "im_chat", "made_up"])
def test_f2_not_owner_present(svc, db_path, chat_db_path, mode):
    _allow(svc)
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path), context_mode=mode))
    _assert_floor(verdict, "not_owner_present")
    _floored(db_path, "not_owner_present")


@pytest.mark.parametrize(
    "session_columns",
    [
        {"anchor_type": "email", "anchor_id": 5},
        {"anchor_type": "matter", "anchor_id": 7},
        {"origin": "agent"},
        {"origin": "team"},
        {"origin": "group"},
        {"origin": "im"},
    ],
)
def test_f3_external_origin(svc, db_path, chat_db_path, session_columns):
    _allow(svc)
    session = add_clean_session(chat_db_path, **session_columns)
    _assert_floor(svc.evaluate(release_request(session)), "external_origin")
    _floored(db_path, "external_origin")


def test_f3_interactive_origin_is_fine(svc, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path, origin="interactive")
    assert svc.evaluate(release_request(session))["decision"] == "allow"


def test_f3_no_session_or_unknown_session(svc, db_path, chat_db_path):
    _allow(svc)
    _assert_floor(svc.evaluate(release_request(None)), "external_origin")
    _assert_floor(svc.evaluate(release_request(999, tool_call_id="c2")), "external_origin")
    assert [h["floor_code"] for h in hits(db_path)] == ["external_origin"] * 2


def test_f3_chat_db_unreadable(svc, db_path, tmp_path):
    _allow(svc)
    garbage = tmp_path / "broken.db"
    garbage.write_bytes(b"not a sqlite file" * 64)
    broken = service_mod.StandingRuleService(db_path, chat_db_path=str(garbage))
    _assert_floor(broken.evaluate(release_request(1)), "external_origin")
    missing = service_mod.StandingRuleService(db_path, chat_db_path=str(tmp_path / "nope.db"))
    _assert_floor(missing.evaluate(release_request(1, tool_call_id="c2")), "external_origin")


def test_f3_origin_or_anchor_columns_missing(svc, db_path, tmp_path):
    _allow(svc)
    old = str(tmp_path / "old_chat.db")
    conn = sqlite3.connect(old)
    conn.execute("CREATE TABLE ai_chat_sessions (id INTEGER PRIMARY KEY, title TEXT)")
    conn.execute("INSERT INTO ai_chat_sessions (id, title) VALUES (1, '会话')")
    conn.commit()
    conn.close()
    legacy = service_mod.StandingRuleService(db_path, chat_db_path=old)
    _assert_floor(legacy.evaluate(release_request(1)), "external_origin")


# F4：后端自己查的一层，Gateway 报的四个事实全为假。


@pytest.mark.parametrize("column", ["external_content_at", "memory_context_at"])
def test_f4_sticky_session_marks(svc, db_path, chat_db_path, column):
    _allow(svc)
    session = add_clean_session(chat_db_path, **{column: 1700000000000})
    _assert_floor(svc.evaluate(release_request(session, facts=CLEAN)), "external_content")
    _floored(db_path, "external_content")


def test_f4_audited_tool_outside_the_clean_list(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    for tool in ("plan_update", "suggest_followups", "email_prepare_send"):
        add_tool_call(chat_db_path, session, tool)
    assert svc.evaluate(release_request(session, tool_call_id="clean"))["decision"] == "allow"
    add_tool_call(chat_db_path, session, "email_body")
    _assert_floor(svc.evaluate(release_request(session, tool_call_id="dirty", idempotency_key="i2")), "external_content")


def test_f4_memory_document_present_now(svc, db_path, chat_db_path, memory):
    _allow(svc)
    memory["present"] = True
    _assert_floor(svc.evaluate(release_request(add_clean_session(chat_db_path))), "external_content")


def test_f4_chat_db_without_the_v35_columns(svc, db_path, tmp_path):
    _allow(svc)
    v34 = str(tmp_path / "v34_chat.db")
    conn = sqlite3.connect(v34)
    conn.execute(
        "CREATE TABLE ai_chat_sessions (id INTEGER PRIMARY KEY, origin TEXT, anchor_type TEXT, anchor_id INTEGER)"
    )
    conn.execute("INSERT INTO ai_chat_sessions (id, origin, anchor_type) VALUES (1, NULL, 'general')")
    conn.commit()
    conn.close()
    legacy = service_mod.StandingRuleService(db_path, chat_db_path=v34)
    _assert_floor(legacy.evaluate(release_request(1)), "external_content")


def test_f4_chat_db_read_failure(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    conn = sqlite3.connect(chat_db_path)
    conn.execute("DROP TABLE chat_tool_call")
    conn.commit()
    conn.close()
    _assert_floor(svc.evaluate(release_request(session)), "external_content")


@pytest.mark.parametrize(
    "facts",
    [
        GatewayFacts(turn_external_content=True, memory_present=False, compacted=False, risky_content=False),
        GatewayFacts(turn_external_content=False, memory_present=True, compacted=False, risky_content=False),
        GatewayFacts(turn_external_content=False, memory_present=False, compacted=True, risky_content=False),
        None,
    ],
)
def test_f4_gateway_layer(svc, chat_db_path, facts):
    _allow(svc)
    _assert_floor(svc.evaluate(release_request(add_clean_session(chat_db_path), facts=facts)), "external_content")


# F5：只收到过对方来信不算发过。


def _external_rule(svc, db_path, *listed):
    """「通常不问」外部收件人；建立时清单要过 F5，所以先当作发过，再按用例改掉。"""
    for address in listed:
        sent_to(db_path, address)
    return make_rule(svc, level="allow_if", action_class="email.send.external", recipients=list(listed))


def test_f5_only_received_mail_is_first_time(svc, db_path, chat_db_path):
    received_from(db_path, EXTERNAL)
    rule_id = _insert_rule(db_path, "allow_if", "email.send.external", f'["{EXTERNAL}"]')
    session = add_clean_session(chat_db_path)
    verdict = svc.evaluate(release_request(session, payload=mail_payload(EXTERNAL)))
    _assert_floor(verdict, "first_time_external")
    assert _floored(db_path, "first_time_external")["rule_id"] == rule_id


def test_f5_sent_before_releases(svc, db_path, chat_db_path):
    _external_rule(svc, db_path, EXTERNAL)
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path), payload=mail_payload(EXTERNAL)))
    assert verdict["decision"] == "allow"


def test_f5_former_address_counts_as_never_sent(svc, db_path, chat_db_path):
    _external_rule(svc, db_path, EXTERNAL)
    mark_former(db_path, EXTERNAL)
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path), payload=mail_payload(EXTERNAL)))
    _assert_floor(verdict, "first_time_external")


def test_f5_checks_the_whole_list_of_an_allow_if_rule(svc, db_path, chat_db_path):
    _external_rule(svc, db_path, EXTERNAL, EXTERNAL_2)
    mark_former(db_path, EXTERNAL_2)
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path), payload=mail_payload(EXTERNAL)))
    _assert_floor(verdict, "first_time_external")


def test_creating_allow_if_needs_every_external_address_written_to(svc, db_path):
    received_from(db_path, EXTERNAL)
    with pytest.raises(StandingRuleError) as exc:
        make_rule(svc, level="allow_if", action_class="email.send.external", recipients=[EXTERNAL])
    assert exc.value.code == "E_INVALID_ARG"
    assert count(db_path, "standing_rule") == 0
    sent_to(db_path, EXTERNAL)
    assert make_rule(svc, level="allow_if", action_class="email.send.external", recipients=[EXTERNAL])


# F6：敏感词、密送、解析不出的地址。


def test_f6_risky_content_reported_by_the_gateway(svc, chat_db_path):
    _allow(svc)
    risky = GatewayFacts(turn_external_content=False, memory_present=False, compacted=False, risky_content=True)
    _assert_floor(svc.evaluate(release_request(add_clean_session(chat_db_path), facts=risky)), "risky_content")


def test_f6_bcc(svc, db_path, chat_db_path):
    _allow(svc)
    payload = mail_payload(INTERNAL, bcc=(INTERNAL_2,))
    _assert_floor(svc.evaluate(release_request(add_clean_session(chat_db_path), payload=payload)), "risky_content")
    _floored(db_path, "risky_content")


def test_f6_unparsable_address(svc, db_path, chat_db_path):
    _external_rule(svc, db_path, EXTERNAL)
    payload = mail_payload(EXTERNAL, "not an address")
    _assert_floor(svc.evaluate(release_request(add_clean_session(chat_db_path), payload=payload)), "risky_content")


# F7：一小时内放行次数。


def test_f7_release_rate(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    for i in range(RELEASE_RATE_PER_HOUR):
        verdict = svc.evaluate(release_request(session, tool_call_id=f"c{i}", idempotency_key=f"k{i}"))
        assert verdict["decision"] == "allow"
    over = svc.evaluate(release_request(session, tool_call_id="over", idempotency_key="k-over"))
    _assert_floor(over, "release_rate")


def test_f7_counts_only_the_last_hour(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    for i in range(RELEASE_RATE_PER_HOUR):
        svc.evaluate(release_request(session, tool_call_id=f"c{i}", idempotency_key=f"k{i}"))
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE standing_rule_hit SET created_at = created_at - 3600 * 1000 - 1")
    conn.commit()
    conn.close()
    assert svc.evaluate(release_request(session, tool_call_id="next", idempotency_key="k-next"))["decision"] == "allow"


# ── 放行的「全部」匹配 ─────────────────────────────────────────────────────


def test_allow_needs_every_recipient_internal(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    mixed = svc.evaluate(release_request(session, payload=mail_payload(INTERNAL, EXTERNAL)))
    assert mixed == {**service_mod._NONE_VERDICT}
    assert hits(db_path) == []


def test_allow_with_a_list_needs_every_recipient_listed(svc, db_path, chat_db_path):
    _allow(svc, recipients=[INTERNAL])
    session = add_clean_session(chat_db_path)
    assert svc.evaluate(release_request(session, payload=mail_payload(INTERNAL, INTERNAL_2)))["decision"] == "none"
    assert hits(db_path) == []
    assert svc.evaluate(release_request(session, tool_call_id="c2"))["decision"] == "allow"


def test_allow_if_external_needs_every_recipient_listed(svc, db_path, chat_db_path):
    _external_rule(svc, db_path, EXTERNAL)
    sent_to(db_path, EXTERNAL_2)
    session = add_clean_session(chat_db_path)
    verdict = svc.evaluate(release_request(session, payload=mail_payload(EXTERNAL, EXTERNAL_2)))
    assert verdict["decision"] == "none" and hits(db_path) == []


def test_allow_rule_on_external_class_inserted_by_hand_never_matches(svc, db_path, chat_db_path):
    sent_to(db_path, EXTERNAL)
    _insert_rule(db_path, "allow", "email.send.external")
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path), payload=mail_payload(EXTERNAL)))
    assert verdict["decision"] == "none" and hits(db_path) == []


# ── 和收紧类规则、完全授权、恢复轮的关系 ───────────────────────────────────────


def test_deny_beats_allow(svc, db_path, chat_db_path):
    _allow(svc)
    deny = make_rule(svc, level="deny")
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path)))
    assert (verdict["decision"], verdict["ruleId"]) == ("deny", deny["id"])


def test_ask_beats_allow_unless_full_access(svc, db_path, chat_db_path):
    allow = _allow(svc)
    make_rule(svc, level="ask")
    session = add_clean_session(chat_db_path)
    assert svc.evaluate(release_request(session))["decision"] == "ask"
    full = svc.evaluate(release_request(session, full_access=True, tool_call_id="c2", idempotency_key="k2"))
    assert (full["decision"], full["ruleId"]) == ("allow", allow["id"])


def test_resume_never_releases_or_records(svc, db_path, chat_db_path):
    _allow(svc)
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path), phase="resume"))
    assert verdict == {**service_mod._NONE_VERDICT}
    assert hits(db_path) == []


def test_same_idempotency_key_returns_the_same_hit(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    first = svc.evaluate(release_request(session))
    again = svc.evaluate(release_request(session))
    assert first["hitId"] == again["hitId"] and again["decision"] == "allow"
    assert len(hits(db_path)) == 1
    assert rows(db_path, "SELECT hit_count FROM standing_rule")[0]["hit_count"] == 1


def test_used_hit_with_the_same_key_is_not_reissued(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path)
    svc.evaluate(release_request(session))
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE standing_rule_hit SET consumed_at = 1")
    conn.commit()
    conn.close()
    assert svc.evaluate(release_request(session, tool_call_id="c2"))["decision"] == "none"
    assert len(hits(db_path)) == 1


def test_floored_twice_is_recorded_once(svc, db_path, chat_db_path):
    _allow(svc)
    session = add_clean_session(chat_db_path, external_content_at=1)
    one = svc.evaluate(release_request(session))
    two = svc.evaluate(release_request(session))
    assert one["hitId"] == two["hitId"]
    _floored(db_path, "external_content")
    assert rows(db_path, "SELECT hit_count FROM standing_rule")[0]["hit_count"] == 1


def test_revoked_rule_does_not_release(svc, db_path, chat_db_path):
    rule = _allow(svc)
    svc.revoke_rule(rule["id"])
    verdict = svc.evaluate(release_request(add_clean_session(chat_db_path)))
    assert verdict == {**service_mod._NONE_VERDICT}


@pytest.mark.parametrize("mode", ["manual_chat", "untrusted_trigger", "cron_headless", "im_chat"])
@pytest.mark.parametrize("full_access", [False, True])
def test_teams_send_is_never_released(svc, db_path, chat_db_path, mode, full_access):
    _insert_rule(db_path, "allow", "teams.send")
    _insert_rule(db_path, "allow_if", "teams.send", f'["{INTERNAL}"]')
    verdict = svc.evaluate(
        release_request(
            add_clean_session(chat_db_path), tool_name="teams_prepare_send", payload=None,
            context_mode=mode, full_access=full_access,
        )
    )
    assert verdict["decision"] in ("none", "ask")
    assert "allowed" not in {h["outcome"] for h in hits(db_path)}
