"""Trigram / CJK2 index switches, CJK2 writes, and projection helpers for EmailRepository."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from typing import Optional

from src.repository.cjk_bigram import extract_cjk_bigrams
from src.repository.email_models import _IN_CHUNK_SIZE


class _EmailSearchTrigramMixin:
    """Trigram / CJK2 index switches, CJK2 writes, and projection helpers."""

    @property
    def trigram_enabled(self) -> bool:
        """T7 CJK trigram 路由是否启用。

        构造时显式传了 ``trigram_enabled=`` → 直用；否则懒读
        ``config.search_trigram_enabled``（Phase A G-A6 起默认 True；读 config 失败 /
        缺必填 env → 退回 False，保证无 .env 的测试 / CLI 上下文不炸）。
        """
        if self._trigram_enabled_override is not None:
            return self._trigram_enabled_override
        try:
            from src.config import config as _config
            return bool(getattr(_config, "search_trigram_enabled", False))
        except Exception:
            return False

    @property
    def latin_trigram_enabled(self) -> bool:
        """PR2: 含 CJK 混合 query 中 >=3 字符拉丁 token 的双 lane 开关。

        构造时显式传了 ``latin_trigram_enabled=`` → 直用；否则懒读
        ``config.search_latin_trigram_enabled``（默认 True；读 config 失败 → False，
        镜像 ``trigram_enabled`` 的降级语义）。仅在 trigram 路由内生效
        （``trigram_enabled=True`` 且裸查含 CJK）；trigram 总开关关闭时整个
        trigram 路由不存在，本开关无意义。
        """
        if self._latin_trigram_enabled_override is not None:
            return self._latin_trigram_enabled_override
        try:
            from src.config import config as _config
            return bool(getattr(_config, "search_latin_trigram_enabled", False))
        except Exception:
            return False

    def _cjk2_ready(self, conn: sqlite3.Connection) -> bool:
        """2 字 CJK bigram 并行 FTS5 表是否已完成存量回填并就绪。"""
        try:
            row = conn.execute(
                "SELECT value FROM sync_state WHERE key = 'cjk2_backfill_done'"
            ).fetchone()
            if not row or row[0] != "1":
                return False
            tbl = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='email_body_fts_cjk2'"
            ).fetchone()
            return tbl is not None
        except sqlite3.OperationalError:
            return False

    @staticmethod
    def _upsert_body_cjk2(
        conn: sqlite3.Connection, internal_id: int, body_markdown: Optional[str]
    ) -> None:
        """写入或更新单封邮件的 CJK 2-gram 索引行（缺少 v75 表时静默降级）。"""
        try:
            meta = conn.execute(
                "SELECT subject, sender FROM email_metadata WHERE internal_id = ?",
                (internal_id,),
            ).fetchone()
            subject = meta["subject"] if meta else ""
            sender = meta["sender"] if meta else ""
            body_bg = extract_cjk_bigrams(body_markdown)
            subj_bg = extract_cjk_bigrams(subject)
            sender_bg = extract_cjk_bigrams(sender)
            conn.execute("DELETE FROM email_body_fts_cjk2 WHERE rowid = ?", (internal_id,))
            if body_bg or subj_bg or sender_bg:
                conn.execute(
                    """INSERT INTO email_body_fts_cjk2
                       (rowid, body_bg, subject_bg, sender_bg)
                       VALUES (?, ?, ?, ?)""",
                    (internal_id, body_bg, subj_bg, sender_bg),
                )
        except sqlite3.OperationalError:
            pass

    @staticmethod
    def _upsert_attachment_cjk2(
        conn: sqlite3.Connection,
        attachment_id: int,
        text_content: Optional[str],
        status: str,
    ) -> None:
        """写入或更新单份已抽取附件的 CJK 2-gram 索引行（缺少 v75 表时静默降级）。"""
        try:
            conn.execute(
                "DELETE FROM email_attachment_fts_cjk2 WHERE rowid = ?",
                (attachment_id,),
            )
            if status != "extracted" or not text_content:
                return
            att = conn.execute(
                "SELECT filename FROM email_attachment WHERE id = ?",
                (attachment_id,),
            ).fetchone()
            filename = att["filename"] if att else ""
            fn_bg = extract_cjk_bigrams(filename)
            txt_bg = extract_cjk_bigrams(text_content)
            if fn_bg or txt_bg:
                conn.execute(
                    """INSERT INTO email_attachment_fts_cjk2
                       (rowid, filename_bg, text_bg)
                       VALUES (?, ?, ?)""",
                    (attachment_id, fn_bg, txt_bg),
                )
        except sqlite3.OperationalError:
            pass

    @staticmethod
    def _chunk_ids(ids: list[int], size: int = _IN_CHUNK_SIZE) -> Iterator[list[int]]:
        """把 id 列表切成 ≤size 的批 (NS-3: 防 IN(...) 超 SQLite 参数上限)。"""
        for i in range(0, len(ids), size):
            yield ids[i : i + size]

    def _llm_processing_available(self, conn: sqlite3.Connection) -> bool:
        """``llm_processing`` 表是否存在 (旧/裸/测试库可能无 → 投影降级)。实例级 memo。"""
        if self._has_llm_processing is None:
            row = conn.execute(
                "SELECT 1 FROM sqlite_master "
                "WHERE type='table' AND name='llm_processing'"
            ).fetchone()
            self._has_llm_processing = row is not None
        return self._has_llm_processing

    def _ai_priority_col_available(self, conn: sqlite3.Connection) -> bool:
        """``email_metadata.ai_priority`` (v14 列) 是否存在 (裸/旧库可能无)。实例级 memo。"""
        if self._has_ai_priority_col is None:
            cols = {
                r["name"]
                for r in conn.execute("PRAGMA table_info(email_metadata)").fetchall()
            }
            self._has_ai_priority_col = "ai_priority" in cols
        return self._has_ai_priority_col

    def _ai_fields_select_join(
        self, conn: sqlite3.Connection, *, meta_alias: str
    ) -> tuple[str, str]:
        """MED-2: 搜索命中补 ai_priority + lang 投影 (镜像旧 TS 搜索 / email_views 收编)。

        返回 ``(extra_select_sql, join_sql)``:
        - ``priority_raw`` = ``COALESCE(<m>.ai_priority, labels_json.$.priority)`` (v14 主表列
          优先, fallback labels_json), 与 email_views::list_emails_enriched 同语义。
        - ``lang_raw`` = ``labels_json.$.language`` (json_valid 守卫, 否则 malformed JSON 整
          query 崩)。
        raw 串 (emoji-中文 / 'English' 等) 在 serve-api 出口经 _map_priority/_map_language
        映射成 wire enum (与旧 TS ai_mapping.ts mapPriority/mapLanguage 一致)。
        ``llm_processing`` 表缺失 (旧/测试库) → 不 JOIN, priority_raw 退化为主表列 (或 NULL),
        lang_raw NULL。
        """
        has_llm = self._llm_processing_available(conn)
        has_ai_priority = self._ai_priority_col_available(conn)
        if has_llm:
            lang_expr = (
                "CASE WHEN json_valid(l.labels_json) "
                "THEN json_extract(l.labels_json, '$.language') END"
            )
            labels_priority = (
                "CASE WHEN json_valid(l.labels_json) "
                "THEN json_extract(l.labels_json, '$.priority') END"
            )
            join_sql = (
                f" LEFT JOIN llm_processing l "
                f"ON l.internal_id = {meta_alias}.internal_id"
            )
        else:
            lang_expr = "NULL"
            labels_priority = "NULL"
            join_sql = ""
        # 与 email_views::list_emails_enriched 同语义: 有 v14 主表列 → COALESCE fallback
        # labels_json; 无该列 (裸/旧库) → 仅 labels_priority (或 NULL)。
        if has_ai_priority:
            priority_expr = f"COALESCE({meta_alias}.ai_priority, {labels_priority})"
        else:
            priority_expr = labels_priority
        extra_select = (
            f", {priority_expr} AS priority_raw, {lang_expr} AS lang_raw"
        )
        return extra_select, join_sql

    @staticmethod
    def _row_value(row: sqlite3.Row, key: str) -> Optional[str]:
        """读 Row 的可选列 (投影降级时列可能不存在) → None 而非 KeyError。"""
        try:
            return row[key]
        except (IndexError, KeyError):
            return None
