"""Tests for M3 `/api/teams/*` AI loop, send-approved (10 Floors), `/today` attention & matters resolver."""

from __future__ import annotations

import os
import tempfile
import time
from pathlib import Path
from typing import Any, Iterator

import pytest

# Must precede `src.api.*` imports
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-m3-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_outbound_store,
    get_teams_repo,
)
from src.mail.sync_store import SyncStore  # noqa: E402
from src.matters.resource_identity import (  # noqa: E402
    TEAMS_PROVIDER,
    msteams_resource_available,
    set_teams_resource_resolver,
)
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.outbound import TeamsOutboundStore  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402
from src.teams.resource_resolver import make_teams_resource_resolver  # noqa: E402
from src.teams.send_guard import (  # noqa: E402
    hash_teams_approval_context,
    hash_teams_outbound,
    sign_teams_approval_token,
)

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
OTHER_MRI = "8:orgid:22222222-2222-2222-2222-222222222222"
OUTSIDER_MRI = "8:orgid:99999999-9999-9999-9999-999999999999"
SECRET = "test-local-token-for-m3-hmac-guard"


class _StubConfig:
    def __init__(self, sync_store_db_path: str, *, teams_enabled: bool = True) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeM3Bridge:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []

    async def send_message(self, conversation_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("send_message", (conversation_id, kwargs)))
        return {
            "clientMessageId": kwargs["client_message_id"],
            "serverMessageId": 88880001,
            "originalArrivalTime": "88880001",
        }

    async def aclose(self) -> None:
        return None


@pytest.fixture()
def m3_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[tuple[TestClient, TeamsRepository, TeamsOutboundStore, _FakeM3Bridge, _StubConfig, Path]]:
    sync_db_path = tmp_path / "data" / "sync_store.db"
    sync_db_path.parent.mkdir(parents=True, exist_ok=True)
    SyncStore(str(sync_db_path))

    teams_db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(teams_db)
    store = TeamsOutboundStore(teams_db)

    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        display_name="Bob",
        auth_state="ok",
        now_ms=1000,
    )
    # Small internal DM
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:dm1@unq.gbl.spaces",
            "chat_type": "oneOnOne",
            "display_name": "Alice Chen",
            "member_count": 2,
            "has_external_members": 0,
            "sync_policy_effective": "mentions_only",
        },
        now_ms=1000,
    )
    # Large external group (>10 & external)
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:extgroup@thread.v2",
            "chat_type": "group",
            "display_name": "Partner Sync",
            "member_count": 15,
            "has_external_members": 1,
            "sync_policy_effective": "full",
        },
        now_ms=1000,
    )
    repo.replace_conversation_members(
        ACCOUNT_ID,
        "19:dm1@unq.gbl.spaces",
        [
            {"mri": SELF_MRI, "display_name": "Bob", "role": "Admin"},
            {"mri": OTHER_MRI, "display_name": "Alice Chen", "role": "User"},
        ],
        now_ms=1000,
    )
    ext_members = [
        {"mri": SELF_MRI, "display_name": "Bob", "role": "Admin"},
        {"mri": OTHER_MRI, "display_name": "Alice Chen", "role": "User", "is_external": 1},
    ] + [
        {"mri": f"8:orgid:00000000-0000-0000-0000-{i:012d}", "display_name": f"Member {i}", "role": "User"}
        for i in range(1, 12)
    ]
    repo.replace_conversation_members(
        ACCOUNT_ID,
        "19:extgroup@thread.v2",
        ext_members,
        now_ms=1000,
    )

    repo.ingest_raw_messages(
        "19:dm1@unq.gbl.spaces",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "5000",
                "version": "5000",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "RichText/Html",
                "originalarrivaltime": "2026-01-20T10:00:00.000Z",
                "content": "<p>Can we ship v2 today?</p>",
                "properties": {},
            }
        ],
    )
    repo.upsert_digest(
        account_id=ACCOUNT_ID,
        conversation_id="19:dm1@unq.gbl.spaces",
        first_message_id=5000,
        last_message_id=5000,
        member_message_ids=[5000],
        segmenter_version=1,
        status="open",
        ai_summary="Alice asked if v2 can ship today.",
        ai_topics=[{"title": "Release", "messageIds": [5000]}],
        citations=[{"messageId": 5000, "senderName": "Alice Chen"}],
        now_ms=2000,
    )
    repo.upsert_attention_open(
        account_id=ACCOUNT_ID,
        conversation_id="19:dm1@unq.gbl.spaces",
        trigger_message_id=5000,
        reason="direct_question",
        now_ms=2000,
    )

    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", SECRET)
    bridge = _FakeM3Bridge()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=True)

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_outbound_store] = lambda: store
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, store, bridge, cfg, Path(teams_db.db_path)

    for dep in (get_settings, get_teams_repo, get_teams_outbound_store, get_teams_bridge_client):
        app.dependency_overrides.pop(dep, None)


