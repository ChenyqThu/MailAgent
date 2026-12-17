"""Tests for M1 `/api/teams/*` read-only, settings, seen (D3), and search endpoints."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any, Iterator

import pytest

# Must precede `src.api.*` imports (auth.py / app.py import-time guards)
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-test-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_bridge_factory,
    get_teams_media_dir,
    get_teams_repo,
)
from src.teams.bridge_client import TeamsBridgeError  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
OTHER_MRI = "8:orgid:22222222-2222-2222-2222-222222222222"


class _StubConfig:
    def __init__(
        self,
        sync_store_db_path: str,
        *,
        teams_enabled: bool = False,
        teams_bridge_port: int = 18790,
        teams_retention_days: int | None = None,
        teams_read_writeback: bool = False,
    ) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = teams_bridge_port
        self.teams_retention_days = teams_retention_days
        self.teams_read_writeback = teams_read_writeback


class _FakeBridgeClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.health_payload: dict[str, Any] = {
            "status": "ok",
            "authState": "ok",
            "syncPaused": False,
            "circuitState": "CLOSED",
            "circuitResetAtMs": None,
            "queueDepth": {"p0": 0, "p1": 1, "p2": 0},
        }
        self.auth_status_payload: dict[str, Any] = {
            "hasSession": True,
            "authState": "ok",
            "legacyDirExists": False,
        }
        self.older_messages_payload: dict[str, Any] = {
            "messages": [],
            "_metadata": {"backwardLink": None},
        }
        self.remote_search_payload: dict[str, Any] = {"items": []}
        self.raise_on: dict[str, Exception] = {}

    async def get_health(self) -> dict[str, Any]:
        self.calls.append(("get_health", None))
        if "get_health" in self.raise_on:
            raise self.raise_on["get_health"]
        return self.health_payload

    async def get_auth_status(self) -> dict[str, Any]:
        self.calls.append(("get_auth_status", None))
        if "get_auth_status" in self.raise_on:
            raise self.raise_on["get_auth_status"]
        return self.auth_status_payload

    async def pause_sync(self) -> dict[str, Any]:
        self.calls.append(("pause_sync", None))
        if "pause_sync" in self.raise_on:
            raise self.raise_on["pause_sync"]
        return {"syncPaused": True}

    async def resume_sync(self) -> dict[str, Any]:
        self.calls.append(("resume_sync", None))
        if "resume_sync" in self.raise_on:
            raise self.raise_on["resume_sync"]
        return {"syncPaused": False}

    async def get_messages(
        self,
        conversation_id: str,
        *,
        limit: int = 50,
        cursor: str | None = None,
        priority: str = "p0",
    ) -> dict[str, Any]:
        self.calls.append(("get_messages", (conversation_id, limit, cursor, priority)))
        if "get_messages" in self.raise_on:
            raise self.raise_on["get_messages"]
        return self.older_messages_payload

    async def put_read_horizon(self, conversation_id: str, message_id: str | int) -> dict[str, Any]:
        self.calls.append(("put_read_horizon", (conversation_id, str(message_id))))
        if "put_read_horizon" in self.raise_on:
            raise self.raise_on["put_read_horizon"]
        return {"ok": True}

    async def search_messages(
        self,
        query: str,
        *,
        conversation_id: str | None = None,
        limit: int = 25,
    ) -> dict[str, Any]:
        self.calls.append(("search_messages", (query, conversation_id, limit)))
        if "search_messages" in self.raise_on:
            raise self.raise_on["search_messages"]
        return self.remote_search_payload

    async def aclose(self) -> None:
        return None


def _seed_teams_db(repo: TeamsRepository) -> None:
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        email="bob@contoso.com",
        display_name="Bob",
        region="amer",
        teams_base_url="https://teams.cloud.microsoft",
        auth_state="ok",
        last_refresh_at_ms=1768900000000,
        now_ms=1768900000000,
    )

    convs = [
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:dm1@unq.gbl.spaces",
            "chat_type": "oneOnOne",
            "display_name": "Alice Chen",
            "member_count": 2,
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
            "local_seen_through_id": 1000,
            "server_read_horizon_id": 1000,
            "last_message_id": 2000,
            "last_message_at_ms": 2000,
            "is_pinned": 1,
        },
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:group1@thread.v2",
            "chat_type": "group",
            "topic": "Platform Release",
            "display_name": "Platform Release",
            "member_count": 6,
            "has_external_members": 1,
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
            "local_seen_through_id": 1500,
            "server_read_horizon_id": 1500,
            "last_message_id": 1500,
            "last_message_at_ms": 1500,
        },
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:chan1@thread.tacv2",
            "chat_type": "channel",
            "display_name": "Engineering General",
            "team_id": "team-1",
            "team_name": "Core Eng",
            "member_count": 25,
            "sync_policy_effective": "mentions_only",
            "ai_policy": "disabled",
            "last_message_id": 3100,
            "last_message_at_ms": 3100,
            "backfill_cursor": "backward=abc",
        },
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:meeting1@thread.v2",
            "chat_type": "meeting",
            "display_name": "Weekly Sync",
            "member_count": 5,
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
            "last_message_id": 1200,
            "last_message_at_ms": 1200,
        },
    ]
    for c in convs:
        repo.upsert_conversation(c, now_ms=3200)

    repo.replace_conversation_members(
        ACCOUNT_ID,
        "19:group1@thread.v2",
        [
            {"mri": SELF_MRI, "display_name": "Bob", "email": "bob@contoso.com", "role": "Admin"},
            {
                "mri": OTHER_MRI,
                "display_name": "Alice Chen",
                "email": "alice@partner.com",
                "role": "User",
                "is_external": 1,
            },
        ],
        now_ms=3200,
    )

    # Attention row on DM
    with repo.db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO teams_attention
                (account_id, conversation_id, trigger_message_id, reason, state, updated_at_ms)
            VALUES (?, ?, ?, 'mention', 'open', ?)
            """,
            (ACCOUNT_ID, "19:dm1@unq.gbl.spaces", 2000, 3200),
        )

    # DM messages: inline AMS image + XSS payload + emoji + tombstone + CJK
    repo.ingest_raw_messages(
        "19:dm1@unq.gbl.spaces",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "1000",
                "version": "1000",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:00:00.000Z",
                "content": (
                    '<p>固件升级进展 <img src="https://statics.teams.cdn.office.net/e.png" '
                    'itemtype="http://schema.skype.com/Emoji" alt="👍"></p>'
                ),
                "properties": {},
            },
            {
                "id": "1500",
                "version": "1500",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:05:00.000Z",
                "content": "<p>Will be recalled</p>",
                "properties": {},
            },
            {
                "id": "1500",
                "version": "1550",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:05:00.000Z",
                "content": "",
                "properties": {"deletetime": "1550"},
            },
            {
                "id": "2000",
                "version": "2000",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:10:00.000Z",
                "content": (
                    '<p onclick="alert(1)">Hello <script>evil()</script>'
                    '<a href="javascript:steal()">bad</a>'
                    '<a href="https://example.com/doc">doc</a>'
                    '<img src="https://us-api.asm.skype.com/v1/objects/0-eus-img1/views/imgpsh_fullsize_anim" '
                    'itemtype="http://schema.skype.com/AMSImage">'
                    '<img src="https://evil-tracker.example.com/pixel.png" alt="tracker">'
                    "</p>"
                ),
                "properties": {
                    "mentions": (
                        '[{"@type":"http://schema.skype.com/Mention","itemid":"0",'
                        f'"mri":"{SELF_MRI}","mentionType":"person","displayName":"Bob"}}]'
                    )
                },
            },
        ],
    )

    # Channel root post + threaded reply
    repo.ingest_raw_messages(
        "19:chan1@thread.tacv2",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "3000",
                "version": "3000",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "subject": "Release checklist",
                "originalarrivaltime": "2026-01-20T11:00:00.000Z",
                "content": "<p>Deployment starting now</p>",
                "properties": {},
            },
            {
                "id": "3100",
                "version": "3100",
                "rootMessageId": "3000",
                "from": SELF_MRI,
                "imdisplayname": "Bob",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T11:02:00.000Z",
                "content": "<p>Confirmed green in staging</p>",
                "properties": {},
            },
        ],
    )


