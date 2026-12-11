"""Phase 2.2/2.3 — CalDAV 写能力 (create / update / delete event).

跟 ``caldav_reader.py`` (只读) 平行: 通过 DavMail CalDAV (127.0.0.1:1080) 调
``caldav`` lib 把 VCALENDAR 资源 PUT / DELETE 到服务端. DavMail 内部桥接 EWS,
Exchange 端立即生效 (跟 Outlook for Mac 用户体感一致).

CalDAV vs iTIP REPLY 区别:
- iTIP REPLY (itip_reply.py): 给 organizer 发邮件回应 PARTSTAT, owner 仍是 organizer
- CalDAV PUT/DELETE (本模块): owner 直接改自己日历资源, Exchange 异步通知 attendees

API:
    >>> writer = CalDAVWriter(cfg)
    >>> result = writer.create_event(
    ...     summary="Team Sync",
    ...     dtstart_utc=datetime(2026, 5, 30, 14, tzinfo=timezone.utc),
    ...     dtend_utc=datetime(2026, 5, 30, 15, tzinfo=timezone.utc),
    ...     attendees=[{"email": "alice@x.com", "name": "Alice"}],
    ... )
    >>> writer.update_event(ical_uid=..., summary="...", ...)
    >>> writer.delete_event(ical_uid=...)
"""
from __future__ import annotations

import functools
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from loguru import logger

# F31 (Phase 3 cleanup) — RFC 5545 helpers 提升到 _common.py 公共名, 不再跨
# module 反向 import 私有 _.
from src.calendar_sync._common import escape_text as _escape_text
from src.calendar_sync._common import fmt_utc_compact as _fmt_utc
from src.calendar_sync._common import (
    OccurrenceNotIsolatedError,
    local_olson_tzid,
    normalize_tzid,
    resolve_zoneinfo,
    run_with_caldav_timeout,
)
from src.calendar_sync.expander import expand_in_window
from src.mail.backend.imap_client import get_cipher_key

if TYPE_CHECKING:
    from src.config import Config


# Sentinel for "调用方没传, 保留原值" vs 显式 None / []. 用 object identity
# 比较 (`is _UNSET`). Python 标准 "省略 vs 显式 None" 区分模式.
_UNSET: Any = object()


def _caldav_op_timeout(op_name: str):
    """CalDAVWriter 公开操作的 per-op 超时装饰器 (task 07-15, #37 最小修).

    整个操作 (lazy connect + UID 查找 + PUT/DELETE) 共享一个超时预算
    (``cfg.caldav_op_timeout_seconds``, 默认 60s)。超时抛 CalDAVTimeoutError —
    被放弃线程可能事后完成操作, 语义见 ``run_with_caldav_timeout`` docstring。
    timeout 不触发时返回值/异常同对象透传, 零行为差。
    """
    def deco(method):
        @functools.wraps(method)
        def wrapper(self: "CalDAVWriter", *args, **kwargs):
            return run_with_caldav_timeout(
                lambda: method(self, *args, **kwargs),
                # getattr 兜底: 测试常用 __new__ 绕 __init__ 造实例 (roundtrip
                # fixtures), 缺属性时回默认 60s 而非 AttributeError。
                timeout_s=getattr(self, "op_timeout_s", 60.0),
                op_name=op_name,
            )
        return wrapper
    return deco


def generate_uid() -> str:
    """生成 unique vEvent UID (RFC 5545 §3.8.4.7)."""
    return f"mailagent-{uuid.uuid4().hex}@mailagent.local"


def _rrule_set_until(rrule: str, until_utc: datetime) -> str:
    """Phase 4·#3d — RRULE 去原 UNTIL/COUNT + 加新 UNTIL (split 截断老 series)."""
    parts = [
        p for p in (rrule or "").split(";")
        if p and not p.strip().upper().startswith(("UNTIL=", "COUNT="))
    ]
    parts.append(f"UNTIL={_fmt_utc(until_utc)}")
    return ";".join(parts)


def _rrule_strip_until_count(rrule: str) -> str:
    """Phase 4·#3d — RRULE 去 UNTIL/COUNT (新 series 从 split 起; 留 FREQ/INTERVAL/BYDAY)."""
    parts = [
        p for p in (rrule or "").split(";")
        if p and not p.strip().upper().startswith(("UNTIL=", "COUNT="))
    ]
    return ";".join(parts)


def _is_date_only(value: Any) -> bool:
    """vobject 的值是纯 date (VALUE=DATE), 不是 datetime。"""
    return isinstance(value, date) and not isinstance(value, datetime)


def _date_or_utc_line(prop: str, value: date) -> str:
    if _is_date_only(value):
        return f"{prop};VALUE=DATE:{value.strftime('%Y%m%d')}"
    return f"{prop}:{_fmt_utc(value)}"


