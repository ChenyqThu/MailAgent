"""Tests for TeamsSyncWorker: zero-network gates, adaptive intervals, Q7 policies, delta/activity/backfill."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from src.teams import sync_worker
from src.teams.bridge_client import TeamsBridgeClient
from src.teams.constants import (
    ACTIVITY_REPORT_TTL_MS,
    ACTIVITY_SYNC_STATE_KEY,
    BACKFILL_MAX_REQUESTS,
)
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


def _idle_worker(tmp_path: Path) -> tuple[TeamsRepository, TeamsSyncWorker]:
    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True),
        repo=repo,
        bridge=TeamsBridgeClient(port=18790),
    )
    return repo, worker


def _report_activity(repo: TeamsRepository, state: str, *, age_ms: int = 0) -> None:
    at_ms = int(time.time() * 1000) - age_ms
    repo.set_sync_state(ACTIVITY_SYNC_STATE_KEY, json.dumps({"state": state, "atMs": at_ms}))


def test_poll_interval_follows_reported_activity_until_it_goes_stale(tmp_path: Path) -> None:
    repo, worker = _idle_worker(tmp_path)
    assert worker.activity_state_provider() == "background"
    _report_activity(repo, "foreground_teams")
    assert worker.activity_state_provider() == "foreground_teams"
    _report_activity(repo, "foreground_teams", age_ms=ACTIVITY_REPORT_TTL_MS + 1000)
    assert worker.activity_state_provider() == "background"
    repo.set_sync_state(ACTIVITY_SYNC_STATE_KEY, "not json")
    assert worker.activity_state_provider() == "background"


@pytest.mark.asyncio
async def test_opening_teams_cuts_short_a_background_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, worker = _idle_worker(tmp_path)
    monkeypatch.setattr(sync_worker, "_ACTIVITY_CHECK_SEC", 0.01)
    monkeypatch.setattr(sync_worker, "POLL_INTERVAL_FOREGROUND_TEAMS_SEC", 0.05)

    waiting = asyncio.create_task(worker._wait_for_next_cycle())
    await asyncio.sleep(0.1)
    assert not waiting.done()
    _report_activity(repo, "foreground_teams")
    await asyncio.wait_for(waiting, timeout=2.0)


def _push_bridge(push: dict) -> TeamsBridgeClient:
    """Bridge whose push status is whatever ``push`` holds right now; an empty dict is an old bridge."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/internal/v1/push/status"
        if not push:
            return httpx.Response(404, json={"ok": False, "error": {"code": "NOT_FOUND"}})
        return httpx.Response(200, json={"ok": True, "data": push})

    return TeamsBridgeClient(port=18790, token="tok", transport=httpx.MockTransport(handler))


@pytest.mark.asyncio
async def test_push_cuts_short_a_wait_and_bursts_share_one_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, worker = _idle_worker(tmp_path)
    push = {"connected": True, "seq": 100}
    worker.bridge = _push_bridge(push)
    monkeypatch.setattr(sync_worker, "_ACTIVITY_CHECK_SEC", 0.01)
    monkeypatch.setattr(sync_worker, "PUSH_SYNC_MIN_GAP_SEC", 0.3)
    await asyncio.wait_for(worker._wait_for_next_cycle(), timeout=2.0)

    push["seq"] = 105
    waiting = asyncio.create_task(worker._wait_for_next_cycle())
    await asyncio.sleep(0.1)
    assert not waiting.done()
    push["seq"] = 108
    await asyncio.wait_for(waiting, timeout=2.0)

    waiting = asyncio.create_task(worker._wait_for_next_cycle())
    await asyncio.sleep(0.5)
    assert not waiting.done()
    push["seq"] = 109
    await asyncio.wait_for(waiting, timeout=2.0)


@pytest.mark.asyncio
async def test_polling_continues_when_push_is_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, worker = _idle_worker(tmp_path)
    worker.bridge = _push_bridge({})
    monkeypatch.setattr(sync_worker, "_ACTIVITY_CHECK_SEC", 0.01)
    monkeypatch.setattr(sync_worker, "POLL_INTERVAL_BACKGROUND_SEC", 0.2)

    started = time.monotonic()
    await asyncio.wait_for(worker._wait_for_next_cycle(), timeout=2.0)
    assert time.monotonic() - started >= 0.2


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


