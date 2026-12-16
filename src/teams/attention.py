"""M3 message-level ``teams_attention`` detection and self-reply auto-resolution."""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any, Optional

from loguru import logger

from src.teams.constants import NON_FTS_KINDS
from src.teams.normalizer import canonical_conversation_id, normalize_mri
from src.teams.repository import TeamsRepository


def attention_dedupe_key(account_id: str, conversation_id: str, trigger_message_id: int) -> str:
    conv_id = canonical_conversation_id(conversation_id)
    return f"teams:attention:{account_id}:{conv_id}:{int(trigger_message_id)}"


def _resolve_notify_center(sync_store_db_path: Optional[str]) -> Any:
    if not sync_store_db_path or not Path(sync_store_db_path).is_file():
        return None
    try:
        conn = sqlite3.connect(sync_store_db_path, timeout=5.0)
        try:
            row = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='notification'"
            ).fetchone()
            if row is None:
                return None
        finally:
            conn.close()
        from src.notify.center import NotifyCenter  # noqa: PLC0415

        return NotifyCenter(sync_store_db_path)
    except Exception:  # noqa: BLE001 — notifications must never break Teams sync
        return None


def resolve_attention_notification(
    sync_store_db_path: Optional[str],
    account_id: str,
    conversation_id: str,
    trigger_message_id: int,
) -> None:
    center = _resolve_notify_center(sync_store_db_path)
    if center is None:
        return
    try:
        center.resolve_by_dedupe(attention_dedupe_key(account_id, conversation_id, trigger_message_id))
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"[teams-attention] resolve notification failed: {exc}")


def publish_attention_notification(
    sync_store_db_path: Optional[str],
    *,
    account_id: str,
    conv: dict[str, Any],
    msg: dict[str, Any],
    reason: str,
) -> None:
    center = _resolve_notify_center(sync_store_db_path)
    if center is None:
        return
    conv_id = str(conv.get("conversation_id") or "")
    message_id = int(msg["message_id"])
    conv_title = str(
        conv.get("resolved_display_name") or conv.get("display_name") or conv.get("topic") or "Teams"
    ).strip()
    sender_label = str(msg.get("sender_name") or conv_title or "Teams").strip()
    preview = str(msg.get("content_text") or "").strip().replace("\n", " ")
    if len(preview) > 120:
        preview = preview[:117] + "..."
    title = (
        f"Teams 提及待处理 · {conv_title}"
        if reason == "mention"
        else f"Teams 私聊待回复 · {sender_label}"
    )
    body = f"{sender_label}: {preview}" if preview else conv_title
    importance = str(msg.get("importance") or "").strip().lower()
    severity = "warn" if importance in ("high", "urgent") else "info"
    try:
        center.publish(
            category="action_required",
            source="teams.attention",
            severity=severity,
            dedupe_key=attention_dedupe_key(account_id, conv_id, message_id),
            title=title,
            body=body,
            payload={
                "link": {
                    "type": "route",
                    "to": "/teams",
                    "search": {"conversationId": conv_id, "messageId": message_id},
                }
            },
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"[teams-attention] publish notification failed: {exc}")


def _now_ms() -> int:
    return int(time.time() * 1000)


def _is_direct_question(chat_type: str, content_text: str) -> bool:
    if chat_type != "oneOnOne":
        return False
    text = (content_text or "").strip()
    return ("?" in text) or ("？" in text)


