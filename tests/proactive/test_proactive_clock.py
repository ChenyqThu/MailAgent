"""主动层时段判定的纯函数（stage-2 契约 7.4、6.2、6.3、4.3）。"""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from src.proactive.clock import (
    brief_due_at,
    check_in_slots,
    current_check_in_slot,
    first_wrap_up_at_or_after,
    local_day,
    next_brief_at,
    settings_zone,
    zone_state,
)
from src.proactive.settings import sanitize_proactive_settings

LA = ZoneInfo("America/Los_Angeles")


def _settings(**patch):
    return sanitize_proactive_settings({"timezone": "America/Los_Angeles", **patch}, strict=True)


def _la(y, mo, d, h, mi=0):
    return int(datetime(y, mo, d, h, mi, tzinfo=LA).timestamp() * 1000)


def _utc(y, mo, d, h, mi=0):
    return int(datetime(y, mo, d, h, mi, tzinfo=timezone.utc).timestamp() * 1000)


# 2026-12-14 是周一，2026-12-19 是周六。


def test_local_day_uses_zone():
    assert local_day(_utc(2026, 12, 20, 7, 30), LA) == "2026-12-19"
    assert local_day(_utc(2026, 12, 20, 8, 0), LA) == "2026-12-20"
    assert local_day(_utc(2026, 12, 20, 7, 30), ZoneInfo("Asia/Tokyo")) == "2026-12-20"


@pytest.mark.parametrize(
    "when,expected",
    [
        (_la(2026, 12, 14, 23, 0), "quiet"),  # 周一夜里
        (_la(2026, 12, 15, 0, 0), "quiet"),  # 跨过午夜
        (_la(2026, 12, 15, 7, 59), "quiet"),
        (_la(2026, 12, 15, 8, 0), "off_hours"),  # 免打扰结束、未到上班
        (_la(2026, 12, 15, 8, 59), "off_hours"),
        (_la(2026, 12, 15, 9, 0), "work"),
        (_la(2026, 12, 15, 17, 59), "work"),
        (_la(2026, 12, 15, 18, 0), "off_hours"),
        (_la(2026, 12, 15, 21, 59), "off_hours"),
        (_la(2026, 12, 15, 22, 0), "quiet"),
        (_la(2026, 12, 19, 12, 0), "non_work_day"),
        (_la(2026, 12, 19, 23, 0), "quiet"),  # 免打扰先于工作日判断
    ],
)
def test_zone_state_default_with_quiet_across_midnight(when, expected):
    assert zone_state(when, _settings()) == expected


def test_zone_state_work_day_boundaries_without_quiet():
    s = _settings(quiet_enabled=False)
    assert zone_state(_la(2026, 12, 18, 23, 59), s) == "off_hours"  # 周五夜
    assert zone_state(_la(2026, 12, 19, 0, 0), s) == "non_work_day"  # 周六零点
    assert zone_state(_la(2026, 12, 20, 23, 59), s) == "non_work_day"  # 周日夜
    assert zone_state(_la(2026, 12, 21, 0, 0), s) == "off_hours"  # 周一零点
    weekend = _settings(quiet_enabled=False, work_days=[6, 7])
    assert zone_state(_la(2026, 12, 19, 10, 0), weekend) == "work"
    assert zone_state(_la(2026, 12, 14, 10, 0), weekend) == "non_work_day"
    assert zone_state(_la(2026, 12, 14, 10, 0), _settings(work_days=[])) == "non_work_day"


def test_zone_state_quiet_within_day():
    s = _settings(quiet_start="12:00", quiet_end="13:00")
    assert zone_state(_la(2026, 12, 14, 11, 59), s) == "work"
    assert zone_state(_la(2026, 12, 14, 12, 0), s) == "quiet"
    assert zone_state(_la(2026, 12, 14, 13, 0), s) == "work"
    assert zone_state(_la(2026, 12, 14, 23, 0), s) == "off_hours"


