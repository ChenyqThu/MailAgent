"""配对过的手机和手机设置。和对外密钥放在同一个 ``api_auth.db``。

表用 ``CREATE TABLE IF NOT EXISTS`` 建，不参与 ``sync_store.db`` 的 ``DB_VERSION``。
"""

from __future__ import annotations

import os
import sqlite3
import time
from contextlib import closing
from dataclasses import dataclass
from typing import Optional

_DDL = """
CREATE TABLE IF NOT EXISTS phones (
    id TEXT PRIMARY KEY,          -- 手机的公钥
    name TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    added_at INTEGER NOT NULL,
    last_seen_at INTEGER
);
CREATE TABLE IF NOT EXISTS gone_phones (
    id TEXT PRIMARY KEY,          -- 断开时不在线，还不知道自己被断开的手机
    gone_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS phone_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

UNTOLD_SECONDS = 30 * 86400  # 一直没来连的手机，等这么久就不等了


@dataclass
class Phone:
    id: str
    name: str
    model: str
    added_at: int
    last_seen_at: Optional[int] = None


class PhoneStore:
    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        with closing(self._connect()) as conn:
            conn.executescript(_DDL)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=5)
        conn.row_factory = sqlite3.Row
        return conn

    def _write(self, sql: str, args: tuple) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(sql, args)

    def phones(self) -> list[Phone]:
        with closing(self._connect()) as conn:
            rows = conn.execute("SELECT * FROM phones ORDER BY added_at, id").fetchall()
        return [Phone(**row) for row in rows]

    def add(self, phone: Phone) -> None:
        self._write(
            "INSERT INTO phones (id, name, model, added_at) VALUES (?, ?, ?, ?)",
            (phone.id, phone.name, phone.model, phone.added_at),
        )

    def rename(self, phone_id: str, name: str) -> None:
        self._write("UPDATE phones SET name = ? WHERE id = ?", (name, phone_id))

    def seen(self, phone_id: str) -> int:
        now = int(time.time())
        self._write("UPDATE phones SET last_seen_at = ? WHERE id = ?", (now, phone_id))
        return now

    def remove(self, phone_id: str, told: bool) -> None:
        self._write("DELETE FROM phones WHERE id = ?", (phone_id,))
        if not told:
            self._write("INSERT OR REPLACE INTO gone_phones (id, gone_at) VALUES (?, ?)", (phone_id, int(time.time())))

    def untold(self) -> set[str]:
        """断开时不在线的手机，它们来连时才能告诉它们删掉缓存。"""
        with closing(self._connect()) as conn:
            rows = conn.execute("SELECT id FROM gone_phones WHERE gone_at > ?", (int(time.time()) - UNTOLD_SECONDS,))
            return {row["id"] for row in rows}

    def told(self, phone_id: str) -> None:
        self._write("DELETE FROM gone_phones WHERE id = ?", (phone_id,))

    def setting(self, key: str, default: str) -> str:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT value FROM phone_settings WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default

    def set_setting(self, key: str, value: str) -> None:
        self._write(
            "INSERT INTO phone_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
