"""信号写入（`matter_intake`，阶段 2 契约 3.1、3.2）。

新邮件、新 Teams 消息各写一行信号，记下写入时就能算好的规则事实（`facts_json`），之后
由 `ProactiveWorker` 按规则预筛、批量分诊。本模块只管写入。

🔴 两个写入函数都不抛：同步主流程调用它们，异常外泄会把已同步的邮件改成失败。撞上
`dedupe_key` 什么都不做，其余异常只记一条 warning。
🔴 `facts_json` 只放布尔、枚举和编号，不放正文、主题、显示名：它会进分诊的消息属性行。
🔴 一次写入只做一次插入和至多三条只读查询（契约 3.1）—— 它跑在每一封邮件的同步路径上。
"""

from __future__ import annotations

import json
import sqlite3
import time
from email.utils import getaddresses
from typing import Any, Iterable, Mapping

from loguru import logger

from src.contacts.scanner import kind_for_address
from src.contacts.service import resolve_self_addresses
from src.mail.email_address import derive_sender_email, normalize_email
from src.mail.mailbox_semantics import is_sent_mailbox

from .models import MatterIntakeSourceKind, MatterPriority
from .repository import MatterRepository
from .resource_identity import (
    EMAIL_PROVIDER,
    TEAMS_PROVIDER,
    email_resource_key,
    thread_resource_key,
)

#: 早于这个时长的消息不写信号；排队超过这个时长的信号在每日清理里转 `expired`。
INTAKE_MAX_AGE_MS = 48 * 60 * 60 * 1000
#: 规则事实里每组事项编号最多取几个。
FACT_MATTER_IDS_LIMIT = 5
FACTS_VERSION = 1

#: 「进行中事项」（契约 3.2，同 `worker.py` 的判据）。
_OPEN_MATTER = "m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled')"


def record_email_intake(
    db_path: Any, email_obj: Any, internal_id: int, *, llm_expected: bool
) -> bool:
    """给一封新同步进来的邮件写一行信号，返回是否新写了一行。

    本函数自己判的「不写入」：发件箱；收到时刻早于 48 小时前。其余情形由调用方判、
    不调用本函数（契约 3.1）：同步历史邮件补录的行、草稿、关了 AI 分类的自定义文件夹。
    """
    try:
        return _record_email_intake(db_path, email_obj, int(internal_id), bool(llm_expected))
    except Exception as exc:  # noqa: BLE001 — 见模块头注：信号写入失败不许影响同步
        logger.warning(f"[matter-intake] email intake failed internal_id={internal_id}: {exc}")
        return False


def record_teams_intake(
    sync_db_path: Any,
    *,
    account_id: str,
    conversation_id: str,
    message_id: Any,
    occurred_at: int,
    thread_key: str | None,
    facts: Mapping[str, Any],
) -> bool:
    """给一条新入库的 Teams 消息写一行信号，返回是否新写了一行。

    ``facts`` 是调用方从 Teams 库算好的六项：``direct_to_me``、``mention``、``watched``、
    ``importance_high``、``teams_chat_type``、``teams_trigger_reason``，其余键丢弃（免得
    把文字带进 `facts_json`）。事项相关的事实（会话关联的事项、其中的 p0）在这里从同步库
    算。本函数自己判的「不写入」只有发送时刻早于 48 小时前；会话策略、系统消息、自己发
    的、初次同步这些由调用方判。
    """
    try:
        return _record_teams_intake(
            sync_db_path,
            account_id=str(account_id),
            conversation_id=str(conversation_id),
            message_id=str(message_id),
            occurred_at=int(occurred_at),
            thread_key=thread_key,
            facts=facts,
        )
    except Exception as exc:  # noqa: BLE001 — 同上
        logger.warning(
            f"[matter-intake] teams intake failed conversation={conversation_id} "
            f"message={message_id}: {exc}"
        )
        return False