def test_brief_due_at_default_and_pushed_out_of_quiet():
    assert brief_due_at("2026-12-14", _settings()) == _la(2026, 12, 14, 8, 30)
    # 落在跨午夜免打扰的早晨那半段：顺延到免打扰结束
    assert brief_due_at("2026-12-14", _settings(brief_time="07:00")) == _la(2026, 12, 14, 8, 0)
    # 恰好等于免打扰结束：不在免打扰里
    assert brief_due_at("2026-12-14", _settings(brief_time="08:00")) == _la(2026, 12, 14, 8, 0)
    # 关掉免打扰：照原样
    s = _settings(brief_time="07:00", quiet_enabled=False)
    assert brief_due_at("2026-12-14", s) == _la(2026, 12, 14, 7, 0)
    # 不跨午夜的免打扰
    s = _settings(quiet_start="06:00", quiet_end="09:15")
    assert brief_due_at("2026-12-14", s) == _la(2026, 12, 14, 9, 15)
    # 落在夜里那半段：结束在第二天
    assert brief_due_at("2026-12-14", _settings(brief_time="23:00")) == _la(2026, 12, 15, 8, 0)


def test_check_in_slots_default_interval_not_dividing_work_hours():
    slots = check_in_slots("2026-12-14", _settings())
    assert [s.slot_key for s in slots] == [
        "check_in:2026-12-14T11:30",
        "check_in:2026-12-14T14:00",
        "check_in:2026-12-14T16:30",
    ]
    assert [s.at_ms for s in slots] == [
        _la(2026, 12, 14, 11, 30),
        _la(2026, 12, 14, 14, 0),
        _la(2026, 12, 14, 16, 30),
    ]


def test_check_in_slots_other_intervals_and_edges():
    keys = lambda s: [x.slot_key.rsplit("T", 1)[1] for x in s]  # noqa: E731
    hourly = check_in_slots("2026-12-14", _settings(check_in_interval_min=60))
    assert keys(hourly) == ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"]
    assert keys(check_in_slots("2026-12-14", _settings(check_in_interval_min=240))) == ["13:00", "17:00"]
    assert keys(check_in_slots("2026-12-14", _settings(check_in_interval_min=90))) == [
        "10:30",
        "12:00",
        "13:30",
        "15:00",
        "16:30",
    ]
    assert check_in_slots("2026-12-19", _settings()) == []  # 周六
    assert check_in_slots("2026-12-14", _settings(work_days=[])) == []
    short = _settings(work_start="09:00", work_end="10:00", check_in_interval_min=60)
    assert check_in_slots("2026-12-14", short) == []


@pytest.mark.parametrize(
    "when,expected_key",
    [
        (_la(2026, 12, 14, 9, 0), None),
        (_la(2026, 12, 14, 11, 29), None),
        (_la(2026, 12, 14, 11, 30), "check_in:2026-12-14T11:30"),
        (_la(2026, 12, 14, 13, 59), "check_in:2026-12-14T11:30"),
        (_la(2026, 12, 14, 14, 0), "check_in:2026-12-14T14:00"),
        (_la(2026, 12, 14, 17, 59), "check_in:2026-12-14T16:30"),
        (_la(2026, 12, 14, 18, 0), None),
        (_la(2026, 12, 19, 14, 0), None),
    ],
)
def test_current_check_in_slot(when, expected_key):
    slot = current_check_in_slot(when, _settings())
    assert (slot.slot_key if slot else None) == expected_key


def test_current_check_in_slot_skips_slot_inside_quiet():
    s = _settings(quiet_start="13:30", quiet_end="15:00")
    assert current_check_in_slot(_la(2026, 12, 14, 13, 0), s).slot_key == "check_in:2026-12-14T11:30"
    assert current_check_in_slot(_la(2026, 12, 14, 14, 30), s) is None
    # 免打扰结束后也不补 14:00 那一次
    assert current_check_in_slot(_la(2026, 12, 14, 15, 10), s) is None
    assert current_check_in_slot(_la(2026, 12, 14, 16, 30), s).slot_key == "check_in:2026-12-14T16:30"


def test_next_brief_at_next_work_day():
    s = _settings()
    assert next_brief_at(_la(2026, 12, 14, 10, 0), s) == _la(2026, 12, 15, 8, 30)
    # 今天的简报还没到也取下一个本地日
    assert next_brief_at(_la(2026, 12, 14, 7, 0), s) == _la(2026, 12, 15, 8, 30)
    # 跨周末：周五、周六、周日都落到周一
    assert next_brief_at(_la(2026, 12, 18, 15, 0), s) == _la(2026, 12, 21, 8, 30)
    assert next_brief_at(_la(2026, 12, 19, 9, 0), s) == _la(2026, 12, 21, 8, 30)
    assert next_brief_at(_la(2026, 12, 20, 23, 30), s) == _la(2026, 12, 21, 8, 30)


