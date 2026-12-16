"""Calendar meeting dual-source linking for Microsoft Teams (M4).

Strict boundary invariant:
  Exchange / CalDAV remains the sole owner and writer of ``sync_store.db::calendar_event``.
  This module opens ``sync_store.db`` strictly read-only (SQLite ``?mode=ro`` URI) and stores
  all links in sibling ``teams_store.db::teams_meeting_link``.

3-tier exact-match linking (ZERO time+subject fuzzy guessing):
  1. ``ics_xprop``: RFC 5545 line unfolding + URL-decoding of
     ``X-MICROSOFT-SKYPETEAMSMEETINGURL`` and JSON ``cid`` from
     ``X-MICROSOFT-SKYPETEAMSPROPERTIES``.
  2. ``teams_goid`` (M0 S4): bridge ``calendarView`` match using case-insensitive
     ``LOWER(cleanGlobalObjectId) == LOWER(calendar_event.ical_uid)`` (and non-null ``iCalUid``).
  3. ``manual``: explicit user link / unlink.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
import re
import sqlite3
import time
import urllib.parse
from typing import Any, Optional

from loguru import logger

from src.teams.bridge_client import TeamsBridgeClient
from src.teams.normalizer import canonical_conversation_id
from src.teams.repository import TeamsRepository

_ICS_FOLD_RE = re.compile(r"\r?\n[ \t]")
_MEETING_URL_PROP_RE = re.compile(
    r"^X-MICROSOFT-SKYPETEAMSMEETINGURL(?:;[^:]*)?:(.*)$",
    re.IGNORECASE | re.MULTILINE,
)
_TEAMS_PROPS_PROP_RE = re.compile(
    r"^X-MICROSOFT-SKYPETEAMSPROPERTIES(?:;[^:]*)?:(.*)$",
    re.IGNORECASE | re.MULTILINE,
)
_MEETUP_JOIN_RE = re.compile(r"/meetup-join/([^/?\s\"'<>]+)", re.IGNORECASE)


def _now_ms() -> int:
    return int(time.time() * 1000)


def _utc_ts_to_iso(value: Any) -> Optional[str]:
    """Convert numeric epoch seconds (or ISO string) from `calendar_event` to ISO-8601 UTC."""
    if value is None:
        return None
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        try:
            num = float(stripped)
        except ValueError:
            return stripped
        value = num
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        ts = float(value)
        if ts > 1e12:
            ts /= 1000.0
        return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")
    return None


def unfold_ics_lines(ics_raw: str) -> str:
    """Unfold RFC 5545 §3.1 folded lines (CRLF/LF followed by single space or tab)."""
    if not ics_raw:
        return ""
    return _ICS_FOLD_RE.sub("", ics_raw)


def _unescape_ics_value(val: str) -> str:
    return (
        val.replace("\\\\", "\\")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\:", ":")
        .replace('\\"', '"')
    )


def _extract_thread_id_from_url(join_url: Optional[str]) -> Optional[str]:
    if not join_url:
        return None
    m = _MEETUP_JOIN_RE.search(join_url)
    if not m:
        return None
    decoded = urllib.parse.unquote(m.group(1)).strip()
    if not decoded:
        return None
    return canonical_conversation_id(decoded)


def _parse_skype_teams_properties(raw_value: str) -> dict[str, Any]:
    cleaned = raw_value.strip()
    if not cleaned:
        return {}
    for candidate in (cleaned, _unescape_ics_value(cleaned)):
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except (ValueError, TypeError):
            continue
    return {}


def extract_teams_link_from_ics(ics_raw: Optional[str]) -> Optional[dict[str, Any]]:
    """Extract Teams meeting thread metadata from raw VEVENT/VCALENDAR ICS text.

    Returns ``{"thread_id": str, "join_url": Optional[str], "root_message_id": Optional[int]}``
    or ``None`` when no Teams meeting metadata is present.
    """
    if not ics_raw or not isinstance(ics_raw, str):
        return None

    unfolded = unfold_ics_lines(ics_raw)

    join_url: Optional[str] = None
    m_url = _MEETING_URL_PROP_RE.search(unfolded)
    if m_url:
        raw_url = m_url.group(1).strip()
        if raw_url:
            join_url = raw_url

    thread_id: Optional[str] = None
    root_message_id: Optional[int] = None

    m_props = _TEAMS_PROPS_PROP_RE.search(unfolded)
    if m_props:
        props = _parse_skype_teams_properties(m_props.group(1))
        raw_cid = props.get("cid")
        if isinstance(raw_cid, str) and raw_cid.strip():
            thread_id = canonical_conversation_id(urllib.parse.unquote(raw_cid.strip()))
        raw_mid = props.get("mid")
        if raw_mid is not None:
            try:
                mid_int = int(raw_mid)
                if mid_int > 0:
                    root_message_id = mid_int
            except (TypeError, ValueError):
                pass

    if not thread_id and join_url:
        thread_id = _extract_thread_id_from_url(join_url)

    if not thread_id:
        return None

    return {
        "thread_id": thread_id,
        "join_url": join_url,
        "root_message_id": root_message_id,
    }


def _extract_meeting_thread_and_url(item: dict[str, Any]) -> tuple[Optional[str], Optional[str], Optional[int]]:
    join_url_raw = item.get("skypeTeamsMeetingUrl")
    join_url = str(join_url_raw).strip() if isinstance(join_url_raw, str) and join_url_raw.strip() else None

    thread_id: Optional[str] = None
    root_message_id: Optional[int] = None

    raw_tid = item.get("threadId")
    if isinstance(raw_tid, str) and raw_tid.strip():
        thread_id = canonical_conversation_id(urllib.parse.unquote(raw_tid.strip()))

    skype_data = item.get("skypeTeamsData")
    props: dict[str, Any] = {}
    if isinstance(skype_data, dict):
        props = skype_data
    elif isinstance(skype_data, str) and skype_data.strip():
        props = _parse_skype_teams_properties(skype_data)

    if not thread_id and isinstance(props.get("cid"), str) and props["cid"].strip():
        thread_id = canonical_conversation_id(urllib.parse.unquote(props["cid"].strip()))

    if props.get("mid") is not None:
        try:
            mid_int = int(props["mid"])
            if mid_int > 0:
                root_message_id = mid_int
        except (TypeError, ValueError):
            pass

    if not thread_id and join_url:
        thread_id = _extract_thread_id_from_url(join_url)

    return thread_id, join_url, root_message_id


class TeamsMeetingLinker:
    """Dual-source exact-match linker between ``sync_store.db::calendar_event`` and Teams threads."""

    def __init__(
        self,
        repo: TeamsRepository,
        *,
        sync_store_db_path: Optional[str] = None,
    ) -> None:
        self.repo = repo
        if sync_store_db_path:
            self.sync_store_db_path = os.path.abspath(sync_store_db_path)
        else:
            self.sync_store_db_path = os.path.join(
                os.path.dirname(os.path.abspath(repo.db.db_path)),
                "sync_store.db",
            )

    def _connect_sync_store_ro(self) -> Optional[sqlite3.Connection]:
        """Open ``sync_store.db`` strictly read-only (`?mode=ro`) so calendar_event is never mutated."""
        if not self.sync_store_db_path or not os.path.exists(self.sync_store_db_path):
            return None
        quoted = urllib.parse.quote(self.sync_store_db_path)
        conn = sqlite3.connect(f"file:{quoted}?mode=ro", uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
        has_table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='calendar_event'"
        ).fetchone()
        if has_table is None:
            conn.close()
            return None
        return conn

    def has_calendar_store(self) -> bool:
        """Return True when sibling ``sync_store.db`` exists with a ``calendar_event`` table."""
        conn = self._connect_sync_store_ro()
        if conn is None:
            return False
        conn.close()
        return True

    def get_links_by_event(self, ical_uid: str) -> list[dict[str, Any]]:
        return self.repo.get_links_by_event(ical_uid)

    def get_links_for_thread(self, thread_id: str) -> list[dict[str, Any]]:
        return self.repo.get_links_for_thread(thread_id)

    def link_manual(
        self,
        ical_uid: str,
        thread_id: str,
        root_message_id: Optional[int] = None,
        join_url: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        return self.repo.upsert_meeting_link(
            ical_uid=ical_uid,
            thread_id=thread_id,
            link_source="manual",
            root_message_id=root_message_id,
            join_url=join_url,
            access_status="ok",
            now_ms=now_ms,
        )

    def unlink(self, ical_uid: str, thread_id: str) -> bool:
        return self.repo.delete_meeting_link(ical_uid, thread_id)

    def mark_external_forbidden(
        self,
        thread_id: str,
        *,
        ical_uid: Optional[str] = None,
    ) -> int:
        return self.repo.update_meeting_link_access(
            thread_id,
            "external_forbidden",
            ical_uid=ical_uid,
        )

    def sync_ics_links(self, *, now_ms: Optional[int] = None) -> dict[str, Any]:
        """Tier 1: scan ``calendar_event.ics_raw`` read-only and link via RFC 5545 Teams X-properties."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        conn = self._connect_sync_store_ro()
        if conn is None:
            return {"scanned": 0, "linked": 0, "links": []}
        try:
            cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(calendar_event)").fetchall()
            }
            summary_sel = "summary" if "summary" in cols else "NULL AS summary"
            rows = conn.execute(
                f"""
                SELECT ical_uid, {summary_sel}, ics_raw
                  FROM calendar_event
                 WHERE deleted_at IS NULL
                   AND ics_raw IS NOT NULL
                   AND ics_raw != ''
                 ORDER BY updated_at DESC
                """
            ).fetchall()
        finally:
            conn.close()

        scanned = len(rows)
        seen_pairs: set[tuple[str, str]] = set()
        links: list[dict[str, Any]] = []

        for row in rows:
            uid = str(row["ical_uid"] or "").strip()
            if not uid:
                continue
            extracted = extract_teams_link_from_ics(row["ics_raw"])
            if not extracted:
                continue
            pair = (uid.lower(), extracted["thread_id"])
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)
            link = self.repo.upsert_meeting_link(
                ical_uid=uid,
                thread_id=extracted["thread_id"],
                root_message_id=extracted["root_message_id"],
                join_url=extracted["join_url"],
                link_source="ics_xprop",
                now_ms=ts,
            )
            cal_summary = str(row["summary"] or "").strip()
            if cal_summary:
                self.repo.backfill_conversation_title(
                    extracted["thread_id"],
                    cal_summary,
                    chat_type="meeting",
                    now_ms=ts,
                )
            links.append(link)

        return {"scanned": scanned, "linked": len(links), "links": links}

    async def sync_calendar_view_links(
        self,
        bridge: TeamsBridgeClient,
        *,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        limit: Optional[int] = None,
        priority: str = "p1",
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Tier 2: fetch bridge ``calendarView`` and match strictly via case-insensitive ID.

        M0 Verified S4: Teams ``calendarView`` returns ``iCalUid = null``, whereas
        ``LOWER(cleanGlobalObjectId) == LOWER(calendar_event.ical_uid)`` matches cleanly.
        """
        ts = _now_ms() if now_ms is None else int(now_ms)
        resp = await bridge.get_calendar_meetings(
            start_date=start_date,
            end_date=end_date,
            limit=limit,
            priority=priority,
        )
        raw_meetings = resp.get("meetings") if isinstance(resp, dict) else None
        if not isinstance(raw_meetings, list):
            raw_meetings = resp.get("value") if isinstance(resp, dict) and isinstance(resp.get("value"), list) else []

        conn = self._connect_sync_store_ro()
        if conn is None:
            return {"fetched": len(raw_meetings), "matched": 0, "links": []}
        try:
            cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(calendar_event)").fetchall()
            }
            summary_sel = "summary" if "summary" in cols else "NULL AS summary"
            uid_rows = conn.execute(
                f"SELECT DISTINCT ical_uid, {summary_sel} FROM calendar_event WHERE deleted_at IS NULL"
            ).fetchall()
        finally:
            conn.close()

        uid_by_lower: dict[str, str] = {}
        summary_by_lower: dict[str, str] = {}
        for row in uid_rows:
            uid = str(row["ical_uid"] or "").strip()
            if uid and uid.lower() not in uid_by_lower:
                uid_by_lower[uid.lower()] = uid
                cal_sum = str(row["summary"] or "").strip()
                if cal_sum:
                    summary_by_lower[uid.lower()] = cal_sum

        seen_pairs: set[tuple[str, str]] = set()
        links: list[dict[str, Any]] = []

        for item in raw_meetings:
            if not isinstance(item, dict):
                continue
            goid = str(item.get("cleanGlobalObjectId") or "").strip().lower()
            cal_uid = str(item.get("iCalUid") or "").strip().lower()
            matched_uid = uid_by_lower.get(goid) or (uid_by_lower.get(cal_uid) if cal_uid else None)
            if not matched_uid:
                continue

            thread_id, join_url, root_message_id = _extract_meeting_thread_and_url(item)
            if not thread_id:
                continue

            pair = (matched_uid.lower(), thread_id)
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)

            link = self.repo.upsert_meeting_link(
                ical_uid=matched_uid,
                thread_id=thread_id,
                root_message_id=root_message_id,
                join_url=join_url,
                link_source="teams_goid",
                now_ms=ts,
            )
            cal_summary = summary_by_lower.get(matched_uid.lower()) or str(item.get("subject") or "").strip()
            if cal_summary:
                self.repo.backfill_conversation_title(
                    thread_id,
                    cal_summary,
                    chat_type="meeting",
                    now_ms=ts,
                )
            links.append(link)

        return {"fetched": len(raw_meetings), "matched": len(links), "links": links}

    async def sync_all_links(
        self,
        bridge: Optional[TeamsBridgeClient] = None,
        *,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        limit: Optional[int] = None,
        priority: str = "p1",
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Run Tier 1 (`ics_xprop`) and optionally Tier 2 (`teams_goid`) linking."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        ics_res = self.sync_ics_links(now_ms=ts)
        view_res: dict[str, Any] = {"fetched": 0, "matched": 0, "links": []}
        if bridge is not None:
            try:
                view_res = await self.sync_calendar_view_links(
                    bridge,
                    start_date=start_date,
                    end_date=end_date,
                    limit=limit,
                    priority=priority,
                    now_ms=ts,
                )
            except Exception as exc:  # noqa: BLE001 — keep ICS links even if bridge view fails
                logger.warning(f"[teams-meetings] calendarView link sync failed: {exc}")
                view_res["error"] = str(exc)
        return {"ics": ics_res, "calendar_view": view_res}

    def get_meeting_context_for_conversation(self, conversation_id: str) -> dict[str, Any]:
        """Return linked calendar event metadata + transcript counts for a meeting conversation."""
        thread_id = canonical_conversation_id(conversation_id)
        links = self.repo.get_links_for_thread(thread_id)

        conn_teams = self.repo.db.connect()
        try:
            tr_rows = conn_teams.execute(
                """
                SELECT id
                  FROM teams_transcript
                 WHERE thread_id = ?
                 ORDER BY recording_start_ms DESC, id DESC
                """,
                (thread_id,),
            ).fetchall()
        finally:
            conn_teams.close()

        transcripts_count = len(tr_rows)
        latest_transcript_id = int(tr_rows[0]["id"]) if tr_rows else None

        linked_event: Optional[dict[str, Any]] = None
        if links:
            primary_uid = str(links[0].get("ical_uid") or "").strip()
            if primary_uid:
                cal_row: Optional[sqlite3.Row] = None
                conn_cal = self._connect_sync_store_ro()
                if conn_cal is not None:
                    try:
                        cols = {
                            str(r["name"])
                            for r in conn_cal.execute("PRAGMA table_info(calendar_event)").fetchall()
                        }
                        sel_id = "id" if "id" in cols else "NULL AS id"
                        sel_sum = "summary" if "summary" in cols else "NULL AS summary"
                        sel_start = "dtstart_utc" if "dtstart_utc" in cols else "NULL AS dtstart_utc"
                        sel_end = "dtend_utc" if "dtend_utc" in cols else "NULL AS dtend_utc"
                        sel_org = "organizer" if "organizer" in cols else "NULL AS organizer"
                        order_parts: list[str] = []
                        if "recurrence_id" in cols:
                            order_parts.append("(recurrence_id IS NOT NULL) ASC")
                        if "updated_at" in cols:
                            order_parts.append("updated_at DESC")
                        order_sql = (
                            f"ORDER BY {', '.join(order_parts)}" if order_parts else ""
                        )
                        del_sql = "AND deleted_at IS NULL" if "deleted_at" in cols else ""
                        cal_row = conn_cal.execute(
                            f"""
                            SELECT {sel_id}, ical_uid, {sel_sum}, {sel_start}, {sel_end}, {sel_org}
                              FROM calendar_event
                             WHERE LOWER(ical_uid) = LOWER(?)
                               {del_sql}
                             {order_sql}
                             LIMIT 1
                            """,
                            (primary_uid,),
                        ).fetchone()
                    finally:
                        conn_cal.close()

                if cal_row is not None:
                    linked_event = {
                        "eventId": int(cal_row["id"]) if cal_row["id"] is not None else None,
                        "icalUid": str(cal_row["ical_uid"] or primary_uid),
                        "summary": str(cal_row["summary"]) if cal_row["summary"] is not None else None,
                        "dtstart": _utc_ts_to_iso(cal_row["dtstart_utc"]),
                        "dtend": _utc_ts_to_iso(cal_row["dtend_utc"]),
                        "organizer": str(cal_row["organizer"]) if cal_row["organizer"] else None,
                    }
                else:
                    linked_event = {
                        "eventId": None,
                        "icalUid": primary_uid,
                        "summary": None,
                        "dtstart": None,
                        "dtend": None,
                        "organizer": None,
                    }

        return {
            "linkedEvent": linked_event,
            "transcriptsCount": transcripts_count,
            "latestTranscriptId": latest_transcript_id,
        }
