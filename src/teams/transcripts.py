"""Structured meeting transcript ingestion, Library projection, and Matter proposals (M4).

- Parses full .NET ``TimeSpan`` ``[d.]HH:MM:SS[.fffffff]`` 7-digit fractional ticks via
  ``parse_transcript_offset_ms`` (M0 S4) into exact integer ms offsets.
- Idempotently projects transcripts into ``library.db`` under ``my-docs/teams-transcripts/``
  with ``source='chat'`` and ``source_ref=f'msteams:transcript:{transcript_id}'``.
- Generates idempotent pending ``matter_update`` proposals for open matters linked to the
  meeting (``mailagent`` ``event:<ical_uid>`` or ``msteams`` ``thread:<thread_id>``).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime, timezone
from typing import Any, Mapping, Optional, Sequence

from loguru import logger

from src.matters.events import UPDATE_PROPOSED
from src.matters.models import (
    MatterActorKind,
    MatterChangeKind,
    MatterProgressKind,
    MatterUpdateReviewStatus,
)
from src.matters.repository import MatterRepository
from src.matters.resource_identity import EMAIL_PROVIDER, TEAMS_PROVIDER
from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.normalizer import (
    canonical_conversation_id,
    parse_timestamp_ms,
    parse_transcript_offset_ms,
)
from src.teams.repository import TeamsRepository

_LIBRARY_FOLDER_REL = "my-docs/teams-transcripts"
_TRANSCRIPT_SOURCE_REF_PREFIX = "msteams:transcript:"
_VTT_SHORT_OFFSET_RE = re.compile(r"^(\d{1,2}):(\d{2})(?:\.(\d{1,7}))?$")
_INVALID_FILENAME_CHARS_RE = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')


def _now_ms() -> int:
    return int(time.time() * 1000)


def parse_any_transcript_offset_ms(offset: Any) -> int:
    """Parse ``.fffffff`` TimeSpan, ``MM:SS[.fff]`` VTT offset, or integer ms."""
    if isinstance(offset, (int, float)) and not isinstance(offset, bool):
        return max(0, int(offset))
    text = str(offset or "").strip()
    if not text:
        return 0
    try:
        return parse_transcript_offset_ms(text)
    except ValueError:
        m = _VTT_SHORT_OFFSET_RE.match(text)
        if not m:
            raise
        minutes = int(m.group(1))
        seconds = int(m.group(2))
        frac = m.group(3) or ""
        ms_frac = round(float("0." + frac) * 1000) if frac else 0
        return (minutes * 60 + seconds) * 1000 + ms_frac


def _format_offset_label(ms: int) -> str:
    total_sec = max(0, int(ms) // 1000)
    hours, rem = divmod(total_sec, 3600)
    minutes, seconds = divmod(rem, 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{seconds:02d}"
    return f"{minutes:02d}:{seconds:02d}"


def _safe_filename_slug(text: Optional[str], fallback: str = "meeting") -> str:
    cleaned = _INVALID_FILENAME_CHARS_RE.sub("-", str(text or "")).strip(" .-")
    cleaned = re.sub(r"\s+", "-", cleaned)
    cleaned = re.sub(r"-{2,}", "-", cleaned)
    return (cleaned[:80].strip("-") or fallback)


def _format_iso_utc(ms: Optional[int]) -> str:
    if not ms:
        return "unknown"
    return datetime.fromtimestamp(int(ms) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


_RAW_TEAMS_ID_RE = re.compile(r"^(?:8:|19:|28:|48:)", re.IGNORECASE)
_MS_URL_RE = re.compile(r"(?:sharepoint(?:-df|-mil)?\.com|asyncgw\.teams\.microsoft\.com|asm\.skype\.com)", re.IGNORECASE)


def _clean_transcript_label(value: Any, *, fallback: str = "") -> str:
    s = str(value or "").strip()
    if not s:
        return fallback
    if _RAW_TEAMS_ID_RE.match(s) or _MS_URL_RE.search(s):
        return fallback
    return s


def render_transcript_markdown(detail: Mapping[str, Any]) -> str:
    """Render deterministic Markdown for ``library.db`` projection (never leaks raw URLs or 19:/8: IDs)."""
    transcript_id = int(detail["id"])
    title = _clean_transcript_label(detail.get("meeting_title"), fallback="Teams Meeting Transcript")
    rec_start = detail.get("recording_start_ms")
    rec_end = detail.get("recording_end_ms")
    speakers = [
        cleaned
        for s in (detail.get("speakers") or [])
        if (cleaned := _clean_transcript_label(s, fallback=""))
    ]
    lines = [
        f"# {title}",
        "",
        f"- **Transcript ID**: {transcript_id}",
        f"- **Meeting**: {title}",
        f"- **Reference**: `{_TRANSCRIPT_SOURCE_REF_PREFIX}{transcript_id}`",
        f"- **Source**: `{detail['source']}`",
        f"- **Recorded Start**: {_format_iso_utc(rec_start)}",
    ]
    if rec_end:
        lines.append(f"- **Recorded End**: {_format_iso_utc(rec_end)}")
    if speakers:
        lines.append(f"- **Speakers**: {', '.join(speakers)}")
    lines.extend(["", "## Transcript", ""])

    for entry in detail.get("entries") or []:
        ts_label = _format_offset_label(int(entry.get("start_offset_ms") or 0))
        speaker = _clean_transcript_label(entry.get("speaker_name"), fallback="Speaker")
        body = str(entry.get("text") or "").strip()
        if not body:
            continue
        lines.append(f"- **[{ts_label}] {speaker}**: {body}")

    lines.append("")
    return "\n".join(lines)


class TeamsTranscriptService:
    """Ingests structured Teams meeting transcripts, projects to Library, and notifies Matters."""

    def __init__(
        self,
        repo: TeamsRepository,
        *,
        library_service: Optional[Any] = None,
        matter_repository: Optional[MatterRepository] = None,
        bridge: Optional[TeamsBridgeClient] = None,
        sync_store_db_path: Optional[str] = None,
    ) -> None:
        self.repo = repo
        self.library_service = library_service
        self.bridge = bridge
        if matter_repository is not None:
            self.matter_repository = matter_repository
        else:
            candidate_sync_db = sync_store_db_path or os.path.join(
                os.path.dirname(os.path.abspath(repo.db.db_path)),
                "sync_store.db",
            )
            self.matter_repository = (
                MatterRepository(candidate_sync_db)
                if os.path.exists(candidate_sync_db)
                else None
            )

    @staticmethod
    def transcript_source_ref(transcript_id: int) -> str:
        return f"{_TRANSCRIPT_SOURCE_REF_PREFIX}{int(transcript_id)}"

    def _lookup_library_files(self, transcript_ids: Sequence[int]) -> dict[int, int]:
        if self.library_service is None or not transcript_ids:
            return {}
        refs = [self.transcript_source_ref(tid) for tid in transcript_ids]
        marks = ",".join("?" for _ in refs)
        conn = self.library_service.db.connect()
        try:
            rows = conn.execute(
                f"""
                SELECT id, source_ref
                  FROM library_file
                 WHERE source = 'chat'
                   AND status = 'present'
                   AND source_ref IN ({marks})
                 ORDER BY id DESC
                """,
                refs,
            ).fetchall()
        finally:
            conn.close()
        out: dict[int, int] = {}
        for row in rows:
            sref = str(row["source_ref"] or "")
            if sref.startswith(_TRANSCRIPT_SOURCE_REF_PREFIX):
                try:
                    tid = int(sref[len(_TRANSCRIPT_SOURCE_REF_PREFIX) :])
                    out.setdefault(tid, int(row["id"]))
                except ValueError:
                    continue
        return out

    def get_library_file_id(self, transcript_id: int) -> Optional[int]:
        return self._lookup_library_files([transcript_id]).get(int(transcript_id))

    def list_transcripts_for_thread(
        self,
        thread_id: str,
        account_id: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        items = self.repo.list_transcripts_for_thread(thread_id, account_id=account_id)
        lib_map = self._lookup_library_files([int(it["id"]) for it in items])
        for it in items:
            it["library_file_id"] = lib_map.get(int(it["id"]))
        return items

    def get_transcript_detail(self, transcript_id: int) -> Optional[dict[str, Any]]:
        detail = self.repo.get_transcript_detail(transcript_id)
        if detail is None:
            return None
        detail["library_file_id"] = self.get_library_file_id(int(detail["id"]))
        return detail

    def project_to_library(self, transcript_id: int) -> Optional[dict[str, Any]]:
        """Idempotently project transcript Markdown into ``library.db`` under ``my-docs/teams-transcripts/``."""
        if self.library_service is None:
            return None
        detail = self.repo.get_transcript_detail(transcript_id)
        if detail is None:
            return None

        source_ref = self.transcript_source_ref(transcript_id)
        markdown_text = render_transcript_markdown(detail)
        markdown_bytes = markdown_text.encode("utf-8")
        new_hash = hashlib.sha256(markdown_bytes).hexdigest()

        conn = self.library_service.db.connect()
        try:
            existing = conn.execute(
                """
                SELECT id, content_hash, status, rel_path
                  FROM library_file
                 WHERE source = 'chat'
                   AND source_ref = ?
                   AND status != 'trashed'
                 ORDER BY id DESC
                 LIMIT 1
                """,
                (source_ref,),
            ).fetchone()
            existing_row = dict(existing) if existing else None
        finally:
            conn.close()

        if existing_row is not None and existing_row["status"] == "present":
            file_id = int(existing_row["id"])
            if existing_row.get("content_hash") == new_hash:
                return {"id": file_id, "rel_path": existing_row.get("rel_path")}
            return self.library_service.write_file(
                file_id,
                markdown_text,
                expected_hash=existing_row.get("content_hash"),
                change_note="Update Teams meeting transcript projection",
            )

        rec_ms = int(detail.get("recording_start_ms") or _now_ms())
        date_prefix = datetime.fromtimestamp(rec_ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
        slug = _safe_filename_slug(detail.get("meeting_title"), fallback="teams-meeting")
        target_path = f"{_LIBRARY_FOLDER_REL}/{date_prefix}-{slug}-{int(transcript_id)}.md"

        return self.library_service.create_file(
            target_path,
            markdown_bytes,
            source="chat",
            source_ref=source_ref,
            change_note="Project Teams meeting transcript",
            on_conflict="rename",
        )

    def _find_linked_open_matters(
        self,
        conn: Any,
        *,
        thread_id: str,
        ical_uids: Sequence[str],
    ) -> list[dict[str, Any]]:
        """Find open matters with confirmed calendar-event or Teams-thread links."""
        clauses: list[str] = []
        params: list[Any] = []

        if ical_uids:
            event_keys = [f"event:{uid.strip().lower()}" for uid in ical_uids if uid and uid.strip()]
            if event_keys:
                marks = ",".join("?" for _ in event_keys)
                clauses.append(
                    f"(r.provider = ? AND r.kind = 'event' AND LOWER(r.external_key) IN ({marks}))"
                )
                params.append(EMAIL_PROVIDER)
                params.extend(event_keys)

        clauses.append(
            "(r.provider = ? AND (r.external_key = ? OR r.external_key LIKE ? OR r.external_key LIKE ?))"
        )
        params.append(TEAMS_PROVIDER)
        params.append(f"conv:{thread_id}")
        params.append(f"thread:{thread_id}/%")
        params.append(f"msg:{thread_id}/%")

        sql = f"""
            SELECT DISTINCT m.id, m.public_id, m.title, m.version
              FROM matter m
              JOIN matter_resource mr ON mr.matter_id = m.id
              JOIN resource r ON r.id = mr.resource_id
             WHERE m.deleted_at IS NULL
               AND m.archived_at IS NULL
               AND m.status NOT IN ('done', 'canceled')
               AND mr.deleted_at IS NULL
               AND (mr.confirmed_at IS NOT NULL OR mr.added_by_kind = 'user')
               AND ({' OR '.join(clauses)})
        """
        return [dict(r) for r in conn.execute(sql, params).fetchall()]

    def propose_matter_updates_for_transcript(
        self,
        transcript_id: int,
        *,
        library_file_id: Optional[int] = None,
        now_ms: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        """Create idempotent pending ``matter_update`` proposals for open linked matters."""
        if self.matter_repository is None:
            return []
        detail = self.repo.get_transcript_detail(transcript_id)
        if detail is None:
            return []

        thread_id = str(detail["thread_id"])
        links = self.repo.get_links_for_thread(thread_id)
        ical_uids = [str(link["ical_uid"]) for link in links if link.get("ical_uid")]
        ts = _now_ms() if now_ms is None else int(now_ms)
        lib_id = library_file_id if library_file_id is not None else self.get_library_file_id(transcript_id)

        speakers = [
            cleaned
            for s in (detail.get("speakers") or [])
            if (cleaned := _clean_transcript_label(s, fallback=""))
        ]
        meeting_title = _clean_transcript_label(detail.get("meeting_title"), fallback="Teams 会议")
        summary = (
            f"会议《{meeting_title}》已同步纪要/转录（{int(detail.get('entry_count') or 0)} 条发言"
            + (f"，参会人：{', '.join(speakers[:5])}" if speakers else "")
            + "）。"
        )
        progress_refs: list[dict[str, Any]] = []
        if lib_id is not None:
            progress_refs.append(
                {
                    "type": "resource",
                    "provider": EMAIL_PROVIDER,
                    "kind": "file",
                    "external_key": f"library:{int(lib_id)}",
                    "title": f"{meeting_title} (Transcript)",
                }
            )

        change_entry = {
            "id": f"msteams-transcript-progress-{int(transcript_id)}",
            "kind": MatterChangeKind.PROGRESS.value,
            "progress": {
                "kind": MatterProgressKind.PROGRESS.value,
                "title": f"同步会议纪要：{meeting_title}",
                "detail": summary,
                "happened_at": int(detail["recording_start_ms"]),
                "refs": progress_refs,
            },
            "sources": [],
        }

        created: list[dict[str, Any]] = []
        with self.matter_repository.transaction() as conn:
            has_matter_tables = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='matter_update'"
            ).fetchone()
            if has_matter_tables is None:
                return []

            matters = self._find_linked_open_matters(conn, thread_id=thread_id, ical_uids=ical_uids)
            for matter in matters:
                matter_id = int(matter["id"])
                dedupe_key = f"msteams:transcript_proposal:{matter_id}:{int(transcript_id)}"
                already = conn.execute(
                    "SELECT id FROM matter_event WHERE dedupe_key = ? LIMIT 1",
                    (dedupe_key,),
                ).fetchone()
                if already is not None:
                    continue

                from_row = conn.execute(
                    "SELECT to_event_id FROM matter_update WHERE matter_id=? "
                    "AND review_status='accepted' "
                    "ORDER BY COALESCE(accepted_at, created_at) DESC, id DESC LIMIT 1",
                    (matter_id,),
                ).fetchone()
                to_row = conn.execute(
                    "SELECT id FROM matter_event WHERE matter_id=? ORDER BY id DESC LIMIT 1",
                    (matter_id,),
                ).fetchone()
                from_event_id = from_row["to_event_id"] if from_row else None
                to_event_id = int(to_row["id"]) if to_row else None

                changes = [change_entry]
                raw_payload = {
                    "summary": summary,
                    "changes": changes,
                    "transcript_id": int(transcript_id),
                    "thread_id": thread_id,
                }
                update_id = self.matter_repository.insert_update(
                    conn,
                    {
                        "matter_id": matter_id,
                        "review_status": MatterUpdateReviewStatus.PENDING.value,
                        "summary": summary,
                        "from_event_id": from_event_id,
                        "to_event_id": to_event_id,
                        "anchored_matter_version": int(matter["version"]),
                        "original_proposal_json": json.dumps(raw_payload, ensure_ascii=False),
                        "changes_json": json.dumps(changes, ensure_ascii=False),
                        "citations_json": json.dumps(progress_refs, ensure_ascii=False),
                        "confidence": None,
                        "agent_run_id": None,
                        "created_by_kind": MatterActorKind.SYSTEM.value,
                        "created_by_id": "teams_transcript",
                        "created_at": ts,
                    },
                )
                self.matter_repository.insert_event(
                    conn,
                    {
                        "matter_id": matter_id,
                        "kind": UPDATE_PROPOSED,
                        "happened_at": ts,
                        "actor_kind": MatterActorKind.SYSTEM.value,
                        "actor_id": "teams_transcript",
                        "source": "teams_transcript",
                        "update_id": update_id,
                        "dedupe_key": dedupe_key,
                        "payload_json": json.dumps(
                            {
                                "update_id": update_id,
                                "transcript_id": int(transcript_id),
                                "thread_id": thread_id,
                            },
                            ensure_ascii=False,
                        ),
                        "created_at": ts,
                    },
                )
                created.append(
                    {
                        "update_id": update_id,
                        "matter_id": matter_id,
                        "matter_public_id": str(matter["public_id"]),
                        "transcript_id": int(transcript_id),
                        "review_status": MatterUpdateReviewStatus.PENDING.value,
                    }
                )
        return created

    def ingest_transcript_payload(
        self,
        account_id: str,
        thread_id: str,
        payload: Mapping[str, Any],
        *,
        project_library: bool = True,
        propose_matter_update: bool = True,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Parse raw bridge transcript payload (including `.fffffff` offsets) and persist."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        tid = canonical_conversation_id(thread_id)
        if not account_id or not tid:
            raise ValueError("account_id and thread_id are required")

        source = str(payload.get("source") or "working_set_files").strip()
        raw_start = payload.get("recordingStartTime") or payload.get("recordingStartDateTime")
        raw_end = payload.get("recordingEndTime") or payload.get("recordingEndDateTime")

        rec_end_ms = parse_timestamp_ms(raw_end)
        rec_start_ms = parse_timestamp_ms(raw_start)
        if rec_start_ms is None:
            rec_start_ms = rec_end_ms if rec_end_ms is not None else ts

        raw_entries = payload.get("entries") or []
        norm_entries: list[dict[str, Any]] = []
        for idx, raw_entry in enumerate(raw_entries):
            if not isinstance(raw_entry, Mapping):
                continue
            start_raw = (
                raw_entry.get("startOffsetMs")
                if raw_entry.get("startOffsetMs") is not None
                else raw_entry.get("startOffset")
                or raw_entry.get("start_offset")
                or raw_entry.get("start_offset_ms")
            )
            end_raw = (
                raw_entry.get("endOffsetMs")
                if raw_entry.get("endOffsetMs") is not None
                else raw_entry.get("endOffset")
                or raw_entry.get("end_offset")
                or raw_entry.get("end_offset_ms")
            )
            start_offset_ms = parse_any_transcript_offset_ms(start_raw)
            end_offset_ms = (
                parse_any_transcript_offset_ms(end_raw) if end_raw is not None else start_offset_ms
            )
            speaker_name = str(
                raw_entry.get("speakerDisplayName")
                or raw_entry.get("speakerName")
                or raw_entry.get("speaker_name")
                or ""
            ).strip()
            text = str(raw_entry.get("text") or "").strip()
            if not text:
                continue
            norm_entries.append(
                {
                    "ordinal": idx,
                    "start_offset_ms": start_offset_ms,
                    "end_offset_ms": max(start_offset_ms, end_offset_ms),
                    "speaker_name": speaker_name,
                    "text": text,
                }
            )

        raw_speakers = payload.get("speakers")
        speakers = (
            [str(s).strip() for s in raw_speakers if str(s).strip()]
            if isinstance(raw_speakers, Sequence) and not isinstance(raw_speakers, (str, bytes))
            else None
        )

        transcript = self.repo.upsert_transcript(
            account_id=account_id,
            thread_id=tid,
            recording_start_ms=rec_start_ms,
            recording_end_ms=rec_end_ms,
            meeting_title=payload.get("meetingTitle"),
            source=source,
            drive_id=payload.get("driveId"),
            meeting_call_id=payload.get("meetingCallId"),
            document_link=payload.get("documentLink"),
            entries=norm_entries,
            speakers=speakers,
            now_ms=ts,
        )
        transcript_id = int(transcript["id"])

        library_file_id: Optional[int] = None
        if project_library and self.library_service is not None:
            try:
                lib_file = self.project_to_library(transcript_id)
                if lib_file and lib_file.get("id") is not None:
                    library_file_id = int(lib_file["id"])
            except Exception as exc:  # noqa: BLE001 — Library failure must not fail transcript persistence
                logger.warning(
                    f"[teams-transcript] library projection failed transcript={transcript_id}: {exc}"
                )
        if library_file_id is None:
            library_file_id = self.get_library_file_id(transcript_id)
        transcript["library_file_id"] = library_file_id

        proposals: list[dict[str, Any]] = []
        if propose_matter_update and self.matter_repository is not None:
            try:
                proposals = self.propose_matter_updates_for_transcript(
                    transcript_id,
                    library_file_id=library_file_id,
                    now_ms=ts,
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    f"[teams-transcript] matter proposal failed transcript={transcript_id}: {exc}"
                )
        transcript["matter_proposals"] = proposals
        return transcript

    async def sync_thread_transcripts(
        self,
        thread_id: str,
        account_id: Optional[str] = None,
        bridge: Optional[TeamsBridgeClient] = None,
        *,
        meeting_date: Optional[str] = None,
        priority: str = "p0",
        project_library: bool = True,
        propose_matter_update: bool = True,
        skip_if_forbidden: bool = False,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Fetch transcript for ``thread_id`` from bridge, persist, and project to Library."""
        tid = canonical_conversation_id(thread_id)
        if not tid:
            raise ValueError("thread_id is required")

        acct = account_id
        if not acct:
            primary = self.repo.get_primary_account()
            acct = str(primary["account_id"]) if primary else ""
        if not acct:
            raise ValueError("account_id is required when no primary Teams account exists")

        if skip_if_forbidden:
            links = self.repo.get_links_for_thread(tid)
            if any(link.get("access_status") == "external_forbidden" for link in links):
                return {
                    "status": "external_forbidden",
                    "thread_id": tid,
                    "transcript": None,
                    "transcripts": self.list_transcripts_for_thread(tid, account_id=acct),
                }

        active_bridge = bridge or self.bridge
        if active_bridge is None:
            raise ValueError("TeamsBridgeClient instance is required")

        ts = _now_ms() if now_ms is None else int(now_ms)
        try:
            payload = await active_bridge.get_transcript(
                tid,
                meeting_date=meeting_date,
                priority=priority,
            )
        except TeamsBridgeError as exc:
            if exc.code == "FORBIDDEN":
                self.repo.update_meeting_link_access(tid, "external_forbidden")
            raise

        transcript = self.ingest_transcript_payload(
            acct,
            tid,
            payload,
            project_library=project_library,
            propose_matter_update=propose_matter_update,
            now_ms=ts,
        )
        return {
            "status": "ok",
            "thread_id": tid,
            "transcript": transcript,
            "transcripts": self.list_transcripts_for_thread(tid, account_id=acct),
        }
