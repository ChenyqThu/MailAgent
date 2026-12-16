"""Tests for M4 calendar meeting dual-source linking, structured transcripts, Library projection, and Matter proposals."""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from src.library.service import LibraryService
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.resource_identity import set_teams_resource_resolver
from src.matters.service import MatterService
from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.db import teams_db_for
from src.teams.meetings import (
    TeamsMeetingLinker,
    extract_teams_link_from_ics,
    unfold_ics_lines,
)
from src.teams.repository import TeamsRepository
from src.teams.resource_resolver import make_teams_resource_resolver
from src.teams.sync_worker import TeamsSyncWorker
from src.teams.transcripts import (
    TeamsTranscriptService,
    parse_any_transcript_offset_ms,
)

ACCOUNT_ID = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
THREAD_ICS = "19:meeting_ics_abc@thread.v2"
THREAD_GOID = "19:meeting_goid_def@thread.v2"
THREAD_MANUAL = "19:meeting_manual_ghi@thread.v2"


def _insert_calendar_event(
    sync_db_path: str,
    *,
    ical_uid: str,
    summary: str = "Weekly Sync",
    ics_raw: str | None = None,
    dtstart_utc: float = 1_770_000_000.0,
    deleted_at: float | None = None,
) -> None:
    conn = sqlite3.connect(sync_db_path)
    try:
        conn.execute(
            """
            INSERT INTO calendar_event (
                ical_uid, recurrence_id, sequence, calendar_name, summary,
                dtstart_utc, dtend_utc, ics_raw, source, last_synced_at,
                deleted_at, created_at, updated_at
            ) VALUES (?, NULL, 0, 'Calendar', ?, ?, ?, ?, 'caldav', ?, ?, ?, ?)
            """,
            (
                ical_uid,
                summary,
                dtstart_utc,
                dtstart_utc + 1800.0,
                ics_raw,
                dtstart_utc,
                deleted_at,
                dtstart_utc,
                dtstart_utc,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def test_ics_unfolding_and_xprop_extraction() -> None:
    folded_ics = (
        "BEGIN:VCALENDAR\r\n"
        "BEGIN:VEVENT\r\n"
        "UID:040000008200E00074C5B7101A82E00800000000A1B2C3D4\r\n"
        "X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-jo\r\n"
        " in/19%3ameeting_ics_abc%40thread.v2/0?context=%7b%22Tid%22%3a%22t1%22%7d\r\n"
        'X-MICROSOFT-SKYPETEAMSPROPERTIES:{"cid":"19:meeting_ics_abc@thread.v2",\r\n'
        '\t"private":true,"mid":1770001234567}\r\n'
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    )
    unfolded = unfold_ics_lines(folded_ics)
    assert "meetup-join/19%3ameeting_ics_abc%40thread.v2/0" in unfolded

    extracted = extract_teams_link_from_ics(folded_ics)
    assert extracted is not None
    assert extracted["thread_id"] == THREAD_ICS
    assert extracted["root_message_id"] == 1770001234567
    assert extracted["join_url"].startswith("https://teams.microsoft.com/l/meetup-join/")

    # Fallback when only X-MICROSOFT-SKYPETEAMSMEETINGURL is folded & URL-encoded
    url_only_ics = (
        "BEGIN:VEVENT\n"
        "X-MICROSOFT-SKYPETEAMSMEETINGURL;LANGUAGE=en-US:https://teams.microsoft.com/l/\n"
        " meetup-join/19%3Ameeting_only_url%40thread.v2/0?context=abc\n"
        "END:VEVENT\n"
    )
    extracted2 = extract_teams_link_from_ics(url_only_ics)
    assert extracted2 is not None
    assert extracted2["thread_id"] == "19:meeting_only_url@thread.v2"
    assert extracted2["root_message_id"] is None


@pytest.mark.asyncio
async def test_meeting_linker_3tier_read_only_sync_store_no_fuzzy_guess(tmp_path: Path) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)

    uid_ics = "040000008200E0001111222233334444"
    uid_goid_upper = "040000008200E000AABBCCDDEEFF0011"
    uid_unmatched = "040000008200E0009999999999999999"

    folded_ics = (
        "BEGIN:VEVENT\r\n"
        f"UID:{uid_ics}\r\n"
        "X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/\r\n"
        " 19%3Ameeting_ics_abc%40thread.v2/0?context=1\r\n"
        f'X-MICROSOFT-SKYPETEAMSPROPERTIES:{{"cid":"{THREAD_ICS}","mid":42}}\r\n'
        "END:VEVENT\r\n"
    )
    _insert_calendar_event(sync_path, ical_uid=uid_ics, summary="ICS Meeting", ics_raw=folded_ics)
    _insert_calendar_event(sync_path, ical_uid=uid_goid_upper, summary="GOID Meeting", ics_raw=None)
    _insert_calendar_event(
        sync_path,
        ical_uid=uid_unmatched,
        summary="Same Subject Same Time",
        dtstart_utc=1_770_050_000.0,
        ics_raw=None,
    )

    teams_db = teams_db_for(sync_path)
    repo = TeamsRepository(teams_db)
    linker = TeamsMeetingLinker(repo, sync_store_db_path=sync_path)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/internal/v1/calendar/meetings":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "meetings": [
                            {
                                # M0 S4: iCalUid is null, cleanGlobalObjectId is lowercase hex
                                "objectId": "obj-1",
                                "cleanGlobalObjectId": uid_goid_upper.lower(),
                                "iCalUid": None,
                                "subject": "GOID Meeting",
                                "skypeTeamsMeetingUrl": "https://teams.microsoft.com/l/meetup-join/19%3Ameeting_goid_def%40thread.v2/0",
                                "threadId": THREAD_GOID,
                            },
                            {
                                # Same subject & start time, DIFFERENT GOID -> MUST NOT fuzzy match!
                                "objectId": "obj-2",
                                "cleanGlobalObjectId": "ffffffffffffffffffffffffffffffff",
                                "iCalUid": None,
                                "subject": "Same Subject Same Time",
                                "startTime": "2026-02-02T12:00:00Z",
                                "threadId": "19:fuzzy_should_never_link@thread.v2",
                            },
                        ]
                    },
                },
            )
        raise AssertionError(f"Unexpected bridge route: {request.url.path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    try:
        # Make sync_store.db filesystem-read-only to prove TeamsMeetingLinker NEVER writes to it!
        os.chmod(sync_path, 0o444)
        try:
            ics_res = linker.sync_ics_links(now_ms=1000)
            assert ics_res["linked"] == 1

            goid_res = await linker.sync_calendar_view_links(bridge, now_ms=2000)
            assert goid_res["matched"] == 1
        finally:
            os.chmod(sync_path, 0o644)
    finally:
        await bridge.aclose()

    # Case-insensitive lookup returns links from teams_store.db
    ics_links = linker.get_links_by_event(uid_ics.lower())
    assert len(ics_links) == 1
    assert ics_links[0]["thread_id"] == THREAD_ICS
    assert ics_links[0]["link_source"] == "ics_xprop"
    assert ics_links[0]["root_message_id"] == 42

    goid_links = linker.get_links_by_event(uid_goid_upper.lower())
    assert len(goid_links) == 1
    assert goid_links[0]["thread_id"] == THREAD_GOID
    assert goid_links[0]["link_source"] == "teams_goid"

    # Zero time+subject fuzzy guessing
    assert linker.get_links_by_event(uid_unmatched) == []

    # Manual link + unlink + precedence over passive ICS re-sync
    manual = linker.link_manual(uid_ics, THREAD_ICS, join_url="https://manual.example/join", now_ms=3000)
    assert manual["link_source"] == "manual"
    linker.sync_ics_links(now_ms=4000)
    assert linker.get_links_by_event(uid_ics)[0]["link_source"] == "manual"

    assert linker.unlink(uid_ics, THREAD_ICS) is True
    assert linker.get_links_by_event(uid_ics) == []


def test_transcript_dotnet_timespan_offsets() -> None:
    # Exact 7-digit .NET TimeSpan ticks (M0 S4)
    assert parse_any_transcript_offset_ms("00:00:05.0000000") == 5000
    assert parse_any_transcript_offset_ms("00:01:23.4567890") == 83457
    assert parse_any_transcript_offset_ms("00:01:23.1234000") == 83123
    assert parse_any_transcript_offset_ms("1.02:03:04.5000000") == (
        ((1 * 24 + 2) * 3600 + 3 * 60 + 4) * 1000 + 500
    )
    # VTT MM:SS.mmm fallback
    assert parse_any_transcript_offset_ms("01:12.345") == 72345


@pytest.mark.asyncio
async def test_transcript_sync_library_projection_matter_proposal_and_403_no_retry(
    tmp_path: Path,
) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)
    uid = "040000008200E000CAFEBABE12345678"
    _insert_calendar_event(sync_path, ical_uid=uid, summary="Q4 Design Review")

    teams_repo = TeamsRepository(teams_db_for(sync_path))
    teams_repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        display_name="Bob",
        now_ms=1_770_000_000_000,
    )
    teams_repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": THREAD_GOID,
            "chat_type": "meeting",
            "title": "Q4 Design Review",
            "sync_policy_default": "full",
            "sync_policy_effective": "full",
        },
        now_ms=1_770_000_000_000,
    )
    linker = TeamsMeetingLinker(teams_repo, sync_store_db_path=sync_path)
    linker.link_manual(uid, THREAD_GOID, now_ms=1_770_000_000_000)

    # Set up open Matter #1 linked to mailagent event:<ical_uid>,
    # open Matter #2 linked to msteams thread:<thread_id>,
    # and closed Matter #3 linked to event:<ical_uid> (should NOT receive proposal)
    matter_repo = MatterRepository(sync_path)
    matter_svc = MatterService(matter_repo, clock_ms=lambda: 1_770_000_010_000)
    set_teams_resource_resolver(make_teams_resource_resolver(teams_repo))
    try:
        m1 = matter_svc.create_matter(
            {"title": "Event Linked Matter"}, idempotency_key="m1", source="desktop_ui"
        )["matter"]
        m2 = matter_svc.create_matter(
            {"title": "Thread Linked Matter"}, idempotency_key="m2", source="desktop_ui"
        )["matter"]
        m3 = matter_svc.create_matter(
            {"title": "Closed Matter"}, idempotency_key="m3", source="desktop_ui"
        )["matter"]
        matter_svc.add_resource(
            m1["public_id"],
            {"provider": "mailagent", "kind": "event", "external_key": f"event:{uid}"},
            expected_version=m1["version"],
            idempotency_key="link-m1",
            source="desktop_ui",
        )
        matter_svc.add_resource(
            m2["public_id"],
            {"provider": "msteams", "kind": "thread", "external_key": f"conv:{THREAD_GOID}"},
            expected_version=m2["version"],
            idempotency_key="link-m2",
            source="desktop_ui",
        )
        matter_svc.add_resource(
            m3["public_id"],
            {"provider": "mailagent", "kind": "event", "external_key": f"event:{uid}"},
            expected_version=m3["version"],
            idempotency_key="link-m3",
            source="desktop_ui",
        )
        m3_now = matter_svc.get_matter(m3["public_id"])["matter"]
        matter_svc.patch_matter(
            m3["public_id"],
            {"status": "done"},
            expected_version=m3_now["version"],
            idempotency_key="close-m3",
            source="desktop_ui",
        )

        lib_svc = LibraryService(
            str(tmp_path / "library.db"),
            str(tmp_path / "library_root"),
            sync_path,
        )

        transcript_calls: list[str] = []
        transcript_payload = {
            "source": "working_set_files",
            "threadId": THREAD_GOID,
            "meetingTitle": "Q4 Design Review",
            "driveId": "drive-1",
            "meetingCallId": "call-1",
            "documentLink": "https://contoso.sharepoint.com/rec.mp4",
            "recordingStartDateTime": "2026-02-01T10:00:00Z",
            "recordingEndDateTime": "2026-02-01T10:30:00Z",
            "entries": [
                {
                    "startOffset": "00:00:05.0000000",
                    "endOffset": "00:00:12.3456789",
                    "speakerDisplayName": "Alice",
                    "text": "Let's confirm the launch timeline.",
                },
                {
                    "startOffset": "00:01:23.4567890",
                    "endOffset": "00:01:30.0000000",
                    "speakerDisplayName": "Bob",
                    "text": "Agreed, Feb 15 is locked.",
                },
            ],
        }

        def handler(request: httpx.Request) -> httpx.Response:
            transcript_calls.append(request.url.path)
            if request.url.path == f"/internal/v1/transcripts/{THREAD_GOID}":
                return httpx.Response(200, json={"ok": True, "data": transcript_payload})
            if request.url.path == "/internal/v1/transcripts/19:external@thread.v2":
                return httpx.Response(
                    403,
                    json={
                        "ok": False,
                        "error": {"code": "FORBIDDEN", "message": "External tenant access denied"},
                    },
                )
            raise AssertionError(f"Unexpected path: {request.url.path}")

        bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
        svc = TeamsTranscriptService(
            teams_repo,
            library_service=lib_svc,
            matter_repository=matter_repo,
            bridge=bridge,
            sync_store_db_path=sync_path,
        )
        try:
            # 1st sync: ingests transcript, creates Library file, creates pending matter updates
            res1 = await svc.sync_thread_transcripts(THREAD_GOID, ACCOUNT_ID, bridge)
            assert res1["status"] == "ok"
            t = res1["transcript"]
            tid = int(t["id"])
            lib_file_id = t["library_file_id"]
            assert lib_file_id is not None

            detail = svc.get_transcript_detail(tid)
            assert detail is not None
            assert detail["library_file_id"] == lib_file_id
            assert detail["speakers"] == ["Alice", "Bob"]
            assert len(detail["entries"]) == 2
            assert detail["entries"][0]["start_offset_ms"] == 5000
            assert detail["entries"][0]["end_offset_ms"] == 12346
            assert detail["entries"][1]["start_offset_ms"] == 83457

            # Verify Library projection file metadata & contents
            lib_file = lib_svc.file(lib_file_id)
            assert lib_file["source"] == "chat"
            assert lib_file["source_ref"] == f"msteams:transcript:{tid}"
            assert lib_file["parent_path"] == "my-docs/teams-transcripts"
            assert "Let's confirm the launch timeline." in lib_file["content"]

            # 2nd sync (idempotency): same transcript id, same library_file_id, zero duplicate files/proposals
            res2 = await svc.sync_thread_transcripts(THREAD_GOID, ACCOUNT_ID, bridge)
            assert res2["transcript"]["id"] == tid
            assert res2["transcript"]["library_file_id"] == lib_file_id

            with lib_svc.db.connect() as lconn:
                lib_count = lconn.execute(
                    "SELECT COUNT(*) FROM library_file WHERE source='chat' AND source_ref=?",
                    (f"msteams:transcript:{tid}",),
                ).fetchone()[0]
            assert lib_count == 1

            # Verify pending matter_update proposals for open matters ONLY (m1 and m2, NOT m3)
            with matter_repo.connect() as mconn:
                u1 = [
                    u
                    for u in matter_repo.list_updates(mconn, m1["id"])
                    if u["created_by_id"] == "teams_transcript"
                ]
                u2 = [
                    u
                    for u in matter_repo.list_updates(mconn, m2["id"])
                    if u["created_by_id"] == "teams_transcript"
                ]
                u3 = [
                    u
                    for u in matter_repo.list_updates(mconn, m3["id"])
                    if u["created_by_id"] == "teams_transcript"
                ]
            assert len(u1) == 1
            assert len(u2) == 1
            assert len(u3) == 0
            assert u1[0]["review_status"] == "pending"

            # Verify MatterService.accept_update works cleanly on the generated proposal!
            m1_now = matter_svc.get_matter(m1["public_id"])["matter"]
            accepted = matter_svc.accept_update(
                m1["public_id"],
                u1[0]["id"],
                expected_version=m1_now["version"],
                idempotency_key="accept-transcript-proposal",
                source="desktop_ui",
            )
            assert accepted["update"]["review_status"] == "accepted"

            # External-tenant 403 handling: single attempt, marks external_forbidden, no retry loop
            linker.link_manual("ext-uid-1", "19:external@thread.v2")
            transcript_calls.clear()
            with pytest.raises(TeamsBridgeError) as exc_info:
                await svc.sync_thread_transcripts("19:external@thread.v2", ACCOUNT_ID, bridge)
            assert exc_info.value.code == "FORBIDDEN"
            assert transcript_calls == ["/internal/v1/transcripts/19:external@thread.v2"]

            ext_links = linker.get_links_by_event("ext-uid-1")
            assert ext_links[0]["access_status"] == "external_forbidden"

            # Passive ICS scan does NOT overwrite external_forbidden back to ok
            _insert_calendar_event(
                sync_path,
                ical_uid="ext-uid-1",
                ics_raw='BEGIN:VEVENT\nX-MICROSOFT-SKYPETEAMSPROPERTIES:{"cid":"19:external@thread.v2"}\nEND:VEVENT\n',
            )
            linker.sync_ics_links()
            assert linker.get_links_by_event("ext-uid-1")[0]["access_status"] == "external_forbidden"

            # Subsequent call with skip_if_forbidden=True makes ZERO bridge requests
            skipped = await svc.sync_thread_transcripts(
                "19:external@thread.v2", ACCOUNT_ID, bridge, skip_if_forbidden=True
            )
            assert skipped["status"] == "external_forbidden"
            assert transcript_calls == ["/internal/v1/transcripts/19:external@thread.v2"]
        finally:
            await bridge.aclose()
    finally:
        set_teams_resource_resolver(None)


