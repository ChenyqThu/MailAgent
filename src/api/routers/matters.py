"""Matter workspace REST API."""

from __future__ import annotations

import asyncio
from functools import lru_cache
from typing import Any, Callable

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import PlainTextResponse
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers.assistant import suggestion_dto
from src.api.schemas import SuccessEnvelope
from src.api.schemas.assistant import MatterTasksData
from src.api.schemas.matters import (
    MatterAgentDefaultsData,
    MatterAttentionListData,
    MatterContextSnapshotData,
    MatterCreateDraftData,
    MatterCreateRequest,
    MatterDetailData,
    MatterDispatchesListData,
    MatterDuplicateCandidatesData,
    MatterExportData,
    MatterItemCreateRequest,
    MatterItemDispatchAnswerRequest,
    MatterItemDispatchRequest,
    MatterItemDispatchResumeRequest,
    MatterItemOwnerData,
    MatterItemOwnerRequest,
    MatterItemPatchRequest,
    MatterItemsListData,
    MatterInboxDto,
    MatterItemsMoveData,
    MatterItemsMoveRequest,
    MatterListData,
    MatterLiveUpdatesData,
    MatterMutationData,
    MatterNoteCreateRequest,
    MatterNotifyLevelData,
    MatterPatchRequest,
    MatterPermanentDeleteData,
    MatterProgressCreateRequest,
    MatterProgressListData,
    MatterProgressPatchRequest,
    MatterRelationCreateRequest,
    MatterRelationPatchRequest,
    MatterRelationsListData,
    MatterResourceAttachmentsData,
    MatterResourceCandidatesData,
    MatterResourceCreateRequest,
    MatterResourceFetchData,
    MatterResourceLookupData,
    MatterResourcePatchRequest,
    MatterResourceVersionsData,
    MatterResourcesListData,
    MatterRunSingleData,
    MatterRunStartData,
    MatterRunsListData,
    MatterStakeholderCreateRequest,
    MatterStakeholderPatchRequest,
    MatterStakeholderReorderRequest,
    MatterStakeholdersListData,
    MatterSuggestionBulkData,
    MatterSuggestionBulkRequest,
    MatterTagMutationData,
    MatterTagsListData,
    MatterTimelineData,
    MatterUpdateAcceptRequest,
    MatterUpdateDetailData,
    MatterUpdateRejectRequest,
    MatterUpdateUndoData,
    MatterUpdateUndoRequest,
    MatterUpdatesListData,
    MutationEnvelope,
    MutationOnly,
    PermanentDeleteRequest,
)
from src.matters.create_research import MatterCreateResearchService
from src.matters.export import export_matter, export_matter_markdown
from src.repository.email_repository import EmailRepository
from src.matters.repository import MatterRepository
from src.matters.attention import AttentionService, SNOOZE_3D_MS
from src.matters.item_move import move_items
from src.matters.item_owner import set_item_owner
from src.matters.run_service import MatterRunService
from src.matters.service import Actor, MatterError, MatterService
from src.matters.task_list import list_tasks


@lru_cache(maxsize=4)
def _build_matter_service(db_path: str) -> MatterService:
    """按 db_path 缓存 service (对照 `src/api/deps.py:49` 的 EmailRepository 单例)。

    🔴 缓存的是**对象不是连接**: MatterService 只持 repository + clock + url_fetcher,
    而 MatterRepository 只持 db_path, 每次 `connect()` 开一条短命连接 —— 所以既与
    mail-sync writer 在 WAL 下并发安全, 也与读端点的 `asyncio.to_thread` 并发安全
    (连接不跨线程)。maxsize=4: 测试里多个 tmp db 轮换, 单槽等于白缓存。
    """
    return MatterService(MatterRepository(db_path))


def get_matter_service(settings=Depends(get_settings)) -> MatterService:
    return _build_matter_service(str(settings.sync_store_db_path))


def get_matter_create_research_service(
    settings=Depends(get_settings),
) -> MatterCreateResearchService:
    return MatterCreateResearchService(
        EmailRepository(settings.sync_store_db_path),
        MatterService(MatterRepository(settings.sync_store_db_path)),
    )


def get_matter_run_service(settings=Depends(get_settings)) -> MatterRunService:
    return MatterRunService(MatterRepository(settings.sync_store_db_path))


@lru_cache(maxsize=4)
def _build_attention_service(db_path: str) -> AttentionService:
    """同 `_build_matter_service`: 缓存对象不缓存连接。"""
    return AttentionService(MatterRepository(db_path))


def get_attention_service(settings=Depends(get_settings)) -> AttentionService:
    return _build_attention_service(str(settings.sync_store_db_path))


router = APIRouter(
    prefix="/api/matters",
    tags=["matters"],
    dependencies=[Depends(verify_cf_access)],
)


