"""Automatic & on-demand Teams attachment archiving to Library and provenance lookup (M6 D-M6-2)."""

from __future__ import annotations

import json
import mimetypes
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence
import shutil

from loguru import logger

from src.library.constants import TRASH_SLUG, UPLOAD_MAX_BYTES
from src.library.service import LibraryError
from src.repository.attachment_store import AttachmentStore
from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.public_sanitize import clean_teams_public_label
from src.teams.repository import TeamsRepository

_LIBRARY_FILES_ROOT = "my-docs/teams-files"
_ATT_SOURCE_REF_PREFIX = "msteams:attachment:"
_TRANSCRIPT_SOURCE_REF_PREFIX = "msteams:transcript:"
_SKIP_STATE_PREFIX = "library.att_skip."

_RAW_ID_RE = re.compile(r"^(?:8:|19:|28:|48:)", re.IGNORECASE)
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
_ATT_REF_RE = re.compile(r"^msteams:attachment:(\d+)$")
_TRANSCRIPT_REF_RE = re.compile(r"^msteams:transcript:(\d+)$")

_TERMINAL_BRIDGE_CODES = frozenset(
    ("FORBIDDEN", "NOT_FOUND", "HOST_NOT_ALLOWED", "INVALID_INPUT")
)
_ABORT_CYCLE_BRIDGE_CODES = frozenset(
    ("AUTH_REQUIRED", "AUTH_EXPIRED", "REAUTH_REQUIRED", "THROTTLED", "CIRCUIT_OPEN", "SYNC_PAUSED")
)

_CHAT_TYPE_FALLBACK_TITLES: dict[str, str] = {
    "oneOnOne": "Teams 私聊",
    "group": "Teams 群聊",
    "meeting": "Teams 会议",
    "channel": "Teams 频道",
    "notes": "Teams 笔记",
}


def _clean_human_title(candidates: Sequence[Optional[str]], chat_type: str) -> str:
    """Return the first non-empty candidate that is not a raw MRI, thread ID, or UUID."""
    for raw in candidates:
        s = clean_teams_public_label(raw, fallback="")
        if not s:
            continue
        if _RAW_ID_RE.match(s) or _UUID_RE.match(s):
            continue
        return s
    return _CHAT_TYPE_FALLBACK_TITLES.get(chat_type, "Teams 会话")


def _parse_json_dict(raw: Optional[str]) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (ValueError, TypeError):
        return {}


def _sanitize_attachment_filename(
    raw_name: Optional[str],
    *,
    att_id: int,
    remote_ref: Mapping[str, Any],
    mime: Optional[str],
    content_type: Optional[str],
) -> str:
    candidate = (
        str(raw_name or "").strip()
        or str(remote_ref.get("fileName") or remote_ref.get("title") or remote_ref.get("name") or "").strip()
    )
    cleaned = AttachmentStore.sanitize_filename(candidate) if candidate else ""
    cleaned = cleaned.lstrip(".")
    if not cleaned or cleaned == "unnamed":
        cleaned = f"teams-attachment-{int(att_id)}"

    if not Path(cleaned).suffix:
        ext = ""
        file_type = str(remote_ref.get("fileType") or "").strip().lstrip(".")
        if file_type and re.fullmatch(r"[A-Za-z0-9]{1,10}", file_type):
            ext = f".{file_type.lower()}"
        if not ext:
            for m in (mime, content_type):
                if not m:
                    continue
                mime_clean = str(m).split(";", 1)[0].strip().lower()
                if "/" in mime_clean:
                    guessed = mimetypes.guess_extension(mime_clean) or ""
                    if guessed == ".jpe":
                        guessed = ".jpg"
                    if guessed:
                        ext = guessed
                        break
        if ext:
            cleaned = AttachmentStore.sanitize_filename(f"{cleaned}{ext}")
    return cleaned


