"""周期会议分范围删除 / 回复后, 本地日历存储立刻反映结果 (不等下一轮同步)。

夹具: 每周一 09:00 UTC 的系列, 首场 2026-01-05。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from src.calendar_sync import CalendarEventRepository
from src.calendar_sync.reminder import MeetingReminder
from src.calendar_sync.rsvp import send_rsvp
from src.calendar_sync.service import CalendarService

UID = "series-uid"
FIRST = datetime(2026, 1, 5, 9, 0, tzinfo=timezone.utc)
SECOND = FIRST + timedelta(days=7)
THIRD = FIRST + timedelta(days=14)
FOURTH = FIRST + timedelta(days=21)
WINDOW = (FIRST - timedelta(days=1), FIRST + timedelta(days=27))


def _seed_series(repo: CalendarEventRepository, make_event, **overrides) -> None:
    repo.upsert_from_caldav_event(
        make_event(
            UID, start=FIRST, rrule="FREQ=WEEKLY;BYDAY=MO",
            organizer="alice@example.com", response_status="NEEDS-ACTION",
            **overrides,
        ),
        source="caldav",
    )


def _reply_this(repo: CalendarEventRepository, start: datetime, status: str = "ACCEPTED") -> str:
    """只回复 start 那一场, 返回发给组织者的 REPLY 正文。"""
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp") as smtp:
        send_rsvp(
            repo, _cfg(), ical_uid=UID, response_status=status,
            recurrence_id=start.isoformat(),
        )
    return smtp.call_args.kwargs["ical_body"]


def _listing(repo: CalendarEventRepository) -> dict[datetime, str]:
    """窗口内每一场的起点 → 我的回复状态。"""
    occs = repo.list_event_occurrences(*WINDOW)
    starts = [o.occurrence_start_utc for o in occs]
    assert len(starts) == len(set(starts)), "同一场不应列出两次"
    return {o.occurrence_start_utc: o.row.response_status for o in occs}


def _cfg():
    return SimpleNamespace(
        user_email="bob@example.com",
        davmail_imap_host="127.0.0.1",
        davmail_smtp_port=1025,
        davmail_cipher_key="test-key",
        davmail_poc_mode=False,
    )


def _service_with_writer_result(fresh_db: str, result: dict):
    svc = CalendarService(db_path=fresh_db, cfg=_cfg())
    writer = MagicMock()
    writer.delete_event.return_value = {
        "action": "deleted", "ical_uid": UID, "calendar_name": "Personal", **result,
    }
    return svc, writer


# ---------- 删除 ----------

def test_delete_this_hides_only_that_occurrence(fresh_db, repo, make_event):
    _seed_series(repo, make_event)
    svc, writer = _service_with_writer_result(
        fresh_db, {"scope": "this", "recurrence_id_iso": THIRD.isoformat()},
    )
    with patch("src.calendar_sync.caldav_writer.CalDAVWriter", return_value=writer):
        svc.delete_event(ical_uid=UID, scope="this", recurrence_id_utc=THIRD)

    writer.delete_event.assert_called_once_with(
        ical_uid=UID, calendar_name=None, scope="this", recurrence_id_utc=THIRD,
    )
    assert set(_listing(svc.repo)) == {FIRST, SECOND, FOURTH}


def test_delete_future_keeps_earlier_occurrences(fresh_db, repo, make_event):
    _seed_series(repo, make_event)
    svc, writer = _service_with_writer_result(
        fresh_db,
        {
            "scope": "future",
            "recurrence_id_iso": THIRD.isoformat(),
            "rrule": "FREQ=WEEKLY;BYDAY=MO;UNTIL=20260112T090000Z",
        },
    )
    with patch("src.calendar_sync.caldav_writer.CalDAVWriter", return_value=writer):
        svc.delete_event(ical_uid=UID, scope="future", recurrence_id_utc=THIRD)

    assert set(_listing(svc.repo)) == {FIRST, SECOND}


def test_delete_series_hides_everything(fresh_db, repo, make_event):
    _seed_series(repo, make_event)
    svc, writer = _service_with_writer_result(fresh_db, {"scope": "series"})
    with patch("src.calendar_sync.caldav_writer.CalDAVWriter", return_value=writer):
        svc.delete_event(ical_uid=UID)

    assert _listing(svc.repo) == {}


def test_delete_future_falling_back_to_series_hides_everything(fresh_db, repo, make_event):
    """从第一场起删: 写入层落成 series, 本地也按整个系列处理。"""
    _seed_series(repo, make_event)
    svc, writer = _service_with_writer_result(fresh_db, {"scope": "series"})
    with patch("src.calendar_sync.caldav_writer.CalDAVWriter", return_value=writer):
        svc.delete_event(ical_uid=UID, scope="future", recurrence_id_utc=FIRST)

    assert _listing(svc.repo) == {}


# ---------- 回复 ----------

def test_rsvp_this_replies_and_marks_only_that_occurrence(repo, make_event):
    _seed_series(repo, make_event)
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp") as smtp:
        result = send_rsvp(
            repo, _cfg(), ical_uid=UID, response_status="ACCEPTED",
            recurrence_id=THIRD.isoformat(),
        )

    body = smtp.call_args.kwargs["ical_body"]
    assert "RECURRENCE-ID:20260119T090000Z" in body
    assert "DTSTART:20260119T090000Z" in body
    assert result["action"] == "sent"
    assert _listing(repo) == {
        FIRST: "NEEDS-ACTION", SECOND: "NEEDS-ACTION",
        THIRD: "ACCEPTED", FOURTH: "NEEDS-ACTION",
    }


def test_rsvp_this_twice_updates_the_same_occurrence(repo, make_event):
    _seed_series(repo, make_event)
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp"):
        send_rsvp(repo, _cfg(), ical_uid=UID, response_status="ACCEPTED",
                  recurrence_id=THIRD.isoformat())
        # 换一种写法指同一时刻, 也要落到同一场
        send_rsvp(repo, _cfg(), ical_uid=UID, response_status="DECLINED",
                  recurrence_id="2026-01-19T09:00:00Z")

    assert _listing(repo)[THIRD] == "DECLINED"


def test_rsvp_series_replies_without_recurrence_id(repo, make_event):
    _seed_series(repo, make_event)
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp") as smtp:
        send_rsvp(repo, _cfg(), ical_uid=UID, response_status="TENTATIVE")

    assert "RECURRENCE-ID" not in smtp.call_args.kwargs["ical_body"]
    assert set(_listing(repo).values()) == {"TENTATIVE"}


def test_rsvp_series_overrides_earlier_single_occurrence_reply(repo, make_event):
    _seed_series(repo, make_event)
    _reply_this(repo, THIRD, "DECLINED")
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp"):
        send_rsvp(repo, _cfg(), ical_uid=UID, response_status="ACCEPTED")

    assert set(_listing(repo).values()) == {"ACCEPTED"}


def test_rsvp_this_rejects_instant_that_is_not_an_occurrence(repo, make_event):
    _seed_series(repo, make_event)
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp") as smtp:
        with pytest.raises(ValueError, match="not found"):
            send_rsvp(
                repo, _cfg(), ical_uid=UID, response_status="ACCEPTED",
                recurrence_id=(THIRD + timedelta(days=1)).isoformat(),
            )
    smtp.assert_not_called()


def test_rsvp_this_on_non_recurring_event_replies_to_the_event(repo, make_event):
    repo.upsert_from_caldav_event(
        make_event("single", start=FIRST, organizer="alice@example.com"),
        source="caldav",
    )
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp") as smtp:
        send_rsvp(repo, _cfg(), ical_uid="single", response_status="ACCEPTED",
                  recurrence_id=FIRST.isoformat())

    assert "RECURRENCE-ID" not in smtp.call_args.kwargs["ical_body"]
    assert repo.get_by_ical_uid("single").response_status == "ACCEPTED"


# ---------- 回复过的那一场之后被删 / 被组织者取消 ----------

def test_replied_occurrence_disappears_when_deleted(fresh_db, repo, make_event):
    _seed_series(repo, make_event)
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp"):
        send_rsvp(repo, _cfg(), ical_uid=UID, response_status="ACCEPTED",
                  recurrence_id=THIRD.isoformat())
    svc, writer = _service_with_writer_result(
        fresh_db, {"scope": "this", "recurrence_id_iso": THIRD.isoformat()},
    )
    with patch("src.calendar_sync.caldav_writer.CalDAVWriter", return_value=writer):
        svc.delete_event(ical_uid=UID, scope="this", recurrence_id_utc=THIRD)

    assert set(_listing(svc.repo)) == {FIRST, SECOND, FOURTH}


def test_replied_occurrence_disappears_when_series_no_longer_has_it(repo, make_event):
    """组织者取消了那一场 (同步带回 EXDATE): 本地记下的单场回复不能变成幽灵日程。"""
    _seed_series(repo, make_event)
    with patch("src.calendar_sync.rsvp.send_itip_reply_smtp"):
        send_rsvp(repo, _cfg(), ical_uid=UID, response_status="ACCEPTED",
                  recurrence_id=THIRD.isoformat())
    _seed_series(repo, make_event, exdates=[THIRD.isoformat()])

    assert set(_listing(repo)) == {FIRST, SECOND, FOURTH}


# ---------- 回复过的那一场之后被组织者改动: 内容恒以系列为准 ----------

def test_replied_occurrence_follows_series_content(repo, make_event):
    _seed_series(repo, make_event, location="Room A", url="https://old.example.com/j")
    _reply_this(repo, THIRD)
    _seed_series(repo, make_event, location="Room B", url="https://new.example.com/j")

    replied = next(
        o for o in repo.list_event_occurrences(*WINDOW) if o.occurrence_start_utc == THIRD
    )
    assert (replied.row.location, replied.row.url) == ("Room B", "https://new.example.com/j")
    assert replied.row.response_status == "ACCEPTED"


def test_replied_occurrence_keeps_series_identity(repo, make_event):
    """提醒 / Agent 触发的幂等键带 recurrence_id: 回复不能让同一场换一个身份。"""
    _seed_series(repo, make_event)

    def identity():
        return [
            (o.row.id, o.row.recurrence_id, o.is_recurrence_instance, o.occurrence_end_utc)
            for o in repo.list_event_occurrences(*WINDOW)
        ]

    before = identity()
    _reply_this(repo, THIRD)

    assert identity() == before


def test_no_reminder_for_replied_occurrence_after_series_is_cancelled(repo, make_event):
    _seed_series(repo, make_event)
    _reply_this(repo, THIRD)
    _seed_series(repo, make_event, status="CANCELLED")

    assert MeetingReminder(repo, lead_minutes=10).tick(THIRD - timedelta(minutes=5)) == 0


def test_replying_again_uses_current_sequence_and_duration(repo, make_event):
    _seed_series(repo, make_event, sequence=0, duration_hours=1.0)
    assert "SEQUENCE:0" in _reply_this(repo, THIRD)
    _seed_series(repo, make_event, sequence=3, duration_hours=2.0)

    body = _reply_this(repo, THIRD, "DECLINED")
    assert "SEQUENCE:3" in body
    assert "DTEND:20260119T110000Z" in body
    assert "RECURRENCE-ID:20260119T090000Z" in body


def test_cancelled_replied_occurrence_is_not_reported_as_just_ended(repo, make_event):
    """窗口起点落在会议中间: 已被组织者取消的那一场不能当成刚结束的会议。"""
    _seed_series(repo, make_event)
    _reply_this(repo, THIRD)
    _seed_series(repo, make_event, exdates=[THIRD.isoformat()])

    assert repo.list_ended_occurrences(
        THIRD + timedelta(minutes=30), THIRD + timedelta(minutes=65),
    ) == []
