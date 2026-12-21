"""放行窗口的设置键 `rule_send_window_seconds`（阶段 4 契约 3.5）和本阶段的错误码登记（3.6）。

键挂在 `assistant.proactive.v1` 上：缺省 60、30 到 300、步长 10；严格模式报错、消息以键名开头；
读取时坏值回缺省；经 `GET/PUT /api/assistant/settings` 读写。测试数据全部虚构。
"""

from __future__ import annotations

import json
import os
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import ERROR_CODE_TO_HTTP, app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.mail.sync_store import SyncStore
from src.proactive.settings import (
    PROACTIVE_SETTINGS_STATE_KEY,
    load_proactive_settings,
    sanitize_proactive_settings,
    save_proactive_settings,
)

KEY = "rule_send_window_seconds"


def test_default_is_60():
    assert sanitize_proactive_settings(None)[KEY] == 60


@pytest.mark.parametrize("value", [30, 40, 60, 120, 290, 300])
def test_valid_values_accepted(value):
    out = sanitize_proactive_settings({KEY: value}, strict=True)
    assert out[KEY] == value
    assert type(out[KEY]) is int


@pytest.mark.parametrize(
    "value", [20, 29, 0, -60, 310, 301, 45, 61, 60.0, "60", True, None, [60]]
)
def test_invalid_values_rejected_strict_and_dropped_lenient(value):
    with pytest.raises(ValueError, match=f"^{KEY}:"):
        sanitize_proactive_settings({KEY: value}, strict=True)
    assert sanitize_proactive_settings({KEY: value})[KEY] == 60


def test_save_load_round_trip_and_bad_stored_value_falls_back(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    assert load_proactive_settings(path)[KEY] == 60
    saved = save_proactive_settings(path, {KEY: 180})
    assert saved[KEY] == 180
    assert load_proactive_settings(path)[KEY] == 180
    with pytest.raises(ValueError, match=f"^{KEY}:"):
        save_proactive_settings(path, {KEY: 15})
    assert load_proactive_settings(path)[KEY] == 180

    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE sync_state SET value=? WHERE key=?",
            (json.dumps({KEY: 7, "daily_notification_limit": 3}), PROACTIVE_SETTINGS_STATE_KEY),
        )
    loaded = load_proactive_settings(path)
    assert (loaded[KEY], loaded["daily_notification_limit"]) == (60, 3)


@pytest.fixture
def http(tmp_path):
    path = str(tmp_path / "settings-api.db")
    SyncStore(path)
    settings = SimpleNamespace(sync_store_db_path=path)
    overrides = {verify_cf_access: lambda: None, get_settings: lambda: settings}
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        yield client
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def test_settings_api_reads_and_writes_the_window(http):
    assert http.get("/api/assistant/settings").json()["data"][KEY] == 60

    response = http.put("/api/assistant/settings", json={KEY: 90})
    assert response.status_code == 200, response.text
    assert response.json()["data"][KEY] == 90
    assert http.get("/api/assistant/settings").json()["data"][KEY] == 90

    bad = http.put("/api/assistant/settings", json={KEY: 95})
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "E_INVALID_ARG"
    assert http.get("/api/assistant/settings").json()["data"][KEY] == 90


@pytest.mark.parametrize(
    "code,status",
    [
        ("E_RULE_LEVEL_NOT_ALLOWED", 400),
        ("E_RULE_DUPLICATE", 409),
        ("E_RULE_LIMIT", 409),
        ("E_RULE_HIT_INVALID", 409),
        ("E_RULE_REVOKED", 409),
    ],
)
def test_stage4_error_codes_are_registered(code, status):
    """用到它们的接口在后面的包里才有; 没登记的错误码会被兜底成 500。"""
    assert ERROR_CODE_TO_HTTP[code] == status
