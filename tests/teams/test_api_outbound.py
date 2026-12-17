"""Tests for M2 `/api/teams/*` manual outbound, draft, cancel, retry, recall, and serve_api mount."""

from __future__ import annotations

import ast
import asyncio
import os
import tempfile
import time
from pathlib import Path
from typing import Any, Iterator

import pytest

# Must precede `src.api.*` imports
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-out-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_outbound_store,
    get_teams_repo,
)
from src.teams.bridge_client import TeamsBridgeError  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.outbound import TeamsOutboundStore  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
OTHER_MRI = "8:orgid:22222222-2222-2222-2222-222222222222"
OUTSIDER_MRI = "8:orgid:99999999-9999-9999-9999-999999999999"


class _StubConfig:
    def __init__(self, sync_store_db_path: str, *, teams_enabled: bool = True) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeOutboundBridge:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.send_response: dict[str, Any] = {
            "clientMessageId": "1",
            "serverMessageId": 77770001,
            "originalArrivalTime": "77770001",
        }
        self.tail_messages: list[dict[str, Any]] = []
        self.raise_on: dict[str, Exception] = {}

    async def send_message(self, conversation_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("send_message", (conversation_id, kwargs)))
        if "send_message" in self.raise_on:
            raise self.raise_on["send_message"]
        return {**self.send_response, "clientMessageId": kwargs["client_message_id"]}

    async def ensure_one_on_one(self, conversation_id: str) -> dict[str, Any]:
        self.calls.append(("ensure_one_on_one", conversation_id))
        if "ensure_one_on_one" in self.raise_on:
            raise self.raise_on["ensure_one_on_one"]
        return {"conversationId": conversation_id, "created": True}

    async def get_messages(
        self, conversation_id: str, *, limit: int = 20, priority: str = "p0", **_kw: Any
    ) -> dict[str, Any]:
        self.calls.append(("get_messages", (conversation_id, limit, priority)))
        if "get_messages" in self.raise_on:
            raise self.raise_on["get_messages"]
        return {"messages": list(self.tail_messages), "_metadata": {}}

    async def delete_message(self, conversation_id: str, message_id: int | str) -> dict[str, Any]:
        self.calls.append(("delete_message", (conversation_id, str(message_id))))
        if "delete_message" in self.raise_on:
            raise self.raise_on["delete_message"]
        return {"messageId": str(message_id), "conversationId": conversation_id, "softDeleted": True}

    async def aclose(self) -> None:
        return None


@pytest.fixture()
def outbound_env(
    tmp_path: Path,
) -> Iterator[tuple[TestClient, TeamsRepository, TeamsOutboundStore, _FakeOutboundBridge, _StubConfig]]:
    sync_db_path = tmp_path / "data" / "sync_store.db"
    sync_db_path.parent.mkdir(parents=True, exist_ok=True)
    db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(db)
    store = TeamsOutboundStore(db)

    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        display_name="Bob",
        auth_state="ok",
        now_ms=1000,
    )
    fresh_now = int(time.time() * 1000)
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:group1@thread.v2",
            "chat_type": "group",
            "display_name": "Platform",
            "member_count": 2,
            "sync_policy_effective": "full",
        },
        now_ms=fresh_now,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        "19:group1@thread.v2",
        [
            {"mri": SELF_MRI, "display_name": "Bob", "role": "Admin"},
            {"mri": OTHER_MRI, "display_name": "Alice Chen", "role": "User"},
        ],
        now_ms=fresh_now,
    )
    repo.ingest_raw_messages(
        "19:group1@thread.v2",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "5000",
                "version": "5000",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:00:00.000Z",
                "content": "<p>Can you review?</p>",
                "properties": {},
            },
            {
                "id": "5001",
                "version": "5001",
                "from": SELF_MRI,
                "imdisplayname": "Bob",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:01:00.000Z",
                "content": "<p>Sure, checking firmware now.</p>",
                "properties": {},
            },
        ],
    )

    bridge = _FakeOutboundBridge()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=True)

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_outbound_store] = lambda: store
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, store, bridge, cfg

    for dep in (get_settings, get_teams_repo, get_teams_outbound_store, get_teams_bridge_client):
        app.dependency_overrides.pop(dep, None)


