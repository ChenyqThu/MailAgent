"""Tests for M6 `/api/teams/*` cross-domain linkage endpoints and services."""

from __future__ import annotations

import os
import sqlite3
import tempfile
from pathlib import Path
from typing import Any, Iterator

import pytest

# Must precede `src.api.*` imports
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-m6-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_contact_projection,
    get_teams_meeting_linker,
    get_teams_repo,
)
from src.library.db import resolve_library_db_path, resolve_library_root  # noqa: E402
from src.library.service import LibraryService  # noqa: E402
from src.mail.sync_store import SyncStore  # noqa: E402
from src.teams.contacts_projection import TeamsContactProjection  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.meetings import TeamsMeetingLinker  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
ALICE_MRI = "8:orgid:22222222-2222-2222-2222-222222222222"
BOB_MRI = "8:orgid:33333333-3333-3333-3333-333333333333"
DM_CONV = "19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces"
GROUP_CONV = "19:group-m6@thread.v2"
MEETING_CONV = "19:meeting_m6@thread.v2"
ICAL_UID = "040000008200E00074C5B7101A82E00800000000M6TESTUID"


class _StubConfig:
    def __init__(self, sync_store_db_path: str, *, teams_enabled: bool = True) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeM6Bridge:
    def __init__(self) -> None:
        self.media_calls: list[dict[str, Any]] = []
        self.sharepoint_calls: list[dict[str, Any]] = []
        self.ensure_calls: list[str] = []

    async def fetch_media(self, url: str, *, auth_mode: str = "skypetoken", priority: str = "p0") -> tuple[bytes, str]:
        self.media_calls.append({"url": url, "auth_mode": auth_mode, "priority": priority})
        return b"\x89PNG\r\n\x1a\nfake-image-bytes", "image/png"

    async def download_sharepoint_file(self, **kwargs: Any) -> tuple[bytes, str]:
        self.sharepoint_calls.append(kwargs)
        return b"Teams Q4 architecture specification", "text/plain"

    async def ensure_one_on_one(self, conversation_id: str) -> dict[str, Any]:
        self.ensure_calls.append(conversation_id)
        return {"conversationId": conversation_id, "created": True}


