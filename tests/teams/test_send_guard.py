"""Tests for Teams send_guard.py (teams-v1 canonicalization, HMAC, ledger, 10 Security Floors)."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.teams.db import TeamsDb
from src.teams.outbound import TeamsOutboundError, TeamsOutboundStore
from src.teams.repository import TeamsRepository
from src.teams.send_guard import (
    TeamsSendApprovalError,
    TeamsSendLedger,
    canonicalize_teams_outbound,
    hash_teams_outbound,
    sign_teams_approval_token,
    verify_and_reserve_teams_send,
)

ACCOUNT_ID = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
ALICE_MRI = "8:orgid:2222"
OUTSIDER_MRI = "8:orgid:9999"
CONV_SMALL = "19:small@thread.v2"
CONV_LARGE_EXT = "19:large_ext@thread.v2"
SECRET = "test-local-api-token-256bit"


def _setup(tmp_path: Path) -> tuple[TeamsDb, TeamsRepository, TeamsOutboundStore]:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, auth_state="ok")
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_SMALL,
            "chat_type": "group",
            "display_name": "Core Eng",
            "member_count": 3,
            "has_external_members": False,
            "sync_policy_effective": "full",
        }
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        CONV_SMALL,
        [
            {"mri": SELF_MRI, "display_name": "Bob"},
            {"mri": ALICE_MRI, "display_name": "Alice"},
        ],
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_LARGE_EXT,
            "chat_type": "group",
            "display_name": "Partner Sync",
            "member_count": 15,
            "has_external_members": True,
            "sync_policy_effective": "full",
        }
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        CONV_LARGE_EXT,
        [{"mri": ALICE_MRI, "display_name": "Alice", "is_external": True}],
    )
    # Restore member_count=15 (replace_conversation_members sets len(members))
    with db.transaction() as conn:
        conn.execute(
            "UPDATE teams_conversation SET member_count = 15, has_external_members = 1 "
            "WHERE conversation_id = ?",
            (CONV_LARGE_EXT,),
        )
    return db, repo, TeamsOutboundStore(db)


def test_teams_v1_canonical_and_hmac_ledger(tmp_path: Path) -> None:
    db, _, _ = _setup(tmp_path)
    mentions = [{"mentionType": "person", "mri": ALICE_MRI, "displayName": "Alice 陈"}]
    body = "See https://example.com/spec\nLine 2"
    canon = canonicalize_teams_outbound(CONV_SMALL, 100, 99, body, mentions, [])
    lines = canon.split("\n")
    assert lines[0] == "teams-v1"
    assert lines[1] == CONV_SMALL
    assert lines[2] == "100"
    assert lines[3] == "99"
    assert lines[4] == body.encode("utf-8").hex()
    assert lines[5] == f"person:{ALICE_MRI}:{'Alice 陈'.encode('utf-8').hex()}"
    assert lines[6] == ""

    chash = hash_teams_outbound(CONV_SMALL, 100, 99, body, mentions, [])
    now = 1_770_000_000_000
    exp = now + 60_000
    tok = sign_teams_approval_token(SECRET, chash, "idem-1", exp)

    ev = verify_and_reserve_teams_send(
        db,
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        reply_root_id=100,
        quoted_message_id=99,
        body_markdown=body,
        mentions=mentions,
        attachments=[],
        token=tok,
        content_hash=chash,
        idempotency_key="idem-1",
        expires_at=exp,
        origin="agent",
        read_sources=[CONV_LARGE_EXT],  # different from CONV_SMALL -> triggers cross warning
        secret=SECRET,
        now_ms=now,
    )
    assert ev.cross_conversation_warning is True
    assert ev.detected_urls == ["https://example.com/spec"]
    assert ev.requires_audience_confirm is False
    assert TeamsSendLedger(db).is_used("idem-1") is True

    # Replay -> E_SEND_ALREADY_SENT
    with pytest.raises(TeamsSendApprovalError) as exc:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=100,
            quoted_message_id=99,
            body_markdown=body,
            mentions=mentions,
            attachments=[],
            token=tok,
            content_hash=chash,
            idempotency_key="idem-1",
            expires_at=exp,
            origin="agent",
            secret=SECRET,
            now_ms=now,
        )
    assert exc.value.code == "E_SEND_ALREADY_SENT"

    # Bad signature / modified body / expired / missing secret
    with pytest.raises(TeamsSendApprovalError, match="signature"):
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=100,
            quoted_message_id=99,
            body_markdown=body,
            mentions=mentions,
            token="0" * 64,
            content_hash=chash,
            idempotency_key="idem-2",
            expires_at=exp,
            secret=SECRET,
            now_ms=now,
        )
    tok_2 = sign_teams_approval_token(SECRET, chash, "idem-2", exp)
    with pytest.raises(TeamsSendApprovalError) as exp_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=100,
            quoted_message_id=99,
            body_markdown=body,
            mentions=mentions,
            token=tok_2,
            content_hash=chash,
            idempotency_key="idem-2",
            expires_at=exp,
            secret=SECRET,
            now_ms=exp + 1,
        )
    assert exp_err.value.code == "E_SEND_EXPIRED"

    with pytest.raises(TeamsSendApprovalError) as hash_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=100,
            quoted_message_id=99,
            body_markdown=body + " tampered",
            mentions=mentions,
            token=tok_2,
            content_hash=chash,
            idempotency_key="idem-2",
            expires_at=exp,
            secret=SECRET,
            now_ms=now,
        )
    assert hash_err.value.code == "E_SEND_HASH_MISMATCH"


def test_ten_security_floors_for_proposals_and_approved_sends(tmp_path: Path) -> None:
    db, _, store = _setup(tmp_path)
    now = 1_770_000_000_000
    exp = now + 60_000

    # Floor #5: forbid @everyone/@team/@channel & non-members on agent proposals
    with pytest.raises(TeamsOutboundError, match="everyone"):
        store.enqueue_agent_proposal(
            ACCOUNT_ID,
            CONV_SMALL,
            "Hi all",
            mentions=[{"mentionType": "everyone", "mri": "everyone", "displayName": "Everyone"}],
        )
    with pytest.raises(TeamsOutboundError, match="not a member"):
        store.enqueue_agent_proposal(
            ACCOUNT_ID,
            CONV_SMALL,
            "Hi outsider",
            mentions=[{"mentionType": "person", "mri": OUTSIDER_MRI, "displayName": "Outsider"}],
        )

    # Floor #7: forbid attachments on unattended agent proposals
    with pytest.raises(TeamsOutboundError, match="attachments"):
        store.enqueue_agent_proposal(
            ACCOUNT_ID,
            CONV_SMALL,
            "See file",
            attachments=[{"stageId": "stg1", "sha256": "a" * 64}],
        )

    # Valid proposal -> approve_proposal
    prop = store.enqueue_agent_proposal(
        ACCOUNT_ID,
        CONV_SMALL,
        "Ready to review",
        quoted_message_id=55,
        mentions=[{"mentionType": "person", "mri": ALICE_MRI, "displayName": "Alice"}],
        origin_run_id="run-1",
        read_sources=[CONV_SMALL],
        now_ms=now,
    )
    assert prop["status"] == "proposed"

    # Floor #1: Target pinning mismatch if approved send tries changing conversation/quoted_message_id
    body = "Ready to review"
    chash = hash_teams_outbound(CONV_SMALL, None, 999, body, [], [])
    tok = sign_teams_approval_token(SECRET, chash, "idem-pin", exp)
    with pytest.raises(TeamsSendApprovalError) as pin_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=None,
            quoted_message_id=999,
            body_markdown=body,
            token=tok,
            content_hash=chash,
            idempotency_key="idem-pin",
            expires_at=exp,
            proposed_outbound_id=prop["outbound_id"],
            secret=SECRET,
            now_ms=now,
        )
    assert pin_err.value.code == "E_TARGET_PIN_MISMATCH"

    # Floor #1: Origin mismatch rejected and read_sources_json inherited for Floor #4
    prop_cross = store.enqueue_agent_proposal(
        ACCOUNT_ID,
        CONV_SMALL,
        "Cross source check",
        read_sources=[CONV_LARGE_EXT],
        now_ms=now,
    )
    chash_cross = hash_teams_outbound(CONV_SMALL, None, None, "Cross source check", [], [])
    tok_cross = sign_teams_approval_token(SECRET, chash_cross, "idem-cross-inherit", exp)
    ev_cross = verify_and_reserve_teams_send(
        db,
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        reply_root_id=None,
        quoted_message_id=None,
        body_markdown="Cross source check",
        token=tok_cross,
        content_hash=chash_cross,
        idempotency_key="idem-cross-inherit",
        expires_at=exp,
        origin="agent",
        proposed_outbound_id=prop_cross["outbound_id"],
        secret=SECRET,
        now_ms=now,
    )
    assert ev_cross.cross_conversation_warning is True

    # Non-proposed status rejected by Floor #1
    store.discard_outbound(prop_cross["outbound_id"])
    tok_disc = sign_teams_approval_token(SECRET, chash_cross, "idem-disc", exp)
    with pytest.raises(TeamsSendApprovalError) as st_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Cross source check",
            token=tok_disc,
            content_hash=chash_cross,
            idempotency_key="idem-disc",
            expires_at=exp,
            origin="agent",
            proposed_outbound_id=prop_cross["outbound_id"],
            secret=SECRET,
            now_ms=now,
        )
    assert st_err.value.code == "E_INVALID_STATE"

    # Floor #8: Large / external audience requires audience_confirmed=True
    chash_ext = hash_teams_outbound(CONV_LARGE_EXT, None, None, "Hello partner", [], [])
    tok_ext = sign_teams_approval_token(SECRET, chash_ext, "idem-ext", exp)
    with pytest.raises(TeamsSendApprovalError) as aud_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_LARGE_EXT,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Hello partner",
            token=tok_ext,
            content_hash=chash_ext,
            idempotency_key="idem-ext",
            expires_at=exp,
            audience_confirmed=False,
            secret=SECRET,
            now_ms=now,
        )
    assert aud_err.value.code == "E_AUDIENCE_CONFIRM_REQUIRED"

    ev_ok = verify_and_reserve_teams_send(
        db,
        account_id=ACCOUNT_ID,
        conversation_id=CONV_LARGE_EXT,
        reply_root_id=None,
        quoted_message_id=None,
        body_markdown="Hello partner",
        token=tok_ext,
        content_hash=chash_ext,
        idempotency_key="idem-ext",
        expires_at=exp,
        audience_confirmed=True,
        secret=SECRET,
        now_ms=now,
    )
    assert ev_ok.requires_audience_confirm is True
    queued = store.enqueue_approved_send(
        ACCOUNT_ID,
        CONV_LARGE_EXT,
        "Hello partner",
        content_hash=ev_ok.content_hash,
        now_ms=now,
    )
    assert queued["status"] == "queued"

    # Floor #9: Duplicate content blocked within 120s
    tok_dup = sign_teams_approval_token(SECRET, chash_ext, "idem-ext-dup", exp)
    with pytest.raises(TeamsSendApprovalError) as dup_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_LARGE_EXT,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Hello partner",
            token=tok_dup,
            content_hash=chash_ext,
            idempotency_key="idem-ext-dup",
            expires_at=exp,
            audience_confirmed=True,
            secret=SECRET,
            now_ms=now + 1000,
        )
    assert dup_err.value.code == "E_DUPLICATE_CONTENT"
