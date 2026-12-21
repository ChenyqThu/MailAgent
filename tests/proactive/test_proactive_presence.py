"""在场、离开空档、补课和送达表（阶段 5 契约 3.4、3.5、3.7，安全线 S6、S7）：`src/proactive/presence.py`。

钉这些行为：送达表只在离开时降级；上报的五种情形和门槛、过期两条边界；补课只数离开起点之后
进入等待的卡；`deliver` 在三种在场下的载荷，「不知道」时和现在逐字相同；离开时照常计入当天
上限；三个新设置键的取值；补课的计算不写 `proactive_run`、不碰模型。
"""

from __future__ import annotations

import itertools
import json
import sqlite3
from datetime import datetime, timezone

import pytest

from src.llm_agent.client import LLMClient
from src.mail.sync_store import SyncStore
from src.proactive import presence
from src.proactive.deliver import deliver
from src.proactive.presence import (
    PRESENCE_STATE_KEY,
    STALE_MS,
    apply_report,
    catch_up,
    presence_now,
    route_delivery,
)
from src.proactive.settings import (
    load_proactive_settings,
    sanitize_proactive_settings,
    save_proactive_settings,
)
from src.proactive.worker import _delivery_output

from tests.decisions.conftest import HOUR_MS, NOW_MS, World

MIN = 60_000
AFTER = 30 * MIN
DAY = "2027-01-18"  # 周一


def at(hhmm: str, day: str = DAY) -> int:
    return int(
        datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc).timestamp() * 1000
    )


def rec(state, since, reported, away=None):
    return {"state": state, "since_ms": since, "reported_at_ms": reported, "away": away}


# ── 送达表（S7）──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("urgency", "where", "route"),
    [
        ("now", "at_desk", "normal"),
        ("now", "away", "quiet"),
        ("now", "unknown", "normal"),
        ("today", "at_desk", "normal"),
        ("today", "away", "quiet"),
        ("today", "unknown", "normal"),
    ],
)
def test_route_delivery_table(urgency, where, route):
    assert route_delivery(urgency, where) == route


def test_route_delivery_only_ever_downgrades():
    for urgency, where in itertools.product(("now", "today"), ("at_desk", "away", "unknown")):
        assert route_delivery(urgency, where) in ("normal", "quiet")


# ── 上报 ─────────────────────────────────────────────────────────────────────


def test_first_report_starts_a_record_without_away():
    assert apply_report(None, "away", 1_000, AFTER) == rec("away", 1_000, 1_000)


def test_same_state_only_moves_reported_at():
    old = {"from_ms": 1, "to_ms": 2, "seen": True}
    assert apply_report(rec("at_desk", 1_000, 2_000, old), "at_desk", 60_000, AFTER) == rec(
        "at_desk", 1_000, 60_000, old
    )
    assert apply_report(rec("away", 1_000, 2_000), "away", 60_000, AFTER) == rec(
        "away", 1_000, 60_000
    )


def test_desk_to_away_starts_the_away_clock_and_keeps_the_old_away():
    old = {"from_ms": 1, "to_ms": 2, "seen": False}
    assert apply_report(rec("at_desk", 0, 100_000, old), "away", 150_000, AFTER) == rec(
        "away", 150_000, 150_000, old
    )


def _away_then_back(away_for: int) -> dict:
    """离开 ``away_for`` 毫秒后回到桌前，中间心跳不断档。"""
    start = 10 * HOUR_MS
    record = apply_report(rec("at_desk", 0, start - MIN), "away", start, AFTER)
    t = start
    while t + MIN < start + away_for:
        t += MIN
        record = apply_report(record, "away", t, AFTER)
    return apply_report(record, "at_desk", start + away_for, AFTER)


def test_back_after_the_threshold_writes_an_unseen_away():
    start = 10 * HOUR_MS
    back = _away_then_back(AFTER)  # 正好等于门槛也算
    assert back == rec("at_desk", start + AFTER, start + AFTER, {
        "from_ms": start, "to_ms": start + AFTER, "seen": False,
    })