@pytest.mark.asyncio
async def test_sync_worker_48h_transcript_pull_candidates_and_linkage(tmp_path: Path) -> None:
    import sqlite3
    from src.library.service import LibraryService
    from src.mail.sync_store import SyncStore
    from src.matters.repository import MatterRepository
    from src.matters.resource_identity import set_teams_resource_resolver
    from src.matters.service import MatterService
    from src.teams.db import teams_db_for
    from src.teams.resource_resolver import make_teams_resource_resolver

    now = 1_770_000_000_000
    acct = "tid-1:8:orgid:1111"
    self_mri = "8:orgid:1111"
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)

    repo = TeamsRepository(teams_db_for(sync_path), sync_store_db_path=sync_path)
    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri=self_mri, display_name="Bob")

    # 1. Meeting ended via Event/Call within 48h
    m_call = "19:meeting_call@thread.v2"
    # 2. Meeting ended via linked calendar_event.dtend within 48h
    m_cal = "19:meeting_cal@thread.v2"
    # 3. Meeting ended > 48h ago (must NOT be picked)
    m_old = "19:meeting_old@thread.v2"
    # 4. Meeting forbidden (must NOT be picked)
    m_forb = "19:meeting_forb@thread.v2"
    # 5. Meeting with RichText/Media_CallTranscript but already in cooldown (must NOT be picked)
    m_cool = "19:meeting_cool@thread.v2"

    for cid, acc_status in (
        (m_call, "ok"),
        (m_cal, "ok"),
        (m_old, "ok"),
        (m_forb, "forbidden"),
        (m_cool, "ok"),
    ):
        repo.upsert_conversation(
            {
                "account_id": acct,
                "conversation_id": cid,
                "chat_type": "meeting",
                "display_name": f"Meeting {cid}",
                "sync_policy_effective": "full",
                "access_status": acc_status,
            },
            now_ms=now,
        )

    repo.ingest_raw_messages(
        m_call,
        acct,
        self_mri,
        [
            {
                "id": str(now - 3600_000),
                "version": str(now - 3600_000),
                "from": self_mri,
                "messagetype": "Event/Call",
                "originalarrivaltime": str(now - 3600_000),
                "content": '<partlist type="ended"><part><duration>600</duration></part></partlist>',
            }
        ],
        now_ms=now,
    )
    repo.ingest_raw_messages(
        m_old,
        acct,
        self_mri,
        [
            {
                "id": str(now - 60 * 3600_000),
                "version": str(now - 60 * 3600_000),
                "from": self_mri,
                "messagetype": "RichText/Media_CallTranscript",
                "originalarrivaltime": str(now - 60 * 3600_000),
                "content": "<p>transcript</p>",
            }
        ],
        now_ms=now,
    )
    repo.ingest_raw_messages(
        m_forb,
        acct,
        self_mri,
        [
            {
                "id": str(now - 1800_000),
                "version": str(now - 1800_000),
                "from": self_mri,
                "messagetype": "RichText/Media_CallTranscript",
                "originalarrivaltime": str(now - 1800_000),
                "content": "<p>transcript</p>",
            }
        ],
        now_ms=now,
    )
    repo.ingest_raw_messages(
        m_cool,
        acct,
        self_mri,
        [
            {
                "id": str(now - 1200_000),
                "version": str(now - 1200_000),
                "from": self_mri,
                "messagetype": "RichText/Media_CallTranscript",
                "originalarrivaltime": str(now - 1200_000),
                "content": "<p>transcript</p>",
            }
        ],
        now_ms=now,
    )
    repo.set_sync_state(f"transcript.checked.{acct}.{m_cool}", str(now - 60_000), now_ms=now)

    # Link m_cal to calendar_event ended 2h ago
    uid_cal = "uid-cal-48h-1"
    sconn = sqlite3.connect(sync_path)
    try:
        dt_end_sec = (now - 2 * 3600_000) / 1000.0
        sconn.execute(
            """
            INSERT INTO calendar_event (
                ical_uid, recurrence_id, sequence, calendar_name, summary,
                dtstart_utc, dtend_utc, ics_raw, source, last_synced_at,
                deleted_at, created_at, updated_at
            ) VALUES (?, NULL, 0, 'Calendar', 'Cal Meeting', ?, ?, NULL, 'caldav', ?, NULL, ?, ?)
            """,
            (uid_cal, dt_end_sec - 1800.0, dt_end_sec, dt_end_sec, dt_end_sec, dt_end_sec),
        )
        sconn.commit()
    finally:
        sconn.close()
    repo.upsert_meeting_link(ical_uid=uid_cal, thread_id=m_cal, link_source="manual", now_ms=now)

    cands = repo.list_recent_transcript_candidates(
        acct, since_ms=now - 48 * 3600_000, now_ms=now, limit=2
    )
    assert set(cands) == {m_call, m_cal}

    # Link m_call to an open Matter and verify run_once pulls transcripts -> Library -> Matter proposal
    matter_repo = MatterRepository(sync_path)
    matter_svc = MatterService(matter_repo, clock_ms=lambda: now)
    set_teams_resource_resolver(make_teams_resource_resolver(repo))
    try:
        matter = matter_svc.create_matter(
            {"title": "Meeting Matter"}, idempotency_key="mtg-m1", source="desktop_ui"
        )["matter"]
        matter_svc.add_resource(
            matter["public_id"],
            {"provider": "msteams", "kind": "thread", "external_key": f"conv:{m_call}"},
            expected_version=matter["version"],
            idempotency_key="mtg-link-1",
            source="desktop_ui",
        )
        lib_svc = LibraryService(
            str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path
        )

        transcript_paths: list[str] = []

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
                            "account": {"tenantId": "tid-1", "userMri": self_mri},
                        },
                    },
                )
            if path == "/internal/v1/conversations":
                return httpx.Response(200, json={"ok": True, "data": {"conversations": []}})
            if path == "/internal/v1/activity-feed":
                return httpx.Response(200, json={"ok": True, "data": {"messages": []}})
            if path == "/internal/v1/calendar/meetings":
                return httpx.Response(200, json={"ok": True, "data": {"meetings": []}})
            if path.endswith("/messages"):
                return httpx.Response(
                    200, json={"ok": True, "data": {"messages": [], "_metadata": {}}}
                )
            if path.endswith("/roster"):
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {"members": [{"id": self_mri, "friendlyName": "Bob"}]},
                    },
                )
            if path.startswith("/internal/v1/transcripts/"):
                transcript_paths.append(path)
                tid_str = path.rsplit("/", 1)[-1]
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {
                            "source": "working_set_files",
                            "threadId": tid_str,
                            "meetingTitle": f"Synced {tid_str}",
                            "recordingStartDateTime": "2026-02-01T10:00:00Z",
                            "recordingEndDateTime": "2026-02-01T10:30:00Z",
                            "entries": [
                                {
                                    "startOffset": "00:00:05.0000000",
                                    "endOffset": "00:00:10.0000000",
                                    "speakerDisplayName": "Bob",
                                    "text": "Action item confirmed.",
                                }
                            ],
                        },
                    },
                )
            raise AssertionError(f"Unexpected path: {path}")

        bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
        worker = TeamsSyncWorker(
            cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None, sync_store_db_path=sync_path),
            repo=repo,
            bridge=bridge,
            library_service=lib_svc,
            matter_repository=matter_repo,
        )
        res = await worker.run_once(now_ms=now)
        assert res["status"] == "ok"
        assert res["transcripts_synced"] == 2
        assert len(transcript_paths) == 2

        assert len(repo.list_transcripts_for_thread(m_call, acct)) == 1
        assert len(repo.list_transcripts_for_thread(m_cal, acct)) == 1
        with matter_repo.connect() as mconn:
            updates = [
                u
                for u in matter_repo.list_updates(mconn, matter["id"])
                if u["created_by_id"] == "teams_transcript"
            ]
            assert len(updates) == 1
            assert updates[0]["review_status"] == "pending"

        # 2nd run immediately: zero new transcript pulls
        transcript_paths.clear()
        res2 = await worker.run_once(now_ms=now + 5000)
        assert res2["transcripts_synced"] == 0
        assert transcript_paths == []
        await bridge.aclose()
    finally:
        set_teams_resource_resolver(None)


