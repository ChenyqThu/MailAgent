"""Calendar READ endpoint response models (calendar.{eventsList,eventGet,
syncStatus,calendarNames}).

Only the READ subset is in scope for web (all calendar WRITE/RSVP/CRUD are
Electron-only reductions).

**C7 — envelope ``data`` is the bare frontend shape** (handoff codex-review-fixes
§calendar.py): the HttpApi (Workflow ②) consumes ``envelope.data`` directly as the
``CalendarApi`` return type with **no remap**, so ``data`` is the array / object the
frontend expects, NOT a ``{events,...}`` / ``{calendars,...}`` / ``{event}`` wrapper:

  * eventsList  → ``data`` = ``list[CalendarOccurrence]`` (frontend CalendarEventOccurrence[]);
                  total / window / filters live on envelope ``meta``.
  * eventGet    → ``data`` = ``CalendarEventDetail`` (frontend CalendarEventDetail; 404→null).
  * syncStatus  → ``data`` = ``list[CalendarSyncStateItem]`` (frontend CalendarSyncStateItem[]);
                  total / worker_enabled live on envelope ``meta``.
  * calendarNames → ``data`` = ``list[str]``.

The per-element models below (CalendarOccurrence / CalendarEventDetail /
CalendarSyncStateItem) are therefore the **element** shapes of those arrays (and the
eventGet object), mirroring the CLI ``calendar`` subcommand element dicts
(occurrence_to_dict / row_to_dict / list_sync_states[]). CalendarWindow / CalendarFilters
now document the ``meta.window`` / ``meta.filters`` sub-objects the events endpoint emits.

The frontend types parse `attendees` into structured CalendarEventAttendee
objects, but the CLI schema leaves `attendees` as a free-form array — we keep it
as list[Any] to forward whatever the CLI emits without lossy coercion.
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

CalendarEventSource = Literal["caldav", "email_ics", "legacy_calendar_app"]


class CalendarEventAttendee(BaseModel):
    """Structured attendee item mirroring frontend `CalendarEventAttendee`."""

    model_config = {"extra": "allow"}

    email: str
    name: Optional[str] = None
    response: Optional[str] = None
    role: Optional[str] = None


# --- events list / today / week ---------------------------------------------
class CalendarOccurrence(BaseModel):
    """One RRULE-expanded occurrence (calendar-events-list.schema.json occurrence).

    Frontend alias: CalendarEventOccurrence.
    """

    model_config = {"extra": "allow"}

    id: int = Field(..., ge=1)
    ical_uid: str
    recurrence_id: Optional[str] = None
    sequence: int = Field(..., ge=0)
    summary: str
    occurrence_start_iso: str
    occurrence_end_iso: str
    is_recurrence_instance: bool
    is_all_day: bool
    calendar_name: str
    organizer: str
    attendees: list[CalendarEventAttendee]
    location: str
    url: str
    status: str
    response_status: str
    source: CalendarEventSource
    notion_page_id: Optional[str] = None
    related_email_internal_id: Optional[int] = None


class CalendarWindow(BaseModel):
    """Shape of ``meta.window`` on ``GET /api/calendar/events`` (C7)."""

    from_iso: str
    to_iso: str


class CalendarFilters(BaseModel):
    """Shape of ``meta.filters`` on ``GET /api/calendar/events`` (C7)."""

    calendar_name: Optional[str] = None
    source: Optional[str] = None
    expand_recurrences: bool


class CalendarEventsListData(BaseModel):
    """Legacy CLI ``calendar events`` ``data`` wrapper (calendar-events-list.schema.json).

    **C7**: the web ``GET /api/calendar/events`` envelope no longer returns this
    wrapper as ``data`` — ``data`` is the bare ``list[CalendarOccurrence]`` and these
    three side fields move to envelope ``meta`` (``meta.total`` / ``meta.window`` /
    ``meta.filters``). Kept as the shared CLI-shape doc + meta field reference.
    """

    events: list[CalendarOccurrence]
    total: int = Field(..., ge=0)
    window: CalendarWindow
    filters: CalendarFilters


# --- event get --------------------------------------------------------------
class CalendarEventDetail(BaseModel):
    """Full calendar_event row (calendar-event-get.schema.json event).

    Frontend alias: CalendarEventDetail.
    """

    model_config = {"extra": "allow"}

    id: int = Field(..., ge=1)
    ical_uid: str
    recurrence_id: Optional[str]
    sequence: int = Field(..., ge=0)
    summary: str
    description: str
    location: str
    organizer: str
    attendees: list[CalendarEventAttendee]
    dtstart_iso: Optional[str]
    dtend_iso: Optional[str]
    is_all_day: bool
    rrule: str
    exdates: list[str]
    rdates: list[str]
    tzid: Optional[str] = None
    status: str
    response_status: str
    url: str
    calendar_name: str
    source: CalendarEventSource
    notion_page_id: Optional[str]
    related_email_internal_id: Optional[int]
    ics_raw: str
    last_synced_at_iso: Optional[str] = None
    created_at_iso: Optional[str] = None
    updated_at_iso: Optional[str] = None


class CalendarEventGetData(BaseModel):
    """Legacy CLI ``calendar event-get`` ``data`` wrapper (wraps a single event).

    **C7**: the web ``GET /api/calendar/events/{event_id}`` envelope returns the bare
    ``CalendarEventDetail`` as ``data`` (404→null), NOT this ``{event}`` wrapper. Kept
    as the shared CLI-shape doc.
    """

    event: CalendarEventDetail


# --- email ↔ event link (阶段 2.1 P1-3) --------------------------------------
class EmailCalendarLink(BaseModel):
    """方向 A: 邮件 internal_id → .ics uid + 日历 master 行.

    **C7**: ``GET /api/calendar/email-link/{internal_id}`` 的 envelope ``data``
    就是这个裸对象 (frontend alias: EmailCalendarLink; 404→null)。``event`` 是
    该 uid 的代表 master 行 (caldav 优先), 日历中不存在时 null + in_calendar=false;
    occurrence 展开由消费方用既有 eventsList 窗口查询完成。
    """

    model_config = {"extra": "allow"}

    internal_id: int = Field(..., ge=1)
    ical_uid: str
    method: Optional[str] = None
    recurrence_id: Optional[str] = None
    sequence: int = Field(..., ge=0)
    is_recurring: bool
    in_calendar: bool
    event: Optional[CalendarEventDetail] = None


class EventSourceEmail(BaseModel):
    """方向 B: ical_uid → 来源邀请邮件.

    **C7**: ``GET /api/calendar/events/{event_id}/source-email`` 的 envelope
    ``data`` 就是这个裸对象 (frontend alias: EventSourceEmail; 404→null)。
    多封同 uid 邮件时优先最新 METHOD:REQUEST, 无 REQUEST 时最新任意一封;
    linked_email_count = 携带该 uid 的映射邮件总数。
    """

    model_config = {"extra": "allow"}

    ical_uid: str
    internal_id: int = Field(..., ge=1)
    subject: Optional[str] = None
    sender: Optional[str] = None
    sender_name: Optional[str] = None
    date_received: Optional[str] = None
    mailbox: Optional[str] = None
    method: Optional[str] = None
    linked_email_count: int = Field(..., ge=1)


# --- sync status ------------------------------------------------------------
class CalendarSyncStateItem(BaseModel):
    """One calendar's CalDAV sync state (calendar-sync-status.schema.json).

    Frontend alias: CalendarSyncStateItem.
    """

    model_config = {"extra": "allow"}

    calendar_name: str
    ctag: Optional[str] = None
    sync_token: Optional[str] = None
    last_full_sync_at_iso: Optional[str] = None
    last_incremental_sync_at_iso: Optional[str] = None
    last_error: Optional[str] = None


class AgendaEntry(BaseModel):
    """One cross-source entry in `GET /api/calendar/agenda` (mail / matter / agent)."""

    model_config = {"extra": "allow"}

    id: str
    source: Literal["mail", "matter", "agent"]
    hot: bool
    title: str
    startIso: str
    endIso: Optional[str]
    allDay: bool
    multiDay: bool
    eventId: int = 0
    icalUid: str = ""
    recurrenceId: Optional[str] = None
    calendarName: str = ""
    matterId: str = ""
    itemId: str = ""
    agentId: str = ""


class CalendarSyncTriggerData(BaseModel):
    """Data payload of `POST /api/calendar/sync-trigger`."""

    model_config = {"extra": "allow"}

    mode: Optional[str] = None
    total_calendars: Optional[int] = None
    window: Optional[dict[str, Any]] = None
    results: list[dict[str, Any]] = Field(default_factory=list)


class CalendarWriteResultData(BaseModel):
    """Data payload of calendar write / replay routes (`POST/PATCH/DELETE`)."""

    model_config = {"extra": "allow"}

    action: Optional[str] = None
    ical_uid: Optional[str] = None
    calendar_name: Optional[str] = None


class CalendarRsvpData(BaseModel):
    """Data payload of `POST /api/calendar/events/*/rsvp`."""

    model_config = {"extra": "allow"}

    action: str
    ical_uid: str
    recurrence_id: Optional[str] = None
    source: str
    response_status: str
    to_email: Optional[str] = None
    dry_run: bool = False
    body_preview: Optional[str] = None
    organizer_freshness_warning: Optional[str] = None


class CalendarSyncStatusData(BaseModel):
    """Legacy CLI ``calendar sync-status`` ``data`` wrapper (calendar-sync-status.schema.json).

    **C7**: the web ``GET /api/calendar/sync-status`` envelope returns the bare
    ``list[CalendarSyncStateItem]`` as ``data``; ``total`` / ``worker_enabled`` move to
    envelope ``meta``. Kept as the shared CLI-shape doc + meta field reference.
    """

    calendars: list[CalendarSyncStateItem]
    total: int = Field(..., ge=0)
    worker_enabled: bool


__all__ = [
    "CalendarEventSource",
    "CalendarEventAttendee",
    "CalendarOccurrence", "CalendarWindow", "CalendarFilters",
    "CalendarEventsListData",
    "CalendarEventDetail", "CalendarEventGetData",
    "EmailCalendarLink", "EventSourceEmail",
    "CalendarSyncStateItem", "CalendarSyncStatusData",
    "AgendaEntry", "CalendarSyncTriggerData",
    "CalendarWriteResultData", "CalendarRsvpData",
]
