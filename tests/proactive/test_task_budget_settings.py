"""行动项运行的两个预算设置和状态里的 `task_budget`（阶段 3 契约 3.7、8.8）。

两个键挂在阶段 2 的 `assistant.proactive.v1` 上：缺省、范围、步长；严格模式报错、消息以
键名开头；读取时坏值回缺省；`build_status` 的 `task_budget` 取设置里的每日总额和账本里当天
已花。测试数据全部虚构。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

import pytest

from src.agents import cost_ledger
from src.mail.sync_store import SyncStore
from src.proactive.metrics import build_status
from src.proactive.settings import (
    PROACTIVE_SETTINGS_STATE_KEY,
    load_proactive_settings,
    sanitize_proactive_settings,
    save_proactive_settings,
)


def test_defaults():
    out = sanitize_proactive_settings(None)
    assert (out["task_budget_usd"], out["task_daily_budget_usd"]) == (3.0, 30.0)


@pytest.mark.parametrize(
    "key,value,expected",
    [
        ("task_budget_usd", 0.5, 0.5),
        ("task_budget_usd", 100, 100.0),
        ("task_budget_usd", 7.5, 7.5),
        ("task_daily_budget_usd", 1, 1.0),
        ("task_daily_budget_usd", 500, 500.0),
        ("task_daily_budget_usd", 42.5, 42.5),
    ],
)
def test_valid_values_accepted(key, value, expected):
    out = sanitize_proactive_settings({key: value}, strict=True)
    assert out[key] == expected
    assert type(out[key]) is float


@pytest.mark.parametrize(
    "key,value",
    [
        ("task_budget_usd", 0.4),
        ("task_budget_usd", 0),
        ("task_budget_usd", 100.5),
        ("task_budget_usd", 3.3),
        ("task_budget_usd", "3"),
        ("task_budget_usd", True),
        ("task_budget_usd", None),
        ("task_budget_usd", float("nan")),
        ("task_daily_budget_usd", 0.5),
        ("task_daily_budget_usd", 500.5),
        ("task_daily_budget_usd", 30.25),
        ("task_daily_budget_usd", float("inf")),
    ],
)
def test_invalid_values_rejected_strict_and_dropped_lenient(key, value):
    with pytest.raises(ValueError, match=f"^{key}:"):
        sanitize_proactive_settings({key: value}, strict=True)
    assert sanitize_proactive_settings({key: value})[key] == sanitize_proactive_settings(None)[key]


def _db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    return path


def test_save_and_load_round_trip_and_bad_stored_values_fall_back(tmp_path):
    path = _db(tmp_path)
    saved = save_proactive_settings(path, {"task_budget_usd": 5, "task_daily_budget_usd": 60})
    assert (saved["task_budget_usd"], saved["task_daily_budget_usd"]) == (5.0, 60.0)
    assert load_proactive_settings(path) == saved
    with pytest.raises(ValueError, match="^task_daily_budget_usd:"):
        save_proactive_settings(path, {"task_daily_budget_usd": 0})
    assert load_proactive_settings(path) == saved

    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE sync_state SET value=? WHERE key=?",
            (
                json.dumps({"task_budget_usd": -1, "task_daily_budget_usd": 45}),
                PROACTIVE_SETTINGS_STATE_KEY,
            ),
        )
    loaded = load_proactive_settings(path)
    assert (loaded["task_budget_usd"], loaded["task_daily_budget_usd"]) == (3.0, 45.0)


def test_status_task_budget_is_the_daily_limit_and_todays_spend(tmp_path):
    path = _db(tmp_path)
    settings = save_proactive_settings(path, {"timezone": "UTC", "task_daily_budget_usd": 12.5})
    now = int(datetime(2027, 1, 18, 10, tzinfo=timezone.utc).timestamp() * 1000)
    yesterday = now - 24 * 60 * 60 * 1000
    for job_id, at, cost in ((1, now, 0.75), (2, now, 1.5), (3, yesterday, 4.0)):
        cost_ledger.record_job_cost(
            path, job_id=job_id, matter_id=1, dispatch_id=job_id, model=None,
            cost_usd=cost, cost_source="catalog", now_ms=at,
        )
    data = build_status(path, settings, now_ms=now)
    assert data["task_budget"] == {"limit_usd": 12.5, "spent_usd": 2.25}
    # 和阶段 2 的主动预算分开。
    assert data["budget"]["limit_usd"] == 20.0 and data["budget"]["spent_usd"] == 0.0