def test_next_brief_at_without_work_days_falls_back_to_tomorrow():
    now = _la(2026, 12, 18, 15, 0)
    got = next_brief_at(now, _settings(work_days=[]))
    assert got == _la(2026, 12, 19, 8, 30)
    assert got > now


# America/Los_Angeles 2026：3 月 8 日 02:00 跳到 03:00；11 月 1 日 02:00 退回 01:00。


def test_dst_spring_forward():
    s = _settings(quiet_enabled=False, brief_time="02:30")
    # 不存在的 02:30 顺延到跳变点 03:00 PDT = 10:00Z
    assert brief_due_at("2026-03-08", s) == _utc(2026, 3, 8, 10, 0)
    # 固定的 08:30 墙钟在跳变前后各自换算
    d = _settings()
    assert brief_due_at("2026-03-06", d) == _utc(2026, 3, 6, 16, 30)  # PST
    assert brief_due_at("2026-03-09", d) == _utc(2026, 3, 9, 15, 30)  # PDT
    assert next_brief_at(_la(2026, 3, 6, 12, 0), d) == _utc(2026, 3, 9, 15, 30)
    # 同一个 UTC 时刻在跳变后是 09:00 上班
    assert zone_state(_utc(2026, 3, 9, 16, 0), d) == "work"
    assert zone_state(_utc(2026, 3, 6, 16, 0), d) == "off_hours"
    night = _settings(
        quiet_enabled=False, work_days=[7], work_start="00:00", work_end="06:00", check_in_interval_min=60
    )
    slots = {x.slot_key: x.at_ms for x in check_in_slots("2026-03-08", night)}
    assert slots["check_in:2026-03-08T02:00"] == _utc(2026, 3, 8, 10, 0)


def test_dst_fall_back():
    s = _settings(quiet_enabled=False, brief_time="01:30")
    # 重复的 01:30 取第一次（PDT）= 08:30Z，而不是 PST 的 09:30Z
    assert brief_due_at("2026-11-01", s) == _utc(2026, 11, 1, 8, 30)
    d = _settings()
    assert brief_due_at("2026-10-30", d) == _utc(2026, 10, 30, 15, 30)  # PDT
    assert brief_due_at("2026-11-02", d) == _utc(2026, 11, 2, 16, 30)  # PST
    assert next_brief_at(_la(2026, 10, 30, 12, 0), d) == _utc(2026, 11, 2, 16, 30)
    assert zone_state(_utc(2026, 11, 2, 17, 0), d) == "work"  # 09:00 PST
    assert zone_state(_utc(2026, 10, 30, 17, 0), d) == "work"  # 10:00 PDT
    assert zone_state(_utc(2026, 10, 30, 15, 30), d) == "off_hours"  # 08:30 PDT


def test_empty_timezone_uses_system_zone(monkeypatch):
    import src.matters.triggers as triggers

    monkeypatch.setattr(triggers, "local_timezone_name", lambda: "Asia/Tokyo")
    s = sanitize_proactive_settings({"timezone": None})
    assert settings_zone(s) == ZoneInfo("Asia/Tokyo")
    tokyo_10am_mon = int(datetime(2026, 12, 14, 10, 0, tzinfo=ZoneInfo("Asia/Tokyo")).timestamp() * 1000)
    assert zone_state(tokyo_10am_mon, s) == "work"
    assert brief_due_at("2026-12-14", s) == int(
        datetime(2026, 12, 14, 8, 30, tzinfo=ZoneInfo("Asia/Tokyo")).timestamp() * 1000
    )
    # 设置里写了时区就不看系统时区
    assert settings_zone(_settings()) == LA


def test_unresolvable_system_zone_falls_back_to_utc(monkeypatch):
    import src.matters.triggers as triggers

    monkeypatch.setattr(triggers, "local_timezone_name", lambda: "Not/AZone")
    assert settings_zone(sanitize_proactive_settings(None)) == timezone.utc


# ── 收尾时刻（阶段 6 契约 3.2）：工作日下班前 60 分钟 ─────────────────────────