@pytest.fixture()
def teams_env(tmp_path: Path) -> Iterator[tuple[TestClient, TeamsRepository, _FakeBridgeClient, _StubConfig]]:
    sync_db_path = tmp_path / "data" / "sync_store.db"
    sync_db_path.parent.mkdir(parents=True, exist_ok=True)
    teams_db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(teams_db)
    _seed_teams_db(repo)

    bridge = _FakeBridgeClient()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=False)
    media_dir = tmp_path / "teams_media"
    media_dir.mkdir(parents=True, exist_ok=True)

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge
    app.dependency_overrides[get_teams_media_dir] = lambda: media_dir

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, bridge, cfg

    for dep in (get_settings, get_teams_repo, get_teams_bridge_client, get_teams_media_dir):
        app.dependency_overrides.pop(dep, None)


def test_teams_endpoints_require_auth(teams_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _ = teams_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    for method, path in [
        ("GET", "/api/teams/status"),
        ("POST", "/api/teams/settings"),
        ("GET", "/api/teams/conversations"),
        ("GET", "/api/teams/conversations/19:dm1@unq.gbl.spaces"),
        ("POST", "/api/teams/conversations/19:dm1@unq.gbl.spaces/policy"),
        ("GET", "/api/teams/conversations/19:dm1@unq.gbl.spaces/messages"),
        ("POST", "/api/teams/conversations/19:dm1@unq.gbl.spaces/seen"),
        ("GET", "/api/teams/search?q=hello"),
        ("GET", "/api/teams/media/1"),
    ]:
        resp = client.request(method, path)
        assert resp.status_code in (401, 403), f"{method} {path} must reject unauthenticated"
        assert resp.json()["error"]["code"] == "E_AUTH_FAILED"


def test_no_outbound_send_routes_in_m1() -> None:
    send_routes = [
        (r.path, r.methods)
        for r in app.routes
        if hasattr(r, "path")
        and r.path.startswith("/api/teams/conversations/")
        and r.path.endswith("/messages")
        and "POST" in getattr(r, "methods", set())
    ]
    assert send_routes == [], f"M1 must not expose outbound send routes: {send_routes}"


def test_status_disabled_zero_network_and_enabled_connected(teams_env) -> None:
    client, _, bridge, cfg = teams_env

    # Disabled -> ZERO bridge calls
    r = client.get("/api/teams/status")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "success"
    data = body["data"]
    assert data["enabled"] is False
    assert data["connected"] is False
    assert data["autoMarkReadOnView"] is False
    assert data["retentionDays"] is None
    assert data["attentionCount"] == 1
    assert data["account"]["accountId"] == ACCOUNT_ID
    assert "token" not in str(data).lower()
    assert bridge.calls == []

    # Enable -> queries loopback bridge health
    cfg.teams_enabled = True
    r2 = client.get("/api/teams/status")
    assert r2.status_code == 200
    d2 = r2.json()["data"]
    assert d2["enabled"] is True
    assert d2["connected"] is True
    assert d2["circuitState"] == "CLOSED"
    assert [c[0] for c in bridge.calls] == ["get_health", "get_auth_status"]


def test_settings_update_and_pause_sync_to_bridge(teams_env) -> None:
    client, repo, bridge, _ = teams_env

    # Enable + pause + retentionDays
    r = client.post(
        "/api/teams/settings",
        json={
            "enabled": True,
            "syncPaused": True,
            "autoMarkReadOnView": False,
            "retentionDays": 90,
        },
    )
    assert r.status_code == 200
    d = r.json()["data"]
    assert d["enabled"] is True
    assert d["syncPaused"] is True
    assert d["autoMarkReadOnView"] is False
    assert d["retentionDays"] == 90
    assert d["bridgeSynced"] is True
    assert ("pause_sync", None) in bridge.calls

    # Resume + clear retentionDays
    r2 = client.post(
        "/api/teams/settings",
        json={"syncPaused": False, "retentionDays": None},
    )
    assert r2.status_code == 200
    d2 = r2.json()["data"]
    assert d2["syncPaused"] is False
    assert d2["retentionDays"] is None
    assert d2["bridgeSynced"] is True
    assert ("resume_sync", None) in bridge.calls
    assert repo.get_sync_state("teams.sync_paused") == "false"

    # Reject invalid retentionDays
    bad = client.post("/api/teams/settings", json={"retentionDays": 0})
    assert bad.status_code == 422
    assert bad.json()["error"]["code"] == "E_INVALID_ARG"


def test_conversations_list_filters_pagination_detail_and_policy(teams_env) -> None:
    client, _, _, _ = teams_env

    r_all = client.get("/api/teams/conversations?limit=2&offset=0")
    assert r_all.status_code == 200
    d_all = r_all.json()["data"]
    assert d_all["total"] == 4
    assert len(d_all["items"]) == 2
    assert d_all["has_more"] is True
    assert d_all["next_cursor"] == "2"

    r_page2 = client.get(f"/api/teams/conversations?limit=2&cursor={d_all['next_cursor']}")
    assert r_page2.status_code == 200
    assert len(r_page2.json()["data"]["items"]) == 2
    assert r_page2.json()["data"]["has_more"] is False

    # Filter checks
    for flt, expected_id in [
        ("attention", "19:dm1@unq.gbl.spaces"),
        ("mentions", "19:dm1@unq.gbl.spaces"),
        ("unread", "19:dm1@unq.gbl.spaces"),
        ("oneOnOne", "19:dm1@unq.gbl.spaces"),
        ("group", "19:group1@thread.v2"),
        ("channel", "19:chan1@thread.tacv2"),
        ("meeting", "19:meeting1@thread.v2"),
    ]:
        rf = client.get(f"/api/teams/conversations?filter={flt}")
        assert rf.status_code == 200
        ids = [it["conversationId"] for it in rf.json()["data"]["items"]]
        assert expected_id in ids, f"filter={flt} missing {expected_id}: {ids}"

    # Search query
    rq = client.get("/api/teams/conversations?q=Platform")
    assert rq.status_code == 200
    assert [it["conversationId"] for it in rq.json()["data"]["items"]] == ["19:group1@thread.v2"]

    # Detail + members
    r_det = client.get("/api/teams/conversations/19:group1@thread.v2")
    assert r_det.status_code == 200
    det = r_det.json()["data"]
    assert det["hasExternalMembers"] is True
    assert len(det["members"]) == 2
    assert any(m["email"] == "alice@partner.com" and m["isExternal"] for m in det["members"])

    # Policy update
    r_pol = client.post(
        "/api/teams/conversations/19:chan1@thread.tacv2/policy",
        json={"syncPolicyUser": "full", "aiPolicy": "enabled"},
    )
    assert r_pol.status_code == 200
    pol = r_pol.json()["data"]
    assert pol["syncPolicyUser"] == "full"
    assert pol["syncPolicyEffective"] == "full"
    assert pol["aiPolicy"] == "enabled"

    # Missing conversation 404
    assert client.get("/api/teams/conversations/19:missing@thread.v2").status_code == 404


def test_messages_pagination_threads_sanitization_and_fetch_older(teams_env) -> None:
    client, _, bridge, cfg = teams_env

    # 1. Offline-first DM messages + HTML sanitization + AMS URL rewrite
    r = client.get("/api/teams/conversations/19:dm1@unq.gbl.spaces/messages?limit=10")
    assert r.status_code == 200
    data = r.json()["data"]
    assert bridge.calls == []
    assert data["fetchedFromBridge"] is False
    items = data["items"]
    assert [m["messageId"] for m in items] == [1000, 1500, 2000]

    # Emoji replaced with alt, zero external CDN URLs
    assert "statics.teams.cdn.office.net" not in (items[0]["contentHtml"] or "")
    assert "👍" in (items[0]["contentHtml"] or "")

    # Tombstone cleared
    assert items[1]["deletedAtMs"] == 1550
    assert items[1]["contentText"] == ""
    assert items[1]["contentHtml"] is None

    # Message 2000: XSS stripped, AMS image rewritten to /api/teams/media/{id}, external pixel stripped
    msg2000 = items[2]
    html = msg2000["contentHtml"] or ""
    assert "<script" not in html.lower()
    assert "onclick" not in html.lower()
    assert "javascript:" not in html.lower()
    assert "us-api.asm.skype.com" not in html
    assert "evil-tracker.example.com" not in html
    assert 'href="https://example.com/doc"' in html
    assert msg2000["attachments"][0]["mediaUrl"].startswith("/api/teams/media/")
    assert msg2000["attachments"][0]["mediaUrl"] in html
    assert "remote_ref_json" not in msg2000["attachments"][0]

    # Bi-directional cursors
    r_before = client.get("/api/teams/conversations/19:dm1@unq.gbl.spaces/messages?before=2000&limit=1")
    assert r_before.status_code == 200
    d_before = r_before.json()["data"]
    assert [m["messageId"] for m in d_before["items"]] == [1500]
    assert d_before["hasOlder"] is True
    assert d_before["hasNewer"] is True

    r_after = client.get("/api/teams/conversations/19:dm1@unq.gbl.spaces/messages?after=1500&limit=10")
    assert r_after.status_code == 200
    d_after = r_after.json()["data"]
    assert [m["messageId"] for m in d_after["items"]] == [2000]
    assert d_after["hasOlder"] is True
    assert d_after["hasNewer"] is False

    # 2. Channel thread replies grouping
    r_ch = client.get("/api/teams/conversations/19:chan1@thread.tacv2/messages")
    assert r_ch.status_code == 200
    ch_items = r_ch.json()["data"]["items"]
    assert len(ch_items) == 1
    assert ch_items[0]["messageId"] == 3000
    assert ch_items[0]["replyCount"] == 1
    assert ch_items[0]["replies"][0]["messageId"] == 3100
    assert ch_items[0]["replies"][0]["threadRootId"] == 3000

    # 3. Optional fetch_older=true on-demand via bridge when online
    cfg.teams_enabled = True
    bridge.older_messages_payload = {
        "messages": [
            {
                "id": "2500",
                "version": "2500",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "Text",
                "originalarrivaltime": "2026-01-20T10:50:00.000Z",
                "content": "Older channel post fetched on demand",
                "properties": {},
            }
        ],
        "_metadata": {"backwardLink": "backward=def"},
    }
    r_older = client.get("/api/teams/conversations/19:chan1@thread.tacv2/messages?fetch_older=true")
    assert r_older.status_code == 200
    d_older = r_older.json()["data"]
    assert d_older["fetchedFromBridge"] is True
    assert d_older["bridgeStatus"] == "ok"
    assert [m["messageId"] for m in d_older["items"]] == [2500, 3000]
    assert ("get_messages", ("19:chan1@thread.tacv2", 50, "backward=abc", "p0")) in bridge.calls


def test_seen_owner_decision_d3(teams_env) -> None:
    client, repo, bridge, cfg = teams_env
    cfg.teams_enabled = True

    # Default: local_seen_through_id ONLY, ZERO bridge writeback
    r1 = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/seen",
        json={"messageId": 2000},
    )
    assert r1.status_code == 200
    d1 = r1.json()["data"]
    assert d1["localSeenThroughId"] == 2000
    assert d1["serverReadHorizonId"] == 1000
    assert d1["syncedToTeams"] is False
    assert bridge.calls == []

    # Explicit syncToTeams=True -> calls bridge PUT read-horizon & updates server_read_horizon_id
    r2 = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/seen",
        json={"messageId": 2000, "syncToTeams": True},
    )
    assert r2.status_code == 200
    d2 = r2.json()["data"]
    assert d2["syncedToTeams"] is True
    assert d2["serverReadHorizonId"] == 2000
    assert ("put_read_horizon", ("19:dm1@unq.gbl.spaces", "2000")) in bridge.calls

    # Opt-in autoMarkReadOnView=True + explicit syncToTeams=False -> does NOT writeback
    bridge.calls.clear()
    repo.set_sync_state("teams.auto_mark_read_on_view", "true")
    r3 = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/seen",
        json={"messageId": 2100, "syncToTeams": False},
    )
    assert r3.status_code == 200
    assert r3.json()["data"]["syncedToTeams"] is False
    assert bridge.calls == []