def test_m2_outbound_endpoints_require_auth(outbound_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _, _ = outbound_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    for method, path in [
        ("PUT", "/api/teams/conversations/19:group1@thread.v2/draft"),
        ("POST", "/api/teams/conversations/19:group1@thread.v2/send"),
        ("GET", "/api/teams/conversations/19:group1@thread.v2/outbound"),
        ("POST", "/api/teams/outbound/out-1/cancel"),
        ("POST", "/api/teams/outbound/out-1/retry"),
        ("POST", "/api/teams/outbound/out-1/discard"),
        ("DELETE", "/api/teams/conversations/19:group1@thread.v2/messages/5001"),
    ]:
        r = client.request(method, path)
        assert r.status_code in (401, 403), f"{method} {path} must require auth"


def test_draft_save_and_clear(outbound_env) -> None:
    client, repo, _, _, _ = outbound_env

    r1 = client.put(
        "/api/teams/conversations/19:group1@thread.v2/draft",
        json={"draft": "Work in progress"},
    )
    assert r1.status_code == 200
    assert r1.json()["data"]["draft"] == "Work in progress"
    conv = repo.get_conversation("19:group1@thread.v2")
    assert conv is not None and conv["composer_draft"] == "Work in progress"

    r2 = client.put(
        "/api/teams/conversations/19:group1@thread.v2/draft",
        json={"draft": None},
    )
    assert r2.status_code == 200
    assert r2.json()["data"]["draft"] is None

    assert (
        client.put(
            "/api/teams/conversations/19:missing@thread.v2/draft",
            json={"draft": "x"},
        ).status_code
        == 404
    )


def test_send_undo_queue_cancel_and_mention_validation(outbound_env) -> None:
    client, repo, _, bridge, cfg = outbound_env

    # Reject when disabled / paused
    cfg.teams_enabled = False
    assert (
        client.post(
            "/api/teams/conversations/19:group1@thread.v2/send",
            json={"bodyMarkdown": "hi"},
        ).status_code
        == 409
    )
    cfg.teams_enabled = True
    repo.set_sync_state("teams.sync_paused", "true")
    assert (
        client.post(
            "/api/teams/conversations/19:group1@thread.v2/send",
            json={"bodyMarkdown": "hi"},
        ).status_code
        == 503
    )
    repo.set_sync_state("teams.sync_paused", "false")

    # Reject empty body
    assert (
        client.post(
            "/api/teams/conversations/19:group1@thread.v2/send",
            json={"bodyMarkdown": "   "},
        ).status_code
        == 400
    )

    # Reject non-member mention
    r_bad_mention = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={
            "bodyMarkdown": "Hi @stranger",
            "mentions": [{"mentionType": "person", "mri": OUTSIDER_MRI, "displayName": "Stranger"}],
        },
    )
    assert r_bad_mention.status_code == 400
    assert r_bad_mention.json()["error"]["code"] == "E_INVALID_ARG"

    # Save draft first, then send with default delay (undo window) + valid member mention
    repo.save_composer_draft("19:group1@thread.v2", "temp draft")
    r_queued = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={
            "bodyMarkdown": "Hi @Alice",
            "quotedMessageId": 5000,
            "mentions": [
                {"mentionType": "person", "mri": OTHER_MRI.upper(), "displayName": "Alice Chen"}
            ],
        },
    )
    assert r_queued.status_code == 200
    q_item = r_queued.json()["data"]
    assert q_item["status"] == "queued"
    assert q_item["clientMessageId"].isdigit()
    assert q_item["sendAtMs"] > q_item["createdAtMs"]
    assert q_item["mentions"][0]["mri"] == OTHER_MRI
    assert bridge.calls == []
    # Draft cleared on enqueue
    assert repo.get_conversation("19:group1@thread.v2")["composer_draft"] is None

    # Listed in GET /outbound
    r_list = client.get("/api/teams/conversations/19:group1@thread.v2/outbound")
    assert r_list.status_code == 200
    assert len(r_list.json()["data"]["items"]) == 1

    # Cancel queued item
    r_cancel = client.post(f"/api/teams/outbound/{q_item['outboundId']}/cancel")
    assert r_cancel.status_code == 200
    assert r_cancel.json()["data"]["status"] == "cancelled"

    # Excluded from active outbound list
    r_list2 = client.get("/api/teams/conversations/19:group1@thread.v2/outbound")
    assert r_list2.json()["data"]["items"] == []


