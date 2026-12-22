"""把搜索词编译成检索单元，并在各全文索引上执行。

一个 ``TextUnit`` 是结果必须满足的一个条件：单元内各索引取并集，单元之间取交集。
邮件、附件和 Teams 消息用同一份编译结果。
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from typing import Optional

from loguru import logger

from src.repository.cjk_bigram import is_pure_cjk_bigram
from src.repository.email_models import (
    _FTS5_OPERATORS,
    _count_cjk_chars,
    _is_simple_natural_query,
    _quote_fts_token,
    _route_text_term,
    smart_query_transform,
)
from src.repository.search_query import ParsedSearchQuery, TextTerm, escape_like_value


@dataclass
class TextUnit:
    """各字段都是「满足任意一个即可」，为空表示该索引不参与。"""

    unicode: str = ""
    trigram: str = ""
    #: 两字词及其限定列；分词索引查不到短于 3 字符的词，走双字索引或 LIKE。
    pairs: list[tuple[str, Optional[str]]] = field(default_factory=list)
    #: 原词，外层任一、内层全部。用来匹配没进全文索引的短字段（发件人姓名）。
    words: list[list[str]] = field(default_factory=list)
    #: 含限定到正文/标题/发件人列的词，不适用于附件。
    column_scoped: bool = False


def term_fts_payload(term: TextTerm) -> str:
    """单个词在 unicode61 索引上的 MATCH 表达式，不带列限定。"""
    if term.is_phrase or term.force_quoted or not _is_simple_natural_query(term.value):
        return _quote_fts_token(term.value)
    return smart_query_transform(term.value)


def term_fts_expr(term: TextTerm) -> str:
    expr = term_fts_payload(term)
    return f"{term.column} : {expr}" if term.column and expr else expr


def _is_handwritten_fts(parsed: ParsedSearchQuery) -> bool:
    return parsed.is_plain_passthrough and any(
        term.value in _FTS5_OPERATORS or any(c in term.value for c in '*():"')
        for term in parsed.fts_terms
    )


def positive_words(parsed: ParsedSearchQuery) -> list[str]:
    """用于高亮的搜索词。"""
    values = [
        term.value
        for term in (*parsed.fts_terms, *(t for g in parsed.fts_or_groups for t in g))
        if term.column_table != "recipient"
    ]
    if _is_handwritten_fts(parsed):
        text = "".join(c if c.isalnum() or c.isspace() else " " for c in " ".join(values))
        values = [w for w in text.split() if w not in _FTS5_OPERATORS]
    return values


def compile_text_units(
    parsed: ParsedSearchQuery, *, trigram: bool, latin_trigram: bool
) -> list[TextUnit]:
    """编译正向搜索词。

    有裸词时，限定到列的词只当过滤条件（见 ``_build_constraint_predicates``）；
    只有列限定词时，它们自己就是检索单元。
    """
    terms = [t for t in parsed.fts_terms if t.column is None]
    groups = [
        g
        for g in parsed.fts_or_groups
        if any(t.column is None for t in g)
        and not any(t.column_table == "recipient" for t in g)
    ]
    if not terms and not groups:
        terms = [t for t in parsed.fts_terms if t.column_table == "body"]
        groups = [
            g for g in parsed.fts_or_groups if all(t.column_table == "body" for t in g)
        ]
    members = [*terms, *(t for g in groups for t in g)]
    if not members:
        return []
    if trigram and any(_count_cjk_chars(t.value) for t in members):
        units = [compile_alternatives([t], latin_trigram=latin_trigram) for t in terms]
        units += [compile_alternatives(g, latin_trigram=latin_trigram) for g in groups]
        return [u for u in units if u.unicode or u.trigram or u.pairs]

    # 没有中文时整个查询是一个单元：所有词要落在同一封正文或同一个附件里。
    handwritten = _is_handwritten_fts(parsed)
    if parsed.is_plain_passthrough:
        unicode = smart_query_transform(parsed.original_query)
    else:
        exprs = [term_fts_expr(t) for t in terms]
        exprs += ["(" + " OR ".join(f"({term_fts_expr(t)})" for t in g) + ")" for g in groups]
        unicode = " AND ".join(e for e in exprs if e)
    scoped = any(t.column for t in members)
    literal = not (handwritten or scoped or groups)
    phrase = " ".join(t.value for t in terms)
    return [
        TextUnit(
            unicode=unicode,
            trigram=(
                _quote_fts_token(phrase)
                if literal and trigram and latin_trigram and len(phrase) >= 3
                else ""
            ),
            words=[[t.value for t in terms]] if literal else [],
            column_scoped=scoped,
        )
    ]


def compile_alternatives(terms: list[TextTerm], *, latin_trigram: bool) -> TextUnit:
    """一组「任一命中即可」的词 → 一个单元；单字中文被跳过。"""
    unit = TextUnit(column_scoped=any(t.column for t in terms))
    unicode: list[str] = []
    trigram: list[str] = []
    for term in terms:
        prefix = f"{term.column} : " if term.column else ""
        route = _route_text_term(term.value)
        if route.route == "too_short":
            continue
        if route.route == "unicode":
            unicode.append(term_fts_expr(term))
            if latin_trigram and len(term.value) >= 3 and term.column is None:
                trigram.append(_quote_fts_token(term.value))
        elif route.trigram_mode == "match":
            trigram.append(prefix + _quote_fts_token(route.trigram_core))
        else:
            unit.pairs.append((route.trigram_core, term.column))
        if term.column is None:
            unit.words.append([term.value])
    unit.unicode = _join_or(unicode)
    unit.trigram = _join_or(trigram)
    return unit


def _join_or(exprs: list[str]) -> str:
    return exprs[0] if len(exprs) == 1 else " OR ".join(f"({e})" for e in exprs)


def short_column_ids(
    conn: sqlite3.Connection, unit: TextUnit, *, table: str, key: str, column: str
) -> set[int]:
    """在没进全文索引的短字段（人名、文件名）里按子串匹配。"""
    usable = [
        words
        for words in unit.words
        if all(len(w) >= 3 or _count_cjk_chars(w) for w in words)
    ]
    if not usable:
        return set()
    where = " OR ".join(
        "(" + " AND ".join(f"{column} LIKE ? ESCAPE '\\'" for _ in words) + ")"
        for words in usable
    )
    rows = conn.execute(
        f"SELECT {key} FROM {table} WHERE {where}",
        [f"%{escape_like_value(w)}%" for words in usable for w in words],
    )
    return {row[0] for row in rows}


def raise_if_interrupted(error: sqlite3.OperationalError) -> None:
    """查询被 ``interrupt()`` 中断时不能当成「语法错误 / 表缺失」吞掉。"""
    if getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_INTERRUPT:
        raise error


@dataclass(frozen=True)
class TextIndex:
    """同一份内容的几张全文表，rowid 相同。"""

    trigram: str
    unicode: str
    columns: tuple[str, ...]
    unicode_columns: tuple[str, ...]
    bigram: str = ""
    #: 列名 → 双字索引里的列名。
    bigram_columns: dict[str, str] = field(default_factory=dict)
    #: 两字词是否带全文分值；LIKE 没有分值，两条路径要排出同样的顺序时设为 False。
    rank_pairs: bool = True

    def match(
        self,
        conn: sqlite3.Connection,
        unit: TextUnit,
        *,
        columns: Optional[tuple[str, ...]] = None,
        ranked: bool = False,
        bigram_ready: bool = True,
    ) -> dict[int, float]:
        """命中的 rowid → 归一化分值（0 到 1，``ranked=False`` 时恒为 0）。"""
        targets = columns or self.columns
        found: dict[int, float] = {}
        unicode_targets = [c for c in targets if c in self.unicode_columns]
        if unit.unicode and unicode_targets:
            self._collect(
                conn, found, self.unicode, unit.unicode,
                unicode_targets if columns else None, ranked,
            )
        if unit.trigram:
            # 整词索引已经给出分值时，子串索引只负责补召回。
            self._collect(
                conn, found, self.trigram, unit.trigram,
                targets if columns else None, ranked and not found,
            )
        for value, column in unit.pairs:
            scoped = [c for c in targets if column in (None, c)]
            if not scoped:
                continue
            if self.bigram and bigram_ready and is_pure_cjk_bigram(value):
                self._collect(
                    conn, found, self.bigram, _quote_fts_token(value),
                    [self.bigram_columns[c] for c in scoped], ranked and self.rank_pairs,
                )
            else:
                where = " OR ".join(f"{c} LIKE ? ESCAPE '\\'" for c in scoped)
                self._run(
                    conn, found, f"SELECT rowid, 0 FROM {self.trigram} WHERE {where}",
                    [f"%{escape_like_value(value)}%"] * len(scoped),
                )
        return found

    def _collect(
        self,
        conn: sqlite3.Connection,
        found: dict[int, float],
        table: str,
        expr: str,
        columns: Optional[list[str] | tuple[str, ...]],
        ranked: bool,
    ) -> None:
        match = f"{{{' '.join(columns)}}} : ({expr})" if columns else expr
        self._run(
            conn, found,
            f"SELECT rowid, {'rank' if ranked else '0'} FROM {table} WHERE {table} MATCH ?",
            [match],
        )

    @staticmethod
    def _run(
        conn: sqlite3.Connection, found: dict[int, float], sql: str, params: list
    ) -> None:
        try:
            rows = conn.execute(sql, params).fetchall()
        except sqlite3.OperationalError as e:
            raise_if_interrupted(e)
            # 手写语法有误或旧库缺表：这个索引不提供结果。
            logger.warning(f"search: full-text query {params!r} failed: {e}")
            return
        # 常见词有上万个命中，逐行循环在这里占一半耗时。
        scores = dict(rows)
        best = min(scores.values(), default=0)
        if best < 0:
            scores = {rowid: rank / best for rowid, rank in scores.items()}
            for rowid in scores.keys() & found.keys():
                scores[rowid] = max(scores[rowid], found[rowid])
        else:
            scores = dict.fromkeys(scores, 0.0)
            scores.update(found)
        found.update(scores)


EMAIL_BODY_INDEX = TextIndex(
    trigram="email_body_fts_trigram",
    unicode="email_body_fts",
    columns=("body_markdown", "subject", "sender"),
    unicode_columns=("body_markdown", "subject", "sender"),
    bigram="email_body_fts_cjk2",
    bigram_columns={
        "body_markdown": "body_bg", "subject": "subject_bg", "sender": "sender_bg",
    },
)
EMAIL_ATTACHMENT_INDEX = TextIndex(
    trigram="email_attachment_fts_trigram",
    unicode="email_attachment_fts",
    columns=("filename", "text_content"),
    unicode_columns=("text_content",),
    bigram="email_attachment_fts_cjk2",
    bigram_columns={"filename": "filename_bg", "text_content": "text_bg"},
)
