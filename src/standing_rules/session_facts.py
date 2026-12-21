"""判定时读聊天库里会话的来源和锚点（阶段 4 契约 5.5）。

聊天库归前端主进程，这里只读：连接设 ``PRAGMA query_only``（同
``src/decisions/read_model.py`` 的读法）。会话查不到、库不存在、读失败，一律返回 None，
不重试；调用方据此让事项范围的规则不匹配（收紧批），放宽批据此按 F3 挡住。
"""

from __future__ import annotations

import os
import sqlite3
from dataclasses import dataclass
from typing import Optional

from loguru import logger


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