def test_back_before_the_threshold_keeps_the_previous_away():
    assert _away_then_back(AFTER - 1)["away"] is None
    old = {"from_ms": 1, "to_ms": 2, "seen": True}
    record = rec("away", 10 * HOUR_MS, 10 * HOUR_MS + MIN, old)
    assert apply_report(record, "at_desk", 10 * HOUR_MS + 2 * MIN, AFTER)["away"] == old


def test_a_gap_after_at_desk_counts_as_away_from_the_last_report():
    last = 10 * HOUR_MS
    back = apply_report(rec("at_desk", 0, last), "at_desk", last + AFTER, AFTER)
    assert back["away"] == {"from_ms": last, "to_ms": last + AFTER, "seen": False}
    assert (back["state"], back["since_ms"], back["reported_at_ms"]) == (
        "at_desk", last + AFTER, last + AFTER,
    )


def test_a_gap_after_away_counts_from_when_away_began():
    began = 9 * HOUR_MS
    back = apply_report(rec("away", began, 10 * HOUR_MS), "at_desk", 10 * HOUR_MS + AFTER, AFTER)
    assert back["away"] == {"from_ms": began, "to_ms": 10 * HOUR_MS + AFTER, "seen": False}


def test_a_gap_reported_as_away_keeps_the_away_running_from_the_last_report():
    last = 10 * HOUR_MS
    assert apply_report(rec("at_desk", 0, last), "away", last + 5 * MIN, AFTER) == rec(
        "away", last, last + 5 * MIN
    )


def test_gap_boundary_is_strictly_longer_than_stale_ms():
    last = 10 * HOUR_MS
    # 门槛压到 1 毫秒，只看空档本身算不算离开。
    assert apply_report(rec("at_desk", 0, last), "at_desk", last + STALE_MS, 1)["away"] is None
    assert apply_report(rec("at_desk", 0, last), "at_desk", last + STALE_MS + 1, 1)["away"] == {
        "from_ms": last, "to_ms": last + STALE_MS + 1, "seen": False,
    }


def test_a_short_gap_does_not_reach_the_threshold():
    last = 10 * HOUR_MS
    assert apply_report(rec("at_desk", 0, last), "at_desk", last + AFTER - 1, AFTER)["away"] is None


# ── 此刻的在场 ───────────────────────────────────────────────────────────────


def test_presence_now_expires_after_exactly_stale_ms():
    record = rec("away", 0, 1_000)
    assert presence_now(record, 1_000 + STALE_MS, True) == "away"
    assert presence_now(record, 1_000 + STALE_MS + 1, True) == "unknown"


def test_presence_now_is_unknown_without_a_record_or_when_disabled():
    assert presence_now(None, 1_000, True) == "unknown"
    assert presence_now(rec("at_desk", 0, 1_000), 1_000, False) == "unknown"
    assert presence_now(rec("at_desk", 0, 1_000), 1_000, True) == "at_desk"


@pytest.mark.parametrize(
    "raw",
    [
        "not json",
        json.dumps([1]),
        json.dumps({"state": "focus", "since_ms": 1, "reported_at_ms": 1, "away": None}),
        json.dumps({"state": "away", "since_ms": "1", "reported_at_ms": 1, "away": None}),
        json.dumps({"state": "away", "since_ms": 1, "reported_at_ms": 1, "away": {"from_ms": 1}}),
    ],
)
def test_a_corrupt_record_reads_as_none(tmp_path, raw):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, 0)",
            (PRESENCE_STATE_KEY, raw),
        )
    assert presence.load_record(db) is None


# ── 补课 ─────────────────────────────────────────────────────────────────────


def test_catch_up_counts_only_cards_waiting_since_the_away_began():
    record = rec("at_desk", 0, 0, {"from_ms": 1_000, "to_ms": 9_000, "seen": False})
    items = [{"waiting_since_ms": ms} for ms in (999, 1_000, 5_000, 9_500)]
    assert catch_up(record, items) == {"from_ms": 1_000, "to_ms": 9_000, "new_count": 3}


