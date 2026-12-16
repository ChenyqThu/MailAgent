"""Tests for M1 authenticated AMS/media proxy (`GET /api/teams/media/{attachment_id}`)."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path

import pytest

# Must precede `src.api.*` imports
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-media-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_media_cache_cap,
    get_teams_media_dir,
    get_teams_repo,
)
from src.teams.bridge_client import TeamsBridgeError  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"


class _StubConfig:
    def __init__(self, sync_store_db_path: str, *, teams_enabled: bool = True) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeMediaBridge:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.responses: dict[str, tuple[bytes, str]] = {}
        self.errors: dict[str, Exception] = {}

    async def fetch_media(self, url: str, *, auth_mode: str = "skypetoken") -> tuple[bytes, str]:
        self.calls.append((url, auth_mode))
        if url in self.errors:
            raise self.errors[url]
        if url in self.responses:
            return self.responses[url]
        return b"\x89PNG\r\n\x1a\ndefault", "image/png"

    async def aclose(self) -> None:
        return None


@pytest.fixture()
def media_env(tmp_path: Path):
    sync_db_path = tmp_path / "data" / "sync_store.db"
    sync_db_path.parent.mkdir(parents=True, exist_ok=True)
    db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(db)
    media_dir = tmp_path / "teams_media"
    media_dir.mkdir(parents=True, exist_ok=True)

    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        auth_state="ok",
        now_ms=1000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:dm1@unq.gbl.spaces",
            "chat_type": "oneOnOne",
            "display_name": "Alice",
        },
        now_ms=1000,
    )

    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO teams_message (
                id, account_id, conversation_id, message_id, version, kind,
                message_type, sender_mri, sender_name, is_from_me, sent_at_ms,
                content_text, has_attachments, normalizer_version, ingested_at_ms
            ) VALUES (10, ?, '19:dm1@unq.gbl.spaces', 5000, 5000, 'user',
                      'RichText/Html', ?, 'Alice', 0, 5000, '[图片]', 1, 1, 5000)
            """,
            (ACCOUNT_ID, SELF_MRI),
        )
        # 1: remote attachment with unsafe filename to verify AttachmentStore.sanitize_filename
        conn.execute(
            """
            INSERT INTO teams_attachment (id, message_rowid, ordinal, kind, name, mime, remote_ref_json, cache_state)
            VALUES (1, 10, 0, 'image', '../../evil?.png', 'image/png', ?, 'remote')
            """,
            (json.dumps({"url": "https://us-api.asm.skype.com/v1/objects/obj-1/views/img", "authMode": "skypetoken"}),),
        )
        # 2: gone attachment (tombstoned/deleted) -> 410
        conn.execute(
            """
            INSERT INTO teams_attachment (id, message_rowid, ordinal, kind, name, mime, remote_ref_json, cache_state)
            VALUES (2, 10, 1, 'image', 'deleted.png', 'image/png', ?, 'gone')
            """,
            (json.dumps({"url": "https://us-api.asm.skype.com/v1/objects/obj-2/views/img", "authMode": "skypetoken"}),),
        )
        # 3: already cached attachment
        cached_file = media_dir / "3" / "cached.png"
        cached_file.parent.mkdir(parents=True, exist_ok=True)
        cached_bytes = b"\x89PNG\r\n\x1a\ncached"
        cached_file.write_bytes(cached_bytes)
        conn.execute(
            """
            INSERT INTO teams_attachment (
                id, message_rowid, ordinal, kind, name, mime, size_bytes,
                remote_ref_json, cache_state, cache_path, sha256, last_accessed_at_ms
            ) VALUES (3, 10, 2, 'image', 'cached.png', 'image/png', ?, ?, 'cached', ?, ?, 100)
            """,
            (
                len(cached_bytes),
                json.dumps({"url": "https://us-api.asm.skype.com/v1/objects/obj-3/views/img"}),
                str(cached_file),
                hashlib.sha256(cached_bytes).hexdigest(),
            ),
        )
        # 4: path-traversal cached row pointing outside media_dir -> 403
        escape_file = tmp_path / "secret.txt"
        escape_file.write_text("TOP_SECRET", encoding="utf-8")
        conn.execute(
            """
            INSERT INTO teams_attachment (
                id, message_rowid, ordinal, kind, name, mime, size_bytes,
                remote_ref_json, cache_state, cache_path, last_accessed_at_ms
            ) VALUES (4, 10, 3, 'image', 'secret.txt', 'text/plain', 10, ?, 'cached', ?, 200)
            """,
            (
                json.dumps({"url": "https://us-api.asm.skype.com/v1/objects/obj-4/views/img"}),
                str(escape_file),
            ),
        )
        # 5: second remote attachment for LRU eviction test
        conn.execute(
            """
            INSERT INTO teams_attachment (id, message_rowid, ordinal, kind, name, mime, remote_ref_json, cache_state)
            VALUES (5, 10, 4, 'image', 'second.png', 'image/png', ?, 'remote')
            """,
            (json.dumps({"url": "https://us-api.asm.skype.com/v1/objects/obj-5/views/img", "authMode": "skypetoken"}),),
        )

    bridge = _FakeMediaBridge()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=True)
    cap_holder = {"cap": 1024 * 1024}

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge
    app.dependency_overrides[get_teams_media_dir] = lambda: media_dir
    app.dependency_overrides[get_teams_media_cache_cap] = lambda: cap_holder["cap"]

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, bridge, cfg, media_dir, cap_holder

    for dep in (
        get_settings,
        get_teams_repo,
        get_teams_bridge_client,
        get_teams_media_dir,
        get_teams_media_cache_cap,
    ):
        app.dependency_overrides.pop(dep, None)


