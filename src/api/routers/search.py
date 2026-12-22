"""统一搜索 —— ``GET /api/search`` 与 ``GET /api/search/similar``。

接口约定见 docs/plans/search-optimization/contract.md。检索在 ``src/search/unified.py``，
这里只管参数、哪些类型可查，以及客户端断开时中断查询。
"""

from __future__ import annotations

import asyncio
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Literal, Optional, TypeVar
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from src.api.app import APIError, success_payload
from src.api import auth
from src.api.auth import verify_cf_access, verify_local_token
from src.api.deps import get_repository, get_settings
from src.api.routers.email import _probe_email_semantic
from src.api.schemas import SimilarSearchData, SuccessEnvelope, UnifiedSearchData
from src.search import unified
from src.search.unified import KINDS, Backend, QueryScope, SearchCancelled, SearchFailed

if TYPE_CHECKING:  # pragma: no cover
    from src.config import Config
    from src.repository import EmailRepository

router = APIRouter(prefix="/api/search", tags=["search"])

T = TypeVar("T")


def _parse_kinds(raw: Optional[str]) -> tuple[str, ...]:
    if raw is None:
        return KINDS
    wanted = {part.strip() for part in raw.split(",") if part.strip()}
    unknown = wanted - set(KINDS)
    if unknown:
        raise APIError("E_INVALID_ARG", f"unknown kinds: {', '.join(sorted(unknown))}")
    return tuple(kind for kind in KINDS if kind in wanted)


def _now_in(tz: Optional[str]) -> datetime:
    if not tz:
        return datetime.now().astimezone()
    try:
        return datetime.now(ZoneInfo(tz))
    except (KeyError, ValueError, OSError):
        raise APIError("E_INVALID_ARG", f"unknown time zone: {tz}") from None


def _require_query(q: str) -> str:
    if not q.strip():
        raise APIError("E_INVALID_ARG", "q must not be empty")
    return q


async def library_allowed(request: Request) -> bool:
    """资料库的接口都只认本机令牌，远程网页版在这里也不能看到文件。"""
    if not auth.AUTH_DISABLED and not request.headers.get(auth.LOCAL_TOKEN_HEADER):
        return False
    try:
        await verify_local_token(request)
    except HTTPException:
        return False
    return True


def _teams_db(repo: "EmailRepository", cfg: "Config") -> Optional[str]:
    """Teams 已启用时的库路径。先确认文件存在，否则打开它会新建一个空库。"""
    from src.api.routers.teams import _read_runtime_settings
    from src.teams.db import teams_db_for
    from src.teams.repository import TeamsRepository

    path = teams_db_for(str(repo.db_path))
    if not Path(path).is_file():
        return None
    try:
        enabled = _read_runtime_settings(TeamsRepository(path), cfg)["enabled"]
    except sqlite3.Error:
        return path  # 库有问题时照常去查，由检索把它记为出错的类型。
    return path if enabled else None


def _library_db(repo: "EmailRepository") -> Optional[str]:
    from src.library.db import resolve_library_db_path

    path = resolve_library_db_path(str(repo.db_path))
    return path if Path(path).is_file() else None


def _backend(
    repo: "EmailRepository", cfg: "Config", kinds: tuple[str, ...], with_library: bool
) -> Backend:
    return Backend(
        repo,
        teams_db=_teams_db(repo, cfg) if "teams" in kinds else None,
        library_db=_library_db(repo) if "file" in kinds and with_library else None,
    )


