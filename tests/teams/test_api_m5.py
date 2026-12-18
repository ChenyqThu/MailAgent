"""Tests for M5 `/api/teams/*` staged attachments, channel follow, and contact density APIs."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sqlite3
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Iterator

import pytest

# Must precede `src.api.*` imports
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-m5-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_repository, get_settings  # noqa: E402
from src.api.routers import teams as teams_router  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    MAX_TEAMS_ATTACHMENT_BYTES,
    get_teams_bridge_client,
    get_teams_contact_projection,
    get_teams_outbound_store,
    get_teams_repo,
)
from src.mail.sync_store import SyncStore  # noqa: E402
from src.services.compose_staging import (  # noqa: E402
    read_staged,
    stage_attachment,
    staging_root,
    sweep_stale,
)
from src.teams.bridge_client import TeamsBridgeError  # noqa: E402
from src.teams.contacts_projection import TeamsContactProjection  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.outbound import TeamsOutboundStore  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402
from src.teams.send_guard import hash_teams_outbound, sign_teams_approval_token  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
ALICE_MRI = "8:orgid:22222222-2222-2222-2222-222222222222"
BOB_MRI = "8:orgid:33333333-3333-3333-3333-333333333333"
DM_CONV = "19:dm1@unq.gbl.spaces"
CHANNEL_CONV = "19:chan1@thread.tacv2"
SECRET = "m5-api-test-secret-0123456789abcdef"


class _StubConfig:
    def __init__(self, sync_store_db_path: str, *, teams_enabled: bool = True) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeM5Bridge:
    def __init__(self) -> None:
        self.uploads: list[dict[str, Any]] = []
        self.sends: list[dict[str, Any]] = []
        self.csa_payload: dict[str, Any] = {
            "teams": [
                {
                    "id": "team-eng",
                    "displayName": "Engineering",
                    "channels": [
                        {
                            "id": CHANNEL_CONV,
                            "displayName": "Backend Architecture",
                            "topic": "Core systems",
                            "isFavorite": False,
                        },
                        {
                            "id": "19:chan2@thread.tacv2",
                            "displayName": "Incidents",
                            "topic": "Prod alerts",
                            "isFavorite": True,
                        },
                    ],
                }
            ]
        }

    async def get_csa_teams(self) -> dict[str, Any]:
        return self.csa_payload

    inline_upload_works = True

    async def upload_inline_image(
        self, conversation_id: str, file_path: str, **_identity: Any
    ) -> dict[str, Any]:
        if not self.inline_upload_works:
            raise TeamsBridgeError("FORBIDDEN", "media store refused the upload")
        return {"objectId": f"obj-{Path(file_path).name}"}

    async def upload_chat_file(
        self,
        conversation_id: str,
        file_path: str,
        file_name: str | None = None,
    ) -> dict[str, Any]:
        self.uploads.append(
            {
                "conversationId": conversation_id,
                "filePath": file_path,
                "fileName": file_name,
            }
        )
        return {
            "files": [
                {
                    "id": f"sp-file-{len(self.uploads)}",
                    "name": file_name or Path(file_path).name,
                    "objectUrl": f"https://contoso.sharepoint.com/personal/{file_name}",
                }
            ]
        }

    async def send_message(self, conversation_id: str, **kwargs: Any) -> dict[str, Any]:
        self.sends.append({"conversationId": conversation_id, **kwargs})
        return {
            "serverMessageId": 99000 + len(self.sends),
            "clientMessageId": kwargs.get("client_message_id"),
            "originalArrivalTime": "2026-06-01T12:00:00.000Z",
        }


def _seed_contacts(sync_db_path: Path) -> None:
    conn = sqlite3.connect(str(sync_db_path))
    try:
        conn.execute(
            """
            INSERT INTO contact (
                id, display_name, organization, department,
                role_title, identity_locks_json, created_at, updated_at
            ) VALUES (
                1, 'Alice Chen', NULL, NULL,
                'Staff Software Engineer', '{}', 1000, 1000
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
                2, 'Bob Wu', 'ExistingOrg', NULL,
                NULL, '{"department": true}', 1000, 1000
            )
            """
        )
        conn.execute(
            """
            INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at)
            VALUES (2, 'bob@example.com', 1, 1000)
            """
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture()
def m5_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[Any, ...]]:
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    sync_db_path = data_dir / "sync_store.db"
    SyncStore(str(sync_db_path))
    _seed_contacts(sync_db_path)

    teams_db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(teams_db)
    store = TeamsOutboundStore(teams_db)
    projection = TeamsContactProjection(repo, sync_store_db_path=str(sync_db_path))

    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        email="me@example.com",
        display_name="Me",
        auth_state="ok",
    )
    fresh_now = int(time.time() * 1000)
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": DM_CONV,
            "chat_type": "oneOnOne",
            "display_name": "Alice Chen",
            "sync_policy_effective": "full",
            "member_count": 2,
        },
        now_ms=fresh_now,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        DM_CONV,
        [
            {"mri": SELF_MRI, "display_name": "Me", "email": "me@example.com"},
            {"mri": ALICE_MRI, "display_name": "Alice Chen", "email": "alice@example.com"},
        ],
        now_ms=fresh_now,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CHANNEL_CONV,
            "chat_type": "channel",
            "display_name": "Backend Architecture",
            "team_id": "team-eng",
            "team_name": "Engineering",
            "topic": "Core systems",
            "sync_policy_effective": "mentions_only",
            "member_count": 5,
        },
        now_ms=1000,
    )
    repo.upsert_person_cache(
        [
            {
                "mri": ALICE_MRI,
                "display_name": "Alice Chen",
                "email": "alice@example.com",
                "job_title": "Staff Software Engineer",
                "department": "Platform",
                "company_name": "Contoso",
                "is_external": False,
            },
            {
                "mri": BOB_MRI,
                "display_name": "Bob Wu",
                "email": "bob@example.com",
                "job_title": "Product Director",
                "department": "Product",
                "company_name": "OtherOrg",
                "is_external": True,
            },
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
                "content": "<p>Morning check-in</p>",
                "properties": {},
            },
            {
                "id": "1002",
                "version": "1002",
                "originalarrivaltime": "2026-06-01T10:05:00.000Z",
                "from": ALICE_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "content": "<p>PR is ready</p>",
                "properties": {},
            },
        ],
    )
    repo.ingest_raw_messages(
        CHANNEL_CONV,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "2001",
                "version": "2001",
                "originalarrivaltime": "2026-06-01T11:00:00.000Z",
                "from": BOB_MRI,
                "imdisplayname": "Bob Wu",
                "messagetype": "RichText/Html",
                "content": "<p>External partner sync</p>",
                "properties": {},
            }
        ],
    )

    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", SECRET)
    bridge = _FakeM5Bridge()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=True)

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_outbound_store] = lambda: store
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge
    app.dependency_overrides[get_teams_contact_projection] = lambda: projection

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, store, bridge, cfg, sync_db_path

    for dep in (
        get_settings,
        get_teams_repo,
        get_teams_outbound_store,
        get_teams_bridge_client,
        get_teams_contact_projection,
    ):
        app.dependency_overrides.pop(dep, None)


def test_m5_endpoints_require_auth(m5_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _, _, _ = m5_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    for method, path in [
        ("POST", "/api/teams/attachments/stage"),
        ("GET", "/api/teams/channels"),
        ("POST", f"/api/teams/channels/{CHANNEL_CONV}/follow"),
        ("GET", "/api/teams/contacts/density"),
        ("POST", "/api/teams/contacts/sync-suggestions"),
    ]:
        resp = client.request(method, path)
        assert resp.status_code in (401, 403), f"{method} {path} must require auth"


def test_stage_attachment_limits_and_staged_send_roundtrip(m5_env) -> None:
    client, _, _, bridge, cfg, _ = m5_env

    payload_bytes = b"hello teams attachment payload\n"
    expected_sha = hashlib.sha256(payload_bytes).hexdigest()

    # 1. Stage via JSON contentBase64 (sanitizes traversal filename)
    r_stage = client.post(
        "/api/teams/attachments/stage",
        json={
            "filename": "../../evil\\notes/report.txt",
            "contentBase64": base64.b64encode(payload_bytes).decode("ascii"),
        },
    )
    assert r_stage.status_code == 200
    staged = r_stage.json()["data"]
    stage_id = staged["stageId"]
    assert len(stage_id) == 32
    assert "/" not in staged["filename"] and "\\" not in staged["filename"]
    assert staged["size"] == len(payload_bytes)
    assert staged["sha256"] == expected_sha
    assert staged["mime"] == "text/plain"
    staged_file = staging_root(cfg) / stage_id / staged["filename"]
    assert staged_file.is_file()
    assert staged_file.resolve().is_relative_to(staging_root(cfg).resolve())
    assert read_staged(cfg, stage_id) is not None

    # 2. Enforce <= 15 MB cap (15MB + 1 fails with 413)
    oversized = b"x" * (MAX_TEAMS_ATTACHMENT_BYTES + 1)
    r_big = client.post(
        "/api/teams/attachments/stage",
        params={"filename": "huge.bin"},
        content=oversized,
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_big.status_code == 413

    # 3. Reject raw file path / traversal stageId on send (Floor #7)
    for bad_att in (
        {"filePath": "/etc/passwd"},
        {"path": "/etc/passwd"},
        {"stageId": "../etc/passwd"},
        {"stageId": "z" * 32},
    ):
        r_bad = client.post(
            f"/api/teams/conversations/{DM_CONV}/send",
            json={"bodyMarkdown": "Look", "attachments": [bad_att]},
        )
        assert r_bad.status_code == 422

    # Missing/non-existent 32-hex stageId rejected 400
    r_missing = client.post(
        f"/api/teams/conversations/{DM_CONV}/send",
        json={"bodyMarkdown": "Look", "attachments": [{"stageId": "0" * 32}]},
    )
    assert r_missing.status_code == 400
    assert r_missing.json()["error"]["code"] == "E_INVALID_ATTACHMENT_STAGE"

    # 4. Agent proposal keeps the staged file beyond the normal TTL, waiting for the owner
    r_prop_att = client.post(
        "/api/teams/proposals",
        json={
            "conversationId": DM_CONV,
            "bodyMarkdown": "Agent proposal with file",
            "attachments": [{"stageId": stage_id, "sha256": expected_sha}],
        },
    )
    assert r_prop_att.status_code == 200
    assert r_prop_att.json()["data"]["attachments"][0]["filename"] == staged["filename"]
    assert sweep_stale(cfg, ttl_seconds=0) == 0
    assert read_staged(cfg, stage_id) is not None

    # 5. Valid user send with staged attachment uploads via compose_staging & discards after sent
    r_send = client.post(
        f"/api/teams/conversations/{DM_CONV}/send",
        json={
            "bodyMarkdown": "Please review attached report.",
            "attachments": [{"stageId": stage_id}],
            "delaySeconds": 0,
        },
    )
    assert r_send.status_code == 200
    sent_dto = r_send.json()["data"]
    assert sent_dto["status"] == "sent"
    assert len(sent_dto["attachments"]) == 1
    assert sent_dto["attachments"][0]["stageId"] == stage_id
    assert sent_dto["attachments"][0]["sha256"] == expected_sha
    assert len(bridge.uploads) == 1
    assert Path(bridge.uploads[0]["filePath"]).is_relative_to(staging_root(cfg))
    assert len(bridge.sends) == 1
    assert bridge.sends[0]["files"][0]["id"] == "sp-file-1"
    # Staging directory consumed and cleaned up after send
    assert read_staged(cfg, stage_id) is None

    # 6. Raw octet-stream stage + user send-approved with {stageId} only resolves sha256 & sends
    raw_bytes2 = b"approved attachment bytes"
    sha2 = hashlib.sha256(raw_bytes2).hexdigest()
    r_raw_stage = client.post(
        "/api/teams/attachments/stage",
        params={"filename": "spec.pdf"},
        content=raw_bytes2,
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_raw_stage.status_code == 200
    stage_id2 = r_raw_stage.json()["data"]["stageId"]

    exp_ms = int(time.time() * 1000) + 60_000
    idem = "m5-user-att-send-1"
    chash = hash_teams_outbound(
        DM_CONV,
        None,
        None,
        "User send-approved with staged file",
        [],
        [{"stageId": stage_id2, "sha256": sha2}],
    )
    tok = sign_teams_approval_token(SECRET, chash, idem, exp_ms)

    # User origin with stageId ONLY succeeds and consumes staging
    r_user_ok = client.post(
        "/api/teams/send-approved",
        json={
            "conversationId": DM_CONV,
            "bodyMarkdown": "User send-approved with staged file",
            "attachments": [{"stageId": stage_id2}],
            "origin": "user",
            "contentHash": chash,
            "idempotencyKey": idem,
            "approvalToken": tok,
            "expiresAt": exp_ms,
            "delaySeconds": 0,
        },
    )
    assert r_user_ok.status_code == 200
    assert r_user_ok.json()["data"]["sent"] is True
    assert r_user_ok.json()["data"]["attachments"][0]["stageId"] == stage_id2
    assert read_staged(cfg, stage_id2) is None


def test_channels_list_sync_and_follow(m5_env) -> None:
    client, _, _, _, _, _ = m5_env

    # 1. Local list shows existing channel
    r_list = client.get("/api/teams/channels")
    assert r_list.status_code == 200
    d_list = r_list.json()["data"]
    assert d_list["syncedRemote"] is False
    assert d_list["total"] == 1
    assert d_list["items"][0]["conversationId"] == CHANNEL_CONV
    assert d_list["items"][0]["followed"] is False
    assert d_list["items"][0]["syncPolicyEffective"] == "mentions_only"

    # 2. Remote CSA sync discovers additional channel
    r_sync = client.get("/api/teams/channels", params={"sync_remote": "true"})
    assert r_sync.status_code == 200
    d_sync = r_sync.json()["data"]
    assert d_sync["syncedRemote"] is True
    assert d_sync["bridgeStatus"] == "ok"
    assert d_sync["total"] == 2
    by_id = {c["conversationId"]: c for c in d_sync["items"]}
    assert by_id["19:chan2@thread.tacv2"]["followed"] is True
    assert by_id["19:chan2@thread.tacv2"]["teamName"] == "Engineering"

    # 3. Follow toggle updates sync_policy_user & sync_policy_effective
    r_follow = client.post(
        f"/api/teams/channels/{CHANNEL_CONV}/follow",
        json={"followed": True},
    )
    assert r_follow.status_code == 200
    assert r_follow.json()["data"]["followed"] is True
    assert r_follow.json()["data"]["syncPolicyUser"] == "full"
    assert r_follow.json()["data"]["syncPolicyEffective"] == "full"

    r_unfollow = client.post(
        f"/api/teams/channels/{CHANNEL_CONV}/follow",
        json={"followed": False},
    )
    assert r_unfollow.status_code == 200
    assert r_unfollow.json()["data"]["followed"] is False
    assert r_unfollow.json()["data"]["syncPolicyEffective"] == "mentions_only"

    # 4. Non-channel & missing channel error handling
    r_dm = client.post(
        f"/api/teams/channels/{DM_CONV}/follow",
        json={"followed": True},
    )
    assert r_dm.status_code == 400
    r_missing = client.post(
        "/api/teams/channels/19:unknown@thread.tacv2/follow",
        json={"followed": True},
    )
    assert r_missing.status_code == 404


def test_contacts_density_and_idempotent_suggestions(m5_env) -> None:
    client, _, _, _, _, sync_db_path = m5_env

    # 1. Interaction density counts messages & conversations per email
    r_dens = client.get("/api/teams/contacts/density")
    assert r_dens.status_code == 200
    items = r_dens.json()["data"]["items"]
    by_email = {x["email"]: x for x in items}
    assert by_email["alice@example.com"]["messageCount"] == 2
    assert by_email["alice@example.com"]["conversationCount"] == 1
    assert by_email["bob@example.com"]["messageCount"] == 1
    assert by_email["bob@example.com"]["isExternal"] is True

    # Filter by email
    r_alice = client.get("/api/teams/contacts/density", params={"email": "ALICE@example.com"})
    assert r_alice.status_code == 200
    assert len(r_alice.json()["data"]["items"]) == 1
    assert r_alice.json()["data"]["items"][0]["email"] == "alice@example.com"

    # 2. Sync contact suggestions -> inserts pending type='identity' respecting locks & curated values
    r_sync = client.post("/api/teams/contacts/sync-suggestions")
    assert r_sync.status_code == 200
    d_sync = r_sync.json()["data"]
    assert d_sync["scannedProfiles"] == 2
    assert d_sync["matchedContacts"] == 2
    assert d_sync["suggestionsCreated"] >= 4

    created_pairs = {(s["email"], s["field"]): s for s in d_sync["suggestions"]}
    assert ("alice@example.com", "department") in created_pairs
    assert ("alice@example.com", "organization") in created_pairs
    # Bob's department is locked and organization ('ExistingOrg') is already populated
    assert ("bob@example.com", "department") not in created_pairs
    assert ("bob@example.com", "organization") not in created_pairs
    assert ("bob@example.com", "role_title") in created_pairs
    assert all(s["type"] == "identity" and s["status"] == "pending" for s in d_sync["suggestions"])

    # Verify DB rows match contract and contact fields were not overwritten directly
    conn = sqlite3.connect(str(sync_db_path))
    conn.row_factory = sqlite3.Row
    try:
        bob_row = conn.execute("SELECT organization, department FROM contact WHERE id = 2").fetchone()
        assert bob_row["organization"] == "ExistingOrg"
        assert bob_row["department"] is None
        sugg_rows = conn.execute("SELECT type, status, payload_json FROM contact_suggestion").fetchall()
        assert len(sugg_rows) == d_sync["suggestionsCreated"]
        assert all(r["type"] == "identity" and r["status"] == "pending" for r in sugg_rows)
        assert any(json.loads(r["payload_json"]).get("source") == "msteams" for r in sugg_rows)
    finally:
        conn.close()

    # 3. Re-running sync-suggestions is idempotent (0 duplicates created)
    r_sync2 = client.post("/api/teams/contacts/sync-suggestions", json={})
    assert r_sync2.status_code == 200
    d_sync2 = r_sync2.json()["data"]
    assert d_sync2["suggestionsCreated"] == 0
    assert d_sync2["suggestionsSkipped"] >= 4


def test_unknown_roster_one_on_one_sends_without_audience_confirm(m5_env) -> None:
    """Unknown roster (roster_known=0) oneOnOne sends directly without audienceConfirmed."""
    client, repo, _, _, _, _ = m5_env
    unknown_dm = "19:unknown-dm@unq.gbl.spaces"
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": unknown_dm,
            "chat_type": "oneOnOne",
            "display_name": "Unknown Roster DM",
            "sync_policy_effective": "full",
            "member_count": 2,
        },
        now_ms=1500,
    )

    r_ok = client.post(
        f"/api/teams/conversations/{unknown_dm}/send",
        json={"bodyMarkdown": "hello without confirm"},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["data"]["status"] == "queued"


PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"0" * 32


def test_stage_existing_email_attachment_and_library_file(m5_env, tmp_path: Path, monkeypatch) -> None:
    client, _, _, _, cfg, _ = m5_env
    email_repo = SimpleNamespace(
        get_attachment_record=lambda aid: SimpleNamespace(filename="quote.pdf") if aid == 7 else None,
        get_attachment_bytes=lambda aid: b"pdf bytes",
    )
    library_file = tmp_path / "chart.png"
    library_file.write_bytes(PNG_BYTES)
    library = SimpleNamespace(
        stream_target=lambda fid: (str(library_file), "chart.png", "image/png", len(PNG_BYTES))
    )
    monkeypatch.setattr(teams_router, "_optional_library_service", lambda *a, **k: library)
    app.dependency_overrides[get_repository] = lambda: email_repo
    try:
        def stage(**body):
            return client.post("/api/teams/attachments/stage-existing", json=body)

        from_library = stage(libraryFileId=3).json()["data"]
        assert (from_library["filename"], from_library["mime"]) == ("chart.png", "image/png")
        assert read_staged(cfg, from_library["stageId"])[1] == PNG_BYTES

        from_email = stage(emailAttachmentId=7).json()["data"]
        assert from_email["filename"] == "quote.pdf"
        assert from_email["sha256"] == hashlib.sha256(b"pdf bytes").hexdigest()

        assert stage(emailAttachmentId=8).status_code == 404
        assert stage().status_code == 400
        assert stage(libraryFileId=3, emailAttachmentId=7).status_code == 400
    finally:
        app.dependency_overrides.pop(get_repository, None)


@pytest.mark.parametrize("inline_upload_works", [True, False])
def test_images_go_inline_and_other_types_stay_files(m5_env, inline_upload_works: bool) -> None:
    client, _, _, bridge, cfg, _ = m5_env
    bridge.inline_upload_works = inline_upload_works
    stage_ids = [
        stage_attachment(cfg, "shot.png", PNG_BYTES)["stage_id"],
        stage_attachment(cfg, "notes.txt", b"notes")["stage_id"],
    ]
    resp = client.post(
        f"/api/teams/conversations/{DM_CONV}/send",
        json={
            "bodyMarkdown": "",
            "attachments": [{"stageId": s} for s in stage_ids],
            "delaySeconds": 0,
        },
    )
    assert resp.json()["data"]["status"] == "sent"
    uploaded = [u["fileName"] for u in bridge.uploads]
    if inline_upload_works:
        assert uploaded == ["notes.txt"]
        assert bridge.sends[0]["inline_images"] == [{"objectId": "obj-shot.png"}]
    else:
        assert uploaded == ["shot.png", "notes.txt"]
        assert bridge.sends[0]["inline_images"] is None


def test_channel_accepts_images_but_not_files(m5_env) -> None:
    client, _, _, _, cfg, _ = m5_env

    def propose(name: str, content: bytes):
        staged = stage_attachment(cfg, name, content)
        return client.post(
            "/api/teams/proposals",
            json={
                "conversationId": CHANNEL_CONV,
                "bodyMarkdown": "See attached",
                "attachments": [{"stageId": staged["stage_id"]}],
            },
        )

    assert propose("shot.png", PNG_BYTES).status_code == 200
    rejected = propose("notes.txt", b"notes")
    assert rejected.status_code == 400
    assert rejected.json()["error"]["code"] == "E_CHANNEL_FILE_UNSUPPORTED"
