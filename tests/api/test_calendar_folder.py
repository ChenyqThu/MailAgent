"""calendar READ endpoints (src/api/routers/calendar.py).

Phase B §2 calendar READ endpoints. Exercised against a REAL-schema SQLite DB
(conftest `cal_folder_client` / `cal_folder_db`) seeded with calendar_event
rows, going through the actual CalendarService the router builds internally.

Discipline checks the handoff calls out for this lane (§2):
  - calendar reads carry the §3.4 envelope with meta.source='sqlite'.

NOTE: the old folder READ endpoints (/api/folder/{folder}/list|search|{id},
/by-id, /sync-status) backed by the never-used folder_email table were removed
in P6 (folder_sync display-path cleanup); their tests went with them.
"""

from __future__ import annotations

from tests.api.conftest import (
    CAL_DELETED_UID,
    CAL_EVENT_UID,
    CAL_INVITE_EMAIL_ID,
    CAL_NAME,
    CAL_NOCAL_EMAIL_ID,
    CAL_NOCAL_UID,
    CAL_PLAIN_EMAIL_ID,
    CAL_WINDOW_FROM,
    CAL_WINDOW_TO,
)


def _ok_envelope(payload: dict) -> None:
    assert payload["status"] == "success"
    assert payload["schema_version"] == 1
    assert payload["error"] is None
    assert payload["meta"]["source"] == "sqlite"
    assert payload["meta"]["duration_ms"] >= 0


def _err(payload: dict, *, code: str) -> None:
    assert payload["status"] == "error"
    assert payload["data"] is None
    assert payload["error"]["code"] == code


# ===========================================================================
# GET /api/calendar/events
# ===========================================================================


def test_calendar_events_window(cal_folder_client):
    r = cal_folder_client.get(
        "/api/calendar/events",
        params={"fromIso": CAL_WINDOW_FROM, "toIso": CAL_WINDOW_TO},
    )
    assert r.status_code == 200
    body = r.json()
    _ok_envelope(body)
    # C7: data is the bare CalendarEventOccurrence[] (not {events,total,window,filters}).
    data = body["data"]
    assert isinstance(data, list)
    assert len(data) == 1  # the soft-deleted event is excluded.
    ev = data[0]
    assert ev["ical_uid"] == CAL_EVENT_UID
    assert ev["summary"] == "Sprint Planning"
    assert ev["calendar_name"] == CAL_NAME
    # occurrence shape (occurrence_to_dict) — ISO occurrence bounds present.
    assert ev["occurrence_start_iso"].startswith("2026-06-01")
    # C7: total / window / filters moved onto envelope meta.
    assert body["meta"]["total"] == 1
    assert body["meta"]["limit"] == 1000
    assert body["meta"]["window"]["from_iso"].startswith("2026-06-01")
    assert "filters" in body["meta"]


def test_calendar_events_default_window_7d(cal_folder_client):
    # No fromIso/toIso → defaults to today 00:00 UTC + 7d. The 2026-06 event is
    # outside "today" but the endpoint must still 200 with a valid envelope.
    r = cal_folder_client.get("/api/calendar/events")
    assert r.status_code == 200
    _ok_envelope(r.json())
    # C7: data is the bare occurrences array.
    assert isinstance(r.json()["data"], list)


def test_calendar_events_filter_calendar_name(cal_folder_client):
    r = cal_folder_client.get(
        "/api/calendar/events",
        params={
            "fromIso": CAL_WINDOW_FROM, "toIso": CAL_WINDOW_TO,
            "calendarName": CAL_NAME,
        },
    )
    assert r.status_code == 200
    body = r.json()
    # C7: filters live on meta; data is the bare occurrences array.
    assert body["meta"]["filters"]["calendar_name"] == CAL_NAME
    assert [e["ical_uid"] for e in body["data"]] == [CAL_EVENT_UID]


def test_calendar_events_bad_source_400(cal_folder_client):
    r = cal_folder_client.get("/api/calendar/events", params={"source": "bogus"})
    assert r.status_code == 400
    _err(r.json(), code="E_INVALID_ARG")


def test_calendar_events_bad_from_iso_400(cal_folder_client):
    r = cal_folder_client.get(
        "/api/calendar/events", params={"fromIso": "not-a-date"}
    )
    assert r.status_code == 400
    _err(r.json(), code="E_INVALID_ARG")