def intake_resource(source_kind: str, source_ref: str) -> dict[str, str]:
    """信号对应的资料身份 ``{provider, kind, external_key}``（契约 2.2 的 `source_resource_json`
    与 3.7 的「归入」共用这一份）。

    Teams 单条消息的锚点是 ``msg:{cid}/{mid}``，按 `normalize_resource_key` 它只能挂在
    ``kind='doc'`` 上。
    """
    if source_kind == MatterIntakeSourceKind.EMAIL.value:
        return {
            "provider": EMAIL_PROVIDER,
            "kind": "email",
            "external_key": email_resource_key(int(source_ref)),
        }
    _account_id, conversation_id, message_id = source_ref.rsplit("|", 2)
    return {
        "provider": TEAMS_PROVIDER,
        "kind": "doc",
        "external_key": f"msg:{conversation_id}/{message_id}",
    }


def _now_ms() -> int:
    return int(time.time() * 1000)


def _addresses(raw: Any) -> set[str]:
    return {
        email
        for _name, addr in getaddresses([str(raw or "")])
        if (email := normalize_email(addr)) is not None
    }


def _capped(ids: Iterable[int]) -> list[int]:
    return sorted(set(ids))[:FACT_MATTER_IDS_LIMIT]


def _insert(
    conn: sqlite3.Connection,
    *,
    source_kind: str,
    source_ref: str,
    dedupe_key: str,
    thread_key: str | None,
    occurred_at: int,
    facts: Mapping[str, Any],
    now: int,
) -> bool:
    cursor = conn.execute(
        "INSERT OR IGNORE INTO matter_intake "
        "(source_kind, source_ref, dedupe_key, thread_key, occurred_at, facts_json, "
        "created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        (
            source_kind,
            source_ref,
            dedupe_key,
            thread_key,
            occurred_at,
            json.dumps(facts, ensure_ascii=False, separators=(",", ":")),
            now,
            now,
        ),
    )
    conn.commit()
    return cursor.rowcount == 1


def _record_email_intake(
    db_path: Any, email_obj: Any, internal_id: int, llm_expected: bool
) -> bool:
    if is_sent_mailbox(getattr(email_obj, "mailbox", None)):
        return False
    now = _now_ms()
    occurred_at = int(email_obj.date.timestamp() * 1000)
    if occurred_at < now - INTAKE_MAX_AGE_MS:
        return False

    sender = derive_sender_email(getattr(email_obj, "sender", None))
    to_addresses = _addresses(getattr(email_obj, "to", ""))
    cc_addresses = _addresses(getattr(email_obj, "cc", ""))
    thread_id = str(getattr(email_obj, "thread_id", "") or "").strip()
    thread_key = thread_resource_key(thread_id) if thread_id else None

    conn = MatterRepository(db_path).connect()
    try:
        self_addresses = resolve_self_addresses(conn)
        contact = (
            conn.execute(
                "SELECT c.id, c.kind, c.kind_locked_at FROM contact_email ce "
                "JOIN contact c ON c.id = ce.contact_id WHERE ce.email_normalized=?",
                (sender,),
            ).fetchone()
            if sender
            else None
        )
        contact_id = int(contact["id"]) if contact else None
        # 一条查询取两条腿：订阅了该线程的事项（同 new_watcher_hooks 的线程订阅查询）、
        # 发件人是其干系人的事项（同 worker 的 email_normalized / contact_id 两条腿）。
        legs = conn.execute(
            "SELECT 'thread' AS leg, m.id, m.priority, NULL AS tier FROM resource r "
            "JOIN matter_resource mr ON mr.resource_id = r.id "
            "JOIN matter m ON m.id = mr.matter_id "
            "WHERE r.provider=? AND r.external_key=? AND r.kind='thread' "
            f"AND mr.deleted_at IS NULL AND mr.sub_state='active' AND {_OPEN_MATTER} "
            "UNION ALL "
            "SELECT 'stakeholder' AS leg, m.id, m.priority, ms.tier FROM matter_stakeholder ms "
            "JOIN matter m ON m.id = ms.matter_id "
            f"WHERE ms.deleted_at IS NULL AND {_OPEN_MATTER} "
            "AND (ms.email_normalized=? OR (? IS NOT NULL AND ms.contact_id=?))",
            (EMAIL_PROVIDER, thread_key, sender, contact_id, contact_id),
        ).fetchall()

        if sender and sender in self_addresses:
            sender_kind = "self"
        elif contact is not None and contact["kind_locked_at"] is not None:
            sender_kind = str(contact["kind"])
        elif sender:
            sender_kind = kind_for_address(sender)
        else:
            sender_kind = "person"
        direct_to_me = bool(to_addresses & self_addresses)
        thread_ids = [int(row["id"]) for row in legs if row["leg"] == "thread"]
        stake_rows = [row for row in legs if row["leg"] == "stakeholder"]
        facts = {
            "v": FACTS_VERSION,
            "sender_kind": sender_kind,
            "direct_to_me": direct_to_me,
            "cc_only": not direct_to_me and bool(cc_addresses & self_addresses),
            "mention": False,
            "watched": False,
            "importance_high": bool(getattr(email_obj, "is_important", False)),
            "thread_subscribed_matter_ids": _capped(thread_ids),
            "stakeholder_matter_ids": _capped(int(row["id"]) for row in stake_rows),
            "core_stakeholder_matter_ids": _capped(
                int(row["id"]) for row in stake_rows if row["tier"] == "core"
            ),
            "linked_matter_ids": [],
            "p0_matter_ids": _capped(
                int(row["id"]) for row in legs if row["priority"] == MatterPriority.P0.value
            ),
            "teams_chat_type": None,
            "teams_trigger_reason": None,
            "llm_expected": llm_expected,
        }
        return _insert(
            conn,
            source_kind=MatterIntakeSourceKind.EMAIL.value,
            source_ref=str(internal_id),
            dedupe_key=f"email:{internal_id}",
            thread_key=thread_key,
            occurred_at=occurred_at,
            facts=facts,
            now=now,
        )
    finally:
        conn.close()