def test_media_proxy_requires_auth(media_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _, _, _ = media_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    r = client.get("/api/teams/media/3")
    assert r.status_code in (401, 403)


def test_media_proxy_gone_returns_410_and_missing_returns_404(media_env) -> None:
    client, _, bridge, _, _, _ = media_env

    r_gone = client.get("/api/teams/media/2")
    assert r_gone.status_code == 410
    assert bridge.calls == []

    r_missing = client.get("/api/teams/media/99999")
    assert r_missing.status_code == 404
    assert r_missing.json()["error"]["code"] == "E_NOT_FOUND"


def test_media_proxy_cached_streams_safely_and_blocks_path_traversal(media_env) -> None:
    client, repo, bridge, _, _, _ = media_env

    r = client.get("/api/teams/media/3")
    assert r.status_code == 200
    assert r.content == b"\x89PNG\r\n\x1a\ncached"
    assert r.headers["content-type"].startswith("image/png")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in r.headers["content-security-policy"]
    assert r.headers["referrer-policy"] == "no-referrer"
    assert bridge.calls == []
    att3 = repo.get_attachment(3)
    assert att3 is not None and att3["last_accessed_at_ms"] > 100

    # Escaping path -> 403
    r_esc = client.get("/api/teams/media/4")
    assert r_esc.status_code == 403
    assert "TOP_SECRET" not in r_esc.text


def test_media_proxy_remote_fetches_sanitizes_caches_and_ignores_arbitrary_url_query(media_env) -> None:
    client, repo, bridge, cfg, media_dir, _ = media_env
    url1 = "https://us-api.asm.skype.com/v1/objects/obj-1/views/img"
    payload = b"\x89PNG\r\n\x1a\nfetched_bytes_ok"
    bridge.responses[url1] = (payload, "image/png")

    # Disabled -> zero outbound network (503)
    cfg.teams_enabled = False
    r_dis = client.get("/api/teams/media/1")
    assert r_dis.status_code == 503
    assert bridge.calls == []

    # Enabled -> fetches ONLY DB url1 even if caller passes arbitrary ?url=
    cfg.teams_enabled = True
    r = client.get("/api/teams/media/1?url=https://evil.example.com/steal")
    assert r.status_code == 200
    assert r.content == payload
    assert bridge.calls == [(url1, "skypetoken")]

    att1 = repo.get_attachment(1)
    assert att1 is not None
    assert att1["cache_state"] == "cached"
    assert att1["sha256"] == hashlib.sha256(payload).hexdigest()
    cached_path = Path(att1["cache_path"])
    assert cached_path.is_file()
    assert cached_path.resolve().is_relative_to(media_dir.resolve())
    # Filename sanitized via AttachmentStore.sanitize_filename (no '../' or '?')
    assert ".." not in cached_path.name or cached_path.name == ".._.._evil_.png"
    assert "?" not in cached_path.name
    assert cached_path.parent == (media_dir / "1").resolve()


def test_media_proxy_remote_not_found_marks_gone_410_and_no_token_leak(media_env) -> None:
    client, repo, bridge, _, _, _ = media_env
    url5 = "https://us-api.asm.skype.com/v1/objects/obj-5/views/img"
    bridge.errors[url5] = TeamsBridgeError(
        "NOT_FOUND",
        "upstream 404 with skypetoken=SECRET_TOKEN_123",
        http_status=404,
    )

    r = client.get("/api/teams/media/5")
    assert r.status_code == 410
    assert "SECRET_TOKEN_123" not in r.text
    att5 = repo.get_attachment(5)
    assert att5 is not None and att5["cache_state"] == "gone"

    # Subsequent request hits local 'gone' state without touching bridge
    bridge.calls.clear()
    r2 = client.get("/api/teams/media/5")
    assert r2.status_code == 410
    assert bridge.calls == []


def test_media_proxy_lru_eviction(media_env) -> None:
    client, repo, bridge, _, media_dir, cap_holder = media_env
    # Set tight LRU cap (20 bytes) so caching att 5 (18 bytes) evicts att 3 (14 bytes, oldest)
    cap_holder["cap"] = 20
    # Mark att 4 as remote first so only att 3 (14 bytes) is in cached pool
    with repo.db.transaction() as conn:
        conn.execute("UPDATE teams_attachment SET cache_state = 'remote', cache_path = NULL WHERE id = 4")

    url5 = "https://us-api.asm.skype.com/v1/objects/obj-5/views/img"
    payload5 = b"0123456789abcdef12"  # 18 bytes
    bridge.responses[url5] = (payload5, "image/png")

    r = client.get("/api/teams/media/5")
    assert r.status_code == 200
    assert r.content == payload5

    att5 = repo.get_attachment(5)
    att3 = repo.get_attachment(3)
    assert att5 is not None and att5["cache_state"] == "cached"
    assert att3 is not None and att3["cache_state"] == "remote"
    assert att3["cache_path"] is None
    assert not (media_dir / "3" / "cached.png").exists()