def test_calendar_events_limit_out_of_range_422(cal_folder_client):
    r = cal_folder_client.get("/api/calendar/events", params={"limit": 999999})
    assert r.status_code == 422  # FastAPI le=5000 validation, not our envelope.


# ===========================================================================
# GET /api/calendar/events/{event_id}
# ===========================================================================


def test_calendar_event_get(cal_folder_client):
    r = cal_folder_client.get(f"/api/calendar/events/{CAL_EVENT_UID}")
    assert r.status_code == 200
    body = r.json()
    _ok_envelope(body)
    # C7: data is the bare CalendarEventDetail (full row_to_dict — has
    # description/ics_raw), NOT a {event} wrapper.
    ev = body["data"]
    assert ev["ical_uid"] == CAL_EVENT_UID
    assert ev["summary"] == "Sprint Planning"
    assert "description" in ev
    assert ev["dtstart_iso"].startswith("2026-06-01")


def test_calendar_event_get_missing_404(cal_folder_client):
    r = cal_folder_client.get("/api/calendar/events/does-not-exist")
    assert r.status_code == 404
    _err(r.json(), code="E_NOT_FOUND")


def test_calendar_event_get_bad_source_400(cal_folder_client):
    r = cal_folder_client.get(
        f"/api/calendar/events/{CAL_EVENT_UID}", params={"source": "nope"}
    )
    assert r.status_code == 400
    _err(r.json(), code="E_INVALID_ARG")


def test_calendar_event_get_slash_uid_reaches_service_via_by_uid_and_path(
    cal_folder_client, monkeypatch
):
    """实测 FastAPI/Starlette 真实 ASGI 路由：含 `/` / 特殊后缀的合法 RFC 5545 UID
    可经 `/events/by-uid?uid=...` 与 legacy `/events/{event_id:path}` 完整抵达业务层。
    """
    from src.calendar_sync.service import CalendarService

    seen: list[tuple[str, str, str | None]] = []

    def fake_get_event(self, *, ical_uid, source="caldav", recurrence_id=None):
        seen.append((ical_uid, source, recurrence_id))
        return {
            "event": {
                "id": 999,
                "ical_uid": ical_uid,
                "recurrence_id": recurrence_id,
                "sequence": 0,
                "summary": "Slash UID Event",
                "description": "",
                "location": "",
                "organizer": "",
                "attendees": [],
                "dtstart_iso": "2026-06-01T02:00:00+00:00",
                "dtend_iso": "2026-06-01T03:00:00+00:00",
                "is_all_day": False,
                "rrule": "",
                "exdates": [],
                "rdates": [],
                "tzid": None,
                "status": "CONFIRMED",
                "response_status": "NEEDS-ACTION",
                "url": "",
                "calendar_name": "Calendar",
                "source": source,
                "notion_page_id": None,
                "related_email_internal_id": None,
                "ics_raw": "",
            }
        }

    monkeypatch.setattr(CalendarService, "get_event", fake_get_event)

    # 1. Canonical lossless query 路由 — 即使含 `/source-email`、`//`、`..`、`%` 也能完整抵达
    tricky_uid = "uid a/b/source-email"
    r1 = cal_folder_client.get(
        "/api/calendar/events/by-uid",
        params={"uid": tricky_uid, "source": "caldav", "recurrenceId": "2026-06-01T02:00:00Z"},
    )
    assert r1.status_code == 200
    _ok_envelope(r1.json())
    assert r1.json()["data"]["ical_uid"] == tricky_uid

    dot_uid = "org//cal/../evt%2F1"
    r2 = cal_folder_client.get("/api/calendar/events/by-uid", params={"uid": dot_uid})
    assert r2.status_code == 200
    assert r2.json()["data"]["ical_uid"] == dot_uid

    # 2. Legacy `{event_id:path}` path 兼容路由 — ASGI 解码 %2F 后仍匹配并保留 `/`
    r3 = cal_folder_client.get("/api/calendar/events/uid%20a%2Fb")
    assert r3.status_code == 200
    assert r3.json()["data"]["ical_uid"] == "uid a/b"

    # 3. 缺 uid query 参数时应触发 FastAPI 422 校验（不能被 `{event_id:path}` 吞掉当成 uid="by-uid"）
    r4 = cal_folder_client.get("/api/calendar/events/by-uid")
    assert r4.status_code == 422

    assert seen == [
        ("uid a/b/source-email", "caldav", "2026-06-01T02:00:00Z"),
        ("org//cal/../evt%2F1", "caldav", None),
        ("uid a/b", "caldav", None),
    ]


