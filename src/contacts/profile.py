"""Contact Profile WP6：证据拼装、LLM 生成、批处理与 dream worker。"""

from __future__ import annotations

import asyncio
import json
import re
import sqlite3
import time
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Callable, Dict, Optional

from jsonschema import ValidationError, validate
from loguru import logger

from src.agents.fence import fence_email_envelope, fence_untrusted, sanitize_untrusted
from src.agents.run_log import record_agent_run
from src.config import config as app_config
from src.contacts import governance
from src.contacts import service as contact_service
from src.contacts.org_frame import (
    OrgFrame,
    department_in_frame,
    load_org_frame,
    normalize_department_path,
    render_org_frame,
)
from src.contacts.profile_config import (
    CONTACT_PROFILE_AGENT_ID,
    ContactProfileAgentConfig,
    get_contact_profile_agent_config,
)
from src.contacts.profile_prompts import (
    PROFILE_TOOL_NAME,
    PROFILE_TOOL_SCHEMA,
    build_profile_system_prompt,
)
from src.contacts.repository import ContactRepository
from src.contacts.taxonomy import CONTACT_KIND_PERSON, strip_evidence_refs
from src.kos.client import KOSClient
from src.repository.email_repository import EmailRepository

if TYPE_CHECKING:
    from src.llm_agent.client import LLMClient

PROFILE_MIN = 50
PROFILE_INCREMENTAL_MIN = 10
PROFILE_REFRESH_DAYS = 30
PROFILE_SKIP_COOLDOWN_DAYS = 7
PROFILE_FAILED_COOLDOWN_DAYS = 3
PROFILE_FRESH_SHARE = 5
PROFILE_EVIDENCE_MAIL_LIMIT = 20
PROFILE_EVIDENCE_CHAR_BUDGET = 40_000
PROFILE_KOS_REFERENCE_CHAR_BUDGET = 3_000
PROFILE_KOS_TIMEOUT_SECONDS = 5.0
PROFILE_G1_MIN_CHARS = 200
PROFILE_SUMMARY_LIST_MAX = 120
PROFILE_LAST_FIRE_KEY = "contact_profile_last_fire"
PROFILE_TICK_INTERVAL_SEC = 60


@dataclass
class ProfileEvidence:
    mode: str
    user_content: str
    mail_count: int
    substantive_chars: int
    first_internal_id: Optional[int]
    last_internal_id: Optional[int]
    internal_ids: tuple[int, ...] = ()
    teams_context_text: str = ""


def _json_dict(raw: Any) -> Dict[str, Any]:
    try:
        value = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _previous_watermark(profile: Dict[str, Any]) -> Optional[int]:
    window = profile.get("evidence_window")
    if not isinstance(window, dict):
        return None
    value = window.get("to")
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _kos_reference(
    *,
    display_name: str,
    primary_email: str,
    client: Optional[KOSClient] = None,
) -> str:
    kos = client or KOSClient(timeout_seconds=PROFILE_KOS_TIMEOUT_SECONDS)
    if not kos.configured:
        logger.debug("[contact-profile] KOS reference skipped: not configured")
        return ""
    query = " ".join(part for part in (display_name.strip(), primary_email.strip()) if part)
    if not query:
        logger.debug("[contact-profile] KOS reference skipped: empty identity query")
        return ""
    try:
        hits = kos.query(query, limit=5)
    except Exception as exc:  # noqa: BLE001 — KOS is optional background; profile must fail-open
        logger.debug(f"[contact-profile] KOS reference skipped: {exc}")
        return ""
    compact_hits = [
        {
            key: hit.get(key)
            for key in ("title", "slug", "chunk_text", "effective_date", "updated_at")
            if hit.get(key) not in (None, "")
        }
        for hit in hits
        if isinstance(hit, dict)
    ]
    if not compact_hits:
        return ""
    content = sanitize_untrusted(
        json.dumps(compact_hits, ensure_ascii=False, separators=(",", ":"))
    )
    if len(content) > PROFILE_KOS_REFERENCE_CHAR_BUDGET:
        marker = "…[truncated]"
        content = content[: PROFILE_KOS_REFERENCE_CHAR_BUDGET - len(marker)] + marker
    return fence_untrusted("KOS_REFERENCE", content)


PROFILE_TEAMS_CONTEXT_CHAR_BUDGET = 2_500


