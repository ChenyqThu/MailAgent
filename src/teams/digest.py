"""M3 derived digest segmentation (reply-graph-first + adaptive time-gap + debounce)."""

from __future__ import annotations

import json
import os
import statistics
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Optional, Sequence

from loguru import logger

from src.matters.events import UPDATE_PROPOSED
from src.matters.models import (
    MatterActorKind,
    MatterChangeKind,
    MatterProgressKind,
    MatterUpdateReviewStatus,
)
from src.matters.repository import MatterRepository
from src.matters.resource_identity import TEAMS_PROVIDER
from src.teams.constants import NON_FTS_KINDS
from src.teams.normalizer import _clean_human_name, canonical_conversation_id
from src.teams.repository import TeamsRepository

SEGMENTER_VERSION = 1
DEFAULT_ADAPTIVE_GAP_MS = 45 * 60 * 1000
MIN_ADAPTIVE_GAP_MS = 15 * 60 * 1000
MAX_ADAPTIVE_GAP_MS = 120 * 60 * 1000
DEBOUNCE_QUIET_MS = 90_000
FLOOD_MAX_INTERVAL_MS = 600_000


def _now_ms() -> int:
    return int(time.time() * 1000)


@dataclass
class DigestSegment:
    first_message_id: int
    last_message_id: int
    member_message_ids: list[int] = field(default_factory=list)
    first_sent_at_ms: int = 0
    last_sent_at_ms: int = 0
    status: str = "open"


def compute_adaptive_gap_ms(messages: Sequence[Mapping[str, Any]]) -> int:
    """Compute conversation-specific gap threshold clamped to [15m, 120m]."""
    times = sorted(int(m["sent_at_ms"]) for m in messages if m.get("sent_at_ms") is not None)
    gaps = [
        times[i] - times[i - 1]
        for i in range(1, len(times))
        if 0 < (times[i] - times[i - 1]) <= 4 * 3600 * 1000
    ]
    if len(gaps) < 3:
        return DEFAULT_ADAPTIVE_GAP_MS
    med = statistics.median(gaps)
    adaptive = int(med * 3)
    return max(MIN_ADAPTIVE_GAP_MS, min(MAX_ADAPTIVE_GAP_MS, adaptive))