def _call(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    try:
        return fn(*args, **kwargs)
    except MatterError as exc:
        raise APIError(
            exc.code, exc.message, hint=exc.hint, source="sqlite", data=exc.data
        ) from exc


async def _acall(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """读端点专用: `_call` 挪到线程池跑 (范式 `src/api/routers/email.py:598`)。

    🔴 uvicorn 单 worker 单事件循环, 而这些 handler 是**阻塞** sqlite3 调用 —— 留在
    循环上就是 head-of-line: 同进程一条 0.7s 的 IMAP 端点能把并发的列表请求整段压住
    (lane-D 实测)。连接在 MatterRepository 里开内关不跨线程, 与 service 单例并存安全。
    写 handler 有意不动: 它们持 `BEGIN IMMEDIATE` 写锁, 串行本来就是想要的行为,
    挪线程只会让写锁竞争更难推理。
    """
    return await asyncio.to_thread(_call, fn, *args, **kwargs)


def _mutation_args(
    mutation: MutationEnvelope,
    header_key: str | None,
    *,
    require_version: bool = True,
) -> dict[str, Any]:
    if header_key is not None and header_key != mutation.idempotency_key:
        raise APIError(
            "E_IDEMPOTENCY_CONFLICT",
            "Idempotency-Key header does not match mutation.idempotency_key",
            source="sqlite",
        )
    if require_version and mutation.expected_version is None:
        raise APIError(
            "E_INVALID_ARG", "mutation.expected_version is required", source="sqlite"
        )
    result = {
        "idempotency_key": mutation.idempotency_key,
        "source": mutation.source,
        "actor": Actor(kind="user", actor_id=None),
        "reason": mutation.reason,
        "reverses_event_id": mutation.reverses_event_id,
    }
    if require_version:
        result["expected_version"] = mutation.expected_version
    return result


def _decode_cursor(cursor: str | None) -> tuple[int, int] | None:
    if not cursor:
        return None
    try:
        timestamp, row_id = cursor.split(":", 1)
        return int(timestamp), int(row_id)
    except (TypeError, ValueError) as exc:
        raise APIError(
            "E_INVALID_ARG", "cursor must be '<timestamp>:<id>'", source="sqlite"
        ) from exc


def _encode_cursor(cursor: tuple[int, int] | None) -> str | None:
    return f"{cursor[0]}:{cursor[1]}" if cursor else None


MATTER_NOTIFY_LEVELS = ("high", "all", "off")


class MatterPatchWithScheduleRequest(MatterPatchRequest):
    schedule_json: dict[str, Any] | None = None


class MatterItemDispatchWithDraftRequest(MatterItemDispatchRequest):
    computer_use_draft: dict[str, Any] | None = None


class MatterCreateDraftRequest(BaseModel):
    internal_id: int = Field(gt=0)
    thread_id: str | None = None
    link_scope: str | None = None
    title: str | None = None
    matter_type: str | None = None
    # v61：调研草稿的预填覆盖也拆两项（背景 / 目标各自独立）。
    background: str | None = None
    goal: str | None = None


class MatterTagStyleRequest(BaseModel):
    color: str
    shape: str
    mutation: MutationEnvelope


class MatterTagRenameRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    mutation: MutationEnvelope


@router.get(
    "/attention",
    response_model=SuccessEnvelope[MatterAttentionListData],
    response_model_exclude_unset=True,
)
async def list_global_attention(
    request: Request,
    state: str | None = "open",
    kind: str | None = None,
    service: AttentionService = Depends(get_attention_service),
):
    return success_payload(
        {"items": await _acall(service.list_attention, state=state, kind=kind)},
        request=request,
    )


@router.get(
    "/notify-level",
    response_model=SuccessEnvelope[MatterNotifyLevelData],
    response_model_exclude_unset=True,
)
async def get_matter_notify_level(request: Request):
    from src.agent_config.store import get_agent_config_store

    raw = get_agent_config_store().get_owner_setting("matter_notify_level")
    level = raw if raw in MATTER_NOTIFY_LEVELS else "high"
    return success_payload({"level": level}, request=request, source="sqlite")


@router.put(
    "/notify-level",
    response_model=SuccessEnvelope[MatterNotifyLevelData],
    response_model_exclude_unset=True,
)
async def set_matter_notify_level(request: Request, body: dict[str, Any] | None = None):
    from src.agent_config.store import get_agent_config_store

    level = (body or {}).get("level")
    if level not in MATTER_NOTIFY_LEVELS:
        raise APIError(
            "E_INVALID_ARG",
            f"body.level must be one of {MATTER_NOTIFY_LEVELS}",
            source="sqlite",
        )
    get_agent_config_store().set_owner_setting("matter_notify_level", level)
    return success_payload({"level": level}, request=request, source="sqlite")


@router.get(
    "/agent-defaults",
    response_model=SuccessEnvelope[MatterAgentDefaultsData],
    response_model_exclude_unset=True,
)
async def get_matter_agent_defaults(request: Request):
    """读全局跟进 Agent 的模型默认（model / effort / fallback_models）。

    没配过 → `{}`（= 三项全跟随下游）。读侧宽容：坏行降级成「没配过」而不是 500 ——
    一个读不出来的可选默认值不该让整个配置弹窗打不开。
    """
    from src.matters.agent_defaults import load_agent_defaults

    return success_payload(
        {"defaults": load_agent_defaults()}, request=request, source="sqlite"
    )


@router.put(
    "/agent-defaults",
    response_model=SuccessEnvelope[MatterAgentDefaultsData],
    response_model_exclude_unset=True,
)
async def set_matter_agent_defaults(request: Request, body: dict[str, Any] | None = None):
    """写全局跟进 Agent 的模型默认。body = `{defaults: {model?, effort?, fallback_models?}}`。

    🔴 值域校验复用事项级那一份（`normalize_agent_overrides`），越域**一律 400、绝不静默
    回落** —— 存下一个跑不起来的档位 = UI 显示的与真跑的劈叉，而这正是本批要收的病根。
    🔴 返回的是**归一化后真正落库的那份**，不是请求原样回显（前端据此写缓存）。
    """
    from src.agent_config.store import get_agent_config_store
    from src.matters.agent_defaults import (
        MATTER_AGENT_DEFAULTS_KEY,
        dump_agent_defaults,
        load_agent_defaults,
    )
    from src.matters.triggers import TriggerError, normalize_agent_overrides

    payload = (body or {}).get("defaults")
    if payload is None:
        payload = {}
    try:
        normalized = normalize_agent_overrides(payload)
    except TriggerError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    get_agent_config_store().set_owner_setting(
        MATTER_AGENT_DEFAULTS_KEY, dump_agent_defaults(normalized)
    )
    return success_payload(
        {"defaults": load_agent_defaults()}, request=request, source="sqlite"
    )


@router.get(
    "",
    response_model=SuccessEnvelope[MatterListData],
    response_model_exclude_unset=True,
)
async def list_matters(
    request: Request,
    q: str | None = None,
    status: str | None = None,
    health: str | None = None,
    priority: str | None = None,
    matter_type: str | None = Query(default=None, alias="type"),
    tag: str | None = None,
    view: str | None = None,
    archived: bool | None = None,
    deleted: bool | None = None,
    cursor: str | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    sort: str = Query(default="updated_at", pattern="^(updated_at|created_at)$"),
    service: MatterService = Depends(get_matter_service),
):
    result = await _acall(
        service.list_matters,
        filters={
            "q": q,
            "status": status,
            "health": health,
            "priority": priority,
            "type": matter_type,
            "tag": tag,
            "view": view,
            "archived": archived,
            "deleted": deleted,
        },
        cursor=_decode_cursor(cursor),
        limit=limit,
        sort=sort,
    )
    result["next_cursor"] = _encode_cursor(result["next_cursor"])
    total = result.pop("total")
    return success_payload(
        result, request=request, meta_extra={"total": total, "limit": limit}
    )


@router.post(
    "",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_matter(
    body: MatterCreateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    data = body.model_dump(exclude={"mutation"})
    result = _call(
        service.create_matter,
        data,
        **_mutation_args(body.mutation, idempotency_key, require_version=False),
    )
    return success_payload(result, request=request)


@router.post(
    "/inbox",
    response_model=SuccessEnvelope[MatterInboxDto],
    response_model_exclude_unset=True,
)
async def ensure_matter_inbox(
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    """取收集箱，没有就建。可以重复调。"""
    return success_payload(
        await _acall(service.open_inbox, source="desktop_ui"), request=request
    )


@router.post(
    "/duplicate-candidates",
    response_model=SuccessEnvelope[MatterDuplicateCandidatesData],
    response_model_exclude_unset=True,
)
async def find_duplicate_candidates(
    body: dict[str, Any],
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    return success_payload(
        # POST 但零写入 (只查重), 跟读端点同样挪出事件循环。
        {"items": await _acall(service.duplicate_candidates, body)},
        request=request,
    )


@router.post(
    "/create-draft",
    response_model=SuccessEnvelope[MatterCreateDraftData],
    response_model_exclude_unset=True,
)
async def create_matter_draft(
    body: MatterCreateDraftRequest,
    request: Request,
    service: MatterCreateResearchService = Depends(
        get_matter_create_research_service
    ),
):
    try:
        result = await service.create_draft(body.model_dump(exclude_none=True))
    except MatterError as exc:
        raise APIError(
            exc.code,
            exc.message,
            hint=exc.hint,
            source="sqlite",
        ) from exc
    return success_payload(result, request=request)


@router.get(
    "/links/by-resource",
    response_model=SuccessEnvelope[MatterResourceLookupData],
    response_model_exclude_unset=True,
)
async def lookup_links_by_resource(
    request: Request,
    provider: str,
    keys: str,
    service: MatterService = Depends(get_matter_service),
):
    key_values = [value.strip() for value in keys.split(",") if value.strip()]
    if not key_values or len(key_values) > 50:
        raise APIError("E_INVALID_ARG", "keys must contain 1-50 resource keys", source="sqlite")
    result = await _acall(service.lookup_resource_links, provider.strip().lower(), key_values)
    return success_payload({"results": result}, request=request)


@router.get(
    "/updates",
    response_model=SuccessEnvelope[MatterLiveUpdatesData],
    response_model_exclude_unset=True,
)
async def list_live_updates(
    request: Request,
    review_status: str = Query(default="pending"),
    limit: int = Query(default=200, ge=1, le=500),
    service: MatterService = Depends(get_matter_service),
):
    """全部活跃事项的提案聚合（工作台看板 / 清单角标 / 待审阅区的唯一数据源）。

    🔴 路由位置必须留在 `GET /{matter_id}` **之前** —— 那条路由会把 `/api/matters/updates`
    当成 `matter_id='updates'` 吃掉（FastAPI 按注册序匹配），挪到下面的 Updates 评审面
    分节里 = 这个端点当场 404。同理 `/attention` `/tags` 也都在上面。

    逐事项的 `GET /{matter_id}/updates` 保留不动（契约 additive）。
    """
    result = await _acall(service.list_live_updates, review_status=review_status, limit=limit)
    return success_payload(result, request=request, meta_extra={"limit": limit})


@router.get(
    "/item-dispatches",
    response_model=SuccessEnvelope[MatterDispatchesListData],
    response_model_exclude_unset=True,
)
async def list_live_item_dispatches(
    request: Request,
    state: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    service: MatterService = Depends(get_matter_service),
):
    """全部活跃事项的行动项派发聚合（`/today` 例外面第四源的唯一数据源）。

    `state` 是逗号分隔的执行态；缺省 = 「等我回答 / 挂了」两态（service 单源）。
    🔴 路由位置必须留在 `GET /{matter_id}` **之前** —— 那条路由会把它当成
    `matter_id='item-dispatches'` 吃掉（FastAPI 按注册序匹配），同 `/updates` `/attention`。
    """
    states = [value.strip() for value in (state or "").split(",") if value.strip()]
    result = await _acall(
        service.list_live_item_dispatches, states=states or None, limit=limit
    )
    return success_payload(result, request=request, meta_extra={"limit": limit})


@router.get("/tasks", response_model=SuccessEnvelope[MatterTasksData])
async def list_matter_tasks(
    request: Request, service: MatterService = Depends(get_matter_service)
):
    """全部进行中事项的任务和稍后的建议（任务页）。

    🔴 路由位置必须留在 `GET /{matter_id}` **之前**，原因同 `/updates`。
    """
    result = await _acall(list_tasks, service)
    later = [
        {
            **suggestion_dto(row),
            "matter_title": row["matter_title"],
            "matter_builtin": row["matter_builtin"],
        }
        for row in result["later"]
    ]
    return success_payload({**result, "later": later}, request=request)


@router.get(
    "/{public_id}/export",
    response_model=SuccessEnvelope[MatterExportData],
    response_model_exclude_unset=True,
)
async def export_matter_endpoint(
    public_id: str,
    request: Request,
    format: str = Query("json", pattern="^(json|markdown)$"),
    service: MatterService = Depends(get_matter_service),
):
    """事项导出（P7）。资料**只导出引用不导出正文** —— 外部系统仍是内容权威，
    而且资料正文是按不可信数据处理的，不该被搬到一个没有围栏的地方。"""
    if format == "markdown":
        text = await _acall(export_matter_markdown, service, public_id)
        return PlainTextResponse(
            text,
            headers={
                "Content-Disposition": f'attachment; filename="{public_id}.md"',
            },
            media_type="text/markdown; charset=utf-8",
        )
    return success_payload(
        await _acall(export_matter, service, public_id), request=request
    )


@router.get(
    "/tags",
    response_model=SuccessEnvelope[MatterTagsListData],
    response_model_exclude_unset=True,
)
async def list_matter_tags(
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    return success_payload({"items": await _acall(service.list_tags)}, request=request)


@router.put(
    "/tags/{name}",
    response_model=SuccessEnvelope[MatterTagMutationData],
    response_model_exclude_unset=True,
)
async def upsert_matter_tag_style(
    name: str,
    body: MatterTagStyleRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.upsert_tag_style,
        name,
        color=body.color,
        shape=body.shape,
        **_mutation_args(body.mutation, idempotency_key, require_version=False),
    )
    return success_payload(result, request=request)


@router.post(
    "/tags/{name}/rename",
    response_model=SuccessEnvelope[MatterTagMutationData],
    response_model_exclude_unset=True,
)
async def rename_matter_tag(
    name: str,
    body: MatterTagRenameRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.rename_tag,
        name,
        body.name,
        **_mutation_args(body.mutation, idempotency_key, require_version=False),
    )
    return success_payload(result, request=request)


@router.delete(
    "/tags/{name}",
    response_model=SuccessEnvelope[MatterTagMutationData],
    response_model_exclude_unset=True,
)
async def delete_matter_tag(
    name: str,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.delete_tag,
        name,
        **_mutation_args(body.mutation, idempotency_key, require_version=False),
    )
    return success_payload(result, request=request)


# W-C 全局干系人库的两个只读端点（`GET /contacts` + `/contacts/email-candidates`）
# 已随通讯录 WP3 退役 —— picker 改读 `/api/contacts`（task 08-13 PRD §3.6 直切）。


@router.get(
    "/{matter_id}",
    response_model=SuccessEnvelope[MatterDetailData],
    response_model_exclude_unset=True,
)
async def get_matter(
    matter_id: str,
    request: Request,
    include: str | None = None,
    service: MatterService = Depends(get_matter_service),
):
    include_values = [
        value.strip() for value in (include or "").split(",") if value.strip()
    ]
    result = await _acall(service.get_matter, matter_id, include=include_values)
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/context-snapshot",
    response_model=SuccessEnvelope[MatterContextSnapshotData],
    response_model_exclude_unset=True,
)
async def get_matter_context_snapshot(
    matter_id: str,
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    return success_payload(
        await _acall(service.context_snapshot, matter_id), request=request
    )


@router.patch(
    "/{matter_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def patch_matter(
    matter_id: str,
    body: MatterPatchWithScheduleRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    patch = body.model_dump(exclude={"mutation"}, exclude_unset=True)
    result = _call(
        service.patch_matter,
        matter_id,
        patch,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


class MatterFollowupMutateRequest(BaseModel):
    """跟进配置的逐条编辑（task 08-14）。

    🔴 `payload` 有意是自由 dict：每个 operation 各吃各的键，语义与校验的**唯一**权威是
    `src/matters/followup_config.py`（它再把 envelope 交给 `triggers.py` 归一）。在这里
    复刻一遍 per-operation 的 pydantic 形状 = 第二份契约，改一处漏一处。
    """

    operation: str
    payload: dict[str, Any] = Field(default_factory=dict)
    mutation: MutationEnvelope


@router.patch(
    "/{matter_id}/followup",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def mutate_matter_followup(
    matter_id: str,
    body: MatterFollowupMutateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.mutate_followup,
        matter_id,
        body.operation,
        body.payload,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


async def _transition(
    operation: str,
    matter_id: str,
    body: MutationOnly,
    request: Request,
    header_key: str | None,
    service: MatterService,
):
    result = _call(
        getattr(service, operation),
        matter_id,
        **_mutation_args(body.mutation, header_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/archive",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def archive_matter(
    matter_id: str,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    return await _transition(
        "archive", matter_id, body, request, idempotency_key, service
    )


@router.post(
    "/{matter_id}/reopen",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def reopen_matter(
    matter_id: str,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    return await _transition(
        "reopen", matter_id, body, request, idempotency_key, service
    )


@router.post(
    "/{matter_id}/trash",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def trash_matter(
    matter_id: str,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    return await _transition(
        "trash", matter_id, body, request, idempotency_key, service
    )


@router.post(
    "/{matter_id}/restore",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def restore_matter(
    matter_id: str,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    return await _transition(
        "restore", matter_id, body, request, idempotency_key, service
    )


@router.delete(
    "/{matter_id}/trash",
    response_model=SuccessEnvelope[MatterPermanentDeleteData],
    response_model_exclude_unset=True,
)
async def permanently_delete_matter(
    matter_id: str,
    body: PermanentDeleteRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    if body.confirmation != matter_id:
        raise APIError(
            "E_AUTH_FAILED",
            "confirmation must equal the Matter public_id",
            source="sqlite",
        )
    if not body.mutation.reason:
        raise APIError(
            "E_INVALID_ARG",
            "permanent delete requires mutation.reason",
            source="sqlite",
        )
    result = _call(
        service.permanently_delete,
        matter_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/items",
    response_model=SuccessEnvelope[MatterItemsListData],
    response_model_exclude_unset=True,
)
async def list_items(
    matter_id: str,
    request: Request,
    kind: str | None = None,
    status: str | None = None,
    include_deleted: bool = False,
    service: MatterService = Depends(get_matter_service),
):
    items = await _acall(
        service.list_items,
        matter_id,
        kind=kind,
        status=status,
        include_deleted=include_deleted,
    )
    return success_payload({"items": items}, request=request)


@router.post(
    "/{matter_id}/items",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_item(
    matter_id: str,
    body: MatterItemCreateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.create_item,
        matter_id,
        body.model_dump(exclude={"mutation"}),
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.patch(
    "/{matter_id}/items/{item_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def update_item(
    matter_id: str,
    item_id: int,
    body: MatterItemPatchRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    patch = body.model_dump(exclude={"mutation"}, exclude_unset=True)
    result = _call(
        service.update_item,
        matter_id,
        item_id,
        patch,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.delete(
    "/{matter_id}/items/{item_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def delete_item(
    matter_id: str,
    item_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.delete_item,
        matter_id,
        item_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/items/{item_id}/restore",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def restore_item(
    matter_id: str,
    item_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.restore_item,
        matter_id,
        item_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/items/move",
    response_model=SuccessEnvelope[MatterItemsMoveData],
    response_model_exclude_unset=True,
)
async def move_matter_items(
    matter_id: str,
    body: MatterItemsMoveRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        move_items,
        service,
        matter_id,
        body.item_ids,
        body.target_public_id,
        # 可以不带：从「需要我」发起时手里没有事项版本号。
        expected_version=body.mutation.expected_version,
        **_mutation_args(body.mutation, idempotency_key, require_version=False),
    )
    return success_payload(result, request=request)


# ── 行动项执行契约（task 08-25 批次 3）────────────────────────────────────────
# 🔴 matters 的**第四条入口**，姿态 = owner 直操作的 REST 动作（agent 侧只有内部 report
# 端点那一条）。三条既有入口的安全姿态一个字不动。
# `expected_version` 一律**可缺省**（`require_version=False`）：这三个动作也会从 `/today`
# 例外面发起，而那个面只认识派发行、拿不到事项版本号。


@router.get(
    "/{matter_id}/item-dispatches",
    response_model=SuccessEnvelope[MatterDispatchesListData],
    response_model_exclude_unset=True,
)
async def list_item_dispatches(
    matter_id: str,
    request: Request,
    item_id: int | None = None,
    service: MatterService = Depends(get_matter_service),
):
    items = await _acall(service.list_dispatches, matter_id, item_id=item_id)
    return success_payload({"items": items}, request=request)


@router.post(
    "/{matter_id}/items/{item_id}/dispatch",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def dispatch_item(
    matter_id: str,
    item_id: int,
    body: MatterItemDispatchWithDraftRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    result = _call(
        service.dispatch_item,
        matter_id,
        item_id,
        executor_id=body.executor_id,
        profile=body.profile,
        computer_use_draft=body.computer_use_draft,
        expected_version=body.mutation.expected_version,
        **args,
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/items/{item_id}/owner",
    response_model=SuccessEnvelope[MatterItemOwnerData],
    response_model_exclude_unset=True,
)
async def set_item_owner_route(
    matter_id: str,
    item_id: int,
    body: MatterItemOwnerRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    """改归属；改成「交给助手」且没有活跃派发时顺带派发一次（阶段 2 契约 5.2、9.4）。
    期望版本取当前版本，所以不收 ``expected_version``。"""
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    result = _call(
        set_item_owner,
        service,
        matter_id,
        item_id,
        owner=body.owner,
        idempotency_key=args["idempotency_key"],
        source=args["source"],
        actor=args["actor"],
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/item-dispatches/{dispatch_id}/answer",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def answer_item_dispatch(
    matter_id: str,
    dispatch_id: int,
    body: MatterItemDispatchAnswerRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    result = _call(
        service.answer_dispatch,
        matter_id,
        dispatch_id,
        text=body.text,
        expected_version=body.mutation.expected_version,
        **args,
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/item-dispatches/{dispatch_id}/cancel",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def cancel_item_dispatch(
    matter_id: str,
    dispatch_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    # 取消执行中的派发会向 Gateway 发停止（最多等 5 秒），放在线程池里不压住事件循环。
    result = await run_in_threadpool(
        _call,
        service.cancel_dispatch,
        matter_id,
        dispatch_id,
        expected_version=body.mutation.expected_version,
        **args,
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/item-dispatches/{dispatch_id}/resume",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def resume_item_dispatch(
    matter_id: str,
    dispatch_id: int,
    body: MatterItemDispatchResumeRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    """「继续」一条非正常结束的派发（阶段 3 契约 10.4）。"""
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    result = _call(
        service.resume_dispatch,
        matter_id,
        dispatch_id,
        extra_budget_usd=body.extra_budget_usd,
        acknowledge_unknown=body.acknowledge_unknown,
        expected_version=body.mutation.expected_version,
        **args,
    )
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/timeline",
    response_model=SuccessEnvelope[MatterTimelineData],
    response_model_exclude_unset=True,
)
async def get_timeline(
    matter_id: str,
    request: Request,
    cursor: int | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    service: MatterService = Depends(get_matter_service),
):
    result = await _acall(service.timeline, matter_id, cursor=cursor, limit=limit)
    return success_payload(result, request=request, meta_extra={"limit": limit})


@router.post(
    "/{matter_id}/notes",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_note(
    matter_id: str,
    body: MatterNoteCreateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    title = (body.title or body.text or "").strip()
    data = {"title": title, "description": body.text}
    result = _call(
        service.add_note,
        matter_id,
        data,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/progress",
    response_model=SuccessEnvelope[MatterProgressListData],
    response_model_exclude_unset=True,
)
async def list_progress(
    matter_id: str,
    request: Request,
    kind: str | None = None,
    include_deleted: bool = False,
    limit: int | None = Query(default=None, ge=1, le=500),
    service: MatterService = Depends(get_matter_service),
):
    items = await _acall(
        service.list_progress,
        matter_id,
        kind=kind,
        include_deleted=include_deleted,
        limit=limit,
    )
    return success_payload({"items": items}, request=request)


@router.post(
    "/{matter_id}/progress",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_progress(
    matter_id: str,
    body: MatterProgressCreateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.add_progress,
        matter_id,
        body.model_dump(exclude={"mutation"}),
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.patch(
    "/{matter_id}/progress/{progress_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def update_progress(
    matter_id: str,
    progress_id: int,
    body: MatterProgressPatchRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    patch = body.model_dump(exclude={"mutation"}, exclude_unset=True)
    result = _call(
        service.update_progress,
        matter_id,
        progress_id,
        patch,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.delete(
    "/{matter_id}/progress/{progress_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def delete_progress(
    matter_id: str,
    progress_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.delete_progress,
        matter_id,
        progress_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/progress/{progress_id}/restore",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def restore_progress(
    matter_id: str,
    progress_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.restore_progress,
        matter_id,
        progress_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/resources",
    response_model=SuccessEnvelope[MatterResourcesListData],
    response_model_exclude_unset=True,
)
async def list_resources(
    matter_id: str, request: Request, kind: str | None = None,
    pinned: bool | None = None, access_policy: str | None = None,
    sub_state: str | None = None, include_unavailable: bool = True,
    service: MatterService = Depends(get_matter_service),
):
    items = await _acall(
        service.list_resources, matter_id, kind=kind, pinned=pinned,
        access_policy=access_policy, sub_state=sub_state,
    )
    if not include_unavailable:
        items = [item for item in items if item["resource"]["available"]]
    return success_payload({"items": items}, request=request)


@router.get(
    "/{matter_id}/resource-candidates",
    response_model=SuccessEnvelope[MatterResourceCandidatesData],
    response_model_exclude_unset=True,
)
async def list_resource_candidates(
    matter_id: str, request: Request, limit: int = Query(default=10, ge=1, le=50),
    service: MatterService = Depends(get_matter_service),
):
    """只读候选（G-14「关联资料」弹窗）：owner 手动挑，一个字都不写 —— 打开弹窗不该在事项上
    留下任何痕迹。task 08-25 起这是候选引擎 `_email_resource_candidates` 的唯一调用面。"""
    return success_payload(
        await _acall(service.list_resource_candidates, matter_id, limit=limit),
        request=request,
    )


@router.get(
    "/{matter_id}/resource-attachments",
    response_model=SuccessEnvelope[MatterResourceAttachmentsData],
    response_model_exclude_unset=True,
)
async def list_resource_attachments(
    matter_id: str, request: Request, limit: int = Query(default=200, ge=1, le=200),
    service: MatterService = Depends(get_matter_service),
):
    """本事项已关联邮件里的附件，一次批量取（G-14 tab ③）。"""
    return success_payload(
        await _acall(service.list_resource_attachments, matter_id, limit=limit),
        request=request,
    )


@router.post(
    "/{matter_id}/resources",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_resource(
    matter_id: str, body: MatterResourceCreateRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.add_resource, matter_id,
        body.model_dump(exclude={"mutation"}, exclude_none=True),
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/resources/{resource_id}/versions",
    response_model=SuccessEnvelope[MatterResourceVersionsData],
    response_model_exclude_unset=True,
)
async def list_resource_versions(
    matter_id: str, resource_id: int, request: Request,
    limit: int = Query(default=50, ge=1, le=200),
    service: MatterService = Depends(get_matter_service),
):
    """资料版本轨迹（V3-22）：只读历史版本快照，当前版本在 resource 行上。"""
    return success_payload(
        await _acall(service.list_resource_versions, matter_id, resource_id, limit=limit),
        request=request,
    )


@router.post(
    "/{matter_id}/resources/{resource_id}/fetch",
    response_model=SuccessEnvelope[MatterResourceFetchData],
    response_model_exclude_unset=True,
)
async def fetch_url_resource(
    matter_id: str,
    resource_id: int,
    request: Request,
    force: bool = Query(default=False),
    service: MatterService = Depends(get_matter_service),
):
    result = await run_in_threadpool(
        _call, service.fetch_url_resource, matter_id, resource_id, force=force
    )
    return success_payload(result, request=request)


@router.patch(
    "/{matter_id}/resources/{resource_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def patch_resource(
    matter_id: str, resource_id: int, body: MatterResourcePatchRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.patch_resource, matter_id, resource_id,
        body.model_dump(exclude={"mutation"}, exclude_unset=True),
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/resources/{resource_id}/reject-suggestion",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def reject_resource_suggestion(
    matter_id: str, resource_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        service.reject_resource_suggestion,
        matter_id,
        resource_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/resource-suggestions/bulk",
    response_model=SuccessEnvelope[MatterSuggestionBulkData],
    response_model_exclude_unset=True,
)
async def bulk_resolve_resource_suggestions(
    matter_id: str, body: MatterSuggestionBulkRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    """整批确认 / 忽略资料建议 —— 一次版本校验、一次版本推进。

    HTTP 200 恒成功（含「一条都没做」）：批里混进已确认 / 已删 / 不属于本事项的 id 由
    `data.skipped` 逐条给出原因，不整批打回（建议列表是异步刷新的，UI 手里那份必然可能
    带上刚被别处处置掉的条目）。真正的错误只剩版本冲突与参数非法。
    """
    result = _call(
        service.bulk_resolve_resource_suggestions,
        matter_id,
        body.resource_ids,
        str(body.action),
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


# `POST /{matter_id}/resource-suggestions/discover` 已退役（task 08-25，owner 0825）：
# 关键词命中式的资料推荐置信度太低。资料关联的推荐现在只有两条路，都要过 LLM 判断 ——
# 跟进 run 的提案信封 `resource` change，与事项对话里 agent 自己检索后
# `matter_resource_mutate`。只读候选 `GET /{id}/resource-candidates`（owner 手动挑，
# 零写入）不受影响。


@router.delete(
    "/{matter_id}/resources/{resource_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def delete_resource(
    matter_id: str, resource_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.unlink_resource, matter_id, resource_id, **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/resources/{resource_id}/restore",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def restore_resource(
    matter_id: str, resource_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.restore_resource, matter_id, resource_id, **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/stakeholders",
    response_model=SuccessEnvelope[MatterStakeholdersListData],
    response_model_exclude_unset=True,
)
async def list_stakeholders(
    matter_id: str, request: Request, waiting_only: bool = False, include_deleted: bool = False,
    service: MatterService = Depends(get_matter_service),
):
    return success_payload({"items": await _acall(service.list_stakeholders, matter_id, waiting_only=waiting_only, include_deleted=include_deleted)}, request=request)


@router.post(
    "/{matter_id}/stakeholders",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_stakeholder(
    matter_id: str, body: MatterStakeholderCreateRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.create_stakeholder, matter_id, body.model_dump(exclude={"mutation"}, exclude_none=True), **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.patch(
    "/{matter_id}/stakeholders/{stakeholder_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def patch_stakeholder(
    matter_id: str, stakeholder_id: int, body: MatterStakeholderPatchRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.update_stakeholder, matter_id, stakeholder_id, body.model_dump(exclude={"mutation"}, exclude_unset=True), **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.put(
    "/{matter_id}/stakeholders/order",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def reorder_stakeholders(
    matter_id: str, body: MatterStakeholderReorderRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    """整批重排 / 换组（v60）。🔴 一次拖拽 = 一个请求 = 一个事务 = 一次 CAS。

    路由**放在** `/{stakeholder_id}` 那几条之前：今天靠 HTTP 方法区分（那几条是
    PATCH/DELETE/POST，没有 PUT）所以撞不上，但哪天有人加一条 `PUT /{stakeholder_id}`，
    先注册的这条会先匹配、`order` 就不会被当成 id 去解析（int 解析失败 → 422）。
    """
    result = _call(
        service.reorder_stakeholders, matter_id,
        [item.model_dump(exclude_none=True) for item in body.items],
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.delete(
    "/{matter_id}/stakeholders/{stakeholder_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def delete_stakeholder(
    matter_id: str, stakeholder_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.delete_stakeholder, matter_id, stakeholder_id, **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/stakeholders/{stakeholder_id}/restore",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def restore_stakeholder(
    matter_id: str, stakeholder_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.restore_stakeholder, matter_id, stakeholder_id, **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/relations",
    response_model=SuccessEnvelope[MatterRelationsListData],
    response_model_exclude_unset=True,
)
async def list_relations(
    matter_id: str, request: Request, direction: str = "both", relation_type: str | None = Query(default=None, alias="type"),
    service: MatterService = Depends(get_matter_service),
):
    return success_payload({"items": await _acall(service.list_relations, matter_id, direction=direction, relation_type=relation_type)}, request=request)


@router.post(
    "/{matter_id}/relations",
    status_code=201,
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def create_relation(
    matter_id: str, body: MatterRelationCreateRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.create_relation, matter_id, body.model_dump(exclude={"mutation"}), **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.patch(
    "/{matter_id}/relations/{relation_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def patch_relation(
    matter_id: str, relation_id: int, body: MatterRelationPatchRequest, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.patch_relation, matter_id, relation_id, body.model_dump(exclude={"mutation"}, exclude_unset=True), **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.delete(
    "/{matter_id}/relations/{relation_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def delete_relation(
    matter_id: str, relation_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.delete_relation, matter_id, relation_id, **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/relations/{relation_id}/restore",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def restore_relation(
    matter_id: str, relation_id: int, body: MutationOnly, request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(service.restore_relation, matter_id, relation_id, **_mutation_args(body.mutation, idempotency_key))
    return success_payload(result, request=request)


# ── P4: Updates 评审面（只挂 matters 闸 —— agent flag 关掉仍可清账，D11）──────────


@router.get(
    "/{matter_id}/updates",
    response_model=SuccessEnvelope[MatterUpdatesListData],
    response_model_exclude_unset=True,
)
async def list_updates(
    matter_id: str,
    request: Request,
    review_status: str | None = None,
    stale: bool | None = None,
    cursor: int | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    service: MatterService = Depends(get_matter_service),
):
    result = await _acall(
        service.list_updates_page,
        matter_id,
        review_status=review_status,
        stale=stale,
        cursor=cursor,
        limit=limit,
    )
    return success_payload(result, request=request, meta_extra={"limit": limit})


@router.get(
    "/{matter_id}/updates/{update_id}",
    response_model=SuccessEnvelope[MatterUpdateDetailData],
    response_model_exclude_unset=True,
)
async def get_update(
    matter_id: str,
    update_id: int,
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    return success_payload(
        await _acall(service.get_update_detail, matter_id, update_id), request=request
    )


@router.post(
    "/{matter_id}/updates/{update_id}/accept",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def accept_update(
    matter_id: str,
    update_id: int,
    body: MatterUpdateAcceptRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    # exclude_unset：edited_changes 的 after 需要区分「未提供」与「显式 null」。
    edited = (
        [entry.model_dump(exclude_unset=True) for entry in body.edited_changes]
        if body.edited_changes is not None
        else None
    )
    result = _call(
        service.accept_update,
        matter_id,
        update_id,
        selected_change_ids=body.selected_change_ids,
        edited_changes=edited,
        edited_summary=body.edited_summary,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/updates/{update_id}/reject",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def reject_update(
    matter_id: str,
    update_id: int,
    body: MatterUpdateRejectRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    args = _mutation_args(body.mutation, idempotency_key)
    args.pop("reason", None)  # reject 的 reason 权威在顶层 body.reason
    result = _call(
        service.reject_update,
        matter_id,
        update_id,
        reason=body.reason,
        **args,
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/updates/{update_id}/undo",
    response_model=SuccessEnvelope[MatterUpdateUndoData],
    response_model_exclude_unset=True,
)
async def undo_auto_accepted_update(
    matter_id: str,
    update_id: int,
    body: MatterUpdateUndoRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    """撤销助手自动写进任务的结果。今日页上也能撤，那里拿不到事项版本，所以版本可以不给。"""
    result = _call(
        service.undo_auto_accepted,
        matter_id,
        update_id,
        expected_version=body.mutation.expected_version,
        **_mutation_args(body.mutation, idempotency_key, require_version=False),
    )
    return success_payload(result, request=request)


# ── P4: Runs 面（cf_access + 双 flag 门，D10）────────────────────────────────────


@router.get(
    "/{matter_id}/runs",
    response_model=SuccessEnvelope[MatterRunsListData],
    response_model_exclude_unset=True,
)
async def list_matter_runs(
    matter_id: str,
    request: Request,
    cursor: int | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    status: str | None = None,
    trigger_kind: str | None = None,
    service: MatterRunService = Depends(get_matter_run_service),
):
    result = await _acall(
        service.list_runs,
        matter_id,
        cursor=cursor,
        limit=limit,
        status=status,
        trigger_kind=trigger_kind,
    )
    return success_payload(result, request=request, meta_extra={"limit": limit})


@router.get(
    "/{matter_id}/runs/{run_id}",
    response_model=SuccessEnvelope[MatterRunSingleData],
    response_model_exclude_unset=True,
)
async def get_matter_run(
    matter_id: str,
    run_id: int,
    request: Request,
    service: MatterRunService = Depends(get_matter_run_service),
):
    run = await _acall(service.get_run_projection, matter_id, run_id)
    return success_payload(
        {"run": run, "lifecycle_state": run["lifecycle_state"]}, request=request
    )


@router.post(
    "/{matter_id}/runs",
    response_model=SuccessEnvelope[MatterRunStartData],
    response_model_exclude_unset=True,
)
async def create_matter_run(
    matter_id: str,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterRunService = Depends(get_matter_run_service),
):
    """Run Now（D3/D10）。body **无 trigger_kind**（manual 由服务端钉死，contracts §4.4）；
    ``expected_version`` 作 input anchor（可缺省 —— gateway 工具面可不带；带则不符 409）。"""
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    result = _call(
        service.enqueue_run,
        matter_id,
        expected_version=body.mutation.expected_version,
        **args,
    )
    return success_payload(result, request=request)


@router.post(
    "/{matter_id}/runs/{run_id}/cancel",
    response_model=SuccessEnvelope[MatterRunSingleData],
    response_model_exclude_unset=True,
)
async def cancel_matter_run(
    matter_id: str,
    run_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterRunService = Depends(get_matter_run_service),
):
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    # 同取消派发：取消执行中的跟进会向 Gateway 发停止。
    result = await run_in_threadpool(_call, service.cancel_run, matter_id, run_id, **args)
    return success_payload(result, request=request)


@router.get(
    "/{matter_id}/attention",
    response_model=SuccessEnvelope[MatterAttentionListData],
    response_model_exclude_unset=True,
)
async def list_matter_attention(
    matter_id: str,
    request: Request,
    state: str | None = "open",
    kind: str | None = None,
    service: AttentionService = Depends(get_attention_service),
):
    return success_payload(
        {
            "items": await _acall(
                service.list_attention,
                public_id=matter_id,
                state=state,
                kind=kind,
            )
        },
        request=request,
    )


def _attention_mutation(body: dict[str, Any], header_key: str | None) -> dict[str, Any]:
    try:
        mutation = MutationEnvelope.model_validate(body.get("mutation") or {})
    except Exception as exc:
        raise APIError("E_INVALID_ARG", "mutation is required", source="sqlite") from exc
    return _mutation_args(mutation, header_key, require_version=False)


@router.post(
    "/{matter_id}/attention/{signal_id}/resolve",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def resolve_attention(
    matter_id: str,
    signal_id: int,
    body: dict[str, Any],
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: AttentionService = Depends(get_attention_service),
):
    args = _attention_mutation(body, idempotency_key)
    return success_payload(
        _call(
            service.triage,
            matter_id,
            signal_id,
            "resolve",
            idempotency_key=args["idempotency_key"],
            reason=args.get("reason"),
        ),
        request=request,
    )


@router.post(
    "/{matter_id}/attention/{signal_id}/snooze",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def snooze_attention(
    matter_id: str,
    signal_id: int,
    body: dict[str, Any],
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: AttentionService = Depends(get_attention_service),
):
    args = _attention_mutation(body, idempotency_key)
    until = body.get("until")
    if body.get("preset") == "3d":
        until = service.clock_ms() + SNOOZE_3D_MS
    return success_payload(
        _call(
            service.triage,
            matter_id,
            signal_id,
            "snooze",
            idempotency_key=args["idempotency_key"],
            reason=args.get("reason"),
            until=until,
        ),
        request=request,
    )


@router.post(
    "/{matter_id}/attention/{signal_id}/dismiss",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def dismiss_attention(
    matter_id: str,
    signal_id: int,
    body: dict[str, Any],
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: AttentionService = Depends(get_attention_service),
):
    args = _attention_mutation(body, idempotency_key)
    return success_payload(
        _call(
            service.triage,
            matter_id,
            signal_id,
            "dismiss",
            idempotency_key=args["idempotency_key"],
            reason=body.get("reason") or args.get("reason"),
        ),
        request=request,
    )


@router.post(
    "/{matter_id}/attention/{signal_id}/reopen",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def reopen_attention(
    matter_id: str,
    signal_id: int,
    body: dict[str, Any],
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: AttentionService = Depends(get_attention_service),
):
    """撤销最近一次「已处理 / 稍后 / 忽略」。"""
    args = _attention_mutation(body, idempotency_key)
    return success_payload(
        _call(
            service.reopen,
            matter_id,
            signal_id,
            idempotency_key=args["idempotency_key"],
            reason=args.get("reason"),
        ),
        request=request,
    )
