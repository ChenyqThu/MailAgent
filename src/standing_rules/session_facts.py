"""判定时读聊天库里会话的来源、锚点和外部内容标记（阶段 4 契约 5.4、5.5）。

聊天库归前端主进程，这里只读：连接设 ``PRAGMA query_only``（同
``src/decisions/read_model.py`` 的读法）。会话查不到、库不存在、读失败，一律返回 None，
不重试；调用方据此让事项范围的规则不匹配（收紧批），放宽批据此按 F3 挡住。

``session_saw_external_content`` 是 F4 的后端一层，不依赖 Gateway 报的值；判断不了时
一律为真。
"""

from __future__ import annotations

import os
import sqlite3
from dataclasses import dataclass
from typing import Optional

from loguru import logger

from src.standing_rules.models import RULE_CLEAN_TOOLS


@dataclass(frozen=True)
class SessionFacts:
    origin: Optional[str]
    anchor_type: Optional[str]
    anchor_id: Optional[int]

    @property
    def anchored_matter_id(self) -> Optional[int]:
        if self.anchor_type == "matter" and isinstance(self.anchor_id, int):
            return self.anchor_id
        return None


def read_session_facts(chat_db_path: str, session_id: Optional[int]) -> Optional[SessionFacts]:
    if session_id is None:
        return None
    # 库不存在时不 connect（connect 会在那个位置建一个空库）。
    if not os.path.exists(chat_db_path):
        return None
    try:
        # 不用 mode=ro：只读 URI 读不到前端还没 checkpoint 的 WAL（同 read_model）。
        conn = sqlite3.connect(chat_db_path, timeout=2.0)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA query_only = ON")
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(ai_chat_sessions)")}
            if not {"origin", "anchor_type", "anchor_id"} <= columns:
                return None
            row = conn.execute(
                "SELECT origin, anchor_type, anchor_id FROM ai_chat_sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error as exc:
        logger.warning(f"[standing-rules] 读会话 {session_id} 失败: {type(exc).__name__}")
        return None
    if row is None:
        return None
    anchor_id = row["anchor_id"]
    return SessionFacts(
        origin=row["origin"],
        anchor_type=row["anchor_type"],
        anchor_id=anchor_id if isinstance(anchor_id, int) else None,
    )


def session_saw_external_content(chat_db_path: str, session_id: Optional[int]) -> bool:
    """这个会话里出现过外部内容（契约 5.4 后端一层的第 1、2、4 项，记忆标记也算）。

    任一成立即为真：没有会话编号；库不存在、读失败；会话表没有
    ``external_content_at``、``memory_context_at`` 两列（聊天库还没升到 v35）；会话查不到；
    两列任一非空；这个会话的 ``chat_tool_call`` 里有工具名不在 ``RULE_CLEAN_TOOLS`` 的行。
    """
    if session_id is None or not os.path.exists(chat_db_path):
        return True
    clean = tuple(RULE_CLEAN_TOOLS)
    marks = ", ".join("?" for _ in clean)
    try:
        conn = sqlite3.connect(chat_db_path, timeout=2.0)
        try:
            conn.execute("PRAGMA query_only = ON")
            columns = {row[1] for row in conn.execute("PRAGMA table_info(ai_chat_sessions)")}
            if not {"external_content_at", "memory_context_at"} <= columns:
                return True
            row = conn.execute(
                "SELECT external_content_at, memory_context_at FROM ai_chat_sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if row is None or row[0] is not None or row[1] is not None:
                return True
            # 编辑消息会级联删掉审计行，所以这一项只是补充，粘性标记才是主判据。
            unclean = conn.execute(
                "SELECT 1 FROM chat_tool_call t JOIN ai_chat_messages m ON m.id = t.message_id "
                f"WHERE m.session_id = ? AND t.tool_name NOT IN ({marks}) LIMIT 1",
                (session_id, *clean),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error as exc:
        logger.warning(f"[standing-rules] 读会话 {session_id} 的外部内容标记失败: {type(exc).__name__}")
        return True
    return unclean is not None


def memory_document_present() -> bool:
    """记忆文档当前会被注入（契约 5.4 后端一层的第 3 项）。

    条件和 ``/chat/config`` 给 ``memorySummary`` 的相同，共用 ``injected_memory_text``。
    读 ``.env``、设置或记忆文档失败时按「有」算。
    """
    try:
        from dotenv import dotenv_values

        from src.api.deps import get_env_file_path, get_settings
        from src.api.routers.chat import injected_memory_text

        env_path = get_env_file_path()
        env_vals = (dotenv_values(env_path) or {}) if env_path else {}
        _raw, text = injected_memory_text(env_vals, get_settings())
    except Exception as exc:  # noqa: BLE001 — 判断不了时为真
        logger.warning(f"[standing-rules] 读记忆文档失败: {type(exc).__name__}")
        return True
    return bool(text)
