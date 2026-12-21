from __future__ import annotations

import sqlite3
import os
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access, verify_local_token
from src.api.deps import get_settings
from src.api.routers.contacts import get_contact_repository
from src.contacts.repository import ContactRepository
from src.mail.sync_store import SyncStore


@pytest.fixture
def api(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO contact (id, display_name, kind, created_at, updated_at) "
            "VALUES (1,'Alice','person',1,1)"
        )
        conn.execute(
            "INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at) "
            "VALUES (1,'alice@example.com',1,1)"
        )
        conn.execute(
            "INSERT INTO email_metadata (internal_id, message_id, date_received) "
            "VALUES (10,'m-1','2026-08-19T08:00:00-07:00')"
        )
        conn.commit()
    settings = SimpleNamespace(
        sync_store_db_path=str(path),
        user_email="",
        self_emails="",
    )
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[verify_local_token] = lambda: None
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_contact_repository] = lambda: ContactRepository(path)
    with TestClient(app) as client:
        yield client, settings, str(path)
    app.dependency_overrides.clear()


def _proposal_payload(suggestion_type="identity", payload=None):
    return {
        "type": suggestion_type,
        "contact_ids": [1],
        "payload": payload or {"field": "organization", "value": "ACME"},
        "evidence": [{"message_id": "m-1", "quote": "ACME"}],
        "confidence": 0.8,
    }


def test_agent_leg_create_owner_list_and_ignore(api):
    client, _, _ = api
    created = client.post("/api/contacts/agent/proposals", json=_proposal_payload())
    assert created.status_code == 200, created.text
    suggestion_id = created.json()["data"]["id"]
    listed = client.get("/api/contacts/suggestions")
    assert listed.status_code == 200
    assert listed.json()["data"]["items"][0]["id"] == suggestion_id
    ignored = client.post(f"/api/contacts/suggestions/{suggestion_id}/ignore")
    assert ignored.status_code == 200
    assert ignored.json()["data"]["status"] == "ignored"


def test_agent_leg_create_publishes_pending_notification_after_commit(api):
    """通知中心接线 (task 08-20-notification-center 返工): propose_contact_governance
    在 `with repo.transaction()` 块 commit 之后才调用 notify_pending_suggestion——
    端点走真实 TestClient + 真实 ContactRepository, 覆盖了返工要修的那条调用链。"""
    client, _, path = api
    created = client.post("/api/contacts/agent/proposals", json=_proposal_payload())
    assert created.status_code == 200, created.text

    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM notification ORDER BY id").fetchall()
    assert len(rows) == 1
    row = dict(rows[0])
    assert row["category"] == "reviews"
    assert row["dedupe_key"] == "contact_suggestion:pending"
    assert row["recurrence_no"] == 1


def test_agent_leg_duplicate_proposal_does_not_bump_notification(api):
    client, _, path = api
    first = client.post("/api/contacts/agent/proposals", json=_proposal_payload())
    second = client.post("/api/contacts/agent/proposals", json=_proposal_payload())
    assert first.status_code == second.status_code == 200
    assert first.json()["data"]["created"] is True
    assert second.json()["data"]["created"] is False

    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM notification ORDER BY id").fetchall()
    assert len(rows) == 1
    assert dict(rows[0])["recurrence_no"] == 1


def test_blocked_adopt_commits_before_4xx(api):
    client, _, path = api
    created = client.post(
        "/api/contacts/agent/proposals",
        json=_proposal_payload("former_email", {"email": "alice@example.com"}),
    )
    suggestion_id = created.json()["data"]["id"]
    response = client.post(f"/api/contacts/suggestions/{suggestion_id}/adopt")
    assert 400 <= response.status_code < 500
    assert response.json()["error"]["code"] == "E_PRIMARY_EMAIL_CANNOT_BE_FORMER"
    with sqlite3.connect(path) as conn:
        row = conn.execute(
            "SELECT status, block_reason, decided_at FROM contact_suggestion WHERE id=?",
            (suggestion_id,),
        ).fetchone()
    assert row[0] == "blocked" and "E_PRIMARY_EMAIL_CANNOT_BE_FORMER" in row[1]
    assert row[2] is not None