def _record_teams_intake(
    sync_db_path: Any,
    *,
    account_id: str,
    conversation_id: str,
    message_id: str,
    occurred_at: int,
    thread_key: str | None,
    facts: Mapping[str, Any],
) -> bool:
    now = _now_ms()
    if occurred_at < now - INTAKE_MAX_AGE_MS:
        return False

    # 惰性 import：`src.teams` 包的 __init__ 会拉起 TeamsRepository，而后者是本函数的调用方。
    from src.teams.normalizer import canonical_conversation_id

    cid = canonical_conversation_id(conversation_id)
    thread_prefix = f"thread:{cid}/"
    conn = MatterRepository(sync_db_path).connect()
    try:
        linked = conn.execute(
            "SELECT DISTINCT m.id, m.priority FROM resource r "
            "JOIN matter_resource mr ON mr.resource_id = r.id "
            "JOIN matter m ON m.id = mr.matter_id "
            "WHERE r.provider=? AND r.kind='thread' AND mr.deleted_at IS NULL "
            f"AND {_OPEN_MATTER} "
            "AND (r.external_key=? OR substr(r.external_key, 1, ?)=?)",
            (TEAMS_PROVIDER, f"conv:{cid}", len(thread_prefix), thread_prefix),
        ).fetchall()
        chat_type = facts.get("teams_chat_type")
        trigger_reason = facts.get("teams_trigger_reason")
        record = {
            "v": FACTS_VERSION,
            "sender_kind": "person",
            "direct_to_me": bool(facts.get("direct_to_me")),
            "cc_only": False,
            "mention": bool(facts.get("mention")),
            "watched": bool(facts.get("watched")),
            "importance_high": bool(facts.get("importance_high")),
            "thread_subscribed_matter_ids": [],
            "stakeholder_matter_ids": [],
            "core_stakeholder_matter_ids": [],
            "linked_matter_ids": _capped(int(row["id"]) for row in linked),
            "p0_matter_ids": _capped(
                int(row["id"]) for row in linked if row["priority"] == MatterPriority.P0.value
            ),
            "teams_chat_type": str(chat_type) if chat_type is not None else None,
            "teams_trigger_reason": str(trigger_reason) if trigger_reason is not None else None,
            "llm_expected": False,
        }
        return _insert(
            conn,
            source_kind=MatterIntakeSourceKind.TEAMS.value,
            source_ref=f"{account_id}|{cid}|{message_id}",
            dedupe_key=f"teams:{account_id}:{cid}:{message_id}",
            thread_key=thread_key,
            occurred_at=occurred_at,
            facts=record,
            now=now,
        )
    finally:
        conn.close()
