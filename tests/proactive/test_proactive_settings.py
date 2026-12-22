"""助手主动设置的校验、读写（stage-2 契约 8.1、8.2）。"""

from __future__ import annotations

import json
import sqlite3

import pytest

from src.proactive.settings import (
    DEFAULT_PROACTIVE_SETTINGS,
    PROACTIVE_SETTINGS_STATE_KEY,
    load_autonomy,
    load_proactive_settings,
    sanitize_proactive_settings,
    save_proactive_settings,
)


def _db(tmp_path):
    path = tmp_path / "sync_store.db"
    conn = sqlite3.connect(str(path))
    conn.execute("CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT, updated_at REAL)")
    conn.commit()
    conn.close()
    return str(path)


def _write_raw(db_path, value):
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT OR REPLACE INTO sync_state (key, value, updated_at) VALUES (?, ?, 0)",
        (PROACTIVE_SETTINGS_STATE_KEY, value),
    )
    conn.commit()
    conn.close()


def test_defaults_match_contract_table():
    assert sanitize_proactive_settings(None) == {
        "paused": False,
        "triage_model": "claude-sonnet-5-5",
        "daily_budget_usd": 20,
        "daily_notification_limit": 6,
        "timezone": None,
        "work_days": [1, 2, 3, 4, 5],
        "work_start": "09:00",
        "work_end": "18:00",
        "quiet_enabled": True,
        "quiet_start": "22:00",
        "quiet_end": "08:00",
        "brief_time": "08:30",
        "check_in_interval_min": 150,
        "task_budget_usd": 3,
        "task_daily_budget_usd": 30,
        "rule_send_window_seconds": 60,
        "presence_enabled": True,
        "catch_up_after_min": 30,
        "global_shortcuts_enabled": True,
        "autonomy": "proactive",
        "agent_autonomy": {},
    }


def test_returned_defaults_are_copies():
    a = sanitize_proactive_settings(None)
    a["work_days"].append(6)
    assert DEFAULT_PROACTIVE_SETTINGS["work_days"] == [1, 2, 3, 4, 5]
    assert sanitize_proactive_settings(None)["work_days"] == [1, 2, 3, 4, 5]


VALID = [
    ("paused", True, True),
    ("quiet_enabled", False, False),
    ("triage_model", "claude-opus-5-5", "claude-opus-5-5"),
    ("triage_model", "prov_1:claude-sonnet-5-5", "prov_1:claude-sonnet-5-5"),
    ("triage_model", "org/model@v1.2", "org/model@v1.2"),
    ("triage_model", "m" * 128, "m" * 128),
    ("triage_model", "claude-opus-5-5[1m]", "claude-opus-5-5[1m]"),
    ("triage_model", "prov:claude-opus-5[1m]", "prov:claude-opus-5[1m]"),
    ("daily_budget_usd", 0.5, 0.5),
    ("daily_budget_usd", 500, 500.0),
    ("daily_budget_usd", 12.5, 12.5),
    ("daily_notification_limit", 0, 0),
    ("daily_notification_limit", 20, 20),
    ("timezone", "Asia/Shanghai", "Asia/Shanghai"),
    ("timezone", None, None),
    ("timezone", "", None),
    ("work_days", [5, 1, 1, 7], [1, 5, 7]),
    ("work_days", [], []),
    ("work_start", "00:00", "00:00"),
    ("work_end", "23:59", "23:59"),
    ("quiet_start", "23:30", "23:30"),
    ("quiet_end", "07:00", "07:00"),
    ("brief_time", "07:45", "07:45"),
    ("check_in_interval_min", 60, 60),
    ("check_in_interval_min", 240, 240),
    ("autonomy", "careful", "careful"),
    ("autonomy", "proactive", "proactive"),
]


@pytest.mark.parametrize("key,value,expected", VALID)
def test_valid_value_accepted_strict(key, value, expected):
    out = sanitize_proactive_settings({key: value}, strict=True)
    assert out[key] == expected


INVALID = [
    ("paused", 1),
    ("paused", "true"),
    ("quiet_enabled", None),
    ("triage_model", ""),
    ("triage_model", "m" * 129),
    ("triage_model", "claude sonnet"),
    ("triage_model", "claude-sonnet-5-5\n"),
    ("triage_model", "claude\tsonnet"),
    ("triage_model", "claude\x00sonnet"),
    ("triage_model", "claude\x7fsonnet"),
    ("triage_model", "模型"),
    ("triage_model", "claude-sonnet-5-5\u00e9"),
    ("triage_model", None),
    ("triage_model", 5),
    ("daily_budget_usd", 0.4),
    ("daily_budget_usd", 0),
    ("daily_budget_usd", 500.5),
    ("daily_budget_usd", 12.3),
    ("daily_budget_usd", "20"),
    ("daily_budget_usd", True),
    ("daily_budget_usd", float("nan")),
    ("daily_budget_usd", float("inf")),
    ("daily_notification_limit", -1),
    ("daily_notification_limit", 21),
    ("daily_notification_limit", 6.0),
    ("daily_notification_limit", True),
    ("timezone", "Mars/Olympus"),
    ("timezone", "../etc/passwd"),
    ("timezone", 8),
    ("work_days", [0]),
    ("work_days", [8]),
    ("work_days", [1, "2"]),
    ("work_days", [True]),
    ("work_days", "1,2,3"),
    ("work_start", "9:00"),
    ("work_start", "09:00\n"),
    ("brief_time", "08:30\n"),
    ("work_start", "24:00"),
    ("work_end", "18:60"),
    ("quiet_start", "22:00:00"),
    ("brief_time", None),
    ("check_in_interval_min", 100),
    ("check_in_interval_min", 150.0),
    ("check_in_interval_min", "150"),
    ("autonomy", "Proactive"),
    ("autonomy", ""),
    ("autonomy", True),
    ("autonomy", None),
    ("autonomy", ["proactive"]),
]