def test_bulk_adopt_returns_200_with_classified_summary(api):
    """整批口恒 200：merge 进 skipped、被守卫拦下的进 blocked，其余照常采纳
    （逐条 adopt 的 4xx 语义在这里不适用 —— 一条被拦不该把整批结果打回去）。"""
    client, _, path = api
    identity = client.post("/api/contacts/agent/proposals", json=_proposal_payload())
    merge = client.post(
        "/api/contacts/agent/proposals",
        json={**_proposal_payload("merge"), "contact_ids": [1, 1], "payload": {}},
    )
    former = client.post(
        "/api/contacts/agent/proposals",
        json=_proposal_payload("former_email", {"email": "alice@example.com"}),
    )
    assert identity.status_code == merge.status_code == former.status_code == 200

    response = client.post("/api/contacts/suggestions/bulk", json={"action": "adopt"})
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["action"] == "adopt"
    assert data["adopted"] == 1
    assert data["ignored"] == 0
    assert data["skipped"] == [
        {"id": merge.json()["data"]["id"], "reason": "merge_requires_manual_confirmation"}
    ]
    assert [item["id"] for item in data["blocked"]] == [former.json()["data"]["id"]]
    assert data["remaining"] == 1  # merge 那条仍待人工确认
    assert data["contact_ids"] == [1]

    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT organization FROM contact WHERE id=1").fetchone()[0] == "ACME"


def test_bulk_ignore_on_empty_queue_is_200_with_zero_summary(api):
    client, _, _ = api
    response = client.post("/api/contacts/suggestions/bulk", json={"action": "ignore"})
    assert response.status_code == 200
    data = response.json()["data"]
    assert (data["adopted"], data["ignored"], data["remaining"]) == (0, 0, 0)
    assert data["blocked"] == [] and data["skipped"] == []


def test_bulk_rejects_unknown_action(api):
    client, _, _ = api
    response = client.post("/api/contacts/suggestions/bulk", json={"action": "delete"})
    assert 400 <= response.status_code < 500
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


def test_manual_run_idempotent_and_status(api):
    client, _, _ = api
    first = client.post("/api/contacts/agent/run", headers={"Idempotency-Key": "run-1"})
    second = client.post("/api/contacts/agent/run", headers={"Idempotency-Key": "run-1"})
    assert first.status_code == second.status_code == 200
    assert first.json()["data"]["job_id"] == second.json()["data"]["job_id"]
    status = client.get("/api/contacts/agent/status")
    assert status.status_code == 200
    assert status.json()["data"]["enabled"] is True


def test_agent_status_exposes_latest_scan_result(api):
    client, _, path = api
    empty = client.get("/api/contacts/agent/status")
    assert empty.status_code == 200
    assert empty.json()["data"]["last_scan_status"] is None
    assert empty.json()["data"]["last_scan_error"] is None

    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO async_jobs "
            "(job_type, status, last_error, result_json, created_at, updated_at) "
            "VALUES (?, 'failed', 'E_INTERNAL', ?, 123.0, 123.0)",
            ("contact_governance", '{"errorMessage":"response validation failed: agentTitle required"}'),
        )
        conn.commit()

    failed = client.get("/api/contacts/agent/status")
    assert failed.status_code == 200
    assert failed.json()["data"]["last_scan_status"] == "failed"
    assert failed.json()["data"]["last_scan_error"] == "E_INTERNAL"
    assert (
        failed.json()["data"]["last_scan_error_detail"]
        == "response validation failed: agentTitle required"
    )
    assert failed.json()["data"]["auto_adopt"] is False


