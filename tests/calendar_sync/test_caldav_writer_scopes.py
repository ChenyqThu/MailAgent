"""周期会议分范围删除 + 整系列编辑保留例外场次 (caldav_writer).

夹具: 每周一 09:00 UTC 的系列 (首场 2026-01-05), 带两个例外场次:
- 01-12 那场改到 10:00
- 01-26 那场只改了标题
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest
import vobject

from src.calendar_sync import caldav_writer
from src.calendar_sync._common import OccurrenceNotIsolatedError
from src.calendar_sync.caldav_writer import CalDAVWriter, build_vevent

UID = "series@mailagent.local"
FIRST = datetime(2026, 1, 5, 9, 0, tzinfo=timezone.utc)
RID_MOVED = datetime(2026, 1, 12, 9, 0, tzinfo=timezone.utc)
RID_PLAIN = datetime(2026, 1, 19, 9, 0, tzinfo=timezone.utc)
RID_RENAMED = datetime(2026, 1, 26, 9, 0, tzinfo=timezone.utc)


def _override(rid: datetime, *, start: datetime, summary: str):
    text = build_vevent(
        ical_uid=UID,
        summary=summary,
        dtstart_utc=start,
        dtend_utc=start + timedelta(minutes=30),
        organizer_email="me@example.com",
        recurrence_id=rid,
    )
    return vobject.readOne(text).vevent


def _writer_for(vcal):
    evt = MagicMock()
    evt.vobject_instance = vcal
    writer = CalDAVWriter.__new__(CalDAVWriter)
    writer.user = "me@example.com"
    writer._find_event_by_uid = MagicMock(return_value=(MagicMock(), evt))
    return writer, evt


def _series(start: datetime, rrule: str, *, hours: float = 1, **kwargs):
    """只有 master 的系列。"""
    return vobject.readOne(build_vevent(
        ical_uid=UID,
        summary="Standup",
        dtstart_utc=start,
        dtend_utc=start + timedelta(hours=hours),
        organizer_email="me@example.com",
        rrule=rrule,
        **kwargs,
    ))


def _writer(*, rrule: str | None = "FREQ=WEEKLY;BYDAY=MO", with_overrides: bool = True):
    master_body = build_vevent(
        ical_uid=UID,
        summary="Standup",
        dtstart_utc=FIRST,
        dtend_utc=FIRST + timedelta(minutes=30),
        organizer_email="me@example.com",
        rrule=rrule,
    )
    vcal = vobject.readOne(master_body)
    if with_overrides:
        vcal.add(_override(RID_MOVED, start=RID_MOVED + timedelta(hours=1), summary="Standup"))
        vcal.add(_override(RID_RENAMED, start=RID_RENAMED, summary="Standup (retro)"))
    return _writer_for(vcal)


def _split(evt):
    vevents = vobject.readOne(evt.data).vevent_list
    masters = [v for v in vevents if not hasattr(v, "recurrence_id")]
    overrides = {v.recurrence_id.value.astimezone(timezone.utc): v
                 for v in vevents if hasattr(v, "recurrence_id")}
    assert len(masters) == 1
    return vevents, masters[0], overrides


def _exdates(master) -> list[datetime]:
    return [
        d.astimezone(timezone.utc)
        for line in getattr(master, "exdate_list", [])
        for d in line.value
    ]


# ---------- 删除: 仅这一场 ----------

def test_delete_this_adds_exdate_and_keeps_series():
    writer, evt = _writer()
    result = writer.delete_event(ical_uid=UID, scope="this", recurrence_id_utc=RID_PLAIN)

    evt.delete.assert_not_called()
    vevents, master, overrides = _split(evt)
    assert _exdates(master) == [RID_PLAIN]
    assert master.rrule.value == "FREQ=WEEKLY;BYDAY=MO"
    assert set(overrides) == {RID_MOVED, RID_RENAMED}
    # DavMail 只读第一个 VEVENT 的 EXDATE
    assert vevents[0] is master
    assert result["scope"] == "this"
    assert result["action"] == "deleted"


def test_delete_this_on_override_also_removes_the_override():
    writer, evt = _writer()
    writer.delete_event(ical_uid=UID, scope="this", recurrence_id_utc=RID_MOVED)

    _, master, overrides = _split(evt)
    assert _exdates(master) == [RID_MOVED]
    assert set(overrides) == {RID_RENAMED}


def test_delete_this_rejects_instant_that_is_not_an_occurrence():
    writer, evt = _writer()
    with pytest.raises(ValueError, match="not found"):
        writer.delete_event(
            ical_uid=UID, scope="this",
            recurrence_id_utc=RID_PLAIN + timedelta(days=1),
        )
    evt.delete.assert_not_called()


def test_delete_this_on_all_day_series_writes_date_exdate():
    writer, evt = _writer_for(_series(
        datetime(2026, 1, 5, tzinfo=timezone.utc), "FREQ=WEEKLY;BYDAY=MO",
        hours=24, is_all_day=True,
    ))

    writer.delete_event(
        ical_uid=UID, scope="this",
        recurrence_id_utc=datetime(2026, 1, 19, tzinfo=timezone.utc),
    )

    assert "EXDATE;VALUE=DATE:20260119" in evt.data


def test_delete_this_twice_is_accepted():
    """超时后重试: 那一场已经在 EXDATE 里, 不能报错。"""
    writer, evt = _writer_for(_series(FIRST, "FREQ=WEEKLY;BYDAY=MO", exdates=[RID_PLAIN]))
    result = writer.delete_event(ical_uid=UID, scope="this", recurrence_id_utc=RID_PLAIN)

    evt.save.assert_called_once()
    assert result["scope"] == "this"


def _assert_refused(writer, evt, rid: datetime, *, scope: str = "this") -> None:
    with pytest.raises(OccurrenceNotIsolatedError):
        writer.delete_event(ical_uid=UID, scope=scope, recurrence_id_utc=rid)
    evt.save.assert_not_called()
    evt.delete.assert_not_called()


def test_delete_this_refused_when_neighbour_runs_into_the_same_utc_day():
    """洛杉矶夏令时每天 16:30–17:30: 前一天那场的结尾落进要删那场的 UTC 日。"""
    writer, evt = _writer_for(_series(
        datetime(2026, 7, 6, 23, 30, tzinfo=timezone.utc), "FREQ=DAILY",
    ))
    _assert_refused(writer, evt, datetime(2026, 7, 8, 23, 30, tzinfo=timezone.utc))


def test_delete_this_allowed_when_that_neighbour_is_already_deleted():
    first = datetime(2026, 7, 6, 23, 30, tzinfo=timezone.utc)
    writer, evt = _writer_for(_series(first, "FREQ=DAILY", exdates=[first]))
    target = first + timedelta(days=1)
    writer.delete_event(ical_uid=UID, scope="this", recurrence_id_utc=target)

    assert _exdates(_split(evt)[1]) == [first, target]


@pytest.mark.parametrize("scope", ["this", "future"])
def test_delete_refused_when_earlier_deletion_would_hit_a_neighbour(scope: str):
    """服务端每次都把全部 EXDATE 重新处理一遍: 以前删过的那天也会再误删一次。"""
    first = datetime(2026, 7, 6, 23, 30, tzinfo=timezone.utc)
    writer, evt = _writer_for(_series(
        first, "FREQ=DAILY", exdates=[first + timedelta(days=1)],
    ))
    _assert_refused(writer, evt, first + timedelta(days=2), scope=scope)


def test_delete_this_refused_when_neighbour_was_moved_into_the_same_utc_day():
    """周一那场单独改到周二凌晨 (UTC): 删周二那场会把它一起删掉。"""
    vcal = _series(FIRST, "FREQ=DAILY")
    vcal.add(_override(FIRST, start=FIRST + timedelta(hours=16), summary="Standup"))
    writer, evt = _writer_for(vcal)
    _assert_refused(writer, evt, FIRST + timedelta(days=1))


def test_delete_this_refused_when_the_occurrence_was_moved_to_another_utc_day():
    """那一场已改到别的日子: 服务端按原日期找不到它, 会删不掉却返回成功。"""
    vcal = _series(FIRST, "FREQ=WEEKLY;BYDAY=MO")
    vcal.add(_override(RID_PLAIN, start=RID_PLAIN + timedelta(days=1), summary="Standup"))
    writer, evt = _writer_for(vcal)
    _assert_refused(writer, evt, RID_PLAIN)


def test_delete_this_refused_on_daily_all_day_series():
    """全天场次按邮箱时区的零点起止, 相邻两天总有一天与这个 UTC 日重叠。"""
    start = datetime(2026, 1, 5, tzinfo=timezone.utc)
    writer, evt = _writer_for(_series(start, "FREQ=DAILY", hours=24, is_all_day=True))
    _assert_refused(writer, evt, start + timedelta(days=3))


# ---------- 删除: 这一场及之后 ----------

def test_delete_future_truncates_rrule_and_drops_later_overrides():
    writer, evt = _writer()
    result = writer.delete_event(ical_uid=UID, scope="future", recurrence_id_utc=RID_PLAIN)

    evt.delete.assert_not_called()
    _, master, overrides = _split(evt)
    # 最后保留的是 01-12 那场; UNTIL 是日期粒度 (见 split_series 的 F2 说明)
    assert "UNTIL=20260112T235959Z" in master.rrule.value
    assert set(overrides) == {RID_MOVED}
    assert result["scope"] == "future"
    # 给本地存储镜像用的 RRULE: UNTIL 精确到最后保留场次的起点
    assert "UNTIL=20260112T090000Z" in result["rrule"]


def test_delete_future_on_utc_series_removes_selected_occurrence_across_dst(monkeypatch):
    """master 不带 TZID 时列表按 UTC 展开: 夏令时后选中的那一场也要真的被截掉。"""
    monkeypatch.setattr(caldav_writer, "local_olson_tzid", lambda: "America/Los_Angeles")
    writer, evt = _writer_for(_series(
        datetime(2026, 1, 5, 18, 0, tzinfo=timezone.utc), "FREQ=WEEKLY;BYDAY=MO",
    ))
    result = writer.delete_event(
        ical_uid=UID, scope="future",
        recurrence_id_utc=datetime(2026, 7, 6, 18, 0, tzinfo=timezone.utc),
    )

    assert "UNTIL=20260629T235959Z" in _split(evt)[1].rrule.value
    assert "UNTIL=20260629T180000Z" in result["rrule"]


def test_delete_future_on_all_day_series_keeps_the_previous_day(monkeypatch):
    """全天日程是日历日, 不随本机时区换算: 保留的最后一场不能被一起截掉。"""
    monkeypatch.setattr(caldav_writer, "local_olson_tzid", lambda: "America/Los_Angeles")
    writer, evt = _writer_for(_series(
        datetime(2026, 1, 5, tzinfo=timezone.utc), "FREQ=WEEKLY;BYDAY=MO",
        hours=24, is_all_day=True,
    ))
    writer.delete_event(
        ical_uid=UID, scope="future",
        recurrence_id_utc=datetime(2026, 1, 19, tzinfo=timezone.utc),
    )

    assert "UNTIL=20260112T235959Z" in _split(evt)[1].rrule.value


def test_delete_future_with_no_remaining_occurrence_deletes_whole_series():
    """第一场之前已单独删掉, 再从第二场起删: 一场都不剩, 不能留一个空系列。"""
    writer, evt = _writer_for(_series(FIRST, "FREQ=WEEKLY;BYDAY=MO", exdates=[FIRST]))
    result = writer.delete_event(ical_uid=UID, scope="future", recurrence_id_utc=RID_MOVED)

    evt.delete.assert_called_once()
    evt.save.assert_not_called()
    assert result["scope"] == "series"


def test_delete_future_from_first_occurrence_deletes_whole_series():
    writer, evt = _writer()
    result = writer.delete_event(ical_uid=UID, scope="future", recurrence_id_utc=FIRST)

    evt.delete.assert_called_once()
    assert result["scope"] == "series"


# ---------- 删除: 整个系列 / 非周期 ----------

def test_delete_series_is_default_and_deletes_resource():
    writer, evt = _writer()
    result = writer.delete_event(ical_uid=UID)

    evt.delete.assert_called_once()
    assert result["scope"] == "series"


@pytest.mark.parametrize("scope", ["this", "future"])
def test_delete_non_recurring_ignores_scope(scope: str):
    writer, evt = _writer(rrule=None, with_overrides=False)
    result = writer.delete_event(ical_uid=UID, scope=scope, recurrence_id_utc=FIRST)

    evt.delete.assert_called_once()
    assert result["scope"] == "series"


# ---------- 整系列编辑保留例外场次 ----------

def test_update_event_keeps_overrides_untouched_when_start_unchanged():
    writer, evt = _writer()
    writer.update_event(ical_uid=UID, summary="Daily sync")

    _, master, overrides = _split(evt)
    assert master.summary.value == "Daily sync"
    assert master.rrule.value == "FREQ=WEEKLY;BYDAY=MO"
    assert set(overrides) == {RID_MOVED, RID_RENAMED}
    assert overrides[RID_MOVED].dtstart.value == RID_MOVED + timedelta(hours=1)
    assert overrides[RID_RENAMED].summary.value == "Standup (retro)"


def test_update_event_shifts_deleted_occurrences_with_master_start():
    """改开始时间后, 之前单独删掉的场次不能重新出现。"""
    start = datetime(2026, 3, 2, 23, 0, tzinfo=timezone.utc)
    deleted = start + timedelta(days=7)
    added = start + timedelta(days=2)
    writer, evt = _writer_for(_series(
        start, "FREQ=WEEKLY;BYDAY=MO", exdates=[deleted], rdates=[added],
    ))
    shift = timedelta(hours=1)
    writer.update_event(
        ical_uid=UID,
        dtstart_utc=start + shift,
        dtend_utc=start + shift + timedelta(hours=1),
    )

    _, master, _ = _split(evt)
    assert _exdates(master) == [deleted + shift]
    assert [d for line in master.rdate_list for d in line.value] == [added + shift]


def test_update_event_shifts_override_recurrence_ids_with_master_start():
    writer, evt = _writer()
    shift = timedelta(hours=2)
    writer.update_event(
        ical_uid=UID,
        dtstart_utc=FIRST + shift,
        dtend_utc=FIRST + shift + timedelta(minutes=30),
    )

    _, master, overrides = _split(evt)
    assert master.dtstart.value == FIRST + shift
    assert set(overrides) == {RID_MOVED + shift, RID_RENAMED + shift}
    # 例外场次自己的时间不动
    assert overrides[RID_MOVED + shift].dtstart.value == RID_MOVED + timedelta(hours=1)
    assert overrides[RID_RENAMED + shift].dtstart.value == RID_RENAMED


# ---------- 编辑: 全天系列保持 VALUE=DATE ----------

ALL_DAY_FIRST = datetime(2026, 3, 2, tzinfo=timezone.utc)
ALL_DAY_RID = datetime(2026, 3, 9, tzinfo=timezone.utc)  # 美国夏令时 03-08 切换之后


def _all_day_writer(**kwargs):
    writer, evt = _writer_for(_series(
        ALL_DAY_FIRST, "FREQ=WEEKLY;BYDAY=MO", hours=24, is_all_day=True, **kwargs,
    ))
    return writer, evt, writer._find_event_by_uid.return_value[0]


def test_update_all_day_series_keeps_exdate_and_rdate_as_date():
    writer, evt, _ = _all_day_writer(
        exdates=[ALL_DAY_RID], rdates=[datetime(2026, 3, 11, tzinfo=timezone.utc)],
    )
    writer.update_event(ical_uid=UID, summary="改标题")

    assert "DTSTART;VALUE=DATE:20260302" in evt.data
    assert "DTEND;VALUE=DATE:20260303" in evt.data
    assert "EXDATE;VALUE=DATE:20260309" in evt.data
    assert "RDATE;VALUE=DATE:20260311" in evt.data


def test_timed_series_to_all_day_keeps_excluded_day_across_dst():
    """洛杉矶 09:00 的系列: 起点在冬令时 (17:00Z), 删掉的那场在夏令时 (16:00Z)。"""
    start = datetime(2026, 3, 2, 17, 0, tzinfo=timezone.utc)
    writer, evt = _writer_for(_series(
        start, "FREQ=WEEKLY;BYDAY=MO",
        exdates=[datetime(2026, 3, 16, 16, 0, tzinfo=timezone.utc)],
    ))
    writer.update_event(
        ical_uid=UID,
        dtstart_utc=ALL_DAY_FIRST,
        dtend_utc=ALL_DAY_FIRST + timedelta(days=1),
        is_all_day=True,
    )

    assert "EXDATE;VALUE=DATE:20260316" in evt.data


def test_update_all_day_detached_occurrence_keeps_recurrence_id_as_date():
    """资源里只有被单独邀请的那一场 (没有 master)。"""
    writer, evt = _writer_for(vobject.readOne(build_vevent(
        ical_uid=UID,
        summary="Offsite",
        dtstart_utc=ALL_DAY_RID,
        dtend_utc=ALL_DAY_RID + timedelta(days=1),
        organizer_email="me@example.com",
        is_all_day=True,
        recurrence_id=ALL_DAY_RID.date(),
    )))
    writer.update_event(ical_uid=UID, summary="改标题")

    assert "RECURRENCE-ID;VALUE=DATE:20260309" in evt.data


@pytest.mark.parametrize("is_all_day", [None, True])
def test_update_one_all_day_occurrence_stays_all_day(is_all_day):
    writer, evt, _ = _all_day_writer()
    writer.update_occurrence(
        ical_uid=UID,
        recurrence_id_utc=ALL_DAY_RID,
        dtstart_utc=ALL_DAY_RID + timedelta(days=1),
        dtend_utc=ALL_DAY_RID + timedelta(days=3),
        is_all_day=is_all_day,
    )

    assert "RECURRENCE-ID;VALUE=DATE:20260309" in evt.data
    assert "DTSTART;VALUE=DATE:20260310" in evt.data
    assert "DTEND;VALUE=DATE:20260312" in evt.data
    assert "TZID=" not in evt.data


def test_update_one_all_day_occurrence_to_a_timed_one(monkeypatch):
    monkeypatch.setattr(
        caldav_writer, "local_olson_tzid", lambda: "America/Los_Angeles")
    writer, evt, _ = _all_day_writer()
    writer.update_occurrence(
        ical_uid=UID,
        recurrence_id_utc=ALL_DAY_RID,
        dtstart_utc=ALL_DAY_RID + timedelta(hours=16),
        dtend_utc=ALL_DAY_RID + timedelta(hours=17),
        is_all_day=False,
    )

    assert "RECURRENCE-ID;VALUE=DATE:20260309" in evt.data
    assert "DTSTART;TZID=America/Los_Angeles:20260309T090000" in evt.data


@pytest.mark.parametrize("is_all_day", [None, True])
def test_split_all_day_series_creates_all_day_series(is_all_day):
    writer, evt, cal = _all_day_writer()
    writer.split_series(
        ical_uid=UID, split_recurrence_id_utc=ALL_DAY_RID, summary="新系列",
        is_all_day=is_all_day,
    )

    new_body = cal.save_event.call_args[0][0]
    assert "DTSTART;VALUE=DATE:20260309" in new_body
    assert "DTEND;VALUE=DATE:20260310" in new_body
    assert "UNTIL=20260302T235959Z" in evt.data


def test_timed_series_at_utc_midnight_stays_timed():
    """UTC 零点开始的定时会议 (上海 08:00) 不能被认成全天。"""
    start = datetime(2026, 3, 2, tzinfo=timezone.utc)
    writer, evt = _writer_for(_series(start, "FREQ=WEEKLY;BYDAY=MO", hours=24))
    writer.update_occurrence(ical_uid=UID, recurrence_id_utc=ALL_DAY_RID)

    assert "VALUE=DATE" not in evt.data
    assert "RECURRENCE-ID:20260309T000000Z" in evt.data