@pytest.mark.parametrize("key,value", INVALID)
def test_invalid_value_rejected_strict_and_dropped_lenient(key, value):
    with pytest.raises(ValueError, match=f"^{key}:"):
        sanitize_proactive_settings({key: value}, strict=True)
    assert sanitize_proactive_settings({key: value})[key] == DEFAULT_PROACTIVE_SETTINGS[key]


def test_unknown_key_strict_raises_lenient_ignores():
    with pytest.raises(ValueError, match="^bogus:"):
        sanitize_proactive_settings({"bogus": 1}, strict=True)
    out = sanitize_proactive_settings({"bogus": 1, "paused": True})
    assert "bogus" not in out
    assert out["paused"] is True


def test_work_end_must_be_later_than_work_start():
    with pytest.raises(ValueError, match="^work_end:"):
        sanitize_proactive_settings({"work_start": "18:00", "work_end": "18:00"}, strict=True)
    with pytest.raises(ValueError, match="^work_end:"):
        sanitize_proactive_settings({"work_start": "20:00", "work_end": "06:00"}, strict=True)
    # 只改一端时按合并后的结果判
    with pytest.raises(ValueError, match="^work_end:"):
        sanitize_proactive_settings({"work_start": "19:00"}, strict=True)
    lenient = sanitize_proactive_settings({"work_start": "19:00", "work_end": "10:00"})
    assert (lenient["work_start"], lenient["work_end"]) == ("09:00", "18:00")


def test_quiet_start_must_differ_from_quiet_end():
    with pytest.raises(ValueError, match="^quiet_start:"):
        sanitize_proactive_settings({"quiet_start": "08:00"}, strict=True)
    lenient = sanitize_proactive_settings({"quiet_start": "07:00", "quiet_end": "07:00"})
    assert (lenient["quiet_start"], lenient["quiet_end"]) == ("22:00", "08:00")
    # 跨午夜是合法的
    assert sanitize_proactive_settings({"quiet_start": "23:00", "quiet_end": "06:00"}, strict=True)[
        "quiet_end"
    ] == "06:00"


def test_patch_merges_onto_base():
    base = sanitize_proactive_settings({"paused": True, "daily_budget_usd": 5}, strict=True)
    out = sanitize_proactive_settings({"brief_time": "07:00"}, base=base, strict=True)
    assert out["paused"] is True
    assert out["daily_budget_usd"] == 5.0
    assert out["brief_time"] == "07:00"
    assert out["work_days"] == [1, 2, 3, 4, 5]


def test_load_missing_db_file_returns_defaults(tmp_path):
    assert load_proactive_settings(str(tmp_path / "nope" / "missing.db")) == DEFAULT_PROACTIVE_SETTINGS
    assert load_proactive_settings("") == DEFAULT_PROACTIVE_SETTINGS


def test_load_without_table_or_key_returns_defaults(tmp_path):
    empty = tmp_path / "empty.db"
    sqlite3.connect(str(empty)).close()
    assert load_proactive_settings(str(empty)) == DEFAULT_PROACTIVE_SETTINGS
    assert load_proactive_settings(_db(tmp_path)) == DEFAULT_PROACTIVE_SETTINGS


@pytest.mark.parametrize("raw", ["{not json", "[1, 2]", "null", "", '"text"'])
def test_load_corrupt_value_returns_defaults(tmp_path, raw):
    db = _db(tmp_path)
    _write_raw(db, raw)
    assert load_proactive_settings(db) == DEFAULT_PROACTIVE_SETTINGS


def test_load_keeps_valid_keys_and_drops_bad_ones(tmp_path):
    db = _db(tmp_path)
    _write_raw(
        db,
        json.dumps(
            {"paused": True, "daily_budget_usd": -3, "work_start": "10:00", "legacy": 1}
        ),
    )
    out = load_proactive_settings(db)
    assert out["paused"] is True
    assert out["daily_budget_usd"] == 20
    assert out["work_start"] == "10:00"
    assert "legacy" not in out