def segment_conversation_messages(
    messages: Sequence[Mapping[str, Any]],
    *,
    now_ms: Optional[int] = None,
    gap_ms: Optional[int] = None,
) -> list[DigestSegment]:
    """Segment chronological messages: reply/quote links take priority over time gaps."""
    ts = _now_ms() if now_ms is None else int(now_ms)
    eligible = [
        m
        for m in messages
        if m.get("deleted_at_ms") is None and m.get("kind") not in NON_FTS_KINDS
    ]
    eligible.sort(key=lambda m: int(m["message_id"]))
    if not eligible:
        return []

    adaptive_gap = gap_ms if gap_ms is not None else compute_adaptive_gap_ms(eligible)
    segments: list[DigestSegment] = []
    msg_to_seg: dict[int, int] = {}
    msg_by_id: dict[int, Mapping[str, Any]] = {int(m["message_id"]): m for m in eligible}
    current_seg_idx: Optional[int] = None

    for m in eligible:
        mid = int(m["message_id"])
        sent_ms = int(m["sent_at_ms"])
        anchor_id: Optional[int] = None
        if m.get("thread_root_id") is not None:
            anchor_id = int(m["thread_root_id"])
        elif m.get("quoted_message_id") is not None:
            anchor_id = int(m["quoted_message_id"])

        target_idx: Optional[int] = None
        if anchor_id is not None and anchor_id in msg_to_seg:
            target_idx = msg_to_seg[anchor_id]

        if target_idx is not None:
            seg = segments[target_idx]
            if anchor_id is not None and anchor_id not in seg.member_message_ids and anchor_id in msg_by_id:
                seg.member_message_ids.append(anchor_id)
                seg.member_message_ids.sort()
            if mid not in seg.member_message_ids:
                seg.member_message_ids.append(mid)
            seg.first_message_id = min(seg.first_message_id, mid)
            seg.last_message_id = max(seg.last_message_id, mid)
            seg.last_sent_at_ms = max(seg.last_sent_at_ms, sent_ms)
            msg_to_seg[mid] = target_idx
            current_seg_idx = target_idx
            continue

        if current_seg_idx is not None:
            prev_seg = segments[current_seg_idx]
            if (sent_ms - prev_seg.last_sent_at_ms) <= adaptive_gap:
                if anchor_id is not None and anchor_id in msg_by_id and anchor_id not in prev_seg.member_message_ids:
                    prev_seg.member_message_ids.append(anchor_id)
                    prev_seg.member_message_ids.sort()
                prev_seg.member_message_ids.append(mid)
                prev_seg.last_message_id = max(prev_seg.last_message_id, mid)
                prev_seg.last_sent_at_ms = max(prev_seg.last_sent_at_ms, sent_ms)
                msg_to_seg[mid] = current_seg_idx
                continue

        new_members = [mid]
        if anchor_id is not None and anchor_id in msg_by_id and anchor_id != mid:
            new_members = sorted({anchor_id, mid})
        seg = DigestSegment(
            first_message_id=new_members[0],
            last_message_id=mid,
            member_message_ids=new_members,
            first_sent_at_ms=sent_ms,
            last_sent_at_ms=sent_ms,
            status="open",
        )
        idx = len(segments)
        segments.append(seg)
        msg_to_seg[mid] = idx
        current_seg_idx = idx

    for idx, seg in enumerate(segments):
        is_last = idx == len(segments) - 1
        if is_last and (ts - seg.last_sent_at_ms) <= adaptive_gap:
            seg.status = "open"
        else:
            seg.status = "closed"

    return segments


def validate_digest_topics(
    topics: Sequence[Mapping[str, Any]],
    allowed_message_ids: set[int],
) -> list[dict[str, Any]]:
    """Validate LLM-produced topic message IDs strictly against the segment input set."""
    validated: list[dict[str, Any]] = []
    for t in topics:
        if not isinstance(t, Mapping):
            continue
        raw_ids = t.get("message_ids") if t.get("message_ids") is not None else t.get("messageIds")
        if not isinstance(raw_ids, Sequence) or isinstance(raw_ids, (str, bytes)):
            continue
        kept_ids: list[int] = []
        seen: set[int] = set()
        for rid in raw_ids:
            try:
                mid = int(rid)
            except (TypeError, ValueError):
                continue
            if mid in allowed_message_ids and mid not in seen:
                seen.add(mid)
                kept_ids.append(mid)
        if not kept_ids:
            continue
        validated.append(
            {
                "title": str(t.get("title") or "").strip(),
                "summary": str(t.get("summary") or "").strip(),
                "message_ids": kept_ids,
            }
        )
    return validated


