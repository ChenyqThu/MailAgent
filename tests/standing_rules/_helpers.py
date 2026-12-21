"""常设规则测试的共用数据和小工具（夹具在同目录的 conftest.py）。测试数据全部虚构。"""

from __future__ import annotations

import sqlite3
import time
from typing import Any, Optional

from src.standing_rules.service import EvaluateRequest, StandingRuleService

SELF = "me@corp.example.test"
INTERNAL = "ann@corp.example.test"
INTERNAL_2 = "bob@corp.example.test"
EXTERNAL = "carol@partner.example.test"


def add_session(
    chat_db_path: str, *, origin: Optional[str] = None, anchor_type: str = "general",
    anchor_id: Optional[int] = None,
) -> int:
    conn = sqlite3.connect(chat_db_path)
    cur = conn.execute(
        "INSERT INTO ai_chat_sessions (title, origin, anchor_type, anchor_id) VALUES (?, ?, ?, ?)",
        ("会话", origin, anchor_type, anchor_id),
    )
    conn.commit()
    conn.close()
    return int(cur.lastrowid)


def add_matter(db_path: str, public_id: str = "MAT-T-1", *, deleted: bool = False) -> int:
    now = int(time.time() * 1000)
    conn = sqlite3.connect(db_path)
    cur = conn.execute(
        "INSERT INTO matter (public_id, title, created_at, updated_at, deleted_at) "
        "VALUES (?, '测试事项', ?, ?, ?)",
        (public_id, now, now, now if deleted else None),
    )
    conn.commit()
    conn.close()
    return int(cur.lastrowid)


def add_agent(db_path: str, agent_id: str = "agent-a") -> str:
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT INTO report_agent (id, type, enabled, title) VALUES (?, 'custom', 1, '助手')",
        (agent_id,),
    )
    conn.commit()
    conn.close()
    return agent_id


def rows(db_path: str, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def count(db_path: str, table: str) -> int:
    return rows(db_path, f"SELECT COUNT(*) AS n FROM {table}")[0]["n"]


def make_rule(svc: StandingRuleService, **overrides: Any) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "action_class": "email.send.internal",
        "level": "deny",
        "scope_kind": "global",
        "created_via": "settings",
    }
    fields.update(overrides)
    return svc.create_rule(**fields)


def email_request(**overrides: Any) -> EvaluateRequest:
    fields: dict[str, Any] = {
        "tool_name": "email_prepare_send",
        "context_mode": "manual_chat",
        "phase": "first",
        "tool_call_id": "call-1",
        "session_id": None,
        "agent_id": None,
        "job_id": None,
        "full_access": False,
        "payload": {"to": [INTERNAL], "cc": [], "bcc": [], "internalId": None},
        "content_hash": "a" * 64,
        "idempotency_key": "idem-1",
    }
    fields.update(overrides)
    return EvaluateRequest(**fields)


def tool_request(tool_name: str, payload: Any = None, **overrides: Any) -> EvaluateRequest:
    fields: dict[str, Any] = {
        "tool_name": tool_name,
        "payload": payload,
        "content_hash": None,
        "idempotency_key": None,
    }
    fields.update(overrides)
    return email_request(**fields)