def build_vevent(
    *,
    ical_uid: str,
    summary: str,
    dtstart_utc: datetime,
    dtend_utc: datetime,
    organizer_email: str,
    location: Optional[str] = None,
    description: Optional[str] = None,
    attendees: Optional[List[Dict[str, Any]]] = None,
    sequence: int = 0,
    status: str = "CONFIRMED",
    is_all_day: bool = False,
    now_utc: Optional[datetime] = None,
    # F3 新增 (Critical #3 + High #5): RRULE / EXDATE / RDATE / RECURRENCE-ID
    # 透传, 避免 update_event 对 recurring event 时把 series 降级单次.
    rrule: Optional[str] = None,
    exdates: Optional[List[datetime]] = None,
    rdates: Optional[List[datetime]] = None,
    recurrence_id: Optional[date] = None,
    tzid: Optional[str] = None,
) -> str:
    """拼 VCALENDAR with single VEVENT for CalDAV PUT.

    Args:
        ical_uid: vEvent UID (RFC 5545; new event 用 generate_uid(), update 用原 UID)
        summary: 事件标题
        dtstart_utc / dtend_utc: 起止时间 (UTC datetime)
        organizer_email: 当前用户邮箱 (owner)
        location: 地点 (optional)
        description: 详情 (optional)
        attendees: List of {email, name?, role?} dict
        sequence: SEQUENCE (RFC 5545 §3.8.7.4); update 时 +1
        status: ``CONFIRMED`` / ``TENTATIVE`` / ``CANCELLED``
        is_all_day: True → DTSTART/DTEND 用 VALUE=DATE (RFC 5545 §3.6.1, Phase
            4·#2), EXDATE / RDATE 同; dtend_utc 是 exclusive end date (调用方负责
            inclusive → exclusive)
        recurrence_id: datetime → UTC Z; 纯 date (全天系列的场次) → VALUE=DATE
        now_utc: 测试 fixture (固定 DTSTAMP)
        tzid: Olson 时区名 (F1, #10 tzid 半步)。非空且非全天 → DTSTART/DTEND 以
            ``TZID=<tzid>`` 本地墙钟输出并附 VTIMEZONE (绕开 DavMail 对裸 Z 的
            误解释); RECURRENCE-ID 恒 UTC Z (#9 实锤 DavMail 对 Z 的 RECURRENCE-ID
            匹配换算正确, 只有 override DTSTART/DTEND 会错位)

    Returns:
        VCALENDAR 文本 (RFC 5545 CRLF 行尾)

    Raises:
        ValueError: ical_uid / summary / organizer_email 为空, 或 status 非法
    """
    if not (ical_uid or "").strip():
        raise ValueError("ical_uid is required")
    if not (summary or "").strip():
        raise ValueError("summary is required")
    if not (organizer_email or "").strip():
        raise ValueError("organizer_email is required (CalDAV owner)")
    if status not in ("CONFIRMED", "TENTATIVE", "CANCELLED"):
        raise ValueError(
            f"status must be CONFIRMED/TENTATIVE/CANCELLED, got {status!r}"
        )

    dtstamp = _fmt_utc(now_utc or datetime.now(timezone.utc))

    # Phase 4·#2 — all-day: VALUE=DATE (RFC 5545 §3.6.1). 取 date 部分; DTEND 已是
    # exclusive (后端全程 exclusive, inclusive → exclusive 转换在前端一处做). 全天
    # 用 UTC midnight Z 传 floating date, .strftime('%Y%m%d') 提取无时区漂移.
    tz = None
    if tzid and not is_all_day:
        tz = resolve_zoneinfo(tzid)
        if tz is None:
            logger.warning(
                f"[caldav-writer] build_vevent: unresolvable tzid={tzid!r} — 退回 UTC Z 输出"
            )
    if is_all_day:
        dt_lines = [
            f"DTSTART;VALUE=DATE:{dtstart_utc.strftime('%Y%m%d')}",
            f"DTEND;VALUE=DATE:{dtend_utc.strftime('%Y%m%d')}",
        ]
    elif tz is not None:
        dt_lines = [
            f"DTSTART;TZID={tzid}:{_fmt_local_compact(dtstart_utc, tz)}",
            f"DTEND;TZID={tzid}:{_fmt_local_compact(dtend_utc, tz)}",
        ]
    else:
        dt_lines = [
            f"DTSTART:{_fmt_utc(dtstart_utc)}",
            f"DTEND:{_fmt_utc(dtend_utc)}",
        ]

    lines = [
        "BEGIN:VCALENDAR",
        "PRODID:-//MailAgent//Phase2.2 CalDAV writer//EN",
        "VERSION:2.0",
    ]
    if tz is not None:
        lines.extend(_build_vtimezone_block(tzid).splitlines())
    lines += [
        "BEGIN:VEVENT",
        f"UID:{ical_uid}",
        f"DTSTAMP:{dtstamp}",
        *dt_lines,
        f"SEQUENCE:{sequence}",
        f"SUMMARY:{_escape_text(summary)}",
        f"ORGANIZER:mailto:{organizer_email}",
        f"STATUS:{status}",
    ]
    if location and location.strip():
        lines.append(f"LOCATION:{_escape_text(location)}")
    if description and description.strip():
        lines.append(f"DESCRIPTION:{_escape_text(description)}")
    for a in attendees or []:
        if not isinstance(a, dict):
            continue
        email = (a.get("email") or "").strip()
        if not email:
            continue
        # F19 (Opus Medium) — 透传 PARTSTAT / ROLE / RSVP / CN, 不再 hardcode
        # NEEDS-ACTION. F3 修了"清空 attendees" 但 hardcode NEEDS-ACTION 把
        # 已 ACCEPTED 的 attendee 状态打回 → Exchange 重发邀请 → 用户感知
        # 双重邀请邮件. 这里 caller (update_event) 从原 vevent 透传 partstat,
        # 新增 attendee 没指定 partstat 走 default NEEDS-ACTION.
        partstat = (a.get("partstat") or "NEEDS-ACTION").strip().upper()
        rsvp = (a.get("rsvp") or "TRUE").strip().upper()
        role = (a.get("role") or "").strip().upper()
        name = a.get("name")
        params = [f"PARTSTAT={partstat}", f"RSVP={rsvp}"]
        if role:
            params.insert(0, f"ROLE={role}")
        if name and isinstance(name, str) and name.strip():
            params.append(f'CN="{name.replace(chr(34), "").strip()}"')
        lines.append(
            f"ATTENDEE;{';'.join(params)}:mailto:{email}"
        )

    # F3: RRULE / EXDATE / RDATE / RECURRENCE-ID — update_event 透传时必须
    # 一并 PUT, 否则 Exchange 把 recurring series 降级单次 (未来 occurrences
    # 全删).
    if rrule and rrule.strip():
        lines.append(f"RRULE:{rrule.strip()}")
    # 值类型要跟系列的 DTSTART 一致 (RFC 5545 §3.8.4.4 / §3.8.5), 全天用 DATE。
    for prop, values in (("EXDATE", exdates), ("RDATE", rdates)):
        for value in values or []:
            # 定时改全天时按固定时间差平移, 跨夏令时会差 1 小时: 取最近的零点那天。
            lines.append(_date_or_utc_line(
                prop, (value + timedelta(hours=12)).date() if is_all_day else value,
            ))
    if recurrence_id is not None:
        lines.append(_date_or_utc_line("RECURRENCE-ID", recurrence_id))

    lines.extend(["END:VEVENT", "END:VCALENDAR"])
    return "\r\n".join(lines) + "\r\n"


def _save_existing_event(evt: Any) -> None:
    """``evt.save()`` + DavMail 200-OK workaround (#9 真日历验证实锤).

    RFC 4918 §9.7 允许 PUT 更新已存在资源返 200; DavMail 即返 200 OK 且服务端
    已成功应用. caldav 3.2.0 ``_post_put`` 只认 201/204 → 误判失败 (内部还盲目
    重 PUT 一次) 抛 PutError. 未打补丁前 update_event / update_occurrence /
    split_series 所有"改现有事件"路径对真 DavMail **全部失败** (mock 单测测不出).
    这里把 status=200 的 PutError 当成功吞掉; 其他错误原样上抛.
    """
    from caldav.lib.error import PutError

    try:
        evt.save()
    except PutError as e:
        # DAVError.url 携带 errmsg(r) = "<status> <reason>\n\n<raw>"
        if not str(getattr(e, "url", "") or "").startswith("200 "):
            raise


# ---------------------------------------------------------------------------
# F1/F2 (#9 真日历验证实锤 → #10 tzid 半步) — 时区输出 helpers
# ---------------------------------------------------------------------------

_vtimezone_cache: Dict[str, str] = {}