class TeamsDigestEngine:
    """Computes and persists idempotent ``teams_digest`` records for ``ai_policy='enabled'`` chats."""

    def __init__(
        self,
        repo: TeamsRepository,
        *,
        matter_repository: Optional[MatterRepository] = None,
        sync_store_db_path: Optional[str] = None,
    ) -> None:
        self.repo = repo
        self._matter_repository = matter_repository
        if sync_store_db_path:
            self._sync_store_db_path: Optional[str] = os.path.abspath(sync_store_db_path)
        elif getattr(repo, "sync_store_db_path", None):
            self._sync_store_db_path = os.path.abspath(str(repo.sync_store_db_path))
        else:
            self._sync_store_db_path = os.path.join(
                os.path.dirname(os.path.abspath(repo.db.db_path)),
                "sync_store.db",
            )

    def _get_matter_repository(self) -> Optional[MatterRepository]:
        if self._matter_repository is not None:
            return self._matter_repository
        if self._sync_store_db_path and os.path.exists(self._sync_store_db_path):
            self._matter_repository = MatterRepository(self._sync_store_db_path)
            return self._matter_repository
        return None

    def list_linked_conversation_ids(self) -> list[str]:
        """Return canonical conversation IDs linked to open matters via ``conv:<id>``."""
        matter_repo = self._get_matter_repository()
        if matter_repo is None:
            return []
        try:
            with matter_repo.connect() as conn:
                has_tables = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='matter_resource'"
                ).fetchone()
                if has_tables is None:
                    return []
                rows = conn.execute(
                    """
                    SELECT DISTINCT r.external_key
                      FROM matter m
                      JOIN matter_resource mr ON mr.matter_id = m.id
                      JOIN resource r ON r.id = mr.resource_id
                     WHERE m.deleted_at IS NULL
                       AND m.archived_at IS NULL
                       AND m.status NOT IN ('done', 'canceled')
                       AND mr.deleted_at IS NULL
                       AND (mr.confirmed_at IS NOT NULL OR mr.added_by_kind = 'user')
                       AND r.provider = ?
                       AND r.external_key LIKE 'conv:%'
                    """,
                    (TEAMS_PROVIDER,),
                ).fetchall()
                out: list[str] = []
                seen: set[str] = set()
                for row in rows:
                    raw_key = str(row["external_key"] or "")
                    if not raw_key.startswith("conv:"):
                        continue
                    cid = canonical_conversation_id(raw_key[5:])
                    if cid and cid not in seen:
                        seen.add(cid)
                        out.append(cid)
                return out
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"[teams-digest] list_linked_conversation_ids skipped: {exc}")
            return []

    def _clean_conv_title(self, account_id: Optional[str], conv_id: str) -> str:
        conv = self.repo.get_conversation(conv_id, account_id) if account_id else None
        if conv:
            for cand in (
                conv.get("resolved_display_name"),
                conv.get("display_name"),
                conv.get("topic"),
                conv.get("team_name"),
            ):
                cleaned = _clean_human_name(str(cand)) if cand else None
                if cleaned:
                    return cleaned
        return "Teams 会话"

    def propose_matter_updates_for_digest(
        self,
        digest: Mapping[str, Any],
        *,
        now_ms: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        """Emit idempotent pending ``matter_update`` proposals for open matters linked to ``conv:<id>``."""
        matter_repo = self._get_matter_repository()
        if matter_repo is None:
            return []

        raw_digest_id = digest.get("id")
        if raw_digest_id is None:
            return []
        digest_id = int(raw_digest_id)
        conv_id = canonical_conversation_id(digest.get("conversation_id"))
        account_id = str(digest.get("account_id") or "")
        summary_text = str(digest.get("ai_summary") or "").strip()
        if not conv_id or not summary_text:
            return []

        ts = _now_ms() if now_ms is None else int(now_ms)
        conv_title = self._clean_conv_title(account_id or None, conv_id)
        summary = f"Teams 会话「{conv_title}」更新摘要：{summary_text[:300]}"
        progress_refs = [
            {
                "type": "resource",
                "provider": TEAMS_PROVIDER,
                "kind": "thread",
                "external_key": f"conv:{conv_id}",
                "title": conv_title,
            }
        ]
        change_entry = {
            "id": f"msteams-digest-progress-{digest_id}",
            "kind": MatterChangeKind.PROGRESS.value,
            "progress": {
                "kind": MatterProgressKind.PROGRESS.value,
                "title": f"Teams 讨论进展：{conv_title}",
                "detail": summary,
                "happened_at": int(digest.get("updated_at_ms") or ts),
                "refs": progress_refs,
            },
            "sources": [],
        }

        created: list[dict[str, Any]] = []
        with matter_repo.transaction() as conn:
            has_matter_tables = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='matter_update'"
            ).fetchone()
            if has_matter_tables is None:
                return []

            matters = conn.execute(
                """
                SELECT DISTINCT m.id, m.public_id, m.title, m.version
                  FROM matter m
                  JOIN matter_resource mr ON mr.matter_id = m.id
                  JOIN resource r ON r.id = mr.resource_id
                 WHERE m.deleted_at IS NULL
                   AND m.archived_at IS NULL
                   AND m.status NOT IN ('done', 'canceled')
                   AND mr.deleted_at IS NULL
                   AND (mr.confirmed_at IS NOT NULL OR mr.added_by_kind = 'user')
                   AND r.provider = ?
                   AND r.external_key = ?
                """,
                (TEAMS_PROVIDER, f"conv:{conv_id}"),
            ).fetchall()

            for matter in matters:
                matter_id = int(matter["id"])
                dedupe_key = f"msteams:digest_proposal:{matter_id}:{digest_id}"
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
                    "digest_id": digest_id,
                    "conversation_id": conv_id,
                }
                update_id = matter_repo.insert_update(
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
                        "created_by_id": "teams_digest",
                        "created_at": ts,
                    },
                )
                matter_repo.insert_event(
                    conn,
                    {
                        "matter_id": matter_id,
                        "kind": UPDATE_PROPOSED,
                        "happened_at": ts,
                        "actor_kind": MatterActorKind.SYSTEM.value,
                        "actor_id": "teams_digest",
                        "source": "teams_digest",
                        "update_id": update_id,
                        "dedupe_key": dedupe_key,
                        "payload_json": json.dumps(
                            {
                                "update_id": update_id,
                                "digest_id": digest_id,
                                "conversation_id": conv_id,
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
                        "digest_id": digest_id,
                        "review_status": MatterUpdateReviewStatus.PENDING.value,
                    }
                )
        return created

    def should_run_digest(
        self,
        account_id: str,
        conversation_id: str,
        *,
        now_ms: Optional[int] = None,
        debounce_ms: int = DEBOUNCE_QUIET_MS,
        flood_interval_ms: int = FLOOD_MAX_INTERVAL_MS,
    ) -> bool:
        conv_id = canonical_conversation_id(conversation_id)
        conv = self.repo.get_conversation(conv_id, account_id)
        if conv is None or conv.get("ai_policy") != "enabled":
            return False

        ts = _now_ms() if now_ms is None else int(now_ms)
        last_msg_id = conv.get("last_message_id")
        last_msg_at = conv.get("last_message_at_ms")
        if last_msg_id is None or last_msg_at is None:
            return False

        # Idempotency: skip if this exact (conv, last_message_id, segmenter_version) already exists
        existing = self.repo.get_digest_by_key(
            account_id, conv_id, int(last_msg_id), SEGMENTER_VERSION
        )
        if existing is not None:
            return False

        quiet_elapsed = ts - int(last_msg_at)
        if quiet_elapsed >= debounce_ms:
            return True

        last_run_raw = self.repo.get_sync_state(f"digest.last_run_ms.{account_id}.{conv_id}")
        if last_run_raw is None:
            return False
        return (ts - int(last_run_raw)) >= flood_interval_ms

    def _load_messages_with_ancestors(
        self,
        account_id: str,
        conversation_id: str,
        *,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        conn = self.repo.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT * FROM teams_message
                 WHERE account_id = ? AND conversation_id = ?
                   AND kind NOT IN ('system', 'call')
                   AND deleted_at_ms IS NULL
                 ORDER BY message_id DESC
                 LIMIT ?
                """,
                (account_id, conversation_id, int(limit)),
            ).fetchall()
            msgs = [dict(r) for r in reversed(rows)]
            loaded_ids = {int(m["message_id"]) for m in msgs}
            needed_ancestors = {
                int(m[k])
                for m in msgs
                for k in ("quoted_message_id", "thread_root_id")
                if m.get(k) is not None and int(m[k]) not in loaded_ids
            }
            if needed_ancestors:
                ph = ",".join("?" for _ in needed_ancestors)
                anc_rows = conn.execute(
                    f"""
                    SELECT * FROM teams_message
                     WHERE account_id = ? AND conversation_id = ?
                       AND message_id IN ({ph})
                       AND kind NOT IN ('system', 'call')
                       AND deleted_at_ms IS NULL
                    """,
                    [account_id, conversation_id, *sorted(needed_ancestors)],
                ).fetchall()
                msgs = [dict(r) for r in anc_rows] + msgs
                msgs.sort(key=lambda m: int(m["message_id"]))
            return msgs
        finally:
            conn.close()

    def recompute_conversation_digests(
        self,
        account_id: str,
        conversation_id: str,
        *,
        summary_fn: Optional[Callable[[DigestSegment, list[dict[str, Any]]], dict[str, Any]]] = None,
        now_ms: Optional[int] = None,
        gap_ms: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        conv = self.repo.get_conversation(conv_id, account_id)
        if conv is None or conv.get("ai_policy") != "enabled":
            return []

        ts = _now_ms() if now_ms is None else int(now_ms)
        msgs = self._load_messages_with_ancestors(account_id, conv_id)
        if not msgs:
            return []

        msg_by_id = {int(m["message_id"]): m for m in msgs}
        segments = segment_conversation_messages(msgs, now_ms=ts, gap_ms=gap_ms)
        persisted: list[dict[str, Any]] = []

        for seg in segments:
            existing = self.repo.get_digest_by_key(
                account_id, conv_id, seg.last_message_id, SEGMENTER_VERSION
            )
            if existing is not None and existing.get("status") == seg.status and existing.get("ai_summary"):
                persisted.append(existing)
                continue

            seg_msgs = [msg_by_id[mid] for mid in seg.member_message_ids if mid in msg_by_id]
            allowed_ids = {int(m["message_id"]) for m in seg_msgs}
            ai_summary: Optional[str] = None
            valid_topics: list[dict[str, Any]] = []
            citations: list[dict[str, Any]] = []

            if summary_fn is not None:
                res = summary_fn(seg, seg_msgs) or {}
                ai_summary = res.get("ai_summary") or res.get("summary")
                raw_topics = res.get("topics") or []
                if isinstance(raw_topics, Sequence):
                    valid_topics = validate_digest_topics(raw_topics, allowed_ids)
                raw_cites = res.get("citations") or []
                if isinstance(raw_cites, Sequence):
                    citations = [
                        c
                        for c in raw_cites
                        if isinstance(c, Mapping) and int(c.get("message_id", -1)) in allowed_ids
                    ]
            else:
                # Deterministic extractive fallback summary when no LLM callable is supplied
                snippets = [
                    f"{m.get('sender_name') or 'User'}: {str(m.get('content_text') or '')[:80]}"
                    for m in seg_msgs[-3:]
                    if m.get("content_text")
                ]
                ai_summary = " | ".join(snippets) if snippets else None
                citations = [
                    {"message_id": int(m["message_id"]), "sender": m.get("sender_name")}
                    for m in seg_msgs[-3:]
                ]

            row = self.repo.upsert_digest(
                account_id=account_id,
                conversation_id=conv_id,
                first_message_id=seg.first_message_id,
                last_message_id=seg.last_message_id,
                member_message_ids=seg.member_message_ids,
                segmenter_version=SEGMENTER_VERSION,
                status=seg.status,
                ai_summary=ai_summary,
                ai_topics=valid_topics,
                citations=citations,
                now_ms=ts,
            )
            try:
                proposals = self.propose_matter_updates_for_digest(row, now_ms=ts)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    f"[teams-digest] matter proposal failed digest={row.get('id')}: {exc}"
                )
                proposals = []
            row["matter_proposals"] = proposals
            persisted.append(row)

        self.repo.set_sync_state(
            f"digest.last_run_ms.{account_id}.{conv_id}", str(ts), now_ms=ts
        )
        return persisted
