"""Tests for Teams attachment read (`POST /api/teams/attachments/{id}/read`), archived message DTO enrichment, and Library image multimodal read."""

from __future__ import annotations

import base64
import os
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
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-att-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.library import get_library_service  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_repo,
)
from src.library.db import resolve_library_db_path, resolve_library_root  # noqa: E402
from src.library.service import LibraryService  # noqa: E402
from src.mail.sync_store import SyncStore  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
ALICE_MRI = "8:orgid:22222222-2222-2222-2222-222222222222"
CONV_ENABLED = "19:att-read-enabled@thread.v2"
CONV_DISABLED = "19:att-read-disabled@thread.v2"

# Minimal valid 1x1 PNG
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)


class _StubConfig:
    def __init__(self, sync_store_db_path: str) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = True
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeAttBridge:
    def __init__(self) -> None:
        self.media_calls: list[str] = []
        self.sharepoint_calls: list[dict[str, Any]] = []

    async def fetch_media(self, url: str, *, auth_mode: str = "skypetoken", priority: str = "p0") -> tuple[bytes, str]:
        self.media_calls.append(url)
        return TINY_PNG, "image/png"

    async def download_sharepoint_file(self, **kwargs: Any) -> tuple[bytes, str]:
        self.sharepoint_calls.append(kwargs)
        long_text = ("Section 1: Teams Q4 Launch Checklist.\n" * 20).encode("utf-8")
        return long_text, "text/plain"


@pytest.fixture()
def att_read_env(tmp_path: Path) -> Iterator[tuple[TestClient, TeamsRepository, LibraryService]]:
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    sync_db_path = data_dir / "sync_store.db"
    SyncStore(str(sync_db_path))

    teams_db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(teams_db, sync_store_db_path=str(sync_db_path))
    lib_svc = LibraryService(
        resolve_library_db_path(str(sync_db_path)),
        resolve_library_root(str(sync_db_path)),
        str(sync_db_path),
    )
    bridge = _FakeAttBridge()
    cfg = _StubConfig(str(sync_db_path))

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
            "conversation_id": CONV_ENABLED,
            "chat_type": "group",
            "display_name": "Enabled Group",
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
            "member_count": 3,
        },
        now_ms=2000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_DISABLED,
            "chat_type": "group",
            "display_name": "Disabled Group",
            "sync_policy_effective": "full",
            "ai_policy": "disabled",
            "member_count": 3,
        },
        now_ms=1000,
    )

    repo.ingest_raw_messages(
        CONV_ENABLED,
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
                    '<p>Please see screenshot '
                    '<img src="https://us-api.asm.skype.com/v1/objects/obj-att-1/views/imgpsh_fullsize_anim" '
                    'itemtype="http://schema.skype.com/AMSImage" /> '
                    'and spec file.</p>'
                ),
                "properties": {
                    "files": (
                        '[{"id":"item-1","fileName":"launch-notes.txt","fileType":"txt",'
                        '"objectUrl":"https://contoso.sharepoint.com/sites/eng/launch-notes.txt",'
                        '"sharepointIds":{"siteId":"site-1","driveId":"drv-1"},"fileInfo":{"fileSize":512}}]'
                    )
                },
            }
        ],
    )
    repo.ingest_raw_messages(
        CONV_DISABLED,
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
                "content": (
                    '<p>Restricted '
                    '<img src="https://us-api.asm.skype.com/v1/objects/obj-disabled-1/views/imgpsh_fullsize_anim" '
                    'itemtype="http://schema.skype.com/AMSImage" /></p>'
                ),
                "properties": {},
            }
        ],
    )

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge
    app.dependency_overrides[get_library_service] = lambda: lib_svc
    try:
        with TestClient(app) as client:
            yield client, repo, lib_svc
    finally:
        app.dependency_overrides.clear()


def _att_id_by_conv_kind(repo: TeamsRepository, conv_id: str, kind: str) -> int:
    msgs = repo.list_messages(conv_id, account_id=ACCOUNT_ID)["items"]
    for m in msgs:
        for a in m.get("attachments") or []:
            if a.get("kind") == kind:
                return int(a["id"])
    raise AssertionError(f"no {kind} attachment in {conv_id}")


