"""Search Query DSL v1 parser.

本模块只做 query string → 结构化查询的宽容解析，以及字段过滤器的
参数化 SQL 谓词生成。FTS5 文本片段最终如何套用 CJK smart transform，
由 ``email_repository`` 负责，避免和既有搜索实现形成循环依赖。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone, tzinfo
import re
from typing import Any, Literal, Optional

from src.mail.mailbox_semantics import (
    ARCHIVE_LABEL,
    DRAFTS_LABEL,
    INBOX_LABEL,
    SENT_LABEL,
)


@dataclass(frozen=True)
class TextTerm:
    """一个全文检索 unit。

    ``column`` 标记该 term 限定到哪个 FTS5 列。``column_table`` 标记该列属于哪张
    FTS5 表（T6 的 body:/subject~:/sender~: 属 ``email_body_fts``；T8 的
    to~:/cc~:/from~: 属 ``email_recipient_fts`` 并行表）。裸全文 term 两者都为 None。
    """

    value: str
    is_phrase: bool = False
    force_quoted: bool = False
    column: Optional[
        Literal["body_markdown", "subject", "sender", "to_addr", "cc_addr", "sender_name"]
    ] = None
    column_table: Optional[Literal["body", "recipient"]] = None


@dataclass(frozen=True)
class FilterPredicate:
    """参数化 SQL 谓词片段。

    ``sql`` 只包含占位符，参数全部放在 ``params``。片段默认使用
    ``email_metadata`` 的别名 ``m``。
    """

    sql: str
    params: tuple[Any, ...] = ()


@dataclass
class ParsedSearchQuery:
    """Search Query DSL v1 的解析结果。"""

    original_query: str
    fts_terms: list[TextTerm] = field(default_factory=list)
    fts_or_groups: list[list[TextTerm]] = field(default_factory=list)
    neg_fts_terms: list[TextTerm] = field(default_factory=list)
    filters: list[FilterPredicate] = field(default_factory=list)
    or_filter_groups: list[list[FilterPredicate]] = field(default_factory=list)
    neg_filters: list[FilterPredicate] = field(default_factory=list)
    # attachment: 内容检索 (D1-D3): 原始值列表, 由 repo 侧按 SEARCH_TRIGRAM_ENABLED
    # flag-aware 编译成附件表 IN/NOT-IN 谓词 (parser 无 flag 上下文, 故只存值)。
    attachment_terms: list[str] = field(default_factory=list)
    neg_attachment_terms: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    is_plain_passthrough: bool = False
    sort: Optional[str] = None  # T2: 'relevance' | 'date' | 'oldest'（None=默认排序）
    #: 查询里写了日期条件或年份：要找的是某个时间的内容，排序不再偏向近期。
    has_date_condition: bool = False


@dataclass(frozen=True)
class _Unit:
    kind: Literal["text", "filter"]
    value: TextTerm | FilterPredicate
    negated: bool = False


_FIELD_RE = re.compile(r"^([A-Za-z_]+~?):(.*)$")
_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_RELATIVE_RE = re.compile(r"^([1-9]\d*)([dwmy])$", re.IGNORECASE)

_DATE_FIELDS = frozenset({"after", "before", "date", "newer_than", "older_than"})
#: 独立的年份：``2024``、``2024年``、``2024-05``；型号和版本号里的数字不算。
_YEAR_RE = re.compile(r"(?<![\w.])(?:19|20)\d{2}(?=年|$|\"|\s|[-/.]\d{1,2}(?!\d))")

_FIELD_ALIASES: dict[str, str] = {
    "from": "from",
    "to": "to",
    "cc": "cc",
    "subject": "subject",
    "mailbox": "mailbox",
    "in": "mailbox",
    "after": "after",
    "since": "after",
    "before": "before",
    "until": "before",
    "date": "date",
    "on": "date",
    "newer_than": "newer_than",
    "older_than": "older_than",
    "is": "is",
    "has": "has",
    "priority": "priority",
    # 附件文件名子串过滤 (D2): plain LIKE 谓词, 不进 trigram 家族, 不受 flag 影响,
    # 覆盖 <3 字符短值; 排除 inline 附件 (镜像 has:attachment)。attachment: (内容检索)
    # 不在此表 —— 它需 repo 侧 flag-aware 路由, 走主循环 _parse_attachment_token 拦截。
    "filename": "filename",
}

# T6: email_body_fts 列级 FTS 语法（body/subject/sender 同一张主表）。
_FTS_COLUMN_ALIASES: dict[str, Literal["body_markdown", "subject", "sender"]] = {
    "body": "body_markdown",
    "subject~": "subject",
    "sender~": "sender",
}

# T8: email_recipient_fts 并行表的列级 FTS 语法（收件人全文化, ②保守）。
# to~:/cc~:/from~: 查 email_recipient_fts（与 T6 的 body:/subject~:/sender~: 不同表），
# 与既有 to:/cc:/from: 的 LIKE 硬过滤并存、语义不变。
_FTS_RECIPIENT_COLUMN_ALIASES: dict[str, Literal["to_addr", "cc_addr", "sender_name"]] = {
    "to~": "to_addr",
    "cc~": "cc_addr",
    "from~": "sender_name",
}

_MAILBOX_ALIASES: dict[str, str] = {
    "inbox": INBOX_LABEL,
    "sent": SENT_LABEL,
    "archive": ARCHIVE_LABEL,
    "drafts": DRAFTS_LABEL,
}

_IS_FILTERS: dict[str, FilterPredicate] = {
    "read": FilterPredicate("COALESCE(m.is_read, 0) = ?", (1,)),
    "unread": FilterPredicate("COALESCE(m.is_read, 0) = ?", (0,)),
    # T4: 正向用 `m.col = 1` 命中 partial index（WHERE col=1）；反向/unread 保留
    # COALESCE 以兼容 NULL（NULL 视作未标记/未读）。
    "flagged": FilterPredicate("m.is_flagged = ?", (1,)),
    "unflagged": FilterPredicate("COALESCE(m.is_flagged, 0) = ?", (0,)),
    "pinned": FilterPredicate("m.is_pinned = ?", (1,)),
    "important": FilterPredicate("m.is_important = ?", (1,)),
}

_PRIORITY_ALIASES: dict[str, str] = {
    "urgent": "紧急",
    "紧急": "紧急",
    "important": "重要",
    "重要": "重要",
    "normal": "一般",
    "一般": "一般",
    "low": "低",
    "低": "低",
}

_SORT_ALIASES: dict[str, str] = {
    "relevance": "relevance",
    "date": "date",
    "newest": "date",
    "oldest": "oldest",
}


def parse_search_query(
    query: str,
    *,
    now: Optional[datetime | str] = None,
    tz_offset_minutes: Optional[int] = None,
    tz: Optional[tzinfo] = None,
) -> ParsedSearchQuery:
    """解析 Search Query DSL v1。``tz`` 优先于 ``tz_offset_minutes``，能正确处理夏令时。

    Parser 永不抛异常；无法理解的输入最多退化为普通文本搜索。
    """

    original_query = query or ""
    try:
        local_tz = tz or _local_timezone(tz_offset_minutes)
        now_dt = _coerce_now(now, local_tz)
        tokens, warnings = _tokenize(original_query)
        tokens = _merge_dangling_fields(tokens)
        parsed = ParsedSearchQuery(original_query=original_query, warnings=warnings)
        if not tokens:
            parsed.is_plain_passthrough = True
            return parsed

        elements: list[_Unit | str] = []
        saw_syntax = False
        for token in tokens:
            if token == "OR":
                elements.append("OR")
                saw_syntax = True
                continue
            matched_sort, sort_value = _parse_sort_token(token, parsed.warnings)
            if matched_sort:
                saw_syntax = True
                if sort_value is not None and parsed.sort is None:
                    parsed.sort = sort_value
                continue
            # attachment: 内容检索 (D3) 在主循环拦截 (镜像 sort: 手法): 它需 repo 侧
            # flag-aware 路由, 不进 FilterPredicate/OR 机制, 只把值存进 parsed。
            if _parse_attachment_token(token, parsed):
                saw_syntax = True
                continue
            unit, token_saw_syntax = _classify_token(
                token,
                warnings=parsed.warnings,
                now_dt=now_dt,
                local_tz=local_tz,
            )
            saw_syntax = saw_syntax or token_saw_syntax
            if unit is not None:
                elements.append(unit)

        parsed.has_date_condition = any(_mentions_date(token) for token in tokens)
        _apply_or_groups(elements, parsed)
        parsed.is_plain_passthrough = _is_plain_passthrough(parsed, saw_syntax)
        return parsed
    except Exception:
        return ParsedSearchQuery(
            original_query=original_query,
            fts_terms=[TextTerm(original_query)] if original_query else [],
            warnings=["parse_error"],
            is_plain_passthrough=True,
        )


def build_structured_filter_predicates(
    *,
    mailbox: Optional[str] = None,
    since_date: Optional[str] = None,
    until_date: Optional[str] = None,
    now: Optional[datetime | str] = None,
    tz_offset_minutes: Optional[int] = None,
) -> tuple[list[FilterPredicate], list[str]]:
    """把旧入口的结构化参数编译成和 DSL 相同的谓词。"""

    warnings: list[str] = []
    predicates: list[FilterPredicate] = []
    local_tz = _local_timezone(tz_offset_minutes)
    _coerce_now(now, local_tz)  # 保持 now 注入校验路径一致；当前结构化参数不用它。

    if mailbox:
        predicates.append(FilterPredicate("m.mailbox = ?", (mailbox,)))
    if since_date:
        pred = _date_predicate("after", since_date, warnings, local_tz)
        if pred is not None:
            predicates.append(pred)
    if until_date:
        pred = _date_predicate("before", until_date, warnings, local_tz)
        if pred is not None:
            predicates.append(pred)
    return predicates, warnings


def coerce_timestamp(
    now: Optional[datetime | str], tz_offset_minutes: Optional[int] = None
) -> float:
    return _coerce_now(now, _local_timezone(tz_offset_minutes)).timestamp()


def escape_like_value(value: str) -> str:
    """转义 LIKE pattern 中的通配符。"""

    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _tokenize(query: str) -> tuple[list[str], list[str]]:
    tokens: list[str] = []
    warnings: list[str] = []
    buf: list[str] = []
    in_quote = False

    for c in query:
        if c == '"':
            in_quote = not in_quote
            buf.append(c)
            continue
        if c.isspace() and not in_quote:
            if buf:
                tokens.append("".join(buf))
                buf = []
            continue
        buf.append(c)

    if buf:
        tokens.append("".join(buf))

    if in_quote:
        warnings.append("unclosed_quote")
        return query.split(), warnings
    return tokens, warnings


def _is_registered_field_token(token: str) -> bool:
    """token 去掉可选前导 ``-`` 后是否为已注册字段过滤器（含空值，如 ``from:``）或 ``sort:``。"""
    body = token[1:] if token.startswith("-") and len(token) > 1 else token
    match = _FIELD_RE.match(body)
    if match is None:
        return False
    name = match.group(1).lower()
    return (
        _FIELD_ALIASES.get(name) is not None
        or _FTS_COLUMN_ALIASES.get(name) is not None
        or _FTS_RECIPIENT_COLUMN_ALIASES.get(name) is not None
        or name == "sort"
        or name == "attachment"
    )


def _mentions_date(token: str) -> bool:
    match = _FIELD_RE.match(token.removeprefix("-"))
    if match is not None:
        return _FIELD_ALIASES.get(match.group(1).lower()) in _DATE_FIELDS
    return _YEAR_RE.search(token) is not None


def _parse_sort_token(token: str, warnings: list[str]) -> tuple[bool, Optional[str]]:
    """识别 ``sort:`` 排序覆盖 token（T2）。返回 (是否 sort token, 规范化值或 None)。

    ``sort:relevance|date|oldest``（``newest`` = ``date`` 别名）。非法值 → warning
    且 ``sort`` 不生效（仍 consume 该 token）。
    """
    match = _FIELD_RE.match(token)
    if match is None or match.group(1).lower() != "sort":
        return False, None
    raw = _strip_outer_quotes(match.group(2)).strip().lower()
    canonical = _SORT_ALIASES.get(raw)
    if canonical is None:
        warnings.append(f"unknown_value:sort:{raw}" if raw else "empty_value:sort")
        return True, None
    return True, canonical


def _parse_attachment_token(token: str, parsed: ParsedSearchQuery) -> bool:
    """识别 ``attachment:`` 内容检索字段 (D3), 把值存进 parsed 供 repo 侧编译。

    返回是否为 attachment token (含否定 ``-attachment:``)。空值 → warning + consume。
    值路由 (>=3 字符 trigram MATCH / 2 字 CJK LIKE / 1 字拦截 / flag-off 降级) 由
    ``EmailRepository`` 依 ``SEARCH_TRIGRAM_ENABLED`` 决定 —— parser 无 flag 上下文。
    """
    negated = token.startswith("-") and len(token) > 1
    body = token[1:] if negated else token
    match = _FIELD_RE.match(body)
    if match is None or match.group(1).lower() != "attachment":
        return False
    value = _strip_outer_quotes(match.group(2))
    if value == "":
        parsed.warnings.append("empty_value:attachment")
        return True
    if negated:
        parsed.neg_attachment_terms.append(value)
    else:
        parsed.attachment_terms.append(value)
    return True


def _merge_dangling_fields(tokens: list[str]) -> list[str]:
    """T0 容错：把孤立的 ``field:``（冒号后空值）与紧跟的下一个文本 token 合并。

    ``from: echo`` → ``from:echo``、``-from: echo`` → ``-from:echo``、
    ``from: "Zhang San"`` → ``from:"Zhang San"``。下列情况**不合并**（保持现状
    丢弃 + ``empty_value`` warning）：孤立 ``field:`` 在末尾、下一个 token 是
    另一个字段过滤器、或下一个 token 是孤立 ``OR``。
    """
    merged: list[str] = []
    i = 0
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        body = tok[1:] if tok.startswith("-") and len(tok) > 1 else tok
        match = _FIELD_RE.match(body)
        name = match.group(1).lower() if match is not None else ""
        if (
            match is not None
            and match.group(2) == ""  # 冒号后空值
            # 已注册字段、列级 FTS 字段（含收件人 to~:/cc~:/from~:）或 sort
            # （排序指令也享受冒号后空格容错）
            and (
                _FIELD_ALIASES.get(name) is not None
                or _FTS_COLUMN_ALIASES.get(name) is not None
                or _FTS_RECIPIENT_COLUMN_ALIASES.get(name) is not None
                or name == "sort"
                or name == "attachment"
            )
            and i + 1 < n  # 有下一个 token
            and tokens[i + 1] != "OR"
            and not _is_registered_field_token(tokens[i + 1])
        ):
            merged.append(tok + tokens[i + 1])
            i += 2
            continue
        merged.append(tok)
        i += 1
    return merged


def _classify_token(
    token: str,
    *,
    warnings: list[str],
    now_dt: datetime,
    local_tz: tzinfo,
) -> tuple[Optional[_Unit], bool]:
    negated = False
    body = token
    saw_syntax = False
    if body.startswith("-") and len(body) > 1:
        negated = True
        body = body[1:]
        saw_syntax = True

    field_match = _FIELD_RE.match(body)
    if field_match:
        field_name = field_match.group(1).lower()
        raw_value = field_match.group(2)
        # T6 主表列 (email_body_fts) 与 T8 收件人表列 (email_recipient_fts) 分属两张 FTS5 表。
        fts_column = _FTS_COLUMN_ALIASES.get(field_name)
        recipient_column = _FTS_RECIPIENT_COLUMN_ALIASES.get(field_name)
        if fts_column is not None or recipient_column is not None:
            saw_syntax = True
            value = _strip_outer_quotes(raw_value)
            if value == "":
                warnings.append(f"empty_value:{field_name}")
                return None, saw_syntax
            column = fts_column if fts_column is not None else recipient_column
            column_table = "body" if fts_column is not None else "recipient"
            return _Unit(
                "text",
                TextTerm(
                    value,
                    is_phrase=_is_quoted(raw_value),
                    column=column,
                    column_table=column_table,
                ),
                negated=negated,
            ), saw_syntax

        canonical = _FIELD_ALIASES.get(field_name)
        if canonical is None:
            return _Unit(
                "text",
                TextTerm(body, force_quoted=True),
                negated=negated,
            ), True

        saw_syntax = True
        value = _strip_outer_quotes(raw_value)
        if value == "":
            warnings.append(f"empty_value:{field_name}")
            return None, saw_syntax
        predicate = _build_filter_predicate(
            canonical,
            value,
            warnings=warnings,
            now_dt=now_dt,
            local_tz=local_tz,
        )
        if predicate is None:
            return None, saw_syntax
        return _Unit("filter", predicate, negated=negated), saw_syntax

    if _is_quoted(body):
        value = _strip_outer_quotes(body)
        if value == "":
            warnings.append("empty_text")
            return None, saw_syntax
        return _Unit("text", TextTerm(value, is_phrase=True), negated=negated), saw_syntax

    return _Unit("text", TextTerm(body), negated=negated), saw_syntax


def _apply_or_groups(elements: list[_Unit | str], parsed: ParsedSearchQuery) -> None:
    i = 0
    while i < len(elements):
        element = elements[i]
        if element == "OR":
            parsed.warnings.append("dangling_or")
            i += 1
            continue

        assert isinstance(element, _Unit)
        if i + 1 < len(elements) and elements[i + 1] == "OR":
            chain = [element]
            j = i
            dangling = False
            while j + 1 < len(elements) and elements[j + 1] == "OR":
                if j + 2 >= len(elements) or elements[j + 2] == "OR":
                    dangling = True
                    j += 1
                    break
                rhs = elements[j + 2]
                assert isinstance(rhs, _Unit)
                chain.append(rhs)
                j += 2

            invalid_reason = _or_invalid_reason(chain)
            if dangling:
                parsed.warnings.append("dangling_or")
            if invalid_reason is not None:
                parsed.warnings.append(invalid_reason)
                for unit in chain:
                    _append_unit(parsed, unit)
            elif chain[0].kind == "text":
                parsed.fts_or_groups.append([
                    unit.value for unit in chain if isinstance(unit.value, TextTerm)
                ])
            else:
                parsed.or_filter_groups.append([
                    unit.value for unit in chain if isinstance(unit.value, FilterPredicate)
                ])
            i = j + 1
            continue

        _append_unit(parsed, element)
        i += 1


def _or_invalid_reason(chain: list[_Unit]) -> Optional[str]:
    if any(unit.negated for unit in chain):
        return "unsupported_or:negated"
    first_kind = chain[0].kind
    if any(unit.kind != first_kind for unit in chain):
        return "unsupported_or:cross_class"
    return None


def _append_unit(parsed: ParsedSearchQuery, unit: _Unit) -> None:
    if unit.kind == "text":
        term = unit.value
        assert isinstance(term, TextTerm)
        if unit.negated:
            parsed.neg_fts_terms.append(term)
        else:
            parsed.fts_terms.append(term)
        return

    predicate = unit.value
    assert isinstance(predicate, FilterPredicate)
    if unit.negated:
        parsed.neg_filters.append(predicate)
    else:
        parsed.filters.append(predicate)


def _is_plain_passthrough(parsed: ParsedSearchQuery, saw_syntax: bool) -> bool:
    return (
        not saw_syntax
        and not parsed.filters
        and not parsed.or_filter_groups
        and not parsed.neg_filters
        and not parsed.fts_or_groups
        and not parsed.neg_fts_terms
    )


def _build_filter_predicate(
    field: str,
    value: str,
    *,
    warnings: list[str],
    now_dt: datetime,
    local_tz: tzinfo,
) -> Optional[FilterPredicate]:
    if field == "from":
        pattern = _like_pattern(value)
        return FilterPredicate(
            "(COALESCE(m.sender, '') LIKE ? ESCAPE '\\' "
            "OR COALESCE(m.sender_name, '') LIKE ? ESCAPE '\\')",
            (pattern, pattern),
        )
    if field == "to":
        return _like_predicate("m.to_addr", value)
    if field == "cc":
        return _like_predicate("m.cc_addr", value)
    if field == "subject":
        return _like_predicate("m.subject", value)
    if field == "mailbox":
        mailbox_value = _MAILBOX_ALIASES.get(value.lower(), value)
        return _like_predicate("m.mailbox", mailbox_value)
    if field in _DATE_FIELDS:
        window = date_window(field, value, now=now_dt, tz=local_tz)
        if window is None:
            code = "invalid_relative_date" if field.endswith("_than") else "invalid_date"
            warnings.append(f"{code}:{field}:{value}")
            return None
        return _window_predicate(*window)
    if field == "is":
        predicate = _IS_FILTERS.get(value.lower())
        if predicate is None:
            warnings.append(f"unknown_value:is:{value}")
        return predicate
    if field == "has":
        if value.lower() != "attachment":
            warnings.append(f"unknown_value:has:{value}")
            return None
        return FilterPredicate(
            "EXISTS (SELECT 1 FROM email_attachment a "
            "WHERE a.internal_id = m.internal_id AND COALESCE(a.is_inline, 0) = 0)"
        )
    if field == "priority":
        return _like_predicate("m.ai_priority", _PRIORITY_ALIASES.get(value.lower(), value))
    if field == "filename":
        # D2: 附件文件名子串 (plain LIKE, 排除 inline, CJK/拉丁同路, 覆盖 <3 字符短值)。
        # 不进 trigram 家族 → 无 flag/降级问题。与 attachment: (内容) 正交, 与
        # has:attachment (存在性) 正交。否定 -filename: 走既有 neg_filters NOT-wrap 机制。
        return FilterPredicate(
            "EXISTS (SELECT 1 FROM email_attachment a "
            "WHERE a.internal_id = m.internal_id AND COALESCE(a.is_inline, 0) = 0 "
            "AND COALESCE(a.filename, '') LIKE ? ESCAPE '\\')",
            (_like_pattern(value),),
        )
    return None


def _like_predicate(column: str, value: str) -> FilterPredicate:
    return FilterPredicate(
        f"COALESCE({column}, '') LIKE ? ESCAPE '\\'",
        (_like_pattern(value),),
    )


def _like_pattern(value: str) -> str:
    return f"%{escape_like_value(value)}%"


def _date_predicate(
    field: str,
    value: str,
    warnings: list[str],
    local_tz: tzinfo,
) -> Optional[FilterPredicate]:
    window = date_window(field, value, now=datetime.now(local_tz), tz=local_tz)
    if window is None:
        warnings.append(f"invalid_date:{field}:{value}")
        return None
    return _window_predicate(*window)


def date_window(
    field: str, value: str, *, now: datetime, tz: tzinfo
) -> Optional[tuple[Optional[datetime], Optional[datetime]]]:
    """日期条件对应的时间范围，含起点、不含终点；``None`` 端表示不限，整体 ``None`` 表示写法无效。"""
    if field in ("newer_than", "older_than"):
        match = _RELATIVE_RE.match(value)
        if not match:
            return None
        days = int(match.group(1)) * {"d": 1, "w": 7, "m": 30, "y": 365}[match.group(2).lower()]
        threshold = now - timedelta(days=days)
        return (threshold, None) if field == "newer_than" else (None, threshold)
    start = end = None
    if field != "before":
        start = _coerce_search_datetime(value, tz, end_of_day=False)
    if field != "after":
        end = _coerce_search_datetime(value, tz, end_of_day=True)
    return (start, end) if start or end else None


def _window_predicate(
    start: Optional[datetime], end: Optional[datetime]
) -> FilterPredicate:
    bounds = [(op, dt) for op, dt in ((">=", start), ("<", end)) if dt is not None]
    return FilterPredicate(
        " AND ".join(f"datetime(m.date_received) {op} datetime(?)" for op, _ in bounds),
        tuple(_to_utc_sqlite_value(dt) for _, dt in bounds),
    )


def _coerce_search_datetime(
    value: str,
    local_tz: tzinfo,
    *,
    end_of_day: bool,
) -> Optional[datetime]:
    raw = value.strip()
    try:
        if _DATE_ONLY_RE.match(raw):
            d = date.fromisoformat(raw)
            dt = datetime.combine(d, time.min, tzinfo=local_tz)
            if end_of_day:
                dt += timedelta(days=1)
            return dt

        normalized = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=local_tz)
        return dt
    except ValueError:
        return None


def _coerce_now(now: Optional[datetime | str], local_tz: tzinfo) -> datetime:
    if now is None:
        return datetime.now(local_tz)
    if isinstance(now, datetime):
        return now.replace(tzinfo=local_tz) if now.tzinfo is None else now.astimezone(local_tz)
    coerced = _coerce_search_datetime(str(now), local_tz, end_of_day=False)
    return coerced.astimezone(local_tz) if coerced is not None else datetime.now(local_tz)


def _local_timezone(tz_offset_minutes: Optional[int]) -> timezone:
    if tz_offset_minutes is not None:
        return timezone(timedelta(minutes=tz_offset_minutes))
    offset = datetime.now().astimezone().utcoffset()
    return timezone(offset or timedelta())


def _to_utc_sqlite_value(dt: datetime) -> str:
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    return aware.astimezone(timezone.utc).isoformat(timespec="seconds")


def _is_quoted(value: str) -> bool:
    return len(value) >= 2 and value[0] == '"' and value[-1] == '"'


def _strip_outer_quotes(value: str) -> str:
    if _is_quoted(value):
        return value[1:-1]
    return value
