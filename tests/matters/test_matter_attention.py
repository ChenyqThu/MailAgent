from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from unittest.mock import patch

import pytest

from src.mail.sync_store import SyncStore
from src.matters.attention import AttentionService, SNOOZE_3D_MS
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
    return str(path), repo, base, attention


def _create(base, title, **fields):
    result = base.create_matter(
        {"title": title, **fields}, idempotency_key=f"create:{title}", source="test"
    )
    return result["matter"]


def _action(path, matter_id, *, title, status, due_at=None, updated_at=NOW):
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO matter_item(matter_id,kind,title,status,due_at,checklist_json," 
            "created_by_kind,version,created_at,updated_at) VALUES (?,'action',?,?,?,'[]','user',1,?,?)",
            (matter_id, title, status, due_at, updated_at, updated_at),
        )
        conn.commit()


def test_predicate_table_boundaries_and_context_gap_has_no_producer(env):
    path, _, base, attention = env
    wait = _create(base, "wait")
    _action(path, wait["id"], title="客户回复", status="waiting", updated_at=NOW - 7 * DAY)
    action = _create(base, "action")
    _action(path, action["id"], title="提交方案", status="open", due_at=NOW - DAY)
    deadline = _create(base, "deadline", due_at=NOW + 3 * DAY)
    health = _create(base, "health", health="off_track")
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
    kinds = {row["kind"] for row in attention.list_attention(state="open")}
    assert {"wait_overdue", "action_overdue", "deadline_near", "health_down", "needs_review"} <= kinds
    assert "context_gap" not in kinds


def test_dismiss_requires_fact_clear_before_recurrence(env):
    path, _, base, attention = env
    matter = _create(base, "health", health="at_risk")
    attention.reconcile()
    signal = attention.list_attention(public_id=matter["public_id"])[0]
    attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="dismiss")
    attention.reconcile()
    assert attention.list_attention(public_id=matter["public_id"], state="open") == []
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE matter SET health='on_track' WHERE id=?", (matter["id"],))
        conn.commit()
    attention.reconcile()
    with sqlite3.connect(path) as conn:
        cleared = conn.execute("SELECT cleared_at FROM matter_attention WHERE id=?", (signal["id"],)).fetchone()[0]
        assert cleared == NOW
        conn.execute("UPDATE matter SET health='at_risk' WHERE id=?", (matter["id"],))
        conn.commit()
    attention.reconcile()
    reopened = attention.list_attention(public_id=matter["public_id"])[0]
    assert reopened["recurrence_no"] == 2


def test_snooze_expiry_and_severity_upgrade_clear_notification_ack(tmp_path):
    path = tmp_path / "clock.db"
    SyncStore(str(path))
    clock = {"now": NOW}
    repo = MatterRepository(path)
    base = MatterService(repo, clock_ms=lambda: clock["now"])
    attention = AttentionService(repo, clock_ms=lambda: clock["now"])
    matter = _create(base, "health", health="at_risk")
    attention.reconcile()
    signal = attention.list_attention(public_id=matter["public_id"])[0]
    attention.acknowledge_notified(matter["public_id"], signal["id"])
    attention.triage(
        matter["public_id"], signal["id"], "snooze", idempotency_key="snooze",
        until=NOW + SNOOZE_3D_MS,
    )
    clock["now"] = NOW + SNOOZE_3D_MS + 1
    attention.reconcile()
    opened = attention.list_attention(public_id=matter["public_id"])[0]
    assert opened["state"] == "open" and opened["last_notified_at"] is None
    attention.acknowledge_notified(matter["public_id"], signal["id"])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE matter SET health='off_track' WHERE id=?", (matter["id"],))
        conn.commit()
    attention.reconcile()
    upgraded = attention.list_attention(public_id=matter["public_id"])[0]
    assert upgraded["severity"] == "critical"
    assert upgraded["last_notified_at"] is None