def _seed_sync_store(sync_db_path: Path) -> None:
    conn = sqlite3.connect(str(sync_db_path))
    try:
        conn.execute(
            """
            INSERT INTO contact (
                id, display_name, organization, department,
                role_title, identity_locks_json, created_at, updated_at
            ) VALUES (
                1, 'Alice Chen', 'Contoso', 'Platform',
                'Staff Engineer', '{}', 1000, 1000
            )
            """
        )
        conn.execute(
            """
            INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at)
            VALUES (1, 'alice@example.com', 1, 1000)
            """
        )
        conn.execute(
            """
            INSERT INTO contact (
                id, display_name, organization, department,
                role_title, identity_locks_json, created_at, updated_at
            ) VALUES (
                2, 'Bob Wu', 'Contoso', 'Product',
                'PM', '{}', 1000, 1000
            )
            """
        )
        conn.execute(
            """
            INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at)
            VALUES (2, 'bob@example.com', 1, 1000)
            """
        )
        conn.execute(
            """
            INSERT INTO calendar_event (
                ical_uid, sequence, calendar_name, summary, organizer,
                dtstart_utc, dtend_utc, is_all_day, source, last_synced_at,
                created_at, updated_at
            ) VALUES (
                ?, 0, 'Work', 'M6 Architecture Sync', 'alice@example.com',
                1768914000.0, 1768917600.0, 0, 'caldav', 1000.0,
                1000.0, 1000.0
            )
            """,
            (ICAL_UID,),
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture()
def m6_env(tmp_path: Path) -> Iterator[tuple[Any, ...]]:
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    sync_db_path = data_dir / "sync_store.db"
    SyncStore(str(sync_db_path))
    _seed_sync_store(sync_db_path)

    teams_db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(teams_db, sync_store_db_path=str(sync_db_path))
    projection = TeamsContactProjection(repo, sync_store_db_path=str(sync_db_path))
    linker = TeamsMeetingLinker(repo, sync_store_db_path=str(sync_db_path))

    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        email="me@example.com",
        display_name="Me",
        auth_state="ok",
    )
    repo.set_sync_state("teams.enabled", "true")

    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": DM_CONV,
            "chat_type": "oneOnOne",
            "display_name": "Alice Chen",
            "sync_policy_effective": "full",
            "member_count": 2,
        },
        now_ms=2000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": GROUP_CONV,
            "chat_type": "group",
            "display_name": "Core Platform Squad",
            "sync_policy_effective": "full",
            "member_count": 4,
        },
        now_ms=1500,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": MEETING_CONV,
            "chat_type": "meeting",
            "display_name": "M6 Architecture Sync",
            "sync_policy_effective": "full",
            "member_count": 3,
        },
        now_ms=3000,
    )

    repo.upsert_person_cache(
        [
            {
                "mri": ALICE_MRI,
                "display_name": "Alice Chen",
                "email": "alice@example.com",
                "job_title": "Staff Engineer",
                "department": "Platform",
                "company_name": "Contoso",
                "is_external": False,
            },
            {
                "mri": BOB_MRI,
                "display_name": "Bob Wu",
                "email": "bob@example.com",
                "job_title": "PM",
                "department": "Product",
                "company_name": "Contoso",
                "is_external": False,
            },
        ],
        now_ms=1000,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        GROUP_CONV,
        [
            {"mri": SELF_MRI, "display_name": "Me", "email": "me@example.com"},
            {"mri": ALICE_MRI, "display_name": "Alice Chen", "email": "alice@example.com"},
        ],
        now_ms=1000,
    )

    repo.ingest_raw_messages(
        DM_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "1001",
                "version": "1001",
                "originalarrivaltime": "2026-06-01T10:00:00.000Z",
                "from": ALICE_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "content": (
                    '<p>Check this diagram '
                    '<img src="https://us-api.asm.skype.com/v1/objects/obj-m6-1/views/imgpsh_fullsize_anim" '
                    'itemtype="http://schema.skype.com/AMSImage" /></p>'
                ),
                "properties": {},
            }
        ],
    )
    repo.ingest_raw_messages(
        GROUP_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "2001",
                "version": "2001",
                "originalarrivaltime": "2026-06-01T11:00:00.000Z",
                "from": ALICE_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "content": "<p>Architecture spec ready</p>",
                "properties": {},
            }
        ],
    )

    linker.link_manual(ICAL_UID, MEETING_CONV, now_ms=2500)
    tr = repo.upsert_transcript(
        account_id=ACCOUNT_ID,
        thread_id=MEETING_CONV,
        recording_start_ms=1768914000000,
        recording_end_ms=1768917600000,
        meeting_title="M6 Architecture Sync",
        source="working_set_files",
        speakers=["Alice Chen", "Me"],
        entries=[
            {
                "ordinal": 0,
                "start_offset_ms": 1000,
                "end_offset_ms": 4000,
                "speaker_name": "Alice Chen",
                "text": "Let's finalize the M6 contracts.",
            }
        ],
        now_ms=3000,
    )

    # Initialize library.db for save-to-library
    LibraryService(
        resolve_library_db_path(str(sync_db_path)),
        resolve_library_root(str(sync_db_path)),
        str(sync_db_path),
    )

    bridge = _FakeM6Bridge()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=True)

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge
    app.dependency_overrides[get_teams_contact_projection] = lambda: projection
    app.dependency_overrides[get_teams_meeting_linker] = lambda: linker

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, bridge, cfg, int(tr["id"])

    for dep in (
        get_settings,
        get_teams_repo,
        get_teams_bridge_client,
        get_teams_contact_projection,
        get_teams_meeting_linker,
    ):
        app.dependency_overrides.pop(dep, None)