class TeamsAttentionEngine:
    """Creates message-level attention items and auto-resolves them on later self replies."""

    def __init__(self, repo: TeamsRepository) -> None:
        self.repo = repo

    def process_ingested_message(
        self,
        account_id: str,
        conversation_id: str,
        message_id: int,
        *,
        now_ms: Optional[int] = None,
    ) -> dict[str, int]:
        """Inspect a newly ingested message for attention triggers or auto-resolution."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        conv_id = canonical_conversation_id(conversation_id)
        conv = self.repo.get_conversation(conv_id, account_id)
        if conv is None or conv.get("ai_policy") != "enabled":
            return {"created": 0, "resolved": 0}

        msg = self.repo.get_message(conv_id, int(message_id), account_id)
        if msg is None:
            return {"created": 0, "resolved": 0}

        if msg.get("deleted_at_ms") is not None:
            # Tombstoned trigger messages should not remain open attention items
            dismissed = self.repo.close_attention_for_deleted_message(
                account_id, conv_id, int(message_id), now_ms=ts
            )
            if dismissed:
                resolve_attention_notification(
                    getattr(self.repo, "sync_store_db_path", None),
                    account_id,
                    conv_id,
                    int(message_id),
                )
            return {"created": 0, "resolved": dismissed}

        if msg.get("kind") in NON_FTS_KINDS:
            return {"created": 0, "resolved": 0}

        chat_type = str(conv.get("chat_type") or "group")

        if int(msg.get("is_from_me") or 0) == 1:
            resolved = self.auto_resolve_for_self_reply(
                account_id=account_id,
                conversation_id=conv_id,
                chat_type=chat_type,
                reply_msg=msg,
                now_ms=ts,
            )
            return {"created": 0, "resolved": resolved}

        # Do NOT create historical backlog attention items during initial sync or pre-baseline backfill
        if self.repo.is_onboarding_in_progress(account_id):
            return {"created": 0, "resolved": 0}
        baseline_ms = self.repo.get_onboarding_baseline_ms(account_id)
        if baseline_ms is not None and int(msg.get("sent_at_ms") or 0) <= baseline_ms:
            return {"created": 0, "resolved": 0}

        created = 0
        opened_reason: Optional[str] = None
        if int(msg.get("mentions_me") or 0) == 1:
            if self.repo.upsert_attention_open(
                account_id=account_id,
                conversation_id=conv_id,
                trigger_message_id=int(message_id),
                reason="mention",
                now_ms=ts,
            ):
                created += 1
                opened_reason = "mention"
        elif _is_direct_question(chat_type, str(msg.get("content_text") or "")):
            if self.repo.upsert_attention_open(
                account_id=account_id,
                conversation_id=conv_id,
                trigger_message_id=int(message_id),
                reason="direct_question",
                now_ms=ts,
            ):
                created += 1
                opened_reason = "direct_question"

        if created > 0 and opened_reason is not None:
            publish_attention_notification(
                getattr(self.repo, "sync_store_db_path", None),
                account_id=account_id,
                conv=conv,
                msg=msg,
                reason=opened_reason,
            )

        return {"created": created, "resolved": 0}

    def auto_resolve_for_self_reply(
        self,
        *,
        account_id: str,
        conversation_id: str,
        chat_type: str,
        reply_msg: dict[str, Any],
        now_ms: Optional[int] = None,
    ) -> int:
        """Auto-resolve open/snoozed attention items answered by a later ``is_from_me=1`` reply.

        - In ``oneOnOne``: any later self message resolves prior open/snoozed items.
        - In ``group`` / ``meeting`` / ``channel``: resolves only when the self reply quotes
          the trigger, replies in the same channel thread, mentions the trigger sender, or
          shares the same open ``teams_digest`` segment.
        """
        ts = _now_ms() if now_ms is None else int(now_ms)
        reply_id = int(reply_msg["message_id"])
        open_items = self.repo.list_attention(
            account_id=account_id,
            states=("open", "snoozed"),
            conversation_id=conversation_id,
            limit=200,
        )
        if not open_items:
            return 0

        quoted_id = reply_msg.get("quoted_message_id")
        reply_thread_root = reply_msg.get("thread_root_id")
        mentioned_mris = {
            normalize_mri(m.get("target_mri"))
            for m in (reply_msg.get("mentions") or [])
            if m.get("target_mri")
        }

        open_segment_ids: set[int] = set()
        for d in self.repo.list_digests(conversation_id, account_id, limit=5):
            if d.get("status") == "open":
                try:
                    members = json.loads(d.get("member_message_ids_json") or "[]")
                    if reply_id in members:
                        open_segment_ids.update(int(x) for x in members)
                except (ValueError, TypeError):
                    pass

        resolved_count = 0
        for item in open_items:
            trig_id = int(item["trigger_message_id"])
            if trig_id >= reply_id:
                continue

            should_resolve = False
            if chat_type == "oneOnOne":
                should_resolve = True
            else:
                if quoted_id is not None and int(quoted_id) == trig_id:
                    should_resolve = True
                elif reply_thread_root is not None and (
                    int(reply_thread_root) == trig_id
                    or (
                        item.get("trigger_thread_root_id") is not None
                        and int(reply_thread_root) == int(item["trigger_thread_root_id"])
                    )
                ):
                    should_resolve = True
                elif item.get("trigger_sender_mri") and normalize_mri(item["trigger_sender_mri"]) in mentioned_mris:
                    should_resolve = True
                elif trig_id in open_segment_ids:
                    should_resolve = True

            if should_resolve:
                if self.repo.mark_attention_answered(
                    int(item["id"]),
                    answered_by_message_id=reply_id,
                    account_id=account_id,
                    now_ms=ts,
                ):
                    resolved_count += 1
                    resolve_attention_notification(
                        getattr(self.repo, "sync_store_db_path", None),
                        account_id,
                        conversation_id,
                        trig_id,
                    )

        return resolved_count