def test_agent_history_contract_order_limit_and_suggestion_count(api):
    client, _, path = api
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO async_jobs "
            "(job_type, status, result_json, last_error, created_at, updated_at, started_at, finished_at) "
            "VALUES ('contact_governance', 'succeeded', ?, NULL, 10, 12, 11, 12)",
            ('{"suggestions_created":2}',),
        )
        conn.execute(
            "INSERT INTO async_jobs "
            "(job_type, status, result_json, last_error, created_at, updated_at) "
            "VALUES ('contact_governance', 'failed', '{\"errorMessage\":\"boom detail\"}', 'E_DISABLED', 20, 20)"
        )
        conn.commit()
    response = client.get("/api/contacts/agent/history", params={"limit": 2})
    assert response.status_code == 200
    items = response.json()["data"]["items"]
    assert [item["status"] for item in items] == ["failed", "succeeded"]
    assert set(items[0]) == {
        "job_id", "status", "created_at", "started_at", "finished_at",
        "last_error", "last_error_detail", "suggestions_created", "trigger_kind",
    }
    assert items[0]["last_error_detail"] == "boom detail"
    assert items[1]["last_error_detail"] is None
    assert items[0]["suggestions_created"] is None
    assert items[1]["suggestions_created"] == 2
    # async_jobs 存 epoch 秒，对外契约统一毫秒（daily-summary 同款）。
    assert items[1]["created_at"] == 10_000
    assert items[1]["started_at"] == 11_000
    assert items[0]["trigger_kind"] is None
    assert client.get("/api/contacts/agent/history", params={"limit": 51}).status_code == 422


def _seed_second_contact(path):
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO contact (id, display_name, kind, created_at, updated_at) "
            "VALUES (2,'Alice Z','person',1,1)"
        )
        conn.execute(
            "INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at) "
            "VALUES (2,'alice.z@example.com',1,1)"
        )
        conn.commit()


def _merge_proposal():
    return {
        "type": "merge",
        "contact_ids": [1, 2],
        "payload": {"winner_contact_id": 1, "loser_contact_id": 2},
        "evidence": [{"message_id": "m-1", "quote": "ACME"}],
        "confidence": 0.8,
    }


def _pending_ids(client):
    listed = client.get("/api/contacts/suggestions")
    assert listed.status_code == 200, listed.text
    return [item["id"] for item in listed.json()["data"]["items"]]


def test_reopen_ignored_suggestion_puts_it_back_in_pending(api):
    client, _, path = api
    suggestion_id = client.post(
        "/api/contacts/agent/proposals", json=_proposal_payload()
    ).json()["data"]["id"]
    assert client.post(f"/api/contacts/suggestions/{suggestion_id}/ignore").status_code == 200
    assert suggestion_id not in _pending_ids(client)

    reopened = client.post(f"/api/contacts/suggestions/{suggestion_id}/reopen")
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["data"] == {"id": suggestion_id, "status": "pending"}
    assert suggestion_id in _pending_ids(client)
    with sqlite3.connect(path) as conn:
        row = conn.execute(
            "SELECT decided_at, block_reason FROM contact_suggestion WHERE id=?",
            (suggestion_id,),
        ).fetchone()
    assert row == (None, None)

    # 已经是 pending：照常 200，不改任何东西。
    again = client.post(f"/api/contacts/suggestions/{suggestion_id}/reopen")
    assert again.status_code == 200
    assert again.json()["data"]["status"] == "pending"


def test_reopen_adopted_merge_suggestion(api):
    client, _, path = api
    _seed_second_contact(path)
    suggestion_id = client.post(
        "/api/contacts/agent/proposals", json=_merge_proposal()
    ).json()["data"]["id"]
    adopted = client.post(f"/api/contacts/suggestions/{suggestion_id}/adopt")
    assert adopted.status_code == 200, adopted.text
    assert suggestion_id not in _pending_ids(client)

    reopened = client.post(f"/api/contacts/suggestions/{suggestion_id}/reopen")
    assert reopened.status_code == 200, reopened.text
    assert suggestion_id in _pending_ids(client)


def test_reopen_refuses_adopted_non_merge_and_unknown(api):
    client, _, _ = api
    suggestion_id = client.post(
        "/api/contacts/agent/proposals", json=_proposal_payload()
    ).json()["data"]["id"]
    assert client.post(f"/api/contacts/suggestions/{suggestion_id}/adopt").status_code == 200
    # 采纳已经写进了联系人字段，放回队列只会让队列和数据对不上。
    refused = client.post(f"/api/contacts/suggestions/{suggestion_id}/reopen")
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "E_INVALID_STATE"

    missing = client.post("/api/contacts/suggestions/9999/reopen")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "E_NOT_FOUND"


