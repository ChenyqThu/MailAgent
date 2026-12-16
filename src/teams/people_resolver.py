"""Lazy MRI profile resolution, 30-day local cache, and idempotent contact projection."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Any, Optional, Sequence

from loguru import logger

from src.contacts.service import get_contact_id_for_email, parse_identity_locks, upsert_contact_for_email
from src.mail.email_address import normalize_email
from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.constants import PERSON_CACHE_TTL_MS, PERSON_RESOLVE_BATCH_SIZE
from src.teams.normalizer import normalize_mri
from src.teams.repository import TeamsRepository


def _now_ms() -> int:
    return int(time.time() * 1000)


def _clean_str(val: Any) -> Optional[str]:
    s = str(val or "").strip()
    return s or None


class TeamsPeopleResolver:
    """Resolve Teams MRIs lazily via Bridge (<=100/batch, 30d TTL) and match contacts by email."""

    def __init__(
        self,
        repo: TeamsRepository,
        bridge: Optional[TeamsBridgeClient] = None,
        *,
        sync_store_db_path: Optional[str | Path] = None,
        cache_ttl_ms: int = PERSON_CACHE_TTL_MS,
    ) -> None:
        self.repo = repo
        self.bridge = bridge
        self.sync_store_db_path = str(sync_store_db_path) if sync_store_db_path else None
        self.cache_ttl_ms = int(cache_ttl_ms)

    @staticmethod
    def _extract_profile_list(payload: Any) -> list[dict[str, Any]]:
        if isinstance(payload, list):
            return [p for p in payload if isinstance(p, dict)]
        if isinstance(payload, dict):
            for key in ("profiles", "users", "value", "items"):
                val = payload.get(key)
                if isinstance(val, list):
                    return [p for p in val if isinstance(p, dict)]
            if "mri" in payload or "email" in payload:
                return [payload]
        return []

    @staticmethod
    def _normalize_profile_entry(raw: dict[str, Any], resolved_at_ms: int) -> Optional[dict[str, Any]]:
        mri = normalize_mri(raw.get("mri") or raw.get("id") or raw.get("userMri"))
        if not mri:
            return None
        email = normalize_email(
            raw.get("email") or raw.get("mail") or raw.get("userPrincipalName")
        )
        return {
            "mri": mri,
            "object_id": _clean_str(raw.get("objectId") or raw.get("object_id") or raw.get("aadObjectId")),
            "display_name": _clean_str(raw.get("displayName") or raw.get("display_name") or raw.get("friendlyName")),
            "email": email,
            "job_title": _clean_str(raw.get("jobTitle") or raw.get("job_title")),
            "department": _clean_str(raw.get("department")),
            "company_name": _clean_str(raw.get("companyName") or raw.get("company_name")),
            "is_external": 1 if (raw.get("isExternal") or raw.get("is_external") or str(raw.get("userType") or "").lower() == "guest") else 0,
            "resolved_at_ms": resolved_at_ms,
        }

    async def resolve_mris(
        self,
        mris: Sequence[str],
        *,
        now_ms: Optional[int] = None,
        project_contacts: bool = True,
    ) -> dict[str, dict[str, Any]]:
        """Resolve unseen/expired MRIs lazily via bridge (<=100/batch) and cache for 30 days."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        unique_mris: list[str] = []
        seen: set[str] = set()
        for raw in mris:
            m = normalize_mri(raw)
            if not m or m in seen:
                continue
            seen.add(m)
            unique_mris.append(m)

        if not unique_mris:
            return {}

        min_resolved = ts - self.cache_ttl_ms
        resolved = self.repo.get_cached_persons(unique_mris, min_resolved_at_ms=min_resolved)
        missing = [m for m in unique_mris if m not in resolved]

        newly_resolved: list[dict[str, Any]] = []
        if missing and self.bridge is not None:
            for i in range(0, len(missing), PERSON_RESOLVE_BATCH_SIZE):
                batch = missing[i : i + PERSON_RESOLVE_BATCH_SIZE]
                try:
                    payload = await self.bridge.resolve_profiles(batch, priority="p2")
                except TeamsBridgeError as exc:
                    logger.warning(
                        f"[teams-people] resolve_profiles batch({len(batch)}) failed [{exc.code}]: {exc.message}"
                    )
                    if exc.code in ("AUTH_REQUIRED", "REAUTH_REQUIRED", "SYNC_PAUSED", "CIRCUIT_OPEN"):
                        break
                    continue

                batch_entries: list[dict[str, Any]] = []
                for raw_p in self._extract_profile_list(payload):
                    norm = self._normalize_profile_entry(raw_p, ts)
                    if norm is not None:
                        batch_entries.append(norm)
                        resolved[norm["mri"]] = norm
                if batch_entries:
                    self.repo.upsert_person_cache(batch_entries, now_ms=ts)
                    newly_resolved.extend(batch_entries)

        if project_contacts and self.sync_store_db_path and newly_resolved:
            self.project_to_contacts(newly_resolved, now_ms=ts)

        return resolved

    def project_to_contacts(
        self,
        profiles: Sequence[dict[str, Any]],
        *,
        now_ms: Optional[int] = None,
    ) -> dict[str, int]:
        """Idempotently match/project resolved emails into ``sync_store.db`` contacts.

        Never alters ``sync_store.db`` schema and never matches by display name alone.
        """
        if not self.sync_store_db_path:
            return {}
        db_file = Path(self.sync_store_db_path)
        if not db_file.is_file():
            return {}

        ts = _now_ms() if now_ms is None else int(now_ms)
        candidates: list[tuple[str, str, dict[str, Any]]] = []
        for p in profiles:
            email = normalize_email(p.get("email"))
            mri = normalize_mri(p.get("mri"))
            if email and mri:
                candidates.append((mri, email, p))
        if not candidates:
            return {}

        conn = sqlite3.connect(self.sync_store_db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        projected: dict[str, int] = {}
        try:
            tables = {
                str(r["name"])
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('contact','contact_email')"
                ).fetchall()
            }
            if not {"contact", "contact_email"}.issubset(tables):
                return {}

            conn.execute("BEGIN IMMEDIATE")
            for mri, email, prof in candidates:
                display_name = _clean_str(prof.get("display_name"))
                company_name = _clean_str(prof.get("company_name"))
                department = _clean_str(prof.get("department"))
                job_title = _clean_str(prof.get("job_title"))

                existing_id = get_contact_id_for_email(conn, email)
                if existing_id is not None:
                    row = conn.execute(
                        "SELECT display_name, organization, department, role_title, identity_locks_json "
                        "FROM contact WHERE id = ?",
                        (existing_id,),
                    ).fetchone()
                    if row is not None:
                        locks = parse_identity_locks(row["identity_locks_json"])
                        updates: list[str] = []
                        params: list[Any] = []
                        if row["display_name"] is None and display_name and "display_name" not in locks:
                            updates.append("display_name = ?")
                            params.append(display_name)
                        if row["organization"] is None and company_name and "organization" not in locks:
                            updates.append("organization = ?")
                            params.append(company_name)
                        if row["department"] is None and department and "department" not in locks:
                            updates.append("department = ?")
                            params.append(department)
                        if row["role_title"] is None and job_title and "role_title" not in locks:
                            updates.append("role_title = ?")
                            params.append(job_title)
                        if updates:
                            updates.append("updated_at = ?")
                            params.append(ts)
                            params.append(existing_id)
                            conn.execute(
                                f"UPDATE contact SET {', '.join(updates)} WHERE id = ?",
                                params,
                            )
                    projected[mri] = existing_id
                else:
                    new_id = upsert_contact_for_email(
                        conn,
                        email=email,
                        now=ts,
                        fallback_display_name=display_name,
                        fallback_organization=company_name,
                    )
                    extra_sets: list[str] = []
                    extra_params: list[Any] = []
                    if department:
                        extra_sets.append("department = COALESCE(department, ?)")
                        extra_params.append(department)
                    if job_title:
                        extra_sets.append("role_title = COALESCE(role_title, ?)")
                        extra_params.append(job_title)
                    if extra_sets:
                        extra_params.append(new_id)
                        conn.execute(
                            f"UPDATE contact SET {', '.join(extra_sets)} WHERE id = ?",
                            extra_params,
                        )
                    projected[mri] = new_id
            conn.commit()
            return projected
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
