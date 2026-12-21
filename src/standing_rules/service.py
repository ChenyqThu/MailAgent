"""常设规则的服务层：建、撤、列、预览、判定（阶段 4 契约第 5 到 8 节）。

🔴 放行（第 5.2 节第 6 步）：有放行规则或「本任务内」授权匹配时，先判硬性清单
   （``floors.py``），命中就记 ``floored`` 回答 ``none``；不命中记 ``allowed`` 回答 ``allow``。
   放行档只接受全局范围，「不问直接做」只给内部发信，「通常不问」必须带收件人清单。
🔴 零规则不开写事务（契约 6.2）：先用只读连接找匹配的规则，一条都没有就直接回答；
   要写记录时才 ``BEGIN IMMEDIATE``，在事务里重读规则再判，提交成功才回答。
🔴 三张表 ``standing_rule``、``standing_rule_hit``、``standing_task_grant`` 只由本包写；
   规则里没有自由文本，日志只写编号和代码，不写收件人、主题、正文（S13、S14）。
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, FrozenSet, Iterator, Optional

from loguru import logger

from src.events.publisher import safe_publish
from src.proactive.settings import load_proactive_settings
from src.services.scheduled_send import cancel_pending_releases, report_cancelled_releases
from src.standing_rules.classify import (
    derive_action_class,
    internal_domains,
    normalize_recipient,
    payload_recipient_strings,
)
from src.standing_rules.floors import (
    MailRecipients,
    ReleaseFacts,
    first_floor,
    grant_floor,
    never_sent_to,
)
from src.standing_rules.grants import (
    grant_dto,
    grant_matches,
    insert_grant,
    load_live_grants,
    note_gateway_boot,
)
from src.standing_rules.models import (
    EVALUATED_CONTEXT_MODES,
    HIT_MAX_AGE_MS,
    HIT_RETENTION_DAYS,
    MAX_ACTIVE_RULES,
    MAX_RULE_RECIPIENTS,
    RELEASABLE_ACTION_CLASSES,
    STANDING_ACTION_CLASSES,
    STANDING_FLOOR_CODES,
    STANDING_HIT_OUTCOMES,
    STANDING_RULE_CREATED_VIA,
    STANDING_RULE_LEVELS,
    STANDING_RULE_TOOLS,
    STANDING_SCOPE_KINDS,
    TASK_GRANT_TTL_MS,
)
from src.standing_rules.session_facts import (
    SessionFacts,
    read_session_facts,
    session_saw_external_content,
)

#: 服务层接受的档位。
ACCEPTED_LEVELS: tuple[str, ...] = ("deny", "ask", "allow", "allow_if")
#: 两个放行档。
RELEASE_LEVELS: tuple[str, ...] = ("allow", "allow_if")

#: 撤销的规则在列表里留多久、多久之后删（契约 3.9、12.1）。
REVOKED_RETENTION_MS = 30 * 24 * 3600 * 1000
#: 过期或撤销的「本任务内」授权多久之后删（契约 3.9）。
_GRANT_RETENTION_MS = 7 * 24 * 3600 * 1000
_HIT_RETENTION_MS = HIT_RETENTION_DAYS * 24 * 3600 * 1000
_PURGE_INTERVAL_MS = 24 * 3600 * 1000

#: 判定写事务等写锁的上限，留在 Gateway 的 2.5 秒超时之内：等不到就失败（500），Gateway
#: 出卡，不会在 Gateway 已经放弃之后才落一条记录。
EVALUATE_BUSY_TIMEOUT_MS = 2000

#: Gateway 认得、但不去问规则的两种模式；其余不认识的值按 ``untrusted_trigger``（契约 5.3）。
_NON_EVALUATED_MODES: tuple[str, ...] = ("matter_followup", "contact_governance")

_EMAIL_CLASSES = ("email.send.internal", "email.send.external")
_LEVEL_TO_OUTCOME = {"deny": "denied", "ask": "asked"}
_CREATED_REF_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")

_NONE_VERDICT: dict[str, Any] = {
    "decision": "none",
    "basis": None,
    "ruleId": None,
    "grantId": None,
    "hitId": None,
    "floor": None,
    "windowSeconds": None,
}


class StandingRuleError(Exception):
    """服务层的业务错误；``code`` 是 ``src/api/app.py`` 错误码表里的值。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class EvaluateRequest:
    """``POST /api/standing-rules/evaluate`` 的请求（契约 5.3），字段已过形状校验。"""

    tool_name: str
    context_mode: str
    phase: str
    tool_call_id: str
    session_id: Optional[int]
    agent_id: Optional[str]
    job_id: Optional[int]
    full_access: bool
    payload: Optional[dict[str, Any]]
    content_hash: Optional[str]
    idempotency_key: Optional[str]
    gateway_boot_id: Optional[str] = None
    #: Gateway 报的当轮事实（契约 5.4）；没有时按「有外部内容、有风险」算。
    facts: Optional["GatewayFacts"] = None


@dataclass(frozen=True)
class GatewayFacts:
    """判定请求里的 ``facts``（契约 5.3、5.4）。"""

    turn_external_content: bool
    memory_present: bool
    compacted: bool
    risky_content: bool

    @property
    def external_content(self) -> bool:
        # 记忆算外部内容（第 16 节 Q23 的默认值）。
        return self.turn_external_content or self.memory_present or self.compacted


def _now_ms() -> int:
    return int(time.time() * 1000)


def _commit(conn: sqlite3.Connection) -> None:
    # 单独一个函数：测试把它换成抛错的桩，验证提交失败时不回答 deny / ask。
    conn.commit()


def _resolve_self_addresses(conn: sqlite3.Connection) -> FrozenSet[str]:
    from src.contacts.service import resolve_self_addresses

    return resolve_self_addresses(conn)


def _memory_document_present() -> bool:
    # 单独一个函数：测试把它换成桩，不读真实的记忆文档。
    from src.standing_rules.session_facts import memory_document_present

    return memory_document_present()


