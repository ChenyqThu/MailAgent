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
    hash_teams_approval_context,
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


def test_p1_01_02_03_04_inline_mentions_unknown_roster_atomic_enqueue_and_quota(
    tmp_path: Path,
) -> None:
    from src.teams.send_guard import validate_security_floors, verify_and_enqueue_teams_send

    db, repo, store = _setup(tmp_path)
    now = 1_770_000_000_000
    exp = now + 120_000

    # P1-01: Unknown roster (roster_known=0) on non-notes conversation requires audience_confirmed=True
    conv_unknown = "19:unknown_roster@thread.v2"
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": conv_unknown,
            "chat_type": "group",
            "display_name": "Unknown Roster Group",
            "member_count": 3,
            "has_external_members": False,
            "roster_known": 0,
            "sync_policy_effective": "full",
        }
    )
    with pytest.raises(TeamsSendApprovalError) as unk_err:
        validate_security_floors(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=conv_unknown,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Hello group",
            mentions=(),
            attachments=(),
            origin="agent",
            audience_confirmed=False,
            now_ms=now,
        )
    assert unk_err.value.code == "E_AUDIENCE_CONFIRM_REQUIRED"

    # P1-02: Inline @[Display](target) absent from structured mentions is rejected; @tag unverified rejected
    with pytest.raises(TeamsSendApprovalError) as inline_err:
        validate_security_floors(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Hi @[Alice](8:orgid:2222)!",
            mentions=(),
            attachments=(),
            origin="agent",
            now_ms=now,
        )
    assert inline_err.value.code == "E_UNAPPROVED_INLINE_MENTION"

    with pytest.raises(TeamsSendApprovalError) as tag_err:
        validate_security_floors(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown="Ping @[Ops](tag:ops-team)",
            mentions=[{"mentionType": "tag", "mri": "tag:ops-team", "displayName": "Ops"}],
            attachments=(),
            origin="agent",
            now_ms=now,
        )
    assert tag_err.value.code == "E_AGENT_MENTION_FORBIDDEN"

    # P1-03 + P1-04: Atomic verify_and_enqueue_teams_send claims proposal once, preserves read_sources even when caller passes [],
    # computes post-lock send_at_ms, and enforces durable hourly quota.
    prop = store.enqueue_agent_proposal(
        ACCOUNT_ID,
        CONV_SMALL,
        "Atomic send body",
        origin_run_id="mcp:k-atomic",
        read_sources=[CONV_LARGE_EXT],
        now_ms=now - 10 * 60_000,  # older proposal; rate window uses approved_at_ms
    )
    chash = hash_teams_outbound(CONV_SMALL, None, None, "Atomic send body", [], [])
    ctx_atomic = hash_teams_approval_context(
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        read_sources=[CONV_LARGE_EXT],
        requires_audience_confirm=False,
        audience_confirmed=False,
        cross_conversation_warning=True,
        cross_conversation_confirmed=False,
    )
    tok = sign_teams_approval_token(SECRET, chash, "idem-atomic-1", exp, context_hash=ctx_atomic)

    queued, ev = verify_and_enqueue_teams_send(
        store,
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        body_markdown="Atomic send body",
        token=tok,
        content_hash=chash,
        idempotency_key="idem-atomic-1",
        expires_at=exp,
        origin="agent",
        origin_run_id="mcp:k-atomic",
        read_sources=[],  # caller [] must NOT erase proposal's CONV_LARGE_EXT provenance
        approval_context_hash=ctx_atomic,
        proposed_outbound_id=prop["outbound_id"],
        delay_seconds=10,
        durable_quota_actor="mcp:k-atomic",
        durable_quota_hourly_limit=1,
        secret=SECRET,
        now_ms=now,
    )
    assert queued["status"] == "queued"
    assert queued["approved_at_ms"] == now
    assert queued["send_at_ms"] == now + 10_000
    assert queued["promoted_from_id"] == prop["outbound_id"]
    assert ev.cross_conversation_warning is True
    assert store.get_outbound(prop["outbound_id"])["status"] == "discarded"

    # Double promote of same proposed_outbound_id fails atomically with E_INVALID_STATE
    ctx_small_clean = hash_teams_approval_context(
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        read_sources=[],
        requires_audience_confirm=False,
        audience_confirmed=False,
        cross_conversation_warning=False,
        cross_conversation_confirmed=False,
    )
    tok2 = sign_teams_approval_token(SECRET, chash, "idem-atomic-2", exp, context_hash=ctx_small_clean)
    with pytest.raises(TeamsSendApprovalError) as double_err:
        verify_and_enqueue_teams_send(
            store,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            body_markdown="Atomic send body",
            token=tok2,
            content_hash=chash,
            idempotency_key="idem-atomic-2",
            expires_at=exp,
            origin="agent",
            approval_context_hash=ctx_small_clean,
            proposed_outbound_id=prop["outbound_id"],
            secret=SECRET,
            now_ms=now + 1000,
        )
    assert double_err.value.code == "E_INVALID_STATE"

    # Durable hourly quota blocks 2nd send for mcp:k-atomic
    chash_q = hash_teams_outbound(CONV_SMALL, None, None, "Second quota body", [], [])
    tok_q = sign_teams_approval_token(SECRET, chash_q, "idem-quota-2", exp, context_hash=ctx_small_clean)
    with pytest.raises(TeamsSendApprovalError) as quota_err:
        verify_and_enqueue_teams_send(
            store,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            body_markdown="Second quota body",
            token=tok_q,
            content_hash=chash_q,
            idempotency_key="idem-quota-2",
            expires_at=exp,
            origin="agent",
            origin_run_id="mcp:k-atomic",
            approval_context_hash=ctx_small_clean,
            durable_quota_actor="mcp:k-atomic",
            durable_quota_hourly_limit=1,
            secret=SECRET,
            now_ms=now + 1000,
        )
    assert quota_err.value.code == "E_RATE_LIMIT_EXCEEDED"

    # P1-03: approve_proposal_with_floors inside single BEGIN IMMEDIATE
    prop_ui = store.enqueue_agent_proposal(
        ACCOUNT_ID,
        CONV_SMALL,
        "UI approve draft",
        read_sources=[CONV_LARGE_EXT],
        now_ms=now,
    )
    approved_row, approved_ev = store.approve_proposal_with_floors(
        prop_ui["outbound_id"],
        delay_seconds=10,
        now_ms=now + 2000,
    )
    assert approved_row["status"] == "queued"
    assert approved_row["approved_at_ms"] == now + 2000
    assert approved_row["send_at_ms"] == now + 12_000
    assert approved_ev.cross_conversation_warning is True


