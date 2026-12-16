"""Tests for M4 `/api/teams/*` calendar meeting links and structured transcript endpoints."""

from __future__ import annotations

import os
import sqlite3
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
    os.path.join(tempfile.mkdtemp(prefix="mailagent-teams-m4-cfg-"), "agent_config.db"),
)

from fastapi.testclient import TestClient  # noqa: E402

from src.api.app import app  # noqa: E402
from src.api.deps import get_settings  # noqa: E402
from src.api.routers.teams import (  # noqa: E402
    get_teams_bridge_client,
    get_teams_meeting_linker,
    get_teams_repo,
    get_teams_transcript_service,
)
from src.library.db import resolve_library_db_path, resolve_library_root  # noqa: E402
from src.library.service import LibraryService  # noqa: E402
from src.mail.sync_store import SyncStore  # noqa: E402
from src.teams.bridge_client import TeamsBridgeError  # noqa: E402
from src.teams.db import TeamsDb, teams_db_for  # noqa: E402
from src.teams.meetings import TeamsMeetingLinker  # noqa: E402
from src.teams.repository import TeamsRepository  # noqa: E402
from src.teams.transcripts import TeamsTranscriptService  # noqa: E402

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
THREAD_ICS = "19:meeting_ics123@thread.v2"
THREAD_GOID = "19:meeting_goid456@thread.v2"
THREAD_EXT = "19:meeting_ext789@thread.v2"
ICAL_ICS = "040000008200E00074C5B7101A82E00800000000ICS123"
ICAL_GOID = "040000008200E00074C5B7101A82E00800000000ABCDEF"


class _StubConfig:
    def __init__(self, sync_store_db_path: str, *, teams_enabled: bool = True) -> None:
        self.sync_store_db_path = sync_store_db_path
        self.teams_enabled = teams_enabled
        self.teams_bridge_port = 18790
        self.teams_retention_days = None
        self.teams_read_writeback = False


class _FakeMeetingBridge:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.calendar_meetings: list[dict[str, Any]] = [
            {
                "objectId": "obj-goid-1",
                "cleanGlobalObjectId": ICAL_GOID.lower(),
                "iCalUid": None,
                "eventType": "singleInstance",
                "isCancelled": False,
                "threadId": THREAD_GOID,
                "skypeTeamsMeetingUrl": f"https://teams.microsoft.com/l/meetup-join/{THREAD_GOID}/0",
            }
        ]
        self.transcript_payloads: dict[str, dict[str, Any]] = {
            THREAD_ICS: {
                "threadId": THREAD_ICS,
                "meetingTitle": "Architecture Review",
                "recordingStartTime": "2026-06-01T10:00:00.000Z",
                "recordingEndTime": "2026-06-01T10:30:00.000Z",
                "source": "working_set_files",
                "driveId": "drv-1",
                "meetingCallId": "call-1",
                "documentLink": "https://contoso.sharepoint.com/t1.json",
                "speakers": ["Alice", "Bob"],
                "entries": [
                    {
                        "startOffset": "00:02:03.6712974",
                        "endOffset": "00:02:08.1254000",
                        "speakerDisplayName": "Alice",
                        "text": "Let's verify the .fffffff offset math.",
                    },
                    {
                        "startOffset": "00:02:10.0000000",
                        "endOffset": "00:02:15.5000000",
                        "speakerDisplayName": "Bob",
                        "text": "Looks exact.",
                    },
                ],
            }
        }
        self.raise_on: dict[str, Exception] = {}

    async def get_calendar_meetings(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("get_calendar_meetings", kwargs))
        if "get_calendar_meetings" in self.raise_on:
            raise self.raise_on["get_calendar_meetings"]
        return {"meetings": list(self.calendar_meetings)}

    async def get_transcript(self, thread_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("get_transcript", (thread_id, kwargs)))
        if thread_id in self.raise_on:
            raise self.raise_on[thread_id]
        return self.transcript_payloads[thread_id]

    async def aclose(self) -> None:
        return None


