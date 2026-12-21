"""「本任务内」授权（阶段 4 契约第 9 节）：表 ``standing_task_grant`` 的读写。

一条授权只对一个对话会话、一次 Gateway 启动、批准时那组收件人的子集、4 小时有效。
建、用、撤都经 ``StandingRuleService``，本模块只放用调用方连接的 SQL 和纯函数。
授权行只存会话、类别、收件人、启动编号、来源调用编号和时刻，不存任何被批准的参数。
"""

from __future__ import annotations

import json
import sqlite3
import threading
from typing import Any, Optional

#: 最近一次判定或建授权请求带来的 Gateway 启动编号。``send-approved`` 绑定授权放行的记录时
#: 拿它和授权行比：Gateway 重启后编号变了，旧授权放行的记录不能再用（契约 10.6）。
#: 只在本进程内存里；serve-api 自己重启后为空，此时授权放行的记录一律绑不上（不放行）。
_boot_lock = threading.Lock()
_current_boot_id: Optional[str] = None


def note_gateway_boot(boot_id: str) -> None:
    global _current_boot_id
    with _boot_lock:
        _current_boot_id = boot_id


def current_gateway_boot() -> Optional[str]:
    with _boot_lock:
        return _current_boot_id


def grant_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "session_id": row["session_id"],
        "action_class": row["action_class"],
        "recipients": json.loads(row["recipients_json"]),
        "source_tool_call_id": row["source_tool_call_id"],
        "created_at": row["created_at"],
        "expires_at": row["expires_at"],
        "use_count": row["use_count"],
        "last_used_at": row["last_used_at"],
        "revoked_at": row["revoked_at"],
    }


def load_live_grants(
    conn: sqlite3.Connection,
    *,
    session_id: Optional[int],
    gateway_boot_id: Optional[str],
    now_ms: int,
) -> list[sqlite3.Row]:
    """同会话、同启动编号、未过期、未撤销的授权。没有会话编号或启动编号时为空。"""
    if session_id is None or not gateway_boot_id:
        return []
    return conn.execute(
        "SELECT id, action_class, recipients_json FROM standing_task_grant "
        "WHERE session_id = ? AND gateway_boot_id = ? AND revoked_at IS NULL "
        "AND expires_at > ? ORDER BY id",
        (session_id, gateway_boot_id, now_ms),
    ).fetchall()


def grant_matches(grant: sqlite3.Row, action_class: str, addresses: tuple[str, ...]) -> bool:
    """类别相同，并且这封信的全部收件人都在授权的收件人里（子集）。没有收件人不算。"""
    if grant["action_class"] != action_class or not addresses:
        return False
    granted = set(json.loads(grant["recipients_json"]))
    return all(address in granted for address in addresses)


def insert_grant(
    conn: sqlite3.Connection,
    *,
    session_id: int,
    action_class: str,
    recipients: list[str],
    gateway_boot_id: str,
    source_tool_call_id: str,
    now_ms: int,
    ttl_ms: int,
) -> int:
    cursor = conn.execute(
        "INSERT INTO standing_task_grant (session_id, action_class, recipients_json, "
        "gateway_boot_id, source_tool_call_id, created_at, expires_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            session_id,
            action_class,
            json.dumps(sorted(recipients)),
            gateway_boot_id,
            source_tool_call_id,
            now_ms,
            now_ms + ttl_ms,
        ),
    )
    return int(cursor.lastrowid)