# ===========================================================================
# GET /api/calendar/email-link/{internal_id} (阶段 2.1 P1-3 方向 A)
# ===========================================================================


def test_calendar_email_link(cal_folder_client):
    r = cal_folder_client.get(f"/api/calendar/email-link/{CAL_INVITE_EMAIL_ID}")
    assert r.status_code == 200
    body = r.json()
    _ok_envelope(body)
    # C7: data is the bare EmailCalendarLink object.
    link = body["data"]
    assert link["internal_id"] == CAL_INVITE_EMAIL_ID
    assert link["ical_uid"] == CAL_EVENT_UID
    assert link["method"] == "REQUEST"
    assert link["in_calendar"] is True
    assert link["event"]["ical_uid"] == CAL_EVENT_UID
    assert link["event"]["summary"] == "Sprint Planning"


def test_calendar_email_link_uid_without_calendar_row(cal_folder_client):
    # 映射命中但 uid 无 calendar_event 行 → 200 + in_calendar=false + event=null
    r = cal_folder_client.get(f"/api/calendar/email-link/{CAL_NOCAL_EMAIL_ID}")
    assert r.status_code == 200
    link = r.json()["data"]
    assert link["ical_uid"] == CAL_NOCAL_UID
    assert link["in_calendar"] is False
    assert link["event"] is None


def test_calendar_email_link_plain_email_404(cal_folder_client):
    r = cal_folder_client.get(f"/api/calendar/email-link/{CAL_PLAIN_EMAIL_ID}")
    assert r.status_code == 404
    _err(r.json(), code="E_NOT_FOUND")


# ===========================================================================
# GET /api/calendar/events/{event_id}/source-email (阶段 2.1 P1-3 方向 B)
# ===========================================================================


def test_calendar_event_source_email_prefers_latest_request(cal_folder_client):
    r = cal_folder_client.get(f"/api/calendar/events/{CAL_EVENT_UID}/source-email")
    assert r.status_code == 200
    body = r.json()
    _ok_envelope(body)
    # C7: data is the bare EventSourceEmail object. 两封同 uid (REQUEST 新 +
    # CANCEL 旧) → 选最新 REQUEST。
    src = body["data"]
    assert src["ical_uid"] == CAL_EVENT_UID
    assert src["internal_id"] == CAL_INVITE_EMAIL_ID
    assert src["method"] == "REQUEST"
    assert src["subject"] == "Sprint Planning invite"
    assert src["linked_email_count"] == 2


def test_calendar_event_source_email_missing_404(cal_folder_client):
    r = cal_folder_client.get("/api/calendar/events/uid-caldav-only/source-email")
    assert r.status_code == 404
    _err(r.json(), code="E_NOT_FOUND")


def test_calendar_event_source_email_slash_uid_routes(cal_folder_client, monkeypatch):
    from src.calendar_sync.service import CalendarService

    seen: list[str] = []

    def fake_src(self, *, ical_uid):
        seen.append(ical_uid)
        return {
            "ical_uid": ical_uid,
            "internal_id": 123,
            "method": "REQUEST",
            "subject": "Invite",
            "linked_email_count": 1,
        }

    monkeypatch.setattr(CalendarService, "get_event_source_email", fake_src)

    r1 = cal_folder_client.get(
        "/api/calendar/events/by-uid/source-email", params={"uid": "uid a/b"}
    )
    assert r1.status_code == 200
    assert r1.json()["data"]["ical_uid"] == "uid a/b"

    # Legacy `{event_id:path}/source-email` 必须在 `{event_id:path}` 之前注册
    r2 = cal_folder_client.get("/api/calendar/events/uid%20a%2Fb/source-email")
    assert r2.status_code == 200
    assert r2.json()["data"]["ical_uid"] == "uid a/b"

    assert seen == ["uid a/b", "uid a/b"]


# ===========================================================================
# GET /api/calendar/sync-status
# ===========================================================================