@pytest.mark.asyncio
async def test_sync_worker_runs_periodic_meeting_linking(tmp_path: Path) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)
    uid = "040000008200E000WORKER123456"
    _insert_calendar_event(
        sync_path,
        ical_uid=uid,
        ics_raw='BEGIN:VEVENT\r\nX-MICROSOFT-SKYPETEAMSPROPERTIES:{"cid":"19:worker_meet@thread.v2"}\r\nEND:VEVENT\r\n',
    )

    repo = TeamsRepository(teams_db_for(sync_path))
    calendar_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calendar_calls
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
                        "account": {"tenantId": "tid-1", "userMri": SELF_MRI},
                    },
                },
            )
        if path == "/internal/v1/conversations":
            return httpx.Response(200, json={"ok": True, "data": {"conversations": []}})
        if path == "/internal/v1/activity-feed":
            return httpx.Response(200, json={"ok": True, "data": {"messages": [], "_metadata": {}}})
        if path == "/internal/v1/calendar/meetings":
            calendar_calls += 1
            return httpx.Response(200, json={"ok": True, "data": {"meetings": []}})
        raise AssertionError(f"Unexpected path: {path}")

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    worker = TeamsSyncWorker(
        cfg=SimpleNamespace(teams_enabled=True, teams_retention_days=None, sync_store_db_path=sync_path),
        repo=repo,
        bridge=bridge,
    )
    try:
        res1 = await worker.run_once(now_ms=1_770_000_000_000)
        assert res1["status"] == "ok"
        assert res1["meetings_linked"] == 1
        assert calendar_calls == 1
        assert repo.get_links_by_event(uid)[0]["thread_id"] == "19:worker_meet@thread.v2"

        # Within 15m interval: throttled, zero redundant calendarView calls
        res2 = await worker.run_once(now_ms=1_770_000_060_000)
        assert res2["meetings_linked"] == 0
        assert calendar_calls == 1
    finally:
        await bridge.aclose()