def _fmt_local_compact(dt: datetime, tz: Any) -> str:
    """UTC datetime → tz 本地墙钟 RFC 5545 form ``YYYYMMDDTHHMMSS`` (无 Z, 配 TZID= 参数)."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(tz).strftime("%Y%m%dT%H%M%S")


def _build_vtimezone_block(tzid: str) -> str:
    """Olson tzid → VTIMEZONE 文本块 (vobject TimezoneComponent 从 ZoneInfo 推 DST RRULE).

    F1: override 以 ``TZID=<tzid>`` 本地时间输出时, 资源内附对应 VTIMEZONE
    (RFC 5545 §3.6.5)。TimezoneComponent 默认 pickTzid 用 tzname 缩写 (如 PST),
    覆写成 Olson 名与 TZID 参数一致。tzid 解析失败返回 '' (调用方均传归一后的名)。
    """
    cached = _vtimezone_cache.get(tzid)
    if cached is not None:
        return cached
    tz = resolve_zoneinfo(tzid)
    if tz is None:
        return ""
    import vobject

    comp = vobject.icalendar.TimezoneComponent(tzinfo=tz)
    comp.tzid.value = tzid
    block = comp.serialize()
    _vtimezone_cache[tzid] = block
    return block


def _event_tzid(vevent: Any) -> Optional[str]:
    """VEVENT DTSTART 的 TZID 参数 → 归一 Olson 名; 裸 Z / floating / 全天 → None。"""
    params = getattr(getattr(vevent, "dtstart", None), "params", {}) or {}
    raw = params.get("TZID") or params.get("X-VOBJ-ORIGINAL-TZID")
    if isinstance(raw, list):
        raw = raw[0] if raw else None
    return normalize_tzid(raw)


def _event_tzid_or_local(vevent: Any, *, op: str) -> Optional[str]:
    """VEVENT DTSTART 的 TZID 参数 → 归一 Olson 名; 无 TZID 时 fallback 本机时区.

    F1 根因: DavMail→EWS 在「修改 occurrence」路径把裸 ``Z`` DTSTART 当邮箱本地
    墙钟解释 (实测 +7h 错位), 输出必须带 TZID。事件自身无 tzid (老版写入的裸 Z
    master) 时用本机 Olson 名近似邮箱时区 (owner 单机场景一致) 并记 warning;
    连本机都拿不到 → None (调用方退回裸 Z 现状)。与 caldav_reader 落库的
    calendar_event.tzid 同源 (都取 DTSTART TZID 参数 + normalize_tzid 归一)。
    """
    tzid = _event_tzid(vevent)
    if tzid:
        return tzid
    tzid = local_olson_tzid()
    if tzid:
        logger.warning(
            f"[caldav-writer] {op}: 事件无 TZID (裸 Z/floating) — fallback 本机时区 {tzid}"
        )
    else:
        logger.warning(
            f"[caldav-writer] {op}: 事件无 TZID 且本机时区不可解析 — 退回 UTC Z 输出"
        )
    return tzid


def _extract_attendees_from_vevent(v: Any) -> List[Dict[str, Any]]:
    """从 vobject vevent 提取 attendees → ``[{email, name?, partstat?, role?, rsvp?}]``.

    F19 (Opus Medium): 含 PARTSTAT / ROLE / RSVP / CN 全 params. update_event
    透传时保留原 attendee 状态 (已 ACCEPTED 不被打回 NEEDS-ACTION → 防 Exchange
    重发邀请).
    """
    out: List[Dict[str, Any]] = []
    raw_list = getattr(v, "attendee_list", None) or []
    for att in raw_list:
        raw = (getattr(att, "value", "") or "").strip()
        email = raw[7:].strip() if raw.lower().startswith("mailto:") else raw
        if not email or "@" not in email:
            continue
        params = getattr(att, "params", {}) or {}

        def _first(key: str) -> Optional[str]:
            val = params.get(key) or params.get(key.lower())
            if isinstance(val, list) and val:
                return val[0]
            if isinstance(val, str):
                return val
            return None

        item: Dict[str, Any] = {"email": email, "name": _first("CN")}
        partstat = _first("PARTSTAT")
        role = _first("ROLE")
        rsvp = _first("RSVP")
        if partstat:
            item["partstat"] = partstat.upper()
        if role:
            item["role"] = role.upper()
        if rsvp:
            item["rsvp"] = rsvp.upper()
        out.append(item)
    return out


def _extract_datetimes_from_vevent_field(v: Any, field: str) -> List[datetime]:
    """从 vobject vevent 提取 EXDATE / RDATE 列表 → UTC datetimes.

    每个 ``exdate``/``rdate`` 节点的 ``.value`` 可能是单 datetime, 也可能是
    list (RFC 5545 允许同行多 value comma 分隔). 都归一成 flat list of UTC.
    """
    out: List[datetime] = []
    raw_list = getattr(v, f"{field}_list", None) or []
    for node in raw_list:
        val = getattr(node, "value", None)
        if val is None:
            continue
        if isinstance(val, list):
            for d in val:
                try:
                    out.append(_to_utc(d))
                except (TypeError, ValueError):
                    continue
        else:
            try:
                out.append(_to_utc(val))
            except (TypeError, ValueError):
                continue
    return out


def _exdates_iso(vevent: Any) -> List[str]:
    return [d.isoformat() for d in _extract_datetimes_from_vevent_field(vevent, "exdate")]


def _start_end_utc(vevent: Any) -> tuple[datetime, datetime]:
    start = _to_utc(vevent.dtstart.value)
    has_end = hasattr(vevent, "dtend") and vevent.dtend
    return start, _to_utc(vevent.dtend.value) if has_end else start


def _has_recurrence_id(vevent: Any) -> bool:
    return bool(hasattr(vevent, "recurrence_id") and vevent.recurrence_id)


def _master_and_overrides(vcal: Any) -> tuple[Any, List[Any]]:
    """资源里的 master VEVENT (无 RECURRENCE-ID) 与其余 VEVENT.

    只含例外场次的资源 (被单独邀请某一场) 没有 master, 取第一个 VEVENT。
    """
    vevents = list(getattr(vcal, "vevent_list", None) or [])
    master = next((ve for ve in vevents if not _has_recurrence_id(ve)), None)
    if master is None:
        master = vcal.vevent
    return master, [ve for ve in vevents if ve is not master]


def _until_before(
    master: Any,
    *,
    rrule: str,
    m_dtstart: datetime,
    cut_utc: datetime,
    op: str,
    ical_uid: str,
) -> tuple[datetime, Optional[datetime]]:
    """把系列截断到 ``cut_utc`` 之前: 返回 (写给服务端的 UNTIL, 最后保留场次的起点)。

    F2 (#9 真日历验证实锤): EWS 的 recurrence 结束是**日期粒度** EndDate, 且
    DavMail 取我们 UNTIL 的日期部分**字面值** (不做 UTC→本地换算)。UNTIL=cut-1s
    的写法在「occurrence 本地日期 < UTC 日期」时让老系列多留 1-2 天。正确算法:
    展开出 cut 前最后保留的 occurrence → 换算到系列时区 (无 tzid fallback 本机 ≈
    邮箱时区; 全天日程本就是日历日, 不换算) 的本地日期 → UNTIL 写该日期 23:59:59Z,
    字面日期即期望 EndDate。服务端读回会归一成「最后 occurrence 的 UTC start」,
    本地 SQLite 行随下轮 sync 对齐。cut 之前没有场次 (或都已单独删掉) 时第二项为
    None, UNTIL 取系列起点前一天。

    展开口径与本地列表一致 (无 TZID 按 UTC, 套 EXDATE): cut 来自列表里那一场的起点,
    换成本机时区展开会在夏令时后差 1 小时, 把选中的那一场算成保留场次。
    """
    if isinstance(master.dtstart.value, datetime):
        tz = resolve_zoneinfo(_event_tzid_or_local(master, op=op)) or timezone.utc
    else:
        tz = timezone.utc
    kept = expand_in_window(
        dtstart=m_dtstart,
        dtend=None,
        rrule=rrule,
        exdates_iso=_exdates_iso(master),
        rdates_iso=[],
        window_start=m_dtstart - timedelta(days=1),
        window_end=cut_utc,
        max_count=5000,
        tzid=_event_tzid(master),
    )
    last_kept = kept[-1][0] if kept else None
    if last_kept is not None:
        last_kept_local = last_kept.astimezone(tz)
    else:
        last_kept_local = m_dtstart.astimezone(tz) - timedelta(days=1)
    if last_kept_local.date() >= cut_utc.astimezone(tz).date():
        logger.warning(
            f"[caldav-writer] {op} {ical_uid!r}: 最后保留 occurrence 与截断点"
            f"同本地日 — EWS EndDate 日期粒度无法分割, 老系列当日可能残留"
        )
    until = datetime(
        last_kept_local.year, last_kept_local.month, last_kept_local.day,
        23, 59, 59, tzinfo=timezone.utc,
    )
    return until, last_kept


def _resolve_all_day(
    is_all_day: Optional[bool], *, master_all_day: bool, start: datetime, end: datetime
) -> bool:
    """改单场 / 拆分系列后是否全天。

    调用方没指定时沿用主事件; 但新起止不都在 UTC 零点, 说明给的是具体时刻, 按定时写。
    """
    if is_all_day is not None:
        return is_all_day
    return master_all_day and all(dt == _utc_day(dt)[0] for dt in (start, end))


def _bump_sequence(vevent: Any) -> None:
    if hasattr(vevent, "sequence") and vevent.sequence:
        try:
            vevent.sequence.value = str(int(vevent.sequence.value) + 1)
        except (TypeError, ValueError):
            pass


class CalDAVWriter:
    """CalDAV 写客户端 — DavMail bridge → EWS create/update/delete event."""

    def __init__(self, cfg: "Config"):
        self.cfg = cfg
        self.host = getattr(cfg, "davmail_imap_host", "") or "127.0.0.1"
        self.port = int(getattr(cfg, "davmail_caldav_port", 0) or 1080)
        self.user = cfg.user_email
        self.password = get_cipher_key(cfg)
        # task 07-15 (#37) — 公开操作 per-op 超时预算 (秒); 见 _caldav_op_timeout。
        self.op_timeout_s = float(
            getattr(cfg, "caldav_op_timeout_seconds", 0) or 60
        )
        self._client = None
        self._principal = None

    def _connect(self):
        """Lazy connect, 复用 reader 的 pattern."""
        if self._principal is not None:
            return self._principal
        try:
            import caldav  # noqa
        except ImportError as e:
            raise ImportError(
                "caldav lib not installed. 启用 CalDAV writer 需: pip install caldav"
            ) from e
        base_url = f"http://{self.host}:{self.port}/"
        logger.info(f"[caldav-writer] connecting {base_url} as {self.user!r}")
        try:
            # timeout=30 与 reader 对齐 (task 06-10): DavMail 响应可能无限挂起,
            # 无 timeout 的 socket recv 会把调用线程永久吊死 (#9 真日历验证
            # 实测 harness 主线程卡死在 sock_recv → poll).
            self._client = caldav.DAVClient(
                url=base_url, username=self.user, password=self.password,
                timeout=30,
            )
            self._principal = self._client.principal()
        except Exception as e:
            raise RuntimeError(f"CalDAV connect failed: {e}") from e
        return self._principal

    def _pick_calendar(self, calendar_name: Optional[str]):
        """按名找 calendar; 留空 = 第一个 (Outlook 默认日历)."""
        principal = self._connect()
        cals = list(principal.calendars())
        if not cals:
            raise RuntimeError(
                "No calendars found via CalDAV — DavMail bridge may be misconfigured"
            )
        if calendar_name:
            for c in cals:
                if str(c.name) == calendar_name:
                    return c
            raise ValueError(
                f"calendar not found: {calendar_name!r}; available: "
                f"{[str(c.name) for c in cals]}"
            )
        return cals[0]

    def _find_event_by_uid(self, ical_uid: str, calendar_name: Optional[str] = None):
        """按 UID 找现有 event. 跨所有 calendars 查 (calendar_name 限定优先)."""
        principal = self._connect()
        if calendar_name:
            cals = [self._pick_calendar(calendar_name)]
        else:
            cals = list(principal.calendars())
        for cal in cals:
            try:
                evt = cal.event_by_uid(ical_uid)
                if evt is not None:
                    return cal, evt
            except Exception:
                # caldav lib raises NotFoundError 当 UID 不存在; 继续下一个 cal
                continue
        return None, None

    # --------------------------------------------------------
    # Public ops
    # --------------------------------------------------------

    @_caldav_op_timeout("create_event")
    def create_event(
        self,
        *,
        summary: str,
        dtstart_utc: datetime,
        dtend_utc: datetime,
        location: Optional[str] = None,
        description: Optional[str] = None,
        attendees: Optional[List[Dict[str, Any]]] = None,
        calendar_name: Optional[str] = None,
        status: str = "CONFIRMED",
        rrule: Optional[str] = None,
        is_all_day: bool = False,
    ) -> Dict[str, Any]:
        """CalDAV PUT 创建新事件.

        Returns:
            ``{action: 'created', ical_uid, calendar_name, dtstart_iso, dtend_iso}``
        """
        ical_uid = generate_uid()
        body = build_vevent(
            ical_uid=ical_uid,
            summary=summary,
            dtstart_utc=dtstart_utc,
            dtend_utc=dtend_utc,
            organizer_email=self.user,
            location=location,
            description=description,
            attendees=attendees,
            sequence=0,
            status=status,
            rrule=rrule,
            is_all_day=is_all_day,
        )
        cal = self._pick_calendar(calendar_name)
        try:
            cal.save_event(body)
        except Exception as e:
            raise RuntimeError(f"CalDAV PUT failed for new event: {e}") from e
        logger.info(
            f"[caldav-writer] created event uid={ical_uid} "
            f"summary={summary!r} calendar={cal.name!r}"
        )
        return {
            "action": "created",
            "ical_uid": ical_uid,
            "calendar_name": str(cal.name) if cal.name else None,
            "dtstart_iso": dtstart_utc.isoformat(),
            "dtend_iso": dtend_utc.isoformat(),
        }

    @_caldav_op_timeout("update_event")
    def update_event(
        self,
        *,
        ical_uid: str,
        summary: Optional[str] = None,
        dtstart_utc: Optional[datetime] = None,
        dtend_utc: Optional[datetime] = None,
        location: Optional[str] = None,
        description: Optional[str] = None,
        attendees: Any = _UNSET,
        status: Optional[str] = None,
        calendar_name: Optional[str] = None,
        sequence_bump: bool = True,
        rrule: Any = _UNSET,
        is_all_day: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """CalDAV PUT update 现有 event. 不传的字段保留原值.

        策略: 把原 VEVENT 字段 (含 attendees + RRULE + EXDATE + RDATE +
        RECURRENCE-ID) 读出, 修改后整体 PUT (CalDAV PUT 全替换语义). 资源里有
        master 时改的是 master; 其余 VEVENT (例外场次) 原样带回. master 起点
        变了则 EXDATE / RDATE 和例外场次的 RECURRENCE-ID 按同样的时间差平移.

        attendees 语义 (F3 修复):
        - **省略** (默认 ``_UNSET``) → **保留**原 attendees (新行为, 数据安全)
        - 显式 ``[]`` → 清空 attendees (caller 明确意图)
        - 显式 ``[{...}]`` → 替换

        老代码 ``attendees=None`` 默认值, 不传时 build_vevent 不输出 ATTENDEE
        行, PUT 全替换语义把 Exchange 端**原 attendees 全部清空** → 静默数据
        损坏. F3 用 sentinel 关闭这个洞.

        Returns:
            ``{action, ical_uid, calendar_name, dtstart_iso, dtend_iso, sequence}``

        Raises:
            ValueError: UID not found
        """
        cal, evt = self._find_event_by_uid(ical_uid, calendar_name)
        if evt is None:
            raise ValueError(f"event not found by UID: {ical_uid!r}")

        # 解析原 vobject 拿 fallback 值
        v, other_vevents = _master_and_overrides(evt.vobject_instance)
        orig_summary = (
            v.summary.value if hasattr(v, "summary") and v.summary else ""
        )
        orig_dtstart = v.dtstart.value if hasattr(v, "dtstart") else None
        orig_dtend = v.dtend.value if hasattr(v, "dtend") else orig_dtstart
        orig_location = (
            v.location.value if hasattr(v, "location") and v.location else None
        )
        orig_description = (
            v.description.value
            if hasattr(v, "description") and v.description else None
        )
        orig_sequence = int(
            v.sequence.value if hasattr(v, "sequence") and v.sequence else 0
        )
        orig_status = (
            v.status.value if hasattr(v, "status") and v.status else "CONFIRMED"
        )
        # F3 — attendees + recurrence 相关字段透传
        orig_attendees = _extract_attendees_from_vevent(v)
        orig_rrule = (
            v.rrule.value if hasattr(v, "rrule") and v.rrule else None
        )
        orig_exdates = _extract_datetimes_from_vevent_field(v, "exdate")
        orig_rdates = _extract_datetimes_from_vevent_field(v, "rdate")
        orig_recurrence_id_raw = (
            v.recurrence_id.value
            if hasattr(v, "recurrence_id") and v.recurrence_id else None
        )
        orig_recurrence_id = (
            orig_recurrence_id_raw
            if orig_recurrence_id_raw is None or _is_date_only(orig_recurrence_id_raw)
            else _to_utc(orig_recurrence_id_raw)
        )
        # F3 (#9 真日历验证实锤): build_vevent 白名单重建不含 VALARM, 整资源 PUT
        # 把用户提醒静默删掉 (Exchange round-trip 本身保留 VALARM). 原样搬运原
        # VEVENT 的 VALARM 块. X-props 不搬: X-MICROSOFT-* Exchange 自行重建,
        # 自定义 X-prop 它本来就不保留.
        orig_valarms = "".join(
            a.serialize() for a in (getattr(v, "valarm_list", None) or [])
        )

        # 合并 — 显式 None = 保留 (绝大多数 Optional 字段), 显式值 = 覆盖
        new_summary = summary if summary is not None else orig_summary
        new_dtstart = dtstart_utc if dtstart_utc is not None else _to_utc(orig_dtstart)
        new_dtend = dtend_utc if dtend_utc is not None else _to_utc(orig_dtend)
        new_location = location if location is not None else orig_location
        new_description = description if description is not None else orig_description
        new_status = status if status is not None else orig_status
        new_sequence = orig_sequence + 1 if sequence_bump else orig_sequence
        # attendees 用 sentinel 区分 "省略保留" vs "显式 [] 清空"
        new_attendees = orig_attendees if attendees is _UNSET else (attendees or [])
        # Phase 4·#3 — rrule sentinel: _UNSET 保留原 RRULE (F3 透传语义);
        # 显式 str 覆盖 (改整系列规则); 显式 '' → None 删除 RRULE (series → single).
        new_rrule = orig_rrule if rrule is _UNSET else (rrule or None)
        # Phase 4·#2 — all-day: orig_dtstart 是 date (非 datetime) → 原全天事件.
        # is_all_day=None 保持原状态 (防 update 把全天破坏成定时事件, 类似 F3
        # RRULE 降级); 显式 bool 才改全天状态.
        orig_is_all_day = _is_date_only(orig_dtstart)
        new_is_all_day = orig_is_all_day if is_all_day is None else is_all_day
        # master 起点变了, 按原始起点指认场次的 EXDATE / RDATE / 例外场次
        # RECURRENCE-ID 要平移同样的时间差, 否则对不上新系列的场次 (删掉的场次会
        # 重新出现, 例外场次会失联)。
        shift = (
            new_dtstart - _to_utc(orig_dtstart)
            if orig_recurrence_id is None and orig_dtstart is not None
            else timedelta(0)
        )

        body = build_vevent(
            ical_uid=ical_uid,
            summary=new_summary,
            dtstart_utc=new_dtstart,
            dtend_utc=new_dtend,
            organizer_email=self.user,
            location=new_location,
            description=new_description,
            attendees=new_attendees,
            sequence=new_sequence,
            status=new_status,
            # F3 — recurring event 透传 EXDATE/RDATE/RECURRENCE-ID;
            # Phase 4·#3 — rrule 改走 new_rrule (sentinel 保留/覆盖/删除).
            rrule=new_rrule,
            exdates=[d + shift for d in orig_exdates],
            rdates=[d + shift for d in orig_rdates],
            recurrence_id=orig_recurrence_id,
            is_all_day=new_is_all_day,
        )
        if orig_valarms:
            body = body.replace("END:VEVENT", orig_valarms + "END:VEVENT", 1)
        if other_vevents:
            # 整资源 PUT 是全替换: 不带上其余 VEVENT, 例外场次就被静默删掉。
            # 例外场次自己的 DTSTART/DTEND 不动。
            import vobject

            new_vcal = vobject.readOne(body)
            for ve in other_vevents:
                if shift and _has_recurrence_id(ve):
                    ve.recurrence_id.value = ve.recurrence_id.value + shift
                new_vcal.add(ve)
            body = new_vcal.serialize()
        evt.data = body
        try:
            _save_existing_event(evt)
        except Exception as e:
            raise RuntimeError(f"CalDAV PUT failed for update {ical_uid!r}: {e}") from e
        logger.info(
            f"[caldav-writer] updated event uid={ical_uid} "
            f"sequence={new_sequence} calendar={cal.name!r}"
        )
        return {
            "action": "updated",
            "ical_uid": ical_uid,
            "calendar_name": str(cal.name) if cal.name else None,
            "dtstart_iso": new_dtstart.isoformat(),
            "dtend_iso": new_dtend.isoformat(),
            "sequence": new_sequence,
        }

    @_caldav_op_timeout("update_occurrence")
    def update_occurrence(
        self,
        *,
        ical_uid: str,
        recurrence_id_utc: datetime,
        summary: Optional[str] = None,
        dtstart_utc: Optional[datetime] = None,
        dtend_utc: Optional[datetime] = None,
        location: Optional[str] = None,
        description: Optional[str] = None,
        status: Optional[str] = None,
        calendar_name: Optional[str] = None,
        is_all_day: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """Phase 4·#3c — 改周期事件的单次 occurrence (detached occurrence).

        RFC 5545 RECURRENCE-ID override: 在同一 calendar resource 内保留 master
        VEVENT (RRULE 不变), 加/替换一个 override VEVENT (RECURRENCE-ID = 该
        occurrence 原始 dtstart, 带新字段). 不传的字段从 master 继承.

        语义 = Outlook "仅修改此事件". 标准 CalDAV multi-VEVENT resource PUT,
        DavMail 桥接 EWS exception (Outlook 用户日常操作).

        注: occurrence 级 attendees override 不在本切片 scope (override 不带
        ATTENDEE, Exchange 端继承 master 与会者). 聚焦改时间/标题/地点这一次.

        ``is_all_day=None`` = 未指定, 见 ``_resolve_all_day``.

        Raises:
            ValueError: UID not found / resource 无 master VEVENT
        """
        import vobject

        cal, evt = self._find_event_by_uid(ical_uid, calendar_name)
        if evt is None:
            raise ValueError(f"event not found by UID: {ical_uid!r}")

        vcal = evt.vobject_instance
        vevents = list(getattr(vcal, "vevent_list", []) or [])
        if not vevents:
            raise ValueError(f"no VEVENT in resource for UID: {ical_uid!r}")

        # master = 无 RECURRENCE-ID 的 VEVENT
        master = None
        for ve in vevents:
            if not (hasattr(ve, "recurrence_id") and ve.recurrence_id):
                master = ve
                break
        if master is None:
            raise ValueError(
                f"no master VEVENT (all have RECURRENCE-ID) for {ical_uid!r}"
            )

        # 删已有同 recurrence_id 的 override (替换语义, 防重复)
        for ve in list(vevents):
            if hasattr(ve, "recurrence_id") and ve.recurrence_id:
                try:
                    if _to_utc(ve.recurrence_id.value) == recurrence_id_utc:
                        vcal.remove(ve)
                except (TypeError, ValueError):
                    continue

        # master 字段作 fallback (不传的字段从 master 继承)
        m_summary = (
            master.summary.value if hasattr(master, "summary") and master.summary else ""
        )
        m_dtstart = (
            _to_utc(master.dtstart.value) if hasattr(master, "dtstart") else recurrence_id_utc
        )
        m_dtend = (
            _to_utc(master.dtend.value)
            if hasattr(master, "dtend") and master.dtend else m_dtstart
        )
        m_duration = m_dtend - m_dtstart
        m_location = (
            master.location.value if hasattr(master, "location") and master.location else None
        )
        m_description = (
            master.description.value
            if hasattr(master, "description") and master.description else None
        )
        m_status = (
            master.status.value if hasattr(master, "status") and master.status else "CONFIRMED"
        )

        # dtstart 未传 = 该 occurrence 原时间 (recurrence_id_utc);
        # dtend 未传 = start + master duration.
        new_dtstart = dtstart_utc if dtstart_utc is not None else recurrence_id_utc
        new_dtend = dtend_utc if dtend_utc is not None else (new_dtstart + m_duration)
        master_all_day = _is_date_only(master.dtstart.value)
        new_is_all_day = _resolve_all_day(
            is_all_day, master_all_day=master_all_day, start=new_dtstart, end=new_dtend,
        )

        # F1 (#9 实锤): override DTSTART/DTEND 必须带 TZID 本地时间 — 裸 Z 会被
        # DavMail→EWS 当邮箱本地墙钟解释 (+7h 级错位)。tzid 取 master DTSTART
        # 参数 (与 calendar_event.tzid 落库值同源), 裸 Z master fallback 本机时区。
        override_tzid = (
            None if new_is_all_day
            else _event_tzid_or_local(master, op="update_occurrence")
        )

        override_text = build_vevent(
            ical_uid=ical_uid,
            summary=summary if summary is not None else m_summary,
            dtstart_utc=new_dtstart,
            dtend_utc=new_dtend,
            organizer_email=self.user,
            location=location if location is not None else m_location,
            description=description if description is not None else m_description,
            status=status if status is not None else m_status,
            recurrence_id=(
                recurrence_id_utc.date() if master_all_day else recurrence_id_utc
            ),
            tzid=override_tzid,
            is_all_day=new_is_all_day,
        )
        override_vevent = vobject.readOne(override_text).vevent
        vcal.add(override_vevent)

        evt.data = vcal.serialize()
        try:
            _save_existing_event(evt)
        except Exception as e:
            raise RuntimeError(
                f"CalDAV PUT failed for occurrence override "
                f"{ical_uid!r}@{recurrence_id_utc.isoformat()}: {e}"
            ) from e
        logger.info(
            f"[caldav-writer] updated occurrence uid={ical_uid} "
            f"recurrence_id={recurrence_id_utc.isoformat()} calendar={cal.name!r}"
        )
        return {
            "action": "occurrence_updated",
            "ical_uid": ical_uid,
            "recurrence_id": recurrence_id_utc.isoformat(),
            "calendar_name": str(cal.name) if cal.name else None,
            "dtstart_iso": new_dtstart.isoformat(),
            "dtend_iso": new_dtend.isoformat(),
        }

    @_caldav_op_timeout("split_series")
    def split_series(
        self,
        *,
        ical_uid: str,
        split_recurrence_id_utc: datetime,
        summary: Optional[str] = None,
        dtstart_utc: Optional[datetime] = None,
        dtend_utc: Optional[datetime] = None,
        location: Optional[str] = None,
        description: Optional[str] = None,
        status: Optional[str] = None,
        calendar_name: Optional[str] = None,
        is_all_day: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """Phase 4·#3d — 改未来 (this and following): split recurring series.

        老 master RRULE 加 UNTIL = 最后保留 occurrence 的**系列时区本地日期**
        23:59:59Z (F2: EWS EndDate 日期粒度 + DavMail 取 UNTIL 日期部分字面值,
        split-1s 的 UTC 时刻会多留 1-2 天重叠; 详见截断处注释), in-place 截断,
        保留 detached overrides; 新建 event (新 UID) 从 split occurrence 起带
        新字段 + 继承 FREQ/INTERVAL/BYDAY. = Outlook "此事件及以后".

        注 (近似 / caveat):
        - COUNT-based series 新 series 不继承 COUNT (变无限); UNTIL-based 老 UNTIL
          也不继承到新 series. 用户可后续给新 series 设结束.
        - 老 master 的 detached overrides 保留; split 点后的 override 成孤儿 (老
          series UNTIL 截断后不展开), 罕见.
        - 两步 PUT 非原子 (P1-2): 第 2 步失败时 best-effort 回滚老 master 后仍
          向上抛; 回滚也失败则异常信息带原 RRULE 供人工修复.
        - ``is_all_day=None`` = 未指定, 见 ``_resolve_all_day``.

        Raises:
            ValueError: UID not found / 非周期 series (master 无 RRULE)
        """
        cal, evt = self._find_event_by_uid(ical_uid, calendar_name)
        if evt is None:
            raise ValueError(f"event not found by UID: {ical_uid!r}")

        vcal = evt.vobject_instance
        master = None
        for ve in list(getattr(vcal, "vevent_list", []) or []):
            if not (hasattr(ve, "recurrence_id") and ve.recurrence_id):
                master = ve
                break
        if master is None or not (hasattr(master, "rrule") and master.rrule):
            raise ValueError(
                f"not a recurring series (master 无 RRULE): {ical_uid!r}"
            )

        orig_rrule = master.rrule.value
        m_dtstart = (
            _to_utc(master.dtstart.value)
            if hasattr(master, "dtstart") else split_recurrence_id_utc
        )
        m_dtend = (
            _to_utc(master.dtend.value)
            if hasattr(master, "dtend") and master.dtend else m_dtstart
        )
        m_duration = m_dtend - m_dtstart
        m_summary = (
            master.summary.value if hasattr(master, "summary") and master.summary else ""
        )
        m_location = (
            master.location.value if hasattr(master, "location") and master.location else None
        )
        m_description = (
            master.description.value
            if hasattr(master, "description") and master.description else None
        )
        m_status = (
            master.status.value if hasattr(master, "status") and master.status else "CONFIRMED"
        )
        m_attendees = _extract_attendees_from_vevent(master)

        # 改前序列化整个老 master 资源 (含 detached overrides), 供第 2 步失败时
        # best-effort 回滚 (P1-2: 两步 PUT 非原子, 否则「改未来」变「删未来」)
        orig_master_data = vcal.serialize()

        # 1. 截断老 master。写后到 sync 前窗口内, 对该 UNTIL 的 RFC 严格展开可能
        # 暂时少显示最后一个保留 occurrence (transient, 优于新老系列重叠)。
        until, _ = _until_before(
            master,
            rrule=orig_rrule,
            m_dtstart=m_dtstart,
            cut_utc=split_recurrence_id_utc,
            op="split_series",
            ical_uid=ical_uid,
        )
        master.rrule.value = _rrule_set_until(orig_rrule, until)
        _bump_sequence(master)
        evt.data = vcal.serialize()
        try:
            _save_existing_event(evt)
        except Exception as e:
            raise RuntimeError(
                f"CalDAV PUT failed truncating old series {ical_uid!r}: {e}"
            ) from e

        # 2. 新 series: 新 UID 从 split 起, 继承 FREQ/INTERVAL/BYDAY (去 UNTIL/COUNT)
        new_uid = generate_uid()
        new_rrule = _rrule_strip_until_count(orig_rrule)
        new_dtstart = dtstart_utc if dtstart_utc is not None else split_recurrence_id_utc
        new_dtend = dtend_utc if dtend_utc is not None else (new_dtstart + m_duration)
        new_body = build_vevent(
            ical_uid=new_uid,
            summary=summary if summary is not None else m_summary,
            dtstart_utc=new_dtstart,
            dtend_utc=new_dtend,
            organizer_email=self.user,
            location=location if location is not None else m_location,
            description=description if description is not None else m_description,
            attendees=m_attendees,
            sequence=0,
            status=status if status is not None else m_status,
            rrule=new_rrule,
            is_all_day=_resolve_all_day(
                is_all_day,
                master_all_day=_is_date_only(master.dtstart.value),
                start=new_dtstart,
                end=new_dtend,
            ),
        )
        try:
            cal.save_event(new_body)
        except Exception as e:
            # 第 1 步截断已 PUT 生效, 不恢复则未来 occurrence 全丢; 无论恢复成败
            # 都向上抛 (操作没完成, 调用方必须知道)
            try:
                evt.data = orig_master_data
                _save_existing_event(evt)
            except Exception as restore_exc:
                raise RuntimeError(
                    f"CalDAV PUT failed creating new series after split: {e}; "
                    f"回滚老 master 也失败 ({restore_exc}) — Exchange 端处于截断态 "
                    f"(uid={ical_uid!r}), 需人工恢复原 RRULE: {orig_rrule}"
                ) from e
            raise RuntimeError(
                f"CalDAV PUT failed creating new series after split "
                f"(已回滚老 master 原 RRULE): {e}"
            ) from e

        logger.info(
            f"[caldav-writer] split series old_uid={ical_uid} new_uid={new_uid} "
            f"at={split_recurrence_id_utc.isoformat()} calendar={cal.name!r}"
        )
        return {
            "action": "series_split",
            "ical_uid": ical_uid,
            "new_ical_uid": new_uid,
            "until_iso": until.isoformat(),
            "calendar_name": str(cal.name) if cal.name else None,
            "new_dtstart_iso": new_dtstart.isoformat(),
        }

    @_caldav_op_timeout("delete_event")
    def delete_event(
        self,
        *,
        ical_uid: str,
        calendar_name: Optional[str] = None,
        scope: str = "series",
        recurrence_id_utc: Optional[datetime] = None,
    ) -> Dict[str, Any]:
        """删除事件。周期会议按 ``scope`` 分三种范围, 非周期事件忽略 ``scope``。

        - ``series`` (默认): CalDAV DELETE 整个资源。
        - ``this``: master 加一条 EXDATE (``recurrence_id_utc`` = 该场原始起点);
          该场若是例外场次, 同时移除它的 VEVENT。
        - ``future``: master 的 RRULE 截断到该场之前, 移除该场及之后的例外场次;
          该场之前已没有场次时等同 ``series``。

        Returns:
            ``{action: 'deleted', ical_uid, calendar_name, scope}`` — ``scope`` 是
            实际生效的范围 (非周期 / 一场都不剩会落成 ``series``)。``this`` /
            ``future`` 另带 ``recurrence_id_iso``; ``future`` 另带 ``rrule``
            (UNTIL 取最后保留场次起点的截断后 RRULE, 供本地存储镜像)。

        Raises:
            ValueError: UID not found / ``this`` 指定的时刻不是该系列的场次
            OccurrenceNotIsolatedError: 会误删别的场次或删不掉这一场 (什么都没写)
        """
        cal, evt = self._find_event_by_uid(ical_uid, calendar_name)
        if evt is None:
            raise ValueError(f"event not found by UID: {ical_uid!r}")
        result: Dict[str, Any] = {
            "action": "deleted",
            "ical_uid": ical_uid,
            "calendar_name": str(cal.name) if cal.name else None,
            "scope": "series",
        }

        if scope in ("this", "future") and recurrence_id_utc is not None:
            vcal = evt.vobject_instance
            master, overrides = _master_and_overrides(vcal)
            rrule = (
                master.rrule.value
                if not _has_recurrence_id(master)
                and hasattr(master, "rrule") and master.rrule
                else None
            )
            partial = False
            if rrule and scope == "this":
                self._exclude_occurrence(
                    vcal, master, overrides,
                    rrule=rrule,
                    recurrence_id_utc=recurrence_id_utc,
                    ical_uid=ical_uid,
                )
                partial = True
            elif rrule:
                until, last_kept = _until_before(
                    master,
                    rrule=rrule,
                    m_dtstart=_to_utc(master.dtstart.value),
                    cut_utc=recurrence_id_utc,
                    op="delete_event",
                    ical_uid=ical_uid,
                )
                # 没有保留场次: 落到下面的整资源 DELETE
                if last_kept is not None:
                    dropped = [
                        ve for ve in overrides
                        if _has_recurrence_id(ve)
                        and _to_utc(ve.recurrence_id.value) >= recurrence_id_utc
                    ]
                    result["rrule"] = _rrule_set_until(rrule, last_kept)
                    self._require_exdates_isolated(
                        master,
                        [ve for ve in overrides if ve not in dropped],
                        rrule=result["rrule"],
                        exdates=_extract_datetimes_from_vevent_field(master, "exdate"),
                    )
                    master.rrule.value = _rrule_set_until(rrule, until)
                    for ve in dropped:
                        vcal.remove(ve)
                    partial = True
            if partial:
                _bump_sequence(master)
                evt.data = vcal.serialize()
                try:
                    _save_existing_event(evt)
                except Exception as e:
                    raise RuntimeError(
                        f"CalDAV PUT failed deleting {scope!r} of {ical_uid!r}: {e}"
                    ) from e
                logger.info(
                    f"[caldav-writer] deleted scope={scope} uid={ical_uid} "
                    f"recurrence_id={recurrence_id_utc.isoformat()} "
                    f"calendar={cal.name!r}"
                )
                result["scope"] = scope
                result["recurrence_id_iso"] = recurrence_id_utc.isoformat()
                return result

        try:
            evt.delete()
        except Exception as e:
            raise RuntimeError(f"CalDAV DELETE failed for {ical_uid!r}: {e}") from e
        logger.info(
            f"[caldav-writer] deleted event uid={ical_uid} calendar={cal.name!r}"
        )
        return result

    @staticmethod
    def _exclude_occurrence(
        vcal: Any,
        master: Any,
        overrides: List[Any],
        *,
        rrule: str,
        recurrence_id_utc: datetime,
        ical_uid: str,
    ) -> None:
        """「仅这一场」: master 加 EXDATE, 移除同 RECURRENCE-ID 的例外场次。"""
        # 展开口径与本地存储一致 (tzid 不做本机时区兜底): 调用方传回的就是列表里
        # 那一场的起点。
        hits = expand_in_window(
            dtstart=_to_utc(master.dtstart.value),
            dtend=None,
            rrule=rrule,
            exdates_iso=[],
            rdates_iso=[],
            window_start=recurrence_id_utc,
            window_end=recurrence_id_utc + timedelta(seconds=1),
            max_count=5000,
            tzid=_event_tzid(master),
        )
        if not any(start == recurrence_id_utc for start, _ in hits):
            raise ValueError(
                f"occurrence not found: {ical_uid!r} 在 "
                f"{recurrence_id_utc.isoformat()} 没有场次"
            )
        own_overrides = [
            ve for ve in overrides
            if _has_recurrence_id(ve)
            and _to_utc(ve.recurrence_id.value) == recurrence_id_utc
        ]
        day_start, day_end = _utc_day(recurrence_id_utc)
        for start, end in map(_start_end_utc, own_overrides):
            if start >= day_end or (start < day_start and end <= day_start):
                # 已改到别的日子: DavMail 按原日期查不到它, 会删不掉却返回成功
                raise OccurrenceNotIsolatedError()
        exdates = _extract_datetimes_from_vevent_field(master, "exdate")
        CalDAVWriter._require_exdates_isolated(
            master, overrides, rrule=rrule, exdates=[*exdates, recurrence_id_utc],
        )
        # EXDATE 写 UTC Z、一行一个值: DavMail 逐个 EXDATE 属性只取一个值, 按
        # 字面日期去找要删的场次。
        import vobject

        if isinstance(master.dtstart.value, datetime):
            # vobject 序列化不认 datetime.timezone.utc, 要它自己的 utc tzinfo。
            exdate: Any = recurrence_id_utc.astimezone(vobject.icalendar.utc)
        else:
            # 全天系列的 EXDATE 值类型要跟 DTSTART 一样是 DATE
            exdate = recurrence_id_utc.date()
        master.add("exdate").value = [exdate]
        for ve in own_overrides:
            vcal.remove(ve)
        # DavMail 只读第一个 VEVENT 的 EXDATE, master 必须排在最前。
        vevents = vcal.contents["vevent"]
        vevents.remove(master)
        vevents.insert(0, master)

    @staticmethod
    def _require_exdates_isolated(
        master: Any, overrides: List[Any], *, rrule: str, exdates: List[datetime],
    ) -> None:
        """这次 PUT 带的 EXDATE 若会误删别的场次, 抛 OccurrenceNotIsolatedError。

        DavMail 7.1.0 (Graph) 处理 EXDATE 只取 UTC 日期, 把与那一天有重叠的场次逐个
        删掉, 不比对起点: 跨 UTC 零点的每日会议, 删一场会连带删掉前一天那场。每次 PUT
        还会把资源里原有的 EXDATE 重新处理, 所以 ``exdates`` 要传这次 PUT 带的全部。
        """
        m_start, m_end = _start_end_utc(master)
        all_day = not isinstance(master.dtstart.value, datetime)
        # 例外场次按自己改后的时间算, 不按系列规则展开的时间
        moved = {
            _to_utc(ve.recurrence_id.value): _start_end_utc(ve)
            for ve in overrides if _has_recurrence_id(ve)
        }
        for exdate in exdates:
            day_start, day_end = _utc_day(exdate)
            if all_day:
                # 全天场次在服务端按邮箱时区的零点起止, 与 UTC 日最多错开一天
                day_start -= timedelta(days=1)
                day_end += timedelta(days=1)
            expanded = expand_in_window(
                dtstart=m_start,
                dtend=m_end,
                rrule=rrule,
                exdates_iso=[d.isoformat() for d in exdates],
                rdates_iso=[],
                window_start=day_start,
                window_end=day_end,
                tzid=_event_tzid(master),
            )
            if any(start not in moved for start, _ in expanded) or any(
                rid not in exdates and start < day_end and end > day_start
                for rid, (start, end) in moved.items()
            ):
                raise OccurrenceNotIsolatedError()


def _utc_day(dt: datetime) -> tuple[datetime, datetime]:
    start = dt.replace(hour=0, minute=0, second=0, microsecond=0)
    return start, start + timedelta(days=1)


def _to_utc(dt: Any) -> datetime:
    """Helper: vobject 解析出的 dtstart/dtend 可能是 datetime 或 date; 归一 UTC datetime."""
    from datetime import date as _date
    if isinstance(dt, datetime):
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    if isinstance(dt, _date):
        return datetime(dt.year, dt.month, dt.day, tzinfo=timezone.utc)
    raise TypeError(f"can't convert {type(dt).__name__} to UTC datetime: {dt!r}")