def test_notification_two_phase_and_episode_dedup(env):
    """0813 A20 语义翻转：判据仍为真时，owner 点「解决」= 直到判据翻转前不再报。

    原断言（resolve 后下一 tick 立即开新 episode 再通知）正是 dogfood 实录的 bug ——
    「解决」按不灭，60s 后逾期/健康度提醒原样回来。新语义：resolved + cleared_at IS NULL
    抑制重开；判据翻转（fact 消失）→ 清账；之后再成立才是新 episode。
    """
    path, _, base, attention = env
    matter = _create(base, "health", health="off_track")
    attention.reconcile()
    first = attention.eligible_notifications("high")
    assert len(first) == 1
    assert len(attention.eligible_notifications("high")) == 1
    attention.acknowledge_notified(matter["public_id"], first[0]["id"])
    assert attention.eligible_notifications("high") == []
    attention.triage(matter["public_id"], first[0]["id"], "resolve", idempotency_key="resolve")
    # 判据没翻转（health 仍 off_track）→ 不重开、不再通知。
    attention.reconcile()
    assert attention.eligible_notifications("high") == []
    assert attention.list_attention(public_id=matter["public_id"], state="open") == []
    # 判据翻转（health 恢复）→ 清账；再次恶化 → 新 episode（recurrence_no+1）可再通知。
    healthy = base.patch_matter(
        matter["public_id"], {"health": "on_track"},
        expected_version=matter["version"], idempotency_key="health-ok", source="test",
    )
    attention.reconcile()
    base.patch_matter(
        matter["public_id"], {"health": "off_track"},
        expected_version=healthy["version"], idempotency_key="health-bad", source="test",
    )
    attention.reconcile()
    second = attention.eligible_notifications("high")
    assert len(second) == 1 and second[0]["id"] != first[0]["id"]
    assert second[0]["recurrence_no"] == 2


def test_resolve_on_still_overdue_action_stays_quiet_until_fact_flips(env):
    """0813 A20 owner 实录钉住：行动项仍逾期时点「解决」，提醒不再按 tick 复现。

    复现链 = 1970 脏日期（A3）让 action_overdue 恒真 → 每次 reconcile 都把刚 resolve 的
    episode 原样重开。新语义下 resolve 后保持安静；把日期改到未来（判据翻转）→ 清账；
    再次逾期才开新 episode。
    """
    path, _, base, attention = env
    matter = _create(base, "overdue")
    _action(path, matter["id"], title="跟进产线复核", status="open", due_at=NOW - DAY)
    attention.reconcile()
    opened = attention.list_attention(public_id=matter["public_id"], state="open")
    assert [signal["kind"] for signal in opened] == ["action_overdue"]
    attention.triage(
        matter["public_id"], opened[0]["id"], "resolve", idempotency_key="resolve-1"
    )
    # 判据仍为真（日期还是过去）→ 连续 reconcile 都不重开。
    attention.reconcile()
    attention.reconcile()
    assert attention.list_attention(public_id=matter["public_id"], state="open") == []
    # owner 把日期改对（未来）→ 判据翻转 → 清账。
    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE matter_item SET due_at=? WHERE matter_id=?",
            (NOW + 3 * DAY, matter["id"]),
        )
        conn.commit()
    attention.reconcile()
    resolved = attention.list_attention(public_id=matter["public_id"], state="resolved")
    assert resolved and all(signal["cleared_at"] is not None for signal in resolved)
    # 之后再次逾期 = 新 episode（recurrence_no+1），可以再报。
    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE matter_item SET due_at=? WHERE matter_id=?",
            (NOW - 2 * DAY, matter["id"]),
        )
        conn.commit()
    attention.reconcile()
    reopened = attention.list_attention(public_id=matter["public_id"], state="open")
    assert [signal["kind"] for signal in reopened] == ["action_overdue"]
    assert reopened[0]["recurrence_no"] == 2


def test_resolved_run_failed_reopens_on_next_failure(env):
    """事件驱动信号（run_failed/context_gap）不吃 resolved 豁免：它们没有清账循环，
    豁免了就是永久静默 —— 同一 run 再次失败必须还能拉起新 episode。"""
    _, _, base, attention = env
    matter = _create(base, "runfail")
    first = attention.open_signal(
        matter_id=matter["id"], kind="run_failed", subject_key="run:9",
        severity="critical", why="run 失败",
    )
    attention.triage(
        matter["public_id"], first["id"], "resolve", idempotency_key="resolve-rf"
    )
    second = attention.open_signal(
        matter_id=matter["id"], kind="run_failed", subject_key="run:9",
        severity="critical", why="run 又失败",
    )
    assert second is not None and second["recurrence_no"] == 2


# ==================== 重新打开（撤销 已处理 / 稍后 / 忽略） ====================