@pytest.mark.asyncio
async def test_sync_worker_file_archiving_contact_projection_and_digest_proposal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sqlite3
    import sys
    import types
    from src.contacts.service import upsert_contact_for_email
    from src.library.service import LibraryService
    from src.mail.sync_store import SyncStore
    from src.matters.repository import MatterRepository
    from src.matters.resource_identity import set_teams_resource_resolver
    from src.matters.service import MatterService
    from src.teams.digest import TeamsDigestEngine
    from src.teams.db import teams_db_for
    from src.teams.resource_resolver import make_teams_resource_resolver

    now = 1_770_000_000_000
    acct = "tid-1:8:orgid:1111"
    self_mri = "8:orgid:1111"
    alice_mri = "8:orgid:2222"
    conv_id = "19:linked_proj@thread.v2"

    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)
    repo = TeamsRepository(teams_db_for(sync_path), sync_store_db_path=sync_path)
    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri=self_mri, display_name="Bob")
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_id,
            "chat_type": "group",
            "display_name": "Project Phoenix",
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
        },
        now_ms=now - 200_000,
    )
    repo.ingest_raw_messages(
        conv_id,
        acct,
        self_mri,
        [
            {
                "id": str(now - 200_000),
                "version": str(now - 200_000),
                "from": alice_mri,
                "imdisplayname": "Alice",
                "messagetype": "Text",
                "originalarrivaltime": str(now - 200_000),
                "content": "Phoenix milestone A signed off.",
            }
        ],
        now_ms=now - 200_000,
    )
    repo.upsert_person_cache(
        [
            {
                "mri": alice_mri,
                "display_name": "Alice",
                "email": "alice@example.com",
                "department": "Engineering",
                "job_title": "Staff Engineer",
                "company_name": "Acme",
                "resolved_at_ms": now - 200_000,
            }
        ],
        now_ms=now - 200_000,
    )

    # Seed contact matching alice@example.com without department/role_title
    cconn = sqlite3.connect(sync_path)
    try:
        upsert_contact_for_email(cconn, email="alice@example.com", now=now, display_name="Alice")
        cconn.commit()
    finally:
        cconn.close()

    # Seed open matter linked to conv:<conv_id>
    matter_repo = MatterRepository(sync_path)
    matter_svc = MatterService(matter_repo, clock_ms=lambda: now)
    set_teams_resource_resolver(make_teams_resource_resolver(repo))
    try:
        matter = matter_svc.create_matter(
            {"title": "Phoenix Delivery"}, idempotency_key="phx-1", source="desktop_ui"
        )["matter"]
        matter_svc.add_resource(
            matter["public_id"],
            {"provider": "msteams", "kind": "thread", "external_key": f"conv:{conv_id}"},
            expected_version=matter["version"],
            idempotency_key="phx-link-1",
            source="desktop_ui",
        )

        lib_svc = LibraryService(
            str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path
        )

        # Stub optional src.teams.attachments_library module to verify lazy import & limit=5
        archive_calls: list[tuple[str | None, int]] = []

        class _StubAttLibService:
            def __init__(self, repo_arg, bridge_arg, lib_arg) -> None:
                self.r = repo_arg
                self.b = bridge_arg
                self.l = lib_arg

            async def archive_pending_files(self, *, account_id=None, limit=5):
                archive_calls.append((account_id, limit))
                return {"archived": 2}

        fake_mod = types.ModuleType("src.teams.attachments_library")
        fake_mod.TeamsAttachmentLibraryService = _StubAttLibService  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, "src.teams.attachments_library", fake_mod)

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
                            "account": {"tenantId": "tid-1", "userMri": self_mri},
                        },
                    },
                )
            if path == "/internal/v1/conversations":
                return httpx.Response(200, json={"ok": True, "data": {"conversations": []}})
            if path == "/internal/v1/activity-feed":
                return httpx.Response(200, json={"ok": True, "data": {"messages": []}})
            if path == "/internal/v1/calendar/meetings":
                return httpx.Response(200, json={"ok": True, "data": {"meetings": []}})
            if path.endswith("/messages"):
                return httpx.Response(
                    200, json={"ok": True, "data": {"messages": [], "_metadata": {}}}
                )
            if path.endswith("/roster"):
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {"members": [{"id": self_mri, "friendlyName": "Bob"}]},
                    },
                )
            raise AssertionError(f"Unexpected path: {path}")

        bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
        worker = TeamsSyncWorker(
            cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None, sync_store_db_path=sync_path),
            repo=repo,
            bridge=bridge,
            library_service=lib_svc,
            matter_repository=matter_repo,
        )

        res1 = await worker.run_once(now_ms=now)
        assert res1["status"] == "ok"
        assert res1["files_archived"] == 2
        assert archive_calls == [(acct, 5)]
        assert res1["contacts_projected"] >= 1
        assert repo.get_sync_state("contacts.last_projected_ms") == str(now)
        assert res1["digest_proposals"] == 1

        # Verify pending update + exact dedupe_key format in sync_store.db
        digests = repo.list_digests(conv_id, acct)
        assert len(digests) == 1
        digest_id = digests[0]["id"]
        with matter_repo.connect() as mconn:
            updates = [
                u
                for u in matter_repo.list_updates(mconn, matter["id"])
                if u["created_by_id"] == "teams_digest"
            ]
            assert len(updates) == 1
            assert updates[0]["review_status"] == "pending"
            ev = mconn.execute(
                "SELECT dedupe_key FROM matter_event WHERE update_id = ?",
                (updates[0]["id"],),
            ).fetchone()
            assert ev is not None
            assert ev["dedupe_key"] == f"msteams:digest_proposal:{matter['id']}:{digest_id}"

        # Idempotent re-invocation of propose_matter_updates_for_digest produces 0 duplicates
        engine = TeamsDigestEngine(repo, matter_repository=matter_repo, sync_store_db_path=sync_path)
        assert engine.propose_matter_updates_for_digest(digests[0], now_ms=now + 1000) == []

        # Second run within 6h throttles contact projection and produces 0 duplicate digest proposals
        res2 = await worker.run_once(now_ms=now + 60_000)
        assert res2["contacts_projected"] == 0
        assert repo.get_sync_state("contacts.last_projected_ms") == str(now)
        assert res2["digest_proposals"] == 0

        # Run after 6h triggers contact projection again
        res3 = await worker.run_once(now_ms=now + 6 * 3600_000 + 1000)
        assert repo.get_sync_state("contacts.last_projected_ms") == str(now + 6 * 3600_000 + 1000)
        assert res3["status"] == "ok"
        await bridge.aclose()
    finally:
        set_teams_resource_resolver(None)


def _seed_library_archive_for_att(
    lib_db_path: str,
    lib_root: Path,
    *,
    mount_id: int,
    att_id: int,
    rel_path: str,
    text_body: str,
) -> int:
    from src.library.db import LibraryDb  # noqa: PLC0415
    from src.library.repository import LibraryRepository  # noqa: PLC0415

    ldb = LibraryDb(lib_db_path)
    lrepo = LibraryRepository(ldb)
    lib_root.mkdir(parents=True, exist_ok=True)
    disk_file = lib_root / rel_path
    disk_file.parent.mkdir(parents=True, exist_ok=True)
    disk_file.write_text(text_body, encoding="utf-8")

    with ldb.transaction() as conn:
        fid = lrepo.insert_file(
            conn,
            mount_id=mount_id,
            rel_path=rel_path,
            rel_key=rel_path,
            parent_path=str(Path(rel_path).parent),
            filename=Path(rel_path).name,
            kind="text",
            size_bytes=len(text_body.encode("utf-8")),
            mtime=1_770_000_000.0,
            content_hash="abc",
            source="chat",
            source_ref=f"msteams:attachment:{att_id}",
            status="present",
            text_status="extracted",
            created_at=1_770_000_000.0,
            updated_at=1_770_000_000.0,
        )
        lrepo.upsert_text(
            conn,
            fid,
            filename=Path(rel_path).name,
            text=text_body,
            extractor="plain",
            source_hash="abc",
            truncated=False,
            extracted_at=1_770_000_000.0,
        )
        conn.execute(
            """
            INSERT INTO library_chunk (
                file_id, model, idx, char_start, char_end, text_hash, source_hash, vec, created_at
            ) VALUES (?, 'test-embed', 0, 0, ?, 'h0', 'abc', ?, 1770000000.0)
            """,
            (fid, len(text_body), b"\x00\x01\x02\x03"),
        )
        lrepo.insert_history(
            conn,
            file_id=fid,
            old_hash=None,
            new_hash="abc",
            content_snapshot=text_body,
            changed_by="system",
            change_note=f"msteams:attachment:{att_id}",
            created_at=1_770_000_000.0,
        )
    return fid