def test_read_teams_attachment_enforces_ai_policy_and_archives_text_paginated(att_read_env) -> None:
    client, repo, _lib_svc = att_read_env
    disabled_img_id = _att_id_by_conv_kind(repo, CONV_DISABLED, "image")
    file_att_id = _att_id_by_conv_kind(repo, CONV_ENABLED, "file")

    # 1. Blocked when conversation ai_policy == 'disabled'
    r_denied = client.post(f"/api/teams/attachments/{disabled_img_id}/read", json={})
    assert r_denied.status_code == 403
    assert r_denied.json()["error"]["code"] == "E_AI_POLICY_DISABLED"

    # 1b. Omitted localOnly defaults to True (fail-closed)
    r_default_local = client.post(
        f"/api/teams/attachments/{file_att_id}/read",
        json={"offset": 0, "maxChars": 200, "includeImage": False},
    )
    assert r_default_local.status_code == 403
    assert r_default_local.json()["error"]["code"] == "E_REMOTE_FETCH_FORBIDDEN"

    # 2. First page of text file archives into library + returns paginated text
    r_page1 = client.post(
        f"/api/teams/attachments/{file_att_id}/read",
        json={"offset": 0, "maxChars": 200, "includeImage": False, "localOnly": False},
    )
    assert r_page1.status_code == 200, r_page1.text
    d1 = r_page1.json()["data"]
    assert d1["attachmentId"] == file_att_id
    assert d1["conversationId"] == CONV_ENABLED
    assert d1["libraryFileId"] is not None
    assert str(d1["libraryPath"]).startswith("my-docs/teams-files/")
    assert d1["status"] == "extracted"
    assert d1["returnedChars"] == 200
    assert d1["truncated"] is True
    assert d1["nextOffset"] == 200
    assert "Teams Q4 Launch Checklist" in d1["text"]
    assert d1.get("imageBase64") is None

    # 3. Second page is already archived and continues from nextOffset
    r_page2 = client.post(
        f"/api/teams/attachments/{file_att_id}/read",
        json={"offset": 200, "maxChars": 5000, "includeImage": False},
    )
    assert r_page2.status_code == 200
    d2 = r_page2.json()["data"]
    assert d2["alreadyArchived"] is True
    assert d2["libraryFileId"] == d1["libraryFileId"]
    assert d2["offset"] == 200
    assert d2["truncated"] is False

    # 4. Listing conversation messages now enriches attachments with libraryFileId + libraryPath
    r_msgs = client.get(f"/api/teams/conversations/{CONV_ENABLED}/messages")
    assert r_msgs.status_code == 200
    msg_atts = r_msgs.json()["data"]["items"][0]["attachments"]
    file_dto = next(a for a in msg_atts if a["id"] == file_att_id)
    assert file_dto["libraryFileId"] == d1["libraryFileId"]
    assert file_dto["libraryPath"] == d1["libraryPath"]


def test_read_teams_image_attachment_multimodal_and_library_image_endpoint(att_read_env) -> None:
    client, repo, _lib_svc = att_read_env
    img_att_id = _att_id_by_conv_kind(repo, CONV_ENABLED, "image")
    file_att_id = _att_id_by_conv_kind(repo, CONV_ENABLED, "file")

    # 1. Requesting image with includeImage=True returns base64 + archives with .png extension
    r_img = client.post(
        f"/api/teams/attachments/{img_att_id}/read",
        json={"includeImage": True, "localOnly": False},
    )
    assert r_img.status_code == 200, r_img.text
    d = r_img.json()["data"]
    assert d["attachmentId"] == img_att_id
    assert d["libraryFileId"] is not None
    assert str(d["libraryPath"]).endswith(".png")
    assert d["imageMime"] == "image/png"
    assert base64.b64decode(d["imageBase64"]) == TINY_PNG

    # 2. Library /file/{id}/image returns the archived image cleanly
    r_lib_img = client.get(f"/api/library/file/{d['libraryFileId']}/image")
    assert r_lib_img.status_code == 200
    lib_img = r_lib_img.json()["data"]
    assert lib_img["available"] is True
    assert lib_img["media_type"] == "image/png"
    assert base64.b64decode(lib_img["data"]) == TINY_PNG

    # 3. Library /file/{id}/image on a non-image file returns available=False + hint
    r_txt = client.post(f"/api/teams/attachments/{file_att_id}/read", json={"localOnly": False})
    txt_file_id = r_txt.json()["data"]["libraryFileId"]
    r_non_img = client.get(f"/api/library/file/{txt_file_id}/image")
    assert r_non_img.status_code == 200
    non_img = r_non_img.json()["data"]
    assert non_img["available"] is False
    assert "Unsupported" in non_img["hint"]


