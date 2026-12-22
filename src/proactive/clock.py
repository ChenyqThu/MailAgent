"""主动层的时段判定（契约 7.4）。

全部是纯函数：输入毫秒时刻和设置（``load_proactive_settings`` 的返回形状），不读系统时钟、
不读库。本地墙钟换成时刻时，夏令时跳过的墙钟顺延到跳变点、重复的墙钟取第一次，
与排程规则同一套落点（``src/agents/schedule_rule.py`` 的 ``_localize``）。
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone, tzinfo
from typing import Any, List, Literal, Mapping, NamedTuple, Optional
from zoneinfo import ZoneInfo

from src.agents.schedule_rule import _localize

ZoneState = Literal["quiet", "work", "off_hours", "non_work_day"]


class CheckInSlot(NamedTuple):
    #: ``check_in:{local_day}T{HH:MM}``（契约 6.3），HH:MM 是设置里的墙钟，不受夏令时影响
    slot_key: str
    at_ms: int


def settings_zone(settings: Mapping[str, Any]) -> tzinfo:
    """设置里的时区；为空时用系统时区（契约 7.1），系统时区解析不了回落 UTC。"""
    name = settings.get("timezone")
    if not name:
        # 延迟导入：src.matters 包初始化会带起事项仓储，这里只要一个读软链的函数。
        from src.matters.triggers import local_timezone_name

        name = local_timezone_name()
    try:
        return ZoneInfo(name)
    except Exception:  # noqa: BLE001 — 系统软链指向的名字不在 tzdata 里时不让 worker 停摆
        return timezone.utc


def local_day(now_ms: int, zone: tzinfo) -> str:
    """``now_ms`` 在 ``zone`` 里的本地日期 ``YYYY-MM-DD``。"""
    return _wall(now_ms, zone).date().isoformat()


def _wall(now_ms: int, zone: tzinfo) -> datetime:
    return datetime.fromtimestamp(now_ms / 1000, tz=timezone.utc).astimezone(zone)


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def _hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _in_quiet(minute_of_day: int, settings: Mapping[str, Any]) -> bool:
    if not settings["quiet_enabled"]:
        return False
    start, end = _minutes(settings["quiet_start"]), _minutes(settings["quiet_end"])
    if start < end:
        return start <= minute_of_day < end
    return minute_of_day >= start or minute_of_day < end


def _at_ms(day: date, minute_of_day: int, zone: tzinfo) -> int:
    naive = datetime.combine(day, time(minute_of_day // 60, minute_of_day % 60))
    return int(_localize(naive, zone).timestamp() * 1000)


def zone_state(now_ms: int, settings: Mapping[str, Any]) -> ZoneState:
    """先判免打扰（可跨午夜），再判工作日，再判工作时段 ``[work_start, work_end)``。"""
    wall = _wall(now_ms, settings_zone(settings))
    minute = wall.hour * 60 + wall.minute
    if _in_quiet(minute, settings):
        return "quiet"
    if wall.isoweekday() not in settings["work_days"]:
        return "non_work_day"
    if _minutes(settings["work_start"]) <= minute < _minutes(settings["work_end"]):
        return "work"
    return "off_hours"


def brief_due_at(day: str, settings: Mapping[str, Any]) -> int:
    """``day`` 这一天的简报时刻（毫秒）。

    ``brief_time`` 落在免打扰里时顺延到这段免打扰结束（契约 6.2、Q4）；免打扰跨午夜且
    简报时间落在夜里那半段时，结束在第二天。不看 ``work_days``，是否工作日由调用方判断。
    """
    zone = settings_zone(settings)
    d = date.fromisoformat(day)
    brief = _minutes(settings["brief_time"])
    if _in_quiet(brief, settings):
        end = _minutes(settings["quiet_end"])
        if end <= brief:
            d += timedelta(days=1)
        brief = end
    return _at_ms(d, brief, zone)


def check_in_slots(day: str, settings: Mapping[str, Any]) -> List[CheckInSlot]:
    """``day`` 的日间查看时刻：从 ``work_start + 间隔`` 起每隔一个间隔，严格早于 ``work_end``。

    非工作日返回空。免打扰里的时刻也列出（它们界定前一个时刻的窗口），
    是否运行由 ``current_check_in_slot`` 判断。
    """
    d = date.fromisoformat(day)
    if d.isoweekday() not in settings["work_days"]:
        return []
    zone = settings_zone(settings)
    step = settings["check_in_interval_min"]
    end = _minutes(settings["work_end"])
    out: List[CheckInSlot] = []
    minute = _minutes(settings["work_start"]) + step
    while minute < end:
        out.append(CheckInSlot(f"check_in:{day}T{_hhmm(minute)}", _at_ms(d, minute, zone)))
        minute += step
    return out


def current_check_in_slot(now_ms: int, settings: Mapping[str, Any]) -> Optional[CheckInSlot]:
    """``now_ms`` 所在的查看时刻：该时刻之后、下一个时刻之前（最后一个到 ``work_end``）。

    当前不在工作时段（含免打扰），或所在时刻本身落在免打扰里，返回 ``None``：
    契约 6.3 规定这些时刻不运行、不写记录，事后也不补。
    """
    if zone_state(now_ms, settings) != "work":
        return None
    day = local_day(now_ms, settings_zone(settings))
    current: Optional[CheckInSlot] = None
    for slot in check_in_slots(day, settings):
        if slot.at_ms > now_ms:
            break
        current = slot
    if current is None:
        return None
    if _in_quiet(_minutes(current.slot_key.rsplit("T", 1)[1]), settings):
        return None
    return current


def next_brief_at(now_ms: int, settings: Mapping[str, Any]) -> int:
    """下一个本地日起第一个工作日的简报时刻（「稍后」的落点，契约 4.3）。

    今天不算，即使今天的简报还没到；跳过非工作日（周五稍后到周一）。
    ``work_days`` 为空时不会有简报，退回明天的简报时刻，保证结果晚于 ``now_ms``。
    """
    today = date.fromisoformat(local_day(now_ms, settings_zone(settings)))
    for offset in range(1, 8):
        d = today + timedelta(days=offset)
        if d.isoweekday() in settings["work_days"]:
            return brief_due_at(d.isoformat(), settings)
    return brief_due_at((today + timedelta(days=1)).isoformat(), settings)


def previous_work_end_at(now_ms: int, settings: Mapping[str, Any]) -> int:
    """今天之前最近一个工作日的下班时刻（周一给的是周五的）。``work_days`` 为空时用昨天的。"""
    zone = settings_zone(settings)
    today = date.fromisoformat(local_day(now_ms, zone))
    days = [today - timedelta(days=offset) for offset in range(1, 8)]
    day = next((d for d in days if d.isoweekday() in settings["work_days"]), days[0])
    return _at_ms(day, _minutes(settings["work_end"]), zone)


#: 收尾时刻在下班前多少分钟（阶段 6 契约 3.2）。
WRAP_UP_LEAD_MIN = 60


def first_wrap_up_at_or_after(ms: int, settings: Mapping[str, Any]) -> Optional[int]:
    """不早于 ``ms`` 的第一个收尾时刻；``work_days`` 为空时没有收尾时刻，返回 ``None``。

    收尾时刻是每个工作日 ``work_end`` 前 ``WRAP_UP_LEAD_MIN`` 分钟，不早于 ``work_start``。
    从 ``ms`` 所在的本地日看到下一周的同一天：每周只有一个工作日、当天的收尾时刻又已过时，
    下一个正好落在第 8 天。
    """
    zone = settings_zone(settings)
    minute = max(
        _minutes(settings["work_end"]) - WRAP_UP_LEAD_MIN, _minutes(settings["work_start"])
    )
    first = date.fromisoformat(local_day(ms, zone))
    for offset in range(8):
        d = first + timedelta(days=offset)
        if d.isoweekday() in settings["work_days"]:
            at = _at_ms(d, minute, zone)
            if at >= ms:
                return at
    return None