def test_reopen_refuses_when_same_suggestion_is_already_pending(api):
    client, _, path = api
    _seed_second_contact(path)
    first = client.post("/api/contacts/agent/proposals", json=_merge_proposal()).json()["data"]
    assert client.post(f"/api/contacts/suggestions/{first['id']}/adopt").status_code == 200
    # 采纳之后 Agent 又提了一条一模一样的。
    second = client.post("/api/contacts/agent/proposals", json=_merge_proposal()).json()["data"]
    assert second["id"] != first["id"]

    refused = client.post(f"/api/contacts/suggestions/{first['id']}/reopen")
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "E_CONFLICT"
    assert _pending_ids(client) == [second["id"]]


def test_bulk_ignore_returns_the_ids_it_ignored(api):
    client, _, path = api
    _seed_second_contact(path)
    identity = client.post("/api/contacts/agent/proposals", json=_proposal_payload()).json()["data"]
    merge = client.post("/api/contacts/agent/proposals", json=_merge_proposal()).json()["data"]

    response = client.post("/api/contacts/suggestions/bulk", json={"action": "ignore"})
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["ignored"] == 2
    assert sorted(data["ignored_ids"]) == sorted([identity["id"], merge["id"]])
    assert _pending_ids(client) == []


def test_bulk_adopt_reports_no_ignored_ids(api):
    client, _, _ = api
    client.post("/api/contacts/agent/proposals", json=_proposal_payload())
    data = client.post("/api/contacts/suggestions/bulk", json={"action": "adopt"}).json()["data"]
    assert data["ignored_ids"] == []


def test_bulk_reopen_undoes_a_bulk_ignore(api):
    client, _, path = api
    _seed_second_contact(path)
    first = client.post("/api/contacts/agent/proposals", json=_proposal_payload()).json()["data"]
    second = client.post("/api/contacts/agent/proposals", json=_merge_proposal()).json()["data"]
    ignored_ids = client.post(
        "/api/contacts/suggestions/bulk", json={"action": "ignore"}
    ).json()["data"]["ignored_ids"]

    response = client.post("/api/contacts/suggestions/bulk-reopen", json={"ids": ignored_ids})
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert sorted(data["reopened"]) == sorted([first["id"], second["id"]])
    assert data["failed"] == []
    assert sorted(_pending_ids(client)) == sorted([first["id"], second["id"]])
    with sqlite3.connect(path) as conn:
        rows = conn.execute(
            "SELECT status, decided_at FROM contact_suggestion ORDER BY id"
        ).fetchall()
    assert rows == [("pending", None), ("pending", None)]

    # 撤销请求重发一次（网络重试）也不出错。
    again = client.post("/api/contacts/suggestions/bulk-reopen", json={"ids": ignored_ids})
    assert again.status_code == 200
    assert sorted(again.json()["data"]["reopened"]) == sorted(ignored_ids)


def test_bulk_reopen_keeps_going_when_one_suggestion_cannot_come_back(api):
    client, _, _ = api
    kept = client.post("/api/contacts/agent/proposals", json=_proposal_payload()).json()["data"]
    assert client.post(f"/api/contacts/suggestions/{kept['id']}/ignore").status_code == 200
    adopted = client.post(
        "/api/contacts/agent/proposals",
        json=_proposal_payload(payload={"field": "department", "value": "Sales"}),
    ).json()["data"]
    assert client.post(f"/api/contacts/suggestions/{adopted['id']}/adopt").status_code == 200

    response = client.post(
        "/api/contacts/suggestions/bulk-reopen", json={"ids": [kept["id"], adopted["id"], 9999]}
    )
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["reopened"] == [kept["id"]]
    assert [(item["id"], item["code"]) for item in data["failed"]] == [
        (adopted["id"], "E_INVALID_STATE"),
        (9999, "E_NOT_FOUND"),
    ]
    assert _pending_ids(client) == [kept["id"]]


