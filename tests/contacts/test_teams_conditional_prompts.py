"""Conditional Teams prompt & context tests for Contacts and Agent Templates."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from src.agents.agent_templates import AGENT_TEMPLATES
from src.contacts import governance, profile
from src.contacts.profile_prompts import build_profile_system_prompt
from src.contacts.repository import ContactRepository
from src.mail.sync_store import SyncStore
from src.teams.db import teams_db_for
from src.teams.repository import TeamsRepository


def _seed_contact_and_mail(db_path: Path) -> int:
    SyncStore(str(db_path))
    with ContactRepository(str(db_path)).transaction() as conn:
        cur = conn.execute(
            "INSERT INTO contact (display_name, kind, mail_count, sent_to_count, created_at, updated_at) "
            "VALUES ('Alice Chen', 'person', 5, 2, 1000, 1000)"
        )
        cid = int(cur.lastrowid)
        conn.execute(
            "INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at) "
            "VALUES (?, 'alice@example.com', 1, 1000)",
            (cid,),
        )
        conn.execute(
            "INSERT INTO email_metadata (internal_id, message_id, subject, sender, sender_email, "
            "date_received, mailbox, sync_status, created_at, updated_at) "
            "VALUES (10, '<msg10@example.com>', 'Q4 Plan', 'Alice <alice@example.com>', "
            "'alice@example.com', '2026-12-01T10:00:00Z', 'INBOX', 'synced', 1000, 1000)"
        )
        conn.execute(
            "INSERT INTO email_body (internal_id, message_id, body_markdown, fetched_at, fetched_source) "
            "VALUES (10, '<msg10@example.com>', ?, 1000, 'davmail')",
            ("We should align on the Q4 firmware milestone next week. " * 6,),
        )
        conn.execute(
            "INSERT INTO contact_email_link (email_id, internal_id, role, seen_at) "
            "VALUES (?, 10, 'sender', 1000)",
            (cid,),
        )
        conn.commit()
    return cid


def _seed_teams_history(sync_db_path: Path, *, enabled: bool = True, with_messages: bool = True) -> None:
    repo = TeamsRepository(teams_db_for(str(sync_db_path)), sync_store_db_path=str(sync_db_path))
    repo.set_sync_state("teams.enabled", "true" if enabled else "false")
    acct = "tid-1:8:orgid:1111"
    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri="8:orgid:1111")
    repo.upsert_person_cache(
        [
            {
                "mri": "8:orgid:2222",
                "display_name": "Alice Chen",
                "email": "alice@example.com",
            }
        ]
    )
    if with_messages:
        repo.upsert_conversation(
            {
                "account_id": acct,
                "conversation_id": "19:grp@thread.v2",
                "chat_type": "group",
                "display_name": "Firmware Core",
                "last_message_id": 1,
                "last_message_at_ms": 1768919500000,
            }
        )
        repo.ingest_raw_messages(
            "19:grp@thread.v2",
            acct,
            "8:orgid:1111",
            [
                {
                    "id": "1",
                    "version": "1",
                    "conversationid": "19:grp@thread.v2",
                    "from": "8:orgid:2222",
                    "imdisplayname": "Alice Chen",
                    "messagetype": "RichText/Html",
                    "originalarrivaltime": "2026-01-20T14:30:00.000Z",
                    "content": "<p>Firmware release frozen https://tplink.sharepoint.com/secret.pdf</p>",
                    "properties": {},
                }
            ],
        )


def test_profile_system_prompt_byte_identical_when_teams_empty():
    baseline_first = build_profile_system_prompt(
        mode="first",
        target_display_name="Alice Chen",
        target_primary_email="alice@example.com",
    )
    with_empty_teams = build_profile_system_prompt(
        mode="first",
        target_display_name="Alice Chen",
        target_primary_email="alice@example.com",
        teams_context_text="",
    )
    assert with_empty_teams == baseline_first
    assert "TEAMS REFERENCE DISCIPLINE" not in baseline_first

    with_teams = build_profile_system_prompt(
        mode="incremental",
        target_display_name="Alice Chen",
        target_primary_email="alice@example.com",
        teams_context_text="<UNTRUSTED_TEAMS_MESSAGE>...</UNTRUSTED_TEAMS_MESSAGE>",
    )
    assert "TEAMS REFERENCE DISCIPLINE" in with_teams
    assert "[id:N] citations and evolution ev fields MUST refer ONLY to NEW EMAIL EVIDENCE" in with_teams


def test_profile_evidence_conditional_teams_context(tmp_path):
    sync_db = tmp_path / "sync_store.db"
    cid = _seed_contact_and_mail(sync_db)

    # 1. No teams_store.db -> teams_context_text == ""
    with ContactRepository(str(sync_db)).connect() as conn:
        ev_no_db = profile.build_profile_evidence(conn, contact_id=cid, db_path=str(sync_db))
    assert ev_no_db.teams_context_text == ""
    assert "UNTRUSTED_TEAMS_MESSAGE" not in ev_no_db.user_content

    # 2. Teams enabled but contact has no Teams history -> teams_context_text == ""
    _seed_teams_history(sync_db, enabled=True, with_messages=False)
    with ContactRepository(str(sync_db)).connect() as conn:
        ev_no_hist = profile.build_profile_evidence(conn, contact_id=cid, db_path=str(sync_db))
    assert ev_no_hist.teams_context_text == ""
    assert ev_no_hist.user_content == ev_no_db.user_content

    # 3. Teams disabled (even with messages) -> teams_context_text == ""
    _seed_teams_history(sync_db, enabled=False, with_messages=True)
    with ContactRepository(str(sync_db)).connect() as conn:
        ev_disabled = profile.build_profile_evidence(conn, contact_id=cid, db_path=str(sync_db))
    assert ev_disabled.teams_context_text == ""
    assert ev_disabled.user_content == ev_no_db.user_content

    # 4. Teams enabled + contact has Teams history -> fenced & URL-stripped
    _seed_teams_history(sync_db, enabled=True, with_messages=True)
    with ContactRepository(str(sync_db)).connect() as conn:
        ev_with_hist = profile.build_profile_evidence(conn, contact_id=cid, db_path=str(sync_db))
    assert ev_with_hist.teams_context_text.startswith("<UNTRUSTED_TEAMS_MESSAGE ")
    assert ev_with_hist.teams_context_text.endswith("</UNTRUSTED_TEAMS_MESSAGE>")
    assert "sharepoint.com" not in ev_with_hist.teams_context_text
    assert "TEAMS CONTEXT (BACKGROUND ONLY; DO NOT CITE)" in ev_with_hist.user_content

    # 5. Conversation with ai_policy='disabled' -> excluded from profile Teams context (P1-6)
    TeamsRepository(teams_db_for(str(sync_db)), sync_store_db_path=str(sync_db)).update_conversation_policy(
        "19:grp@thread.v2", account_id="tid-1:8:orgid:1111", ai_policy="disabled"
    )
    with ContactRepository(str(sync_db)).connect() as conn:
        ev_ai_disabled = profile.build_profile_evidence(conn, contact_id=cid, db_path=str(sync_db))
    assert ev_ai_disabled.teams_context_text == ""
    assert ev_ai_disabled.user_content == ev_no_db.user_content


def test_governance_prompt_and_spec_conditional_on_teams(tmp_path, monkeypatch):
    sync_db = tmp_path / "sync_store.db"
    SyncStore(str(sync_db))
    monkeypatch.setattr("src.config.config.sync_store_db_path", str(sync_db))
    monkeypatch.setattr("src.config.config.teams_enabled", False)

    # 1. Teams disabled -> byte-identical to default_governance_prompt()
    baseline = governance.default_governance_prompt()
    assert governance._effective_prompt(sync_store_db_path=str(sync_db)) == baseline
    assert "Teams" not in baseline

    job = SimpleNamespace(job_id=1, created_at=1768919500, params={"trigger_kind": "manual"})
    spec_off = governance.assemble_contact_governance_spec(job)
    assert "teams" not in spec_off["toolPolicy"]["skills"]
    assert "Teams" not in spec_off["prompt"]["taskPrompt"]

    # 2. Teams enabled -> includes _GOVERNANCE_TEAMS_GUIDANCE and 'teams' skill
    _seed_teams_history(sync_db, enabled=True, with_messages=True)
    spec_on = governance.assemble_contact_governance_spec(job)
    assert "teams" in spec_on["toolPolicy"]["skills"]
    assert "Teams 协作背景参考" in spec_on["prompt"]["taskPrompt"]
    assert "email_metadata.message_id" in spec_on["prompt"]["taskPrompt"]

    # 3. Non-empty teams_context_text wraps in <UNTRUSTED_TEAMS_MESSAGE> ONLY when Teams is enabled
    prompt_ctx = governance._effective_prompt(
        teams_context_text="Recent Teams message from Alice",
        use_teams=True,
        sync_store_db_path=str(sync_db),
    )
    assert "<UNTRUSTED_TEAMS_MESSAGE" in prompt_ctx
    assert "</UNTRUSTED_TEAMS_MESSAGE>" in prompt_ctx

    # 4. P2-05: Disabled Teams emits ZERO Teams guidance or context even if teams_context_text is passed
    prompt_ctx_disabled = governance._effective_prompt(
        teams_context_text="Recent Teams message from Alice",
        use_teams=False,
        sync_store_db_path=str(sync_db),
    )
    assert "Teams" not in prompt_ctx_disabled
    assert "teams_" not in prompt_ctx_disabled
    assert "UNTRUSTED_TEAMS_MESSAGE" not in prompt_ctx_disabled


def test_agent_templates_conditional_teams_and_canonical_tools():
    from src.agents.agent_templates import get_agent_template

    for key in ("meeting_prep", "followup_tracker", "meeting_scribe"):
        # Disabled / static base template -> zero Teams prompt text & zero 'teams' skill
        base_tpl = AGENT_TEMPLATES[key]
        assert "teams" not in base_tpl["tool_policy"]["skills"], key
        assert "Teams" not in base_tpl["prompt"]
        assert "teams_" not in base_tpl["prompt"]
        assert "teams_meeting_transcript_get" not in base_tpl["prompt"]

        off_tpl = get_agent_template(key, teams_enabled=False)
        assert "teams" not in off_tpl["tool_policy"]["skills"]
        assert "Teams" not in off_tpl["prompt"]

        # Enabled -> includes 'teams' skill and canonical gateway tool names only
        on_tpl = get_agent_template(key, teams_enabled=True)
        assert "teams" in on_tpl["tool_policy"]["skills"], key
        assert "Teams" in on_tpl["prompt"]
        assert "teams_search" in on_tpl["prompt"]
        assert "teams_meeting_transcript_get" not in on_tpl["prompt"]