async def _run_cancellable(request: Request, work: Callable[[QueryScope], T]) -> Optional[T]:
    """在工作线程执行；客户端断开就中断数据库查询，返回 ``None``。"""
    scope = QueryScope()
    task = asyncio.create_task(asyncio.to_thread(work, scope))
    gone = asyncio.create_task(_wait_disconnect(request))
    try:
        await asyncio.wait({task, gone}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        gone.cancel()
        while not task.done():
            scope.cancel()
            await asyncio.wait({task}, timeout=0.01)
        error = task.exception()
    if isinstance(error, SearchCancelled):
        return None
    return task.result()


async def _wait_disconnect(request: Request) -> None:
    # 应用挂着 BaseHTTPMiddleware，request.is_disconnected() 在它下面总是返回 False。
    while (await request.receive())["type"] != "http.disconnect":
        pass


@router.get(
    "",
    response_model=SuccessEnvelope[UnifiedSearchData],
    response_model_exclude_unset=True,
    dependencies=[Depends(verify_cf_access)],
)
async def unified_search(
    request: Request,
    q: str = Query(..., max_length=500, description="现有查询语法，外加「上周」「来自某人」这类说法"),
    kinds: Optional[str] = Query(None, description="逗号分隔；缺省为全部类型"),
    kind: Literal["all", "mail", "teams", "matter", "file", "person"] = "all",
    include_weak: bool = Query(False, description="并入只在附件内容里命中的邮件"),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    tz: Optional[str] = Query(None, description="IANA 时区名；缺省为服务器时区"),
    snapshot: Optional[str] = Query(None, description="上一页返回的快照号"),
    repo: "EmailRepository" = Depends(get_repository),
    cfg: "Config" = Depends(get_settings),
    with_library: bool = Depends(library_allowed),
) -> Any:
    """一次查询邮件、Teams、事项、文件和联系人，合并排序后分页返回。"""
    started = time.perf_counter()
    query, wanted, now = _require_query(q), _parse_kinds(kinds), _now_in(tz)

    def work(scope: QueryScope) -> dict[str, Any]:
        return unified.search(
            _backend(repo, cfg, wanted, with_library), scope, query,
            now=now, kinds=wanted, kind=kind, include_weak=include_weak,
            offset=offset, limit=limit, snapshot=snapshot,
        )

    try:
        data = await _run_cancellable(request, work)
    except SearchFailed:
        raise APIError("E_INTERNAL", "search failed") from None
    if data is None:
        return Response(status_code=499)
    data["took_ms"] = int((time.perf_counter() - started) * 1000)
    return success_payload(data, request=request)


@router.get(
    "/similar",
    response_model=SuccessEnvelope[SimilarSearchData],
    response_model_exclude_unset=True,
    dependencies=[Depends(verify_cf_access)],
)
async def similar_search(
    request: Request,
    q: str = Query(..., max_length=500),
    kinds: Optional[str] = Query(None, description="逗号分隔；缺省为全部类型"),
    tz: Optional[str] = Query(None, description="IANA 时区名；缺省为服务器时区"),
    limit: int = Query(20, ge=1, le=50),
    repo: "EmailRepository" = Depends(get_repository),
    cfg: "Config" = Depends(get_settings),
    with_library: bool = Depends(library_allowed),
) -> Any:
    """按语义相似度补充主搜索没有命中的邮件和文件。"""
    query, wanted, now = _require_query(q), _parse_kinds(kinds), _now_in(tz)

    def work(scope: QueryScope) -> dict[str, Any]:
        backend = _backend(repo, cfg, wanted, with_library)
        mail_lane = _mail_lane(repo) if "mail" in wanted else None
        file_lane = _file_lane() if backend.library_db else None
        if mail_lane is None and file_lane is None:
            return {"available": False, "items": [], "has_more": False}
        items, has_more = unified.similar(
            backend, scope, query,
            now=now, kinds=wanted, limit=limit, mail_lane=mail_lane, file_lane=file_lane,
        )
        return {"available": True, "items": items, "has_more": has_more}

    try:
        data = await _run_cancellable(request, work)
    except SearchFailed:
        raise APIError("E_INTERNAL", "search failed") from None
    if data is None:
        return Response(status_code=499)
    return success_payload(data, request=request)


def _mail_lane(repo: "EmailRepository") -> Optional[unified.SimilarLane]:
    service, info = _probe_email_semantic(repo)
    if service is None or not info["available"] or not info["indexed_emails"]:
        return None
    return lambda text, limit: service.search_emails(text, limit=limit)


def _file_lane() -> Optional[unified.SimilarLane]:
    from src.api.routers.library import get_library_service

    service = get_library_service()
    if not service._is_model_available():
        return None
    conn = service.db.connect()
    try:
        if not service.repo.count_chunks(conn, service._active_model_id()):
            return None
    finally:
        conn.close()

    def lane(text: str, limit: int) -> list[tuple[int, float]]:
        conn = service.db.connect()
        try:
            ids, scores = service._vector_lane(conn, text, limit=limit, warnings=[])
        finally:
            conn.close()
        return [(file_id, scores[file_id][0]) for file_id in ids]

    return lane
