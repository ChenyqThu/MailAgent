"""Structured search predicate & FTS5 compiler mixin for EmailRepository."""

from __future__ import annotations

from typing import Optional

from src.repository.cjk_bigram import is_pure_cjk_bigram
from src.repository.email_models import (
    EmailSearchHit,
    _count_cjk_chars,
    _quote_fts_token,
    _route_text_term,
)
from src.repository.search_query import (
    FilterPredicate,
    ParsedSearchQuery,
    TextTerm,
    escape_like_value,
)
from src.repository.search_units import EMAIL_BODY_INDEX, term_fts_expr, term_fts_payload


class _EmailSearchPredicatesMixin:
    """Boolean AST compilation to CJK trigram / FTS5 / recipient predicates."""

    @staticmethod
    def _is_recipient_term(term: TextTerm) -> bool:
        """T8: term 是否限定到收件人表 (email_recipient_fts) 列。"""
        return term.column_table == "recipient"

    @staticmethod
    def _is_bare_fulltext_term(term: TextTerm) -> bool:
        """裸全文 term: 既非 T6 列词 (column_table='body') 也非 T8 收件人词
        (column_table='recipient')。仅这类 term 在 trigram 接管范围内。"""
        return term.column is None and term.column_table is None

    @classmethod
    def _term_has_cjk(cls, term: TextTerm) -> bool:
        return cls._is_bare_fulltext_term(term) and _count_cjk_chars(term.value) > 0

    @classmethod
    def _term_is_body_column_cjk(cls, term: TextTerm) -> bool:
        """body 列 term (T6 body:/subject~:/sender~:, column_table='body') 且值含 CJK (1g)。

        收件人列 (column_table='recipient', to~:/cc~:/from~:) 不算 —— recipient 表无
        trigram 变体 (PRD out of scope), 它们照旧走 email_recipient_fts unicode61。
        """
        return (
            term.column_table == "body"
            and term.column is not None
            and _count_cjk_chars(term.value) > 0
        )

    _cjk2_ready_memo = False

    def _bigram_index_ready(self) -> bool:
        """双字索引是否可用 (存量回填完成后恒可用, 未完成时回退 LIKE)。"""
        if not self._cjk2_ready_memo:
            conn = self._connect()
            try:
                self._cjk2_ready_memo = self._cjk2_ready(
                    conn
                ) and self._attachment_trigram_table_present(conn)
            finally:
                conn.close()
        return self._cjk2_ready_memo

    def _use_cjk2(self, value: str) -> bool:
        return is_pure_cjk_bigram(value) and self._bigram_index_ready()

    def _cjk_term_in_predicate(
        self, term: TextTerm, *, negate: bool
    ) -> Optional[FilterPredicate]:
        """把一个裸 CJK term 编译成 IN / NOT IN 子查询谓词 (整 term 走 trigram 子串)。

        路由复用 ``_route_text_term`` (与 plain trigram 路径同一份分类语义):
          - trigram_mode='match' (整 term >=3 字) → ``email_body_fts_trigram MATCH '<整串短语>'``
          - trigram_mode='like'  (整 term =2 字)  → trigram 表 ``(body/subject/sender LIKE '%整串%')``
          - too_short (整词 1 字 CJK) → 返回 None (caller 跳过, warning 已由 caller 收集)
        整串子串检索, 不再拆段 (与历史 bug 修复一致: 混合词 ``redis培训`` 作为连续串整体匹配)。
        负向 → 对称 NOT IN。
        """
        route = _route_text_term(term.value)
        if route.route == "too_short":
            return None

        in_kw = "NOT IN" if negate else "IN"
        if route.trigram_mode == "match":
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts_trigram "
                f"WHERE email_body_fts_trigram MATCH ?)",
                (_quote_fts_token(route.trigram_core),),
            )
        # trigram_mode == 'like' (2 字 CJK)
        if self._use_cjk2(route.trigram_core):
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts_cjk2 "
                f"WHERE email_body_fts_cjk2 MATCH ?)",
                (_quote_fts_token(route.trigram_core),),
            )
        like = f"%{escape_like_value(route.trigram_core)}%"
        return FilterPredicate(
            f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts_trigram "
            f"WHERE body_markdown LIKE ? ESCAPE '\\' "
            f"OR subject LIKE ? ESCAPE '\\' "
            f"OR sender LIKE ? ESCAPE '\\')",
            (like, like, like),
        )

    def _column_cjk_term_predicate(
        self, term: TextTerm, *, negate: bool
    ) -> Optional[FilterPredicate]:
        """1g: body 列 term (body:/subject~:/sender~:) 且值含 CJK → trigram 表**同名列**
        column-filter 子查询谓词。

        列映射 body_markdown/subject/sender 与主表一致 (``term.column`` 直接就是 trigram
        表列名)。整 term 走子串检索, 与裸 CJK 词同规则:
          - trigram_mode='match' (整 term >=3 字) → ``email_body_fts_trigram MATCH '<col> : "<短语>"'``
          - trigram_mode='like'  (整 term =2 字)  → trigram 表 ``<col> LIKE '%值%'``
          - too_short (1 字) → None (caller 跳过, warning 由 _collect_cjk_term_warnings 收集)
        负向 (``-body:产品``) → 对称 NOT IN。值无 CJK 的列 term 不进此路 (caller 已过滤)。
        收件人列 (to~:/cc~:/from~:) 不进此路 —— recipient 表无 trigram 变体 (PRD out of scope)。
        """
        route = _route_text_term(term.value)
        if route.route == "too_short":
            return None
        col = term.column  # body_markdown / subject / sender (与 trigram 表列同名)
        in_kw = "NOT IN" if negate else "IN"
        if route.trigram_mode == "match":
            match_expr = f"{col} : {_quote_fts_token(route.trigram_core)}"
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts_trigram "
                f"WHERE email_body_fts_trigram MATCH ?)",
                (match_expr,),
            )
        # trigram_mode == 'like' (2 字 CJK): 该列 LIKE 兜底。
        if self._use_cjk2(route.trigram_core):
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts_cjk2 "
                f"WHERE email_body_fts_cjk2 MATCH ?)",
                (f"{EMAIL_BODY_INDEX.bigram_columns[col]} : {_quote_fts_token(route.trigram_core)}",),
            )
        like = f"%{escape_like_value(route.trigram_core)}%"
        return FilterPredicate(
            f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts_trigram "
            f"WHERE {col} LIKE ? ESCAPE '\\')",
            (like,),
        )

    def _cjk_predicate_for_term(
        self, term: TextTerm, *, negate: bool
    ) -> Optional[FilterPredicate]:
        """单个正向/负向 term 的 CJK trigram 谓词。

        裸全文 CJK 词 → ``_cjk_term_in_predicate``；body 列 CJK 词 (1g) →
        ``_column_cjk_term_predicate``；其余 (非 CJK / 收件人列) → None。
        """
        if self._term_has_cjk(term):
            return self._cjk_term_in_predicate(term, negate=negate)
        if self._term_is_body_column_cjk(term):
            return self._column_cjk_term_predicate(term, negate=negate)
        return None

    def _collect_cjk_term_warnings(self, parsed: ParsedSearchQuery) -> list[str]:
        """收集 parsed 路径 CJK 词的 1 字拦截 warning (cjk_too_short:<字>)。

        1 字 CJK 被跳过 + 透传 warning。
        覆盖正向/负向的裸 CJK 词 + body 列 CJK 词 (1g)。OR 组成员 warning 不收
        (整组按可召回成员生效, 与既有 OR 组不产 warning 的语义一致)。
        """
        warnings: list[str] = []
        for term in (*parsed.fts_terms, *parsed.neg_fts_terms):
            if self._term_has_cjk(term) or self._term_is_body_column_cjk(term):
                warnings.extend(_route_text_term(term.value).warnings)
        return warnings

    def _attachment_content_predicate(
        self, value: str, *, negate: bool
    ) -> Optional[FilterPredicate]:
        """把一个 ``attachment:`` 值编译成附件内容 IN/NOT-IN 子查询谓词 (D3)。

        EXISTS-join 回 email (``email_attachment.id = fts.rowid`` → ``a.internal_id``):
          - trigram_enabled:
            - >=3 字符 (任意文种) → ``email_attachment_fts_trigram MATCH`` (默认跨
              filename + text_content 两列 → 文件名/正文子串同路)
            - 2 字 CJK / 短拉丁 (<3) → trigram 表 filename/text_content LIKE 兜底
              (MATCH <3 字符无召回)
            - 1 字 CJK → None (拦截; warning 由 _collect_attachment_term_warnings 收集)
          - trigram off → 降级 ``email_attachment_fts`` (unicode61, 仅 text_content) MATCH
            整词语义 (CJK 大概率 0 命中 = master-off 既有降级语义, 不含 filename 列)。
        不过滤 inline —— 镜像附件融合 lane (_attachment_trigram_match_entries), 且 inline
        附件结构性进不了 FTS (登记面只 enqueue 非 inline, trigram/unicode 表都只索引
        status='extracted')。与 has:attachment (存在性) 正交。graceful degrade: 表缺失
        (v38 旧库) → 谓词 AND 在它所在的每条候选语句里, 语句抛 OperationalError 被
        语句级 try/except 接住返回 [] → 含 attachment: 的查询**整体返回空** (fail-closed,
        不崩; **不是**「谓词静默失效=过滤放宽」)。pin: TestAttachmentTrigramLaneDegrade。
        """
        in_kw = "NOT IN" if negate else "IN"
        if not self.trigram_enabled:
            # master off: 降级 email_attachment_fts (unicode61, text_content only) 整词 MATCH。
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT a.internal_id FROM email_attachment_fts "
                f"JOIN email_attachment a ON a.id = email_attachment_fts.rowid "
                f"WHERE email_attachment_fts MATCH ?)",
                (_quote_fts_token(value),),
            )
        route = _route_text_term(value)
        if route.route == "too_short":
            return None
        use_match = (route.route == "trigram" and route.trigram_mode == "match") or (
            route.route == "unicode" and len(route.original) >= 3
        )
        if use_match:
            phrase = _quote_fts_token(
                route.trigram_core if route.route == "trigram" else route.original
            )
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT a.internal_id "
                f"FROM email_attachment_fts_trigram "
                f"JOIN email_attachment a ON a.id = email_attachment_fts_trigram.rowid "
                f"WHERE email_attachment_fts_trigram MATCH ?)",
                (phrase,),
            )
        # 2 字 CJK / 短拉丁: trigram 表 filename/text_content LIKE 兜底。
        core = route.trigram_core if route.route == "trigram" else route.original
        if self._use_cjk2(core):
            return FilterPredicate(
                f"m.internal_id {in_kw} (SELECT a.internal_id "
                f"FROM email_attachment_fts_cjk2 "
                f"JOIN email_attachment a ON a.id = email_attachment_fts_cjk2.rowid "
                f"WHERE email_attachment_fts_cjk2 MATCH ?)",
                (_quote_fts_token(core),),
            )
        like = f"%{escape_like_value(core)}%"
        return FilterPredicate(
            f"m.internal_id {in_kw} (SELECT a.internal_id "
            f"FROM email_attachment_fts_trigram "
            f"JOIN email_attachment a ON a.id = email_attachment_fts_trigram.rowid "
            f"WHERE email_attachment_fts_trigram.filename LIKE ? ESCAPE '\\' "
            f"OR email_attachment_fts_trigram.text_content LIKE ? ESCAPE '\\')",
            (like, like),
        )

    def _build_attachment_content_predicates(
        self, parsed: ParsedSearchQuery
    ) -> list[FilterPredicate]:
        """把 parsed 路径的 attachment: 值编译成附件内容 AND/NOT 谓词 (D1-D3)。

        正向 → IN 子查询 (AND 进 predicates)；负向 (-attachment:) → NOT IN 子查询。
        1 字 CJK 值 (trigram-on) 返回 None → 跳过 (warning 另行收集)。恒建 (不受 flag
        门控): flag=on 走 trigram 路由, flag=off 走 email_attachment_fts unicode61 降级。
        """
        predicates: list[FilterPredicate] = []
        for value in parsed.attachment_terms:
            pred = self._attachment_content_predicate(value, negate=False)
            if pred is not None:
                predicates.append(pred)
        for value in parsed.neg_attachment_terms:
            pred = self._attachment_content_predicate(value, negate=True)
            if pred is not None:
                predicates.append(pred)
        return predicates

    def _collect_attachment_term_warnings(
        self, parsed: ParsedSearchQuery
    ) -> list[str]:
        """收集 attachment: 值的 1 字 CJK 拦截 warning (cjk_too_short:<字>)。

        仅 trigram-on 生效 (与裸 CJK 词一致; trigram-off 走整词 MATCH 降级, 不拦截)。
        """
        warnings: list[str] = []
        for value in (*parsed.attachment_terms, *parsed.neg_attachment_terms):
            route = _route_text_term(value)
            if route.route == "too_short":
                warnings.extend(route.warnings)
        return warnings

    def _build_constraint_predicates(
        self, parsed: ParsedSearchQuery
    ) -> list[FilterPredicate]:
        """除「正向裸搜索词」以外的全部硬条件: 任何来源的候选都必须满足。

        含字段过滤 (正/负/OR 组)、收件人列、排除词、attachment: 与限定到正文/标题/
        发件人列的词。
        """
        predicates = [
            *parsed.filters,
            *self._compile_or_filter_groups(parsed.or_filter_groups),
            *(FilterPredicate(f"NOT ({p.sql})", p.params) for p in parsed.neg_filters),
            *self._build_recipient_predicates(parsed),
            *self._build_attachment_content_predicates(parsed),
        ]
        body_exprs = [
            ("IN", self._build_fts_or_group(group))
            for group in parsed.fts_or_groups
            if all(term.column_table == "body" for term in group)
        ]
        for terms, negate in ((parsed.fts_terms, False), (parsed.neg_fts_terms, True)):
            for term in terms:
                if self._is_recipient_term(term) or (term.column is None and not negate):
                    continue
                if self.trigram_enabled and _count_cjk_chars(term.value) > 0:
                    predicate = self._cjk_predicate_for_term(term, negate=negate)
                    if predicate is not None:
                        predicates.append(predicate)
                else:
                    body_exprs.append(
                        ("NOT IN" if negate else "IN", term_fts_expr(term))
                    )
        predicates.extend(
            FilterPredicate(
                f"m.internal_id {in_kw} (SELECT rowid FROM email_body_fts "
                f"WHERE email_body_fts MATCH ?)",
                (expr,),
            )
            for in_kw, expr in body_exprs
            if expr
        )
        return predicates

    def _recipient_match_expr(self, term: TextTerm) -> str:
        """单个收件人列 term 编译成 email_recipient_fts 的 MATCH 片段 `<col>:<expr>`。"""
        expr = term_fts_payload(term)
        if not expr or not term.column:
            return ""
        return f"{term.column} : {expr}"

    def _build_recipient_predicates(
        self, parsed: ParsedSearchQuery
    ) -> list[FilterPredicate]:
        """T8: 把收件人列 term 编译成 email_recipient_fts 的 IN-子查询 AND 谓词。

        - 正向 term / 全 recipient 的 OR 组 → ``m.internal_id IN (SELECT rowid ...)``。
        - 负向 term → ``m.internal_id NOT IN (...)`` (多负向收件人 term 各自一条 NOT IN)。
        - graceful degrade: recipient_fts 表缺失 (旧库未迁移) 时由 caller 的 try/except
          吞掉该谓词 → 该 term 不约束结果 (不崩)。
        """
        predicates: list[FilterPredicate] = []

        # 正向单 term。
        for term in parsed.fts_terms:
            if not self._is_recipient_term(term):
                continue
            expr = self._recipient_match_expr(term)
            if not expr:
                continue
            predicates.append(FilterPredicate(
                "m.internal_id IN (SELECT rowid FROM email_recipient_fts "
                "WHERE email_recipient_fts MATCH ?)",
                (expr,),
            ))

        # 正向 OR 组 (全为收件人列 term)：组内 OR 进同一个 MATCH 表达式。
        for group in parsed.fts_or_groups:
            if not any(self._is_recipient_term(term) for term in group):
                continue
            exprs = [self._recipient_match_expr(term) for term in group]
            exprs = [e for e in exprs if e]
            if not exprs:
                continue
            match_expr = " OR ".join(f"({e})" for e in exprs)
            predicates.append(FilterPredicate(
                "m.internal_id IN (SELECT rowid FROM email_recipient_fts "
                "WHERE email_recipient_fts MATCH ?)",
                (match_expr,),
            ))

        # 负向 term。
        for term in parsed.neg_fts_terms:
            if not self._is_recipient_term(term):
                continue
            expr = self._recipient_match_expr(term)
            if not expr:
                continue
            predicates.append(FilterPredicate(
                "m.internal_id NOT IN (SELECT rowid FROM email_recipient_fts "
                "WHERE email_recipient_fts MATCH ?)",
                (expr,),
            ))

        return predicates

    def _build_positive_recipient_fts_expr(self, parsed: ParsedSearchQuery) -> str:
        """把所有正向收件人列 term 合成一条 email_recipient_fts MATCH 表达式 (AND 连接)。

        供 recipient-only 路径直接对 email_recipient_fts MATCH 取 bm25 排名。
        单 term → `<col>:<expr>`；全 recipient 的 OR 组 → `((c1:e1) OR (c2:e2))`。
        无正向收件人 term → 空串 (caller 不走 recipient-only 路径)。
        """
        parts: list[str] = []
        for term in parsed.fts_terms:
            if not self._is_recipient_term(term):
                continue
            expr = self._recipient_match_expr(term)
            if expr:
                parts.append(f"({expr})")
        for group in parsed.fts_or_groups:
            if not any(self._is_recipient_term(term) for term in group):
                continue
            exprs = [self._recipient_match_expr(term) for term in group]
            exprs = [e for e in exprs if e]
            if exprs:
                parts.append("(" + " OR ".join(f"({e})" for e in exprs) + ")")
        return " AND ".join(parts)

    def _search_recipient_fts_ranked(
        self,
        *,
        recipient_fts_expr: str,
        metadata_predicates: list[FilterPredicate],
        limit: int,
        query_for_log: str,
    ) -> list[EmailSearchHit]:
        """T8 recipient-only 排名路径: FROM email_recipient_fts MATCH + JOIN metadata。

        bm25 升序 (最相关在前) + date_received DESC tie-break。snippet 留空
        (收件人命中不产正文 snippet, 前端按 body 兜底)。graceful degrade:
        recipient_fts 表缺失 (旧库未迁移) → OperationalError 被接住 → 返回 []。
        """
        if not recipient_fts_expr or limit <= 0:
            return []
        sql = """
            SELECT m.internal_id,
                   COALESCE(m.subject, '')        AS subject,
                   COALESCE(m.sender, '')         AS sender,
                   m.date_received,
                   m.mailbox,
                   m.notion_page_id,
                   ''                             AS snippet,
                   bm25(email_recipient_fts)      AS rank__AI_SELECT__
              FROM email_recipient_fts
              JOIN email_metadata m ON m.internal_id = email_recipient_fts.rowid__AI_JOIN__
             WHERE email_recipient_fts MATCH ?
        """
        params: list = [recipient_fts_expr]
        for predicate in metadata_predicates:
            sql += f" AND ({predicate.sql})"
            params.extend(predicate.params)
        sql += " ORDER BY rank, datetime(m.date_received) DESC LIMIT ?"
        params.append(limit)
        return self._execute_email_search(sql, params, query_for_log)

    def _build_fts_or_group(self, group: list[TextTerm]) -> str:
        parts = [term_fts_expr(term) for term in group]
        parts = [p for p in parts if p]
        if len(parts) <= 1:
            return parts[0] if parts else ""
        return "(" + " OR ".join(f"({part})" for part in parts) + ")"

    @staticmethod
    def _compile_or_filter_groups(
        groups: list[list[FilterPredicate]],
    ) -> list[FilterPredicate]:
        predicates: list[FilterPredicate] = []
        for group in groups:
            sql_parts: list[str] = []
            params: list = []
            for predicate in group:
                sql_parts.append(f"({predicate.sql})")
                params.extend(predicate.params)
            if sql_parts:
                predicates.append(FilterPredicate(" OR ".join(sql_parts), tuple(params)))
        return predicates