def test_search_local_cjk2_and_optional_remote(teams_env) -> None:
    client, _, bridge, cfg = teams_env

    # 2-char CJK local search (Owner Decision D5) -> zero bridge calls
    r_cjk = client.get("/api/teams/search?q=固件")
    assert r_cjk.status_code == 200
    d_cjk = r_cjk.json()["data"]
    assert d_cjk["remoteIncluded"] is False
    assert len(d_cjk["items"]) == 1
    assert d_cjk["items"][0]["messageId"] == 1000
    assert d_cjk["items"][0]["source"] == "local"
    assert bridge.calls == []

    # Single-char CJK triggers warning without full-table scan
    r_1c = client.get("/api/teams/search?q=固")
    assert r_1c.status_code == 200
    assert any(w.startswith("cjk_too_short") for w in r_1c.json()["data"]["warnings"])

    # Explicit include_remote=true when enabled & online calls bridge
    cfg.teams_enabled = True
    bridge.remote_search_payload = {
        "items": [
            {
                "conversationId": "19:dm1@unq.gbl.spaces",
                "conversationDisplayName": "Alice Chen",
                "chatType": "oneOnOne",
                "messageId": "900",
                "senderName": "Alice Chen",
                "sentAtMs": 900,
                "contentText": "Remote server search hit for 固件",
                "snippet": "Remote server search hit for <mark>固件</mark>",
            }
        ]
    }
    r_rem = client.get("/api/teams/search?q=固件&include_remote=true")
    assert r_rem.status_code == 200
    d_rem = r_rem.json()["data"]
    assert d_rem["remoteIncluded"] is True
    assert d_rem["remoteStatus"] == "ok"
    assert len(d_rem["items"]) == 2
    assert any(it["source"] == "remote" and it["messageId"] == 900 for it in d_rem["items"])
    assert ("search_messages", ("固件", None, 30)) in bridge.calls

    # Graceful error mapping when explicit remote fails
    bridge.raise_on["search_messages"] = TeamsBridgeError("CIRCUIT_OPEN", "open", http_status=503)
    r_err = client.get("/api/teams/search?q=固件&include_remote=true")
    assert r_err.status_code == 200
    assert r_err.json()["data"]["remoteIncluded"] is False
    assert r_err.json()["data"]["remoteStatus"] == "circuit_open"


