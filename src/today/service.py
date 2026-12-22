"""Single write boundary for local, per-message reply decisions.

An operation owns only IDs in the submitted snapshot. Undo deletes only its own
rows, so a later dismissal cannot be undone by an older UI action.
"""
from __future__ import annotations

import sqlite3
import time
import uuid
from typing import Literal

from src.api.schemas.strict import is_strict_sqlite_id


def dismiss_replies(db_path: str, internal_ids: list[int]) -> dict:
    if not internal_ids or any(not is_strict_sqlite_id(i) for i in internal_ids):
        raise ValueError("internalIds must contain positive SQLite int64 integer IDs")
    ids = sorted(set(internal_ids))
    operation_id = str(uuid.uuid4())
    with sqlite3.connect(db_path, timeout=30) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("BEGIN IMMEDIATE")
        for iid in ids:
            conn.execute(
                """INSERT INTO today_reply_dismissal (internal_id, operation_id, dismissed_at)
                   SELECT internal_id, ?, ? FROM email_metadata WHERE internal_id = ?
                   ON CONFLICT(internal_id) DO UPDATE SET
                     operation_id=excluded.operation_id, dismissed_at=excluded.dismissed_at""",
                (operation_id, time.time(), iid),
            )
    return {"operationId": operation_id}


def undo_dismissal(db_path: str, operation_id: str) -> dict:
    with sqlite3.connect(db_path, timeout=30) as conn:
        conn.execute("DELETE FROM today_reply_dismissal WHERE operation_id = ?", (operation_id,))
    return {"operationId": operation_id}


#: 「需要留意」里两种没做成的行，各自把忽略时刻记在自己的结果字段里：重跑会写新的结果，
#: 忽略跟着失效，下一次没做成照常出现。
_FAILURE_ROWS = {
    "run": (
        "async_jobs", "job_id", "result_json",
        "job_type = 'agent_run' AND status NOT IN ('queued', 'running', 'succeeded')",
    ),
    "dispatch": ("matter_item_dispatch", "id", "error_json", "state = 'failed'"),
}


def set_failure_dismissed(
    db_path: str, source: Literal["run", "dispatch"], row_id: int, dismissed: bool
) -> bool:
    """忽略（或取消忽略）一条没做成的运行或派发。没有这一行、或它不是没做成的，返回 False。"""
    table, key, column, failed = _FAILURE_ROWS[source]
    value = (
        f"json_set(COALESCE({column}, '{{}}'), '$.dismissed_at', ?)"
        if dismissed
        else f"json_remove({column}, '$.dismissed_at')"
    )
    params = (time.time(), row_id) if dismissed else (row_id,)
    with sqlite3.connect(db_path, timeout=30) as conn:
        cursor = conn.execute(
            f"UPDATE {table} SET {column} = {value} WHERE {key} = ? AND {failed}", params
        )
    return cursor.rowcount == 1