def test_m3_endpoints_require_auth(m3_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _, _, _ = m3_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    for method, path in [
        ("GET", "/api/teams/conversations/19:dm1@unq.gbl.spaces/digests"),
        ("GET", "/api/teams/attention"),
        ("POST", "/api/teams/attention/1/dismiss"),
        ("POST", "/api/teams/attention/1/resolve"),
        ("POST", "/api/teams/attention/1/snooze"),
        ("POST", "/api/teams/proposals"),
        ("POST", "/api/teams/proposals/out-1/approve"),
        ("POST", "/api/teams/send-approved"),
        ("POST", "/api/teams/conversations/19:dm1@unq.gbl.spaces/watch"),
    ]:
        r = client.request(method, path)
        assert r.status_code in (401, 403), f"{method} {path} must require auth"


def test_digests_attention_and_watch(m3_env) -> None:
    client, _, _, _, _, _ = m3_env

    # Digests
    r_dig = client.get("/api/teams/conversations/19:dm1@unq.gbl.spaces/digests")
    assert r_dig.status_code == 200
    d_dig = r_dig.json()["data"]
    assert len(d_dig["items"]) == 1
    assert d_dig["items"][0]["aiSummary"] == "Alice asked if v2 can ship today."
    assert d_dig["items"][0]["citations"][0]["messageId"] == 5000

    # Watch toggle promotes mentions_only -> full and reflects on detail
    r_watch = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/watch",
        json={"watched": True},
    )
    assert r_watch.status_code == 200
    assert r_watch.json()["data"]["watched"] is True
    assert r_watch.json()["data"]["syncPolicyEffective"] == "full"

    r_det = client.get("/api/teams/conversations/19:dm1@unq.gbl.spaces")
    assert r_det.status_code == 200
    assert r_det.json()["data"]["isWatched"] is True

    # Attention list + snooze + dismiss
    r_att = client.get("/api/teams/attention?state=open")
    assert r_att.status_code == 200
    items = r_att.json()["data"]["items"]
    assert len(items) == 1
    att_id = items[0]["id"]
    assert items[0]["reason"] == "direct_question"
    assert items[0]["teamsWebUrl"].startswith("https://teams.microsoft.com/")

    r_snz = client.post(f"/api/teams/attention/{att_id}/snooze", json={"minutes": 30})
    assert r_snz.status_code == 200
    assert r_snz.json()["data"]["state"] == "snoozed"

    r_dis = client.post(f"/api/teams/attention/{att_id}/dismiss")
    assert r_dis.status_code == 200
    assert r_dis.json()["data"]["state"] == "dismissed"


def test_resolve_attention_marks_answered_and_clears_open_and_today(m3_env) -> None:
    client, _, _, _, _, _ = m3_env

    r_att = client.get("/api/teams/attention?state=open")
    assert r_att.status_code == 200
    items = r_att.json()["data"]["items"]
    assert len(items) == 1
    att_id = items[0]["id"]

    r_res = client.post(f"/api/teams/attention/{att_id}/resolve")
    assert r_res.status_code == 200
    assert r_res.json()["data"]["state"] == "answered"

    r_open_after = client.get("/api/teams/attention?state=open")
    assert r_open_after.status_code == 200
    assert r_open_after.json()["data"]["items"] == []

    r_today = client.get("/api/today")
    assert r_today.status_code == 200
    assert r_today.json()["data"]["teamsAttention"] == []