def test_post_teams_sync_and_status_progress(teams_env) -> None:
    client, repo, bridge, cfg = teams_env

    # 1. Disabled -> 409 conflict
    r_dis = client.post("/api/teams/sync")
    assert r_dis.status_code == 409

    # 2. Paused -> 409 conflict
    cfg.teams_enabled = True
    repo.set_sync_state("teams.sync_paused", "true")
    r_paused = client.post("/api/teams/sync")
    assert r_paused.status_code == 409

    # 3. Trigger when enabled & unpaused
    repo.set_sync_state("teams.sync_paused", "false")

    async def _noop_aclose() -> None:
        return None

    async def _list_convs(**_kwargs) -> dict[str, Any]:
        return {"conversations": []}

    bridge.aclose = _noop_aclose  # type: ignore[attr-defined]
    bridge.list_conversations = _list_convs  # type: ignore[attr-defined]
    app.dependency_overrides[get_teams_bridge_factory] = lambda: (lambda: bridge)
    try:
        r_ok = client.post("/api/teams/sync")
        assert r_ok.status_code == 200
        d_ok = r_ok.json()["data"]
        assert d_ok["triggered"] is True
        assert d_ok["syncProgress"]["phase"] == "discovering"

        # Immediate status exposes conversationCount + syncProgress
        r_st = client.get("/api/teams/status")
        assert r_st.status_code == 200
        st_data = r_st.json()["data"]
        assert st_data["conversationCount"] >= 1
        assert st_data["syncProgress"] is not None
    finally:
        app.dependency_overrides.pop(get_teams_bridge_factory, None)


