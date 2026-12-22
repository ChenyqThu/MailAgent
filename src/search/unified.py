"""统一搜索：并行查各类内容，合并成一条时间线，分页并保留快照。

接口约定见 docs/plans/search-optimization/contract.md。
"""

from __future__ import annotations

import sqlite3
import threading
import time
import uuid
from collections import Counter, OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, tzinfo
from typing import Any, Callable, Iterator, Optional
from urllib.parse import quote

from loguru import logger

from src.repository.email_models import EmailCandidate
from src.repository.email_repository import EmailRepository
from src.search import sources
from src.search.intent import SearchIntent, interpret
from src.search.snippet import Highlighter
from src.search.sources import Row

KINDS = ("mail", "teams", "matter", "file", "person")
BEST_LIMIT = 3
#: 结果少于这个数时一眼能看完，不需要最佳匹配。
BEST_MIN_RESULTS = 8
SNAPSHOT_SECONDS = 60.0
SNAPSHOT_MAX = 8
#: 先多取一些语义命中，再套条件和去重。
_SIMILAR_POOL = 1000


class SearchCancelled(Exception):
    """客户端已断开。"""


class SearchFailed(Exception):
    """要查的类型全部出错。"""


class QueryScope:
    """一次请求打开的全部数据库连接；断开时统一中断。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._connections: set[sqlite3.Connection] = set()
        self.cancelled = False

    @contextmanager
    def connect(self, path: str) -> Iterator[sqlite3.Connection]:
        """只读打开；库文件不存在时报错，不会新建。"""
        if self.cancelled:
            raise SearchCancelled
        conn = sqlite3.connect(
            f"file:{quote(path)}?mode=ro", uri=True, timeout=30.0, check_same_thread=False
        )
        conn.row_factory = sqlite3.Row
        with self._lock:
            self._connections.add(conn)
        try:
            yield conn
        finally:
            with self._lock:
                self._connections.discard(conn)
                conn.close()

    def cancel(self) -> None:
        """``interrupt()`` 只作用于正在执行的语句，调用方要重复调用直到检索结束。"""
        with self._lock:
            self.cancelled = True
            for conn in self._connections:
                conn.interrupt()


@dataclass
class Backend:
    """数据来源。``None`` 表示这类内容没有启用，安静返回 0 条。"""

    repo: EmailRepository
    teams_db: Optional[str] = None
    library_db: Optional[str] = None

    def path(self, kind: str) -> Optional[str]:
        if kind == "teams":
            return self.teams_db
        if kind == "file":
            return self.library_db
        return str(self.repo.db_path)


@dataclass
class Results:
    """一次检索的全部结果，存进快照供翻页。"""

    query: str
    kinds: tuple[str, ...]
    tz: tzinfo
    intent: SearchIntent
    timeline: list[Row]
    people: list[Row]
    failed: list[str]
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    created: float = field(default_factory=time.monotonic)


class SnapshotStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: OrderedDict[str, Results] = OrderedDict()

    def put(self, results: Results) -> None:
        with self._lock:
            self._items[results.id] = results
            while len(self._items) > SNAPSHOT_MAX:
                self._items.popitem(last=False)

    def find(self, matches: Callable[[Results], bool]) -> Optional[Results]:
        """最近一份还没过期、且符合条件的结果。"""
        oldest = time.monotonic() - SNAPSHOT_SECONDS
        with self._lock:
            for key in [k for k, r in self._items.items() if r.created < oldest]:
                del self._items[key]
            return next((r for r in reversed(self._items.values()) if matches(r)), None)


snapshots = SnapshotStore()


# ---------------------------------------------------------------------------
# 主搜索
# ---------------------------------------------------------------------------


def search(
    backend: Backend,
    scope: QueryScope,
    query: str,
    *,
    now: datetime,
    kinds: tuple[str, ...],
    kind: str = "all",
    include_weak: bool = False,
    offset: int = 0,
    limit: int = 50,
    snapshot: Optional[str] = None,
) -> dict[str, Any]:
    """``now`` 带用户的时区，日期说法和按月分组都按它解释。"""
    results = None
    if snapshot:
        results = snapshots.find(
            lambda r: r.id == snapshot and _same_search(r, query, kinds, now.tzinfo)
        )
    if results is not None:
        page = _page(backend, scope, results, kind, include_weak, offset, limit)
        if page is not None:
            return page
        # 快照里的邮件已被删除，切片对不上了。
    results = _collect(backend, scope, query, now=now, kinds=kinds)
    snapshots.put(results)
    page = _page(backend, scope, results, kind, include_weak, offset, limit, strict=False)
    assert page is not None
    return page


def _same_search(
    results: Results, query: str, kinds: tuple[str, ...], tz: Optional[tzinfo]
) -> bool:
    return (results.query, results.kinds, str(results.tz)) == (query, kinds, str(tz))


def _collect(
    backend: Backend,
    scope: QueryScope,
    query: str,
    *,
    now: datetime,
    kinds: tuple[str, ...],
) -> Results:
    intent = interpret(query, now=now)
    # 写了年份或日期，要找的是某个时间的内容，不再偏向近期。
    decay = None if intent.parsed.has_date_condition else now.timestamp()
    tz = now.tzinfo
    assert tz is not None
    runs: dict[str, Callable[[sqlite3.Connection], list[Row]]] = {
        "mail": lambda conn: sources.search_mail(conn, backend.repo, intent, decay),
        "teams": lambda conn: sources.search_teams(conn, intent, decay, tz),
        "matter": lambda conn: sources.search_matters(conn, intent, decay),
        "file": lambda conn: sources.search_files(conn, intent, decay),
        "person": lambda conn: sources.search_people(conn, intent),
    }

    found: dict[str, list[Row]] = {}
    failed: list[str] = []
    active = [(k, path) for k in kinds if (path := backend.path(k))]

    def run(lane: list[tuple[str, str]]) -> None:
        for kind, path in lane:
            if scope.cancelled:
                return
            try:
                with scope.connect(path) as conn:
                    found[kind] = runs[kind](conn)
            except Exception as error:  # noqa: BLE001 — 一个来源出错不影响其他来源
                if not scope.cancelled:
                    logger.opt(exception=error).warning(f"search: {kind} failed")
                    failed.append(kind)

    if intent.is_searchable and active:
        # 资料库的两字中文要扫全文，时间花在 SQLite 里，适合并行。其余来源逐行取结果，
        # 各开一个线程会争抢解释器锁，比依次执行还慢。
        lanes = [
            lane
            for lane in (
                [pair for pair in active if pair[0] != "file"],
                [pair for pair in active if pair[0] == "file"],
            )
            if lane
        ]
        with ThreadPoolExecutor(len(lanes), thread_name_prefix="search") as pool:
            list(pool.map(run, lanes))
        if scope.cancelled:
            raise SearchCancelled
        if len(failed) == len(active):
            raise SearchFailed

    people = found.pop("person", [])
    timeline = [row for rows in found.values() for row in rows]
    if not people and all(row.weak for row in timeline):
        for row in timeline:
            row.weak = False
    oldest = intent.parsed.sort == "oldest"
    timeline.sort(
        key=lambda r: (r.timestamp or 0.0, -r.score if oldest else r.score, r.id),
        reverse=not oldest,
    )
    return Results(query, kinds, tz, intent, timeline, people, failed)


def _page(
    backend: Backend,
    scope: QueryScope,
    results: Results,
    kind: str,
    include_weak: bool,
    offset: int,
    limit: int,
    *,
    strict: bool = True,
) -> Optional[dict[str, Any]]:
    """从排好序的结果里切一页；``strict`` 时有内容已不存在就返回 ``None``。"""
    intent = results.intent
    visible = [row for row in results.timeline if include_weak or not row.weak]
    counted = Counter(row.kind for row in visible)
    counts = {k: counted[k] for k in KINDS}
    counts["person"] = len(results.people)
    counts["all"] = len(visible) + len(results.people)
    counts["weak"] = sum(row.weak for row in results.timeline)

    best = [row for row in results.people if row.matched == "name"]
    if len(best) > BEST_LIMIT:
        # 这个词命中了很多人名（公司名、常见姓），不是在找某一个人，只留往来最多的一位。
        best = best[:1]
    if intent.units and intent.parsed.sort is None and counts["all"] >= BEST_MIN_RESULTS:
        best = best + [row for row in results.timeline if not row.weak]
    best = sorted(best, key=lambda r: r.score, reverse=True)[:BEST_LIMIT]

    if kind == "person":
        shown = results.people
    else:
        shown = [row for row in visible if kind in ("all", row.kind)]
    rows = shown[offset : offset + limit]
    items = _load_items(
        backend, scope, [*best, *rows], Highlighter(intent.words), results.tz
    )
    if strict and any(row.id not in items for row in rows):
        return None
    return {
        "query": {
            "terms": intent.words,
            "conditions": intent.conditions,
            "sort": intent.parsed.sort if intent.parsed.sort in ("date", "oldest") else "default",
            "warnings": [*intent.parsed.warnings, *backend.repo.short_term_warnings(intent.parsed)],
        },
        "counts": counts,
        "failed": results.failed,
        "best": [items[row.id] for row in best if row.id in items],
        "months": [] if kind == "person" else _months(shown, results.tz),
        "items": [items[row.id] for row in rows if row.id in items],
        "offset": offset,
        "total": len(shown),
        "snapshot": results.id,
    }


def _months(rows: list[Row], tz: tzinfo) -> list[dict[str, Any]]:
    """``rows`` 已按时间排好，同一个月的一定相邻，只在跨月时换算时区。"""
    months: list[dict[str, Any]] = []
    start = end = 0.0
    for row in rows:
        timestamp = row.timestamp or 0.0
        if not start <= timestamp < end:
            first = datetime.fromtimestamp(timestamp, tz).replace(
                day=1, hour=0, minute=0, second=0, microsecond=0
            )
            following = (first + timedelta(days=32)).replace(day=1)
            start, end = first.timestamp(), following.timestamp()
            months.append({"month": first.strftime("%Y-%m"), "count": 0})
        months[-1]["count"] += 1
    return months


def _load_items(
    backend: Backend,
    scope: QueryScope,
    rows: list[Row],
    highlighter: Highlighter,
    tz: tzinfo,
) -> dict[str, dict[str, Any]]:
    loaders = {
        "mail": lambda conn, rows: sources.mail_items(conn, backend.repo, rows, highlighter, tz),
        "teams": lambda conn, rows: sources.teams_items(conn, rows, highlighter, tz),
        "matter": lambda conn, rows: sources.matter_items(conn, rows, highlighter, tz),
        "file": lambda conn, rows: sources.file_items(conn, rows, highlighter, tz),
        "person": lambda conn, rows: sources.person_items(conn, rows, highlighter, tz),
    }
    items: dict[str, dict[str, Any]] = {}
    for kind, load in loaders.items():
        wanted = list({row.id: row for row in rows if row.kind == kind}.values())
        path = backend.path(kind)
        if not wanted or path is None:
            continue
        try:
            with scope.connect(path) as conn:
                items.update(load(conn, wanted))
        except sqlite3.OperationalError:
            if scope.cancelled:
                raise SearchCancelled from None
            raise
    return items


# ---------------------------------------------------------------------------
# 意思相近
# ---------------------------------------------------------------------------

#: (语义检索用的文字, 最多取多少) → [(编号, 相似度)]，按相似度从高到低。
SimilarLane = Callable[[str, int], list[tuple[int, float]]]


def similar(
    backend: Backend,
    scope: QueryScope,
    query: str,
    *,
    now: datetime,
    kinds: tuple[str, ...],
    limit: int,
    mail_lane: Optional[SimilarLane],
    file_lane: Optional[SimilarLane],
) -> tuple[list[dict[str, Any]], bool]:
    """返回 (条目, 是否还有更多)。"""
    intent = interpret(query, now=now)
    text = " ".join(intent.words)
    tz = now.tzinfo
    assert tz is not None
    if not text:
        return [], False
    main = snapshots.find(
        lambda r: _same_search(r, query, kinds, tz) and not r.failed
    ) or _collect(backend, scope, query, now=now, kinds=tuple(k for k in kinds if k in ("mail", "file")))

    ranked: list[tuple[float, Row]] = []
    if mail_lane is not None and "mail" in kinds:
        found = mail_lane(text, _SIMILAR_POOL)
        with scope.connect(str(backend.repo.db_path)) as conn:
            ranked += _similar_mails(conn, backend.repo, intent, main, found)
    if file_lane is not None and "file" in kinds and not (intent.mail_only or intent.senders):
        found = file_lane(text, _SIMILAR_POOL)
        assert backend.library_db is not None
        with scope.connect(backend.library_db) as conn:
            ranked += _similar_files(conn, intent, main, found)
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    rows = [row for _, row in ranked]
    items = _load_items(backend, scope, rows[:limit], Highlighter([]), tz)
    return [items[row.id] for row in rows[:limit] if row.id in items], len(rows) > limit


def _similar_mails(
    conn: sqlite3.Connection,
    repo: EmailRepository,
    intent: SearchIntent,
    main: Results,
    found: list[tuple[int, float]],
) -> list[tuple[float, Row]]:
    seen_threads = {t for row in main.timeline for t in row.thread_ids}
    allowed = repo.filter_emails(conn, intent.parsed, [iid for iid, _ in found])
    headers = sources.mail_headers(conn, allowed)
    ranked: list[tuple[float, Row]] = []
    for iid, score in found:
        if iid not in allowed:
            continue
        timestamp, thread = allowed[iid], headers[iid].thread_id
        if thread in seen_threads:
            continue
        seen_threads.add(thread)
        mail = EmailCandidate(iid, score, "body", timestamp, None, True)
        ranked.append((score, Row("mail", iid, score, timestamp, "body", mails=[mail])))
    return ranked


def _similar_files(
    conn: sqlite3.Connection,
    intent: SearchIntent,
    main: Results,
    found: list[tuple[int, float]],
) -> list[tuple[float, Row]]:
    seen = {row.key for row in main.timeline if row.kind == "file"}
    allowed = sources.allowed_files(conn, intent)
    return [
        (score, Row("file", file_id, score, allowed[file_id], "body"))
        for file_id, score in found
        if file_id in allowed and file_id not in seen
    ]
