from __future__ import annotations

import os
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers.matters import get_attention_service, get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.attention import AttentionService
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

NOW = 1_786_464_000_000


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "attention-api.db"
    SyncStore(str(path))
    settings = SimpleNamespace(
        sync_store_db_path=str(path)
    )
    repo = MatterRepository(path)
    matter_service = MatterService(repo, clock_ms=lambda: NOW)
    attention = AttentionService(repo, clock_ms=lambda: NOW)
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_matter_service] = lambda: matter_service
    app.dependency_overrides[get_attention_service] = lambda: attention
    with TestClient(app) as client:
        yield client, str(path), matter_service, attention
    app.dependency_overrides.clear()


def _mutation(key):
    return {"source": "desktop_ui", "idempotency_key": key}


def test_attention_rest_triage_and_no_version_bump(env):
    client, path, matter_service, attention = env
    created = client.post(
        "/api/matters", json={"title": "Attention API", "mutation": _mutation("create")}
    ).json()["data"]
    matter = created["matter"]
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO matter_update(matter_id,review_status,anchored_matter_version," 
            "original_proposal_json,changes_json,citations_json,created_by_kind,is_stale,created_at) "
            "VALUES (?,'pending',?,'{}','[]','[]','agent',0,?)",
            (matter["id"], matter["version"], NOW),
        )
        conn.commit()
    signal = attention.open_signal(
        matter_id=matter["id"], kind="needs_review", subject_key="update:1",
        severity="info", why="有一条 Agent 提案等待评审", payload={"update_id": 1},
    )
    assert signal is not None

    global_list = client.get("/api/matters/attention")
    assert global_list.status_code == 200
    assert global_list.json()["data"]["items"][0]["matter"]["public_id"] == matter["public_id"]
    detail = client.get(f"/api/matters/{matter['public_id']}/attention")
    assert detail.status_code == 200

    snoozed = client.post(
        f"/api/matters/{matter['public_id']}/attention/{signal['id']}/snooze",
        json={"preset": "3d", "mutation": _mutation("snooze")},
    )
    assert snoozed.status_code == 200
    assert snoozed.json()["data"]["version"] == matter["version"]
    replay = client.post(
        f"/api/matters/{matter['public_id']}/attention/{signal['id']}/snooze",
        json={"preset": "3d", "mutation": _mutation("snooze")},
    )
    assert replay.status_code == 200
    with sqlite3.connect(path) as conn:
        row = conn.execute("SELECT version FROM matter WHERE id=?", (matter["id"],)).fetchone()
        proposal = conn.execute("SELECT is_stale FROM matter_update WHERE id=1").fetchone()
    assert row[0] == matter["version"]
    assert proposal[0] == 0

    resolved = client.post(
        f"/api/matters/{matter['public_id']}/attention/{signal['id']}/resolve",
        json={"mutation": _mutation("resolve")},
    )
    assert resolved.status_code == 200


def test_attention_snooze_accepts_an_explicit_until(env):
    """0813 轮 3 批 R —— gateway 的 ``matter_attention_triage`` 走的是 **explicit ``until``**，
    不是界面那个 ``preset='3d'``。上面那条用例只覆盖了 preset 分支，于是 router 里
    ``until = body.get("until")`` 这一支到本批为止一次都没被端到端跑过。

    顺带钉住服务端的时间闸：``until`` 落在过去 ⇒ 400 E_INVALID_ARG（不是静默按 now 处理）。
    """
    client, path, _, attention = env
    matter = client.post(
        "/api/matters", json={"title": "Snooze until", "mutation": _mutation("until-create")}
    ).json()["data"]["matter"]
    signal = attention.open_signal(
        matter_id=matter["id"], kind="wait_overdue", subject_key="wait:1",
        severity="warn", why="对方 5 天没回",
    )
    assert signal is not None

    future = NOW + 86_400_000
    ok = client.post(
        f"/api/matters/{matter['public_id']}/attention/{signal['id']}/snooze",
        json={
            "until": future,
            "mutation": {"source": "ai_gateway", "idempotency_key": "until-1"},
        },
    )
    assert ok.status_code == 200
    with sqlite3.connect(path) as conn:
        row = conn.execute(
            "SELECT state, snoozed_until FROM matter_attention WHERE id=?", (signal["id"],)
        ).fetchone()
    assert row[0] == "snoozed"
    assert row[1] == future

    past = client.post(
        f"/api/matters/{matter['public_id']}/attention/{signal['id']}/snooze",
        json={
            "until": NOW - 1,
            "mutation": {"source": "ai_gateway", "idempotency_key": "until-2"},
        },
    )
    assert past.status_code == 400
    assert past.json()["error"]["code"] == "E_INVALID_ARG"


def test_attention_reopen_endpoint(env):
    client, path, _, attention = env
    matter = client.post(
        "/api/matters", json={"title": "Reopen", "mutation": _mutation("reopen-create")}
    ).json()["data"]["matter"]

    def open_signal():
        return attention.open_signal(
            matter_id=matter["id"], kind="run_failed", subject_key="run:1",
            severity="critical", why="run 失败",
        )

    signal = open_signal()
    base_url = f"/api/matters/{matter['public_id']}/attention"
    dismissed = client.post(
        f"{base_url}/{signal['id']}/dismiss", json={"mutation": _mutation("ro-dismiss")}
    )
    assert dismissed.status_code == 200
    body = {"mutation": _mutation("ro-1")}
    url = f"{base_url}/{signal['id']}/reopen"
    first = client.post(url, json=body, headers={"Idempotency-Key": "ro-1"})
    assert first.status_code == 200
    data = first.json()["data"]
    assert data["signal"]["state"] == "open"
    assert data["signal"]["dismissed_at"] is None
    assert data["version"] == matter["version"]
    assert len(data["event_ids"]) == 1
    assert client.post(url, json=body).json()["data"]["event_ids"] == data["event_ids"]

    assert client.post(url, json={}).status_code == 400
    missing = client.post(f"{base_url}/9999/reopen", json={"mutation": _mutation("ro-x")})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "E_CHILD_NOT_FOUND"

    client.post(f"{base_url}/{signal['id']}/resolve", json={"mutation": _mutation("ro-res")})
    newer = open_signal()
    conflict = client.post(url, json={"mutation": _mutation("ro-2")})
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "E_CONFLICT"
    assert conflict.json()["data"]["signal"]["id"] == newer["id"]


def test_matter_notify_level_default_put_and_validation(env, tmp_path, monkeypatch):
    from src.agent_config.store import reset_agent_config_store_cache

    client, _, _, _ = env
    monkeypatch.setenv(
        "MAILAGENT_AGENT_CONFIG_DB_PATH", str(tmp_path / "agent_config.db")
    )
    reset_agent_config_store_cache()
    assert client.get("/api/matters/notify-level").json()["data"]["level"] == "high"
    updated = client.put("/api/matters/notify-level", json={"level": "all"})
    assert updated.status_code == 200
    assert client.get("/api/matters/notify-level").json()["data"]["level"] == "all"
    invalid = client.put("/api/matters/notify-level", json={"level": "loud"})
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "E_INVALID_ARG"
    reset_agent_config_store_cache()