def test_list_outbound_includes_recent_sent_only_within_window(outbound_env) -> None:
    client, _, store, _, _ = outbound_env

    # 1. Recent sent row appears in GET /outbound
    r_sent = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={"bodyMarkdown": "Recently sent", "delaySeconds": 0},
    )
    assert r_sent.status_code == 200
    sent_item = r_sent.json()["data"]
    assert sent_item["status"] == "sent"

    r_list = client.get("/api/teams/conversations/19:group1@thread.v2/outbound")
    assert r_list.status_code == 200
    assert [it["outboundId"] for it in r_list.json()["data"]["items"]] == [sent_item["outboundId"]]

    # 2. Old sent row (>15 minutes ago) is excluded, while queued/cancelled/discarded behave properly
    old_ms = int(time.time() * 1000) - 20 * 60 * 1000
    old_row = store.enqueue_user_send(
        ACCOUNT_ID,
        "19:group1@thread.v2",
        "Old sent",
        delay_seconds=0,
        now_ms=old_ms,
    )
    store.claim_by_id(old_row["outbound_id"], now_ms=old_ms)
    store.mark_sent(old_row["outbound_id"], server_message_id=77770099, now_ms=old_ms)

    r_list2 = client.get("/api/teams/conversations/19:group1@thread.v2/outbound")
    assert r_list2.status_code == 200
    ids = [it["outboundId"] for it in r_list2.json()["data"]["items"]]
    assert sent_item["outboundId"] in ids
    assert old_row["outbound_id"] not in ids


def test_send_immediate_retry_and_discard(outbound_env) -> None:
    client, repo, store, bridge, cfg = outbound_env

    # 1. Immediate send (delaySeconds=0) succeeds
    r_ok = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={"bodyMarkdown": "Ship it", "quotedMessageId": 5000, "delaySeconds": 0},
    )
    assert r_ok.status_code == 200
    d_ok = r_ok.json()["data"]
    assert d_ok["status"] == "sent"
    assert d_ok["serverMessageId"] == 77770001
    assert bridge.calls[0][0] == "send_message"
    assert bridge.calls[0][1][1]["quoted_sender_name"] == "Alice Chen"

    # Cannot cancel or retry an already sent item
    assert client.post(f"/api/teams/outbound/{d_ok['outboundId']}/cancel").status_code == 409
    assert client.post(f"/api/teams/outbound/{d_ok['outboundId']}/retry").status_code == 409

    # 2. Timeout -> stays unknown on immediate miss -> >=30s + >=2nd miss -> failed -> explicit retry succeeds
    bridge.calls.clear()
    bridge.raise_on["send_message"] = TeamsBridgeError("TIMEOUT", "timed out", http_status=504)
    bridge.tail_messages = []
    r_unknown = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={"bodyMarkdown": "Retry me", "delaySeconds": 0},
    )
    assert r_unknown.status_code == 200
    d_unknown = r_unknown.json()["data"]
    assert d_unknown["status"] == "unknown"
    old_cid = d_unknown["clientMessageId"]

    from src.teams.outbound import TeamsOutboundWorker

    future_worker = TeamsOutboundWorker(
        cfg,
        store=store,
        repo=repo,
        clock=lambda: time.time() + 35.0,
    )
    assert asyncio.run(future_worker.reconcile_unknown_once(bridge=bridge)) == 1
    d_fail = store.get_outbound(d_unknown["outboundId"])
    assert d_fail is not None
    assert d_fail["status"] == "failed"
    assert d_fail["error_code"] == "E_SEND_RESULT_UNKNOWN"

    # Explicit user retry clears failure, assigns fresh clientMessageId, and sends
    bridge.raise_on.pop("send_message", None)
    r_retry = client.post(f"/api/teams/outbound/{d_unknown['outboundId']}/retry")
    assert r_retry.status_code == 200
    d_retry = r_retry.json()["data"]
    assert d_retry["status"] == "sent"
    assert d_retry["clientMessageId"] != old_cid

    # 3. Discard failed item
    bridge.raise_on["send_message"] = TeamsBridgeError("FORBIDDEN", "forbidden", http_status=403)
    r_fail2 = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={"bodyMarkdown": "Discard me", "delaySeconds": 0},
    )
    oid2 = r_fail2.json()["data"]["outboundId"]
    r_disc = client.post(f"/api/teams/outbound/{oid2}/discard")
    assert r_disc.status_code == 200
    assert r_disc.json()["data"]["status"] == "discarded"


