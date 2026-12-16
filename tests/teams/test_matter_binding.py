"""Tests for M3 matters msteams native resource anchors (conv:/thread:/msg:, never episode:)."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.matters.resource_identity import (
    TEAMS_PROVIDER,
    MatterError,
    msteams_resource_available,
    msteams_resource_content,
    normalize_resource_key,
    parse_msteams_resource_key,
    set_teams_resource_resolver,
)
from src.matters.resource_proposal import (
    PROPOSAL_BUILTIN_PROVIDERS,
    REASON_KEY_INVALID,
    REASON_NOT_FOUND,
    ResourceProposalError,
    normalize_new_resource,
)
from src.teams.db import TeamsDb
from src.teams.normalizer import normalize_message
from src.teams.repository import TeamsRepository
from src.teams.resource_resolver import make_teams_resource_resolver

ACCOUNT_ID = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
CONV_ID = "19:chan1@thread.tacv2"


def test_msteams_anchor_parsing_and_episode_rejection() -> None:
    assert TEAMS_PROVIDER in PROPOSAL_BUILTIN_PROVIDERS

    assert parse_msteams_resource_key(f"conv:{CONV_ID}") == ("conv", CONV_ID, None)
    assert parse_msteams_resource_key(f"thread:{CONV_ID}/17000") == ("thread", CONV_ID, 17000)
    assert parse_msteams_resource_key(f"msg:{CONV_ID}/17005") == ("msg", CONV_ID, 17005)

    assert normalize_resource_key("msteams", "thread", f"conv:{CONV_ID}") == f"conv:{CONV_ID}"
    assert normalize_resource_key("msteams", "thread", f"thread:{CONV_ID}/17000") == f"thread:{CONV_ID}/17000"
    assert normalize_resource_key("msteams", "doc", f"msg:{CONV_ID}/17005") == f"msg:{CONV_ID}/17005"

    # Forbidden episode: anchor MUST be rejected everywhere
    for bad_key in ("episode:42", "episode:abc", "msg:bad_no_id", "conv:"):
        with pytest.raises((ValueError, MatterError)):
            parse_msteams_resource_key(bad_key)

    with pytest.raises(ResourceProposalError) as exc:
        normalize_new_resource(
            {"provider": "msteams", "kind": "thread", "external_key": "episode:42"},
            allowed_providers=PROPOSAL_BUILTIN_PROVIDERS,
        )
    assert exc.value.reason == REASON_KEY_INVALID

    # Mismatched kind/prefix rejected
    with pytest.raises(MatterError):
        normalize_resource_key("msteams", "doc", f"conv:{CONV_ID}")


def test_msteams_resource_resolver_fail_closed_and_live_checks(tmp_path: Path) -> None:
    teams_db_path = tmp_path / "teams_store.db"
    db = TeamsDb(str(teams_db_path))
    repo = TeamsRepository(db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, auth_state="ok")
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_ID,
            "chat_type": "channel",
            "display_name": "Release Ops",
            "sync_policy_effective": "full",
        }
    )
    repo.ingest_normalized_message(
        ACCOUNT_ID,
        CONV_ID,
        normalize_message(
            {
                "id": "17000",
                "version": "17000",
                "from": "8:orgid:2222",
                "imdisplayname": "Alice",
                "messagetype": "RichText/Html",
                "content": "<p>Root post</p>",
            },
            conversation_id=CONV_ID,
            account_id=ACCOUNT_ID,
            self_mri=SELF_MRI,
        ),
    )
    repo.ingest_normalized_message(
        ACCOUNT_ID,
        CONV_ID,
        normalize_message(
            {
                "id": "17005",
                "version": "17005",
                "rootMessageId": "17000",
                "from": SELF_MRI,
                "imdisplayname": "Bob",
                "messagetype": "RichText/Html",
                "content": "<p>Reply detail</p>",
            },
            conversation_id=CONV_ID,
            account_id=ACCOUNT_ID,
            self_mri=SELF_MRI,
        ),
    )

    try:
        # Unset resolver -> fail-closed False
        set_teams_resource_resolver(None)
        assert msteams_resource_available("thread", f"conv:{CONV_ID}") is False

        # Install resolver backed by teams_store.db
        set_teams_resource_resolver(make_teams_resource_resolver(teams_db_path))
        assert msteams_resource_available("thread", f"conv:{CONV_ID}") is True
        assert msteams_resource_available("thread", f"thread:{CONV_ID}/17000") is True
        assert msteams_resource_available("doc", f"msg:{CONV_ID}/17005") is True
        assert msteams_resource_available("doc", f"msg:{CONV_ID}/999999") is False

        summary, excerpt = msteams_resource_content("doc", f"msg:{CONV_ID}/17005")
        assert summary is not None and "Reply detail" in summary
        assert excerpt is not None and "Reply detail" in excerpt

        # Proposal validation rejects missing message
        with pytest.raises(ResourceProposalError) as missing_err:
            normalize_new_resource(
                {"provider": "msteams", "kind": "doc", "external_key": f"msg:{CONV_ID}/999999"},
                allowed_providers=PROPOSAL_BUILTIN_PROVIDERS,
                exists=lambda p, k, e: msteams_resource_available(k, e),
            )
        assert missing_err.value.reason == REASON_NOT_FOUND

        # Tombstoned message becomes unavailable
        repo.mark_message_deleted_local(CONV_ID, 17005, ACCOUNT_ID)
        assert msteams_resource_available("doc", f"msg:{CONV_ID}/17005") is False
    finally:
        set_teams_resource_resolver(None)