def test_bulk_reopen_leaves_an_adopted_merge_alone(api):
    # 整批 reopen 只撤销整批忽略；已采纳的合并要走「撤销合并」，放回队列会与已合并的联系人对不上。
    client, _, path = api
    _seed_second_contact(path)
    merge = client.post("/api/contacts/agent/proposals", json=_merge_proposal()).json()["data"]
    assert client.post(f"/api/contacts/suggestions/{merge['id']}/adopt").status_code == 200

    response = client.post("/api/contacts/suggestions/bulk-reopen", json={"ids": [merge["id"]]})
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["reopened"] == []
    assert [(item["id"], item["code"]) for item in data["failed"]] == [(merge["id"], "E_INVALID_STATE")]
    assert _pending_ids(client) == []


def test_bulk_reopen_rejects_an_empty_id_list(api):
    client, _, _ = api
    response = client.post("/api/contacts/suggestions/bulk-reopen", json={"ids": []})
    assert 400 <= response.status_code < 500


def test_contact_governance_spec_endpoint_passes_response_validation(api, monkeypatch):
    import src.api.routers.agent_runs as agent_runs
    import src.config as config_module
    from src.sync.async_jobs import AsyncJobRepository

    client, _, path = api
    repo = AsyncJobRepository(path)
    job_id, _ = repo.enqueue(
        job_type="contact_governance",
        target_kind="contact_directory",
        target_key="global",
        params={"trigger_kind": "manual"},
    )
    claimed = repo.claim_next(types=("contact_governance",))
    assert claimed is not None and claimed.job_id == job_id
    repo.set_claim_token(job_id, "tok-gov-1")

    monkeypatch.setattr(agent_runs, "get_job_repo", lambda: repo)
    monkeypatch.setattr(agent_runs, "_custom_agents_enabled", lambda: True)
    monkeypatch.setattr(
        config_module,
        "config",
        SimpleNamespace(sync_store_db_path=path),
    )
    resp = client.get(f"/api/agent-runs/{job_id}/spec", headers={"X-Claim-Token": "tok-gov-1"})
    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    assert data["agentId"] == "contact_governance_agent"
    assert data["agentTitle"] == "通讯录治理"


@pytest.mark.parametrize("merge_fails", [False, True])
def test_bulk_adopt_with_merge_publishes_matter_changed_for_the_touched_matter(
    api, monkeypatch, merge_fails
):
    """整批采纳里的自动合并改挂了 MAT-0001 的干系人：提交后只对它发 matter.changed。
    合并失败（被并方在提建议之后已被并走，建议标为拦下）时不发。"""
    client, _, path = api
    _seed_second_contact(path)
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE contact SET mail_count=20 WHERE id=1")  # 保留方 = 1
        for mid, cid in ((1, 2), (2, 1)):
            conn.execute(
                "INSERT INTO matter (id, public_id, title, created_at, updated_at) "
                "VALUES (?, ?, 'M', 1, 1)",
                (mid, f"MAT-000{mid}"),
            )
            conn.execute(
                "INSERT INTO matter_stakeholder (id, matter_id, person_key, contact_id, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
                (mid, mid, f"pk-{mid}", cid),
            )
        conn.commit()
    client.post("/api/contacts/agent/proposals", json=_merge_proposal())
    if merge_fails:
        with sqlite3.connect(path) as conn:
            conn.execute(
                "INSERT INTO contact (id, display_name, kind, created_at, updated_at) "
                "VALUES (3, 'Carol', 'person', 1, 1)"
            )
            conn.execute("UPDATE contact SET merged_into=3 WHERE id=2")
            conn.commit()
    published = []

    def publish(event_type, **kwargs):
        with sqlite3.connect(path) as conn:
            contact = conn.execute(
                "SELECT contact_id FROM matter_stakeholder WHERE id=1"
            ).fetchone()[0]
        published.append((event_type, kwargs["data"]["public_id"], contact))

    monkeypatch.setattr("src.matters.service.safe_publish", publish)
    response = client.post(
        "/api/contacts/suggestions/bulk", json={"action": "adopt", "include_merge": True}
    )
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    if merge_fails:
        assert (data["adopted"], len(data["blocked"])) == (0, 1)
        assert published == []
    else:
        assert data["adopted"] == 1
        assert published == [("matter.changed", "MAT-0001", 1)]