def _resolve_chat_db_path() -> str:
    from src.chat.db import resolve_ai_chat_db_path

    return resolve_ai_chat_db_path()


def normalize_context_mode(value: Any) -> str:
    if value in EVALUATED_CONTEXT_MODES or value in _NON_EVALUATED_MODES:
        return value
    return "untrusted_trigger"


def _digest(
    action_class: str,
    level: str,
    scope_kind: str,
    scope_ref: Optional[str],
    recipients: Optional[list[str]],
) -> str:
    canonical = json.dumps(
        [action_class, level, scope_kind, scope_ref, recipients],
        ensure_ascii=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _rule_dto(row: sqlite3.Row) -> dict[str, Any]:
    recipients = json.loads(row["recipients_json"]) if row["recipients_json"] else None
    return {
        "id": row["id"],
        "action_class": row["action_class"],
        "level": row["level"],
        "scope_kind": row["scope_kind"],
        "scope_matter_id": row["scope_matter_id"],
        "scope_matter_public_id": row["scope_matter_public_id"],
        "scope_agent_id": row["scope_agent_id"],
        "recipients": recipients,
        "created_via": row["created_via"],
        "hit_count": row["hit_count"],
        "last_hit_at": row["last_hit_at"],
        "created_at": row["created_at"],
        "revoked_at": row["revoked_at"],
    }


_RULE_SELECT = (
    "SELECT r.*, m.public_id AS scope_matter_public_id FROM standing_rule r "
    "LEFT JOIN matter m ON m.id = r.scope_matter_id"
)


def _subject_of(request_json: Optional[str]) -> Optional[str]:
    if not request_json:
        return None
    try:
        subject = json.loads(request_json).get("subject")
    except (ValueError, AttributeError):
        return None
    return subject if isinstance(subject, str) else None


def _iso_utc(epoch_seconds: Optional[float]) -> Optional[str]:
    if epoch_seconds is None:
        return None
    return datetime.fromtimestamp(epoch_seconds, tz=timezone.utc).isoformat(
        timespec="milliseconds"
    )


@dataclass(frozen=True)
class _MailFacts:
    """一封信的收件人事实，给收紧类规则的「任一」匹配用。"""

    #: 规范化、去重、保序的收件人；解析不出的不在里面。
    recipients: list[str]
    any_unparsable: bool
    any_internal: bool
    any_external: bool

    @classmethod
    def of(cls, payload: Any, domains: FrozenSet[str]) -> "_MailFacts":
        out: list[str] = []
        any_unparsable = False
        for raw in payload_recipient_strings(payload):
            address = normalize_recipient(raw)
            if address is None:
                any_unparsable = True
            elif address not in out:
                out.append(address)
        internal = [a for a in out if a.rsplit("@", 1)[1] in domains]
        return cls(
            recipients=out,
            any_unparsable=any_unparsable,
            any_internal=bool(internal),
            any_external=len(internal) < len(out),
        )

    def matches_class(self, action_class: str) -> bool:
        if action_class == "email.send.internal":
            return self.any_internal
        # 外部：有外部地址、有解析不出的地址、或者没有收件人（拿不准时从严）。
        return self.any_external or self.any_unparsable or not self.recipients

    def matches_list(self, listed: set[str]) -> bool:
        # 有解析不出的地址、或没有收件人时同样算对上（拿不准时从严）。
        return (
            self.any_unparsable
            or not self.recipients
            or any(address in listed for address in self.recipients)
        )


def purge_expired(conn: sqlite3.Connection, now_ms: int) -> None:
    """删 90 天前的命中记录、撤销满 30 天的规则、过期或撤销满 7 天的授权（契约 3.9）。
    用调用方的事务。"""
    conn.execute(
        "DELETE FROM standing_rule_hit WHERE created_at < ?", (now_ms - _HIT_RETENTION_MS,)
    )
    conn.execute(
        "DELETE FROM standing_rule WHERE revoked_at IS NOT NULL AND revoked_at < ?",
        (now_ms - REVOKED_RETENTION_MS,),
    )
    grant_cutoff = now_ms - _GRANT_RETENTION_MS
    conn.execute(
        "DELETE FROM standing_task_grant WHERE (revoked_at IS NOT NULL AND revoked_at < ?) "
        "OR expires_at < ?",
        (grant_cutoff, grant_cutoff),
    )


def _release_rule_matches(
    rule: sqlite3.Row, action_class: str, recipients: Optional[MailRecipients]
) -> bool:
    """放行规则按「全部」匹配（契约 4.5）。

    类别要等于按「全部」算出的类别（全部收件人内部才是内部类）；带清单时这封信的全部收件人
    都要在清单里。只认全局范围；「不问直接做」只认内部发信，「通常不问」必须有清单，不合
    这些的行（只可能是手工改库）不匹配。不可放行类别上的放行规则照样匹配，交给 F1 挡住。
    """
    if rule["level"] not in RELEASE_LEVELS or rule["scope_kind"] != "global":
        return False
    if rule["action_class"] != action_class:
        return False
    if action_class not in RELEASABLE_ACTION_CLASSES:
        return True
    if rule["level"] == "allow" and action_class != "email.send.internal":
        return False
    listed = json.loads(rule["recipients_json"]) if rule["recipients_json"] else None
    if listed is None:
        return rule["level"] == "allow"
    if recipients is None or not recipients.addresses:
        return False
    allowed = set(listed)
    return all(address in allowed for address in recipients.addresses)


#: 每个库上次清理的时刻。清理挂在本服务的写事务里，一天最多一次。
_last_purge_ms: dict[str, int] = {}


class StandingRuleService:
    def __init__(self, db_path: str, *, chat_db_path: Optional[str] = None) -> None:
        self.db_path = str(db_path)
        self._chat_db_path = chat_db_path

    # ── 连接 ────────────────────────────────────────────────────────────────

    def _connect(self, busy_timeout_ms: int = 30000) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=busy_timeout_ms / 1000)
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout = {int(busy_timeout_ms)}")
        return conn

    @contextmanager
    def _read(self, busy_timeout_ms: int = 30000) -> Iterator[sqlite3.Connection]:
        conn = self._connect(busy_timeout_ms)
        try:
            conn.execute("PRAGMA query_only = ON")
            yield conn
        finally:
            conn.close()

    @contextmanager
    def _write(self, busy_timeout_ms: int = 30000) -> Iterator[sqlite3.Connection]:
        conn = self._connect(busy_timeout_ms)
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            _commit(conn)
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _maybe_purge(self, conn: sqlite3.Connection, now_ms: int) -> None:
        if now_ms - _last_purge_ms.get(self.db_path, 0) < _PURGE_INTERVAL_MS:
            return
        purge_expired(conn, now_ms)
        _last_purge_ms[self.db_path] = now_ms

    def _chat_db(self) -> str:
        return self._chat_db_path or _resolve_chat_db_path()

    # ── 建 ──────────────────────────────────────────────────────────────────

    def create_rule(
        self,
        *,
        action_class: str,
        level: str,
        scope_kind: str,
        scope_matter_id: Optional[int] = None,
        scope_agent_id: Optional[str] = None,
        recipients: Optional[list[str]] = None,
        created_via: str,
        created_ref: Optional[str] = None,
    ) -> dict[str, Any]:
        if level not in STANDING_RULE_LEVELS:
            raise StandingRuleError("E_INVALID_ARG", "level: unknown value")
        if level not in ACCEPTED_LEVELS:
            raise StandingRuleError("E_RULE_LEVEL_NOT_ALLOWED", "level: not accepted yet")
        if action_class not in STANDING_ACTION_CLASSES:
            raise StandingRuleError("E_INVALID_ARG", "action_class: unknown value")
        if scope_kind not in STANDING_SCOPE_KINDS:
            raise StandingRuleError("E_INVALID_ARG", "scope_kind: unknown value")
        if scope_kind == "global" and (scope_matter_id is not None or scope_agent_id is not None):
            raise StandingRuleError("E_INVALID_ARG", "scope: global takes no matter or agent")
        if scope_kind == "matter" and (scope_matter_id is None or scope_agent_id is not None):
            raise StandingRuleError("E_INVALID_ARG", "scope_matter_id: required for matter scope")
        if scope_kind == "agent" and (scope_agent_id is None or scope_matter_id is not None):
            raise StandingRuleError("E_INVALID_ARG", "scope_agent_id: required for agent scope")
        if scope_agent_id is not None and not 1 <= len(scope_agent_id) <= 128:
            raise StandingRuleError("E_INVALID_ARG", "scope_agent_id: length 1 to 128")
        if created_via not in STANDING_RULE_CREATED_VIA:
            raise StandingRuleError("E_INVALID_ARG", "created_via: unknown value")
        if created_ref is not None and not _CREATED_REF_RE.match(created_ref):
            raise StandingRuleError("E_INVALID_ARG", "created_ref: must be a tool call id")
        normalized = self._normalize_rule_recipients(action_class, recipients)
        if level in RELEASE_LEVELS:
            if action_class not in RELEASABLE_ACTION_CLASSES:
                raise StandingRuleError(
                    "E_RULE_LEVEL_NOT_ALLOWED", "level: this action class cannot be released"
                )
            if scope_kind != "global":
                raise StandingRuleError(
                    "E_INVALID_ARG", "scope_kind: release levels only take the global scope"
                )
            if level == "allow" and action_class != "email.send.internal":
                raise StandingRuleError(
                    "E_INVALID_ARG", "level: allow is only for email.send.internal"
                )
            if level == "allow_if" and not normalized:
                raise StandingRuleError("E_INVALID_ARG", "recipients: required for allow_if")

        scope_ref: Optional[str] = None
        if scope_kind == "matter":
            scope_ref = str(scope_matter_id)
        elif scope_kind == "agent":
            scope_ref = scope_agent_id
        digest = _digest(action_class, level, scope_kind, scope_ref, normalized)
        now = _now_ms()

        with self._write() as conn:
            if scope_kind == "matter" and not self._matter_exists(conn, scope_matter_id):
                raise StandingRuleError("E_INVALID_ARG", "scope_matter_id: matter not found")
            if scope_kind == "agent" and not self._agent_exists(conn, scope_agent_id):
                raise StandingRuleError("E_INVALID_ARG", "scope_agent_id: agent not found")
            if level == "allow_if":
                # 清单里每个外部地址都要过 F5：本人给它发过信（契约 4.5、7.3）。
                self_addresses = _resolve_self_addresses(conn)
                domains = internal_domains(self_addresses)
                for index, raw in enumerate(recipients or []):
                    address = normalize_recipient(raw)
                    if address is None or address.rsplit("@", 1)[1] in domains:
                        continue
                    if never_sent_to(conn, [address], self_addresses):
                        raise StandingRuleError(
                            "E_INVALID_ARG", f"recipients[{index}]: never written to this address"
                        )
            duplicate = conn.execute(
                "SELECT id FROM standing_rule WHERE digest = ? AND revoked_at IS NULL", (digest,)
            ).fetchone()
            if duplicate is not None:
                raise StandingRuleError("E_RULE_DUPLICATE", "an identical rule already exists")
            (active,) = conn.execute(
                "SELECT COUNT(*) FROM standing_rule WHERE revoked_at IS NULL"
            ).fetchone()
            if active >= MAX_ACTIVE_RULES:
                raise StandingRuleError("E_RULE_LIMIT", "too many active rules")
            cursor = conn.execute(
                "INSERT INTO standing_rule (action_class, level, scope_kind, scope_matter_id, "
                "scope_agent_id, recipients_json, digest, created_via, created_ref, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    action_class,
                    level,
                    scope_kind,
                    scope_matter_id,
                    scope_agent_id,
                    json.dumps(normalized) if normalized is not None else None,
                    digest,
                    created_via,
                    created_ref,
                    now,
                    now,
                ),
            )
            rule_id = int(cursor.lastrowid)
            self._maybe_purge(conn, now)
            row = conn.execute(f"{_RULE_SELECT} WHERE r.id = ?", (rule_id,)).fetchone()
        logger.info(f"[standing-rules] rule {rule_id} created ({action_class}, {level})")
        safe_publish(
            "standing_rule.changed",
            data={"rule_id": rule_id, "change": "created"},
            source="standing-rules",
        )
        return _rule_dto(row)

    @staticmethod
    def _normalize_rule_recipients(
        action_class: str, recipients: Optional[list[str]]
    ) -> Optional[list[str]]:
        if not recipients:
            return None
        if action_class not in _EMAIL_CLASSES:
            raise StandingRuleError("E_INVALID_ARG", "recipients: only for email classes")
        out: list[str] = []
        for index, raw in enumerate(recipients):
            address = normalize_recipient(raw)
            if address is None:
                # 不在消息里回显地址原文。
                raise StandingRuleError("E_INVALID_ARG", f"recipients[{index}]: invalid address")
            if address not in out:
                out.append(address)
        if len(out) > MAX_RULE_RECIPIENTS:
            raise StandingRuleError(
                "E_INVALID_ARG", f"recipients: at most {MAX_RULE_RECIPIENTS} addresses"
            )
        return sorted(out)

    @staticmethod
    def _matter_exists(conn: sqlite3.Connection, matter_id: Optional[int]) -> bool:
        row = conn.execute(
            "SELECT 1 FROM matter WHERE id = ? AND deleted_at IS NULL", (matter_id,)
        ).fetchone()
        return row is not None

    @staticmethod
    def _agent_exists(conn: sqlite3.Connection, agent_id: Optional[str]) -> bool:
        try:
            row = conn.execute("SELECT 1 FROM report_agent WHERE id = ?", (agent_id,)).fetchone()
        except sqlite3.OperationalError:
            return False
        return row is not None

    # ── 撤 ──────────────────────────────────────────────────────────────────

    def revoke_rule(self, rule_id: int) -> tuple[dict[str, Any], list[str]]:
        """撤销规则，同一个事务里撤回它放行过、还在排队的信（契约第 8 节）。幂等。"""
        now = _now_ms()
        newly_revoked = False
        cancelled = []
        with self._write() as conn:
            row = conn.execute(
                "SELECT id, revoked_at FROM standing_rule WHERE id = ?", (rule_id,)
            ).fetchone()
            if row is None:
                raise StandingRuleError("E_NOT_FOUND", "rule not found")
            if row["revoked_at"] is None:
                newly_revoked = True
                conn.execute(
                    "UPDATE standing_rule SET revoked_at = ?, updated_at = ? WHERE id = ?",
                    (now, now, rule_id),
                )
                hit_ids = [
                    hit["id"]
                    for hit in conn.execute(
                        "SELECT id FROM standing_rule_hit WHERE rule_id = ? AND outcome = 'allowed'",
                        (rule_id,),
                    )
                ]
                if hit_ids:
                    cancelled = cancel_pending_releases(conn, hit_ids, "rule_revoked", now / 1000)
                self._maybe_purge(conn, now)
            rule = conn.execute(f"{_RULE_SELECT} WHERE r.id = ?", (rule_id,)).fetchone()
        if cancelled:
            report_cancelled_releases(self.db_path, cancelled)
        if newly_revoked:
            logger.info(f"[standing-rules] rule {rule_id} revoked (cancelled={len(cancelled)})")
            safe_publish(
                "standing_rule.changed",
                data={"rule_id": rule_id, "change": "revoked"},
                source="standing-rules",
            )
        return _rule_dto(rule), [item.schedule_id for item in cancelled]

    # ── 列 ──────────────────────────────────────────────────────────────────

    def list_rules(self) -> dict[str, Any]:
        since = _now_ms() - REVOKED_RETENTION_MS
        with self._read() as conn:
            live = conn.execute(
                f"{_RULE_SELECT} WHERE r.revoked_at IS NULL ORDER BY r.id DESC"
            ).fetchall()
            revoked = conn.execute(
                f"{_RULE_SELECT} WHERE r.revoked_at IS NOT NULL AND r.revoked_at >= ? "
                "ORDER BY r.revoked_at DESC, r.id DESC",
                (since,),
            ).fetchall()
        return {"items": [_rule_dto(r) for r in live], "revoked": [_rule_dto(r) for r in revoked]}

    def list_hits(
        self,
        *,
        rule_id: Optional[int] = None,
        grant_id: Optional[int] = None,
        outcome: Optional[str] = None,
        before: Optional[int] = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        if outcome is not None and outcome not in STANDING_HIT_OUTCOMES:
            raise StandingRuleError("E_INVALID_ARG", "outcome: unknown value")
        clauses: list[str] = []
        params: list[Any] = []
        for column, value in (("h.rule_id", rule_id), ("h.grant_id", grant_id), ("h.outcome", outcome)):
            if value is not None:
                clauses.append(f"{column} = ?")
                params.append(value)
        if before is not None:
            clauses.append("h.id < ?")
            params.append(before)
        where = f"WHERE {' AND '.join(clauses)} " if clauses else ""
        with self._read() as conn:
            rows = conn.execute(
                "SELECT h.*, q.status AS send_status, q.cancel_reason AS send_cancel_reason, "
                "q.send_at AS send_at, q.request_json AS send_request_json "
                "FROM standing_rule_hit h "
                "LEFT JOIN email_scheduled_send q ON q.schedule_id = h.schedule_id "
                f"{where}ORDER BY h.id DESC LIMIT ?",
                (*params, limit + 1),
            ).fetchall()
        has_more = len(rows) > limit
        rows = rows[:limit]
        items = [
            {
                "id": row["id"],
                "basis": row["basis"],
                "rule_id": row["rule_id"],
                "grant_id": row["grant_id"],
                "outcome": row["outcome"],
                "floor_code": row["floor_code"],
                "action_class": row["action_class"],
                "tool_name": row["tool_name"],
                "context_mode": row["context_mode"],
                "session_id": row["session_id"],
                "agent_id": row["agent_id"],
                "job_id": row["job_id"],
                "tool_call_id": row["tool_call_id"],
                "recipients": json.loads(row["recipients_json"]) if row["recipients_json"] else None,
                "consumed_at": row["consumed_at"],
                "schedule_id": row["schedule_id"],
                "created_at": row["created_at"],
                "send_status": row["send_status"],
                "cancel_reason": row["send_cancel_reason"],
                "send_at": _iso_utc(row["send_at"]),
                "subject": _subject_of(row["send_request_json"]),
            }
            for row in rows
        ]
        return {
            "items": items,
            "has_more": has_more,
            "next_cursor": items[-1]["id"] if has_more and items else None,
        }

    # ── 预览（只读）──────────────────────────────────────────────────────────

    def preview(
        self,
        *,
        tool_name: Optional[str] = None,
        action_class: Optional[str] = None,
        recipients: Optional[list[str]] = None,
        session_id: Optional[int] = None,
        agent_id: Optional[str] = None,
    ) -> dict[str, Any]:
        if tool_name is not None and tool_name not in STANDING_RULE_TOOLS:
            raise StandingRuleError("E_INVALID_ARG", "tool_name: not a rule tool")
        if action_class is not None and action_class not in STANDING_ACTION_CLASSES:
            raise StandingRuleError("E_INVALID_ARG", "action_class: unknown value")
        if tool_name is None and action_class is None:
            raise StandingRuleError("E_INVALID_ARG", "tool_name or action_class is required")
        if (
            tool_name is not None
            and action_class is not None
            and action_class not in STANDING_RULE_TOOLS[tool_name]
        ):
            raise StandingRuleError("E_INVALID_ARG", "action_class: does not match tool_name")

        session = read_session_facts(self._chat_db(), session_id) if session_id is not None else None
        with self._read() as conn:
            if action_class is None:
                assert tool_name is not None
                if tool_name == "email_prepare_send":
                    domains = internal_domains(_resolve_self_addresses(conn))
                    action_class = derive_action_class(tool_name, {"to": recipients or []}, domains)
                else:
                    action_class = STANDING_RULE_TOOLS[tool_name][0]
            assert action_class is not None
            scopes: list[dict[str, Any]] = [
                {
                    "scope_kind": "global",
                    "scope_matter_id": None,
                    "scope_matter_public_id": None,
                    "scope_agent_id": None,
                }
            ]
            matter_id = session.anchored_matter_id if session is not None else None
            if matter_id is not None:
                matter = conn.execute(
                    "SELECT public_id FROM matter WHERE id = ? AND deleted_at IS NULL", (matter_id,)
                ).fetchone()
                if matter is not None:
                    scopes.append(
                        {
                            "scope_kind": "matter",
                            "scope_matter_id": matter_id,
                            "scope_matter_public_id": matter["public_id"],
                            "scope_agent_id": None,
                        }
                    )
            if agent_id is not None and self._agent_exists(conn, agent_id):
                scopes.append(
                    {
                        "scope_kind": "agent",
                        "scope_matter_id": None,
                        "scope_matter_public_id": None,
                        "scope_agent_id": agent_id,
                    }
                )
        suggested: list[str] = []
        if action_class in _EMAIL_CLASSES:
            for raw in recipients or []:
                address = normalize_recipient(raw)
                if address is not None and address not in suggested:
                    suggested.append(address)
            suggested = suggested[:MAX_RULE_RECIPIENTS]
        floors = (
            list(STANDING_FLOOR_CODES[1:])
            if action_class in RELEASABLE_ACTION_CLASSES
            else ["class_not_releasable"]
        )
        if action_class == "email.send.internal":
            levels = list(ACCEPTED_LEVELS)
        elif action_class == "email.send.external":
            levels = ["deny", "ask", "allow_if"]
        else:
            levels = ["deny", "ask"]
        return {
            "action_class": action_class,
            "levels": levels,
            "scopes": scopes,
            "suggested_recipients": suggested,
            "floors": floors,
        }

    # ── 判定 ────────────────────────────────────────────────────────────────

    def evaluate(self, req: EvaluateRequest) -> dict[str, Any]:
        """契约 5.2 的第 1 到 7 步。返回回答的 ``data``（驼峰）。"""
        if req.gateway_boot_id:
            note_gateway_boot(req.gateway_boot_id)
        mode = normalize_context_mode(req.context_mode)
        if mode not in EVALUATED_CONTEXT_MODES or req.tool_name not in STANDING_RULE_TOOLS:
            return dict(_NONE_VERDICT)
        is_email = req.tool_name == "email_prepare_send"
        candidate_classes = STANDING_RULE_TOOLS[req.tool_name]
        now = _now_ms()

        # 只读阶段：一条候选规则或授权都没有就直接回答，不开写事务（契约 6.2）。等锁的上限同
        # 写阶段：超过 Gateway 的 2.5 秒它已经出卡，这里不该再等下去。
        with self._read(EVALUATE_BUSY_TIMEOUT_MS) as conn:
            rules = self._load_live_rules(conn, candidate_classes)
            grants = (
                load_live_grants(
                    conn,
                    session_id=req.session_id,
                    gateway_boot_id=req.gateway_boot_id,
                    now_ms=now,
                )
                if is_email
                else []
            )
            if not rules and not grants:
                return dict(_NONE_VERDICT)
            self_addresses = _resolve_self_addresses(conn) if is_email else frozenset()
        domains = internal_domains(self_addresses)
        action_class = derive_action_class(req.tool_name, req.payload, domains)
        if action_class is None:
            return dict(_NONE_VERDICT)
        mail = _MailFacts.of(req.payload, domains) if is_email else None
        recipients = MailRecipients.of(req.payload) if is_email else None
        session_cache: dict[str, Optional[SessionFacts]] = {}

        def session() -> Optional[SessionFacts]:
            if "facts" not in session_cache:
                session_cache["facts"] = read_session_facts(self._chat_db(), req.session_id)
            return session_cache["facts"]

        def release_of(
            rules: list[sqlite3.Row], grants: list[sqlite3.Row]
        ) -> Optional[tuple[str, int, list[str]]]:
            # 恢复那一轮不放行（契约 5.6）；收紧类规则先判（第 4、5 步）。
            if req.phase == "resume":
                return None
            return self._release_candidate(rules, grants, action_class, recipients)

        decided = self._decide(rules, req, mail, session)
        release = None if decided is not None else release_of(rules, grants)
        if decided is None and release is None:
            return dict(_NONE_VERDICT)

        # 放行要用的事实在开写事务之前算好（读聊天库、记忆文档不占写锁）。
        facts: Optional[ReleaseFacts] = None
        window: Optional[int] = None
        if release is not None:
            facts = self._release_facts(req, mode, action_class, recipients, session)
            window = int(load_proactive_settings(self.db_path)["rule_send_window_seconds"])

        # 写阶段：在事务里重读规则和授权再判（只读阶段之后可能被撤销），提交成功才回答。
        inserted: Optional[dict[str, Any]] = None
        with self._write(EVALUATE_BUSY_TIMEOUT_MS) as conn:
            rules = self._load_live_rules(conn, candidate_classes)
            grants = (
                load_live_grants(
                    conn,
                    session_id=req.session_id,
                    gateway_boot_id=req.gateway_boot_id,
                    now_ms=now,
                )
                if is_email
                else []
            )
            decided = self._decide(rules, req, mail, session)
            if decided is not None:
                level, rule_id, decided_class = decided
                verdict = {
                    **_NONE_VERDICT,
                    "decision": level,
                    "basis": "rule",
                    "ruleId": rule_id,
                }
                hit_id, inserted = self._record_once(
                    conn,
                    req,
                    mode,
                    outcome=_LEVEL_TO_OUTCOME[level],
                    basis="rule",
                    ref_id=rule_id,
                    action_class=decided_class,
                    mail=mail,
                    floor_code=None,
                    now=now,
                )
                verdict["hitId"] = hit_id
            else:
                release = release_of(rules, grants)
                if release is None or facts is None:
                    return dict(_NONE_VERDICT)
                basis, ref_id, f5_addresses = release
                floor = first_floor(
                    conn,
                    facts,
                    f5_addresses=f5_addresses,
                    internal=domains,
                    self_addresses=self_addresses,
                    now_ms=now,
                )
                verdict = {
                    **_NONE_VERDICT,
                    "basis": basis,
                    "ruleId": ref_id if basis == "rule" else None,
                    "grantId": ref_id if basis == "task_grant" else None,
                }
                if floor is not None:
                    hit_id, inserted = self._record_once(
                        conn,
                        req,
                        mode,
                        outcome="floored",
                        basis=basis,
                        ref_id=ref_id,
                        action_class=action_class,
                        mail=mail,
                        floor_code=floor,
                        now=now,
                    )
                    verdict.update(hitId=hit_id, floor=floor)
                else:
                    allowed = self._record_allowed(
                        conn, req, mode, basis=basis, ref_id=ref_id,
                        action_class=action_class, mail=mail, now=now,
                    )
                    if allowed is None:
                        return dict(_NONE_VERDICT)
                    hit_id, inserted = allowed
                    verdict.update(decision="allow", hitId=hit_id, windowSeconds=window)
            if inserted is not None:
                self._maybe_purge(conn, now)
        if inserted is not None:
            logger.info(
                f"[standing-rules] hit {verdict['hitId']} basis={verdict['basis']} "
                f"rule={verdict['ruleId']} grant={verdict['grantId']} "
                f"outcome={inserted['outcome']} floor={verdict['floor']} tool={req.tool_name}"
            )
            safe_publish(
                "standing_rule.hit",
                data={
                    "hit_id": verdict["hitId"],
                    "rule_id": verdict["ruleId"],
                    "grant_id": verdict["grantId"],
                    "outcome": inserted["outcome"],
                },
                source="standing-rules",
            )
        return verdict

    def _release_facts(
        self,
        req: EvaluateRequest,
        mode: str,
        action_class: str,
        recipients: Optional[MailRecipients],
        session: Callable[[], Optional[SessionFacts]],
    ) -> ReleaseFacts:
        """F2、F3、F4、F6 要用的事实。F4 的后端一层不依赖 Gateway 报的值（契约 5.4）。"""
        gateway = req.facts
        external = (
            gateway is None
            or gateway.external_content
            or session_saw_external_content(self._chat_db(), req.session_id)
            or _memory_document_present()
        )
        return ReleaseFacts(
            action_class=action_class,
            context_mode=mode,
            session=session(),
            external_content=external,
            risky_content=gateway is None or gateway.risky_content,
            mail=recipients,
        )

    @staticmethod
    def _release_candidate(
        rules: list[sqlite3.Row],
        grants: list[sqlite3.Row],
        action_class: str,
        recipients: Optional[MailRecipients],
    ) -> Optional[tuple[str, int, list[str]]]:
        """``(依据, 规则或授权编号, 要过 F5 的地址)``；规则优先于授权（契约 5.2 第 6 步）。"""
        mail_addresses = list(recipients.addresses) if recipients is not None else []
        for rule in rules:
            if _release_rule_matches(rule, action_class, recipients):
                f5 = list(mail_addresses)
                if rule["level"] == "allow_if" and rule["recipients_json"]:
                    f5 += [a for a in json.loads(rule["recipients_json"]) if a not in f5]
                return "rule", int(rule["id"]), f5
        addresses = recipients.addresses if recipients is not None else ()
        for grant in grants:
            if grant_matches(grant, action_class, addresses):
                return "task_grant", int(grant["id"]), mail_addresses
        return None

    def _record_once(
        self,
        conn: sqlite3.Connection,
        req: EvaluateRequest,
        mode: str,
        *,
        outcome: str,
        basis: str,
        ref_id: int,
        action_class: str,
        mail: Optional[_MailFacts],
        floor_code: Optional[str],
        now: int,
    ) -> tuple[int, Optional[dict[str, Any]]]:
        """``denied``、``asked``、``floored`` 同一个调用只记一条、只计一次数（契约 5.6）。"""
        existing = conn.execute(
            "SELECT id FROM standing_rule_hit WHERE tool_call_id = ? AND outcome = ? "
            "AND IFNULL(session_id, -1) = IFNULL(?, -1) AND IFNULL(job_id, -1) = IFNULL(?, -1)",
            (req.tool_call_id, outcome, req.session_id, req.job_id),
        ).fetchone()
        if existing is not None:
            return int(existing["id"]), None
        hit_id = self._insert_hit(
            conn, req, mode, outcome=outcome, basis=basis, ref_id=ref_id,
            action_class=action_class, mail=mail, floor_code=floor_code, now=now,
        )
        return hit_id, {"outcome": outcome}

    def _record_allowed(
        self,
        conn: sqlite3.Connection,
        req: EvaluateRequest,
        mode: str,
        *,
        basis: str,
        ref_id: int,
        action_class: str,
        mail: Optional[_MailFacts],
        now: int,
    ) -> Optional[tuple[int, Optional[dict[str, Any]]]]:
        """写 ``allowed`` 记录；返回 None 时回答 ``none``（不放行）。

        放行必须能和实际发出的内容绑定：没有内容哈希或幂等键不放行。同一个幂等键已有仍然
        有效（同一内容、没用过、没过 5 分钟）的记录时返回同一个编号（契约 5.6）；已有但已
        失效的，唯一索引不让再插，也不放行。
        """
        if not req.content_hash or not req.idempotency_key:
            return None
        existing = conn.execute(
            "SELECT id, content_hash, consumed_at, created_at FROM standing_rule_hit "
            "WHERE idempotency_key = ? AND outcome = 'allowed'",
            (req.idempotency_key,),
        ).fetchone()
        if existing is not None:
            reusable = (
                existing["content_hash"] == req.content_hash
                and existing["consumed_at"] is None
                and now - int(existing["created_at"]) <= HIT_MAX_AGE_MS
            )
            return (int(existing["id"]), None) if reusable else None
        hit_id = self._insert_hit(
            conn, req, mode, outcome="allowed", basis=basis, ref_id=ref_id,
            action_class=action_class, mail=mail, floor_code=None, now=now,
        )
        if basis == "task_grant":
            conn.execute(
                "UPDATE standing_task_grant SET use_count = use_count + 1, last_used_at = ? "
                "WHERE id = ?",
                (now, ref_id),
            )
        return hit_id, {"outcome": "allowed"}

    @staticmethod
    def _insert_hit(
        conn: sqlite3.Connection,
        req: EvaluateRequest,
        mode: str,
        *,
        outcome: str,
        basis: str,
        ref_id: int,
        action_class: str,
        mail: Optional[_MailFacts],
        floor_code: Optional[str],
        now: int,
    ) -> int:
        cursor = conn.execute(
            "INSERT INTO standing_rule_hit (basis, rule_id, grant_id, outcome, floor_code, "
            "action_class, tool_name, context_mode, session_id, agent_id, job_id, tool_call_id, "
            "recipients_json, content_hash, idempotency_key, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                basis,
                ref_id if basis == "rule" else None,
                ref_id if basis == "task_grant" else None,
                outcome,
                floor_code,
                action_class,
                req.tool_name,
                mode,
                req.session_id,
                req.agent_id,
                req.job_id,
                req.tool_call_id,
                json.dumps(mail.recipients) if mail is not None else None,
                req.content_hash,
                req.idempotency_key,
                now,
            ),
        )
        if basis == "rule":
            conn.execute(
                "UPDATE standing_rule SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?",
                (now, ref_id),
            )
        return int(cursor.lastrowid)

    # ── 「本任务内」授权（契约第 9 节）──────────────────────────────────────────

    def create_task_grant(
        self,
        *,
        session_id: int,
        context_mode: str,
        source_tool_call_id: str,
        gateway_boot_id: str,
        payload: dict[str, Any],
        facts: GatewayFacts,
    ) -> dict[str, Any]:
        """Gateway 在人批准、发送成功之后调。过 F1、F2、F3、F4、F6 才建（契约 9.4 第 2 步）。"""
        note_gateway_boot(gateway_boot_id)
        with self._read() as conn:
            domains = internal_domains(_resolve_self_addresses(conn))
        action_class = derive_action_class("email_prepare_send", payload, domains)
        recipients = MailRecipients.of(payload)
        req = EvaluateRequest(
            tool_name="email_prepare_send",
            context_mode=context_mode,
            phase="first",
            tool_call_id=source_tool_call_id,
            session_id=session_id,
            agent_id=None,
            job_id=None,
            full_access=False,
            payload=payload,
            content_hash=None,
            idempotency_key=None,
            gateway_boot_id=gateway_boot_id,
            facts=facts,
        )
        floor = grant_floor(
            self._release_facts(
                req,
                normalize_context_mode(context_mode),
                action_class or "",
                recipients,
                lambda: read_session_facts(self._chat_db(), session_id),
            )
        )
        if floor is not None:
            logger.info(f"[standing-rules] task grant refused (session={session_id}, floor={floor})")
            raise StandingRuleError("E_CONFLICT", f"task grant refused: {floor}")
        now = _now_ms()
        with self._write() as conn:
            grant_id = insert_grant(
                conn,
                session_id=session_id,
                action_class=action_class or "",
                recipients=list(recipients.addresses),
                gateway_boot_id=gateway_boot_id,
                source_tool_call_id=source_tool_call_id,
                now_ms=now,
                ttl_ms=TASK_GRANT_TTL_MS,
            )
            self._maybe_purge(conn, now)
            row = conn.execute(
                "SELECT * FROM standing_task_grant WHERE id = ?", (grant_id,)
            ).fetchone()
        logger.info(f"[standing-rules] task grant {grant_id} created (session={session_id})")
        return {
            "grantId": grant_id,
            "actionClass": row["action_class"],
            "recipients": json.loads(row["recipients_json"]),
            "expiresAt": row["expires_at"],
        }

    def list_task_grants(self) -> dict[str, Any]:
        """有效的授权（未撤销、未过期），新的在前。"""
        with self._read() as conn:
            rows = conn.execute(
                "SELECT * FROM standing_task_grant WHERE revoked_at IS NULL AND expires_at > ? "
                "ORDER BY id DESC",
                (_now_ms(),),
            ).fetchall()
        return {"items": [grant_dto(row) for row in rows]}

    def revoke_task_grant(self, grant_id: int) -> tuple[dict[str, Any], list[str]]:
        """撤销授权，同一个事务里撤回它放行过、还在排队的信（契约第 8 节、9.5）。幂等。"""
        now = _now_ms()
        newly_revoked = False
        cancelled = []
        with self._write() as conn:
            row = conn.execute(
                "SELECT id, revoked_at FROM standing_task_grant WHERE id = ?", (grant_id,)
            ).fetchone()
            if row is None:
                raise StandingRuleError("E_NOT_FOUND", "task grant not found")
            if row["revoked_at"] is None:
                newly_revoked = True
                conn.execute(
                    "UPDATE standing_task_grant SET revoked_at = ? WHERE id = ?", (now, grant_id)
                )
                hit_ids = [
                    hit["id"]
                    for hit in conn.execute(
                        "SELECT id FROM standing_rule_hit WHERE grant_id = ? AND outcome = 'allowed'",
                        (grant_id,),
                    )
                ]
                if hit_ids:
                    cancelled = cancel_pending_releases(conn, hit_ids, "grant_revoked", now / 1000)
                self._maybe_purge(conn, now)
            grant = conn.execute(
                "SELECT * FROM standing_task_grant WHERE id = ?", (grant_id,)
            ).fetchone()
        if cancelled:
            report_cancelled_releases(self.db_path, cancelled)
        if newly_revoked:
            logger.info(f"[standing-rules] task grant {grant_id} revoked (cancelled={len(cancelled)})")
        return grant_dto(grant), [item.schedule_id for item in cancelled]

    @staticmethod
    def _load_live_rules(conn: sqlite3.Connection, classes: tuple[str, ...]) -> list[sqlite3.Row]:
        """有效、档位在服务层接受范围内的规则。"""
        class_marks = ", ".join("?" for _ in classes)
        level_marks = ", ".join("?" for _ in ACCEPTED_LEVELS)
        return conn.execute(
            "SELECT id, action_class, level, scope_kind, scope_matter_id, scope_agent_id, "
            "recipients_json FROM standing_rule WHERE revoked_at IS NULL "
            f"AND action_class IN ({class_marks}) AND level IN ({level_marks}) ORDER BY id",
            (*classes, *ACCEPTED_LEVELS),
        ).fetchall()

    @staticmethod
    def _decide(
        rules: list[sqlite3.Row],
        req: EvaluateRequest,
        mail: Optional[_MailFacts],
        session: Callable[[], Optional[SessionFacts]],
    ) -> Optional[tuple[str, int, str]]:
        """``("deny" | "ask", 规则编号, 规则的类别)``，或 None（回答 ``none``）。「不做」优先。

        ``rules`` 已按工具能映射到的类别取出；邮件之外的工具只有一个类别，到这里都对得上。

        🔴 收紧类规则对邮件用「任一」匹配：有任一收件人是内部地址，内部类规则对上；有任一
           外部或解析不出的地址、或没有收件人，外部类规则对上；带清单时任一收件人在清单里就
           对上。一封混合收件人的信两类规则都可能命中。理由是「不给某人发信」不能因为抄送里
           多加一个人就失效。放行方向相反，要「全部」：全部内部才算内部
           （``classify.derive_action_class``），全部收件人都在清单里才放行
           （``_release_rule_matches``）。两种语义不能合并。放行档的规则在这里一律跳过。
        """
        matched: dict[str, list[tuple[int, str]]] = {"deny": [], "ask": []}
        for rule in rules:
            if rule["level"] not in matched:
                continue
            if mail is not None and not mail.matches_class(rule["action_class"]):
                continue
            if rule["scope_kind"] == "matter":
                facts = session()
                if facts is None or facts.anchored_matter_id != rule["scope_matter_id"]:
                    continue
            elif rule["scope_kind"] == "agent":
                if req.agent_id is None or req.agent_id != rule["scope_agent_id"]:
                    continue
            elif rule["scope_kind"] != "global":
                continue
            if rule["recipients_json"]:
                if mail is None or not mail.matches_list(set(json.loads(rule["recipients_json"]))):
                    continue
            matched[rule["level"]].append((rule["id"], rule["action_class"]))
        if matched["deny"]:
            rule_id, action_class = min(matched["deny"])
            return "deny", rule_id, action_class
        # 恢复那一轮只认「不做」（契约 5.6）；完全授权打开时「先问我」不生效（契约 5.2、Q10）。
        if req.phase == "resume" or req.full_access:
            return None
        if matched["ask"]:
            rule_id, action_class = min(matched["ask"])
            return "ask", rule_id, action_class
        return None
