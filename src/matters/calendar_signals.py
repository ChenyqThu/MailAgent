"""日程信号（阶段 2 契约 3.1）：定时看一遍日程，把要准备、要跟进、没回的邀请和撞上的会议写成
`matter_intake` 里的信号，之后和邮件、Teams 走同一条线。

🔴 只读本地 `calendar_event`，不写日历、不连日历服务。重复会议的展开只用
`CalendarEventRepository` 的现成函数。
🔴 `facts_json` 和日志只放编号、枚举和计数，不放标题、人名、邮箱。
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone, tzinfo
from itertools import combinations
from typing import TYPE_CHECKING, Any, Iterable, Mapping, Sequence

from loguru import logger

from src.contacts.service import resolve_self_addresses
from src.mail.email_address import normalize_email
from src.notify.prefs import load_notification_prefs
from src.teams.public_sanitize import redact_teams_sensitive_urls

from .intake import (
    CALENDAR_CONFLICT,
    CALENDAR_FOLLOW_UP,
    CALENDAR_INVITE,
    CALENDAR_PREP,
    FACTS_VERSION,
    OPEN_MATTER_SQL,
    CalendarRef,
    _capped,
    _insert,
    _Signal,
    calendar_enabled,
)
from .models import MatterIntakeSourceKind, MatterPriority
from .repository import MatterRepository
from .resource_identity import EMAIL_PROVIDER, MatterError, event_resource_key

if TYPE_CHECKING:
    from src.calendar_sync.repository import (
        CalendarEventOccurrence,
        CalendarEventRepository,
        CalendarEventRow,
    )

    from .suggestions import MatterSuggestionService

PREP_AHEAD = timedelta(hours=24)
#: 和会议结束的资料提案同一个错过上限（`worker.CALENDAR_PROPOSAL_LOOKBACK_MAX`）。
FOLLOW_UP_BACK = timedelta(hours=2)
INVITE_AHEAD = timedelta(days=14)
CONFLICT_AHEAD = timedelta(days=7)

#: 自动标完成的原因，写进事件 payload 的 `reason`（`matters.narrative.*`）。
REASON_INVITE_ANSWERED = "invite_answered"
REASON_CONFLICT_GONE = "conflict_gone"

#: 另两个来源是同一场会议从别处解析出来的副本，一起读会和自己冲突。
_SOURCE = "caldav"
_CALENDAR = MatterIntakeSourceKind.CALENDAR.value
_NEEDS_ACTION = "NEEDS-ACTION"

_NAMES_MAX = 8
_WEEKDAYS = "一二三四五六日"


def _repo(db_path: Any) -> CalendarEventRepository:
    from src.calendar_sync.repository import CalendarEventRepository

    return CalendarEventRepository(str(db_path), pool=False)


def _utc(now_ms: int) -> datetime:
    return datetime.fromtimestamp(now_ms / 1000, timezone.utc)


def _sec(dt: datetime) -> int:
    return int(dt.timestamp())


def _declined(row: CalendarEventRow) -> bool:
    return (row.response_status or "").upper() == "DECLINED"


def _cancelled(row: CalendarEventRow) -> bool:
    return (row.status or "").upper() == "CANCELLED"


def _unanswered(row: CalendarEventRow) -> bool:
    return (row.response_status or "").upper() == _NEEDS_ACTION


def _held(
    repo: CalendarEventRepository, occurrences: Iterable[CalendarEventOccurrence]
) -> list[CalendarEventOccurrence]:
    """去掉取消的，和单独改过的那一场在系列里的原时刻：展开时两者都会列出来。"""
    from src.calendar_sync.rsvp import _parse_recurrence_id

    replaced: dict[str, set[int]] = {}
    out = []
    for occ in occurrences:
        uid = occ.row.ical_uid
        if occ.is_recurrence_instance:
            if uid not in replaced:
                slots = (
                    _parse_recurrence_id(row.recurrence_id)
                    for row in repo.list_overrides(uid, source=_SOURCE)
                )
                replaced[uid] = {_sec(slot) for slot in slots if slot is not None}
            if _sec(occ.occurrence_start_utc) in replaced[uid]:
                continue
        if not _cancelled(occ.row):
            out.append(occ)
    return out


def _between(
    repo: CalendarEventRepository, start: datetime, end: datetime
) -> list[CalendarEventOccurrence]:
    return _held(repo, repo.list_event_occurrences(start, end, source=_SOURCE))


def _key(occ: CalendarEventOccurrence) -> tuple[str, int]:
    return occ.row.ical_uid, _sec(occ.occurrence_start_utc)


def _overlap(a: CalendarEventOccurrence, b: CalendarEventOccurrence) -> bool:
    return max(a.occurrence_start_utc, b.occurrence_start_utc) < min(
        a.occurrence_end_utc, b.occurrence_end_utc
    )


def _can_conflict(occ: CalendarEventOccurrence) -> bool:
    return not occ.row.is_all_day and not _declined(occ.row)


def _people(row: CalendarEventRow, self_addresses: Iterable[str]) -> dict[str, str]:
    """除我之外的与会者，``{邮箱: 名字}``。组织者不一定在与会者名单里，也算。"""
    people: dict[str, str] = {}
    entries = [e if isinstance(e, Mapping) else {"email": e} for e in row.attendees or []]
    for entry in (*entries, {"email": row.organizer}):
        email = normalize_email(entry.get("email"))
        if email and email not in self_addresses and email not in people:
            people[email] = str(entry.get("name") or "").strip() or email.split("@", 1)[0]
    return people


# ── 扫描 ────────────────────────────────────────────────────────────────────


def _matter_facts(
    conn: sqlite3.Connection, rows: Sequence[CalendarEventRow], self_addresses: Iterable[str]
) -> dict[str, list[int]]:
    """和这几场会议有关的进行中事项：与会者是干系人的（邮箱、联系人两条腿，同邮件），会议已经
    挂上去的。"""
    emails = sorted({email for row in rows for email in _people(row, self_addresses)})
    marks = ",".join("?" for _ in emails)
    legs = conn.execute(
        "SELECT 'stakeholder' AS leg, m.id, m.priority, ms.tier FROM matter_stakeholder ms "
        "JOIN matter m ON m.id = ms.matter_id "
        f"WHERE ms.deleted_at IS NULL AND {OPEN_MATTER_SQL} "
        f"AND (ms.email_normalized IN ({marks}) OR ms.contact_id IN "
        f"(SELECT contact_id FROM contact_email WHERE email_normalized IN ({marks}))) "
        "UNION ALL "
        "SELECT 'linked', m.id, m.priority, NULL FROM resource r "
        "JOIN matter_resource mr ON mr.resource_id = r.id JOIN matter m ON m.id = mr.matter_id "
        "WHERE r.provider = ? AND r.kind = 'event' "
        f"AND r.external_key IN ({','.join('?' for _ in rows)}) "
        f"AND mr.deleted_at IS NULL AND mr.confirmed_at IS NOT NULL AND {OPEN_MATTER_SQL}",
        (*emails, *emails, EMAIL_PROVIDER, *(event_resource_key(row.ical_uid) for row in rows)),
    ).fetchall()
    return {
        "stakeholder_matter_ids": _capped(int(r["id"]) for r in legs if r["leg"] == "stakeholder"),
        "core_stakeholder_matter_ids": _capped(int(r["id"]) for r in legs if r["tier"] == "core"),
        "linked_matter_ids": _capped(int(r["id"]) for r in legs if r["leg"] == "linked"),
        "p0_matter_ids": _capped(
            int(r["id"]) for r in legs if r["priority"] == MatterPriority.P0.value
        ),
    }


def _signal(ref: CalendarRef, matter_facts: Mapping[str, list[int]]) -> _Signal:
    return _Signal(
        source_kind=_CALENDAR,
        source_ref=ref.source_ref,
        dedupe_key=ref.thread_key,
        thread_key=ref.thread_key,
        facts={
            "v": FACTS_VERSION,
            "calendar_kind": ref.kind,
            "sender_kind": "person",
            "direct_to_me": False,
            "cc_only": False,
            "mention": False,
            "watched": False,
            "importance_high": False,
            "thread_subscribed_matter_ids": [],
            **matter_facts,
            "teams_chat_type": None,
            "teams_trigger_reason": None,
            "llm_expected": False,
        },
    )


def _find_meetings(
    repo: CalendarEventRepository, now: datetime, self_addresses: Iterable[str], *, prep: bool
) -> list[tuple[str, list[CalendarEventOccurrence]]]:
    """此刻要准备和要跟进的会议。重复会议是否和事项有关由调用方再判。"""
    found = []
    if prep:
        for occ in _between(repo, now, now + PREP_AHEAD):
            if occ.occurrence_start_utc > now and not occ.row.is_all_day:
                found.append((CALENDAR_PREP, [occ]))
    ended = repo.list_ended_occurrences(now - FOLLOW_UP_BACK, now, source=_SOURCE)
    found.extend((CALENDAR_FOLLOW_UP, [occ]) for occ in _held(repo, ended))
    return [
        (kind, occs)
        for kind, occs in found
        if not _declined(occs[0].row) and _people(occs[0].row, self_addresses)
    ]


def _find_invites(
    repo: CalendarEventRepository, now: datetime
) -> list[tuple[CalendarRef, list[CalendarEventOccurrence]]]:
    """没回的邀请。重复会议回的是整个系列，只算一份；单独改过的那一场在系列回过之后另算。"""
    pending = [
        occ
        for occ in _between(repo, now, now + INVITE_AHEAD)
        if occ.occurrence_start_utc > now and _unanswered(occ.row)
    ]
    series = {occ.row.ical_uid for occ in pending if occ.is_recurrence_instance}
    refs: dict[CalendarRef, list[CalendarEventOccurrence]] = {}
    for occ in pending:
        if occ.row.recurrence_id and occ.row.ical_uid in series:
            continue
        ref = CalendarRef(CALENDAR_INVITE, ((occ.row.ical_uid, _sec(occ.row.dtstart_utc)),))
        refs.setdefault(ref, [occ])
    return list(refs.items())


def _find_conflicts(
    repo: CalendarEventRepository, now: datetime
) -> list[tuple[CalendarRef, list[CalendarEventOccurrence]]]:
    meetings = sorted(
        (occ for occ in _between(repo, now, now + CONFLICT_AHEAD) if _can_conflict(occ)),
        key=lambda occ: (occ.occurrence_start_utc, occ.row.ical_uid),
    )
    return [
        (CalendarRef(CALENDAR_CONFLICT, (_key(first), _key(second))), [first, second])
        for first, second in combinations(meetings, 2)
        if second.occurrence_start_utc > now
        and second.row.ical_uid != first.row.ical_uid
        and _overlap(first, second)
    ]


def scan_calendar(db_path: Any, now_ms: int) -> int:
    """看一遍日程，没提过的写成信号，返回写了几条。同一场同一种靠去重键只写一次。"""
    if not calendar_enabled():
        return 0
    repo, now = _repo(db_path), _utc(now_ms)
    prefs = load_notification_prefs(db_path)
    # 「会前准备」预设助手自己会在会前跑一次，不出两份。
    preset_prepares = prefs["meetingPrepEnabled"] and prefs["meetingPrepMode"] == "auto_before"
    conn = MatterRepository(db_path).connect()
    try:
        self_addresses = resolve_self_addresses(conn)
        found = [
            (CalendarRef(kind, tuple(_key(occ) for occ in occs)), occs)
            for kind, occs in _find_meetings(repo, now, self_addresses, prep=not preset_prepares)
        ]
        found += _find_invites(repo, now)
        found += _find_conflicts(repo, now)
        known = {
            row["dedupe_key"]
            for row in conn.execute(
                "SELECT dedupe_key FROM matter_intake WHERE source_kind = ?", (_CALENDAR,)
            )
        }
        signals = []
        for ref, occs in found:
            if ref.thread_key in known:
                continue
            facts = _matter_facts(conn, [occ.row for occ in occs], self_addresses)
            routine = ref.kind in (CALENDAR_PREP, CALENDAR_FOLLOW_UP) and (
                occs[0].is_recurrence_instance or occs[0].row.recurrence_id
            )
            # 例会天天有，只有和某个事项有关的才值得提。
            if routine and not (facts["stakeholder_matter_ids"] or facts["linked_matter_ids"]):
                continue
            signals.append(_signal(ref, facts))
        written = sum(_insert(conn, s, occurred_at=now_ms, now=now_ms) for s in signals)
        conn.commit()
    finally:
        conn.close()
    return written


# ── 现在还成不成立 ───────────────────────────────────────────────────────────


def _lookup(
    repo: CalendarEventRepository, refs: Iterable[CalendarRef]
) -> dict[tuple[str, int], CalendarEventOccurrence]:
    """这些信号说的那几场会议，按 `(uid, 开始时刻)` 取。改过期、取消了的取不到。"""
    keys = {m for ref in refs if ref.kind != CALENDAR_INVITE for m in ref.meetings}
    if not keys:
        return {}
    starts = [start for _uid, start in keys]
    window = (
        datetime.fromtimestamp(min(starts), timezone.utc),
        datetime.fromtimestamp(max(starts) + 1, timezone.utc),
    )
    return {_key(occ): occ for occ in _between(repo, *window) if _key(occ) in keys}


def _invite_row(repo: CalendarEventRepository, ref: CalendarRef) -> CalendarEventRow | None:
    uid, start = ref.meetings[0]
    master = repo.get_by_ical_uid(uid, source=_SOURCE)
    if master is not None and _sec(master.dtstart_utc) == start:
        return master
    overrides = repo.list_overrides(uid, source=_SOURCE)
    return next((row for row in overrides if _sec(row.dtstart_utc) == start), master)


def _conflict_stands(
    ref: CalendarRef, meetings: Mapping[tuple[str, int], CalendarEventOccurrence]
) -> bool:
    pair = [meetings.get(key) for key in ref.meetings]
    return all(occ is not None and _can_conflict(occ) for occ in pair) and _overlap(*pair)


def handled_reasons(db_path: Any, source_refs: Sequence[str]) -> list[str | None]:
    """每条信号说的事是不是已经办完：邀请回过了、冲突没了。没办完的，和别的种类，都是 None。"""
    repo = _repo(db_path)
    refs = [CalendarRef.parse(raw) for raw in source_refs]
    meetings = _lookup(repo, [ref for ref in refs if ref.kind == CALENDAR_CONFLICT])
    out: list[str | None] = []
    for ref in refs:
        reason = None
        if ref.kind == CALENDAR_INVITE:
            row = _invite_row(repo, ref)
            if row is not None and not _unanswered(row):
                reason = REASON_INVITE_ANSWERED
        elif ref.kind == CALENDAR_CONFLICT and not _conflict_stands(ref, meetings):
            reason = REASON_CONFLICT_GONE
        out.append(reason)
    return out


def _stale_refs(db_path: Any, source_refs: Iterable[str], now: datetime) -> set[str]:
    """已经不值得再提的：会议开始了或不在原来的时刻了，邀请回过了，冲突没了。会后跟进不会过时。"""
    repo = _repo(db_path)
    refs = {raw: CalendarRef.parse(raw) for raw in source_refs}
    meetings = _lookup(repo, [r for r in refs.values() if r.kind in (CALENDAR_PREP, CALENDAR_CONFLICT)])
    stale = set()
    for raw, ref in refs.items():
        uid_start = ref.meetings[0]
        if ref.kind == CALENDAR_PREP:
            occ = meetings.get(uid_start)
            current = occ is not None and not _declined(occ.row) and occ.occurrence_start_utc > now
        elif ref.kind == CALENDAR_INVITE:
            row = _invite_row(repo, ref)
            current = (
                row is not None
                and _sec(row.dtstart_utc) == uid_start[1]
                and _unanswered(row)
                and not _cancelled(row)
                and (bool(row.rrule) or row.dtstart_utc > now)
            )
        elif ref.kind == CALENDAR_CONFLICT:
            current = _conflict_stands(ref, meetings) and ref.meetings[1][1] > _sec(now)
        else:
            current = True
        if not current:
            stale.add(raw)
    return stale


def withdraw_stale(service: MatterSuggestionService, now_ms: int) -> dict[str, int]:
    """收回已经不成立、用户还没开始的日程建议；还没分诊的信号直接作废，不为它花一次模型调用。"""
    counts = {"suggestions": 0, "signals": 0}
    if not calendar_enabled():
        return counts
    db_path = service.repository.db_path
    with service.repository.connect() as conn:
        waiting = conn.execute(
            "SELECT id, source_ref FROM matter_intake "
            "WHERE source_kind = ? AND state IN ('pending','queued')",
            (_CALENDAR,),
        ).fetchall()
        open_rows = conn.execute(
            "SELECT s.id, i.source_kind, i.source_ref FROM matter_suggestion s "
            "JOIN matter_intake i ON i.suggestion_id = s.id "
            "WHERE s.source_kind = ? AND s.state IN ('pending','later')",
            (_CALENDAR,),
        ).fetchall()
    # 并进了邮件或 Teams 消息的建议还有别的理由，不收。
    mixed = {row["id"] for row in open_rows if row["source_kind"] != _CALENDAR}
    by_suggestion: dict[int, list[str]] = {}
    for row in open_rows:
        if row["id"] not in mixed:
            by_suggestion.setdefault(int(row["id"]), []).append(row["source_ref"])
    refs = {row["source_ref"] for row in waiting}.union(*by_suggestion.values())
    if not refs:
        return counts
    stale = _stale_refs(db_path, refs, _utc(now_ms))
    with service.repository.connect() as conn:
        for row in waiting:
            if row["source_ref"] in stale:
                counts["signals"] += conn.execute(
                    "UPDATE matter_intake SET state='expired', decided_at=?, updated_at=? "
                    "WHERE id=? AND state IN ('pending','queued')",
                    (now_ms, now_ms, row["id"]),
                ).rowcount
        conn.commit()
    for suggestion_id, raws in by_suggestion.items():
        if not stale.issuperset(raws):
            continue
        try:
            service.withdraw_suggestion(suggestion_id)
        except MatterError as exc:
            logger.warning(f"[calendar-signal] withdraw failed id={suggestion_id} code={exc.code}")
            continue
        counts["suggestions"] += 1
    return counts


# ── 分诊的材料 ───────────────────────────────────────────────────────────────


def _when(occ: CalendarEventOccurrence, zone: tzinfo) -> str:
    if occ.row.is_all_day:
        day = occ.occurrence_start_utc  # 全天日程存的是那一天的 UTC 零点。
        return f"{day:%Y-%m-%d}（周{_WEEKDAYS[day.weekday()]}）全天"
    start, end = occ.occurrence_start_utc.astimezone(zone), occ.occurrence_end_utc.astimezone(zone)
    tail = f"{end:%H:%M}" if end.date() == start.date() else f"{end:%Y-%m-%d %H:%M}"
    return f"{start:%Y-%m-%d %H:%M} 到 {tail}（周{_WEEKDAYS[start.weekday()]}）"


def _describe(
    occ: CalendarEventOccurrence, *, zone: tzinfo, self_addresses: Iterable[str], description_max: int
) -> str:
    from .suggestions import clean_model_text

    def line(value: Any, limit: int) -> str:
        return clean_model_text(redact_teams_sensitive_urls(str(value or "")), limit) or "（无）"

    row = occ.row
    people = _people(row, self_addresses)
    organizer = normalize_email(row.organizer)
    host = "用户本人" if organizer in self_addresses else line(people.get(organizer or ""), 60)
    names = "、".join(line(name, 40) for name in list(people.values())[:_NAMES_MAX])
    return "\n".join(
        (
            f"会议：{line(row.summary, 120)}",
            f"时间：{_when(occ, zone)}" + ("，重复会议" if occ.is_recurrence_instance else ""),
            f"组织者：{host}",
            f"与会者：用户和另外 {len(people)} 人" + (f"：{names}" if names else ""),
            f"地点：{line(row.location, 120)}",
            f"说明：{line(row.description, description_max)}",
        )
    )


def calendar_materials(
    db_path: Any,
    signals: Sequence[Mapping[str, Any]],
    *,
    zone: tzinfo,
    now_ms: int,
    description_max: int,
) -> dict[int, dict[str, Any]]:
    """日程信号给模型看的材料：``{信号 id: {"text", "starts_in_hours"}}``，会议已经找不到的不在里面。"""
    if not signals:
        return {}
    repo, now = _repo(db_path), _utc(now_ms)
    refs = {int(s["id"]): CalendarRef.parse(str(s["source_ref"])) for s in signals}
    meetings = _lookup(repo, refs.values())
    upcoming = (
        _between(repo, now, now + INVITE_AHEAD)
        if any(ref.kind == CALENDAR_INVITE for ref in refs.values())
        else []
    )
    conn = MatterRepository(db_path).connect()
    try:
        self_addresses = resolve_self_addresses(conn)
    finally:
        conn.close()
    out: dict[int, dict[str, Any]] = {}
    for signal_id, ref in refs.items():
        if ref.kind == CALENDAR_INVITE:
            # 重复会议给下一场的时间，不给系列开始那天的。
            uid, start = ref.meetings[0]
            occs = [
                occ
                for occ in upcoming
                if occ.row.ical_uid == uid and _sec(occ.row.dtstart_utc) == start
            ][:1]
        else:
            occs = [meetings[key] for key in ref.meetings if key in meetings]
        if not occs:
            continue
        material: dict[str, Any] = {
            "text": "\n\n".join(
                _describe(
                    occ, zone=zone, self_addresses=self_addresses,
                    description_max=description_max // len(occs),
                )
                for occ in occs
            )
        }
        ahead = occs[0].occurrence_start_utc - now
        if ahead > timedelta(0):
            material["starts_in_hours"] = int(ahead.total_seconds() // 3600)
        out[signal_id] = material
    return out