def test_tombstone_purges_archived_attachment_from_library_db(tmp_path: Path) -> None:
    from src.library.constants import MOUNT_MODES  # noqa: PLC0415
    from src.library.db import LibraryDb, library_db_for, library_root_for  # noqa: PLC0415
    from src.library.repository import LibraryRepository  # noqa: PLC0415
    from src.mail.sync_store import SyncStore  # noqa: PLC0415
    from src.teams.db import teams_db_for  # noqa: PLC0415

    sync_db = str(tmp_path / "sync_store.db")
    SyncStore(sync_db)
    repo = TeamsRepository(TeamsDb(teams_db_for(sync_db)), sync_store_db_path=sync_db)
    lib_db_path = library_db_for(sync_db)
    lib_root = Path(library_root_for(sync_db))
    ldb = LibraryDb(lib_db_path)
    lrepo = LibraryRepository(ldb)
    with ldb.transaction() as lconn:
        mount_id = lrepo.insert_mount(
            lconn,
            label="managed",
            abs_path=str(lib_root),
            mode=MOUNT_MODES[0],
            added_at=1_770_000_000.0,
        )

    acct = "tid-1:8:orgid:1"
    conv_id = "19:d4-purge@thread.v2"
    now_ms = 1_770_000_000_000
    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri="8:orgid:1")
    repo.upsert_conversation(
        {"account_id": acct, "conversation_id": conv_id, "chat_type": "group", "sync_policy_effective": "full"},
        now_ms=now_ms,
    )

    msg1_id = now_ms - 10_000
    msg2_id = now_ms - 5_000
    msg3_id = now_ms - 1_000
    repo.ingest_raw_messages(
        conv_id,
        acct,
        "8:orgid:1",
        [
            {
                "id": str(msg1_id),
                "version": str(msg1_id),
                "from": "8:orgid:2",
                "imdisplayname": "Alice",
                "messagetype": "RichText/Html",
                "originalarrivaltime": str(msg1_id),
                "content": "<p>secret file one</p>",
            },
            {
                "id": str(msg2_id),
                "version": str(msg2_id),
                "from": "8:orgid:2",
                "imdisplayname": "Alice",
                "messagetype": "RichText/Html",
                "originalarrivaltime": str(msg2_id),
                "content": "<p>secret file two</p>",
            },
            {
                "id": str(msg3_id),
                "version": str(msg3_id),
                "from": "8:orgid:2",
                "imdisplayname": "Alice",
                "messagetype": "RichText/Html",
                "originalarrivaltime": str(msg3_id),
                "content": "<p>keep file three</p>",
            },
        ],
        now_ms=now_ms,
    )

    def _add_att(mid: int, name: str) -> int:
        from src.teams.constants import ATTACHMENT_KINDS  # noqa: PLC0415

        m = repo.get_message(conv_id, mid, acct)
        assert m is not None
        with repo.db.transaction() as tconn:
            cur = tconn.execute(
                """
                INSERT INTO teams_attachment (
                    message_rowid, ordinal, kind, name, remote_ref_json, cache_state, sha256
                ) VALUES (?, 0, ?, ?, '{}', 'remote', 'abc')
                """,
                (m["id"], ATTACHMENT_KINDS[0], name),
            )
            return int(cur.lastrowid)

    att1 = _add_att(msg1_id, "secret1.txt")
    att2 = _add_att(msg2_id, "secret2.txt")
    att3 = _add_att(msg3_id, "keep3.txt")

    fid1 = _seed_library_archive_for_att(
        lib_db_path, lib_root, mount_id=mount_id, att_id=att1,
        rel_path="Teams/secret1.txt", text_body="ConfidentialD4TokenOne",
    )
    fid2 = _seed_library_archive_for_att(
        lib_db_path, lib_root, mount_id=mount_id, att_id=att2,
        rel_path="Teams/secret2.txt", text_body="ConfidentialD4TokenTwo",
    )
    fid3 = _seed_library_archive_for_att(
        lib_db_path, lib_root, mount_id=mount_id, att_id=att3,
        rel_path="Teams/keep3.txt", text_body="SurvivorTokenThree",
    )

    # 1. Local delete tombstone purges att1 from library.db + disk
    repo.mark_message_deleted_local(conv_id, msg1_id, acct, deleted_at_ms=now_ms)
    # 2. Server delete tombstone (via ingest_raw_messages) purges att2 from library.db + disk
    repo.ingest_raw_messages(
        conv_id,
        acct,
        "8:orgid:1",
        [
            {
                "id": str(msg2_id),
                "version": str(msg2_id + 1000),
                "from": "8:orgid:2",
                "messagetype": "RichText/Html",
                "originalarrivaltime": str(msg2_id),
                "properties": {"deletetime": str(msg2_id + 1000)},
                "content": "",
            }
        ],
        now_ms=now_ms + 1000,
    )

    lconn = ldb.connect()
    try:
        for fid, token, rel in (
            (fid1, "ConfidentialD4TokenOne", "Teams/secret1.txt"),
            (fid2, "ConfidentialD4TokenTwo", "Teams/secret2.txt"),
        ):
            assert lconn.execute("SELECT 1 FROM library_file WHERE id=?", (fid,)).fetchone() is None
            assert lconn.execute("SELECT 1 FROM library_text WHERE file_id=?", (fid,)).fetchone() is None
            assert lconn.execute("SELECT 1 FROM library_chunk WHERE file_id=?", (fid,)).fetchone() is None
            assert lconn.execute("SELECT 1 FROM library_history WHERE file_id=?", (fid,)).fetchone() is None
            assert lconn.execute("SELECT rowid FROM library_fts WHERE library_fts MATCH ?", (token,)).fetchall() == []
            assert not (lib_root / rel).exists()

        # Unrelated attachment 3 stays intact
        assert lconn.execute("SELECT 1 FROM library_file WHERE id=?", (fid3,)).fetchone() is not None
        assert len(lconn.execute("SELECT rowid FROM library_fts WHERE library_fts MATCH ?", ("SurvivorTokenThree",)).fetchall()) == 1
        assert (lib_root / "Teams/keep3.txt").is_file()
    finally:
        lconn.close()