def test_m6_endpoints_require_auth(m6_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _, _ = m6_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    for method, path in [
        ("GET", "/api/teams/contacts/1/activity"),
        ("POST", "/api/teams/attachments/1/save-to-library"),
        ("GET", "/api/teams/library-ref?sourceRef=msteams:attachment:1"),
        ("GET", f"/api/teams/conversations/{MEETING_CONV}/meeting-context"),
        ("POST", "/api/teams/conversations/ensure-one-on-one"),
    ]:
        resp = client.request(method, path)
        assert resp.status_code in (401, 403), f"{method} {path} must require auth"


def test_contact_activity_endpoint(m6_env) -> None:
    client, _, _, _, _ = m6_env

    resp = client.get("/api/teams/contacts/1/activity")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["contactId"] == 1
    assert data["emails"] == ["alice@example.com"]
    assert data["primaryMri"] == ALICE_MRI
    assert data["totalMessageCount"] == 2
    assert data["lastMessageAtMs"] is not None
    assert data["oneOnOneConversationId"] == DM_CONV
    conv_ids = {c["conversationId"] for c in data["conversations"]}
    assert conv_ids == {DM_CONV, GROUP_CONV}
    # Ensure no raw MRI leaked in human displayName
    for c in data["conversations"]:
        assert not c["displayName"].startswith(("8:", "19:", "48:"))

    # Unknown contact returns empty cleanly without error
    resp_missing = client.get("/api/teams/contacts/9999/activity")
    assert resp_missing.status_code == 200
    missing_data = resp_missing.json()["data"]
    assert missing_data["emails"] == []
    assert missing_data["conversations"] == []
    assert missing_data["oneOnOneConversationId"] is None


def test_save_attachment_to_library_and_provenance(m6_env) -> None:
    client, repo, bridge, cfg, transcript_id = m6_env

    # Look up attachment id from DM_CONV message
    msgs = repo.list_messages(DM_CONV, limit=10)["items"]
    att_id = int(msgs[0]["attachments"][0]["id"])

    # Save attachment to library (first call downloads via bridge)
    resp1 = client.post(f"/api/teams/attachments/{att_id}/save-to-library")
    assert resp1.status_code == 200
    d1 = resp1.json()["data"]
    assert d1["fileId"] > 0
    assert d1["virtualPath"].startswith("my-docs/teams-files/")
    assert d1["alreadyArchived"] is False
    assert len(bridge.media_calls) == 1

    # Second call is idempotent (alreadyArchived=True, zero extra bridge fetch)
    resp2 = client.post(f"/api/teams/attachments/{att_id}/save-to-library")
    assert resp2.status_code == 200
    d2 = resp2.json()["data"]
    assert d2["fileId"] == d1["fileId"]
    assert d2["alreadyArchived"] is True
    assert len(bridge.media_calls) == 1

    # Resolve attachment provenance
    ref_resp = client.get(
        "/api/teams/library-ref",
        params={"sourceRef": f"msteams:attachment:{att_id}"},
    )
    assert ref_resp.status_code == 200
    prov = ref_resp.json()["data"]["provenance"]
    assert prov is not None
    assert prov["kind"] == "attachment"
    assert prov["conversationId"] == DM_CONV
    assert prov["conversationTitle"] == "Alice Chen"
    assert prov["chatType"] == "oneOnOne"
    assert prov["messageId"] == 1001
    assert prov["attachmentId"] == att_id

    # Resolve transcript provenance
    tr_ref_resp = client.get(
        "/api/teams/library-ref",
        params={"sourceRef": f"msteams:transcript:{transcript_id}"},
    )
    assert tr_ref_resp.status_code == 200
    tr_prov = tr_ref_resp.json()["data"]["provenance"]
    assert tr_prov is not None
    assert tr_prov["kind"] == "transcript"
    assert tr_prov["conversationId"] == MEETING_CONV
    assert tr_prov["conversationTitle"] == "M6 Architecture Sync"
    assert tr_prov["transcriptId"] == transcript_id

    # Unknown sourceRef returns provenance: null
    none_resp = client.get(
        "/api/teams/library-ref",
        params={"sourceRef": "msteams:attachment:999999"},
    )
    assert none_resp.status_code == 200
    assert none_resp.json()["data"]["provenance"] is None

    # Zero outbound network when disabled (uncached attachment)
    repo.set_sync_state("teams.enabled", "false")
    cfg.teams_enabled = False
    repo.ingest_raw_messages(
        GROUP_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "2002",
                "version": "2002",
                "originalarrivaltime": "2026-06-01T11:05:00.000Z",
                "from": ALICE_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "content": (
                    '<p><img src="https://us-api.asm.skype.com/v1/objects/obj-disabled/views/img" '
                    'itemtype="http://schema.skype.com/AMSImage" /></p>'
                ),
                "properties": {},
            }
        ],
    )
    msgs_group = repo.list_messages(GROUP_CONV, limit=10)["items"]
    uncached_att_id = int(msgs_group[-1]["attachments"][0]["id"])
    r_dis = client.post(f"/api/teams/attachments/{uncached_att_id}/save-to-library")
    assert r_dis.status_code == 409
    assert r_dis.json()["error"]["code"] == "E_DISABLED"
    assert len(bridge.media_calls) == 1