def _extract_download_target(row: Mapping[str, Any]) -> dict[str, Optional[str]]:
    ref = _parse_json_dict(row.get("remote_ref_json"))
    sp_ids = ref.get("sharepointIds") if isinstance(ref.get("sharepointIds"), dict) else {}

    share_url: Optional[str] = None
    for key in ("objectUrl", "fileUrl"):
        val = ref.get(key)
        if isinstance(val, str) and val.strip().lower().startswith("https://"):
            share_url = val.strip()
            break

    site_id = str(ref.get("siteId") or sp_ids.get("siteId") or "").strip() or None
    drive_id = str(ref.get("driveId") or sp_ids.get("driveId") or "").strip() or None
    item_id = (
        str(ref.get("itemId") or ref.get("itemid") or ref.get("id") or "").strip() or None
    )

    media_url: Optional[str] = None
    raw_media_url = ref.get("url")
    if isinstance(raw_media_url, str) and raw_media_url.strip().lower().startswith("https://"):
        media_url = raw_media_url.strip()

    auth_mode = str(ref.get("authMode") or "skypetoken").strip() or "skypetoken"

    return {
        "share_url": share_url,
        "site_id": site_id,
        "drive_id": drive_id,
        "item_id": item_id,
        "media_url": media_url,
        "auth_mode": auth_mode,
    }