def test_prune_retention_purges_archived_attachment_from_library_db(tmp_path: Path) -> None:
    from src.library.constants import MOUNT_MODES  # noqa: PLC0415
    from src.library.db import LibraryDb, library_db_for, library_root_for  # noqa: PLC0415
    from src.library.repository import LibraryRepository  # noqa: PLC0415
    from src.mail.sync_store import SyncStore  # noqa: PLC0415
    from src.teams.constants import MS_PER_DAY  # noqa: PLC0415
    from src.teams.db import teams_db_for  # noqa: PLC0415

    sync_db = str(tmp_path / "sync_store.db")
    SyncStore(sync_db)
    repo = TeamsRepository(TeamsDb(teams_db_for(sync_db)), sync_store_db_path=sync_db)
    lib_db_path = library_db_for(sync_db)
    lib_root = Path(library_root_for(sync_db))
    ldb = LibraryDb(lib_db_path)
    lrepo = LibraryRepository(ldb)
    with ldb.transaction() as lconn:
        mount_id = lrepo.insert_mount(
            lconn,
            label="managed",
            abs_path=str(lib_root),
            mode=MOUNT_MODES[0],
            added_at=1_770_000_000.0,
        )

    acct = "tid-1:8:orgid:1"
    conv_id = "19:retention-purge@thread.v2"
    now_ms = 1_770_000_000_000
    old_ts = now_ms - 45 * MS_PER_DAY
    fresh_ts = now_ms - 2 * MS_PER_DAY

    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri="8:orgid:1")
    repo.upsert_conversation(
        {"account_id": acct, "conversation_id": conv_id, "chat_type": "group", "sync_policy_effective": "full"},
        now_ms=now_ms,
    )
    repo.ingest_raw_messages(
        conv_id,
        acct,
        "8:orgid:1",
        [
            {
                "id": str(old_ts),
                "version": str(old_ts),
                "from": "8:orgid:2",
                "messagetype": "RichText/Html",
                "originalarrivaltime": str(old_ts),
                "content": "<p>expired message</p>",
            },
            {
                "id": str(fresh_ts),
                "version": str(fresh_ts),
                "from": "8:orgid:2",
                "messagetype": "RichText/Html",
                "originalarrivaltime": str(fresh_ts),
                "content": "<p>recent message</p>",
            },
        ],
        now_ms=now_ms,
    )

    old_msg = repo.get_message(conv_id, old_ts, acct)
    fresh_msg = repo.get_message(conv_id, fresh_ts, acct)
    assert old_msg is not None and fresh_msg is not None

    with repo.db.transaction() as tconn:
        from src.teams.constants import ATTACHMENT_KINDS  # noqa: PLC0415

        old_att = int(
            tconn.execute(
                "INSERT INTO teams_attachment (message_rowid, ordinal, kind, name, remote_ref_json, cache_state) "
                "VALUES (?, 0, ?, 'expired.txt', '{}', 'remote')",
                (old_msg["id"], ATTACHMENT_KINDS[0]),
            ).lastrowid
        )
        fresh_att = int(
            tconn.execute(
                "INSERT INTO teams_attachment (message_rowid, ordinal, kind, name, remote_ref_json, cache_state) "
                "VALUES (?, 0, ?, 'fresh.txt', '{}', 'remote')",
                (fresh_msg["id"], ATTACHMENT_KINDS[0]),
            ).lastrowid
        )

    old_fid = _seed_library_archive_for_att(
        lib_db_path, lib_root, mount_id=mount_id, att_id=old_att,
        rel_path="Teams/expired.txt", text_body="ExpiredRetentionSecret",
    )
    fresh_fid = _seed_library_archive_for_att(
        lib_db_path, lib_root, mount_id=mount_id, att_id=fresh_att,
        rel_path="Teams/fresh.txt", text_body="FreshRetentionKeep",
    )

    prune_res = repo.prune_retention(acct, retention_days=30, now_ms=now_ms)
    assert prune_res["deleted_messages"] == 1

    lconn = ldb.connect()
    try:
        assert lconn.execute("SELECT 1 FROM library_file WHERE id=?", (old_fid,)).fetchone() is None
        assert lconn.execute("SELECT 1 FROM library_chunk WHERE file_id=?", (old_fid,)).fetchone() is None
        assert lconn.execute("SELECT rowid FROM library_fts WHERE library_fts MATCH ?", ("ExpiredRetentionSecret",)).fetchall() == []
        assert not (lib_root / "Teams/expired.txt").exists()

        assert lconn.execute("SELECT 1 FROM library_file WHERE id=?", (fresh_fid,)).fetchone() is not None
        assert len(lconn.execute("SELECT rowid FROM library_fts WHERE library_fts MATCH ?", ("FreshRetentionKeep",)).fetchall()) == 1
        assert (lib_root / "Teams/fresh.txt").is_file()
    finally:
        lconn.close()


