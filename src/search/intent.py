"""把输入解析成搜索词、条件和各类型都能用的判断。

在现有查询语法之外识别「上周」「9月」「来自某人」「有附件」这类自然说法：先换成等价的
``after:`` / ``before:`` / ``from:`` / ``has:attachment``，再交给 ``parse_search_query``。
约定见 docs/plans/search-optimization/contract.md 第 4、6 节。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Callable, Optional

from src.repository.search_query import (
    _DATE_FIELDS,
    _FIELD_ALIASES,
    _FIELD_RE,
    _FTS_COLUMN_ALIASES,
    _FTS_RECIPIENT_COLUMN_ALIASES,
    ParsedSearchQuery,
    _merge_dangling_fields,
    _strip_outer_quotes,
    _tokenize,
    date_window,
    parse_search_query,
)
from src.repository.search_units import TextUnit, compile_text_units, positive_words

#: 起止时间戳，含起点、不含终点；``None`` 表示不限。
Window = tuple[Optional[float], Optional[float]]


@dataclass
class SearchIntent:
    parsed: ParsedSearchQuery
    #: 按出现顺序，字段含义见契约第 2 节。
    conditions: list[dict[str, Any]] = field(default_factory=list)
    #: 正向搜索词，用于高亮和语义检索。
    words: list[str] = field(default_factory=list)
    units: list[TextUnit] = field(default_factory=list)
    #: 搜索词的原文，外层全部、内层任一。给不走全文索引的小表用。
    required: list[list[str]] = field(default_factory=list)
    #: 每条是 (是否排除, 任一满足即可的取值)，各条之间取交集。
    dates: list[tuple[bool, list[Window]]] = field(default_factory=list)
    senders: list[tuple[bool, list[str]]] = field(default_factory=list)
    #: 含只对邮件有意义的条件。
    mail_only: bool = False

    @property
    def is_searchable(self) -> bool:
        return bool(self.units or self.conditions or self.parsed.neg_fts_terms)

    def allows_time(self, timestamp: float) -> bool:
        return all(
            negated
            != any(
                (start is None or start <= timestamp) and (end is None or timestamp < end)
                for start, end in windows
            )
            for negated, windows in self.dates
        )

    def allows_sender(self, name: str) -> bool:
        lowered = name.lower()
        return all(
            negated != any(value.lower() in lowered for value in values)
            for negated, values in self.senders
        )


@dataclass(frozen=True)
class _Piece:
    """输入里的一段，``dsl`` 是换成现有查询语法后的写法。"""

    start: int
    end: int
    dsl: str
    condition: Optional[dict[str, Any]] = None


def interpret(query: str, *, now: datetime) -> SearchIntent:
    """``now`` 必须带时区，自然说法和日期都按它的时区解释。"""
    natural = _natural_pieces(query, now.date())
    masked = list(query)
    for piece in natural:
        masked[piece.start : piece.end] = " " * (piece.end - piece.start)
    tokens = _locate_tokens("".join(masked))

    pieces = sorted([*natural, *tokens], key=lambda p: p.start)
    parsed = parse_search_query(" ".join(p.dsl for p in pieces), now=now, tz=now.tzinfo)
    words = positive_words(parsed)
    intent = SearchIntent(
        parsed=parsed,
        words=words,
        units=compile_text_units(parsed, trigram=True, latin_trigram=True),
        required=(
            [[word] for word in words]
            if parsed.is_plain_passthrough
            else [[t.value for t in g] for g in [[t] for t in parsed.fts_terms] + parsed.fts_or_groups]
        ),
    )
    found = [(p.start, p.condition) for p in natural if p.condition]
    for piece in natural:
        for dsl in piece.dsl.split(" ") if piece.condition["field"] == "date" else [piece.dsl]:
            _add_rule(intent, [_parse_field(dsl, now)], now)
    found += _token_conditions(query, tokens, intent, now)
    intent.conditions = [condition for _, condition in sorted(found, key=lambda f: f[0])]
    return intent


# ---------------------------------------------------------------------------
# 现有查询语法里的条件
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _Field:
    name: str
    value: str
    negated: bool


def _locate_tokens(text: str) -> list[_Piece]:
    """和 ``parse_search_query`` 用同一套切分，另外记下每个词在输入里的位置。"""
    parts, _ = _tokenize(text)
    pieces: list[_Piece] = []
    cursor = index = 0
    for token in _merge_dangling_fields(parts):
        start = text.index(parts[index], cursor)
        joined = ""
        while joined != token:
            joined += parts[index]
            cursor = text.index(parts[index], cursor) + len(parts[index])
            index += 1
        pieces.append(_Piece(start, cursor, token))
    return pieces


def _parse_field(token: str, now: datetime) -> Optional[_Field]:
    """有效的字段条件；普通词、``sort:`` 和写法无效的条件返回 ``None``。"""
    negated = token.startswith("-") and len(token) > 1
    match = _FIELD_RE.match(token[1:] if negated else token)
    if match is None:
        return None
    typed = match.group(1).lower()
    if typed in _FTS_COLUMN_ALIASES or typed in _FTS_RECIPIENT_COLUMN_ALIASES or typed == "attachment":
        name = typed
    elif typed in _FIELD_ALIASES:
        name = _FIELD_ALIASES[typed]
        alone = parse_search_query(token, now=now, tz=now.tzinfo)
        if not (alone.filters or alone.neg_filters):
            return None
    else:
        return None
    value = _strip_outer_quotes(match.group(2))
    return _Field(name, value, negated) if value else None


def _token_conditions(
    query: str, tokens: list[_Piece], intent: SearchIntent, now: datetime
) -> list[tuple[int, dict[str, Any]]]:
    found: list[tuple[int, dict[str, Any]]] = []
    for chain in _or_chains(tokens):
        fields = [_parse_field(piece.dsl, now) for piece in chain]
        # 和 _or_invalid_reason 一致：含排除项或「条件 OR 普通词」时，OR 不生效，逐条取交集。
        joined = len(chain) > 1 and all(f is not None and not f.negated for f in fields)
        if joined:
            _add_rule(intent, fields, now)
            start, end = chain[0].start, chain[-1].end
            found.append((start, {"raw": query[start:end], "field": "or"}))
            continue
        for piece, one in zip(chain, fields):
            if one is None:
                continue
            _add_rule(intent, [one], now)
            raw = query[piece.start : piece.end]
            found.append((piece.start, _describe(raw, one, now)))
    return found


def _or_chains(tokens: list[_Piece]) -> list[list[_Piece]]:
    chains: list[list[_Piece]] = []
    joining = False
    for piece in tokens:
        if piece.dsl == "OR":
            joining = bool(chains)
        elif joining:
            chains[-1].append(piece)
            joining = False
        else:
            chains.append([piece])
    return chains


def _add_rule(intent: SearchIntent, fields: list[_Field], now: datetime) -> None:
    names = {f.name for f in fields}
    if names <= _DATE_FIELDS:
        windows = [date_window(f.name, f.value, now=now, tz=now.tzinfo) for f in fields]
        bounds = [tuple(dt and dt.timestamp() for dt in window) for window in windows]
        intent.dates.append((fields[0].negated, bounds))
    elif names == {"from"}:
        intent.senders.append((fields[0].negated, [f.value for f in fields]))
    else:
        intent.mail_only = True


def _describe(raw: str, one: _Field, now: datetime) -> dict[str, Any]:
    if one.negated:
        return {"raw": raw, "field": f"-{one.name}", "value": one.value}
    if one.name in _DATE_FIELDS:
        start, end = date_window(one.name, one.value, now=now, tz=now.tzinfo)
        condition: dict[str, Any] = {"raw": raw, "field": "date"}
        if start is not None:
            condition["since"] = start.astimezone(now.tzinfo).date().isoformat()
        if end is not None:
            last = end.astimezone(now.tzinfo) - timedelta(microseconds=1)
            condition["until"] = last.date().isoformat()
        return condition
    if one.name == "has":
        return {"raw": raw, "field": "has_attachment"}
    return {"raw": raw, "field": one.name, "value": one.value}


# ---------------------------------------------------------------------------
# 自然说法
# ---------------------------------------------------------------------------

_CJK_DIGITS = {c: i for i, c in enumerate("一二三四五六七八九十", start=1)} | {"两": 2}


def _day(today: date, offset: int = 0) -> tuple[date, date]:
    day = today + timedelta(days=offset)
    return day, day


def _week(today: date, offset: int = 0) -> tuple[date, date]:
    monday = today - timedelta(days=today.weekday()) + timedelta(weeks=offset)
    return monday, monday + timedelta(days=6)


def _month(year: int, month: int) -> tuple[date, date]:
    following = date(year + month // 12, month % 12 + 1, 1)
    return date(year, month, 1), following - timedelta(days=1)


def _last_month(today: date) -> tuple[date, date]:
    last = today.replace(day=1) - timedelta(days=1)
    return last.replace(day=1), last


def _year(year: int) -> tuple[date, date]:
    return date(year, 1, 1), date(year, 12, 31)


def _latest_month(today: date, month: int) -> tuple[date, date]:
    return _month(today.year - (month > today.month), month)


def _latest_day(today: date, month: int, day: int) -> tuple[date, date]:
    this_year = date(today.year, month, day)
    return _day(this_year if this_year <= today else date(today.year - 1, month, day))


def _last_days(today: date, count: str) -> tuple[date, date]:
    if count.isdigit():
        days = int(count)
    else:
        tens, ten, ones = count.partition("十")
        days = _CJK_DIGITS.get(ones, 0) + (10 * _CJK_DIGITS.get(tens, 1) if ten else 0)
        if not ten:
            days = _CJK_DIGITS[count]
    return today - timedelta(days=max(days, 1) - 1), today


_Resolver = Callable[[date, "re.Match[str]"], tuple[date, date]]

#: 「年底」「月初」「周五」「月报」「今天气温」这些更长的词不能拆开。
_CJK_DATES: list[tuple[str, _Resolver]] = [
    (r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]",
     lambda t, m: _day(date(int(m[1]), int(m[2]), int(m[3])))),
    (r"(\d{4})\s*年\s*(\d{1,2})\s*月份?(?![初中底末旬度报饼会])",
     lambda t, m: _month(int(m[1]), int(m[2]))),
    (r"(\d{4})\s*年(?![初中底末度报级会])", lambda t, m: _year(int(m[1]))),
    (r"(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]",
     lambda t, m: _latest_day(t, int(m[1]), int(m[2]))),
    (r"(\d{1,2})\s*月份?(?![初中底末旬度报饼会])", lambda t, m: _latest_month(t, int(m[1]))),
    (r"最近\s*(\d{1,4}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*天",
     lambda t, m: _last_days(t, m[1])),
    (r"今天(?!气)", lambda t, m: _day(t)),
    (r"昨天", lambda t, m: _day(t, -1)),
    (r"前天", lambda t, m: _day(t, -2)),
    (r"[本这]周(?![一二三四五六日天末])", lambda t, m: _week(t)),
    (r"上周(?![一二三四五六日天末])", lambda t, m: _week(t, -1)),
    (r"(?:本月|这个月)(?![初中底末])", lambda t, m: _month(t.year, t.month)),
    (r"上个月(?![初中底末])", lambda t, m: _last_month(t)),
    (r"今年(?![初中底末])", lambda t, m: _year(t.year)),
    (r"去年(?![初中底末])", lambda t, m: _year(t.year - 1)),
]
_ENGLISH_DATES: list[tuple[str, _Resolver]] = [
    (r"today", lambda t, m: _day(t)),
    (r"yesterday", lambda t, m: _day(t, -1)),
    (r"this\s+week", lambda t, m: _week(t)),
    (r"last\s+week", lambda t, m: _week(t, -1)),
    (r"this\s+month", lambda t, m: _month(t.year, t.month)),
    (r"last\s+month", lambda t, m: _last_month(t)),
    (r"last\s+(\d{1,4})\s+days", lambda t, m: _last_days(t, m[1])),
]
# 前面必须是空白或开头，所以 `#6月`、`-9月` 和 `大前天` 不算。中文说法后面可以直接跟别的词，
# 但只剩一个字时多半是词没断对（上周报）。
_DATE_PATTERNS = [
    (re.compile(rf"(?<!\S)(?:{pattern})(?=\s|$|[\u4e00-\u9fff]{{2}}|[，。、？])[，、]?"), resolve)
    for pattern, resolve in _CJK_DATES
] + [
    (re.compile(rf"(?<!\S)(?:{pattern})(?=[?.,!]*(?:\s|$))", re.IGNORECASE), resolve)
    for pattern, resolve in _ENGLISH_DATES
]
_FROM_RE = re.compile(r'(?<!\S)来自([^\s"\0的]+)(?!\S)')
_ATTACHMENT_RE = re.compile(r"(?<!\S)[有带]附件(?!\S)")


def _natural_pieces(query: str, today: date) -> list[_Piece]:
    # 引号里的内容换成不会被识别的字符，长度不变。
    text = re.sub(r'"[^"]*"', lambda m: "\0" * len(m[0]), query)
    pieces: list[_Piece] = []

    def take(match: re.Match[str], dsl: str, condition: dict[str, Any]) -> None:
        start, end = match.span()
        before, after = text[:start].rstrip(), text[end:]
        # `from: 今天` 里它是字段的值；`今天 OR 昨天` 无法用现有语法表达。
        if before.endswith((":", " OR")) or before == "OR" or re.match(r"\s+OR(\s|$)", after):
            return
        if any(p.start < end and start < p.end for p in pieces):
            return
        pieces.append(_Piece(start, end, dsl, {"raw": query[start:end], **condition}))

    for pattern, resolve in _DATE_PATTERNS:
        for match in pattern.finditer(text):
            try:
                since, until = resolve(today, match)
            except (ValueError, OverflowError):  # 9月31日、0000年
                continue
            take(
                match,
                f"after:{since.isoformat()} before:{until.isoformat()}",
                {"field": "date", "since": since.isoformat(), "until": until.isoformat()},
            )
    for match in _FROM_RE.finditer(text):
        take(match, f'from:"{match[1]}"', {"field": "from", "value": match[1]})
    for match in _ATTACHMENT_RE.finditer(text):
        take(match, "has:attachment", {"field": "has_attachment"})
    return pieces