def test_meeting_context_endpoint(m6_env) -> None:
    client, _, _, _, transcript_id = m6_env

    resp = client.get(f"/api/teams/conversations/{MEETING_CONV}/meeting-context")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["transcriptsCount"] == 1
    assert data["latestTranscriptId"] == transcript_id
    ev = data["linkedEvent"]
    assert ev is not None
    assert ev["icalUid"] == ICAL_UID
    assert ev["eventId"] >= 1
    assert ev["summary"] == "M6 Architecture Sync"
    assert ev["organizer"] == "alice@example.com"
    assert ev["dtstart"] is not None and ev["dtstart"].endswith("Z")
    assert ev["dtend"] is not None and ev["dtend"].endswith("Z")

    # Unlinked conversation returns null linkedEvent and 0 transcripts
    resp_other = client.get(f"/api/teams/conversations/{GROUP_CONV}/meeting-context")
    assert resp_other.status_code == 200
    other = resp_other.json()["data"]
    assert other["linkedEvent"] is None
    assert other["transcriptsCount"] == 0
    assert other["latestTranscriptId"] is None


def test_ensure_one_on_one_endpoint(m6_env) -> None:
    client, _, bridge, _, _ = m6_env

    # Existing 1:1 returns without calling bridge
    r_existing = client.post(
        "/api/teams/conversations/ensure-one-on-one",
        json={"contactId": 1},
    )
    assert r_existing.status_code == 200
    assert r_existing.json()["data"]["conversationId"] == DM_CONV
    assert r_existing.json()["data"]["created"] is False
    assert len(bridge.ensure_calls) == 0

    # New 1:1 for Bob (contactId=2) calls bridge.ensure_one_on_one and upserts conversation
    r_new = client.post(
        "/api/teams/conversations/ensure-one-on-one",
        json={"contactId": 2, "displayName": "Bob Wu"},
    )
    assert r_new.status_code == 200
    new_data = r_new.json()["data"]
    expected_bob_conv = (
        "19:11111111-1111-1111-1111-111111111111_33333333-3333-3333-3333-333333333333@unq.gbl.spaces"
    )
    assert new_data["conversationId"] == expected_bob_conv
    assert new_data["created"] is True
    assert bridge.ensure_calls == [expected_bob_conv]


def test_approve_proposal_surfaces_floor4_cross_conversation_warning(m6_env) -> None:
    client, _, _, cfg, _ = m6_env
    from src.teams.db import teams_db_for
    from src.teams.outbound import TeamsOutboundStore

    store = TeamsOutboundStore(teams_db_for(cfg.sync_store_db_path))
    cross_prop = store.enqueue_agent_proposal(
        ACCOUNT_ID,
        GROUP_CONV,
        "Sharing summary from our DM",
        read_sources=[DM_CONV],
    )
    r_cross = client.post(
        f"/api/teams/proposals/{cross_prop['outbound_id']}/approve",
        json={"audienceConfirmed": True, "delaySeconds": 10},
    )
    assert r_cross.status_code == 200
    cross_data = r_cross.json()["data"]
    assert cross_data["outboundId"] == cross_prop["outbound_id"]
    assert cross_data["status"] == "queued"
    assert cross_data["crossConversationWarning"] is True
    assert cross_data["readSources"] == [DM_CONV]
    assert "cross_conversation_warning" in cross_data["warnings"]

    same_prop = store.enqueue_agent_proposal(
        ACCOUNT_ID,
        GROUP_CONV,
        "Following up in the same channel",
        read_sources=[GROUP_CONV],
    )
    r_same = client.post(
        f"/api/teams/proposals/{same_prop['outbound_id']}/approve",
        json={"audienceConfirmed": True, "delaySeconds": 10},
    )
    assert r_same.status_code == 200
    same_data = r_same.json()["data"]
    assert same_data["crossConversationWarning"] is False
    assert same_data["readSources"] == [GROUP_CONV]
    assert same_data["warnings"] == []
