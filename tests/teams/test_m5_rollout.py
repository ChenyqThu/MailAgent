"""Tests for M5 rollout: contacts projection, reports integration, untrusted_trigger, staged attachments, and channels."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from src.config import config as app_config
from src.contacts.governance import adopt_suggestion
from src.mail.sync_store import SyncStore
from src.reports.assembler import assemble_fallback_doc, assemble_report_doc
from src.reports.data import fetch_teams_report_context
from src.reports.summarizer import ReportDraft
from src.services.compose_staging import read_staged, stage_attachment
from src.teams.bridge_client import TeamsBridgeClient
from src.teams.contacts_projection import TeamsContactProjection
from src.teams.db import teams_db_for
from src.teams.outbound import TeamsOutboundError, TeamsOutboundStore, TeamsOutboundWorker
from src.teams.repository import TeamsRepository
from src.teams.send_guard import (
    TeamsSendApprovalError,
    get_teams_approval_secret,
    hash_teams_outbound,
    sign_teams_approval_token,
    verify_and_reserve_teams_send,
)
from src.teams.triggers import (
    UNTRUSTED_TRIGGER_CONTEXT_MODE,
    TeamsTriggerEvaluator,
    TeamsUntrustedTriggerError,
    assert_untrusted_trigger_mode,
)

ACCOUNT_ID = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
DM_CONV = "19:dm_m5@unq.gbl.spaces"
CHAN_CONV = "19:chan_m5@thread.tacv2"


def _seed_contact(
    sync_db_path: str,
    *,
    email: str,
    display_name: str,
    department: str | None = None,
    role_title: str | None = None,
    organization: str | None = None,
    identity_locks: dict[str, int] | None = None,
) -> int:
    conn = sqlite3.connect(sync_db_path)
    try:
        locks_json = json.dumps(identity_locks or {})
        cur = conn.execute(
            """
            INSERT INTO contact (
                display_name, department, role_title, organization,
                identity_locks_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 1000, 1000)
            """,
            (display_name, department, role_title, organization, locks_json),
        )
        cid = int(cur.lastrowid)
        conn.execute(
            """
            INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at)
            VALUES (?, ?, 1, 1000)
            """,
            (cid, email.lower()),
        )
        conn.commit()
        return cid
    finally:
        conn.close()


def test_contacts_density_and_idempotent_identity_suggestions(tmp_path: Path) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)

    # Contact 1: unlocked, missing department/role_title/organization -> gets identity suggestions + derived seniority/function
    c1_id = _seed_contact(sync_path, email="alice@example.com", display_name="Alice")
    # Contact 2: role_title is locked and organization already set -> locked/existing fields skipped!
    c2_id = _seed_contact(
        sync_path,
        email="carol@example.com",
        display_name="Carol",
        organization="Existing Corp",
        identity_locks={"role_title": 5000},
    )

    repo = TeamsRepository(teams_db_for(sync_path))
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        display_name="Bob",
        now_ms=1000,
    )
    repo.upsert_person_cache(
        [
            {
                "mri": "8:orgid:alice",
                "display_name": "Alice",
                "email": "alice@example.com",
                "job_title": "Engineering Director",
                "department": "Platform",
                "company_name": "Contoso",
                "is_external": False,
                "resolved_at_ms": 10_000,
            },
            {
                "mri": "8:orgid:carol",
                "display_name": "Carol",
                "email": "carol@example.com",
                "job_title": "Product Manager",
                "department": "Design",
                "company_name": "Other Corp",
                "is_external": True,
                "resolved_at_ms": 10_000,
            },
        ],
        now_ms=10_000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": DM_CONV,
            "chat_type": "oneOnOne",
            "display_name": "Alice",
            "sync_policy_default": "full",
            "sync_policy_effective": "full",
        },
        now_ms=10_000,
    )
    repo.ingest_raw_messages(
        DM_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "1770000001000",
                "version": "1770000001000",
                "from": "8:orgid:alice",
                "imdisplayname": "Alice",
                "messagetype": "Text",
                "content": "Hi Bob",
            },
            {
                "id": "1770000002000",
                "version": "1770000002000",
                "from": "8:orgid:alice",
                "imdisplayname": "Alice",
                "messagetype": "Text",
                "content": "Checking in",
            },
        ],
        now_ms=10_000,
    )

    proj = TeamsContactProjection(repo, sync_store_db_path=sync_path)
    density = proj.get_interaction_density()
    alice_d = next(d for d in density if d["email"] == "alice@example.com")
    assert alice_d["message_count"] == 2
    assert alice_d["conversation_count"] == 1
    assert alice_d["last_message_at_ms"] == 1770000002000

    res1 = proj.sync_contact_suggestions(now_ms=20_000)
    assert res1["matched_contacts"] == 2
    c1_fields = {s["field"]: s for s in res1["suggestions"] if s["contact_id"] == c1_id}
    assert set(c1_fields) == {"department", "role_title", "organization", "function", "seniority"}
    assert c1_fields["function"]["value"] == "tech"
    assert c1_fields["seniority"]["value"] == "director"

    # c2: locked role_title & existing organization MUST NOT be suggested; unlocked missing department is
    c2_fields = {s["field"] for s in res1["suggestions"] if s["contact_id"] == c2_id}
    assert c2_fields == {"department"}

    # Idempotent 2nd run: zero duplicates created, and original contact rows were never mutated directly
    res2 = proj.sync_contact_suggestions(now_ms=30_000)
    assert res2["suggestions_created"] == 0

    conn = sqlite3.connect(sync_path)
    conn.row_factory = sqlite3.Row
    try:
        c1_row = conn.execute("SELECT * FROM contact WHERE id = ?", (c1_id,)).fetchone()
        assert c1_row["department"] is None
        assert c1_row["role_title"] is None
        assert c1_row["organization"] is None

        # Verify governance.adopt_suggestion accepts our Teams identity suggestion cleanly!
        adopted = adopt_suggestion(conn, c1_fields["role_title"]["id"], now_ms=40_000)
        assert adopted["status"] == "adopted"
        c1_after = conn.execute("SELECT role_title FROM contact WHERE id = ?", (c1_id,)).fetchone()
        assert c1_after["role_title"] == "Engineering Director"
    finally:
        conn.close()


def test_reports_teams_integration_graceful_and_populated(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)
    now = datetime(2026, 2, 1, 12, 0, tzinfo=timezone.utc)

    # 1. Graceful no-op when disabled or teams_store.db absent
    monkeypatch.setattr(app_config, "teams_enabled", False)
    monkeypatch.setattr(app_config, "sync_store_db_path", sync_path)
    assert fetch_teams_report_context(sync_path, "2026-02-01T00:00:00Z", "2026-02-01T12:00:00Z") is None
    doc_off = assemble_report_doc(
        draft=ReportDraft(overview="Mail only"),
        briefs=[],
        counts={"total": 0},
        agent_id="a1",
        cadence="daily",
        report_date="2026-02-01",
        window_start="2026-02-01T00:00:00Z",
        window_end="2026-02-01T12:00:00Z",
        generated_at=now.isoformat(),
        model="m",
        now=now,
    )
    assert not any(b.get("id") == "teams" for b in doc_off.blocks)

    # 2. Seed teams_store.db with digest, open attention, and active chat
    repo = TeamsRepository(teams_db_for(sync_path))
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, now_ms=1000)
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": DM_CONV,
            "chat_type": "oneOnOne",
            "display_name": "Alice",
            "member_count": 2,
            "sync_policy_default": "full",
            "sync_policy_effective": "full",
        },
        now_ms=1000,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        DM_CONV,
        [
            {"mri": SELF_MRI, "display_name": "Bob"},
            {"mri": "8:orgid:alice", "display_name": "Alice"},
        ],
        now_ms=1000,
    )
    msg_ts = int(datetime(2026, 2, 1, 10, 0, tzinfo=timezone.utc).timestamp() * 1000)
    repo.ingest_raw_messages(
        DM_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": str(msg_ts),
                "version": str(msg_ts),
                "from": "8:orgid:alice",
                "imdisplayname": "Alice",
                "messagetype": "Text",
                "content": "Can you approve the release?",
                "properties": {
                    "mentions": json.dumps([{"mri": SELF_MRI, "mentionType": "person", "displayName": "Bob"}])
                },
            }
        ],
        now_ms=msg_ts,
    )
    repo.upsert_digest(
        account_id=ACCOUNT_ID,
        conversation_id=DM_CONV,
        first_message_id=msg_ts,
        last_message_id=msg_ts,
        member_message_ids=[msg_ts],
        segmenter_version=1,
        status="closed",
        ai_summary="Alice requested release approval.",
        now_ms=msg_ts,
    )
    repo.upsert_attention_open(
        account_id=ACCOUNT_ID,
        conversation_id=DM_CONV,
        trigger_message_id=msg_ts,
        reason="mention",
        now_ms=msg_ts,
    )

    monkeypatch.setattr(app_config, "teams_enabled", True)
    ctx = fetch_teams_report_context(sync_path, "2026-02-01T00:00:00Z", "2026-02-01T12:00:00Z")
    assert ctx is not None
    assert ctx.attention_open_count == 1
    assert len(ctx.digests) == 1
    assert len(ctx.top_conversations) == 1

    doc_on = assemble_report_doc(
        draft=ReportDraft(overview="With Teams"),
        briefs=[],
        counts={"total": 0},
        agent_id="a1",
        cadence="daily",
        report_date="2026-02-01",
        window_start="2026-02-01T00:00:00Z",
        window_end="2026-02-01T12:00:00Z",
        generated_at=now.isoformat(),
        model="m",
        now=now,
    )
    assert any(b.get("id") == "teams" for b in doc_on.blocks)
    assert any("Alice requested release approval." in str(b) for b in doc_on.blocks)

    doc_fb = assemble_fallback_doc(
        briefs=[],
        counts={"total": 0},
        agent_id="a1",
        cadence="daily",
        report_date="2026-02-01",
        window_start="2026-02-01T00:00:00Z",
        window_end="2026-02-01T12:00:00Z",
        generated_at=now.isoformat(),
        model="",
        now=now,
        teams_context=ctx,
    )
    assert any(b.get("id") == "teams" for b in doc_fb.blocks)


def test_untrusted_trigger_hard_floor(tmp_path: Path) -> None:
    repo = TeamsRepository(teams_db_for(str(tmp_path / "sync_store.db")))
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, now_ms=1000)
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CHAN_CONV,
            "chat_type": "channel",
            "display_name": "General",
            "sync_policy_default": "full",
            "sync_policy_effective": "full",
        },
        now_ms=1000,
    )
    repo.set_conversation_watch(CHAN_CONV, True, ACCOUNT_ID, now_ms=1000)
    repo.ingest_raw_messages(
        CHAN_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "5001",
                "version": "5001",
                "from": "8:orgid:2222",
                "imdisplayname": "Alice",
                "messagetype": "Text",
                "content": "Status update?",
            }
        ],
        now_ms=5001,
    )

    assert assert_untrusted_trigger_mode(None) == UNTRUSTED_TRIGGER_CONTEXT_MODE
    with pytest.raises(TeamsUntrustedTriggerError):
        assert_untrusted_trigger_mode("manual_chat")

    evaluator = TeamsTriggerEvaluator()
    with pytest.raises(TeamsUntrustedTriggerError):
        evaluator.evaluate_incoming_message(
            repo,
            account_id=ACCOUNT_ID,
            conversation_id=CHAN_CONV,
            message_id=5001,
            context_mode="manual_chat",
        )

    decision = evaluator.evaluate_incoming_message(
        repo,
        account_id=ACCOUNT_ID,
        conversation_id=CHAN_CONV,
        message_id=5001,
    )
    assert decision.should_trigger is True
    assert decision.context_mode == "untrusted_trigger"
    assert decision.allow_attachments is False
    assert "teams_reply_propose" in decision.allowed_tools
    assert "teams_prepare_send" in decision.forbidden_tools

    with pytest.raises(TeamsUntrustedTriggerError):
        evaluator.build_triggered_run_spec(decision, requested_tools=["teams_prepare_send"])
    with pytest.raises(TeamsUntrustedTriggerError):
        evaluator.build_triggered_run_spec(decision, attachments=[{"stageId": "a" * 32}])

    spec = evaluator.build_triggered_run_spec(decision, requested_tools=["teams_reply_propose"])
    assert spec["context_mode"] == "untrusted_trigger"
    assert spec["local_only"] is True
    assert spec["allow_attachments"] is False


@pytest.mark.asyncio
async def test_staged_attachment_send_and_channel_follow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    cfg = SimpleNamespace(teams_enabled=True, sync_store_db_path=sync_path)
    teams_db = teams_db_for(sync_path)
    repo = TeamsRepository(teams_db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, now_ms=1000)
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": DM_CONV,
            "chat_type": "oneOnOne",
            "display_name": "Alice",
            "member_count": 2,
            "sync_policy_default": "full",
            "sync_policy_effective": "full",
        },
        now_ms=1000,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        DM_CONV,
        [
            {"mri": SELF_MRI, "display_name": "Bob"},
            {"mri": "8:orgid:alice", "display_name": "Alice"},
        ],
        now_ms=1000,
    )

    # Channel coverage + follow toggle + CSA channel upsert
    csa_channels = repo.upsert_csa_channels(
        ACCOUNT_ID,
        {
            "teams": [
                {
                    "id": "team-1",
                    "displayName": "Engineering",
                    "channels": [
                        {
                            "id": CHAN_CONV,
                            "displayName": "Releases",
                            "topic": "Release tracking",
                            "isFavorite": False,
                        }
                    ],
                }
            ]
        },
        now_ms=2000,
    )
    assert len(csa_channels) == 1
    assert csa_channels[0]["followed"] is False
    assert csa_channels[0]["sync_policy_effective"] == "mentions_only"

    followed = repo.set_channel_follow(CHAN_CONV, True, ACCOUNT_ID, now_ms=3000)
    assert followed is not None
    assert followed["followed"] is True
    assert followed["sync_policy_effective"] == "full"
    assert len(repo.list_channels(ACCOUNT_ID)) == 1

    # Stage an attachment cleanly using compose_staging
    payload_bytes = b"hello teams attachment"
    staged = stage_attachment(cfg, "spec.txt", payload_bytes)
    sha256 = hashlib.sha256(payload_bytes).hexdigest()
    att = {
        "stageId": staged["stage_id"],
        "sha256": sha256,
        "filename": staged["filename"],
        "size": staged["size"],
        "mime": staged["mime"],
    }

    store = TeamsOutboundStore(teams_db)
    # Floor #7: agent-originated send/proposal MUST still reject attachments
    with pytest.raises(TeamsOutboundError) as exc_agent:
        store.enqueue_approved_send(
            ACCOUNT_ID,
            DM_CONV,
            "Hello",
            attachments=[att],
            origin="agent",
        )
    assert exc_agent.value.code == "E_AGENT_ATTACHMENTS_FORBIDDEN"

    # Floor #7 via double-guard also rejects agent attachments
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", "test-secret-m5")
    secret = get_teams_approval_secret()
    bad_hash = hash_teams_outbound(DM_CONV, None, None, "Hello", [], [att])
    bad_tok = sign_teams_approval_token(secret, bad_hash, "idem-bad", 9_999_999_999_999)
    with pytest.raises(TeamsSendApprovalError) as exc_guard:
        verify_and_reserve_teams_send(
            teams_db,
            secret=secret,
            token=bad_tok,
            content_hash=bad_hash,
            idempotency_key="idem-bad",
            expires_at=9_999_999_999_999,
            account_id=ACCOUNT_ID,
            conversation_id=DM_CONV,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Hello",
            mentions=[],
            attachments=[att],
            origin="agent",
            now_ms=4000,
        )
    assert exc_guard.value.code == "E_AGENT_ATTACHMENTS_FORBIDDEN"

    # Enqueue valid user send with staged attachment, upload + send + discard staged dir
    queued = store.enqueue_user_send(
        ACCOUNT_ID,
        DM_CONV,
        "See attached spec",
        attachments=[att],
        delay_seconds=0,
        now_ms=5000,
    )
    upload_bodies: list[dict] = []
    send_bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/internal/v1/files/upload-chat":
            body = json.loads(request.content.decode("utf-8"))
            upload_bodies.append(body)
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "files": [{"@type": "http://schema.skype.com/File", "id": "sp-1", "fileName": "spec.txt"}],
                        "uploaded": [{"name": "spec.txt", "size": len(payload_bytes)}],
                        "warnings": [],
                    },
                },
            )
        if request.url.path == f"/internal/v1/conversations/{DM_CONV}/messages":
            body = json.loads(request.content.decode("utf-8"))
            send_bodies.append(body)
            return httpx.Response(200, json={"ok": True, "data": {"serverMessageId": "90001"}})
        raise AssertionError(f"Unexpected path: {request.url.path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsOutboundWorker(cfg, store=store, repo=repo, clock=lambda: 5.0)
    try:
        result = await worker.dispatch_outbound_async(queued["outbound_id"], bridge=bridge)
        assert result is not None
        assert result["status"] == "sent"
        assert len(upload_bodies) == 1
        assert upload_bodies[0]["conversationId"] == DM_CONV
        assert staged["stage_id"] in upload_bodies[0]["filePath"]
        assert len(send_bodies) == 1
        assert send_bodies[0]["files"][0]["id"] == "sp-1"
        # Staged attachment directory discarded after sent
        assert read_staged(cfg, staged["stage_id"]) is None
    finally:
        await bridge.aclose()