@pytest.mark.asyncio
async def test_p1_01_and_p1_14_roster_preservation_dirty_retry_activity_queue_and_quiet_reconcile(
    tmp_path: Path,
) -> None:
    now = 1_770_000_000_000
    acct = "tid-1:8:orgid:1111"
    self_mri = "8:orgid:1111"
    conv_ext = "19:extgroup@thread.v2"
    conv_quiet = "19:quiet@thread.v2"
    conv_act_target = "19:act_target@thread.v2"

    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    repo.set_sync_state("teams.enabled", "true", now_ms=now)
    repo.upsert_account(account_id=acct, tenant_id="tid-1", user_mri=self_mri, auth_state="ok", now_ms=now)

    # Seed conv_ext with authoritative external member -> subsequent summary upsert without roster_known=1
    # MUST NOT overwrite has_external_members=1 back to 0 (P1-01).
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_ext,
            "chat_type": "group",
            "display_name": "Partner Group",
            "sync_policy_effective": "full",
            "delta_token": "tok-ext-1",
            "last_message_id": 100,
            "last_message_at_ms": now - 300_000,
            "ingested_last_message_id": 100,
            "ingested_last_message_at_ms": now - 300_000,
            "sync_dirty": 0,
        },
        now_ms=now - 300_000,
    )
    repo.upsert_conversation_members(
        acct,
        conv_ext,
        [
            {"mri": self_mri, "display_name": "Bob", "is_external": False},
            {"mri": "8:orgid:ext-guest", "display_name": "Guest", "is_external": True},
        ],
        now_ms=now - 300_000,
    )
    assert repo.get_conversation(conv_ext, acct)["has_external_members"] == 1
    assert repo.get_conversation(conv_ext, acct)["roster_known"] == 1

    # Seed conv_quiet with stale last_synced_at_ms and existing message 500
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_quiet,
            "chat_type": "group",
            "display_name": "Quiet Squad",
            "sync_policy_effective": "full",
            "delta_token": "tok-quiet-1",
            "last_message_id": 500,
            "last_message_at_ms": now - 300_000,
            "ingested_last_message_id": 500,
            "ingested_last_message_at_ms": now - 300_000,
            "last_synced_at_ms": now - 300_000,
            "sync_dirty": 0,
        },
        now_ms=now - 300_000,
    )
    repo.ingest_raw_messages(
        conv_quiet,
        acct,
        self_mri,
        [
            {
                "id": "500",
                "version": "500",
                "from": "8:orgid:2222",
                "imdisplayname": "Alice",
                "messagetype": "Text",
                "originalarrivaltime": str(now - 300_000),
                "content": "Original quiet message",
            }
        ],
        now_ms=now - 300_000,
    )

    cycle = 0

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
                        "account": {"tenantId": "tid-1", "userMri": self_mri},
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
                                "id": conv_ext,
                                "threadProperties": {"productThreadType": "Group", "topic": "Partner Group"},
                                "hasExternalMembers": False,  # summary must NOT wipe out has_external_members=1
                                "lastMessage": {"id": "101", "originalarrivaltime": str(now)},
                            }
                        ]
                    },
                },
            )
        if path == f"/internal/v1/conversations/{conv_ext}/messages":
            if cycle == 1:
                return httpx.Response(
                    502, json={"ok": False, "error": {"code": "UPSTREAM_ERROR", "message": "boom"}}
                )
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "messages": [
                            {
                                "id": "101",
                                "version": "101",
                                "from": "8:orgid:ext-guest",
                                "imdisplayname": "Guest",
                                "messagetype": "Text",
                                "originalarrivaltime": str(now),
                                "content": "Retried delta message 101",
                            }
                        ],
                        "_metadata": {"syncState": "tok-ext-2"},
                    },
                },
            )
        if path == f"/internal/v1/conversations/{conv_quiet}/messages":
            # Quiet-chat syncState reconciliation returns an edit for message 500 without changing last_message_id!
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "messages": [
                            {
                                "id": "500",
                                "version": "501",
                                "from": "8:orgid:2222",
                                "imdisplayname": "Alice",
                                "messagetype": "Text",
                                "originalarrivaltime": str(now - 300_000),
                                "content": "Edited quiet message",
                            }
                        ],
                        "_metadata": {"syncState": "tok-quiet-2"},
                    },
                },
            )
        if path == f"/internal/v1/conversations/{conv_quiet}/roster":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "members": [
                            {"id": self_mri, "friendlyName": "Bob", "tenantId": "tid-1", "userType": "Member"},
                            {"id": "8:orgid:2222", "friendlyName": "Alice", "tenantId": "tid-1", "userType": "Member"},
                        ]
                    },
                },
            )
        if path == "/internal/v1/activity-feed":
            if cycle == 1:
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {
                            "messages": [
                                {
                                    "id": "9002",
                                    "version": "9002",
                                    "conversationid": "48:notifications",
                                    "messagetype": "Text",
                                    "content": "",
                                    "properties": {
                                        "activity": {
                                            "activityType": "mentionInChat",
                                            "sourceThreadId": conv_act_target,
                                            "sourceMessageId": "777",
                                        }
                                    },
                                }
                            ],
                            "_metadata": {"syncState": "act-tok-2"},
                        },
                    },
                )
            return httpx.Response(
                200, json={"ok": True, "data": {"messages": [], "_metadata": {"syncState": "act-tok-2"}}}
            )
        if path == f"/internal/v1/conversations/{conv_act_target}/messages/777":
            if cycle == 1:
                return httpx.Response(
                    502, json={"ok": False, "error": {"code": "UPSTREAM_ERROR", "message": "transient"}}
                )
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "id": "777",
                        "version": "777",
                        "conversationid": conv_act_target,
                        "from": "8:orgid:3333",
                        "imdisplayname": "Carol",
                        "messagetype": "Text",
                        "content": "Retried activity pointer",
                    },
                },
            )
        if path == "/internal/v1/profiles/resolve":
            return httpx.Response(200, json={"ok": True, "data": {"profiles": []}})
        raise AssertionError(f"Unexpected path: {path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None),
        repo=repo,
        bridge=bridge,
        backfill_min_spacing_sec=999999.0,
    )
    try:
        # Cycle 1: conv_ext delta fails (sync_dirty stays 1, watermark stays 100);
        # conv_quiet reconciles edit via rotating quiet-chat syncState AND gets roster_known=1;
        # activity pointer 777 fails (retry_queue persisted, activity sync_state NOT advanced).
        cycle = 1
        await worker.run_once(now_ms=now)
        ext_c1 = repo.get_conversation(conv_ext, acct)
        assert ext_c1["has_external_members"] == 1  # P1-01 preserved!
        assert ext_c1["sync_dirty"] == 1  # P1-14 dirty kept on failed delta!
        assert ext_c1["ingested_last_message_id"] == 100
        assert repo.get_message(conv_ext, 101, acct) is None

        quiet_c1 = repo.get_conversation(conv_quiet, acct)
        assert quiet_c1["roster_known"] == 1  # P1-01 proactive roster for named group!
        assert quiet_c1["delta_token"] == "tok-quiet-2"
        assert repo.get_message(conv_quiet, 500, acct)["content_text"] == "Edited quiet message"

        assert repo.get_sync_state(f"activity_feed.sync_state.{acct}") is None
        retry_q1 = json.loads(repo.get_sync_state(f"activity.retry_queue.{acct}") or "[]")
        assert len(retry_q1) == 1 and retry_q1[0]["source_message_id"] == 777

        # Cycle 2: retries dirty conv_ext + activity.retry_queue -> both succeed and watermarks advance!
        cycle = 2
        await worker.run_once(now_ms=now + 5000)
        ext_c2 = repo.get_conversation(conv_ext, acct)
        assert ext_c2["sync_dirty"] == 0
        assert ext_c2["ingested_last_message_id"] == 101
        assert ext_c2["delta_token"] == "tok-ext-2"
        assert repo.get_message(conv_ext, 101, acct) is not None
        assert repo.get_message(conv_act_target, 777, acct) is not None
        assert repo.get_sync_state(f"activity_feed.sync_state.{acct}") == "act-tok-2"
        assert json.loads(repo.get_sync_state(f"activity.retry_queue.{acct}") or "[]") == []
    finally:
        await bridge.aclose()