def test_save_validates_merges_and_persists(tmp_path):
    db = _db(tmp_path)
    saved = save_proactive_settings(db, {"paused": True, "work_days": [3, 1]})
    assert saved["paused"] is True
    assert saved["work_days"] == [1, 3]
    saved2 = save_proactive_settings(db, {"timezone": "Europe/Berlin"})
    assert saved2["paused"] is True
    assert saved2["timezone"] == "Europe/Berlin"
    assert load_proactive_settings(db) == saved2

    with pytest.raises(ValueError, match="^daily_notification_limit:"):
        save_proactive_settings(db, {"daily_notification_limit": 99})
    with pytest.raises(ValueError, match="^nope:"):
        save_proactive_settings(db, {"nope": True})
    assert load_proactive_settings(db) == saved2


def test_save_creates_sync_state_when_missing(tmp_path):
    db = str(tmp_path / "fresh.db")
    save_proactive_settings(db, {"brief_time": "07:30"})
    assert load_proactive_settings(db)["brief_time"] == "07:30"


def test_autonomy_is_proactive_until_the_user_picks_careful(tmp_path):
    db = _db(tmp_path)
    assert load_autonomy(db) == "proactive"
    save_proactive_settings(db, {"paused": True})
    assert load_autonomy(db) == "proactive"
    save_proactive_settings(db, {"autonomy": "careful"})
    assert load_autonomy(db) == "careful"


@pytest.mark.parametrize(
    "raw", ["{not json", "[1, 2]", "null", "", '{"autonomy": "PROACTIVE"}', '{"autonomy": true}']
)
def test_autonomy_falls_back_to_careful_when_the_stored_value_is_broken(tmp_path, raw):
    """放宽权限的判定读不准时必须落在收紧的一侧，不能跟着缺省值走。"""
    db = _db(tmp_path)
    _write_raw(db, raw)
    assert load_autonomy(db) == "careful"


def test_autonomy_falls_back_to_careful_when_the_db_is_unreadable(tmp_path):
    assert load_autonomy("") == "careful"
    assert load_autonomy(str(tmp_path / "nope" / "missing.db")) == "careful"
    not_a_db = tmp_path / "garbage.db"
    not_a_db.write_text("this is not sqlite" * 100)
    assert load_autonomy(str(not_a_db)) == "careful"


@pytest.mark.parametrize("total", ["careful", "proactive"])
def test_an_agent_with_its_own_level_uses_it_and_the_others_follow_the_total(tmp_path, total):
    db = _db(tmp_path)
    save_proactive_settings(
        db, {"autonomy": total, "agent_autonomy": {"a": "careful", "b": "proactive"}}
    )
    assert load_autonomy(db, "a") == "careful"
    assert load_autonomy(db, "b") == "proactive"
    assert load_autonomy(db, "c") == total
    assert load_autonomy(db) == total


def test_patching_agent_autonomy_replaces_the_whole_map(tmp_path):
    db = _db(tmp_path)
    save_proactive_settings(db, {"agent_autonomy": {"a": "careful"}})
    saved = save_proactive_settings(db, {"agent_autonomy": {"b": "careful"}})
    assert saved["agent_autonomy"] == {"b": "careful"}
    assert load_autonomy(db, "a") == "proactive"


@pytest.mark.parametrize(
    "value",
    [
        [],
        None,
        {"a": "free"},
        {"a": True},
        {"": "careful"},
        {"  ": "careful"},
        {"a" * 129: "careful"},
        {f"agent-{i}": "careful" for i in range(201)},
    ],
)
def test_save_rejects_a_bad_agent_autonomy_map(tmp_path, value):
    with pytest.raises(ValueError, match="^agent_autonomy:"):
        save_proactive_settings(_db(tmp_path), {"agent_autonomy": value})


@pytest.mark.parametrize(
    "overrides", ['{"a": "PROACTIVE"}', '{"a": null}', '{"a": 1}', "[1]", '"proactive"']
)
def test_an_unreadable_agent_level_is_careful_even_when_the_total_is_proactive(tmp_path, overrides):
    db = _db(tmp_path)
    _write_raw(db, f'{{"autonomy": "proactive", "agent_autonomy": {overrides}}}')
    assert load_autonomy(db, "a") == "careful"


def test_saving_something_else_keeps_an_unreadable_agent_level_careful(tmp_path):
    db = _db(tmp_path)
    _write_raw(db, '{"agent_autonomy": {"a": "free", "": "proactive", "b": "proactive"}}')
    saved = save_proactive_settings(db, {"paused": True})
    assert saved["agent_autonomy"] == {"a": "careful", "b": "proactive"}
    assert load_autonomy(db, "a") == "careful"


def test_an_agent_level_is_careful_when_the_db_is_unreadable(tmp_path):
    assert load_autonomy("", "a") == "careful"
    assert load_autonomy(str(tmp_path / "nope" / "missing.db"), "a") == "careful"
