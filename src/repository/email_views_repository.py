"""Read-only SQLite query helpers for ``src/api/routers/email_views.py``.

Keeps raw SQL out of the FastAPI router while returning plain dict rows
compatible with ``_shape_list_item``, ``_shape_enriched_item``, and ``_shape_ai_fields``.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Optional, Sequence

from src.mail.mailbox_semantics import (
    DRAFT_LABEL_VARIANTS,
    filter_labels_for_mailbox,
    sql_in_predicate,
    sql_not_in_or_null,
)

# 草稿排除谓词 (单源 mailbox_semantics; 前端 main handlers/email.ts 同款镜像)。
_DRAFTS_EXCLUDE_SQL = sql_not_in_or_null("mailbox", DRAFT_LABEL_VARIANTS)
_DRAFTS_EXCLUDE_SQL_M = sql_not_in_or_null("m.mailbox", DRAFT_LABEL_VARIANTS)

_LIST_ITEM_META_COLS = (
    "internal_id, message_id, thread_id, subject, sender, sender_name, "
    "to_addr, cc_addr, date_received, mailbox, is_read, is_flagged, "
    "is_important, sync_status, notion_page_id, notion_thread_id, "
    "sync_error, retry_count"
)


def list_item_meta_cols(meta_cols: set[str]) -> str:
    """Build the SELECT column list for ``email_metadata`` list-item queries with schema fallbacks."""
    snippet_expr = "snippet" if "snippet" in meta_cols else "NULL"
    # sender_email 与 snippet 同款探测 (v58 迁移列, 裸/旧/测试库可能没有)。
    sender_email_expr = "sender_email" if "sender_email" in meta_cols else "NULL"
    return (
        f"{_LIST_ITEM_META_COLS}, {sender_email_expr} AS sender_email, "
        f"{snippet_expr} AS snippet"
    )


def build_enriched_where(opts: dict[str, Any]) -> tuple[list[str], list[Any]]:
    """据归一后的 opts dict 构建 enriched JOIN 的 WHERE 子句 (m. 限定列)。

    镜像 handlers/email.ts::buildListWhere + buildEnrichedWhere (后者把裸列重限定为
    m.alias，这里直接生成 m. 形)。所有值参数化，无注入面。返回 (clauses, params)。
    """
    clauses: list[str] = []
    params: list[Any] = []
    if opts.get("mailbox"):
        # 内建视图 canonical → 变体全集 IN(...); 自定义文件夹名 → 单元素 = 精确匹配
        # (展开语义单源 mailbox_semantics.filter_labels_for_mailbox, 含已知取舍说明)。
        labels = filter_labels_for_mailbox(opts["mailbox"])
        predicate, vals = sql_in_predicate("m.mailbox", labels)
        clauses.append(predicate)
        params.extend(vals)
    else:
        # 未指定 mailbox (= 「所有邮件」/ 跨邮箱视图) 排除草稿: 未发出的内容不混入
        # 邮件流 (用户验收)。要草稿就显式 mailbox='草稿箱' (草稿箱视图)。
        clauses.append(_DRAFTS_EXCLUDE_SQL_M)
    if opts.get("status"):
        clauses.append("m.sync_status = ?")
        params.append(opts["status"])
    if opts.get("since"):
        clauses.append("m.date_received >= ?")
        params.append(opts["since"])
    if opts.get("until"):
        clauses.append("m.date_received <= ?")
        params.append(opts["until"])
    if opts.get("from_addr"):
        clauses.append("m.sender LIKE ?")
        params.append(f"%{opts['from_addr']}%")
    if opts.get("subject"):
        clauses.append("m.subject LIKE ?")
        params.append(f"%{opts['subject']}%")
    if opts.get("is_read") is not None:
        clauses.append("m.is_read = ?")
        params.append(1 if opts["is_read"] else 0)
    if opts.get("is_flagged") is not None:
        clauses.append("m.is_flagged = ?")
        params.append(1 if opts["is_flagged"] else 0)
    if opts.get("has_notion") is not None:
        clauses.append(
            "m.notion_page_id IS NOT NULL"
            if opts["has_notion"]
            else "m.notion_page_id IS NULL"
        )
    internal_ids = opts.get("internal_ids")
    if internal_ids:
        placeholders = ",".join("?" for _ in internal_ids)
        clauses.append(f"m.internal_id IN ({placeholders})")
        params.extend(internal_ids)
    return clauses, params


def probe_schema(
    repo: Any, *, cache: Optional[dict[str, dict[str, Any]]] = None
) -> dict[str, Any]:
    """Probe ``email_metadata`` columns and ``llm_processing`` table existence (memoized)."""
    key = str(repo.db_path)
    if cache is not None:
        cached = cache.get(key)
        if cached is not None:
            return cached

    meta_cols: set[str] = set()
    has_llm = False
    conn = repo._connect()
    try:
        try:
            rows = conn.execute("PRAGMA table_info(email_metadata)").fetchall()
            meta_cols = {r["name"] for r in rows}
        except sqlite3.OperationalError:
            meta_cols = set()
        try:
            row = conn.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type='table' AND name='llm_processing'"
            ).fetchone()
            has_llm = row is not None
        except sqlite3.OperationalError:
            has_llm = False
    finally:
        conn.close()

    result = {"meta_cols": meta_cols, "has_llm": has_llm}
    if cache is not None:
        cache[key] = result
    return result


def query_rows(repo: Any, sql: str, params: Sequence[Any] = ()) -> list[dict[str, Any]]:
    """Run a read-only SELECT via ``repo._connect()`` and return plain dict rows."""
    conn = repo._connect()
    try:
        return [dict(r) for r in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()


def query_mailbox_summaries(repo: Any) -> list[dict[str, Any]]:
    """Aggregate per-mailbox total/unread/flagged/failed counts excluding skipped rows."""
    sql = """
        SELECT mailbox,
               COUNT(*) AS total,
               SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread,
               SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged,
               SUM(CASE WHEN sync_status IN ('failed', 'dead_letter')
                        THEN 1 ELSE 0 END) AS failed
          FROM email_metadata
         WHERE mailbox IS NOT NULL AND mailbox != ''
           AND sync_status != 'skipped'
         GROUP BY mailbox
         ORDER BY total DESC
    """
    return query_rows(repo, sql)


def query_enriched_rows(
    repo: Any,
    *,
    opts: dict[str, Any],
    meta_cols: set[str],
    has_llm: bool,
    order_by_sql: str,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    """Query enriched metadata joined with optional LLM fields and attachment counts."""
    has_processing = "processing_status" in meta_cols
    has_ai_priority = "ai_priority" in meta_cols
    has_ai_action = "ai_action" in meta_cols
    has_snippet = "snippet" in meta_cols
    has_sender_email = "sender_email" in meta_cols

    clauses, params = build_enriched_where(opts)

    # skipped 守卫: 仅当调用方未显式查 status 时附加 (保留显式查 skipped 原义)。
    # 渲染层永不显示 skipped 行 (AppleScript 时代发件箱降级遗留 + pre-SYNC_START_DATE
    # 过滤行)，与 listMailboxes 计数 SQL 同口径，避免 sidebar badge 与列表数错位。
    if opts.get("status") is None:
        clauses.append("m.sync_status != 'skipped'")
    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""

    # m. 限定的 list-item 列 (LEFT JOIN 后裸名歧义) + enriched 额外列。
    enriched_meta_cols = (
        "m.internal_id, m.message_id, m.thread_id, m.subject, m.sender, "
        "m.sender_name, m.to_addr, m.cc_addr, m.date_received, m.mailbox, "
        "m.is_read, m.is_flagged, m.is_important, m.sync_status, "
        "m.notion_page_id, m.notion_thread_id, m.sync_error, m.retry_count"
    )
    if has_sender_email:
        enriched_meta_cols += ", m.sender_email"
    else:
        enriched_meta_cols += ", NULL AS sender_email"
    if has_processing:
        enriched_meta_cols += ", m.processing_status"
    else:
        enriched_meta_cols += ", NULL AS processing_status"

    # AI 字段: labels_json 经 json_valid 守卫 (malformed JSON 否则整 query 抛 →
    # 列表整页崩)；priority/action 走主表列 COALESCE fallback labels_json (v14)。
    if has_llm:
        lang_expr = (
            "CASE WHEN json_valid(l.labels_json) "
            "THEN json_extract(l.labels_json, '$.language') END"
        )
        category_expr = (
            "CASE WHEN json_valid(l.labels_json) "
            "THEN json_extract(l.labels_json, '$.category') END"
        )
        labels_priority = (
            "CASE WHEN json_valid(l.labels_json) "
            "THEN json_extract(l.labels_json, '$.priority') END"
        )
        labels_action = (
            "CASE WHEN json_valid(l.labels_json) "
            "THEN json_extract(l.labels_json, '$.action_type') END"
        )
    else:
        lang_expr = category_expr = labels_priority = labels_action = "NULL"

    priority_expr = (
        f"COALESCE(m.ai_priority, {labels_priority})"
        if has_ai_priority
        else labels_priority
    )
    action_expr = (
        f"COALESCE(m.ai_action, {labels_action})"
        if has_ai_action
        else labels_action
    )

    snippet_expr = "m.snippet" if has_snippet else "NULL"
    # llm_status = llm_processing.status **原始值**透传 (task 08-27 P4a)。
    llm_status_expr = "l.status" if has_llm else "NULL"
    extra_cols = (
        f"{snippet_expr} AS snippet, "
        f"{lang_expr} AS lang_raw, "
        f"{priority_expr} AS priority_raw, "
        f"{action_expr} AS action_raw, "
        f"{category_expr} AS category_raw, "
        f"{llm_status_expr} AS llm_status, "
        "COALESCE(a.attach_count, 0) AS attach_count"
    )
    llm_join = (
        "LEFT JOIN llm_processing l ON l.internal_id = m.internal_id"
        if has_llm
        else ""
    )

    sql = f"""
        SELECT {enriched_meta_cols}, {extra_cols}
          FROM email_metadata m
          {llm_join}
          LEFT JOIN (
            SELECT internal_id, COUNT(*) AS attach_count
              FROM email_attachment WHERE is_inline = 0
             GROUP BY internal_id
          ) a ON a.internal_id = m.internal_id
          {where_sql}
         ORDER BY {order_by_sql}
         LIMIT ? OFFSET ?
    """
    return query_rows(repo, sql, [*params, limit, offset])


def query_thread_rows(
    repo: Any, thread_id: str, *, meta_cols: set[str]
) -> list[dict[str, Any]]:
    """Query non-draft sibling messages in a single thread ordered ascending by date."""
    sql = f"""
        SELECT {list_item_meta_cols(meta_cols)}
          FROM email_metadata
         WHERE thread_id = ?
           AND {_DRAFTS_EXCLUDE_SQL}
         ORDER BY date_received ASC NULLS LAST, internal_id ASC
    """
    return query_rows(repo, sql, (thread_id,))


def query_threads_rows(
    repo: Any, thread_ids: Sequence[str], *, meta_cols: set[str]
) -> list[dict[str, Any]]:
    """Query non-draft messages across multiple thread_ids in a single batch query."""
    placeholders = ",".join("?" for _ in thread_ids)
    sql = f"""
        SELECT {list_item_meta_cols(meta_cols)}
          FROM email_metadata
         WHERE thread_id IN ({placeholders})
           AND {_DRAFTS_EXCLUDE_SQL}
         ORDER BY thread_id ASC, date_received ASC NULLS LAST, internal_id ASC
    """
    return query_rows(repo, sql, thread_ids)


def query_ai_fields_rows(
    repo: Any,
    internal_ids: Sequence[int],
    *,
    meta_cols: set[str],
    has_llm: bool,
) -> list[dict[str, Any]]:
    """Query per-message AI processing fields for a batch of internal_ids."""
    has_processing = "processing_status" in meta_cols
    proc_col = "m.processing_status" if has_processing else "NULL AS processing_status"
    if has_llm:
        llm_join = "LEFT JOIN llm_processing l ON l.internal_id = m.internal_id"
        labels_col = "l.labels_json AS labels_json"
        status_col = "l.status AS llm_status"
        model_col = "l.model AS llm_model"
        stats_cols = (
            "l.latency_ms AS latency_ms, l.input_tokens AS input_tokens, "
            "l.output_tokens AS output_tokens, l.retry_count AS retry_count, "
            "l.last_error AS last_error"
        )
    else:
        llm_join = ""
        labels_col = "NULL AS labels_json"
        status_col = "NULL AS llm_status"
        model_col = "NULL AS llm_model"
        stats_cols = (
            "NULL AS latency_ms, NULL AS input_tokens, NULL AS output_tokens, "
            "NULL AS retry_count, NULL AS last_error"
        )

    placeholders = ",".join("?" for _ in internal_ids)
    sql = f"""
        SELECT m.internal_id AS internal_id, m.mailbox AS mailbox,
               m.is_read AS is_read, m.is_flagged AS is_flagged,
               {proc_col}, {labels_col}, {status_col}, {model_col}, {stats_cols}
          FROM email_metadata m
          {llm_join}
         WHERE m.internal_id IN ({placeholders})
    """
    return query_rows(repo, sql, internal_ids)