def test_sanitize_teams_html_strips_reply_blockquote_keeps_forward_and_auto_hydrates(teams_env) -> None:
    from src.api.routers.teams import sanitize_teams_html

    reply_html = (
        '<blockquote itemtype="http://schema.skype.com/Reply" itemid="101">'
        "<p>Original question</p></blockquote>"
        '<blockquote itemtype="http://schema.skype.com/Forward"><p>Forwarded snippet</p></blockquote>'
        "<p>My reply body</p>"
    )
    cleaned = sanitize_teams_html(reply_html, [])
    assert cleaned is not None
    assert "Original question" not in cleaned
    assert "My reply body" in cleaned
    assert 'data-teams-forward="1"' in cleaned
    assert "Forwarded snippet" in cleaned

    # On-open auto-hydration when delta_token is None and enabled
    client, repo, bridge, cfg = teams_env
    cfg.teams_enabled = True
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:hydrate@thread.v2",
            "chat_type": "group",
            "display_name": "Hydrate Group",
            "sync_policy_effective": "full",
        },
        now_ms=4000,
    )

    async def _get_msgs(conversation_id: str, **_kwargs) -> dict[str, Any]:
        return {
            "messages": [
                {
                    "id": "5001",
                    "version": "5001",
                    "from": OTHER_MRI,
                    "imdisplayname": "Alice Chen",
                    "messagetype": "Text",
                    "originalarrivaltime": "2026-01-20T12:00:00.000Z",
                    "content": "Hydrated full group message",
                }
            ],
            "_metadata": {"syncState": "sync-hydrated-1", "backwardLink": None},
        }

    bridge.get_messages = _get_msgs  # type: ignore[attr-defined]
    r_msgs = client.get("/api/teams/conversations/19%3Ahydrate%40thread.v2/messages")
    assert r_msgs.status_code == 200
    payload = r_msgs.json()["data"]
    assert payload["fetchedFromBridge"] is True
    assert any(m["messageId"] == 5001 for m in payload["items"])
    conv_after = repo.get_conversation("19:hydrate@thread.v2", ACCOUNT_ID)
    assert conv_after is not None and conv_after["delta_token"] == "sync-hydrated-1"