class TeamsAttachmentLibraryService:
    """Archives Teams file attachments to ``library.db`` and resolves provenance."""

    def __init__(
        self,
        repo: TeamsRepository,
        bridge: Optional[TeamsBridgeClient] = None,
        library_service: Optional[Any] = None,
    ) -> None:
        self.repo = repo
        self.bridge = bridge
        self.library_service = library_service

    @staticmethod
    def attachment_source_ref(attachment_id: int) -> str:
        return f"{_ATT_SOURCE_REF_PREFIX}{int(attachment_id)}"

    def lookup_archived_map(self, attachment_ids: Sequence[int]) -> dict[int, dict[str, Any]]:
        """Batch-resolve archived `library_file` entries for `msteams:attachment:<id>` refs."""
        if self.library_service is None or not attachment_ids:
            return {}
        unique_ids = sorted({int(aid) for aid in attachment_ids if int(aid) > 0})
        if not unique_ids:
            return {}
        refs = [self.attachment_source_ref(aid) for aid in unique_ids]
        conn = self.library_service.db.connect()
        try:
            out: dict[int, dict[str, Any]] = {}
            for offset in range(0, len(refs), 900):
                chunk = refs[offset : offset + 900]
                marks = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"""
                    SELECT id, source_ref, rel_path, mount_id
                      FROM library_file
                     WHERE source = 'chat'
                       AND status != 'trashed'
                       AND source_ref IN ({marks})
                     ORDER BY id DESC
                    """,
                    chunk,
                ).fetchall()
                for row in rows:
                    m = _ATT_REF_RE.match(str(row["source_ref"] or ""))
                    if not m:
                        continue
                    att_id = int(m.group(1))
                    if att_id in out:
                        continue
                    file_id = int(row["id"])
                    virtual_path = str(row["rel_path"] or "")
                    if int(row["mount_id"] or 0) != 0:
                        try:
                            file_obj = self.library_service.file(file_id)
                            virtual_path = str(file_obj["path"])
                        except Exception:
                            pass
                    out[att_id] = {
                        "file_id": file_id,
                        "virtual_path": virtual_path,
                    }
            return out
        finally:
            conn.close()

    def _find_archived_file(
        self,
        source_ref: str,
        *,
        include_trashed: bool = False,
        attachment_id: Optional[int] = None,
        expected_source_version: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        if self.library_service is None:
            return None
        if attachment_id is not None and expected_source_version is not None:
            stored_ver_raw = self.repo.get_sync_state(
                f"attachment.library_src_ver.{int(attachment_id)}"
            )
            if (
                stored_ver_raw is not None and int(stored_ver_raw) != int(expected_source_version)
            ) or (stored_ver_raw is None and int(expected_source_version) > 1):
                lconn = self.library_service.db.connect()
                try:
                    stale_ids = [
                        int(sr["id"])
                        for sr in lconn.execute(
                            "SELECT id FROM library_file WHERE source = 'chat' AND source_ref = ?",
                            (source_ref,),
                        ).fetchall()
                    ]
                finally:
                    lconn.close()
                if stale_ids:
                    self.repo._purge_library_attachments(
                        [int(attachment_id)], only_file_ids=stale_ids
                    )
                return None
        conn = self.library_service.db.connect()
        try:
            status_clause = "" if include_trashed else " AND status != 'trashed'"
            row = conn.execute(
                f"""
                SELECT id, rel_path, parent_path, mount_id, status
                  FROM library_file
                 WHERE source = 'chat'
                   AND source_ref = ?
                   {status_clause}
                 ORDER BY id DESC
                 LIMIT 1
                """,
                (source_ref,),
            ).fetchone()
            if row is None:
                return None
            file_id = int(row["id"])
            try:
                file_obj = self.library_service.file(file_id)
                return {
                    "file_id": file_id,
                    "virtual_path": str(file_obj["path"]),
                }
            except Exception:
                return {
                    "file_id": file_id,
                    "virtual_path": str(row["rel_path"] or ""),
                }
        finally:
            conn.close()

    def _list_archived_attachment_refs(self) -> set[str]:
        if self.library_service is None:
            return set()
        conn = self.library_service.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT source_ref
                  FROM library_file
                 WHERE source = 'chat'
                   AND source_ref LIKE 'msteams:attachment:%'
                """
            ).fetchall()
            return {str(r["source_ref"]) for r in rows if r["source_ref"]}
        finally:
            conn.close()

    def _list_skipped_attachment_versions(self) -> dict[int, Optional[int]]:
        conn = self.repo.db.connect()
        try:
            rows = conn.execute(
                "SELECT key, value FROM teams_sync_state WHERE key LIKE ?",
                (f"{_SKIP_STATE_PREFIX}%",),
            ).fetchall()
            out: dict[int, Optional[int]] = {}
            for r in rows:
                suffix = str(r["key"])[len(_SKIP_STATE_PREFIX) :]
                if not suffix.isdigit():
                    continue
                val = str(r["value"] or "")
                ver_prefix, sep, _ = val.partition(":")
                out[int(suffix)] = int(ver_prefix) if (sep and ver_prefix.isdigit()) else None
            return out
        finally:
            conn.close()

    def _list_skipped_attachment_ids(self) -> set[int]:
        return set(self._list_skipped_attachment_versions().keys())

    async def _download_attachment_bytes(
        self,
        row: Mapping[str, Any],
        *,
        priority: str,
    ) -> tuple[bytes, Optional[str]]:
        cache_state = str(row.get("cache_state") or "")
        cache_path = str(row.get("cache_path") or "").strip()
        if cache_state == "cached" and cache_path:
            try:
                media_root = self.repo._resolve_media_root().resolve()
                raw_p = Path(cache_path)
                resolved_p = (raw_p if raw_p.is_absolute() else media_root / raw_p).resolve()
                if (
                    not raw_p.is_symlink()
                    and resolved_p != media_root
                    and resolved_p.is_relative_to(media_root)
                    and resolved_p.is_file()
                ):
                    size = resolved_p.stat().st_size
                    if size > UPLOAD_MAX_BYTES:
                        raise TeamsBridgeError(
                            "INVALID_INPUT",
                            f"Cached attachment size {size} exceeds {UPLOAD_MAX_BYTES} bytes",
                            http_status=413,
                            retryable=False,
                        )
                    with open(resolved_p, "rb") as fh:
                        return fh.read(), row.get("mime")
            except OSError:
                pass

        target = _extract_download_target(row)
        has_sp_ref = bool(
            target["share_url"]
            or (target["drive_id"] and target["item_id"])
            or (target["site_id"] and target["item_id"])
        )
        if has_sp_ref:
            if self.bridge is None:
                raise ValueError("TeamsBridgeClient instance is required to download attachment")
            return await self.bridge.download_sharepoint_file(
                share_url=target["share_url"],
                site_id=target["site_id"],
                drive_id=target["drive_id"],
                item_id=target["item_id"],
                max_bytes=UPLOAD_MAX_BYTES,
                priority=priority,
            )

        if target["media_url"]:
            if self.bridge is None:
                raise ValueError("TeamsBridgeClient instance is required to download media attachment")
            return await self.bridge.fetch_media(
                target["media_url"],
                auth_mode=target["auth_mode"] or "skypetoken",
            )

        raise TeamsBridgeError(
            "INVALID_INPUT",
            f"Attachment {row.get('id')} has no downloadable SharePoint or media reference",
            http_status=400,
            retryable=False,
        )

    def _save_to_library(
        self,
        *,
        att_id: int,
        row: Mapping[str, Any],
        content: bytes,
        content_type: Optional[str],
        created_by: str,
    ) -> dict[str, Any]:
        assert self.library_service is not None
        if len(content) > UPLOAD_MAX_BYTES:
            raise LibraryError(
                "E_INVALID_ARG",
                f"attachment too large ({len(content)} > {UPLOAD_MAX_BYTES} bytes)",
                reason="too_large",
            )
        remote_ref = _parse_json_dict(row.get("remote_ref_json"))
        resolved_content_type = content_type
        if not resolved_content_type and content:
            from src.library.service import sniff_vision_image_mime

            sniffed = sniff_vision_image_mime(content, row.get("mime"))
            if sniffed.startswith("image/"):
                resolved_content_type = sniffed
        filename = _sanitize_attachment_filename(
            row.get("name"),
            att_id=att_id,
            remote_ref=remote_ref,
            mime=row.get("mime"),
            content_type=resolved_content_type,
        )
        sent_at_ms = row.get("sent_at_ms")
        ts_ms = int(sent_at_ms) if sent_at_ms else int(time.time() * 1000)
        month_dir = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).strftime("%Y-%m")
        target_path = f"{_LIBRARY_FILES_ROOT}/{month_dir}/{filename}"
        source_ref = self.attachment_source_ref(att_id)

        created = self.library_service.create_file(
            target_path,
            content,
            source="chat",
            source_ref=source_ref,
            change_note="Archive Teams attachment to Library",
            on_conflict="rename",
        )
        file_id = int(created["id"])

        if created_by and created_by != "user":
            with self.library_service.db.transaction() as lconn:
                lconn.execute(
                    "UPDATE library_file SET created_by = ? WHERE id = ?",
                    (created_by, file_id),
                )
            created["created_by"] = created_by

        try:
            self.library_service.file_text(file_id)
        except Exception as exc:  # noqa: BLE001 — text extraction failure must not undo archive
            logger.warning(f"[teams-library] text extraction failed file_id={file_id}: {exc}")

        if hasattr(self.library_service, "_kick_index"):
            try:
                self.library_service._kick_index()
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"[teams-library] _kick_index failed file_id={file_id}: {exc}")

        self.repo.set_sync_state(
            f"attachment.library_src_ver.{att_id}",
            str(int(row.get("source_version") or 1)),
        )

        return {
            "file_id": file_id,
            "virtual_path": str(created["path"]),
            "already_archived": False,
        }

    def _is_attachment_still_live(
        self,
        att_id: int,
        *,
        expected_source_version: Optional[int],
        expected_message_version: Optional[int],
        expected_account_id: Optional[str] = None,
        require_ai_enabled: bool = False,
        require_auto_archive_eligible: bool = False,
        require_not_paused: bool = False,
    ) -> bool:
        en_raw = self.repo.get_sync_state("teams.enabled")
        if en_raw is not None and str(en_raw).strip().lower() in ("0", "false", "no", "off"):
            return False
        if require_not_paused:
            p_raw = self.repo.get_sync_state("teams.sync_paused")
            if p_raw is not None and str(p_raw).strip().lower() in ("1", "true", "yes", "on"):
                return False
        active_acct = self.repo.get_active_primary_account()
        if active_acct is None or not active_acct.get("account_id"):
            return False
        active_acct_id = str(active_acct["account_id"])
        if expected_account_id is not None and active_acct_id != str(expected_account_id):
            return False

        conn = self.repo.db.connect()
        try:
            row = conn.execute(
                """
                SELECT a.cache_state, a.source_version,
                       m.account_id, m.deleted_at_ms, m.version AS message_version,
                       c.ai_policy, c.roster_known, c.has_external_members,
                       c.member_count, c.sync_policy_effective
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                  JOIN teams_conversation c
                    ON c.account_id = m.account_id
                   AND c.conversation_id = m.conversation_id
                 WHERE a.id = ?
                 LIMIT 1
                """,
                (int(att_id),),
            ).fetchone()
            if row is None:
                return False
            if str(row["account_id"] or "") != active_acct_id:
                return False
            if row["deleted_at_ms"] is not None or str(row["cache_state"] or "") == "gone":
                return False
            if (require_ai_enabled or require_auto_archive_eligible) and str(row["ai_policy"] or "") != "enabled":
                return False
            if require_auto_archive_eligible:
                if (
                    int(row["roster_known"] or 0) != 1
                    or int(row["has_external_members"] or 0) != 0
                    or int(row["member_count"] or 0) <= 0
                    or str(row["sync_policy_effective"] or "") != "full"
                ):
                    return False
            if (
                expected_source_version is not None
                and int(row["source_version"] or 1) != int(expected_source_version)
            ):
                return False
            if (
                expected_message_version is not None
                and int(row["message_version"]) != int(expected_message_version)
            ):
                return False
            return True
        finally:
            conn.close()

    async def archive_pending_files(
        self,
        *,
        account_id: Optional[str] = None,
        limit: int = 5,
    ) -> dict[str, Any]:
        """Scan unarchived ``kind='file'`` attachments and ingest up to ``limit`` into Library."""
        if self.library_service is None:
            return {"archived": 0, "skipped": 0, "errors": 0, "file_ids": []}

        safe_limit = max(1, int(limit))
        archived_refs = self._list_archived_attachment_refs()
        skipped_versions = self._list_skipped_attachment_versions()

        conn = self.repo.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT a.id, a.message_rowid, a.ordinal, a.kind, a.name, a.mime,
                       a.size_bytes, a.remote_ref_json, a.source_version,
                       a.cache_state, a.cache_path,
                       m.account_id, m.conversation_id, m.message_id, m.sent_at_ms,
                       m.version AS message_version
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                  JOIN teams_conversation c
                    ON c.account_id = m.account_id
                   AND c.conversation_id = m.conversation_id
                 WHERE a.kind = 'file'
                   AND a.cache_state != 'gone'
                   AND m.deleted_at_ms IS NULL
                   AND c.roster_known = 1
                   AND c.has_external_members = 0
                   AND c.member_count > 0
                   AND c.sync_policy_effective = 'full'
                   AND c.ai_policy = 'enabled'
                   AND (? IS NULL OR m.account_id = ?)
                 ORDER BY m.sent_at_ms DESC, a.id DESC
                """,
                (account_id, account_id),
            ).fetchall()
        finally:
            conn.close()

        candidates: list[dict[str, Any]] = []
        for r in rows:
            att_id = int(r["id"])
            cur_src_ver = int(r["source_version"] or 1)
            if att_id in skipped_versions:
                skip_ver = skipped_versions[att_id]
                if skip_ver == cur_src_ver or (skip_ver is None and cur_src_ver == 1):
                    continue
            if self.attachment_source_ref(att_id) in archived_refs:
                continue
            candidates.append(dict(r))
            if len(candidates) >= safe_limit * 4:
                break

        archived = 0
        skipped = 0
        errors = 0
        file_ids: list[int] = []

        for row in candidates:
            if archived >= safe_limit:
                break
            att_id = int(row["id"])
            skip_key = f"{_SKIP_STATE_PREFIX}{att_id}"
            exp_src_ver = int(row.get("source_version") or 1)
            exp_msg_ver = int(row["message_version"]) if row.get("message_version") is not None else None
            row_acct = str(row["account_id"])

            size_bytes = row.get("size_bytes")
            if size_bytes is not None and int(size_bytes) > UPLOAD_MAX_BYTES:
                self.repo.set_sync_state(skip_key, f"{exp_src_ver}:oversize")
                skipped += 1
                continue

            try:
                content, content_type = await self._download_attachment_bytes(row, priority="p2")
            except TeamsBridgeError as exc:
                if exc.http_status in (400, 403, 404, 413) or exc.code in _TERMINAL_BRIDGE_CODES:
                    self.repo.set_sync_state(skip_key, f"{exp_src_ver}:{exc.code}:{exc.http_status}")
                    skipped += 1
                    continue
                errors += 1
                logger.warning(
                    f"[teams-library] transient bridge error archiving att={att_id}: {exc}"
                )
                if exc.code in _ABORT_CYCLE_BRIDGE_CODES:
                    break
                continue
            except Exception as exc:  # noqa: BLE001
                errors += 1
                logger.warning(f"[teams-library] unexpected error downloading att={att_id}: {exc}")
                continue

            if len(content) > UPLOAD_MAX_BYTES:
                self.repo.set_sync_state(skip_key, f"{exp_src_ver}:oversize")
                skipped += 1
                continue

            if not self._is_attachment_still_live(
                att_id,
                expected_source_version=exp_src_ver,
                expected_message_version=exp_msg_ver,
                expected_account_id=row_acct,
                require_ai_enabled=True,
                require_auto_archive_eligible=True,
                require_not_paused=True,
            ):
                skipped += 1
                continue

            try:
                saved = self._save_to_library(
                    att_id=att_id,
                    row=row,
                    content=content,
                    content_type=content_type,
                    created_by="teams_sync",
                )
                if not self._is_attachment_still_live(
                    att_id,
                    expected_source_version=exp_src_ver,
                    expected_message_version=exp_msg_ver,
                    expected_account_id=row_acct,
                    require_ai_enabled=True,
                    require_auto_archive_eligible=True,
                    require_not_paused=True,
                ):
                    self.repo._purge_library_attachments(
                        [att_id], only_file_ids=[int(saved["file_id"])]
                    )
                    skipped += 1
                    continue
                archived += 1
                file_ids.append(int(saved["file_id"]))
            except LibraryError as exc:
                if exc.data and exc.data.get("reason") == "too_large":
                    self.repo.set_sync_state(skip_key, f"{exp_src_ver}:oversize")
                    skipped += 1
                elif exc.code == "E_AUTH_FAILED":
                    self.repo.set_sync_state(skip_key, f"{exp_src_ver}:unsupported")
                    skipped += 1
                else:
                    errors += 1
                    logger.warning(f"[teams-library] LibraryError archiving att={att_id}: {exc}")
            except Exception as exc:  # noqa: BLE001
                errors += 1
                logger.warning(f"[teams-library] save failed att={att_id}: {exc}")

        return {
            "archived": archived,
            "skipped": skipped,
            "errors": errors,
            "file_ids": file_ids,
        }

    async def save_attachment_to_library(
        self,
        attachment_id: int,
        *,
        created_by: str = "user",
        local_only: bool = False,
        expected_account_id: Optional[str] = None,
        require_ai_enabled: bool = False,
    ) -> dict[str, Any]:
        """On-demand single-attachment archiver (``priority='p0'``, supports file/image/etc.)."""
        if self.library_service is None:
            raise ValueError("LibraryService instance is required")

        att_id = int(attachment_id)
        conn = self.repo.db.connect()
        try:
            row = conn.execute(
                """
                SELECT a.id, a.message_rowid, a.ordinal, a.kind, a.name, a.mime,
                       a.size_bytes, a.remote_ref_json, a.source_version,
                       a.cache_state, a.cache_path,
                       m.account_id, m.conversation_id, m.message_id, m.sent_at_ms,
                       m.deleted_at_ms, m.version AS message_version,
                       c.ai_policy AS conversation_ai_policy
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                  JOIN teams_conversation c
                    ON c.account_id = m.account_id
                   AND c.conversation_id = m.conversation_id
                 WHERE a.id = ?
                 LIMIT 1
                """,
                (att_id,),
            ).fetchone()
        finally:
            conn.close()

        if row is None:
            raise LookupError(f"Teams attachment {att_id} not found")
        row_dict = dict(row)
        active = self.repo.get_active_primary_account()
        active_acct_id = str(active["account_id"]) if active and active.get("account_id") else None
        eff_acct = expected_account_id if expected_account_id is not None else active_acct_id
        if not active_acct_id or eff_acct != active_acct_id or str(row_dict.get("account_id") or "") != active_acct_id:
            raise LookupError(f"Teams attachment {att_id} not found for active account")
        if require_ai_enabled and str(row_dict.get("conversation_ai_policy") or "") != "enabled":
            raise PermissionError("E_AI_POLICY_DISABLED: AI processing is disabled for this conversation")
        if row_dict.get("deleted_at_ms") is not None or row_dict.get("cache_state") == "gone":
            raise LookupError(f"Teams attachment {att_id} has been deleted")

        exp_src_ver = int(row_dict.get("source_version") or 1)
        exp_msg_ver = (
            int(row_dict["message_version"])
            if row_dict.get("message_version") is not None
            else None
        )
        source_ref = self.attachment_source_ref(att_id)
        existing = self._find_archived_file(
            source_ref,
            include_trashed=False,
            attachment_id=att_id,
            expected_source_version=exp_src_ver,
        )
        if existing is not None:
            if not self._is_attachment_still_live(
                att_id,
                expected_source_version=exp_src_ver,
                expected_message_version=exp_msg_ver,
                expected_account_id=eff_acct,
                require_ai_enabled=require_ai_enabled,
            ):
                self.repo._purge_library_attachments(
                    [att_id], only_file_ids=[int(existing["file_id"])]
                )
                raise LookupError(f"Teams attachment {att_id} is no longer live or permitted")
            return {
                "file_id": int(existing["file_id"]),
                "virtual_path": str(existing["virtual_path"]),
                "already_archived": True,
            }

        if local_only:
            raise PermissionError(
                "E_REMOTE_FETCH_FORBIDDEN: remote attachment download and Library archival are disabled in localOnly mode"
            )

        size_bytes = row_dict.get("size_bytes")
        if size_bytes is not None and int(size_bytes) > UPLOAD_MAX_BYTES:
            raise LibraryError(
                "E_INVALID_ARG",
                f"attachment too large ({size_bytes} > {UPLOAD_MAX_BYTES} bytes)",
                reason="too_large",
            )

        content, content_type = await self._download_attachment_bytes(row_dict, priority="p0")
        if not self._is_attachment_still_live(
            att_id,
            expected_source_version=exp_src_ver,
            expected_message_version=exp_msg_ver,
            expected_account_id=eff_acct,
            require_ai_enabled=require_ai_enabled,
        ):
            raise LookupError(f"Teams attachment {att_id} was deleted or disabled during download")
        saved = self._save_to_library(
            att_id=att_id,
            row=row_dict,
            content=content,
            content_type=content_type,
            created_by=created_by,
        )
        if not self._is_attachment_still_live(
            att_id,
            expected_source_version=exp_src_ver,
            expected_message_version=exp_msg_ver,
            expected_account_id=eff_acct,
            require_ai_enabled=require_ai_enabled,
        ):
            self.repo._purge_library_attachments([att_id], only_file_ids=[int(saved["file_id"])])
            raise LookupError(f"Teams attachment {att_id} was deleted or disabled during archival")
        return saved

    @staticmethod
    def resolve_library_provenance(
        repo: TeamsRepository,
        source_ref: str,
    ) -> Optional[dict[str, Any]]:
        """Resolve ``msteams:attachment:<id>`` or ``msteams:transcript:<id>`` to safe provenance."""
        ref = str(source_ref or "").strip()
        if not ref:
            return None

        att_match = _ATT_REF_RE.match(ref)
        if att_match:
            att_id = int(att_match.group(1))
            conn = repo.db.connect()
            try:
                row = conn.execute(
                    """
                    SELECT a.id AS attachment_id,
                           m.account_id,
                           m.conversation_id,
                           m.message_id,
                           m.sender_name,
                           c.chat_type,
                           c.display_name,
                           c.topic,
                           c.team_name
                      FROM teams_attachment a
                      JOIN teams_message m ON m.id = a.message_rowid
                      LEFT JOIN teams_conversation c
                        ON c.account_id = m.account_id
                       AND c.conversation_id = m.conversation_id
                     WHERE a.id = ?
                     LIMIT 1
                    """,
                    (att_id,),
                ).fetchone()
                if row is None:
                    return None
                chat_type = str(row["chat_type"] or "group")
                conv_id = str(row["conversation_id"])
                title_candidates: list[Optional[str]] = [
                    row["display_name"],
                    row["topic"],
                    row["team_name"],
                ]
                if chat_type == "oneOnOne":
                    member_rows = conn.execute(
                        """
                        SELECT cm.mri, COALESCE(NULLIF(TRIM(p.display_name), ''), cm.display_name) AS name
                          FROM teams_conversation_member cm
                          LEFT JOIN teams_person_cache p ON p.mri = cm.mri
                         WHERE cm.account_id = ? AND cm.conversation_id = ?
                        """,
                        (row["account_id"], conv_id),
                    ).fetchall()
                    acct = conn.execute(
                        "SELECT user_mri FROM teams_account WHERE account_id = ?",
                        (row["account_id"],),
                    ).fetchone()
                    self_mri = str(acct["user_mri"]).lower() if acct and acct["user_mri"] else ""
                    for mr in member_rows:
                        if self_mri and str(mr["mri"] or "").lower() == self_mri:
                            continue
                        title_candidates.append(mr["name"])
                title = _clean_human_title(title_candidates, chat_type)
                return {
                    "kind": "attachment",
                    "source_ref": f"{_ATT_SOURCE_REF_PREFIX}{att_id}",
                    "conversation_id": conv_id,
                    "conversation_title": title,
                    "chat_type": chat_type,
                    "message_id": int(row["message_id"]) if row["message_id"] is not None else None,
                    "transcript_id": None,
                    "attachment_id": att_id,
                }
            finally:
                conn.close()

        tr_match = _TRANSCRIPT_REF_RE.match(ref)
        if tr_match:
            tid = int(tr_match.group(1))
            conn = repo.db.connect()
            try:
                row = conn.execute(
                    """
                    SELECT t.id AS transcript_id,
                           t.account_id,
                           t.thread_id,
                           t.meeting_title,
                           c.chat_type,
                           c.display_name,
                           c.topic
                      FROM teams_transcript t
                      LEFT JOIN teams_conversation c
                        ON c.account_id = t.account_id
                       AND c.conversation_id = t.thread_id
                     WHERE t.id = ?
                     LIMIT 1
                    """,
                    (tid,),
                ).fetchone()
                if row is None:
                    return None
                chat_type = str(row["chat_type"] or "meeting")
                title = _clean_human_title(
                    [row["display_name"], row["topic"], row["meeting_title"]],
                    chat_type,
                )
                return {
                    "kind": "transcript",
                    "source_ref": f"{_TRANSCRIPT_SOURCE_REF_PREFIX}{tid}",
                    "conversation_id": str(row["thread_id"]),
                    "conversation_title": title,
                    "chat_type": chat_type,
                    "message_id": None,
                    "transcript_id": tid,
                    "attachment_id": None,
                }
            finally:
                conn.close()

        return None

    @staticmethod
    def delete_archived_attachments(
        library_service: Optional[Any],
        attachment_ids: Sequence[int],
    ) -> int:
        """Purge ``msteams:attachment:<id>`` files, text, FTS5, and chunks from ``library.db`` (D4)."""
        if library_service is None or not attachment_ids:
            return 0
        refs = [f"{_ATT_SOURCE_REF_PREFIX}{int(aid)}" for aid in attachment_ids]
        deleted = 0
        root_real = os.path.realpath(str(getattr(library_service, "root_path", "") or ""))

        with library_service.db.transaction() as conn:
            for offset in range(0, len(refs), 900):
                chunk = refs[offset : offset + 900]
                marks = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"""
                    SELECT id, mount_id, rel_path, status
                      FROM library_file
                     WHERE source = 'chat'
                       AND source_ref IN ({marks})
                    """,
                    chunk,
                ).fetchall()
                for row in rows:
                    file_id = int(row["id"])
                    if root_real and int(row["mount_id"] or 0) == 0:
                        rel_path = str(row["rel_path"] or "").strip()
                        if rel_path:
                            candidate = os.path.realpath(
                                os.path.join(root_real, *rel_path.split("/"))
                            )
                            if candidate.startswith(root_real + os.sep) and os.path.isfile(candidate):
                                try:
                                    os.unlink(candidate)
                                except OSError as exc:
                                    logger.warning(
                                        f"[teams-library] failed unlinking archived file {candidate!r}: {exc}"
                                    )
                        if str(row["status"] or "") == "trashed":
                            trash_dir = os.path.realpath(
                                os.path.join(root_real, TRASH_SLUG, str(file_id))
                            )
                            if trash_dir.startswith(root_real + os.sep) and os.path.isdir(trash_dir):
                                shutil.rmtree(trash_dir, ignore_errors=True)
                    library_service.repo.delete_file(conn, file_id)
                    deleted += 1
        return deleted