def _teams_context_reference(
    conn: sqlite3.Connection,
    *,
    contact_id: int,
    db_path: str,
) -> str:
    """Return ``<UNTRUSTED_TEAMS_MESSAGE>``-wrapped Teams history only when enabled and present."""
    import urllib.parse

    from src.skills.context import is_teams_runtime_enabled_for_sync_db
    from src.teams.public_sanitize import (
        clean_teams_public_label,
        fence_teams_untrusted,
        redact_teams_sensitive_urls,
    )

    enabled, teams_db_path = is_teams_runtime_enabled_for_sync_db(db_path, cfg=app_config)
    if not enabled or not teams_db_path:
        return ""

    emails = [
        str(r[0]).strip().lower()
        for r in conn.execute(
            "SELECT email_normalized FROM contact_email WHERE contact_id=?",
            (contact_id,),
        ).fetchall()
        if r and r[0]
    ]
    if not emails:
        return ""

    try:
        quoted = urllib.parse.quote(teams_db_path)
        tconn = sqlite3.connect(f"file:{quoted}?mode=ro", uri=True, timeout=5.0)
        tconn.row_factory = sqlite3.Row
    except sqlite3.Error as exc:
        logger.debug(f"[contact-profile] teams_store.db unavailable: {exc}")
        return ""

    try:
        has_cache = tconn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='teams_person_cache'"
        ).fetchone()
        if has_cache is None:
            return ""
        acct_row = tconn.execute(
            """
            SELECT account_id
              FROM teams_account
             WHERE auth_state != 'disconnected'
             ORDER BY updated_at_ms DESC
             LIMIT 1
            """
        ).fetchone()
        if acct_row is None or not acct_row["account_id"]:
            return ""
        active_account_id = str(acct_row["account_id"])

        ph = ",".join("?" for _ in emails)
        person_rows = tconn.execute(
            f"SELECT DISTINCT LOWER(TRIM(mri)) AS mri FROM teams_person_cache "
            f"WHERE LOWER(TRIM(email)) IN ({ph})",
            emails,
        ).fetchall()
        member_rows = tconn.execute(
            f"SELECT DISTINCT LOWER(TRIM(mri)) AS mri FROM teams_conversation_member "
            f"WHERE account_id = ? AND LOWER(TRIM(email)) IN ({ph})",
            [active_account_id, *emails],
        ).fetchall()
        mris = sorted(
            {str(r["mri"]) for r in [*person_rows, *member_rows] if r["mri"]}
        )
        if not mris:
            return ""

        m_ph = ",".join("?" for _ in mris)
        stats_row = tconn.execute(
            f"""
            SELECT COUNT(*) AS msg_count,
                   COUNT(DISTINCT m.conversation_id) AS conv_count
              FROM teams_message m
              JOIN teams_conversation c
                ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id
             WHERE m.account_id = ?
               AND LOWER(TRIM(m.sender_mri)) IN ({m_ph})
               AND m.deleted_at_ms IS NULL
               AND m.kind NOT IN ('system', 'call')
               AND c.ai_policy != 'disabled'
            """,
            [active_account_id, *mris],
        ).fetchone()
        msg_count = int(stats_row["msg_count"] or 0) if stats_row else 0
        conv_count = int(stats_row["conv_count"] or 0) if stats_row else 0
        if msg_count == 0:
            return ""

        recent_rows = tconn.execute(
            f"""
            SELECT m.conversation_id, m.message_id, m.sent_at_ms, m.content_text,
                   COALESCE(NULLIF(c.display_name, ''), NULLIF(c.topic, ''), c.chat_type) AS conv_title,
                   c.chat_type
              FROM teams_message m
              JOIN teams_conversation c
                ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id
             WHERE m.account_id = ?
               AND LOWER(TRIM(m.sender_mri)) IN ({m_ph})
               AND m.deleted_at_ms IS NULL
               AND m.kind NOT IN ('system', 'call')
               AND TRIM(m.content_text) != ''
               AND c.ai_policy != 'disabled'
             ORDER BY m.sent_at_ms DESC
             LIMIT 8
            """,
            [active_account_id, *mris],
        ).fetchall()
    except sqlite3.Error as exc:
        logger.debug(f"[contact-profile] failed reading Teams context: {exc}")
        return ""
    finally:
        tconn.close()

    lines = [f"teams_stats: messages={msg_count}, conversations={conv_count}"]
    for r in recent_rows:
        conv_title = clean_teams_public_label(
            r["conv_title"], fallback=str(r["chat_type"] or "chat")
        )
        snippet = redact_teams_sensitive_urls(str(r["content_text"] or "").strip())
        if len(snippet) > 280:
            snippet = snippet[:280] + "…"
        lines.append(f"[{conv_title}] {snippet}")
    body = "\n".join(lines)
    if len(body) > PROFILE_TEAMS_CONTEXT_CHAR_BUDGET:
        marker = "…[truncated]"
        body = body[: PROFILE_TEAMS_CONTEXT_CHAR_BUDGET - len(marker)] + marker
    return fence_teams_untrusted(body, contact_id=contact_id, source="teams")