@pytest.mark.asyncio
async def test_round2_auth_required_malformed_payload_activity_reedit_and_seeded_quiet(
    tmp_path: Path,
) -> None:
    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    acct = "tid-r2:8:orgid:1111"
    self_mri = "8:orgid:1111"
    conv_dirty = "19:dirty_r2@thread.v2"
    conv_seeded = "19:seeded_r2@thread.v2"
    now = 1_770_500_000_000

    repo.set_sync_state("teams.enabled", "true")
    repo.upsert_account(account_id=acct, tenant_id="tid-r2", user_mri=self_mri, auth_state="ok")
    for cid, tok in ((conv_dirty, "tok-d0"), (conv_seeded, None)):
        repo.upsert_conversation(
            {
                "account_id": acct,
                "conversation_id": cid,
                "chat_type": "group",
                "display_name": cid,
                "sync_policy_effective": "full",
                "ai_policy": "enabled",
                "delta_token": tok,
                "last_message_id": 100,
                "last_message_at_ms": now - 10_000,
                "ingested_last_message_id": 100,
                "ingested_last_message_at_ms": now - 10_000,
                "last_synced_at_ms": now - 1_000_000 if tok is None else now,
                "sync_dirty": 1 if cid == conv_dirty else 0,
            },
            now_ms=now,
        )
    repo.ingest_raw_messages(
        conv_seeded,
        acct,
        self_mri,
        [
            {
                "id": "100",
                "version": "100",
                "from": "8:orgid:2222",
                "imdisplayname": "Bob",
                "messagetype": "Text",
                "originalarrivaltime": str(now - 10_000),
                "content": "Initial message",
            }
        ],
        now_ms=now - 10_000,
    )

    assert conv_seeded in [
        c["conversation_id"]
        for c in repo.list_quiet_reconcile_candidates(acct, max_synced_at_ms=now - 100)
    ]

    mode = "malformed"

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/internal/v1/health":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "authState": "auth_required" if mode == "auth_err" else "ok",
                        "syncPaused": False,
                        "account": {"tenantId": "tid-r2", "userMri": self_mri},
                    },
                },
            )
        if path == "/internal/v1/conversations":
            return httpx.Response(200, json={"ok": True, "data": {"conversations": []}})
        if path == "/internal/v1/activity-feed":
            if mode == "malformed":
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "data": {
                            "messages": [
                                {
                                    "id": "900",
                                    "type": "Message",
                                    "messagetype": "ThreadActivity/Mention",
                                    "originalarrivaltime": str(now),
                                    "properties": {
                                        "activity": {
                                            "activityType": "mentionInChat",
                                            "sourceThreadId": conv_seeded,
                                            "sourceMessageId": "100",
                                        }
                                    },
                                }
                            ],
                            "_metadata": {"syncState": "act-1"},
                        },
                    },
                )
            return httpx.Response(200, json={"ok": True, "data": {"messages": [], "_metadata": {}}})
        if "/messages" in path and conv_dirty in path:
            # Malformed messages type must NOT clear sync_dirty or advance ingested watermark
            return httpx.Response(200, json={"ok": True, "data": {"messages": "corrupt", "_metadata": {}}})
        if "/messages/100" in path:
            # Equal-version tombstone promotion via Activity pointer re-fetch
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "id": "100",
                        "version": "100",
                        "from": "8:orgid:2222",
                        "messagetype": "Text",
                        "originalarrivaltime": str(now - 10_000),
                        "properties": {"deletetime": str(now)},
                        "content": "",
                    },
                },
            )
        if "/messages" in path and conv_seeded in path:
            return httpx.Response(
                200,
                json={"ok": True, "data": {"messages": [], "_metadata": {"syncState": "tok-seed-1"}}},
            )
        if "/roster" in path:
            return httpx.Response(
                200,
                json={"ok": True, "data": {"members": [{"mri": self_mri, "displayName": "Self"}]}},
            )
        return httpx.Response(200, json={"ok": True, "data": {"profiles": []}})

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None),
        repo=repo,
        bridge=bridge,
        backfill_min_spacing_sec=999999.0,
    )
    try:
        await worker.run_once(now_ms=now)
        assert repo.get_conversation(conv_dirty, acct)["sync_dirty"] == 1
        assert repo.get_conversation(conv_dirty, acct)["ingested_last_message_id"] == 100
        # Activity pointer re-fetched msg 100 and promoted equal-version tombstone
        msg_100 = repo.get_message(conv_seeded, 100, acct)
        assert msg_100 is not None and msg_100["deleted_at_ms"] is not None

        # AUTH_REQUIRED disconnects stale account row
        mode = "auth_err"
        await worker.run_once(now_ms=now + 1000)
        assert repo.get_account(acct)["auth_state"] == "disconnected"
    finally:
        await bridge.aclose()


@pytest.mark.asyncio
async def test_r3_missing_account_while_paused_malformed_activity_and_schemeless_url_redaction(
    tmp_path: Path,
) -> None:
    """Regression coverage for P1-11, P1-13, P1-14."""
    from types import SimpleNamespace

    from src.teams.bridge_client import TeamsBridgeClient
    from src.teams.sync_worker import TeamsSyncWorker

    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    now = 1_770_000_300_000
    acct = "tid-r3:8:orgid:1111"
    self_mri = "8:orgid:1111"
    conv_id = "19:r3-sanitize@thread.v2"

    repo.upsert_account(account_id=acct, tenant_id="tid-r3", user_mri=self_mri, auth_state="ok", now_ms=now)
    repo.set_sync_state("teams.enabled", "true")
    repo.set_sync_state(f"activity_feed.sync_state.{acct}", "act-cursor-prev")
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_id,
            "chat_type": "group",
            "display_name": "Sanitize Room",
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
        },
        now_ms=now,
    )
    repo.ingest_raw_messages(
        conv_id,
        acct,
        self_mri,
        [
            {
                "id": "555",
                "version": "555",
                "from": "8:orgid:2222",
                "imdisplayname": "Bob",
                "messagetype": "Text",
                "originalarrivaltime": str(now),
                "content": "Deployment doc contoso.sharepoint.com/sites/eng/secret.docx?skypetoken=tok999 ready",
            }
        ],
        now_ms=now,
    )

    # P1-13: scheme-less SharePoint host and skypetoken query fragments are redacted in FTS search hits
    search_res = repo.search_messages("Deployment secret", limit=10)
    assert len(search_res.hits) == 1
    hit = search_res.hits[0]
    assert "sharepoint.com" not in hit.content_text
    assert "skypetoken" not in hit.content_text
    assert "sharepoint.com" not in hit.snippet
    assert "skypetoken" not in hit.snippet

    health_payload = {
        "authState": "ok",
        "syncPaused": True,
        "account": None,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/internal/v1/health":
            return httpx.Response(200, json={"ok": True, "data": health_payload})
        if request.url.path == "/internal/v1/activity-feed":
            return httpx.Response(
                200,
                json={"ok": True, "data": {"messages": "not-a-list", "_metadata": {"syncState": "bad-cursor"}}},
            )
        return httpx.Response(200, json={"ok": True, "data": {}})

    bridge = TeamsBridgeClient(token="tok-r3", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None),
        repo=repo,
        bridge=bridge,
    )
    try:
        # P1-14: malformed activity feed payload must NOT advance cursor
        await worker._sync_activity_feed(
            account_id=acct,
            self_mri=self_mri,
            observed_mris=set(),
            now_ms=now,
        )
        assert repo.get_sync_state(f"activity_feed.sync_state.{acct}") == "act-cursor-prev"

        # P1-11: missing account_id while syncPaused=True still disconnects cached accounts
        res = await worker.run_once(now_ms=now + 1000)
        assert res["status"] == "no_account"
        assert repo.get_account(acct)["auth_state"] == "disconnected"
    finally:
        await bridge.aclose()


