"""Directory people lookup and 1:1 chat creation, shared by the HTTP routes and the `teams` skill."""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any, Optional

from loguru import logger

from src.teams.normalizer import canonical_conversation_id, normalize_mri
from src.teams.public_sanitize import clean_teams_public_label

PEOPLE_SEARCH_TIMEOUT_SEC = 5.0

_ONE_ON_ONE_ID_RE = re.compile(
    r"^19:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"
    r"@unq\.gbl\.spaces$",
    re.IGNORECASE,
)


def _bare_orgid(identifier: Optional[str]) -> Optional[str]:
    val = str(identifier or "").strip().lower()
    for prefix in ("8:orgid:", "orgid:"):
        if val.startswith(prefix):
            val = val[len(prefix) :]
            break
    return val.strip() or None


def one_on_one_conversation_id(mri_a: Optional[str], mri_b: Optional[str]) -> Optional[str]:
    """Return the deterministic Teams 1:1 thread ID for two users, or None without object IDs."""
    oid_a, oid_b = _bare_orgid(mri_a), _bare_orgid(mri_b)
    if not oid_a or not oid_b:
        return None
    lo, hi = sorted([oid_a, oid_b])
    return f"19:{lo}_{hi}@unq.gbl.spaces"


def _with_direct_chat(repo: Any, people: list[dict[str, Any]]) -> list[dict[str, Any]]:
    account = repo.get_primary_account()
    self_mri = normalize_mri(account["user_mri"]) if account else None
    out: list[dict[str, Any]] = []
    for person in people:
        mri = person["mri"]
        reachable = self_mri and mri != self_mri and mri.startswith("8:orgid:")
        conversation_id = one_on_one_conversation_id(self_mri, mri) if reachable else None
        out.append(
            {
                **person,
                "conversation_id": conversation_id,
                "has_existing_chat": bool(
                    conversation_id and repo.get_conversation(conversation_id) is not None
                ),
            }
        )
    return out


def one_on_one_peer_mri(conversation_id: str, self_mri: Optional[str]) -> Optional[str]:
    """Return the other participant of a 1:1 thread ID, or None unless exactly one side is ``self_mri``."""
    match = _ONE_ON_ONE_ID_RE.match(str(conversation_id or "").strip())
    self_oid = _bare_orgid(self_mri)
    if match is None or self_oid is None:
        return None
    others = [oid.lower() for oid in match.groups() if oid.lower() != self_oid]
    return f"8:orgid:{others[0]}" if len(others) == 1 else None


async def search_people(
    repo: Any, bridge: Any, query: str, *, limit: int, remote: bool
) -> tuple[list[dict[str, Any]], bool]:
    """Merge locally cached people with live directory hits.

    Returns ``(people, remote_included)``; a failing directory lookup degrades to the local cache.
    Each person carries the 1:1 ``conversation_id`` (None for yourself and for people without an
    organization account) and ``has_existing_chat``.
    """
    people, remote_included = await _merge_people(repo, bridge, query, limit=limit, remote=remote)
    return await asyncio.to_thread(_with_direct_chat, repo, people), remote_included


async def _merge_people(
    repo: Any, bridge: Any, query: str, *, limit: int, remote: bool
) -> tuple[list[dict[str, Any]], bool]:
    merged: dict[str, dict[str, Any]] = {}
    for person in await asyncio.to_thread(repo.search_cached_persons, query, limit=limit):
        mri = normalize_mri(person.get("mri"))
        if mri:
            merged[mri] = {**person, "mri": mri}
    if not remote:
        return list(merged.values())[:limit], False

    try:
        payload = await asyncio.wait_for(
            bridge.search_people(query, limit=limit, priority="p0"),
            timeout=PEOPLE_SEARCH_TIMEOUT_SEC,
        )
        results = payload.get("results") if isinstance(payload, dict) else None
        if not isinstance(results, list):
            return list(merged.values())[:limit], False
        now_ms = int(time.time() * 1000)
        fetched: list[dict[str, Any]] = []
        for raw in results:
            mri = normalize_mri(raw.get("mri")) if isinstance(raw, dict) else None
            if not mri:
                continue
            email = raw.get("email")
            entry = {
                "mri": mri,
                "object_id": raw.get("id"),
                "display_name": clean_teams_public_label(raw.get("displayName"), fallback="")
                or email
                or mri,
                "email": email,
                "job_title": raw.get("jobTitle"),
                "department": raw.get("department"),
                "company_name": raw.get("companyName"),
                "is_external": bool(email and "#ext#" in str(email).lower()),
                "resolved_at_ms": now_ms,
            }
            merged.setdefault(mri, entry)
            fetched.append(entry)
        if fetched:
            await asyncio.to_thread(repo.upsert_person_cache, fetched, now_ms=now_ms)
        return list(merged.values())[:limit], True
    except Exception as exc:  # noqa: BLE001 — degrade cleanly to local cache
        logger.debug(f"[teams] remote people search fallback to cache: {exc}")
        return list(merged.values())[:limit], False


async def create_one_on_one(
    repo: Any,
    bridge: Any,
    *,
    account_id: Optional[str],
    conversation_id: str,
    display_name: str,
) -> tuple[str, bool, Optional[dict[str, Any]]]:
    """Create the 1:1 thread through the bridge and store it locally.

    The thread stays invisible to the other person until a message is sent. Bridge errors propagate.
    Returns ``(conversation_id, created, local_row)``.
    """
    result = await bridge.ensure_one_on_one(conversation_id) or {}
    final_id = canonical_conversation_id(str(result.get("conversationId") or conversation_id))

    def _store() -> Optional[dict[str, Any]]:
        repo.upsert_conversation(
            {
                "account_id": account_id,
                "conversation_id": final_id,
                "chat_type": "oneOnOne",
                "display_name": display_name,
                "sync_policy_effective": "full",
                "member_count": 2,
            }
        )
        repo.ensure_one_on_one_members(final_id, account_id)
        return repo.get_conversation(final_id, account_id)

    row = await asyncio.to_thread(_store) if account_id else None
    return final_id, bool(result.get("created", True)), row