def _seed_sync_store_events(sync_db_path: Path) -> None:
    SyncStore(str(sync_db_path))
    now = time.time()
    ics_folded = (
        "BEGIN:VCALENDAR\r\n"
        "BEGIN:VEVENT\r\n"
        f"UID:{ICAL_ICS}\r\n"
        "X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3Amee\r\n"
        " ting_ics123%40thread.v2/0?context=%7B%7D\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    )
    conn = sqlite3.connect(str(sync_db_path))
    try:
        conn.execute(
            """
            INSERT INTO calendar_event (
                ical_uid, sequence, calendar_name, summary, dtstart_utc, dtend_utc,
                source, ics_raw, last_synced_at, created_at, updated_at
            ) VALUES (?, 0, 'Work', 'Arch Review', ?, ?, 'caldav', ?, ?, ?, ?)
            """,
            (ICAL_ICS, now, now + 1800, ics_folded, now, now, now),
        )
        conn.execute(
            """
            INSERT INTO calendar_event (
                ical_uid, sequence, calendar_name, summary, dtstart_utc, dtend_utc,
                source, ics_raw, last_synced_at, created_at, updated_at
            ) VALUES (?, 0, 'Work', 'GOID Sync', ?, ?, 'caldav', '', ?, ?, ?)
            """,
            (ICAL_GOID, now, now + 1800, now, now, now),
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture()
def m4_env(
    tmp_path: Path,
) -> Iterator[
    tuple[TestClient, TeamsRepository, TeamsMeetingLinker, TeamsTranscriptService, _FakeMeetingBridge, _StubConfig, Path]
]:
    sync_db_path = tmp_path / "data" / "sync_store.db"
    sync_db_path.parent.mkdir(parents=True, exist_ok=True)
    _seed_sync_store_events(sync_db_path)

    teams_db = TeamsDb(teams_db_for(str(sync_db_path)))
    repo = TeamsRepository(teams_db)
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        display_name="Bob",
        auth_state="ok",
        now_ms=1000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": THREAD_ICS,
            "chat_type": "meeting",
            "display_name": "Architecture Review",
            "member_count": 4,
            "sync_policy_effective": "full",
        },
        now_ms=1000,
    )

    lib_svc = LibraryService(
        resolve_library_db_path(str(sync_db_path)),
        resolve_library_root(str(sync_db_path)),
        str(sync_db_path),
    )
    linker = TeamsMeetingLinker(repo, sync_store_db_path=str(sync_db_path))
    transcript_svc = TeamsTranscriptService(
        repo,
        library_service=lib_svc,
        sync_store_db_path=str(sync_db_path),
    )
    bridge = _FakeMeetingBridge()
    cfg = _StubConfig(str(sync_db_path), teams_enabled=True)

    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_teams_repo] = lambda: repo
    app.dependency_overrides[get_teams_meeting_linker] = lambda: linker
    app.dependency_overrides[get_teams_transcript_service] = lambda: transcript_svc
    app.dependency_overrides[get_teams_bridge_client] = lambda: bridge

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, repo, linker, transcript_svc, bridge, cfg, sync_db_path

    for dep in (
        get_settings,
        get_teams_repo,
        get_teams_meeting_linker,
        get_teams_transcript_service,
        get_teams_bridge_client,
    ):
        app.dependency_overrides.pop(dep, None)


def test_m4_endpoints_require_auth(m4_env, monkeypatch: pytest.MonkeyPatch) -> None:
    import src.api.auth as auth_mod

    client, _, _, _, _, _, _ = m4_env
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    for method, path in [
        ("GET", f"/api/teams/meetings/by-event/{ICAL_ICS}"),
        ("POST", "/api/teams/meetings/link"),
        ("DELETE", f"/api/teams/meetings/link?icalUid={ICAL_ICS}&threadId={THREAD_ICS}"),
        ("POST", "/api/teams/meetings/sync"),
        ("GET", "/api/teams/transcripts/1"),
        ("POST", f"/api/teams/conversations/{THREAD_ICS}/transcripts/sync"),
    ]:
        r = client.request(method, path)
        assert r.status_code in (401, 403), f"{method} {path} must require auth"