@pytest.mark.asyncio
async def test_empty_delta_advances_ingested_watermark_and_roster_resolves_65_in_single_batch(
    tmp_path: Path,
) -> None:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    acct = "tid-w:8:orgid:1111"
    self_mri = "8:orgid:1111"
    conv_gap = "19:gap-delta@thread.v2"
    conv_65 = "19:group-65@thread.v2"
    conv_fail = "19:group-fail@thread.v2"
    now = 1_770_600_000_000

    repo.set_sync_state("teams.enabled", "true")
    repo.upsert_account(account_id=acct, tenant_id="tid-w", user_mri=self_mri, auth_state="ok", now_ms=now)
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_gap,
            "chat_type": "group",
            "display_name": "Gap Delta Group",
            "sync_policy_effective": "full",
            "delta_token": "tok-gap-1",
            "last_message_id": 900,
            "last_message_at_ms": now - 10_000,
            "ingested_last_message_id": 500,
            "ingested_last_message_at_ms": now - 50_000,
            "last_synced_at_ms": now,
            "roster_known": True,
            "sync_dirty": 1,
        },
        now_ms=now,
    )
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_65,
            "chat_type": "group",
            "display_name": "Singapore Soon 65",
            "sync_policy_effective": "full",
            "delta_token": "tok-65",
            "last_message_id": 100,
            "last_message_at_ms": now - 20_000,
            "ingested_last_message_id": 100,
            "ingested_last_message_at_ms": now - 20_000,
            "last_synced_at_ms": now,
            "roster_known": False,
            "sync_dirty": 0,
        },
        now_ms=now,
    )
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": conv_fail,
            "chat_type": "group",
            "display_name": "Fail Profile Group",
            "sync_policy_effective": "full",
            "delta_token": "tok-fail",
            "last_message_id": 100,
            "last_message_at_ms": now - 30_000,
            "ingested_last_message_id": 100,
            "ingested_last_message_at_ms": now - 30_000,
            "last_synced_at_ms": now,
            "roster_known": False,
            "sync_dirty": 0,
        },
        now_ms=now,
    )

    mris_65 = [f"8:orgid:00000000-0000-0000-0000-{i:012d}" for i in range(65)]
    mris_fail = [f"8:orgid:10000000-0000-0000-0000-{i:012d}" for i in range(5)]
    delta_fetches: list[str] = []
    profile_batches: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/internal/v1/health":
            return httpx.Response(
                200,
                json={"ok": True, "data": {"authState": "ok", "syncPaused": False, "account": {"tenantId": "tid-w", "userMri": self_mri}}},
            )
        if path == "/internal/v1/conversations":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "conversations": [
                            {
                                "id": conv_gap,
                                "type": "Conversation",
                                "threadProperties": {"threadType": "chat", "topic": "Gap Delta Group"},
                                "lastMessage": {"id": "900", "originalarrivaltime": str(now - 10_000), "from": mris_65[0]},
                            }
                        ]
                    },
                },
            )
        if "/messages" in path:
            if "syncState" in request.url.params:
                delta_fetches.append(path)
            return httpx.Response(200, json={"ok": True, "data": {"messages": [], "_metadata": {"syncState": "tok-gap-2"}}})
        if path == "/internal/v1/activity-feed":
            return httpx.Response(200, json={"ok": True, "data": {"messages": [], "_metadata": {}}})
        if f"/conversations/{conv_65.replace(':', '%3A').replace('@', '%40')}/roster" in path or conv_65 in path:
            return httpx.Response(
                200,
                json={"ok": True, "data": {"members": [{"id": m, "role": "User"} for m in mris_65]}},
            )
        if conv_fail in path and "/roster" in path:
            return httpx.Response(
                200,
                json={"ok": True, "data": {"members": [{"id": m, "role": "User"} for m in mris_fail]}},
            )
        if path == "/internal/v1/profiles/resolve":
            body = json.loads(request.content.decode("utf-8"))
            batch = body.get("mris") or []
            profile_batches.append(len(batch))
            if batch and batch[0] in mris_fail:
                return httpx.Response(503, json={"ok": False, "error": {"code": "UPSTREAM_ERROR", "message": "busy"}})
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "profiles": [
                            {"mri": m, "displayName": f"User {idx}", "email": f"u{idx}@contoso.com"}
                            for idx, m in enumerate(batch)
                        ]
                    },
                },
            )
        raise AssertionError(f"Unexpected path: {path}")

    bridge = TeamsBridgeClient(token="tok-w", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None),
        repo=repo,
        bridge=bridge,
        backfill_min_spacing_sec=999999.0,
    )
    try:
        # Cycle 1: empty delta catches up ingested_last_message_id -> 900, and 65-member group resolves in 1 batch
        res1 = await worker.run_once(now_ms=now)
        c_gap = repo.get_conversation(conv_gap, acct)
        assert c_gap is not None
        assert c_gap["ingested_last_message_id"] == 900
        assert c_gap["sync_dirty"] == 0
        assert res1["delta_fetches"] == 1
        assert len(delta_fetches) == 1

        c_65 = repo.get_conversation(conv_65, acct)
        assert c_65 is not None
        assert c_65["roster_known"] == 1
        assert c_65["member_count"] == 65
        assert 65 in profile_batches
        members_65 = repo.get_conversation_members(conv_65, account_id=acct)
        assert all(m["display_name"] for m in members_65)

        c_fail = repo.get_conversation(conv_fail, acct)
        assert c_fail is not None
        assert c_fail["member_count"] == 5
        assert c_fail["roster_known"] == 0

        # Cycle 2: no repeat delta fetch for conv_gap!
        delta_fetches.clear()
        res2 = await worker.run_once(now_ms=now + 10_000)
        assert res2["delta_fetches"] == 0
        assert delta_fetches == []
    finally:
        await bridge.aclose()