def test_round2_local_only_and_policy_and_account_isolation(att_read_env) -> None:
    client, repo, _lib_svc = att_read_env
    file_att_id = _att_id_by_conv_kind(repo, CONV_ENABLED, "file")
    disabled_att_id = _att_id_by_conv_kind(repo, CONV_DISABLED, "image")

    # 1. localOnly=True rejects remote download on unarchived attachment (P1-R2-03)
    r_local = client.post(
        f"/api/teams/attachments/{file_att_id}/read",
        json={"localOnly": True},
    )
    assert r_local.status_code == 403
    assert r_local.json()["error"]["code"] == "E_REMOTE_FETCH_FORBIDDEN"

    # 2. Conversation ai_policy='disabled' is rejected fail-closed (P1-R2-02)
    r_dis = client.post(
        f"/api/teams/attachments/{disabled_att_id}/read",
        json={},
    )
    assert r_dis.status_code in (403, 404)

    # 3. Switching active account hides old account's attachments (P1-R2-02)
    repo.upsert_account(
        account_id="tid-other:8:orgid:9999",
        tenant_id="tid-other",
        user_mri="8:orgid:9999",
        auth_state="ok",
    )
    r_other = client.post(
        f"/api/teams/attachments/{file_att_id}/read",
        json={},
    )
    assert r_other.status_code == 404


def _serve_file(monkeypatch: pytest.MonkeyPatch, content: bytes | Exception, mime: str = "text/html") -> None:
    async def _download(self: _FakeAttBridge, **_kwargs: Any) -> tuple[bytes, str]:
        if isinstance(content, Exception):
            raise content
        return content, mime

    monkeypatch.setattr(_FakeAttBridge, "download_sharepoint_file", _download)


def test_read_html_attachment_skips_css_and_embedded_fonts_but_keeps_scripts(att_read_env, monkeypatch) -> None:
    client, repo, _lib = att_read_env
    conn = repo.db.connect()
    conn.execute("UPDATE teams_attachment SET name='plan.html' WHERE kind='file'")
    conn.commit()
    conn.close()
    font = "QUJD" * 150_000
    html = (
        f"<html><head><style>@font-face{{src:url(data:font/woff2;base64,{font})}}</style></head>"
        f"<body><h1>Support plan</h1><img src=\"data:image/png;base64,{font}\">"
        "<script>const FAQ = {a: 'How do I reset the gateway?'}</script></body></html>"
    )
    _serve_file(monkeypatch, html.encode())
    att_id = _att_id_by_conv_kind(repo, CONV_ENABLED, "file")

    data = client.post(f"/api/teams/attachments/{att_id}/read", json={"localOnly": False}).json()["data"]

    assert data["truncated"] is False
    assert data["totalChars"] < 1000
    assert "Support plan" in data["text"]
    assert "How do I reset the gateway?" in data["text"]
    assert "QUJDQUJD" not in data["text"]
    assert "left out" in data["hint"]


@pytest.mark.parametrize(
    ("code", "upstream_status", "http_status", "message_part", "hint_part"),
    [
        ("INVALID_INPUT", 413, 413, "15 MB", "Do not retry"),
        ("FORBIDDEN", 403, 403, "No permission", "request access"),
        ("NETWORK_ERROR", 502, 502, "Temporary", "Retry"),
    ],
)
def test_read_attachment_failure_says_why(
    att_read_env, monkeypatch, code, upstream_status, http_status, message_part, hint_part
) -> None:
    from src.teams.bridge_client import TeamsBridgeError

    client, repo, _lib = att_read_env
    _serve_file(
        monkeypatch,
        TeamsBridgeError(code, "upstream detail", http_status=upstream_status, retryable=False),
    )
    att_id = _att_id_by_conv_kind(repo, CONV_ENABLED, "file")

    resp = client.post(f"/api/teams/attachments/{att_id}/read", json={"localOnly": False})

    assert resp.status_code == http_status
    err = resp.json()["error"]
    assert message_part in err["message"]
    assert hint_part in err["hint"]