def _signal(attention, matter, *, subject="run:9"):
    return attention.open_signal(
        matter_id=matter["id"], kind="run_failed", subject_key=subject,
        severity="critical", why="run 失败",
    )


def _row(path, signal_id):
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return dict(conn.execute(
            "SELECT * FROM matter_attention WHERE id=?", (signal_id,)
        ).fetchone())


def _events(path, kind):
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(
            "SELECT * FROM matter_event WHERE kind=? ORDER BY id", (kind,)
        )]


@pytest.fixture
def clock_env(tmp_path):
    path = tmp_path / "reopen.db"
    SyncStore(str(path))
    clock = {"now": NOW}
    repo = MatterRepository(path)
    base = MatterService(repo, clock_ms=lambda: clock["now"])
    attention = AttentionService(repo, clock_ms=lambda: clock["now"])
    return str(path), clock, base, attention


@pytest.mark.parametrize("action", ["resolve", "dismiss", "snooze"])
def test_reopen_restores_an_open_signal(clock_env, action):
    path, clock, base, attention = clock_env
    matter = _create(base, "reopen")
    signal = _signal(attention, matter)
    attention.acknowledge_notified(matter["public_id"], signal["id"])
    before = _row(path, signal["id"])
    clock["now"] = NOW + 1000
    attention.triage(
        matter["public_id"], signal["id"], action, idempotency_key="close",
        until=NOW + DAY if action == "snooze" else None,
    )
    result = attention.reopen(matter["public_id"], signal["id"], idempotency_key="reopen")
    # 整行回到关闭之前，last_notified_at 也不动（否则会重新弹系统通知）。
    assert _row(path, signal["id"]) == before
    assert before["last_notified_at"] == NOW
    assert result["signal"]["state"] == "open"
    assert result["signal"]["matter"]["public_id"] == matter["public_id"]
    events = _events(path, "attention_reopened")
    assert [event["id"] for event in events] == result["event_ids"]
    closing = _events(path, {
        "resolve": "attention_resolved", "dismiss": "attention_dismissed",
        "snooze": "attention_snoozed",
    }[action])
    assert events[0]["reverses_event_id"] == closing[-1]["id"]


def test_reopen_restores_the_previous_snooze_then_pops_it(clock_env):
    path, clock, base, attention = clock_env
    matter = _create(base, "snoozed")
    signal = _signal(attention, matter)
    until = NOW + DAY
    attention.triage(
        matter["public_id"], signal["id"], "snooze", idempotency_key="s", until=until
    )
    attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="d")
    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r1")
    row = _row(path, signal["id"])
    assert (row["state"], row["snoozed_until"], row["dismissed_at"]) == ("snoozed", until, None)
    # 再撤一次 = 撤掉更早的那次「稍后」，而不是原地重放已经撤掉的「忽略」。
    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r2")
    row = _row(path, signal["id"])
    assert (row["state"], row["snoozed_until"]) == ("open", None)


def test_reopen_after_the_snooze_expired_goes_to_open(clock_env):
    path, clock, base, attention = clock_env
    matter = _create(base, "expired")
    signal = _signal(attention, matter)
    attention.triage(
        matter["public_id"], signal["id"], "snooze", idempotency_key="s", until=NOW + 1000
    )
    attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="d")
    clock["now"] = NOW + 1000
    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
    row = _row(path, signal["id"])
    assert (row["state"], row["snoozed_until"]) == ("open", None)


def test_reopen_without_a_recorded_previous_state_falls_back_to_open(clock_env):
    path, _, base, attention = clock_env
    matter = _create(base, "legacy")
    signal = _signal(attention, matter)
    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE matter_attention SET state='dismissed', dismissed_at=? WHERE id=?",
            (NOW, signal["id"]),
        )
        conn.execute(
            "INSERT INTO matter_event(matter_id,kind,happened_at,actor_kind,source,"
            "dedupe_key,payload_json,created_at) VALUES (?,'attention_dismissed',?,'user',"
            "'desktop_ui','legacy',?,?)",
            (matter["id"], NOW, f'{{"signal_id": {signal["id"]}}}', NOW),
        )
        conn.commit()
    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
    assert _row(path, signal["id"])["state"] == "open"