def test_message_layout_setting_and_avatar_proxy_cache(teams_env) -> None:
    client, repo, bridge, cfg = teams_env
    cfg.teams_enabled = True

    # Default messageLayout is 'split'
    st = client.get("/api/teams/status").json()["data"]
    assert st["messageLayout"] == "split"

    upd = client.post("/api/teams/settings", json={"messageLayout": "left"})
    assert upd.status_code == 200
    assert upd.json()["data"]["messageLayout"] == "left"
    assert client.get("/api/teams/status").json()["data"]["messageLayout"] == "left"

    # Avatar cache hit & on-demand refresh
    fetch_calls = 0

    async def _fetch_avatar(
        mri: str, *, email=None, display_name=None, priority="p1"
    ) -> tuple[bytes, str]:
        nonlocal fetch_calls
        fetch_calls += 1
        return (f"IMG:{fetch_calls}".encode("utf-8"), "image/png")

    bridge.fetch_user_avatar = _fetch_avatar  # type: ignore[attr-defined]
    r1 = client.get(f"/api/teams/avatars/user?mri={OTHER_MRI}")
    assert r1.status_code == 200
    assert r1.content == b"IMG:1"
    assert fetch_calls == 1

    # Second read served from disk cache (0 bridge calls)
    r2 = client.get(f"/api/teams/avatars/user?mri={OTHER_MRI}")
    assert r2.status_code == 200
    assert r2.content == b"IMG:1"
    assert fetch_calls == 1

    # On-demand refresh=true bypasses cache
    r3 = client.get(f"/api/teams/avatars/user?mri={OTHER_MRI}&refresh=true")
    assert r3.status_code == 200
    assert r3.content == b"IMG:2"
    assert fetch_calls == 2


def test_watermark_uses_max_of_local_and_server_horizon(teams_env) -> None:
    client, repo, _bridge, _cfg = teams_env

    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:wm-max@thread.v2",
            "chat_type": "group",
            "display_name": "Watermark Max Group",
            "sync_policy_effective": "full",
            "local_seen_through_id": 1500,
            "server_read_horizon_id": 2500,
            "last_message_id": 2500,
            "last_message_at_ms": 2500,
        },
        now_ms=5000,
    )

    detail = client.get("/api/teams/conversations/19%3Awm-max%40thread.v2").json()["data"]
    assert detail["isUnread"] is False

    unread_items = client.get("/api/teams/conversations?filter=unread").json()["data"]["items"]
    assert all(c["conversationId"] != "19:wm-max@thread.v2" for c in unread_items)