def test_round2_mention_multiplicity_mixed_source_and_context_hash(tmp_path: Path) -> None:
    from src.teams.send_guard import verify_and_enqueue_teams_send

    db, repo, store = _setup(tmp_path)
    repo.set_sync_state("teams.enabled", "true")
    now = 1_770_000_100_000
    exp = now + 60_000
    alice = [{"mentionType": "person", "mri": ALICE_MRI, "displayName": "Alice"}]

    # 1. Duplicate inline @Alice with only one approved mention fails multiplicity check (P1-02)
    dup_body = f"Hi @[Alice]({ALICE_MRI}) and again @[Alice]({ALICE_MRI})"
    with pytest.raises(TeamsSendApprovalError) as dup_err:
        verify_and_reserve_teams_send(
            db,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            reply_root_id=None,
            quoted_message_id=None,
            body_markdown=dup_body,
            mentions=alice,
            attachments=[],
            token=sign_teams_approval_token(
                SECRET, hash_teams_outbound(CONV_SMALL, None, None, dup_body, alice, []), "idem-dup-1", exp
            ),
            content_hash=hash_teams_outbound(CONV_SMALL, None, None, dup_body, alice, []),
            idempotency_key="idem-dup-1",
            expires_at=exp,
            origin="agent",
            secret=SECRET,
            now_ms=now,
        )
    assert dup_err.value.code == "E_MENTION_LIMIT_EXCEEDED"

    # 2. Mixed read_sources [CONV_SMALL, CONV_LARGE_EXT] still flags cross-conv & enforces confirm (P1-05)
    body = "Mixed source status"
    ch = hash_teams_outbound(CONV_SMALL, None, None, body, [], [])
    ctx_mixed = hash_teams_approval_context(
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        read_sources=[CONV_SMALL, CONV_LARGE_EXT],
        requires_audience_confirm=False,
        audience_confirmed=False,
        cross_conversation_warning=True,
        cross_conversation_confirmed=False,
    )
    tok_mixed = sign_teams_approval_token(SECRET, ch, "idem-mixed-1", exp, context_hash=ctx_mixed)
    with pytest.raises(TeamsSendApprovalError) as cross_err:
        verify_and_enqueue_teams_send(
            store,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            body_markdown=body,
            token=tok_mixed,
            content_hash=ch,
            idempotency_key="idem-mixed-1",
            expires_at=exp,
            origin="agent",
            read_sources=[CONV_SMALL, CONV_LARGE_EXT],
            cross_conversation_confirmed=False,
            require_cross_conversation_confirm=True,
            approval_context_hash=ctx_mixed,
            secret=SECRET,
            now_ms=now,
        )
    assert cross_err.value.code == "E_CROSS_CONVERSATION_CONFIRM_REQUIRED"

    # 3. ContextHash mismatch fails closed (P1-05)
    expected_ctx_hash = hash_teams_approval_context(
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        read_sources=[CONV_SMALL, CONV_LARGE_EXT],
        requires_audience_confirm=False,
        audience_confirmed=False,
        cross_conversation_warning=True,
        cross_conversation_confirmed=True,
    )
    tok_ctx = sign_teams_approval_token(SECRET, ch, "idem-ctx-mismatch", exp, context_hash=expected_ctx_hash)
    tampered_ctx_hash = hash_teams_approval_context(
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        read_sources=[CONV_SMALL],
        requires_audience_confirm=False,
        audience_confirmed=False,
        cross_conversation_warning=False,
        cross_conversation_confirmed=False,
    )
    with pytest.raises(TeamsSendApprovalError) as ctx_err:
        verify_and_enqueue_teams_send(
            store,
            account_id=ACCOUNT_ID,
            conversation_id=CONV_SMALL,
            body_markdown=body,
            token=tok_ctx,
            content_hash=ch,
            idempotency_key="idem-ctx-mismatch",
            expires_at=exp,
            origin="agent",
            read_sources=[CONV_SMALL, CONV_LARGE_EXT],
            cross_conversation_confirmed=True,
            require_cross_conversation_confirm=True,
            approval_context_hash=tampered_ctx_hash,
            secret=SECRET,
            now_ms=now,
        )
    assert ctx_err.value.code == "E_SEND_BAD_SIGNATURE"