def build_profile_evidence(
    conn: sqlite3.Connection,
    *,
    contact_id: int,
    db_path: str,
    user_email: str = "",
    self_emails: str = "",
    email_repo: Optional[EmailRepository] = None,
    full_refresh: bool = False,
    use_kos: bool = False,
    kos_client: Optional[KOSClient] = None,
) -> ProfileEvidence:
    """拼 first/incremental 两区证据；incremental 以旧 evidence_window.to 为水位。"""
    row = contact_service._require_contact(conn, contact_id)
    primary_email_row = conn.execute(
        "SELECT email_normalized FROM contact_email WHERE contact_id=? "
        "ORDER BY is_primary DESC, id ASC LIMIT 1",
        (contact_id,),
    ).fetchone()
    primary_email = str(primary_email_row[0]) if primary_email_row else ""
    existing_profile = _json_dict(row["profile_json"])
    mode = "incremental" if existing_profile and not full_refresh else "first"
    min_internal_id = _previous_watermark(existing_profile) if mode == "incremental" else None
    self_addresses = contact_service.resolve_self_addresses(
        conn, user_email=user_email, extra_raw=self_emails
    )
    authored_page = contact_service.list_contact_mail_rows(
        conn,
        contact_id,
        self_addresses=self_addresses,
        direction="from_them",
        limit=PROFILE_EVIDENCE_MAIL_LIMIT,
        min_internal_id=min_internal_id,
    )
    authored_rows = list(authored_page["rows"])
    rows = authored_rows
    if len(rows) < PROFILE_EVIDENCE_MAIL_LIMIT:
        all_page = contact_service.list_contact_mail_rows(
            conn,
            contact_id,
            self_addresses=self_addresses,
            limit=PROFILE_EVIDENCE_MAIL_LIMIT * 2,
            min_internal_id=min_internal_id,
        )
        selected_ids = {int(mail["internal_id"]) for mail in rows}
        for mail in all_page["rows"]:
            internal_id = int(mail["internal_id"])
            if internal_id in selected_ids:
                continue
            rows.append(mail)
            selected_ids.add(internal_id)
            if len(rows) >= PROFILE_EVIDENCE_MAIL_LIMIT:
                break
    per_mail_budget = PROFILE_EVIDENCE_CHAR_BUDGET // PROFILE_EVIDENCE_MAIL_LIMIT
    repo = email_repo or EmailRepository(db_path)
    envelopes: list[str] = []
    ids: list[int] = []
    substantive_chars = 0
    for mail in rows:
        internal_id = int(mail["internal_id"])
        subject = str(mail["subject"] or "")
        body = repo.get_body_markdown(internal_id, max_chars=per_mail_budget)
        if body is not None and len(body) >= per_mail_budget:
            marker = "…[truncated]"
            body = body[: max(0, per_mail_budget - len(marker))] + marker
        substantive_chars += len(subject) + len(body or "")
        envelopes.append(
            fence_email_envelope(
                internal_id=internal_id,
                subject=subject,
                sender=mail["sender"],
                date=mail["date_received"],
                body_markdown=body,
            )
        )
        ids.append(internal_id)

    sections: list[str] = []
    if use_kos:
        reference = _kos_reference(
            display_name=str(row["display_name"] or ""),
            primary_email=primary_email,
            client=kos_client,
        )
        if reference:
            sections.append("KOS REFERENCE (BACKGROUND ONLY; DO NOT CITE):\n" + reference)
    teams_context_text = _teams_context_reference(
        conn,
        contact_id=contact_id,
        db_path=db_path,
    )
    if teams_context_text:
        sections.append(
            "TEAMS CONTEXT (BACKGROUND ONLY; DO NOT CITE):\n" + teams_context_text
        )
    if mode == "incremental":
        sections.append(
            "EXISTING PROFILE (BACKGROUND ONLY; DO NOT CITE):\n"
            + json.dumps(existing_profile, ensure_ascii=False, sort_keys=True)
        )
    sections.append(
        "NEW EMAIL EVIDENCE (ONLY CITABLE REGION):\n" + "\n\n".join(envelopes)
    )
    return ProfileEvidence(
        mode=mode,
        user_content="\n\n".join(sections),
        mail_count=len(rows),
        substantive_chars=substantive_chars,
        first_internal_id=min(ids) if ids else None,
        last_internal_id=max(ids) if ids else None,
        internal_ids=tuple(ids),
        teams_context_text=teams_context_text,
    )


def _model_chain(cfg: ContactProfileAgentConfig) -> Optional[list[str]]:
    if cfg.fallback_models is not None:
        fallbacks = cfg.fallback_models
    else:
        fallbacks = [
            item.strip()
            for item in (app_config.llm_fallback_models or "").split(",")
            if item.strip()
        ]
    return (
        None
        if (not cfg.model and cfg.fallback_models is None)
        else [cfg.model or app_config.llm_model, *fallbacks]
    )


def _validate_payload(payload: Dict[str, Any], evidence: ProfileEvidence) -> Dict[str, Any]:
    validate(instance=payload, schema=PROFILE_TOOL_SCHEMA["input_schema"])
    if payload.get("skip") is True:
        reason_value = payload.get("reason")
        reason = (
            reason_value.strip()
            if isinstance(reason_value, str) and reason_value.strip()
            else "insufficient evidence"
        )
        return {"skip": True, "reason": reason[:500]}
    required_profile_keys = (
        "summary",
        "role_title",
        "formal_name",
        "department",
        "topics",
        "projects",
        "communication_style",
        "contact_info",
        "evolution",
        "contradictions",
        "evidence_window",
    )
    missing_keys = [key for key in required_profile_keys if key not in payload]
    if missing_keys:
        raise ValidationError(
            "non-skip profile is missing required fields: " + ", ".join(missing_keys)
        )
    if not str(payload.get("summary") or "").strip():
        raise ValidationError("summary is required for a non-skip profile")
    normalized = dict(payload)
    normalized.pop("skip", None)
    # schema 允许非 skip 产出带 "reason": null；分支校验后该字段不入库。
    normalized.pop("reason", None)
    normalized["evidence_window"] = {
        "from": evidence.first_internal_id,
        "to": evidence.last_internal_id,
        "mail_count": evidence.mail_count,
        "mode": evidence.mode,
    }
    encoded = json.dumps(normalized, ensure_ascii=False)
    if len(encoded) > 100_000:
        raise ValidationError("profile JSON exceeds 100000 characters")
    return normalized


def _profile_identity_evidence(
    conn: sqlite3.Connection, evidence: ProfileEvidence
) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    internal_ids = evidence.internal_ids or tuple(
        internal_id
        for internal_id in (evidence.first_internal_id, evidence.last_internal_id)
        if internal_id is not None
    )
    for internal_id in dict.fromkeys(internal_ids):
        row = conn.execute(
            "SELECT m.message_id, m.subject, b.body_markdown "
            "FROM email_metadata m LEFT JOIN email_body b ON b.internal_id=m.internal_id "
            "WHERE m.internal_id=?",
            (internal_id,),
        ).fetchone()
        if row is None:
            continue
        message_id = str(row["message_id"] or "").strip()
        body = str(row["body_markdown"] or "")
        quote = next((line.strip() for line in body.splitlines() if line.strip()), "")
        if not quote:
            quote = str(row["subject"] or "").strip()
        if message_id and quote:
            items.append({"message_id": message_id, "quote": quote[:500]})
    return items