@pytest.mark.parametrize(
    "when,expected",
    [
        (_la(2026, 12, 14, 10, 0), _la(2026, 12, 14, 17, 0)),  # 周一白天 → 当天 17:00
        (_la(2026, 12, 14, 17, 0), _la(2026, 12, 14, 17, 0)),  # 正好在收尾时刻上，算它
        (_la(2026, 12, 14, 17, 0) + 1, _la(2026, 12, 15, 17, 0)),  # 过了一毫秒 → 周二
        (_la(2026, 12, 18, 17, 1), _la(2026, 12, 21, 17, 0)),  # 周五傍晚过后 → 跳过周末
        (_la(2026, 12, 19, 12, 0), _la(2026, 12, 21, 17, 0)),  # 周六 → 周一
        (_la(2026, 12, 20, 23, 59), _la(2026, 12, 21, 17, 0)),  # 周日深夜 → 周一
    ],
)
def test_first_wrap_up_is_an_hour_before_work_end_on_work_days(when, expected):
    assert first_wrap_up_at_or_after(when, _settings()) == expected


def test_first_wrap_up_follows_work_end_and_work_days():
    s = _settings(work_days=[2, 6], work_start="10:00", work_end="15:30")
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 9, 0), s) == _la(2026, 12, 15, 14, 30)  # 周二
    assert first_wrap_up_at_or_after(_la(2026, 12, 15, 14, 31), s) == _la(2026, 12, 19, 14, 30)  # 周六


def test_first_wrap_up_without_work_days_is_none():
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 10, 0), _settings(work_days=[])) is None


def test_first_wrap_up_with_one_work_day_reaches_the_same_day_next_week():
    s = _settings(work_days=[1])
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 17, 0), s) == _la(2026, 12, 14, 17, 0)
    # 当天的收尾时刻刚过，下一个在七天之后，往后看的范围要够到它。
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 17, 0) + 1, s) == _la(2026, 12, 21, 17, 0)


def test_first_wrap_up_is_not_before_work_start():
    # 工作时段不足 60 分钟：下班前 60 分钟早于上班，取上班时刻。
    short = _settings(work_start="09:00", work_end="09:30")
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 8, 0), short) == _la(2026, 12, 14, 9, 0)
    midnight = _settings(quiet_enabled=False, work_start="00:00", work_end="00:30")
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 0, 0), midnight) == _la(2026, 12, 14, 0, 0)
    # 正好 60 分钟：两者相等。
    exact = _settings(work_start="09:00", work_end="10:00")
    assert first_wrap_up_at_or_after(_la(2026, 12, 14, 8, 0), exact) == _la(2026, 12, 14, 9, 0)


def test_first_wrap_up_across_dst():
    d = _settings()
    # 周五 17:00（PST）过后，下一个是周一 17:00（PDT）= 次日 00:00Z，不是 01:00Z。
    assert first_wrap_up_at_or_after(_utc(2026, 3, 7, 1, 0) + 1, d) == _utc(2026, 3, 10, 0, 0)
    # 2026-03-08 的 02:30 不存在，顺延到跳变点 03:00 PDT = 10:00Z。
    gap = _settings(quiet_enabled=False, work_days=[7], work_start="00:00", work_end="03:30")
    assert first_wrap_up_at_or_after(_utc(2026, 3, 8, 8, 0), gap) == _utc(2026, 3, 8, 10, 0)
    # 2026-11-01 的 01:30 出现两次，取第一次（PDT）= 08:30Z。
    fold = _settings(quiet_enabled=False, work_days=[7], work_start="00:00", work_end="02:30")
    assert first_wrap_up_at_or_after(_utc(2026, 11, 1, 7, 0), fold) == _utc(2026, 11, 1, 8, 30)
    # 两次 01:30 之间问：今天的已经过了，下一个是下周日 01:30 PST = 09:30Z。
    assert first_wrap_up_at_or_after(_utc(2026, 11, 1, 8, 45), fold) == _utc(2026, 11, 8, 9, 30)


def test_first_wrap_up_uses_the_settings_zone():
    tokyo = sanitize_proactive_settings({"timezone": "Asia/Tokyo"}, strict=True)
    # 周一 09:00Z 是东京 18:00，当天 17:00 已过 → 周二 17:00 JST = 08:00Z。
    assert first_wrap_up_at_or_after(_utc(2026, 12, 14, 9, 0), tokyo) == _utc(2026, 12, 15, 8, 0)