def test_calendar_sync_status(cal_folder_client):
    r = cal_folder_client.get("/api/calendar/sync-status")
    assert r.status_code == 200
    body = r.json()
    _ok_envelope(body)
    # C7: data is the bare CalendarSyncStateItem[] (not {calendars,total,worker_enabled}).
    data = body["data"]
    assert isinstance(data, list)
    assert len(data) == 1
    cal = data[0]
    assert cal["calendar_name"] == CAL_NAME
    assert cal["ctag"] == "ctag-1"
    assert cal["sync_token"] == "tok-1"
    # C7: total / worker_enabled moved onto envelope meta. worker_enabled mirrors
    # config CALENDAR_CALDAV_SYNC_ENABLED (stub → False).
    assert body["meta"]["total"] == 1
    assert body["meta"]["worker_enabled"] is False


# ===========================================================================
# GET /api/calendar/names
# ===========================================================================


def test_calendar_names_excludes_deleted(cal_folder_client):
    r = cal_folder_client.get("/api/calendar/names")
    assert r.status_code == 200
    body = r.json()
    _ok_envelope(body)
    # distinct non-deleted calendar_name only → "Work", NOT the soft-deleted
    # "GhostCal".
    assert body["data"] == [CAL_NAME]
    assert "GhostCal" not in body["data"]
    assert body["meta"]["count"] == 1
    # sanity: the deleted uid never leaks into names.
    assert CAL_DELETED_UID not in str(body["data"])


# ===========================================================================
# POST /api/calendar/sync-trigger — 远程手动同步触发 (sync_now mock 掉, 不真连 CalDAV)
# ===========================================================================


def test_calendar_sync_trigger_ok(cal_folder_client, monkeypatch):
    captured: dict = {}

    def fake_sync_now(self, *, full=True, calendar_name=None, **_kw):
        captured["full"] = full
        captured["calendar_name"] = calendar_name
        return {
            "mode": "full", "total_calendars": 1,
            "window": {"from_iso": "2026-06-01T00:00:00+00:00",
                       "to_iso": "2026-12-01T00:00:00+00:00"},
            "results": [{"calendar_name": "Work", "mode": "full", "upserted": 3}],
        }

    from src.calendar_sync.service import CalendarService
    monkeypatch.setattr(CalendarService, "sync_now", fake_sync_now)

    r = cal_folder_client.post(
        "/api/calendar/sync-trigger", json={"full": True, "calendarName": "Work"}
    )
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "success"
    assert body["error"] is None
    # mutating 端点 → meta.source='cli' (不是读端点的 'sqlite').
    assert body["meta"]["source"] == "cli"
    # data = sync_now 结果 dict, 原样透传 (不 remap).
    assert body["data"]["mode"] == "full"
    assert body["data"]["results"][0]["upserted"] == 3
    # body 正确解包到 sync_now kwargs.
    assert captured == {"full": True, "calendar_name": "Work"}


def test_calendar_sync_trigger_defaults_full_true(cal_folder_client, monkeypatch):
    captured: dict = {}

    def fake_sync_now(self, *, full=True, calendar_name=None, **_kw):
        captured["full"] = full
        captured["calendar_name"] = calendar_name
        return {"mode": "full", "total_calendars": 0, "results": []}

    from src.calendar_sync.service import CalendarService
    monkeypatch.setattr(CalendarService, "sync_now", fake_sync_now)

    # 空 body → full 默认 True, calendar_name None.
    r = cal_folder_client.post("/api/calendar/sync-trigger", json={})
    assert r.status_code == 200
    assert captured == {"full": True, "calendar_name": None}


def test_calendar_sync_trigger_bad_full_400(cal_folder_client):
    r = cal_folder_client.post("/api/calendar/sync-trigger", json={"full": "yes"})
    assert r.status_code == 400
    _err(r.json(), code="E_INVALID_ARG")


def test_calendar_sync_trigger_value_error_400(cal_folder_client, monkeypatch):
    def bad(self, **_kw):
        raise ValueError("past_days >= 0 and future_days > 0")

    from src.calendar_sync.service import CalendarService
    monkeypatch.setattr(CalendarService, "sync_now", bad)

    r = cal_folder_client.post("/api/calendar/sync-trigger", json={"full": False})
    assert r.status_code == 400
    _err(r.json(), code="E_INVALID_ARG")


def test_calendar_sync_trigger_caldav_fail_502(cal_folder_client, monkeypatch):
    def boom(self, **_kw):
        raise RuntimeError("connection refused: DavMail 1080 down")

    from src.calendar_sync.service import CalendarService
    monkeypatch.setattr(CalendarService, "sync_now", boom)

    r = cal_folder_client.post("/api/calendar/sync-trigger", json={})
    assert r.status_code == 502
    _err(r.json(), code="E_CALDAV")
