"""Tests for TeamsSyncWorker: zero-network gates, adaptive intervals, Q7 policies, delta/activity/backfill."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from src.teams.bridge_client import TeamsBridgeClient
from src.teams.constants import BACKFILL_MAX_REQUESTS
from src.teams.db import TeamsDb
from src.teams.people_resolver import TeamsPeopleResolver
from src.teams.repository import TeamsRepository
from src.teams.sync_worker import (
    TeamsSyncWorker,
    compute_default_sync_policy,
    compute_poll_interval,
)


def test_adaptive_intervals_and_default_policies() -> None:
    assert compute_poll_interval("foreground_teams") == 15.0
    assert compute_poll_interval("foreground_other") == 30.0
    assert compute_poll_interval("background") == 60.0
    assert compute_poll_interval("idle_or_battery") == 300.0
    assert compute_poll_interval("sleep") is None

    # Q7 + group usability default sync policies
    assert compute_default_sync_policy(chat_type="oneOnOne") == "full"
    assert compute_default_sync_policy(chat_type="notes") == "full"
    assert compute_default_sync_policy(chat_type="group", member_count=80, is_pinned=True) == "full"
    assert compute_default_sync_policy(chat_type="group", member_count=80, is_favorite=True) == "full"
    assert compute_default_sync_policy(chat_type="group", member_count=0, spoke_within_30d=False) == "full"
    assert compute_default_sync_policy(chat_type="group", member_count=50, spoke_within_30d=False) == "full"
    assert compute_default_sync_policy(chat_type="group", member_count=80, spoke_within_30d=True) == "full"
    assert compute_default_sync_policy(chat_type="group", member_count=80, spoke_within_30d=False) == "mentions_only"
    assert compute_default_sync_policy(chat_type="meeting", member_count=10, active_within_30d=True) == "full"
    assert compute_default_sync_policy(chat_type="meeting", member_count=25, active_within_30d=True) == "mentions_only"
    assert compute_default_sync_policy(chat_type="channel", is_followed=False) == "mentions_only"
    assert compute_default_sync_policy(chat_type="channel", is_followed=True) == "full"
    assert compute_default_sync_policy(chat_type="oneOnOne", is_muted=True) == "metadata_only"
    assert compute_default_sync_policy(chat_type="group", is_hidden=True) == "metadata_only"


@pytest.mark.asyncio
async def test_sync_worker_zero_outbound_when_disabled_paused_or_unauth(tmp_path: Path) -> None:
    calls: list[str] = []

    def make_handler(auth_state: str, sync_paused: bool):
        def handler(request: httpx.Request) -> httpx.Response:
            calls.append(request.url.path)
            if request.url.path == "/internal/v1/health":
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {
                            "status": "ok",
                            "authState": auth_state,
                            "syncPaused": sync_paused,
                            "circuitState": "CLOSED",
                            "account": {
                                "tenantId": "tid-1",
                                "userMri": "8:orgid:1111",
                            },
                        },
                    },
                )
            raise AssertionError(f"Unexpected outbound route called: {request.url.path}")
        return handler

    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))

    # 1. teams_enabled=False -> not even /health
    bridge1 = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(make_handler("OK", False)))
    w1 = TeamsSyncWorker(cfg=SimpleNamespace(teams_enabled=False), repo=repo, bridge=bridge1)
    res1 = await w1.run_once()
    assert res1["status"] == "disabled"
    assert calls == []
    await bridge1.aclose()

    # 2. authState=AUTH_REQUIRED -> /health only, 0 upstream routes
    calls.clear()
    bridge2 = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(make_handler("AUTH_REQUIRED", False)))
    w2 = TeamsSyncWorker(cfg=SimpleNamespace(teams_enabled=True), repo=repo, bridge=bridge2)
    res2 = await w2.run_once()
    assert res2["status"] == "auth_blocked"
    assert calls == ["/internal/v1/health"]
    await bridge2.aclose()

    # 3. syncPaused=True -> /health only, 0 upstream routes
    calls.clear()
    bridge3 = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(make_handler("OK", True)))
    w3 = TeamsSyncWorker(cfg=SimpleNamespace(teams_enabled=True), repo=repo, bridge=bridge3)
    res3 = await w3.run_once()
    assert res3["status"] == "paused"
    assert calls == ["/internal/v1/health"]
    await bridge3.aclose()


@pytest.mark.asyncio
async def test_sync_worker_delta_activity_and_backfill_budget(tmp_path: Path) -> None:
    requests_log: list[tuple[str, str]] = []
    now = 1_770_000_000_000

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        prio = request.url.params.get("priority", "")
        requests_log.append((path, prio))

        if path == "/internal/v1/health":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "status": "ok",
                        "authState": "OK",
                        "syncPaused": False,
                        "circuitState": "CLOSED",
                        "account": {
                            "tenantId": "tid-1",
                            "userMri": "8:orgid:1111",
                            "email": "bob@example.com",
                            "displayName": "Bob",
                        },
                    },
                },
            )
        if path == "/internal/v1/conversations":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "conversations": [
                            {
                                "id": "19:dm1@unq.gbl.spaces",
                                "threadProperties": {"productThreadType": "OneOnOne"},
                                "lastMessage": {"id": str(now), "originalarrivaltime": str(now)},
                            },
                            {
                                "id": "19:biggroup@thread.v2",
                                "threadProperties": {"productThreadType": "Group", "memberCount": 80},
                                "lastMessage": {"id": "6000", "originalarrivaltime": str(now)},
                            },
                        ]
                    },
                },
            )
        if path == "/internal/v1/conversations/19:dm1@unq.gbl.spaces/messages":
            if prio == "p2":
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {
                            "messages": [
                                {
                                    "id": str(now - 2 * 86_400_000),
                                    "version": str(now - 2 * 86_400_000),
                                    "from": "8:orgid:2222",
                                    "imdisplayname": "Alice",
                                    "messagetype": "Text",
                                    "content": "Earlier DM",
                                }
                            ],
                            "_metadata": {"backwardLink": None},
                        },
                    },
                )
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "messages": [
                            {
                                "id": str(now),
                                "version": str(now),
                                "from": "8:orgid:2222",
                                "imdisplayname": "Alice",
                                "messagetype": "RichText/Html",
                                "content": "<p>Latest DM</p>",
                            }
                        ],
                        "_metadata": {"syncState": "sync-tok-1"},
                    },
                },
            )
        if path == "/internal/v1/activity-feed":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "messages": [
                            {
                                "id": "9001",
                                "version": "9001",
                                "conversationid": "48:notifications",
                                "clumpId": "nr:system:clump:Reactions",
                                "messagetype": "Text",
                                "content": "",
                                "properties": {
                                    "activity": {
                                        "activityType": "mentionInChat",
                                        "sourceThreadId": "19:biggroup@thread.v2",
                                        "sourceMessageId": "6000",
                                        "sourceUserId": "8:orgid:3333",
                                    }
                                },
                            }
                        ],
                        "_metadata": {"syncState": "act-tok-1"},
                    },
                },
            )
        if path == "/internal/v1/conversations/19:biggroup@thread.v2/messages/6000":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "id": "6000",
                        "version": "6000",
                        "conversationid": "19:biggroup@thread.v2",
                        "from": "8:orgid:3333",
                        "imdisplayname": "Carol",
                        "messagetype": "Text",
                        "content": "@Bob check biggroup",
                        "properties": {
                            "mentions": json.dumps(
                                [{"mri": "8:orgid:1111", "mentionType": "person", "displayName": "Bob"}]
                            )
                        },
                    },
                },
            )
        if path == "/internal/v1/profiles/resolve":
            body = json.loads(request.content.decode("utf-8"))
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "profiles": [
                            {"mri": m, "displayName": f"Name {m}", "email": f"{m.split(':')[-1]}@example.com"}
                            for m in body["mris"]
                        ]
                    },
                },
            )
        raise AssertionError(f"Unexpected path: {path}")

    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    people = TeamsPeopleResolver(repo, bridge)
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None),
        repo=repo,
        bridge=bridge,
        people_resolver=people,
        backfill_min_spacing_sec=12.0,
        backfill_max_requests=BACKFILL_MAX_REQUESTS,
    )

    # Cycle 1: 1 conversations probe + delta ONLY for full DM (NOT biggroup mentions_only) + activity pointer + 1 backfill + profile resolve
    res = await worker.run_once(now_ms=now)
    assert res["status"] == "ok"
    assert res["delta_fetches"] == 1
    assert res["messages_ingested"] == 2  # DM 5000 + biggroup 6000 from activity pointer
    assert res["backfill_ran"] is True

    # Verify biggroup delta was NOT fetched directly (only 6000 via activity pointer)
    assert ("/internal/v1/conversations/19:biggroup@thread.v2/messages", "p1") not in requests_log
    assert repo.get_message("19:dm1@unq.gbl.spaces", now, "tid-1:8:orgid:1111") is not None
    assert repo.get_message("19:biggroup@thread.v2", 6000, "tid-1:8:orgid:1111") is not None
    assert repo.get_message("19:dm1@unq.gbl.spaces", now - 2 * 86_400_000, "tid-1:8:orgid:1111") is not None

    # Cycle 2 immediately: unchanged DM -> 0 delta fetches, backfill budget spacing respected
    requests_log.clear()
    res2 = await worker.run_once(now_ms=now + 1000)
    assert res2["delta_fetches"] == 0
    assert res2["backfill_ran"] is False
    assert [p for p, _ in requests_log if p == "/internal/v1/conversations"] == ["/internal/v1/conversations"]
    await bridge.aclose()


@pytest.mark.asyncio
async def test_sync_worker_dynamic_enable_progress_and_one_on_one_name_resolution(tmp_path: Path) -> None:
    """TeamsSyncWorker honors runtime teams_sync_state('teams.enabled') even when cfg.teams_enabled=False."""
    now = 1_770_000_000_000
    other_guid = "22222222-2222-2222-2222-222222222222"
    self_guid = "11111111-1111-1111-1111-111111111111"
    conv_id = f"19:{self_guid}_{other_guid}@unq.gbl.spaces"

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/internal/v1/health":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "status": "ok",
                        "authState": "OK",
                        "syncPaused": False,
                        "circuitState": "CLOSED",
                        "account": {"tenantId": "tid-1", "userMri": f"8:orgid:{self_guid}"},
                    },
                },
            )
        if path == "/internal/v1/conversations":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "conversations": [
                            {
                                "id": conv_id,
                                "threadProperties": {"productThreadType": "OneOnOne"},
                                "lastMessage": {
                                    "id": str(now),
                                    "originalarrivaltime": str(now),
                                    "from": f"8:orgid:{self_guid}",
                                },
                            }
                        ]
                    },
                },
            )
        if path.endswith("/messages"):
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "messages": [
                            {
                                "id": str(now),
                                "version": str(now),
                                "from": f"8:orgid:{self_guid}",
                                "imdisplayname": "Me",
                                "messagetype": "Text",
                                "content": "Hi there",
                            }
                        ],
                        "_metadata": {"syncState": "tok-1"},
                    },
                },
            )
        if path == "/internal/v1/activity-feed":
            return httpx.Response(200, json={"ok": True, "data": {"messages": []}})
        if path == "/internal/v1/profiles/resolve":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "profiles": [
                            {
                                "mri": f"8:orgid:{other_guid}",
                                "displayName": "Alice Colleague",
                                "email": "alice@example.com",
                            }
                        ]
                    },
                },
            )
        raise AssertionError(f"Unexpected path: {path}")

    db_path = str(tmp_path / "teams_store.db")
    cfg = SimpleNamespace(teams_enabled=False, teams_retention_days=None, sync_store_db_path=str(tmp_path / "sync.db"))
    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(cfg=cfg, db_path=db_path, bridge=bridge, lazy_people_resolver=True)

    # Disabled cleanly before teams_store.db exists
    assert worker._is_enabled() is False
    assert not Path(db_path).exists()

    # User flips toggle in UI -> stored in teams_sync_state("teams.enabled") = "true"
    repo = TeamsRepository(TeamsDb(db_path))
    repo.set_sync_state("teams.enabled", "true")
    assert worker._is_enabled() is True

    res = await worker.run_once(now_ms=now, show_discovering=True)
    assert res["status"] == "ok"
    assert res["messages_ingested"] == 1

    progress_raw = repo.get_sync_state("teams.sync_progress_json")
    assert progress_raw is not None
    progress = json.loads(progress_raw)
    assert progress["phase"] == "idle"
    assert progress["conversationsTotal"] == 1
    assert progress["conversationsSynced"] == 1
    assert progress["messagesSynced"] == 1
    assert repo.get_sync_state("teams.last_sync_at_ms") is not None

    convs = repo.list_conversations(f"tid-1:8:orgid:{self_guid}")
    assert len(convs) == 1
    assert convs[0]["resolved_display_name"] == "Alice Colleague"
    await bridge.aclose()


@pytest.mark.asyncio
async def test_virtual_48_streams_excluded_and_purged(tmp_path: Path) -> None:
    now = 1_770_000_000_000
    acct = "tid-1:8:orgid:1111"
    db_path = str(tmp_path / "teams_store.db")
    repo = TeamsRepository(TeamsDb(db_path))
    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri="8:orgid:1111")
    repo.set_sync_state("teams.enabled", "true")

    # Pre-seed stale 48:mentions and 48:calllogs virtual streams + messages + 48:notes
    for cid, ctype in (("48:mentions", "group"), ("48:calllogs", "group"), ("48:notes", "notes")):
        repo.upsert_conversation(
            {
                "account_id": acct,
                "conversation_id": cid,
                "chat_type": ctype,
                "display_name": "",
                "sync_policy_effective": "full",
            },
            now_ms=now,
        )
        repo.ingest_raw_messages(
            cid,
            acct,
            "8:orgid:1111",
            [{"id": "1001", "version": "1001", "from": "8:orgid:2222", "messagetype": "Text", "content": "hi"}],
            now_ms=now,
        )

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/internal/v1/health":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "status": "ok",
                        "authState": "OK",
                        "syncPaused": False,
                        "circuitState": "CLOSED",
                        "account": {"tenantId": "tid-1", "userMri": "8:orgid:1111"},
                    },
                },
            )
        if path == "/internal/v1/conversations":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "conversations": [
                            {"id": "48:mentions", "threadProperties": {"productThreadType": "Group"}},
                            {"id": "48:calllogs", "threadProperties": {"productThreadType": "Group"}},
                            {"id": "48:notes", "threadProperties": {"productThreadType": "Notes"}},
                        ]
                    },
                },
            )
        if path == "/internal/v1/conversations/48:notes/messages":
            return httpx.Response(200, json={"ok": True, "data": {"messages": [], "_metadata": {"syncState": "s1"}}})
        if path == "/internal/v1/activity-feed":
            return httpx.Response(200, json={"ok": True, "data": {"messages": []}})
        raise AssertionError(f"Unexpected path for virtual stream: {path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None), repo=repo, bridge=bridge)
    res = await worker.run_once(now_ms=now)
    assert res["status"] == "ok"

    convs = repo.list_conversations(acct, limit=50)
    assert [c["conversation_id"] for c in convs] == ["48:notes"]
    assert repo.get_conversation("48:mentions", acct) is None
    assert repo.get_conversation("48:calllogs", acct) is None
    await bridge.aclose()