def _create_profile_identity_suggestions(
    conn: sqlite3.Connection,
    *,
    contact_id: int,
    payload: Dict[str, Any],
    evidence: ProfileEvidence,
    now_ms: int,
    org_frame: Optional[OrgFrame] = None,
) -> int:
    """返回本次真正新建 (created=True) 的建议数。

    通知中心接线 (task 08-20-notification-center 返工): 这里**不**在 conn 仍处于外层
    事务时调用 ``governance.notify_pending_suggestion`` —— 那会与外层未提交的写锁死锁
    (governance.create_suggestion 头注)。调用方须在其 ``with ... transaction()`` 块
    退出 (commit 完成) 之后，按本函数返回值决定调用几次 notify_pending_suggestion。
    """
    frame = org_frame if org_frame is not None else load_org_frame()
    row = contact_service._require_contact(conn, contact_id)
    locks = contact_service.parse_identity_locks(row["identity_locks_json"])
    evidence_items = _profile_identity_evidence(conn, evidence)
    suggestion_evidence = evidence_items[:3]
    created_count = 0
    for field in ("role_title", "department", "formal_name"):
        value = payload.get(field)
        normalized_value = strip_evidence_refs(str(value)) if value is not None else ""
        if field == "department":
            normalized_value = normalize_department_path(normalized_value)
            current_value = normalize_department_path(row[field])
        else:
            current_value = str(row[field] or "").strip()
        if (
            not normalized_value
            or field in locks
            or normalized_value.casefold() == current_value.casefold()
        ):
            continue
        if not suggestion_evidence:
            logger.warning(
                f"[contact-profile] contact={contact_id} identity suggestion skipped: "
                f"no usable email evidence for {field}"
            )
            continue
        try:
            result = governance.create_suggestion(
                conn,
                suggestion_type="identity",
                contact_ids=[contact_id],
                payload={"field": field, "value": normalized_value},
                evidence=suggestion_evidence,
                now_ms=now_ms,
                org_frame=frame,
            )
            if result.get("created"):
                created_count += 1
        except Exception as exc:
            logger.warning(
                f"[contact-profile] contact={contact_id} identity suggestion failed "
                f"for {field}: {exc}"
            )
    return created_count


def _anchor_tokens(value: Any) -> set[str]:
    return {
        token
        for token in re.findall(r"[^\W_]+", str(value or "").casefold())
        if len(token) >= 2
    }


def _profile_matches_contact(
    payload: Dict[str, Any], row: sqlite3.Row, email_anchors: list[str]
) -> bool:
    profiled_name = payload.get("formal_name")
    if profiled_name is None or not str(profiled_name).strip():
        return True
    profiled_tokens = _anchor_tokens(profiled_name)
    signals = _anchor_tokens(row["display_name"]) | _anchor_tokens(row["formal_name"])
    for email in email_anchors:
        localpart = str(email).partition("@")[0].casefold()
        if len(localpart) >= 2:
            signals.add(localpart)
    return any(
        left == right or left in right or right in left
        for left in profiled_tokens
        for right in signals
    )


def _publish_contact_changed(contact_id: int, *, scope: str) -> None:
    """画像态落库后广播 ``contact.changed``（perf-sse-realtime R1-3）。

    🔴 只在**事务提交后**调（与 ``matter.changed`` 同纪律 —— 事件先到、DB 后提交
    会让前端 refetch 读到旧值）。lossy 总线, 吞错; 前端失效
    ``['contacts','list']`` 前缀 + ``['contacts','detail',id]``。
    """
    try:
        from src.events.publisher import safe_publish
        safe_publish(
            "contact.changed",
            data={"scope": scope, "contact_ids": [int(contact_id)]},
            source="contact-profile",
        )
    except Exception:
        pass


def _finish_skipped(
    db_path: str, contact_id: int, *, now_ms: int, reason: str, mail_count: int
) -> str:
    payload = json.dumps(
        {"reason": reason[:500], "mail_count": int(mail_count)}, ensure_ascii=False
    )
    with ContactRepository(db_path).transaction() as conn:
        row = contact_service._require_contact(conn, contact_id)
        if row["profile_json"] is not None:
            conn.execute(
                "UPDATE contact SET profile_status='ok', profile_attempted_at=?, "
                "profile_error=NULL, updated_at=? WHERE id=?",
                (now_ms, now_ms, contact_id),
            )
            logger.info(
                f"[contact-profile] contact={contact_id} kept existing profile after skip: {reason}"
            )
            result = "ok"
        else:
            conn.execute(
                "UPDATE contact SET profile_status='skipped', profile_attempted_at=?, "
                "profile_error=?, updated_at=? WHERE id=?",
                (now_ms, payload, now_ms, contact_id),
            )
            result = "skipped"
    # 提交后广播 (画像状态变化也要让打开中的 detail 面即时看到)。
    _publish_contact_changed(contact_id, scope="profile")
    return result


def _finish_failed(db_path: str, contact_id: int, *, now_ms: int, error: str) -> None:
    with ContactRepository(db_path).transaction() as conn:
        conn.execute(
            "UPDATE contact SET profile_status='failed', profile_attempted_at=?, "
            "profile_error=?, updated_at=? WHERE id=?",
            (now_ms, error[:1000], now_ms, contact_id),
        )
    _publish_contact_changed(contact_id, scope="profile")


def claim_profile_run(db_path: str, contact_id: int, *, now_ms: Optional[int] = None) -> bool:
    """原子置 running；墓碑拒绝，重复点击返回 False。hidden 有意允许手动生成。"""
    now_ms = now_ms or int(time.time() * 1000)
    with ContactRepository(db_path).transaction() as conn:
        row = contact_service._require_contact(conn, contact_id)
        if row["merged_into"] is not None:
            raise contact_service.ContactError(
                "E_CONTACT_MERGED", f"contact {contact_id} was merged"
            )
        if row["profile_status"] == "running":
            return False
        conn.execute(
            "UPDATE contact SET profile_status='running', profile_attempted_at=?, "
            "profile_error=NULL, updated_at=? WHERE id=?",
            (now_ms, now_ms, contact_id),
        )
    return True