def test_catch_up_is_null_when_seen_empty_or_absent():
    away = {"from_ms": 1_000, "to_ms": 9_000, "seen": False}
    assert catch_up(rec("at_desk", 0, 0, {**away, "seen": True}), [{"waiting_since_ms": 2_000}]) is None
    assert catch_up(rec("at_desk", 0, 0, away), [{"waiting_since_ms": 999}]) is None
    assert catch_up(rec("at_desk", 0, 0), [{"waiting_since_ms": 2_000}]) is None
    assert catch_up(None, [{"waiting_since_ms": 2_000}]) is None


def test_mark_seen_flips_only_an_unseen_away(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    assert presence.mark_catch_up_seen(db) is False
    presence.report_presence(db, "at_desk", 10 * HOUR_MS)
    presence.report_presence(db, "at_desk", 10 * HOUR_MS + AFTER)
    assert presence.load_record(db)["away"]["seen"] is False
    assert presence.mark_catch_up_seen(db) is True
    assert presence.load_record(db)["away"]["seen"] is True
    assert presence.mark_catch_up_seen(db) is False


def test_report_uses_the_catch_up_setting(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    save_proactive_settings(db, {"catch_up_after_min": 60})
    presence.report_presence(db, "at_desk", 10 * HOUR_MS)
    record, written = presence.report_presence(db, "at_desk", 10 * HOUR_MS + AFTER)
    assert (record["away"], written) == (None, False)
    record, written = presence.report_presence(db, "at_desk", 10 * HOUR_MS + AFTER + 60 * MIN)
    assert written is True and record["away"]["from_ms"] == 10 * HOUR_MS + AFTER


# ── 计算补课只读（S6）────────────────────────────────────────────────────────


def _run_rows(db: str) -> int:
    with sqlite3.connect(db) as conn:
        return conn.execute("SELECT COUNT(*) FROM proactive_run").fetchone()[0]


def test_computing_catch_up_writes_no_run_and_calls_no_model(tmp_path, monkeypatch):
    world = World(tmp_path)
    model_calls: list[str] = []

    def no_model(*args, **kwargs):
        model_calls.append("LLMClient")
        raise AssertionError("补课不调模型")

    monkeypatch.setattr(LLMClient, "__init__", no_model)
    world.suggestion(kind="matter", new_matter_title="新事项", created_at=NOW_MS - 10 * MIN)
    presence.report_presence(world.sync_db, "at_desk", NOW_MS - 2 * HOUR_MS)
    record, written = presence.report_presence(world.sync_db, "at_desk", NOW_MS)
    assert written is True
    before = _run_rows(world.sync_db)

    data = presence.build_ambient(
        sync_db_path=world.sync_db, chat_db_path=world.chat_db,
        custom_agents_enabled=False, now_ms=NOW_MS,
    )
    again = presence.read_catch_up(world.sync_db, world.chat_db, False, NOW_MS, record)

    assert data["catch_up"] == again == {
        "from_ms": NOW_MS - 2 * HOUR_MS, "to_ms": NOW_MS, "new_count": 1,
    }
    assert _run_rows(world.sync_db) == before
    assert model_calls == []


# ── deliver 的载荷（S7）──────────────────────────────────────────────────────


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


def _payloads(db) -> list[dict]:
    with sqlite3.connect(db) as conn:
        return [json.loads(r[0]) for r in conn.execute("SELECT payload_json FROM notification ORDER BY id")]


def _report(db, state: str, now: int) -> None:
    presence.report_presence(db, state, now)


EXISTING_PAYLOAD = {"link": {"type": "route", "to": "/today"}, "proactive": {"kind": "direct"}}


def test_away_adds_center_only_and_returns_sent_quiet(db):
    _report(db, "away", at("10:00"))
    assert _send(db, _settings(), at("10:01"), "k-1") == "sent_quiet"
    assert _payloads(db) == [{**EXISTING_PAYLOAD, "delivery": "center_only"}]


def test_at_desk_leaves_the_payload_as_it_is_today(db):
    _report(db, "at_desk", at("10:00"))
    assert _send(db, _settings(), at("10:01"), "k-1") == "sent"
    assert _payloads(db) == [EXISTING_PAYLOAD]


@pytest.mark.parametrize("case", ["no_record", "stale", "disabled"])
def test_unknown_leaves_the_payload_byte_for_byte_as_today(db, case):
    settings = _settings()
    if case == "stale":
        _report(db, "away", at("10:00"))
        now = at("10:00") + STALE_MS + 1
    else:
        now = at("10:01")
        if case == "disabled":
            _report(db, "away", at("10:00"))
            settings = _settings(presence_enabled=False)
    assert _send(db, settings, now, "k-1") == "sent"
    with sqlite3.connect(db) as conn:
        raw = conn.execute("SELECT payload_json FROM notification").fetchone()[0]
    assert raw == json.dumps(EXISTING_PAYLOAD)
    assert json.loads(raw) == EXISTING_PAYLOAD


def test_brief_while_away_is_also_quiet(db):
    _report(db, "away", at("08:29"))
    assert _send(db, _settings(), at("08:30"), "b-1", kind="brief", urgency="today",
                 allow_off_hours=True, category="results", severity="info") == "sent_quiet"
    assert _payloads(db)[0]["delivery"] == "center_only"


def test_delivery_is_only_ever_missing_or_center_only(db):
    now = at("10:00")
    for i, (state, enabled, urgency) in enumerate(
        itertools.product(("at_desk", "away", None), (True, False), ("now", "today"))
    ):
        if state is not None:
            _report(db, state, now)
        _send(db, _settings(presence_enabled=enabled, daily_notification_limit=20), now,
              f"k-{i}", urgency=urgency)
        now += MIN
    payloads = _payloads(db)
    assert len(payloads) == 12
    assert {p.get("delivery", "missing") for p in payloads} <= {"missing", "center_only"}


def test_quiet_notifications_still_count_toward_the_daily_limit(db):
    _report(db, "away", at("10:00"))
    settings = _settings(daily_notification_limit=1)
    assert _send(db, settings, at("10:01"), "k-1") == "sent_quiet"
    assert _send(db, settings, at("10:02"), "k-2") == "deferred_limit"


def test_zone_and_limit_are_judged_before_presence(db):
    _report(db, "away", at("23:00"))
    assert _send(db, _settings(), at("23:01"), "k-1") == "deferred_zone"
    assert _payloads(db) == []


def test_sent_quiet_is_not_recorded_as_deferred():
    assert _delivery_output("sent_quiet") == {"delivery": "sent_quiet", "deferred": 0}


# ── 三个新设置键（契约 3.5）──────────────────────────────────────────────────


def test_new_setting_defaults():
    s = sanitize_proactive_settings(None)
    assert (s["presence_enabled"], s["catch_up_after_min"], s["global_shortcuts_enabled"]) == (
        True, 30, True,
    )


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("presence_enabled", False),
        ("global_shortcuts_enabled", False),
        *[("catch_up_after_min", v) for v in (15, 30, 60, 120, 240)],
    ],
)
def test_new_settings_accept_valid_values(tmp_path, key, value):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    assert save_proactive_settings(path, {key: value})[key] == value
    assert load_proactive_settings(path)[key] == value


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("presence_enabled", 1),
        ("presence_enabled", "true"),
        ("presence_enabled", None),
        ("global_shortcuts_enabled", 0),
        ("global_shortcuts_enabled", "false"),
        ("catch_up_after_min", 45),
        ("catch_up_after_min", 30.0),
        ("catch_up_after_min", "30"),
        ("catch_up_after_min", True),
        ("catch_up_after_min", 0),
    ],
)
def test_new_settings_reject_invalid_values(key, value):
    with pytest.raises(ValueError, match=f"^{key}: "):
        sanitize_proactive_settings({key: value}, strict=True)
    assert sanitize_proactive_settings({key: value})[key] == sanitize_proactive_settings(None)[key]