def test_mention_pills_roster_sync_people_search_and_human_only_add_members(teams_env) -> None:
    from src.api.routers.teams import sanitize_teams_html
    from src.teams.normalizer import normalize_message

    client, repo, bridge, cfg = teams_env
    cfg.teams_enabled = True

    # 1. sanitize_teams_html transforms Teams Mention spans & <at> into mention pills
    rendered = sanitize_teams_html(
        '<p><span itemtype="http://schema.skype.com/Mention" itemid="0">Bob</span> check with <at itemid="1">@Alice</at></p>',
        attachments=[],
        mentions=[
            {"ordinal": 0, "targetMri": SELF_MRI, "displayText": "Bob"},
            {"ordinal": 1, "targetMri": OTHER_MRI, "displayText": "Alice"},
        ],
        self_mri=SELF_MRI,
    )
    assert 'data-teams-mention="1"' in rendered
    assert 'data-teams-mention-me="1"' in rendered
    assert 'data-teams-mention-me="0"' in rendered
    assert "@Bob" in rendered
    assert "@Alice" in rendered

    # 2. 1:1 DM automatically hydrates 2 members via ensure_one_on_one_members
    dm_id = "19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces"
    repo.upsert_person_cache(
        [
            {
                "mri": OTHER_MRI,
                "display_name": "Alice",
                "email": "alice@contoso.com",
            }
        ],
        now_ms=1_768_900_000_000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": dm_id,
            "chat_type": "oneOnOne",
            "display_name": "Alice",
            "sync_policy_effective": "full",
            "member_count": 0,
            "roster_known": False,
        },
        now_ms=1_768_900_000_000,
    )
    dm_detail = client.get(f"/api/teams/conversations/{dm_id}").json()["data"]
    assert dm_detail["rosterKnown"] is True
    assert dm_detail["memberCount"] == 2
    assert len(dm_detail["members"]) == 2

    # 3. ThreadActivity/AddMember invalidates conversation roster_verified_at_ms for incremental refresh
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:roster-inv@thread.v2",
            "chat_type": "group",
            "display_name": "Roster Group",
            "sync_policy_effective": "full",
            "roster_known": True,
            "roster_verified_at_ms": 1_768_900_000_000,
        },
        now_ms=1_768_900_000_000,
    )
    repo.ingest_normalized_message(
        ACCOUNT_ID,
        "19:roster-inv@thread.v2",
        normalize_message(
            {
                "id": "9001",
                "version": "9001",
                "from": OTHER_MRI,
                "imdisplayname": "Alice",
                "messagetype": "ThreadActivity/AddMember",
                "originalarrivaltime": "1768900010000",
                "content": "<addmember><initiator>8:orgid:alice</initiator></addmember>",
            },
            conversation_id="19:roster-inv@thread.v2",
            account_id=ACCOUNT_ID,
            self_mri=SELF_MRI,
        ),
        now_ms=1_768_900_010_000,
    )
    conv_after = repo.get_conversation("19:roster-inv@thread.v2", account_id=ACCOUNT_ID)
    assert conv_after is not None and conv_after["roster_verified_at_ms"] is None

    # 4. /people/search + group-only POST /conversations/{id}/members (rejected on 1:1 & never exposed as AI tool)
    async def _search_people(query: str, *, limit: int = 15, priority: str = "p0"):
        return {
            "results": [
                {
                    "mri": "8:orgid:33333333-3333-3333-3333-333333333333",
                    "displayName": "Carol Lin",
                    "email": "carol@contoso.com",
                    "jobTitle": "PM",
                    "department": "Product",
                    "companyName": "Contoso",
                }
            ]
        }

    async def _add_members(conversation_id: str, members: list[dict[str, Any]], **kwargs: Any):
        bridge.calls.append(("add_conversation_members", (conversation_id, members, kwargs)))
        return {"conversationId": conversation_id, "addedCount": len(members)}

    async def _get_roster(conversation_id: str, *, priority: str = "p0"):
        return {
            "members": [
                {"id": OTHER_MRI, "friendlyName": "Alice", "role": "User"},
                {
                    "id": "8:orgid:33333333-3333-3333-3333-333333333333",
                    "friendlyName": "Carol Lin",
                    "role": "User",
                },
            ]
        }

    bridge.search_people = _search_people  # type: ignore[attr-defined]
    bridge.add_conversation_members = _add_members  # type: ignore[attr-defined]
    bridge.get_roster = _get_roster  # type: ignore[attr-defined]

    ps = client.get("/api/teams/people/search?q=Carol")
    assert ps.status_code == 200
    assert ps.json()["data"]["items"][0]["displayName"] == "Carol Lin"

    bad_add = client.post(
        f"/api/teams/conversations/{dm_id}/members",
        json={"mris": ["8:orgid:33333333-3333-3333-3333-333333333333"]},
    )
    assert bad_add.status_code == 400

    ok_add = client.post(
        "/api/teams/conversations/19%3Aroster-inv%40thread.v2/members",
        json={"mris": ["8:orgid:33333333-3333-3333-3333-333333333333"], "shareHistoryMode": "all"},
    )
    assert ok_add.status_code == 200
    assert ok_add.json()["data"]["syncedRemote"] is True

    # Confirm add_conversation_members is NEVER exposed as an AI tool
    from pathlib import Path
    tools_root = Path(__file__).resolve().parents[2] / "src" / "llm_agent" / "tools"
    for p in tools_root.rglob("*.py"):
        txt = p.read_text(encoding="utf-8")
        assert "add_conversation_members" not in txt
        assert "add_members" not in txt


