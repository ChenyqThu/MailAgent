"""搜索测试用的合成邮箱：真实 schema，内容全部虚构。"""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Iterable, Optional

from src.mail.sync_store import SyncStore
from src.repository.email_repository import EmailRepository


class Mailbox:
    def __init__(self, root: Path) -> None:
        self.path = root / "sync_store.db"
        SyncStore(str(self.path))
        self.repo = EmailRepository(
            str(self.path), trigram_enabled=True, latin_trigram_enabled=True
        )

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        return conn

    def add(
        self,
        internal_id: int,
        subject: str,
        body: str = "正文占位。",
        *,
        date: str = "2026-12-20T10:00:00+00:00",
        sender: str = "nora@example.com",
        sender_name: str = "",
        to: str = "",
        thread: Optional[str] = None,
        mailbox: str = "收件箱",
        attachments: Iterable[tuple[str, str]] = (),
    ) -> int:
        now = time.time()
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO email_metadata (internal_id, message_id, thread_id, subject, sender,"
                " sender_name, to_addr, cc_addr, date_received, mailbox, sync_status, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'synced', ?, ?)",
                (internal_id, f"<{internal_id}@example.com>", thread or f"t{internal_id}",
                 subject, sender, sender_name, to, date, mailbox, now, now),
            )
            conn.execute(
                "INSERT INTO email_body (internal_id, message_id, body_markdown, body_format,"
                " fetched_at, fetched_source) VALUES (?, ?, ?, 'markdown', ?, 'test')",
                (internal_id, f"<{internal_id}@example.com>", body, now),
            )
            self.repo._upsert_body_cjk2(conn, internal_id, body)
            for filename, text in attachments:
                att_id = conn.execute(
                    "INSERT INTO email_attachment (internal_id, filename, is_inline, created_at)"
                    " VALUES (?, ?, 0, ?)",
                    (internal_id, filename, now),
                ).lastrowid
                conn.execute(
                    "INSERT INTO email_attachment_text (attachment_id, text_content, text_size_bytes,"
                    " extractor, status, created_at, updated_at) VALUES (?, ?, ?, 'test', 'extracted', ?, ?)",
                    (att_id, text, len(text), now, now),
                )
                self.repo._upsert_attachment_cjk2(conn, att_id, text, "extracted")
        return internal_id