def test_r3_roster_age_zero_member_backfill_manual_mentions_and_post_commit_delay(
    tmp_path: Path,
) -> None:
    """Regression coverage for P1-01, P1-02, P1-04, P1-06."""
    import time

    from src.skills import rate_limit
    from src.teams.outbound import TeamsOutboundError
    from src.teams.send_guard import ROSTER_MAX_AGE_MS, verify_and_enqueue_teams_send

    db, repo, store = _setup(tmp_path)
    repo.set_sync_state("teams.enabled", "true")
    now = 1_770_000_200_000

    # 1. P1-01: zero-row backfill must NOT flip roster_known to 1
    zero_conv = "19:zero-rows@thread.v2"
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": zero_conv,
            "chat_type": "group",
            "display_name": "Zero Rows Group",
            "member_count": 3,
            "roster_known": 0,
            "sync_policy_effective": "full",
        },
        now_ms=now,
    )
    repo.backfill_member_names_from_cache(ACCOUNT_ID)
    assert repo.get_conversation(zero_conv, ACCOUNT_ID)["roster_known"] == 0

    # 2. P1-01: >24h stale roster_verified_at_ms flips evaluation.roster_known=False and requires confirmation
    stale_conv = "19:stale-roster@thread.v2"
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": stale_conv,
            "chat_type": "group",
            "display_name": "Stale Roster Group",
            "member_count": 2,
            "roster_known": 1,
            "roster_verified_at_ms": now - ROSTER_MAX_AGE_MS - 5000,
            "sync_policy_effective": "full",
        },
        now_ms=now,
    )
    with pytest.raises(TeamsOutboundError) as stale_err:
        store.enqueue_manual_send(ACCOUNT_ID, stale_conv, "Hi stale", now_ms=now)
    assert stale_err.value.code == "E_AUDIENCE_CONFIRM_REQUIRED"

    # 3. P1-06: manual origin='user' mentions of non-members are rejected too
    with pytest.raises(TeamsOutboundError) as non_member_err:
        store.enqueue_manual_send(
            ACCOUNT_ID,
            CONV_SMALL,
            f"Hi @[Outsider]({OUTSIDER_MRI})",
            mentions=[{"mentionType": "person", "mri": OUTSIDER_MRI, "displayName": "Outsider"}],
            now_ms=now,
        )
    assert non_member_err.value.code == "E_MENTION_NOT_MEMBER"

    # 4. P1-02: inline display name spoofing rejected
    with pytest.raises(TeamsOutboundError) as spoof_err:
        store.enqueue_manual_send(
            ACCOUNT_ID,
            CONV_SMALL,
            f"Hi @[Mallory]({ALICE_MRI})",
            mentions=[{"mentionType": "person", "mri": ALICE_MRI, "displayName": "Alice"}],
            now_ms=now,
        )
    assert spoof_err.value.code == "E_UNAPPROVED_INLINE_MENTION"

    # 5. P1-04: live now_ms=None post-commit deadline is >= commit completion + 10_000ms
    live_now = int(time.time() * 1000)
    live_exp = live_now + 60_000
    body = "Live undo window check"
    ch = hash_teams_outbound(CONV_SMALL, None, None, body, [], [])
    ctx_live = hash_teams_approval_context(
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        read_sources=[],
        requires_audience_confirm=False,
        audience_confirmed=False,
        cross_conversation_warning=False,
        cross_conversation_confirmed=False,
    )
    tok_live = sign_teams_approval_token(SECRET, ch, "idem-live-delay", live_exp, context_hash=ctx_live)
    before_ms = int(time.time() * 1000)
    queued_live, _ = verify_and_enqueue_teams_send(
        store,
        account_id=ACCOUNT_ID,
        conversation_id=CONV_SMALL,
        body_markdown=body,
        token=tok_live,
        content_hash=ch,
        idempotency_key="idem-live-delay",
        expires_at=live_exp,
        origin="agent",
        approval_context_hash=ctx_live,
        delay_seconds=10,
        secret=SECRET,
        now_ms=None,
    )
    assert int(queued_live["send_at_ms"]) >= before_ms + 10_000

    # 6. P1-04: atomic reserve_write_rpm & unreserve_write_rpm
    rate_limit.reset()
    try:
        from types import SimpleNamespace

        principal = SimpleNamespace(key_id="k-r3", write_rpm_limit=1)
        res_slot = rate_limit.reserve_write_rpm(principal, ["teams:write"], now=100.0)
        assert res_slot is not None
        rate_limit.unreserve_write_rpm(res_slot)
        res_slot2 = rate_limit.reserve_write_rpm(principal, ["teams:write"], now=101.0)
        assert res_slot2 is not None
    finally:
        rate_limit.reset()
