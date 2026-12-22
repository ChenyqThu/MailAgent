"""Full-text search, ranking, and coverage mixin for EmailRepository."""

from __future__ import annotations

import sqlite3
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional

from loguru import logger

from src.repository.email_models import (
    _IN_CHUNK_SIZE,
    EmailCandidate,
    EmailSearchHit,
    EmailSearchResult,
    _count_cjk_chars,
)
from src.repository.search_query import (
    FilterPredicate,
    ParsedSearchQuery,
    build_structured_filter_predicates,
    coerce_timestamp,
    parse_search_query,
)
from src.repository.search_units import (
    EMAIL_ATTACHMENT_INDEX,
    EMAIL_BODY_INDEX,
    TextUnit,
    compile_alternatives,
    compile_text_units,
    positive_words,
    raise_if_interrupted,
    short_column_ids,
)
from src.search.ranking import composite_score
from src.search.snippet import Highlighter, build_snippet, to_marked


@dataclass
class _TextMatches:
    """全文命中结果，全部按邮件编号索引。"""

    #: 命中位置，取值见 ``src.search.ranking.BASE_SCORES``。
    matched: dict[int, str] = field(default_factory=dict)
    relevance: dict[int, float] = field(default_factory=dict)
    #: 最能代表命中的附件编号。
    attachments: dict[int, int] = field(default_factory=dict)
    #: 至少有一个单元命中了邮件本身（标题、发件人或正文）。
    in_body: set[int] = field(default_factory=set)