def test_delete_message_own_only_and_d4_tombstone(outbound_env) -> None:
    client, repo, _, bridge, _ = outbound_env

    # Cannot delete another user's message (5000 is from OTHER_MRI)
    r_other = client.delete("/api/teams/conversations/19:group1@thread.v2/messages/5000")
    assert r_other.status_code == 403
    assert r_other.json()["error"]["code"] == "E_AUTH_FAILED"
    assert bridge.calls == []

    # Delete own message (5001 is from SELF_MRI)
    r_own = client.delete("/api/teams/conversations/19:group1@thread.v2/messages/5001")
    assert r_own.status_code == 200
    d = r_own.json()["data"]
    assert d["deleted"] is True
    assert d["messageId"] == 5001
    assert ("delete_message", ("19:group1@thread.v2", "5001")) in bridge.calls

    # Verify D4 local tombstone cleanup + FTS5 purge
    msg = repo.get_message("19:group1@thread.v2", 5001)
    assert msg is not None
    assert msg["deleted_at_ms"] is not None
    assert msg["content_text"] == ""
    assert msg["content_html"] is None
    assert repo.search_messages("firmware").hits == []


def test_teams_outbound_worker_mounted_in_serve_api_never_lifespan() -> None:
    root = Path(__file__).resolve().parents[2]
    cli_main_src = (root / "src" / "cli" / "main.py").read_text(encoding="utf-8")
    app_src = (root / "src" / "api" / "app.py").read_text(encoding="utf-8")

    assert "start_teams_outbound_worker" not in app_src
    assert "TeamsOutboundWorker" not in app_src

    tree = ast.parse(cli_main_src)
    serve_api_fn = next(
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.FunctionDef) and node.name == "serve_api"
    )
    called = [
        node.func.id
        for node in ast.walk(serve_api_fn)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
    ]
    assert "start_teams_outbound_worker" in called


def test_consumed_proposal_id_discards_proposed_draft_on_manual_send(outbound_env) -> None:
    client, _repo, store, _bridge, _cfg = outbound_env
    proposal = store.enqueue_agent_proposal(
        account_id=ACCOUNT_ID,
        conversation_id="19:group1@thread.v2",
        body_markdown="Draft reply from agent",
        read_sources=["19:group1@thread.v2"],
    )
    prop_id = proposal["outbound_id"]

    res = client.post(
        "/api/teams/conversations/19:group1@thread.v2/send",
        json={
            "bodyMarkdown": "Edited reply sent manually",
            "consumedProposalId": prop_id,
        },
    )
    assert res.status_code == 200
    assert res.json()["data"]["status"] == "queued"

    consumed = store.get_outbound(prop_id)
    assert consumed is not None
    assert consumed["status"] == "discarded"