# ── 在场感知关掉期间不算离开 ─────────────────────────────────────────────────


def _seed_unseen_away(db) -> None:
    presence.report_presence(db, "at_desk", 10 * HOUR_MS)
    presence.report_presence(db, "at_desk", 10 * HOUR_MS + AFTER)
    assert presence.load_record(db)["away"]["seen"] is False


def test_off_then_on_after_a_long_time_makes_no_away(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    presence.report_presence(db, "at_desk", 10 * HOUR_MS)
    save_proactive_settings(db, {"presence_enabled": False})
    save_proactive_settings(db, {"presence_enabled": True})
    record, written = presence.report_presence(db, "at_desk", 10 * HOUR_MS + 5 * HOUR_MS)
    assert (record["away"], written) == (None, False)


def test_a_late_report_while_off_leaves_no_gap_start(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    presence.report_presence(db, "at_desk", 10 * HOUR_MS)
    save_proactive_settings(db, {"presence_enabled": False})
    assert presence.report_presence(db, "away", 10 * HOUR_MS + MIN) == (None, False)
    assert presence.load_record(db) is None
    save_proactive_settings(db, {"presence_enabled": True})
    record, written = presence.report_presence(db, "at_desk", 10 * HOUR_MS + 5 * HOUR_MS)
    assert (record["away"], written) == (None, False)


def test_turning_off_drops_an_unseen_catch_up(tmp_path):
    world = World(tmp_path)
    world.suggestion(kind="matter", new_matter_title="新事项", created_at=NOW_MS - 10 * MIN)
    presence.report_presence(world.sync_db, "at_desk", NOW_MS - 2 * HOUR_MS)
    presence.report_presence(world.sync_db, "at_desk", NOW_MS)
    save_proactive_settings(world.sync_db, {"presence_enabled": False})
    data = presence.build_ambient(
        sync_db_path=world.sync_db, chat_db_path=world.chat_db,
        custom_agents_enabled=False, now_ms=NOW_MS,
    )
    assert data["catch_up"] is None and data["presence"] == "unknown"


def test_saving_other_settings_keeps_the_record(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    _seed_unseen_away(db)
    save_proactive_settings(db, {"catch_up_after_min": 60})
    save_proactive_settings(db, {"presence_enabled": True})
    assert presence.load_record(db)["away"]["seen"] is False


def test_ambient_hides_catch_up_while_disabled_even_with_a_record(tmp_path):
    world = World(tmp_path)
    world.suggestion(kind="matter", new_matter_title="新事项", created_at=NOW_MS - 10 * MIN)
    presence.report_presence(world.sync_db, "at_desk", NOW_MS - 2 * HOUR_MS)
    presence.report_presence(world.sync_db, "at_desk", NOW_MS)
    # 绕过保存入口直接写设置，模拟残留记录
    with sqlite3.connect(world.sync_db) as conn:
        conn.execute(
            "INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, 0) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ("assistant.proactive.v1", json.dumps({"presence_enabled": False})),
        )
    data = presence.build_ambient(
        sync_db_path=world.sync_db, chat_db_path=world.chat_db,
        custom_agents_enabled=False, now_ms=NOW_MS,
    )
    assert data["catch_up"] is None


def test_a_report_while_off_clears_a_leftover_record(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    presence.report_presence(db, "at_desk", 10 * HOUR_MS)
    # 绕过保存入口直接写设置，记录残留；晚到的上报要把它清掉
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, 0) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ("assistant.proactive.v1", json.dumps({"presence_enabled": False})),
        )
    assert presence.load_record(db) is not None
    assert presence.report_presence(db, "at_desk", 10 * HOUR_MS + MIN) == (None, False)
    assert presence.load_record(db) is None