def test_meetings_sync_ics_goid_and_manual_link_unlink(m4_env) -> None:
    client, _, _, _, bridge, cfg, sync_db_path = m4_env

    # Unlinked before sync -> 200 with linked=False
    r0 = client.get(f"/api/teams/meetings/by-event/{ICAL_ICS}")
    assert r0.status_code == 200
    assert r0.json()["data"]["linked"] is False
    assert r0.json()["data"]["link"] is None

    # Sync meetings (Tier 1 ICS + Tier 2 calendarView cleanGlobalObjectId)
    r_sync = client.post("/api/teams/meetings/sync", json={"includeCalendarView": True})
    assert r_sync.status_code == 200
    d_sync = r_sync.json()["data"]
    assert d_sync["icsLinked"] == 1
    assert d_sync["calendarViewMatched"] == 1
    assert d_sync["bridgeStatus"] == "ok"

    # Lookup ICS-linked event (case-insensitive)
    r1 = client.get(f"/api/teams/meetings/by-event/{ICAL_ICS.lower()}")
    assert r1.status_code == 200
    d1 = r1.json()["data"]
    assert d1["linked"] is True
    assert d1["link"]["threadId"] == THREAD_ICS
    assert d1["link"]["linkSource"] == "ics_xprop"
    assert d1["conversation"]["conversationId"] == THREAD_ICS

    # Lookup GOID-linked event
    r2 = client.get(f"/api/teams/meetings/by-event/{ICAL_GOID}")
    assert r2.status_code == 200
    assert r2.json()["data"]["link"]["linkSource"] == "teams_goid"
    assert r2.json()["data"]["link"]["threadId"] == THREAD_GOID

    # Manual link + unlink
    r_man = client.post(
        "/api/teams/meetings/link",
        json={"icalUid": "UID-MANUAL-1", "threadId": THREAD_EXT, "joinUrl": "https://teams.microsoft.com/l/meetup-join/x"},
    )
    assert r_man.status_code == 200
    assert r_man.json()["data"]["linkSource"] == "manual"

    r_un = client.delete(f"/api/teams/meetings/link?icalUid=UID-MANUAL-1&threadId={THREAD_EXT}")
    assert r_un.status_code == 200
    assert r_un.json()["data"]["unlinked"] is True
    assert client.get("/api/teams/meetings/by-event/UID-MANUAL-1").json()["data"]["linked"] is False

    # Disabled bridge skips calendarView cleanly
    bridge.calls.clear()
    cfg.teams_enabled = False
    r_off = client.post("/api/teams/meetings/sync")
    assert r_off.status_code == 200
    assert r_off.json()["data"]["bridgeStatus"] == "disabled"
    assert bridge.calls == []

    # Verify sync_store.db::calendar_event was never mutated
    conn = sqlite3.connect(str(sync_db_path))
    try:
        cnt = conn.execute("SELECT COUNT(*) FROM calendar_event").fetchone()[0]
        assert cnt == 2
    finally:
        conn.close()


def test_transcripts_sync_detail_library_projection_and_forbidden(m4_env) -> None:
    client, repo, linker, _, bridge, _, _ = m4_env
    linker.link_manual(ICAL_ICS, THREAD_ICS)
    linker.link_manual("UID-EXT-1", THREAD_EXT)

    # Sync transcript -> ingests entries with exact .fffffff ms math + projects to library.db
    r_sync = client.post(f"/api/teams/conversations/{THREAD_ICS}/transcripts/sync")
    assert r_sync.status_code == 200
    d_sync = r_sync.json()["data"]
    assert d_sync["status"] == "ok"
    tr = d_sync["transcript"]
    assert tr is not None
    assert tr["entryCount"] == 2
    assert tr["libraryFileId"] is not None
    assert tr["speakers"] == ["Alice", "Bob"]

    # Fetch full transcript detail
    r_det = client.get(f"/api/teams/transcripts/{tr['id']}")
    assert r_det.status_code == 200
    det = r_det.json()["data"]
    assert det["entries"][0]["startOffsetMs"] == 123671  # 00:02:03.6712974
    assert det["entries"][0]["endOffsetMs"] == 128125    # 00:02:08.1254000
    assert det["entries"][0]["speakerName"] == "Alice"
    assert det["libraryFileId"] == tr["libraryFileId"]

    # by-event now carries the synced transcript
    r_ev = client.get(f"/api/teams/meetings/by-event/{ICAL_ICS}")
    assert r_ev.status_code == 200
    assert len(r_ev.json()["data"]["transcripts"]) == 1

    # Missing transcript -> 404
    assert client.get("/api/teams/transcripts/999999").status_code == 404

    # External forbidden (403) marks link access_status='external_forbidden' and returns 403
    bridge.raise_on[THREAD_EXT] = TeamsBridgeError("FORBIDDEN", "external tenant", http_status=403)
    r_forb = client.post(f"/api/teams/conversations/{THREAD_EXT}/transcripts/sync")
    assert r_forb.status_code == 403
    assert r_forb.json()["error"]["code"] == "E_AUTH_FAILED"
    links = repo.get_links_by_event("UID-EXT-1")
    assert links[0]["access_status"] == "external_forbidden"