def test_proposals_create_and_approve_with_audience_floor(m3_env) -> None:
    client, _, _, bridge, _, _ = m3_env

    # Reject forbidden @everyone on agent proposal (Floor #5)
    r_bad_m = client.post(
        "/api/teams/proposals",
        json={
            "conversationId": "19:extgroup@thread.v2",
            "bodyMarkdown": "Ping everyone",
            "mentions": [{"mentionType": "everyone", "mri": "everyone", "displayName": "Everyone"}],
        },
    )
    assert r_bad_m.status_code == 403
    assert r_bad_m.json()["error"]["code"] == "E_AGENT_MENTION_FORBIDDEN"

    # Reject attachments on agent proposal (Floor #7)
    r_bad_att = client.post(
        "/api/teams/proposals",
        json={
            "conversationId": "19:extgroup@thread.v2",
            "bodyMarkdown": "See file",
            "attachments": [{"stageId": "stg-1", "sha256": "a" * 64}],
        },
    )
    assert r_bad_att.status_code == 403
    assert r_bad_att.json()["error"]["code"] == "E_AGENT_ATTACHMENTS_FORBIDDEN"

    # Valid agent proposal on large/external conversation
    r_prop = client.post(
        "/api/teams/proposals",
        json={
            "conversationId": "19:extgroup@thread.v2",
            "bodyMarkdown": "Draft reply for Partner Sync",
            "readSources": ["19:dm1@unq.gbl.spaces"],
            "originRunId": "run-123",
        },
    )
    assert r_prop.status_code == 200
    prop = r_prop.json()["data"]
    assert prop["status"] == "proposed"
    assert prop["origin"] == "agent"
    assert bridge.calls == []

    # Approve without audienceConfirmed on large/external conv -> 403 Floor #8
    r_unconf = client.post(
        f"/api/teams/proposals/{prop['outboundId']}/approve",
        json={"delaySeconds": 0, "audienceConfirmed": False},
    )
    assert r_unconf.status_code == 403
    assert r_unconf.json()["error"]["code"] == "E_AUDIENCE_CONFIRM_REQUIRED"

    # Approve without crossConversationConfirmed when readSources differs -> 403 E_CROSS_CONVERSATION_CONFIRM_REQUIRED (P1-05)
    r_nocross = client.post(
        f"/api/teams/proposals/{prop['outboundId']}/approve",
        json={"delaySeconds": 0, "audienceConfirmed": True},
    )
    assert r_nocross.status_code == 403
    assert r_nocross.json()["error"]["code"] == "E_CROSS_CONVERSATION_CONFIRM_REQUIRED"

    # Approve with audienceConfirmed=True & crossConversationConfirmed=True -> sends immediately
    r_app = client.post(
        f"/api/teams/proposals/{prop['outboundId']}/approve",
        json={
            "delaySeconds": 0,
            "audienceConfirmed": True,
            "crossConversationConfirmed": True,
        },
    )
    assert r_app.status_code == 200
    assert r_app.json()["data"]["status"] == "sent"
    assert len(bridge.calls) == 1