def test_reopen_is_idempotent(clock_env):
    path, _, base, attention = clock_env
    matter = _create(base, "idem")
    signal = _signal(attention, matter)
    noop = attention.reopen(matter["public_id"], signal["id"], idempotency_key="noop")
    assert noop["event_ids"] == [] and noop["signal"]["state"] == "open"
    attention.triage(matter["public_id"], signal["id"], "resolve", idempotency_key="c")
    first = attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
    attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="c2")
    # 同一个 key 重放只回放结果，不会把之后的「忽略」也撤掉。
    replay = attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
    assert replay["event_ids"] == first["event_ids"]
    assert replay["signal"]["state"] == "dismissed"
    assert len(_events(path, "attention_reopened")) == 1
    with pytest.raises(MatterError) as e:
        attention.reopen(matter["public_id"], signal["id"], idempotency_key="c2")
    assert e.value.code == "E_IDEMPOTENCY_CONFLICT"
    with pytest.raises(MatterError) as e:
        attention.reopen(matter["public_id"], 9999, idempotency_key="missing")
    assert e.value.code == "E_CHILD_NOT_FOUND"


def test_reopen_conflicts_with_a_newer_live_signal_on_the_same_subject(clock_env):
    path, _, base, attention = clock_env
    matter = _create(base, "rival")
    signal = _signal(attention, matter)
    attention.triage(matter["public_id"], signal["id"], "resolve", idempotency_key="c")
    newer = _signal(attention, matter)
    before = _row(path, signal["id"])
    with pytest.raises(MatterError) as e:
        attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
    assert e.value.code == "E_CONFLICT"
    assert e.value.data["signal"]["id"] == newer["id"]
    assert _row(path, signal["id"]) == before
    assert _events(path, "attention_reopened") == []


def test_reopened_signal_keeps_working_with_reconcile(clock_env):
    """重新打开之后它就是一条普通活信号：判据消失照常由系统关掉（含第二次关闭）。"""
    path, clock, base, attention = clock_env
    matter = _create(base, "health", health="at_risk")
    attention.reconcile()
    signal = attention.list_attention(public_id=matter["public_id"])[0]

    def set_health(value):
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE matter SET health=? WHERE id=?", (value, matter["id"]))
            conn.commit()

    attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="d")
    set_health("on_track")
    attention.reconcile()  # 判据翻转，清账
    set_health("at_risk")
    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
    # 清账标记一并去掉：否则再点「忽略」压不住，下一轮就原样重开。
    attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="d2")
    attention.reconcile()
    assert attention.list_attention(public_id=matter["public_id"]) == []

    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r2")
    set_health("on_track")
    attention.reconcile()
    assert _row(path, signal["id"])["state"] == "resolved"
    attention.reopen(matter["public_id"], signal["id"], idempotency_key="r3")
    attention.reconcile()
    assert _row(path, signal["id"])["state"] == "resolved"


def test_triage_and_reopen_broadcast_matter_attention_after_commit(clock_env):
    path, _, base, attention = clock_env
    matter = _create(base, "broadcast")
    signal = _signal(attention, matter)
    seen = []

    def probe(event_type, **kwargs):
        seen.append((event_type, kwargs["data"], _row(path, signal["id"])["state"]))

    with patch("src.matters.service.safe_publish", side_effect=probe):
        attention.triage(matter["public_id"], signal["id"], "dismiss", idempotency_key="d")
        attention.reopen(matter["public_id"], signal["id"], idempotency_key="r")
        attention.reopen(matter["public_id"], signal["id"], idempotency_key="noop")
    data = {"matter_ids": [matter["id"]], "public_ids": [matter["public_id"]]}
    assert seen == [
        ("matter.attention", data, "dismissed"),
        ("matter.attention", data, "open"),
    ]


# ==================== 全局列表不含已归档 / 回收站的事项 ====================

@pytest.mark.parametrize("column", ["archived_at", "deleted_at"])
def test_global_list_skips_archived_and_trashed_matters(env, column):
    path, _, base, attention = env
    matter = _create(base, "gone")
    signal = _signal(attention, matter)

    def set_column(value):
        with sqlite3.connect(path) as conn:
            conn.execute(f"UPDATE matter SET {column}=? WHERE id=?", (value, matter["id"]))
            conn.commit()

    set_column(NOW)
    assert attention.list_attention(state="open") == []
    assert attention.list_attention(state=None) == []
    single = attention.list_attention(public_id=matter["public_id"], state="open")
    assert [row["id"] for row in single] == [signal["id"]]
    set_column(None)
    assert [row["id"] for row in attention.list_attention(state="open")] == [signal["id"]]