def test_get_conversation_rehydrates_unverified_roster_via_profile_list(teams_env) -> None:
    """GET /conversations/{id} stays pure SQLite; GET /members hydrates >50 members in 100-MRI batches and fails loudly when empty."""
    client, repo, bridge, cfg = teams_env
    cfg.teams_enabled = True
    conv_id = "19:5d1c2ed9cb254610a69ba3e209786cec@thread.v2"
    conv_empty = "19:empty-fail@thread.v2"
    departed_mri = "8:orgid:99999999-9999-9999-9999-999999999999"
    extra_mris = [f"8:orgid:77777777-7777-7777-7777-{i:012d}" for i in range(62)]

    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": conv_id,
            "chat_type": "group",
            "display_name": "Omada Central Sales Guide + Training",
            "sync_policy_effective": "full",
            "roster_known": False,
            "roster_verified_at_ms": None,
        },
        now_ms=1_768_900_000_000,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        conv_id,
        [
            {"mri": SELF_MRI, "display_name": None, "role": "Admin", "is_resolved": False},
            {"mri": OTHER_MRI, "display_name": None, "role": "User", "is_resolved": False},
            {"mri": departed_mri, "display_name": None, "role": "User", "is_resolved": False},
        ],
        now_ms=1_768_900_000_000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": conv_empty,
            "chat_type": "group",
            "display_name": "Empty Timeout Group",
            "sync_policy_effective": "full",
            "roster_known": False,
            "roster_verified_at_ms": None,
        },
        now_ms=1_768_900_000_000,
    )

    all_mris = [SELF_MRI, OTHER_MRI, departed_mri, *extra_mris]

    async def _get_roster(conversation_id: str, *, priority: str = "p0"):
        bridge.calls.append(("get_roster", conversation_id))
        if conversation_id == conv_empty:
            raise TeamsBridgeError("TIMEOUT", "Bridge request timed out", http_status=504)
        return {"members": [{"id": m, "role": "User"} for m in all_mris]}

    async def _resolve_profiles(mris: list[str], *, priority: str = "p0"):
        bridge.calls.append(("resolve_profiles", list(mris)))
        return {
            "profiles": [
                {
                    "mri": m,
                    "displayName": "Alice Chen" if m == OTHER_MRI else f"User {m[-4:]}",
                    "email": "alice@contoso.com" if m == OTHER_MRI else f"{m[-4:]}@contoso.com",
                }
                for m in mris
                if m != departed_mri
            ],
            "unresolved": 1 if departed_mri in mris else 0,
        }

    bridge.get_roster = _get_roster  # type: ignore[attr-defined]
    bridge.resolve_profiles = _resolve_profiles  # type: ignore[attr-defined]

    # 1. GET /conversations/{id} stays pure SQLite (zero bridge blocking)
    r_detail = client.get(f"/api/teams/conversations/{conv_id.replace(':', '%3A').replace('@', '%40')}")
    assert r_detail.status_code == 200
    assert r_detail.json()["data"]["rosterKnown"] is False
    assert not any(c[0] in ("get_roster", "resolve_profiles") for c in bridge.calls)

    # 2. GET /conversations/{id}/members hydrates all 65 members in a single <=100 batch
    r_members = client.get(
        f"/api/teams/conversations/{conv_id.replace(':', '%3A').replace('@', '%40')}/members"
    )
    assert r_members.status_code == 200
    mdata = r_members.json()["data"]
    assert mdata["rosterKnown"] is True
    assert mdata["memberCount"] == 65
    assert len(mdata["items"]) == 65
    prof_calls = [c[1] for c in bridge.calls if c[0] == "resolve_profiles"]
    assert len(prof_calls) == 1 and len(prof_calls[0]) == 65

    members = repo.get_conversation_members(conv_id, account_id=ACCOUNT_ID)
    by_mri = {m["mri"]: m for m in members}
    assert by_mri[OTHER_MRI]["display_name"] == "Alice Chen"
    assert by_mri[OTHER_MRI]["email"] == "alice@contoso.com"
    assert by_mri[departed_mri]["is_external"] == 0
    assert int(by_mri[departed_mri]["resolved_at_ms"]) > 1_768_900_000_000

    # 3. GET /conversations/{id}/members with empty local roster surfaces error instead of 200 items=[]
    r_err = client.get(
        f"/api/teams/conversations/{conv_empty.replace(':', '%3A').replace('@', '%40')}/members"
    )
    assert r_err.status_code == 504