async def generate_contact_profile(
    db_path: str,
    contact_id: int,
    *,
    cfg: Optional[ContactProfileAgentConfig] = None,
    client: Optional[LLMClient] = None,
    now_ms: Optional[int] = None,
    user_email: str = "",
    self_emails: str = "",
    full_refresh: bool = False,
) -> str:
    """生成一个画像；调用方已 claim running。所有失败 fail-closed 且不推进水位。"""
    now_ms = now_ms or int(time.time() * 1000)
    cfg = cfg or get_contact_profile_agent_config(db_path)
    org_frame = load_org_frame()
    from src.llm_agent.client import LLMCallError, LLMClient

    try:
        conn = ContactRepository(db_path).connect()
        try:
            row = contact_service._require_contact(conn, contact_id)
            mail_count_snapshot = int(row["mail_count"] or 0)
            primary_email_row = conn.execute(
                "SELECT email_normalized FROM contact_email WHERE contact_id=? "
                "ORDER BY is_primary DESC, id ASC LIMIT 1",
                (contact_id,),
            ).fetchone()
            primary_email = str(primary_email_row[0]) if primary_email_row else ""
            email_anchors = [
                str(email_row[0])
                for email_row in conn.execute(
                    "SELECT email_normalized FROM contact_email WHERE contact_id=?",
                    (contact_id,),
                ).fetchall()
            ]
            evidence = build_profile_evidence(
                conn,
                contact_id=contact_id,
                db_path=db_path,
                user_email=user_email,
                self_emails=self_emails,
                full_refresh=full_refresh,
                use_kos=cfg.use_kos,
            )
        finally:
            conn.close()
        if evidence.substantive_chars < PROFILE_G1_MIN_CHARS:
            return _finish_skipped(
                db_path,
                contact_id,
                now_ms=now_ms,
                reason="pre-LLM evidence shorter than 200 characters",
                mail_count=evidence.mail_count,
            )

        own_client = client is None
        llm = client or LLMClient()
        try:
            result = await llm.classify(
                system_blocks=[
                    {
                        "type": "text",
                        "text": build_profile_system_prompt(
                            mode=evidence.mode,
                            target_display_name=str(row["display_name"] or ""),
                            target_primary_email=primary_email,
                            target_gender=str(row["gender"] or ""),
                            custom_prompt=cfg.prompt,
                            org_frame_text=render_org_frame(org_frame),
                            teams_context_text=evidence.teams_context_text,
                        ),
                    }
                ],
                user_content=evidence.user_content,
                tool_schema=PROFILE_TOOL_SCHEMA,
                tool_name=PROFILE_TOOL_NAME,
                model_chain=_model_chain(cfg),
                usage_surface="contact_profile",
            )
        finally:
            if own_client:
                await llm.close()
        payload = _validate_payload(dict(result.tool_input or {}), evidence)
        if payload.get("skip") is True:
            return _finish_skipped(
                db_path,
                contact_id,
                now_ms=now_ms,
                reason=str(payload["reason"]),
                mail_count=evidence.mail_count,
            )
        if not _profile_matches_contact(payload, row, email_anchors):
            profiled_name = str(payload.get("formal_name") or "")[:500]
            error = json.dumps(
                {"reason": "anchor_mismatch", "profiled": profiled_name},
                ensure_ascii=False,
            )
            _finish_failed(db_path, contact_id, now_ms=now_ms, error=error)
            logger.warning(
                f"[contact-profile] contact={contact_id} anchor mismatch: {profiled_name}"
            )
            return "failed"
        encoded = json.dumps(payload, ensure_ascii=False)
        with ContactRepository(db_path).transaction() as conn:
            conn.execute(
                "UPDATE contact SET profile_json=?, profile_updated_at=?, "
                "profile_mail_count=?, profile_model=?, profile_status='ok', "
                "profile_attempted_at=?, profile_error=NULL, updated_at=? WHERE id=?",
                (
                    encoded,
                    now_ms,
                    mail_count_snapshot,
                    result.model,
                    now_ms,
                    now_ms,
                    contact_id,
                ),
            )
            try:
                created_count = _create_profile_identity_suggestions(
                    conn,
                    contact_id=contact_id,
                    payload=payload,
                    evidence=evidence,
                    now_ms=now_ms,
                    org_frame=org_frame,
                )
            except Exception as exc:
                created_count = 0
                logger.warning(
                    f"[contact-profile] contact={contact_id} identity suggestion stage "
                    f"failed: {exc}"
                )
        # 提交后广播: 画像生成完成, detail/list 即时刷新 (不等 3s 轮询)。
        _publish_contact_changed(contact_id, scope="profile")
        # 通知中心: 必须在上面的 with 块 commit 之后才能调 (否则与其写锁死锁, 见
        # governance.create_suggestion 头注); 开启自动采纳时就地自动采纳，否则逐条计次通知。
        governance.handle_new_suggestions_after_commit(db_path, created_count)
        return "ok"
    except (LLMCallError, ValidationError, ValueError, TypeError, sqlite3.Error) as exc:
        _finish_failed(db_path, contact_id, now_ms=now_ms, error=str(exc))
        logger.warning(f"[contact-profile] contact={contact_id} failed: {exc}")
        return "failed"
    except Exception as exc:  # noqa: BLE001 — fail-closed at the contact boundary
        _finish_failed(db_path, contact_id, now_ms=now_ms, error=str(exc))
        logger.warning(f"[contact-profile] contact={contact_id} failed: {exc}")
        return "failed"