class _EmailSearchFtsMixin:
    """Public search entrypoints and ranking pipeline for EmailRepository."""

    def search_email_bodies(
        self,
        query: str,
        *,
        limit: int = 50,
        mailbox: Optional[str] = None,
        since_date: Optional[str] = None,
        until_date: Optional[str] = None,
    ) -> list[EmailSearchHit]:
        """FTS5 全文搜索邮件正文 + subject + sender（raw FTS5 入口）.

        Args:
            query: FTS5 query 语法 —— 短语用引号，AND/OR/NOT 大写，前缀用 `term*`。
                示例：'"project plan"', 'redis AND timeout', 'meeting NOT canceled'
            limit: 最多返回多少条（caller 责任 cap，repo 不再约束上限）
            mailbox: 仅返回该 mailbox 的邮件（'收件箱' / '发件箱'）
            since_date / until_date: 'YYYY-MM-DD'，按本地时区解释；内部用
                SQLite datetime() 归一时区后比较。

        Returns:
            EmailSearchHit list，按 bm25 升序（最相关在前）。
            空查询 / 无命中 / FTS 语法错误均返回 []（语法错误会 logger.warning）。
        """
        return self._search_email_bodies_raw(
            query,
            limit=limit,
            mailbox=mailbox,
            since_date=since_date,
            until_date=until_date,
        )

    def search_email_bodies_with_meta(
        self, query: str, *, mode: str = "smart", limit: int = 50,
        mailbox: Optional[str] = None, since_date: Optional[str] = None,
        until_date: Optional[str] = None, now: Optional[str] = None,
        tz_offset_minutes: Optional[int] = None, matter_id: Optional[int] = None,
    ) -> EmailSearchResult:
        kwargs = dict(mode=mode, limit=limit, mailbox=mailbox, since_date=since_date,
                      until_date=until_date, now=now, tz_offset_minutes=tz_offset_minutes,
                      matter_id=matter_id)
        result = self._search_email_bodies_with_meta(query, **kwargs)
        result.coverage = self.search_body_coverage(query, **kwargs)
        result.effective_filters = {
            "query": query, "mode": kwargs.get("mode", "smart"),
            "mailbox": kwargs.get("mailbox"), "since": kwargs.get("since_date"),
            "until": kwargs.get("until_date"), "matter_id": kwargs.get("matter_id"),
            "exclude_drafts": False,
        }
        return result

    def search_body_coverage(self, query: str, **kwargs) -> dict:
        """Metadata candidates only, never evidence that a missing body matches query.

        Complex expressions deliberately report unknown. Index presence is checked
        against actual body channels, independently of Notion/sync status.
        """
        parsed = parse_search_query(query, now=kwargs.get("now"),
                                    tz_offset_minutes=kwargs.get("tz_offset_minutes"))
        unknown = (kwargs.get("mode") == "raw" or parsed.warnings
                   or parsed.fts_or_groups or parsed.or_filter_groups
                   or parsed.neg_filters or parsed.neg_fts_terms
                   or parsed.attachment_terms or parsed.neg_attachment_terms)
        filters, warnings = build_structured_filter_predicates(
            mailbox=kwargs.get("mailbox"), since_date=kwargs.get("since_date"),
            until_date=kwargs.get("until_date"), now=kwargs.get("now"),
            tz_offset_minutes=kwargs.get("tz_offset_minutes"))
        unknown = bool(unknown or warnings)
        # Attachment predicates depend on fetched content and cannot bound missing bodies.
        safe_filters = [p for p in parsed.filters if "email_attachment" not in p.sql]
        unknown = unknown or len(safe_filters) != len(parsed.filters)
        if not unknown:
            filters = [*filters, *safe_filters]
        self._append_matter_filter(filters, kwargs.get("matter_id"))
        scope = "unknown" if unknown else ("metadata_candidates" if filters else "global")
        params: list = []
        where = self._append_metadata_predicates(" WHERE 1=1", params, filters)
        channels = ["email_body_fts"]
        if self.trigram_enabled and _count_cjk_chars(query) > 0:
            channels.append("email_body_fts_trigram")
        conn = self._connect()
        # Coverage is supplementary. Bound its cost on large historical stores;
        # an interrupted audit must not discard already successful search hits.
        deadline = time.monotonic() + 0.25
        conn.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
        try:
            available = {r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            if "email_body" not in available:
                return {"scope": "unknown", "candidate_count": 0, "body_missing": 0,
                        "body_unsearchable": 0, "channels": channels,
                        "complete": False, "samples": []}
            # 不读正文列，也尽量不碰 email_body：`body_markdown IS NULL` 会把整列正文读出来
            # （1.4 万封的真实库要 9 秒），email_body 逐行点查在冷缓存下是上万次随机读大表页。
            # 先查很小的 FTS5 docsize（行在 = 该通道已索引这封），只对没索引的那些再问
            # email_body 在不在 —— CASE 保证按顺序短路。
            def in_every_channel(extra: str = "") -> str:
                return " AND ".join(
                    f"EXISTS (SELECT 1 FROM {table}_docsize d WHERE d.id=m.internal_id{extra})"
                    if f"{table}_docsize" in available else "0" for table in channels)

            indexed = in_every_channel()
            # 没有正文的邮件也在索引里，只有标题和发件人。sz 开头是第一列（正文）的词数，
            # 首字节为 0 就是没有正文。
            with_text = in_every_channel(" AND substr(d.sz,1,1) <> x'00'")
            has_body = "EXISTS (SELECT 1 FROM email_body b WHERE b.internal_id=m.internal_id)"
            base = " FROM email_metadata m" + where
            row = conn.execute(
                f"SELECT COUNT(*), "
                f"COALESCE(SUM(CASE WHEN {with_text} THEN 0 WHEN {has_body} THEN 0 ELSE 1 END),0), "
                f"COALESCE(SUM(CASE WHEN {indexed} THEN 0 WHEN {has_body} THEN 1 ELSE 0 END),0)"
                + base, params).fetchone()
            samples = conn.execute(
                "SELECT m.internal_id, m.subject" + base +
                f" AND NOT ({with_text}) AND (NOT ({indexed}) OR NOT {has_body})"
                " ORDER BY m.date_received DESC LIMIT 5",
                params).fetchall()
            return {"scope": scope, "candidate_count": row[0], "body_missing": row[1],
                    "body_unsearchable": row[2], "channels": channels,
                    "complete": not unknown and row[1] == 0 and row[2] == 0,
                    "samples": [{"internal_id": r[0], "subject": r[1]} for r in samples]}
        except sqlite3.OperationalError:
            return {"scope": "unknown", "candidate_count": 0, "body_missing": 0,
                    "body_unsearchable": 0, "channels": channels,
                    "complete": False, "samples": []}
        finally:
            conn.close()

    def _search_email_bodies_with_meta(
        self,
        query: str,
        *,
        mode: str = "smart",
        limit: int = 50,
        mailbox: Optional[str] = None,
        since_date: Optional[str] = None,
        until_date: Optional[str] = None,
        now: Optional[str] = None,
        tz_offset_minutes: Optional[int] = None,
        matter_id: Optional[int] = None,
    ) -> EmailSearchResult:
        """搜索正文并返回调用方需要透传的 meta。

        ``mode='raw'`` 保持 FTS5 query 原样下放，按 bm25 排序；``mode='smart'`` 先解析
        Search Query DSL v1，再按综合分排序（见 ``src/search/ranking.py``）。
        """
        if not query or not query.strip():
            return EmailSearchResult([], query, [])
        if limit <= 0:
            return EmailSearchResult([], query, [])

        # Phase A G-A2: limit+1 探针 → 精确 has_more。每条执行路径都按 probe 取，
        # 再统一过 _finalize_search 裁回 limit + 置 has_more（返回 hits 与裁剪前
        # top-limit 逐条一致，零结果回归 —— 多取 1 条只为检测溢出）。
        probe = limit + 1

        normalized_mode = (mode or "smart").lower()
        if normalized_mode == "raw":
            structured_filters, structured_warnings = build_structured_filter_predicates(
                mailbox=mailbox,
                since_date=since_date,
                until_date=until_date,
                now=now,
                tz_offset_minutes=tz_offset_minutes,
            )
            self._append_matter_filter(structured_filters, matter_id)
            hits = self._search_email_bodies_raw(
                query,
                limit=probe,
                extra_filters=structured_filters,
            )
            return self._finalize_search(hits, query, structured_warnings, limit)

        parsed = parse_search_query(
            query,
            now=now,
            tz_offset_minutes=tz_offset_minutes,
        )
        filters, structured_warnings = build_structured_filter_predicates(
            mailbox=mailbox,
            since_date=since_date,
            until_date=until_date,
            now=now,
            tz_offset_minutes=tz_offset_minutes,
        )
        self._append_matter_filter(filters, matter_id)
        warnings = [*parsed.warnings, *self.short_term_warnings(parsed), *structured_warnings]
        units = self.compile_email_units(parsed)
        if units:
            conn = self._connect()
            try:
                candidates = self.rank_email_candidates(
                    conn,
                    parsed,
                    extra_filters=filters,
                    now=(
                        None
                        if parsed.has_date_condition or since_date or until_date
                        else coerce_timestamp(now, tz_offset_minutes)
                    ),
                )
                hits = self._candidates_to_hits(
                    conn, candidates[:limit], Highlighter(positive_words(parsed))
                )
            finally:
                conn.close()
            return EmailSearchResult(
                hits,
                units[0].unicode or query,
                warnings,
                has_more=len(candidates) > limit,
            )
        if parsed.is_plain_passthrough:
            # 只剩单字中文，没有可查的词。
            return EmailSearchResult([], query, warnings)
        hits, transformed = self._search_emails_without_terms(
            parsed, extra_filters=filters, limit=probe
        )
        return self._finalize_search(hits, transformed, warnings, limit)

    @staticmethod
    def _finalize_search(
        hits: list["EmailSearchHit"],
        transformed_query: str,
        warnings: list[str],
        limit: int,
    ) -> EmailSearchResult:
        """Phase A G-A2: 把 limit+1 探针结果裁回 limit 并置 has_more。

        ``hits`` 是按 ``limit + 1`` 取的候选；``len(hits) > limit`` 即代表还有更多命中
        （精确 has_more）。裁剪后的 ``hits`` 与不探针时的 top-``limit`` 逐条一致。
        """
        has_more = len(hits) > limit
        return EmailSearchResult(
            hits[:limit] if has_more else hits,
            transformed_query,
            warnings,
            has_more=has_more,
        )

    def _search_email_bodies_raw(
        self,
        query: str,
        *,
        limit: int,
        mailbox: Optional[str] = None,
        since_date: Optional[str] = None,
        until_date: Optional[str] = None,
        extra_filters: Optional[list[FilterPredicate]] = None,
    ) -> list[EmailSearchHit]:
        if not query or not query.strip():
            return []
        if limit <= 0:
            return []

        # FTS5 MATCH 用占位符传字符串避免 SQL 注入（FTS 语法本身的非法字符
        # 由 SQLite 抛 OperationalError，被下面 try/except 接住）
        sql = """
            SELECT m.internal_id,
                   COALESCE(m.subject, '')        AS subject,
                   COALESCE(m.sender, '')         AS sender,
                   m.date_received,
                   m.mailbox,
                   m.notion_page_id,
                   snippet(email_body_fts, 0, '<mark>', '</mark>', '...', 16) AS snippet,
                   bm25(email_body_fts, 1.0, 5.0, 2.0) AS rank__AI_SELECT__
              FROM email_body_fts
              JOIN email_metadata m ON m.internal_id = email_body_fts.rowid__AI_JOIN__
             WHERE email_body_fts MATCH ? AND email_body_fts.rowid IN (
            SELECT m.internal_id
              FROM email_body_fts
              JOIN email_metadata m ON m.internal_id = email_body_fts.rowid
             WHERE email_body_fts MATCH ?
        """
        params: list = [query, query]
        filters = extra_filters
        if filters is None:
            filters, _ = build_structured_filter_predicates(
                mailbox=mailbox,
                since_date=since_date,
                until_date=until_date,
            )
        for predicate in filters:
            sql += f" AND ({predicate.sql})"
            params.extend(predicate.params)
        # 内层只用编号和分值排序截断, 外层才对留下的那几十封生成 snippet。
        sql += (
            " ORDER BY bm25(email_body_fts, 1.0, 5.0, 2.0),"
            " datetime(m.date_received) DESC LIMIT ?)"
            " ORDER BY rank, datetime(m.date_received) DESC"
        )
        params.append(limit)

        return self._execute_email_search(sql, params, query)

    def _search_emails_without_terms(
        self,
        parsed: ParsedSearchQuery,
        *,
        extra_filters: list[FilterPredicate],
        limit: int,
    ) -> tuple[list[EmailSearchHit], str]:
        """没有正文搜索词的查询：收件人列词按匹配度排，其余按时间排。"""
        predicates = [*self._build_constraint_predicates(parsed), *extra_filters]
        if not predicates:
            return [], parsed.original_query
        recipient_expr = self._build_positive_recipient_fts_expr(parsed)
        if recipient_expr and parsed.sort not in ("date", "oldest"):
            hits = self._search_recipient_fts_ranked(
                recipient_fts_expr=recipient_expr,
                metadata_predicates=predicates,
                limit=limit,
                query_for_log=recipient_expr,
            )
            return hits, recipient_expr
        params: list = []
        sql = self._append_metadata_predicates(
            """
            SELECT m.internal_id,
                   COALESCE(m.subject, '')        AS subject,
                   COALESCE(m.sender, '')         AS sender,
                   m.date_received,
                   m.mailbox,
                   m.notion_page_id,
                   ''                             AS snippet,
                   0.0                            AS rank__AI_SELECT__
              FROM email_metadata m__AI_JOIN__
             WHERE 1 = 1
            """,
            params,
            predicates,
        )
        direction = "ASC" if parsed.sort == "oldest" else "DESC"
        sql += f" ORDER BY datetime(m.date_received) {direction} LIMIT ?"
        params.append(limit)
        return (
            self._execute_email_search(sql, params, parsed.original_query),
            parsed.original_query,
        )

    def _execute_email_search(
        self,
        sql: str,
        params: list,
        query_for_log: str,
    ) -> list[EmailSearchHit]:
        """跑 parsed / recipient-ranked 路径的 SELECT, 拼 EmailSearchHit。

        SQL 含 ``__AI_SELECT__`` / ``__AI_JOIN__`` 占位符 (MED-2): 开连接后据 llm_processing
        是否存在替换成 priority_raw/lang_raw 投影 + LEFT JOIN (meta_alias='m')。
        """
        conn = self._connect()
        try:
            ai_select, ai_join = self._ai_fields_select_join(conn, meta_alias="m")
            final_sql = sql.replace("__AI_SELECT__", ai_select).replace(
                "__AI_JOIN__", ai_join
            )
            try:
                rows = conn.execute(final_sql, params).fetchall()
            except sqlite3.OperationalError as e:
                # FTS5 query 语法错误（unbalanced quote / lone operator 等）
                logger.warning(
                    f"search_email_bodies: invalid FTS5 query {query_for_log!r}: {e}"
                )
                return []

            hits: list[EmailSearchHit] = []
            for r in rows:
                page_id = r["notion_page_id"]
                notion_url = (
                    f"https://www.notion.so/{page_id.replace('-', '')}"
                    if page_id else None
                )
                hits.append(EmailSearchHit(
                    internal_id=r["internal_id"],
                    subject=r["subject"],
                    sender=r["sender"],
                    date_received=r["date_received"],
                    mailbox=r["mailbox"],
                    snippet=r["snippet"] or "",
                    rank=float(r["rank"]),
                    notion_page_id=page_id,
                    notion_url=notion_url,
                    source="body",
                    filename=None,
                    ai_priority=self._row_value(r, "priority_raw"),
                    lang=self._row_value(r, "lang_raw"),
                ))
            return hits
        finally:
            conn.close()

    def compile_email_units(self, parsed: ParsedSearchQuery) -> list[TextUnit]:
        return compile_text_units(
            parsed,
            trigram=self.trigram_enabled,
            latin_trigram=self.latin_trigram_enabled,
        )

    def short_term_warnings(self, parsed: ParsedSearchQuery) -> list[str]:
        """单字中文不参与检索，逐个给出 warning；整词索引模式下不拦截。"""
        if not self.trigram_enabled:
            return []
        return [
            *self._collect_cjk_term_warnings(parsed),
            *self._collect_attachment_term_warnings(parsed),
        ]

    def rank_email_candidates(
        self,
        conn: sqlite3.Connection,
        parsed: ParsedSearchQuery,
        *,
        extra_filters: list[FilterPredicate],
        now: Optional[float],
    ) -> list[EmailCandidate]:
        """``find_email_candidates`` 的结果按 ``parsed.sort`` 或综合分排好序；没有搜索词时按时间倒序。"""
        candidates = self.find_email_candidates(
            conn, parsed, extra_filters=extra_filters, now=now
        )
        if parsed.sort == "oldest":
            candidates.sort(
                key=lambda c: (
                    c.timestamp if c.timestamp is not None else float("inf"), -c.score
                )
            )
        elif parsed.sort == "date" or not self.compile_email_units(parsed):
            candidates.sort(key=lambda c: (c.timestamp or 0.0, c.score), reverse=True)
        else:
            candidates.sort(key=lambda c: (c.score, c.timestamp or 0.0), reverse=True)
        return candidates

    def find_email_candidates(
        self,
        conn: sqlite3.Connection,
        parsed: ParsedSearchQuery,
        *,
        extra_filters: list[FilterPredicate],
        now: Optional[float],
    ) -> list[EmailCandidate]:
        """满足全部条件的邮件，不排序、不截断；没有搜索词时是满足条件的全部邮件。

        ``now=None`` 表示不按时间衰减。
        """
        units = self.compile_email_units(parsed)
        predicates = [*self._build_constraint_predicates(parsed), *extra_filters]
        matches = _TextMatches()
        if units:
            matches = self._match_email_units(conn, parsed, units)
            if not matches.matched:
                return []
        dates = self._load_candidate_dates(
            conn, list(matches.matched) if units else None, predicates
        )
        candidates: list[EmailCandidate] = []
        for iid, timestamp in dates.items():
            matched = matches.matched[iid] if units else "body"
            score = composite_score(matched, matches.relevance.get(iid, 0.0), timestamp, now)
            candidates.append(
                EmailCandidate(
                    iid, score, matched, timestamp,
                    matches.attachments.get(iid), not units or iid in matches.in_body,
                )
            )
        return candidates

    def filter_emails(
        self, conn: sqlite3.Connection, parsed: ParsedSearchQuery, ids: list[int]
    ) -> dict[int, Optional[float]]:
        """``ids`` 里满足全部条件和排除词的邮件及其收件时间戳，不要求命中搜索词。"""
        return self._load_candidate_dates(conn, ids, self._build_constraint_predicates(parsed))

    def _match_email_units(
        self,
        conn: sqlite3.Connection,
        parsed: ParsedSearchQuery,
        units: list[TextUnit],
    ) -> _TextMatches:
        """求每封邮件的命中位置：最靠前的那一档，使得所有单元都能在该档及之前命中。"""
        bigram_ready = self._bigram_index_ready()
        excluded: set[int] = set()
        for term in parsed.neg_fts_terms:
            if term.column is None:
                unit = compile_alternatives([term], latin_trigram=False)
                excluded.update(
                    EMAIL_ATTACHMENT_INDEX.match(conn, unit, bigram_ready=bigram_ready)
                )

        result = _TextMatches()
        tiers: list[set[int]] = []
        for unit in units:
            body = EMAIL_BODY_INDEX.match(
                conn, unit, ranked=True, bigram_ready=bigram_ready
            )
            title = EMAIL_BODY_INDEX.match(
                conn, unit, columns=("subject",), bigram_ready=bigram_ready
            )
            # 多个词可以分别落在标题和发件人里；只有一个词时，标题的结果上面已经有了。
            alone = unit.words and all(len(words) == 1 for words in unit.words)
            who = EMAIL_BODY_INDEX.match(
                conn, unit, columns=("sender",) if alone else ("subject", "sender"),
                bigram_ready=bigram_ready,
            )
            filenames: dict[int, float] = {}
            attachments: dict[int, float] = {}
            if not unit.column_scoped:
                filenames = EMAIL_ATTACHMENT_INDEX.match(
                    conn, unit, columns=("filename",), bigram_ready=bigram_ready
                )
                attachments = EMAIL_ATTACHMENT_INDEX.match(
                    conn, unit, ranked=True, bigram_ready=bigram_ready
                )
            owners = self._attachment_owners(conn, [*filenames, *attachments])
            named: set[int] = set()
            texts: dict[int, float] = {}
            for source in (
                filenames, sorted(attachments, key=attachments.__getitem__, reverse=True)
            ):
                for attachment_id in source:
                    iid = owners.get(attachment_id)
                    if iid is None or attachment_id in excluded:
                        continue
                    result.attachments.setdefault(iid, attachment_id)
                    texts.setdefault(iid, attachments.get(attachment_id, 0.0))
                    if attachment_id in filenames:
                        named.add(iid)

            # 正文索引里只有发件人地址，姓名单独存放。
            names = short_column_ids(
                conn, unit, table="email_metadata", key="internal_id", column="sender_name"
            )
            levels = [set(title)]
            levels.append(levels[-1] | who.keys() | names)
            levels.append(levels[-1] | named)
            levels.append(levels[-1] | body.keys())
            levels.append(levels[-1] | texts.keys())
            tiers = [a & b for a, b in zip(tiers, levels)] if tiers else levels
            if not tiers[-1]:
                return _TextMatches()
            result.in_body.update(levels[1], body)
            before = result.relevance
            result.relevance = {
                iid: before.get(iid, 0.0)
                + (body.get(iid) or texts.get(iid, 0.0)) / len(units)
                for iid in tiers[-1]
            }
        for name, ids in zip(
            ("attachment", "body", "filename", "who", "title"), reversed(tiers)
        ):
            result.matched.update(dict.fromkeys(ids, name))
        return result

    @classmethod
    def _attachment_owners(
        cls, conn: sqlite3.Connection, attachment_ids: list[int]
    ) -> dict[int, int]:
        """附件编号 → 邮件编号。"""
        owners: dict[int, int] = {}
        for chunk in cls._chunk_ids(list(dict.fromkeys(attachment_ids))):
            marks = ",".join("?" for _ in chunk)
            owners.update(
                conn.execute(
                    f"SELECT id, internal_id FROM email_attachment WHERE id IN ({marks})",
                    chunk,
                ).fetchall()
            )
        return owners

    @classmethod
    def _load_candidate_dates(
        cls,
        conn: sqlite3.Connection,
        ids: Optional[list[int]],
        predicates: list[FilterPredicate],
    ) -> dict[int, Optional[float]]:
        """满足条件的候选及其收件时间戳；``ids=None`` 表示不限定候选。"""
        params: list = []
        sql = cls._append_metadata_predicates(
            "SELECT m.internal_id, CAST(strftime('%s', m.date_received) AS INTEGER) "
            "FROM email_metadata m WHERE 1 = 1",
            params,
            predicates,
        )
        wanted = None if ids is None else set(ids)
        if ids is not None and len(ids) <= _IN_CHUNK_SIZE:
            sql += f" AND m.internal_id IN ({','.join('?' for _ in ids)})"
            params.extend(ids)
        try:
            rows = conn.execute(sql, params).fetchall()
        except sqlite3.OperationalError as e:
            raise_if_interrupted(e)
            # 条件无法执行时宁可返回空，不能当作没有这个条件。
            logger.warning(f"search_email_bodies: filter failed: {e}")
            return {}
        return {iid: ts for iid, ts in rows if wanted is None or iid in wanted}

    def load_email_texts(
        self,
        conn: sqlite3.Connection,
        candidates: list[EmailCandidate],
        *,
        max_chars: int = 1 << 30,
    ) -> dict[int, tuple[Optional[str], Optional[str]]]:
        """生成片段用的原文：编号 → (附件名, 文本)。只命中附件的取附件内容，其余取正文。"""
        texts: dict[int, tuple[Optional[str], Optional[str]]] = {}
        body_ids = [c.internal_id for c in candidates if not c.from_attachment]
        for chunk in self._chunk_ids(body_ids):
            marks = ",".join("?" for _ in chunk)
            for iid, body in conn.execute(
                "SELECT rowid, substr(body_markdown, 1, ?) FROM email_body_fts "
                f"WHERE rowid IN ({marks})",
                [max_chars, *chunk],
            ):
                texts[iid] = (None, body)
        owners = {c.attachment_id: c.internal_id for c in candidates if c.from_attachment}
        for chunk in self._chunk_ids(list(owners)):
            marks = ",".join("?" for _ in chunk)
            for attachment_id, filename, text in conn.execute(
                "SELECT a.id, COALESCE(a.filename, ''), substr(f.text_content, 1, ?) "
                "FROM email_attachment a LEFT JOIN email_attachment_fts f ON f.rowid = a.id "
                f"WHERE a.id IN ({marks})",
                [max_chars, *chunk],
            ):
                texts[owners[attachment_id]] = (filename, text)
        return texts

    def _candidates_to_hits(
        self,
        conn: sqlite3.Connection,
        candidates: list[EmailCandidate],
        highlighter: Highlighter,
    ) -> list[EmailSearchHit]:
        if not candidates:
            return []
        ai_select, ai_join = self._ai_fields_select_join(conn, meta_alias="m")
        meta: dict[int, sqlite3.Row] = {}
        for chunk in self._chunk_ids([c.internal_id for c in candidates]):
            marks = ",".join("?" for _ in chunk)
            for row in conn.execute(
                f"""SELECT m.internal_id, COALESCE(m.subject, '') AS subject,
                           COALESCE(m.sender, '') AS sender, m.date_received,
                           m.mailbox, m.notion_page_id{ai_select}
                      FROM email_metadata m{ai_join}
                     WHERE m.internal_id IN ({marks})""",
                chunk,
            ):
                meta[row["internal_id"]] = row
        texts = self.load_email_texts(conn, candidates)
        hits: list[EmailSearchHit] = []
        for candidate in candidates:
            row = meta[candidate.internal_id]
            filename, text = texts.get(candidate.internal_id, (None, None))
            page_id = row["notion_page_id"]
            hits.append(EmailSearchHit(
                internal_id=candidate.internal_id,
                subject=row["subject"],
                sender=row["sender"],
                date_received=row["date_received"],
                mailbox=row["mailbox"],
                snippet=to_marked(build_snippet(text, highlighter)),
                rank=-candidate.score,
                notion_page_id=page_id,
                notion_url=(
                    f"https://www.notion.so/{page_id.replace('-', '')}" if page_id else None
                ),
                source="attachment" if candidate.from_attachment else "body",
                filename=filename,
                ai_priority=self._row_value(row, "priority_raw"),
                lang=self._row_value(row, "lang_raw"),
            ))
        return hits

    @staticmethod
    def _append_metadata_predicates(
        sql: str,
        params: list,
        predicates: list[FilterPredicate],
    ) -> str:
        for predicate in predicates:
            sql += f" AND ({predicate.sql})"
            params.extend(predicate.params)
        return sql

    @staticmethod
    def date_sort_value(value: Optional[str], *, oldest: bool) -> float:
        if not value:
            return float("inf") if oldest else float("-inf")
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return float("inf") if oldest else float("-inf")
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()

    def search_email_bodies_smart(
        self,
        query: str,
        *,
        limit: int = 50,
        mailbox: Optional[str] = None,
        since_date: Optional[str] = None,
        until_date: Optional[str] = None,
    ) -> list[EmailSearchHit]:
        """Smart wrapper of search_email_bodies — Search Query DSL v1 + CJK-aware."""
        return self.search_email_bodies_with_meta(
            query,
            mode="smart",
            limit=limit,
            mailbox=mailbox,
            since_date=since_date,
            until_date=until_date,
        ).hits

    def count_body_fts_indexed(self) -> int:
        """Count indexed rows in ``email_body_fts`` (fail-open to 0)."""
        conn = self._connect()
        try:
            # docsize 每封一行且只有几个字节; 对 FTS 表本身 COUNT(*) 要翻完整份正文 (冷缓存数秒)。
            row = conn.execute(
                "SELECT count(*) AS c FROM email_body_fts_docsize"
            ).fetchone()
            return int(row["c"]) if row else 0
        except sqlite3.OperationalError:
            return 0
        finally:
            conn.close()

    def query_semantic_candidates(
        self,
        candidate_ids: list[int],
        *,
        query: str,
        mailbox: Optional[str],
        since: Optional[str],
        until: Optional[str],
        matter_id: Optional[int],
        map_priority: Any,
    ) -> dict[int, dict[str, Any]]:
        """Filter semantic candidate IDs by active structured/matter filters & hydrate rows."""
        if not candidate_ids:
            return {}
        parsed = parse_search_query(query)
        filters, _ = build_structured_filter_predicates(
            mailbox=mailbox, since_date=since, until_date=until
        )
        filters.extend(self._build_constraint_predicates(parsed))
        self._append_matter_filter(filters, matter_id)

        placeholders = ", ".join("?" for _ in candidate_ids)
        params: list[Any] = [int(x) for x in candidate_ids]
        where = self._append_metadata_predicates(
            f" WHERE m.internal_id IN ({placeholders})", params, filters
        )
        sql = (
            "SELECT m.internal_id, m.subject, m.sender, m.date_received, m.mailbox,"
            " m.notion_page_id, m.snippet, m.ai_priority,"
            " substr(COALESCE(b.body_markdown, ''), 1, 180) AS body_head"
            " FROM email_metadata m"
            " LEFT JOIN email_body b ON b.internal_id = m.internal_id"
            + where
        )
        conn = self._connect()
        try:
            rows = conn.execute(sql, params).fetchall()
        finally:
            conn.close()

        out: dict[int, dict[str, Any]] = {}
        for row in rows:
            iid = int(row["internal_id"])
            raw_snip = (row["snippet"] or row["body_head"] or "").strip()
            clean_snip = " ".join(raw_snip.split())[:160] if raw_snip else ""
            out[iid] = {
                "internal_id": iid,
                "subject": row["subject"],
                "sender": row["sender"],
                "date_received": row["date_received"],
                "mailbox": row["mailbox"],
                "rank": None,
                "snippet": clean_snip,
                "notion_page_id": row["notion_page_id"],
                "notion_url": None,
                "source": "body",
                "filename": None,
                "ai_priority": map_priority(row["ai_priority"]),
                "lang": None,
            }
        return out