def test_send_approved_double_guard_and_all_security_floors(m3_env) -> None:
    client, _, _, bridge, _, _ = m3_env
    conv_id = "19:extgroup@thread.v2"
    body_md = "Status update: https://example.com/release"
    mentions = [{"mentionType": "person", "mri": OTHER_MRI, "displayName": "Alice Chen"}]
    expires_at = int(time.time() * 1000) + 60_000

    def _signed_payload(
        *,
        idem: str,
        conv: str = conv_id,
        body: str = body_md,
        m_list: list[dict[str, Any]] | None = None,
        att_list: list[dict[str, Any]] | None = None,
        exp: int = expires_at,
        audience_confirmed: bool = True,
        cross_confirmed: bool = True,
        read_sources: list[str] | None = None,
        proposed_id: str | None = None,
        override_token: str | None = None,
        override_hash: str | None = None,
        include_context_hash: bool = True,
    ) -> dict[str, Any]:
        ms = mentions if m_list is None else m_list
        atts = [] if att_list is None else att_list
        rs = read_sources if read_sources is not None else ["19:dm1@unq.gbl.spaces"]
        req_aud = conv == conv_id
        cross_warn = bool(rs and any(s != conv for s in rs))
        ctx_hash = (
            hash_teams_approval_context(
                account_id=ACCOUNT_ID,
                conversation_id=conv,
                read_sources=rs,
                requires_audience_confirm=req_aud,
                audience_confirmed=audience_confirmed,
                cross_conversation_warning=cross_warn,
                cross_conversation_confirmed=cross_confirmed,
            )
            if include_context_hash
            else None
        )
        chash = override_hash or hash_teams_outbound(conv, None, 5000, body, ms, atts)
        tok = override_token or sign_teams_approval_token(
            SECRET, chash, idem, exp, context_hash=ctx_hash
        )
        payload = {
            "conversationId": conv,
            "quotedMessageId": 5000,
            "bodyMarkdown": body,
            "mentions": ms,
            "attachments": atts,
            "readSources": rs,
            "origin": "agent",
            "proposedOutboundId": proposed_id,
            "contentHash": chash,
            "idempotencyKey": idem,
            "approvalToken": tok,
            "expiresAt": exp,
            "audienceConfirmed": audience_confirmed,
            "crossConversationConfirmed": cross_confirmed,
            "delaySeconds": 0,
        }
        if ctx_hash is not None:
            payload["approvalContextHash"] = ctx_hash
        return payload

    # 0. Missing approvalContextHash / missing crossConversationConfirmed fail closed (P1-05)
    r_no_ctx = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-no-ctx", include_context_hash=False),
    )
    assert r_no_ctx.status_code == 400
    assert r_no_ctx.json()["error"]["code"] == "E_SEND_INVALID"

    r_no_cross = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-no-cross", cross_confirmed=False),
    )
    assert r_no_cross.status_code == 403
    assert r_no_cross.json()["error"]["code"] == "E_CROSS_CONVERSATION_CONFIRM_REQUIRED"

    # 1. Bad signature rejected (Floor #2)
    r_bad_sig = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-bad-sig", override_token="0" * 64),
    )
    assert r_bad_sig.status_code == 403
    assert r_bad_sig.json()["error"]["code"] == "E_SEND_BAD_SIGNATURE"

    # 2. Expired token rejected
    r_exp = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-exp", exp=int(time.time() * 1000) - 1000),
    )
    assert r_exp.status_code == 403
    assert r_exp.json()["error"]["code"] == "E_SEND_EXPIRED"

    # 3. Payload hash mismatch rejected
    tampered = _signed_payload(idem="idem-tamper")
    tampered["bodyMarkdown"] = "Tampered text"
    assert client.post("/api/teams/send-approved", json=tampered).status_code == 403

    # 4. Target pinning mismatch against proposedOutboundId (Floor #1)
    r_prop = client.post(
        "/api/teams/proposals",
        json={"conversationId": "19:dm1@unq.gbl.spaces", "bodyMarkdown": "Original"},
    )
    prop_id = r_prop.json()["data"]["outboundId"]
    r_pin = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-pin", proposed_id=prop_id),
    )
    assert r_pin.status_code == 403
    assert r_pin.json()["error"]["code"] == "E_TARGET_PIN_MISMATCH"

    # 5. Unconfirmed large/external audience rejected (Floor #8)
    r_aud = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-aud", audience_confirmed=False),
    )
    assert r_aud.status_code == 403
    assert r_aud.json()["error"]["code"] == "E_AUDIENCE_CONFIRM_REQUIRED"

    # 6. Valid send passes all 10 floors, returns crossConversationWarning + detectedUrls
    r_ok = client.post("/api/teams/send-approved", json=_signed_payload(idem="idem-ok-1"))
    assert r_ok.status_code == 200
    d_ok = r_ok.json()["data"]
    assert d_ok["sent"] is True
    assert d_ok["status"] == "sent"
    assert d_ok["crossConversationWarning"] is True
    assert d_ok["detectedUrls"] == ["https://example.com/release"]
    assert d_ok["requiresAudienceConfirm"] is True
    assert d_ok["audienceConfirmed"] is True
    assert len(bridge.calls) == 1

    # 7. Replay with same idempotencyKey (even with new body) rejected (409 E_SEND_ALREADY_SENT)
    r_rep = client.post(
        "/api/teams/send-approved",
        json=_signed_payload(idem="idem-ok-1", body="Different body replaying same key"),
    )
    assert r_rep.status_code == 409
    assert r_rep.json()["error"]["code"] == "E_SEND_ALREADY_SENT"

    # 8. Duplicate body with fresh key rejected (409 E_DUPLICATE_CONTENT, Floor #9)
    r_dup = client.post("/api/teams/send-approved", json=_signed_payload(idem="idem-ok-2"))
    assert r_dup.status_code == 409
    assert r_dup.json()["error"]["code"] == "E_DUPLICATE_CONTENT"