def select_profile_candidates(
    conn: sqlite3.Connection, *, now_ms: int, limit: int
) -> list[sqlite3.Row]:
    """自动准入、冷却与名额分配；kind 字面量来自 taxonomy 单源。

    没画像的人保底 1/PROFILE_FRESH_SHARE 名额，其余归已有画像的人；一方用不完的让给另一方。
    """
    day_ms = 24 * 60 * 60 * 1000
    # attempted > updated 即「最近一次尝试没有产出新画像」：成功时两列写同一个时刻，
    # 跳过后保留旧画像的人 profile_status 仍是 ok，单看 status 认不出来。
    eligible = (
        "SELECT * FROM contact WHERE merged_into IS NULL AND hidden_at IS NULL "
        "AND kind = ? AND mail_count >= ? AND sent_to_count >= 1 AND NOT ("
        "  COALESCE(profile_attempted_at, 0) > COALESCE(profile_updated_at, 0) "
        "  AND profile_attempted_at > CASE WHEN profile_status = 'failed' THEN ? ELSE ? END"
        ") "
    )
    eligible_params = (
        CONTACT_KIND_PERSON,
        PROFILE_MIN,
        now_ms - PROFILE_FAILED_COOLDOWN_DAYS * day_ms,
        now_ms - PROFILE_SKIP_COOLDOWN_DAYS * day_ms,
    )
    fresh = conn.execute(
        eligible + "AND profile_updated_at IS NULL "
        "ORDER BY COALESCE(profile_attempted_at, 0) ASC, mail_count DESC, id ASC LIMIT ?",
        (*eligible_params, limit),
    ).fetchall()
    # 新增数至少按 1 计，否则计数没涨的人得分恒为 0，画像再旧也排不上。
    stale = conn.execute(
        eligible + "AND profile_updated_at IS NOT NULL AND ("
        "  mail_count - COALESCE(profile_mail_count, 0) >= ? "
        "  OR (profile_updated_at <= ? AND last_seen_at > profile_updated_at)"
        ") ORDER BY MAX(mail_count - COALESCE(profile_mail_count, 0), 1) "
        "* (? - profile_updated_at) DESC, id ASC LIMIT ?",
        (
            *eligible_params,
            PROFILE_INCREMENTAL_MIN,
            now_ms - PROFILE_REFRESH_DAYS * day_ms,
            now_ms,
            limit,
        ),
    ).fetchall()
    fresh_slots = max(-(-limit // PROFILE_FRESH_SHARE), limit - len(stale))
    picked = fresh[:fresh_slots]
    return picked + stale[: limit - len(picked)]


def clear_stale_running(conn: sqlite3.Connection, *, round_started_ms: int) -> int:
    cursor = conn.execute(
        "UPDATE contact SET profile_status='failed', "
        "profile_error='interrupted before completion', updated_at=? "
        "WHERE profile_status='running' AND profile_attempted_at < ?",
        (round_started_ms, round_started_ms),
    )
    return int(cursor.rowcount or 0)


def _batch_run_status(stats: Dict[str, int]) -> str:
    """一轮批处理的统计 → agent_run_log 的 status (9 值域子集, 判据单源)。

    skipped = 这一轮没有候选人 (「没人要更新」与「根本没跑」在记录列上必须分得开);
    「跑了 N 个人、一个都没成」判 failed 而不是 completed —— 那种情况下 completed 是
    谎报, 团队页会显示成一次正常执行, 用户看不出画像其实全挂了。
    """
    if int(stats.get("candidates", 0)) <= 0:
        return "skipped"
    if (
        int(stats.get("ran", 0)) > 0
        and int(stats.get("ok", 0)) == 0
        and int(stats.get("failed", 0)) > 0
    ):
        return "failed"
    return "completed"


def _batch_summary(stats: Dict[str, int]) -> str:
    """记录列直接显示的一行 (口径与 v72 台账读侧的三句话一致, v73 起写侧预生成)。"""
    if int(stats.get("candidates", 0)) <= 0:
        return "没有待更新画像的联系人"
    return (
        f"画像 {stats.get('ok', 0)} 人 · 跳过 {stats.get('skipped', 0)} "
        f"· 失败 {stats.get('failed', 0)}"
    )


def _skip_reason(profile_error: Optional[str]) -> str:
    """contact.profile_error 的 skip payload ({"reason":...}) → 人话; 兜底原文截断。"""
    if not profile_error:
        return ""
    try:
        parsed = json.loads(profile_error)
        if isinstance(parsed, dict) and parsed.get("reason"):
            return str(parsed["reason"])[:200]
    except (json.JSONDecodeError, TypeError):
        pass
    return str(profile_error)[:200]


def _contact_step(
    db_path: str,
    contact_id: int,
    display_name: str,
    status: str,
    *,
    round_started_ms: int,
    ms: int,
) -> Dict[str, Any]:
    """一个联系人的处理结果 → 一条 tool 步骤行 (detail 一句话, payload 带可追溯字段)。

    细节从 contact 行**读回来** (profile_model / profile_error / profile_json 由
    generate_contact_profile 的各终态分支刚写完) —— 不改 generate 的返回签名。
    读回失败只降级成没有细节的一句话, 不影响批处理。
    """
    row = None
    try:
        conn = sqlite3.connect(db_path, timeout=10.0)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT profile_model, profile_error, profile_updated_at, "
                "substr(profile_json, 1, 200) AS output_preview "
                "FROM contact WHERE id=?",
                (contact_id,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        row = None
    payload: Dict[str, Any] = {"contact_id": contact_id}
    ok: Optional[bool] = True
    if status == "ok":
        # 本轮真更新了画像 vs 证据不足但保留了既有画像 (_finish_skipped 的 ok 分支):
        # 判据是 profile_updated_at 有没有被本轮 bump —— 两者对用户是不同的事实。
        updated_this_round = bool(row) and row["profile_updated_at"] == round_started_ms
        detail = (
            f"{display_name} — 已更新画像"
            if updated_this_round
            else f"{display_name} — 保留现有画像（本轮证据不足）"
        )
        if row and row["profile_model"]:
            payload["model"] = row["profile_model"]
        if updated_this_round and row and row["output_preview"]:
            payload["output_preview"] = row["output_preview"]
    elif status == "skipped":
        ok = None  # 跳过不是失败, 不标 ✗
        reason = _skip_reason(row["profile_error"] if row else None)
        detail = f"{display_name} — 跳过（{reason}）" if reason else f"{display_name} — 跳过"
        if reason:
            payload["reason"] = reason
    else:  # failed
        ok = False
        err = (row["profile_error"] if row else None) or ""
        detail = f"{display_name} — 失败：{err[:200]}" if err else f"{display_name} — 失败"
        if err:
            payload["error"] = err[:500]
    return {
        "kind": "tool",
        "name": "generate_contact_profile",
        "detail": detail,
        "payload": payload,
        "ok": ok,
        "ms": ms,
    }


async def run_profile_batch(
    *,
    db_path: str,
    cfg: ContactProfileAgentConfig,
    now_ms: Optional[int] = None,
    generate_fn: Callable[..., Any] = generate_contact_profile,
    trigger_kind: str = "schedule",
) -> Dict[str, int]:
    round_started_ms = now_ms or int(time.time() * 1000)
    stats = {"candidates": 0, "ran": 0, "ok": 0, "skipped": 0, "failed": 0}
    steps: list[Dict[str, Any]] = []

    def _trig_step() -> Dict[str, Any]:
        return {
            "kind": "trig",
            "detail": (
                f"每日画像批 · 候选 {stats['candidates']} 人"
                f"（本轮上限 {cfg.daily_limit}）"
            ),
        }

    try:
        repo = ContactRepository(db_path)
        with repo.transaction() as conn:
            clear_stale_running(conn, round_started_ms=round_started_ms)
            candidates = select_profile_candidates(
                conn, now_ms=round_started_ms, limit=cfg.daily_limit
            )
        stats["candidates"] = len(candidates)
        for row in candidates:
            contact_id = int(row["id"])
            display_name = str(row["display_name"] or "") or f"联系人 {contact_id}"
            step_started = time.monotonic()
            try:
                if not claim_profile_run(db_path, contact_id, now_ms=round_started_ms):
                    continue
                stats["ran"] += 1
                status = await generate_fn(
                    db_path, contact_id, cfg=cfg, now_ms=round_started_ms
                )
                stats[status] += 1
            except Exception as exc:  # noqa: BLE001 — one contact never aborts the batch
                stats["failed"] += 1
                _finish_failed(db_path, contact_id, now_ms=round_started_ms, error=str(exc))
                status = "failed"
            steps.append(
                _contact_step(
                    db_path,
                    contact_id,
                    display_name,
                    status,
                    round_started_ms=round_started_ms,
                    ms=int((time.monotonic() - step_started) * 1000),
                )
            )
    except Exception as exc:
        # 批级异常 (选候选人就炸了 / 库不可写): 台账仍落一行 failed —— 团队页
        # 「记录」列必须看得见「这一轮根本没跑起来」, 否则那天就只是**没有记录**, 与
        # 「今天没到点」分不开。record_agent_run 自己吞写失败, 不会盖住原异常。
        record_agent_run(
            db_path,
            agent_id=CONTACT_PROFILE_AGENT_ID,
            started_at_ms=round_started_ms,
            status="failed",
            trigger_kind=trigger_kind,
            summary=(
                f"没跑完 · 候选 {stats['candidates']} 人，已完成 {stats['ok']} 人"
            ),
            error=str(exc),
            steps=[_trig_step(), *steps],
        )
        raise
    logger.info(
        "[contact-profile] batch candidates={} ran={} ok={} skip={} fail={}",
        stats["candidates"], stats["ran"], stats["ok"], stats["skipped"], stats["failed"],
    )
    summary = _batch_summary(stats)
    record_agent_run(
        db_path,
        agent_id=CONTACT_PROFILE_AGENT_ID,
        started_at_ms=round_started_ms,
        status=_batch_run_status(stats),
        trigger_kind=trigger_kind,
        summary=summary,
        steps=[_trig_step(), *steps, {"kind": "out", "name": "profile_batch", "detail": summary}],
    )
    return stats


def profile_slot_marker(now: datetime, fire_hour: int) -> str:
    return f"{now.strftime('%Y%m%d')}-{fire_hour:02d}"


def profile_due(now: datetime, fire_hour: int, last_marker: Optional[str]) -> bool:
    return now.hour >= fire_hour and last_marker != profile_slot_marker(now, fire_hour)


async def run_scheduled_tick(
    *,
    sync_store: Any,
    db_path: str,
    settings: Any = app_config,
    now: Optional[datetime] = None,
    run_batch_fn: Callable[..., Any] = run_profile_batch,
) -> bool:
    """一次热读 tick；行级 enabled 关闭时不跑画像。"""
    cfg = get_contact_profile_agent_config(db_path)
    if not cfg.row_exists or not cfg.enabled:
        return False
    now = now or datetime.now().astimezone()
    last_marker = sync_store.get_state(PROFILE_LAST_FIRE_KEY)
    if not profile_due(now, cfg.fire_hour, last_marker):
        return False
    marker = profile_slot_marker(now, cfg.fire_hour)
    try:
        await run_batch_fn(db_path=db_path, cfg=cfg, now_ms=int(now.timestamp() * 1000))
    finally:
        sync_store.set_state(PROFILE_LAST_FIRE_KEY, marker)
    return True


async def tick_loop(
    *,
    sync_store: Any,
    db_path: str,
    shutdown_event: Optional[asyncio.Event] = None,
    interval_sec: int = PROFILE_TICK_INTERVAL_SEC,
) -> None:
    while shutdown_event is None or not shutdown_event.is_set():
        try:
            await run_scheduled_tick(sync_store=sync_store, db_path=db_path)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"[contact-profile] tick failed: {exc}")
        try:
            if shutdown_event is None:
                await asyncio.sleep(interval_sec)
            else:
                await asyncio.wait_for(shutdown_event.wait(), timeout=interval_sec)
                break
        except asyncio.TimeoutError:
            continue


def profile_summary_from_text(summary: Any) -> Optional[str]:
    """列表行摘要的**归一 + 截断单源**: 折叠所有空白成单空格, 再截 120 字符。

    列表 SQL 已改成 `json_extract(profile_json,'$.summary')` 直接取这一段, 但归一
    留在 Python: 「先折叠空白再截 N 字符」用 SQL 的 substr 复刻不出来 (substr 先截,
    折叠后长度就短于 N), 而截断长度是对外可见的文案语义。
    """
    text = str(summary or "").replace("\r", " ").replace("\n", " ")
    text = " ".join(text.split())
    if not text:
        return None
    return text[:PROFILE_SUMMARY_LIST_MAX]


def profile_feature_configured(conn: sqlite3.Connection, *, env_enabled: bool) -> bool:
    if not env_enabled:
        return False
    try:
        row = conn.execute(
            "SELECT enabled FROM report_agent WHERE id='contact_profile_agent'"
        ).fetchone()
    except sqlite3.Error:
        return False
    return bool(row and row[0])


def _skip_meta(raw_error: Any) -> tuple[Optional[str], Optional[int]]:
    data = _json_dict(raw_error)
    if not data:
        return (str(raw_error) if raw_error else None, None)
    reason = str(data.get("reason") or "") or None
    try:
        mail_count = int(data["mail_count"]) if data.get("mail_count") is not None else None
    except (TypeError, ValueError):
        mail_count = None
    return reason, mail_count


def profile_projection(
    row: sqlite3.Row,
    *,
    configured: bool,
    org_frame: Optional[OrgFrame] = None,
) -> Dict[str, Any]:
    frame = org_frame if org_frame is not None else load_org_frame()
    document = _json_dict(row["profile_json"])
    raw_status = row["profile_status"]
    if not configured:
        state = "unconfigured"
    elif raw_status in {"running", "failed", "skipped"}:
        state = raw_status
    elif document and raw_status == "ok":
        state = "ok"
    elif int(row["mail_count"] or 0) < PROFILE_MIN:
        state = "below_threshold"
    else:
        state = "pending_batch"

    locks = contact_service.parse_identity_locks(row["identity_locks_json"])
    ignored = document.get("ignored_suggestions")
    ignored_fields = {
        str(item) for item in ignored if isinstance(ignored, list) and isinstance(item, str)
    } if isinstance(ignored, list) else set()
    current_info = _json_dict(row["contact_info_json"])
    suggested_info = document.get("contact_info")
    suggestions: list[Dict[str, Any]] = []
    candidates = (
        ("formal_name", document.get("formal_name"), row["formal_name"]),
        ("department", document.get("department"), row["department"]),
        (
            "phone",
            suggested_info.get("phone") if isinstance(suggested_info, dict) else None,
            current_info.get("phone"),
        ),
    )
    for field, value, current in candidates:
        normalized = strip_evidence_refs(str(value)) if value is not None else ""
        if field == "department":
            normalized = normalize_department_path(normalized)
            current = normalize_department_path(current)
        if (
            not normalized
            or field in ignored_fields
            or field in locks
            or normalized == str(current or "").strip()
        ):
            continue
        suggestion = {"field": field, "value": normalized}
        if (
            field == "department"
            and not frame.is_empty
            and not department_in_frame(frame, normalized)
        ):
            suggestion["out_of_frame"] = True
        suggestions.append(suggestion)

    error, attempted_mail_count = _skip_meta(row["profile_error"])
    mail_count = int(row["mail_count"] or 0)
    return {
        "document": document or None,
        "profile_json": document or None,
        "profile_updated_at": row["profile_updated_at"],
        "profile_mail_count": row["profile_mail_count"],
        "profile_model": row["profile_model"],
        "profile_status": raw_status,
        "profile_attempted_at": row["profile_attempted_at"],
        "profile_error": error,
        "attempted_mail_count": attempted_mail_count,
        "status": state,
        "profile_min": PROFILE_MIN,
        "eligible": (
            row["merged_into"] is None
            and row["hidden_at"] is None
            and row["kind"] == CONTACT_KIND_PERSON
            and mail_count >= PROFILE_MIN
            and int(row["sent_to_count"] or 0) >= 1
        ),
        "needed_mail_count": max(0, PROFILE_MIN - mail_count),
        "suggestions": suggestions,
    }


def ignore_profile_suggestion(
    conn: sqlite3.Connection, contact_id: int, *, field: str, now_ms: int
) -> None:
    row = contact_service._require_live_contact(conn, contact_id)
    document = _json_dict(row["profile_json"])
    ignored = document.get("ignored_suggestions")
    values = [str(item) for item in ignored] if isinstance(ignored, list) else []
    if field not in values:
        values.append(field)
    document["ignored_suggestions"] = values
    conn.execute(
        "UPDATE contact SET profile_json=?, updated_at=? WHERE id=?",
        (json.dumps(document, ensure_ascii=False), now_ms, contact_id),
    )


def reopen_profile_suggestion(
    conn: sqlite3.Connection, contact_id: int, *, field: str, now_ms: int
) -> None:
    """撤销「忽略」：这个字段的建议重新出现。没被忽略过时什么都不改。"""
    row = contact_service._require_live_contact(conn, contact_id)
    document = _json_dict(row["profile_json"])
    ignored = document.get("ignored_suggestions")
    values = [str(item) for item in ignored] if isinstance(ignored, list) else []
    if field not in values:
        return
    document["ignored_suggestions"] = [item for item in values if item != field]
    conn.execute(
        "UPDATE contact SET profile_json=?, updated_at=? WHERE id=?",
        (json.dumps(document, ensure_ascii=False), now_ms, contact_id),
    )
