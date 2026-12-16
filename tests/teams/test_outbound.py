"""Tests for M2 teams_outbound state machine, tail reconciliation (M0 S3), 1:1 ensure, and D4 recall."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from src.teams.bridge_client import TeamsBridgeClient
from src.teams.db import TeamsDb
from src.teams.normalizer import normalize_message
from src.teams.outbound import (
    SEND_RESULT_UNKNOWN_CODE,
    TeamsOutboundNotFoundError,
    TeamsOutboundStateError,
    TeamsOutboundStore,
    TeamsOutboundWorker,
    dispatch_outbound,
)
from src.teams.repository import TeamsRepository

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
CONV_ID = "19:group123@thread.v2"
DM_CONV_ID = "19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces"


def _seed_store(tmp_path: Path) -> tuple[TeamsDb, TeamsRepository, TeamsOutboundStore]:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        email="bob@example.com",
        display_name="Bob",
        auth_state="ok",
    )
    for cid, ctype in ((CONV_ID, "group"), (DM_CONV_ID, "oneOnOne")):
        repo.upsert_conversation(
            {
                "account_id": ACCOUNT_ID,
                "conversation_id": cid,
                "chat_type": ctype,
                "display_name": "Test Chat",
                "sync_policy_effective": "full",
            }
        )
    return db, repo, TeamsOutboundStore(db)


def test_outbound_enqueue_cancel_claim_and_retry_state_machine(tmp_path: Path) -> None:
    _, _, store = _seed_store(tmp_path)
    now = 1_770_000_000_000

    # 1. Enqueue with delay -> numeric client_message_id, queued
    item = store.enqueue_user_send(
        ACCOUNT_ID,
        CONV_ID,
        "Hello @Alice",
        mentions=[{"mri": "8:orgid:2222", "displayName": "Alice", "mentionType": "person"}],
        delay_seconds=5,
        now_ms=now,
    )
    assert item["status"] == "queued"
    assert item["client_message_id"].isdigit()
    assert item["send_at_ms"] == now + 5000
    assert len(item["mentions"]) == 1

    # Not due before send_at_ms
    assert store.claim_due(now_ms=now + 4999) is None

    # Cancel while queued succeeds; idempotent repeat succeeds; claim_due won't claim it
    cancelled = store.cancel_outbound(item["outbound_id"], now_ms=now + 1000)
    assert cancelled["status"] == "cancelled"
    assert store.cancel_outbound(item["outbound_id"], now_ms=now + 1001)["status"] == "cancelled"
    assert store.claim_due(now_ms=now + 10000) is None

    # 2. Claim before cancel -> cancel raises TeamsOutboundStateError
    item2 = store.enqueue_user_send(ACCOUNT_ID, CONV_ID, "Second", delay_seconds=0, now_ms=now)
    claimed = store.claim_due(now_ms=now)
    assert claimed is not None and claimed["outbound_id"] == item2["outbound_id"]
    assert claimed["status"] == "sending"

    with pytest.raises(TeamsOutboundStateError):
        store.cancel_outbound(item2["outbound_id"], now_ms=now + 1)

    # 3. Retry only allowed on failed rows, assigns fresh numeric client_message_id
    with pytest.raises(TeamsOutboundStateError):
        store.retry_outbound(item2["outbound_id"], now_ms=now + 2)

    store.mark_failed(
        item2["outbound_id"], error_code="UPSTREAM_ERROR", error_message="err", now_ms=now + 3
    )
    retried = store.retry_outbound(item2["outbound_id"], now_ms=now + 4)
    assert retried["status"] == "queued"
    assert retried["client_message_id"].isdigit()
    assert retried["client_message_id"] != item2["client_message_id"]
    assert retried["error_code"] is None

    with pytest.raises(TeamsOutboundNotFoundError):
        store.cancel_outbound("non-existent-id")


def test_recover_interrupted_moves_sending_to_unknown(tmp_path: Path) -> None:
    _, _, store = _seed_store(tmp_path)
    item = store.enqueue_user_send(ACCOUNT_ID, CONV_ID, "Mid-flight", now_ms=1000)
    assert store.claim_due(now_ms=1000) is not None

    worker = TeamsOutboundWorker(
        SimpleNamespace(teams_enabled=True, teams_bridge_port=18790),
        store=store,
    )
    recovered = worker.recover()
    assert len(recovered) == 1
    assert recovered[0]["outbound_id"] == item["outbound_id"]
    assert recovered[0]["status"] == "unknown"
    assert recovered[0]["error_code"] == SEND_RESULT_UNKNOWN_CODE


@pytest.mark.asyncio
async def test_worker_send_with_quote_context_and_immediate_dispatch(tmp_path: Path) -> None:
    _, repo, store = _seed_store(tmp_path)

    # Seed quoted message in local DB
    quoted_res = normalize_message(
        {
            "id": "1770000000000",
            "version": "1770000000000",
            "from": "8:orgid:2222",
            "imdisplayname": "Alice",
            "messagetype": "RichText/Html",
            "originalarrivaltime": "2026-02-01T10:00:00Z",
            "content": "<p>Can you deploy today?</p>",
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, quoted_res)

    posted_bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path.endswith("/messages"):
            body = json.loads(request.content.decode("utf-8"))
            posted_bodies.append(body)
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "clientMessageId": body["clientMessageId"],
                        "serverMessageId": "1770000005000",
                        "originalArrivalTime": 1770000005000,
                    },
                },
            )
        raise AssertionError(f"Unexpected call: {request.method} {request.url.path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    item = store.enqueue_user_send(
        ACCOUNT_ID,
        CONV_ID,
        "Deploying now",
        quoted_message_id=1770000000000,
        delay_seconds=0,
    )
    cfg = SimpleNamespace(
        teams_enabled=True,
        teams_bridge_port=18790,
        sync_store_db_path=str(tmp_path / "sync_store.db"),
    )
    result = await dispatch_outbound(
        item["outbound_id"], config=cfg, bridge=bridge, db_path=store.db_path
    )
    assert result is not None
    assert result["status"] == "sent"
    assert result["server_message_id"] == 1770000005000
    assert len(posted_bodies) == 1
    assert posted_bodies[0]["quotedMessageId"] == "1770000000000"
    assert posted_bodies[0]["quotedSenderName"] == "Alice"
    assert posted_bodies[0]["quotedPreview"] == "Can you deploy today?"
    await bridge.aclose()


@pytest.mark.asyncio
async def test_unknown_tail_reconciliation_found_vs_absent_no_auto_resend(tmp_path: Path) -> None:
    _, repo, store = _seed_store(tmp_path)
    post_count = 0
    tail_messages: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal post_count
        if request.method == "POST" and request.url.path.endswith("/messages"):
            post_count += 1
            return httpx.Response(
                504,
                json={
                    "ok": False,
                    "error": {
                        "code": "TIMEOUT",
                        "message": "Gateway timeout",
                        "retryable": False,
                    },
                },
            )
        if request.method == "GET" and request.url.path.endswith("/messages"):
            return httpx.Response(200, json={"ok": True, "data": {"messages": tail_messages}})
        raise AssertionError(f"Unexpected call: {request.method} {request.url.path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    now_sec = 1_770_000_000.0
    worker = TeamsOutboundWorker(
        SimpleNamespace(teams_enabled=True, teams_bridge_port=18790),
        store=store,
        repo=repo,
        clock=lambda: now_sec,
    )

    # Case A: timeout -> unknown (ZERO second POST), then found in tail -> sent + ingested
    item_a = store.enqueue_user_send(ACCOUNT_ID, CONV_ID, "Msg A", now_ms=1000)
    assert await worker.run_due_once_async(bridge=bridge) == 1
    assert post_count == 1  # zero POST auto-retry
    row_a = store.get_outbound(item_a["outbound_id"])
    assert row_a is not None and row_a["status"] == "unknown"

    tail_messages.append(
        {
            "id": "1770000010000",
            "version": "1770000010000",
            "conversationid": CONV_ID,
            "from": SELF_MRI,
            "imdisplayname": "Bob",
            "messagetype": "RichText/Html",
            "content": "<p>Msg A</p>",
            "clientmessageid": item_a["client_message_id"],
        }
    )
    assert await worker.reconcile_unknown_once(bridge=bridge) == 1
    row_a_done = store.get_outbound(item_a["outbound_id"])
    assert row_a_done is not None and row_a_done["status"] == "sent"
    assert row_a_done["server_message_id"] == 1770000010000
    assert repo.get_message(CONV_ID, 1770000010000, ACCOUNT_ID) is not None
    assert post_count == 1

    # Case B: timeout -> unknown; first miss & <30s misses keep status='unknown'; >=30s + >=2 misses -> failed
    item_b = store.enqueue_user_send(ACCOUNT_ID, CONV_ID, "Msg B", now_ms=2000)
    assert await worker.run_due_once_async(bridge=bridge) == 1
    assert post_count == 2
    # 1st miss immediately -> stays unknown
    assert await worker.reconcile_unknown_once(bridge=bridge) == 0
    assert store.get_outbound(item_b["outbound_id"])["status"] == "unknown"
    # 2nd miss before 30s grace -> still stays unknown
    now_sec += 10.0
    assert await worker.reconcile_unknown_once(bridge=bridge) == 0
    assert store.get_outbound(item_b["outbound_id"])["status"] == "unknown"
    # 3rd miss after >=30s grace -> transitions to failed (E_SEND_RESULT_UNKNOWN, never auto-resends)
    now_sec += 25.0
    assert await worker.reconcile_unknown_once(bridge=bridge) == 1
    row_b_done = store.get_outbound(item_b["outbound_id"])
    assert row_b_done is not None
    assert row_b_done["status"] == "failed"
    assert row_b_done["error_code"] == SEND_RESULT_UNKNOWN_CODE
    assert post_count == 2  # NEVER auto-resent

    # Case C: local teams_message client_message_id match resolves unknown -> sent without bridge tail match
    item_c = store.enqueue_user_send(ACCOUNT_ID, CONV_ID, "Msg C", now_ms=3000)
    assert await worker.run_due_once_async(bridge=bridge) == 1
    repo.ingest_raw_messages(
        CONV_ID,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "1770000030000",
                "version": "1770000030000",
                "conversationid": CONV_ID,
                "from": SELF_MRI,
                "imdisplayname": "Bob",
                "messagetype": "RichText/Html",
                "content": "<p>Msg C</p>",
                "clientmessageid": item_c["client_message_id"],
            }
        ],
    )
    assert await worker.reconcile_unknown_once(bridge=bridge) == 1
    row_c_done = store.get_outbound(item_c["outbound_id"])
    assert row_c_done is not None and row_c_done["status"] == "sent"
    assert row_c_done["server_message_id"] == 1770000030000
    assert post_count == 3
    await bridge.aclose()


@pytest.mark.asyncio
async def test_ensure_one_on_one_on_404_sends_once(tmp_path: Path) -> None:
    _, repo, store = _seed_store(tmp_path)
    calls: list[str] = []
    ensured = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal ensured
        calls.append(request.url.path)
        if request.url.path.endswith("/ensure-one-on-one"):
            ensured = True
            return httpx.Response(
                200, json={"ok": True, "data": {"conversationId": DM_CONV_ID, "created": True}}
            )
        if request.url.path.endswith("/messages"):
            if not ensured:
                return httpx.Response(
                    404,
                    json={"ok": False, "error": {"code": "NOT_FOUND", "message": "thread missing"}},
                )
            body = json.loads(request.content.decode("utf-8"))
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "clientMessageId": body["clientMessageId"],
                        "serverMessageId": "1770000020000",
                    },
                },
            )
        raise AssertionError(f"Unexpected call: {request.url.path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsOutboundWorker(
        SimpleNamespace(teams_enabled=True, teams_bridge_port=18790),
        store=store,
        repo=repo,
    )
    item = store.enqueue_user_send(ACCOUNT_ID, DM_CONV_ID, "First DM", now_ms=1000)
    await worker.run_due_once_async(bridge=bridge)

    done = store.get_outbound(item["outbound_id"])
    assert done is not None and done["status"] == "sent"
    assert done["server_message_id"] == 1770000020000
    assert calls == [
        f"/internal/v1/conversations/{DM_CONV_ID}/messages",
        f"/internal/v1/conversations/{DM_CONV_ID}/ensure-one-on-one",
        f"/internal/v1/conversations/{DM_CONV_ID}/messages",
    ]
    await bridge.aclose()


def test_draft_list_outbound_and_local_delete_tombstone(tmp_path: Path) -> None:
    db, repo, store = _seed_store(tmp_path)

    # Draft save & clear
    updated = repo.save_composer_draft(CONV_ID, "Work in progress", ACCOUNT_ID)
    assert updated is not None and updated["composer_draft"] == "Work in progress"
    cleared = repo.save_composer_draft(CONV_ID, "", ACCOUNT_ID)
    assert cleared is not None and cleared["composer_draft"] is None

    # list_outbound
    store.enqueue_user_send(ACCOUNT_ID, CONV_ID, "Queued 1", now_ms=100)
    assert len(repo.list_outbound(CONV_ID, ACCOUNT_ID, statuses=("queued",))) == 1

    # Seed a message with cached media and verify mark_message_deleted_local cleans up per D4
    media_file = tmp_path / "own_img.png"
    media_file.write_bytes(b"imgdata")
    res = normalize_message(
        {
            "id": "1770000030000",
            "version": "1770000030000",
            "from": SELF_MRI,
            "imdisplayname": "Bob",
            "messagetype": "RichText/Html",
            "content": (
                '<p>Recall me 周报 <img src="https://us-api.asm.skype.com/v1/objects/obj9/views/img" '
                'itemtype="http://schema.skype.com/AMSImage"></p>'
            ),
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, res)
    msg = repo.get_message(CONV_ID, 1770000030000, ACCOUNT_ID)
    assert msg is not None
    repo.mark_attachment_cached(msg["attachments"][0]["id"], str(media_file), "abc", size_bytes=7)

    tomb = repo.mark_message_deleted_local(CONV_ID, 1770000030000, ACCOUNT_ID, deleted_at_ms=1770000040000)
    assert tomb is not None
    assert tomb["deleted_at_ms"] == 1770000040000
    assert tomb["content_text"] == ""
    assert not media_file.exists()
    assert repo.search_messages("Recall", account_id=ACCOUNT_ID).hits == []
    assert repo.search_messages("周报", account_id=ACCOUNT_ID).hits == []
    conn = db.connect()
    try:
        assert conn.execute("SELECT COUNT(*) FROM teams_message_raw WHERE message_rowid = ?", (msg["id"],)).fetchone()[0] == 0
    finally:
        conn.close()
