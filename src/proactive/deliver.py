"""主动通知的单一投递函数（契约 6.5、7.3）。

🔴 主动层（简报、日间查看、事件直达）的通知只经这里的 `deliver` 发：暂停、免打扰和工作
时段、当天上限都只在这里判一次。「当天已发几条」的计数和发送之间没有并发，因为只有
`ProactiveWorker` 一个循环会调它（契约 6.1）。
🔴 不强制横幅：系统横幅交给 Electron 按用户在通知设置里选的类别档位决定，用户的档位
Python 读不到，强写会越过用户把某类关掉的选择（契约 6.5）。唯一的例外是降级：离开时加
`payload.delivery = 'center_only'`，只进通知中心（阶段 5 契约 3.7）；在桌前和不知道时不加。
🔴 标题和正文只用计数、事项标题和建议标题，不放邮件正文；标题截到 60 个字符。
"""

from __future__ import annotations

import sqlite3
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any, Literal, Mapping, Union

from src.notify.center import NotifyCenter
from src.proactive.clock import local_day, settings_zone, zone_state
from src.proactive.presence import Urgency, presence_for_deliver, route_delivery

DbPath = Union[str, Path]
Delivery = Literal["sent", "sent_quiet", "deferred_limit", "deferred_zone", "paused"]

#: 主动层自己的通知来源；当天上限只数这三种（契约 7.3，Q8）。
PROACTIVE_SOURCES = ("proactive.brief", "proactive.check_in", "proactive.direct")
NOTIFICATION_TITLE_MAX_CHARS = 60


def day_bounds_ms(day: str, settings: Mapping[str, Any]) -> tuple[int, int]:
    """设置时区里本地日 ``day`` 的起止毫秒（零点到次日零点）。"""
    zone = settings_zone(settings)
    start = datetime.combine(date.fromisoformat(day), time(0), tzinfo=zone)
    end = datetime.combine(start.date() + timedelta(days=1), time(0), tzinfo=zone)
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


def count_sent(db_path: DbPath, start_ms: int, end_ms: int) -> int:
    """``[start_ms, end_ms)`` 里新开的主动通知行数。按行数不按计次：同一去重键再次发布是
    计次更新同一行，不增加条数（契约 7.3）。"""
    marks = ",".join("?" for _ in PROACTIVE_SOURCES)
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    try:
        row = conn.execute(
            f"SELECT COUNT(*) FROM notification WHERE source IN ({marks}) "
            "AND first_created_at >= ? AND first_created_at < ?",
            (*PROACTIVE_SOURCES, int(start_ms), int(end_ms)),
        ).fetchone()
        return int(row[0])
    finally:
        conn.close()


def deliver(
    db_path: DbPath,
    settings: Mapping[str, Any],
    kind: Literal["brief", "check_in", "direct"],
    *,
    now_ms: int,
    dedupe_key: str,
    title: str,
    body: str,
    link: Mapping[str, Any],
    category: str,
    severity: str,
    allow_off_hours: bool = False,
    urgency: Urgency = "now",
) -> Delivery:
    """按顺序判：暂停 → 免打扰或（不在工作时段且不许时段外）→ 当天上限 → 按在场决定送达 → 发出。

    简报传 ``allow_off_hours=True``：简报时刻通常早于工作时段，不在免打扰里就可以发。
    离开时照常写进通知中心、照常计入当天上限，只是不弹横幅，返回 ``sent_quiet``。
    ``NotifyCenter.publish`` 抛出时原样抛给调用方：调用方据此不记投递决定，下个 tick 重来。
    """
    if settings["paused"]:
        return "paused"
    zone = zone_state(now_ms, settings)
    if zone == "quiet" or (zone != "work" and not allow_off_hours):
        return "deferred_zone"
    start_ms, end_ms = day_bounds_ms(local_day(now_ms, settings_zone(settings)), settings)
    if count_sent(db_path, start_ms, end_ms) >= int(settings["daily_notification_limit"]):
        return "deferred_limit"
    payload: dict[str, Any] = {"link": dict(link), "proactive": {"kind": kind}}
    quiet = route_delivery(urgency, presence_for_deliver(db_path, settings, now_ms)) == "quiet"
    if quiet:
        payload["delivery"] = "center_only"
    NotifyCenter(str(db_path), clock_ms=lambda: now_ms).publish(
        category=category,
        source=f"proactive.{kind}",
        title=title[:NOTIFICATION_TITLE_MAX_CHARS],
        body=body,
        severity=severity,
        dedupe_key=dedupe_key,
        payload=payload,
    )
    return "sent_quiet" if quiet else "sent"