def test_today_includes_teams_attention_when_enabled_only(m3_env, tmp_path: Path) -> None:
    client, _, _, _, cfg, _ = m3_env

    # Enabled + DB exists -> includes open teamsAttention item
    r1 = client.get("/api/today")
    assert r1.status_code == 200
    att = r1.json()["data"]["teamsAttention"]
    assert len(att) == 1
    assert att[0]["conversationId"] == "19:dm1@unq.gbl.spaces"
    assert att[0]["triggerMessageId"] == 5000

    # Disabled -> empty teamsAttention
    cfg.teams_enabled = False
    r2 = client.get("/api/today")
    assert r2.status_code == 200
    assert r2.json()["data"]["teamsAttention"] == []

    # Missing teams_store.db -> empty teamsAttention, zero error, no file created
    cfg.teams_enabled = True
    empty_sync = tmp_path / "other" / "sync_store.db"
    empty_sync.parent.mkdir(parents=True, exist_ok=True)
    SyncStore(str(empty_sync))
    cfg.sync_store_db_path = str(empty_sync)
    r3 = client.get("/api/today")
    assert r3.status_code == 200
    assert r3.json()["data"]["teamsAttention"] == []
    assert not Path(teams_db_for(str(empty_sync))).exists()


def test_app_installs_teams_resource_resolver_and_rejects_episode(m3_env) -> None:
    _, _, _, _, _, teams_db_path = m3_env
    app_src = (Path(__file__).resolve().parents[2] / "src" / "api" / "app.py").read_text(
        encoding="utf-8"
    )
    assert "install_teams_resolver" in app_src

    set_teams_resource_resolver(make_teams_resource_resolver(teams_db_path))
    try:
        assert msteams_resource_available("thread", "conv:19:dm1@unq.gbl.spaces") is True
        assert msteams_resource_available("doc", "msg:19:dm1@unq.gbl.spaces/5000") is True
        assert msteams_resource_available("doc", "msg:19:dm1@unq.gbl.spaces/99999") is False
        assert msteams_resource_available("thread", "episode:42") is False
        assert TEAMS_PROVIDER == "msteams"
    finally:
        set_teams_resource_resolver(None)


def test_digest_settings_roundtrip_and_on_demand_generate_route(
    m3_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, repo, _, _, _, _ = m3_env
    from src.teams import digest as digest_mod

    # Defaults on status
    st0 = client.get("/api/teams/status")
    assert st0.status_code == 200
    assert st0.json()["data"]["digestEnabled"] is False
    assert st0.json()["data"]["digestModel"] == "claude-haiku-4-5"

    # Settings update round-trip
    upd = client.post(
        "/api/teams/settings",
        json={"digestEnabled": True, "digestModel": "claude-haiku-4-5"},
    )
    assert upd.status_code == 200
    assert upd.json()["data"]["digestEnabled"] is True
    assert upd.json()["data"]["digestModel"] == "claude-haiku-4-5"

    # Seed messages in DM conversation and stub LLM call
    repo.ingest_raw_messages(
        "19:dm1@unq.gbl.spaces",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "5100",
                "version": "5100",
                "from": OTHER_MRI,
                "imdisplayname": "Alice Chen",
                "messagetype": "Text",
                "originalarrivaltime": "5100",
                "content": "Please confirm API schema freeze.",
            }
        ],
        now_ms=5100,
    )

    seen_models: list[str] = []

    async def _fake_summarize(seg, seg_msgs, *, conv_title="", model="", client=None, **_kw):
        seen_models.append(model)
        return {
            "ai_summary": "Alice asked to confirm API schema freeze.",
            "topics": [
                {"title": "Schema Freeze", "summary": "Confirm readiness", "message_ids": [5100]}
            ],
            "citations": [
                {"messageId": 5100, "senderName": "Alice Chen", "sentAtMs": 5100}
            ],
        }

    monkeypatch.setattr(digest_mod, "summarize_segment_with_llm", _fake_summarize)

    gen = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/digests/generate",
        json={"unreadAfterId": 5000, "force": False},
    )
    assert gen.status_code == 200
    assert seen_models == ["claude-haiku-4-5"]
    items = gen.json()["data"]["items"]
    assert len(items) == 1
    assert items[0]["digestKind"] == "unread"
    assert items[0]["lastMessageId"] == 5100
    assert items[0]["aiSummary"] == "Alice asked to confirm API schema freeze."
    assert items[0]["citations"] == [
        {"messageId": 5100, "senderName": "Alice Chen", "sentAtMs": 5100}
    ]

    # Disabled aiPolicy returns 409 E_AI_POLICY_DISABLED
    pol = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/policy",
        json={"aiPolicy": "disabled"},
    )
    assert pol.status_code == 200
    gen_dis = client.post(
        "/api/teams/conversations/19:dm1@unq.gbl.spaces/digests/generate",
        json={},
    )
    assert gen_dis.status_code == 409
    assert gen_dis.json()["error"]["code"] == "E_AI_POLICY_DISABLED"
