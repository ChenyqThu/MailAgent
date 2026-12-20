"""助手主动层的 REST 面（阶段 2 契约 9.4）：建议的三个出口、主动层设置。

建议的写入全部经 `MatterSuggestionService`，它自己在提交后发 `assistant.changed`，这里不再发。
幂等以服务层由建议 id 推出的键为准（契约 4.3），``mutation.idempotency_key`` 在这三个出口上不参与。

鉴权 ``verify_cf_access``，同 ``/api/decisions``、``/api/notifications``。
"""

from __future__ import annotations

import asyncio
import time
from functools import lru_cache
from typing import Any, Callable, Mapping

from fastapi import APIRouter, Depends, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.schemas import SuccessEnvelope
from src.api.schemas.assistant import (
    ProactiveSettingsDto,
    SuggestionMutationData,
    SuggestionStartRequest,
)
from src.api.schemas.matters import MutationOnly
from src.matters.repository import MatterRepository
from src.matters.service import Actor, MatterError
from src.matters.suggestions import MatterSuggestionService
from src.proactive.clock import next_brief_at
from src.proactive.settings import load_proactive_settings, save_proactive_settings

router = APIRouter(
    prefix="/api/assistant",
    tags=["assistant"],
    dependencies=[Depends(verify_cf_access)],
)

_USER = Actor(kind="user", actor_id=None)


@lru_cache(maxsize=4)
def _build_suggestion_service(db_path: str) -> MatterSuggestionService:
    """同 `matters.py:_build_matter_service`：缓存对象不缓存连接。"""
    return MatterSuggestionService(MatterRepository(db_path))


def get_suggestion_service(settings=Depends(get_settings)) -> MatterSuggestionService:
    return _build_suggestion_service(str(settings.sync_store_db_path))


def _call(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    try:
        return fn(*args, **kwargs)
    except MatterError as exc:
        raise APIError(
            exc.code, exc.message, hint=exc.hint, source="sqlite", data=exc.data
        ) from exc


def _suggestion_dto(row: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "kind": row["kind"],
        "state": row["state"],
        "found_by": row["found_by"],
        "matter_public_id": row["matter_public_id"],
        "title": row["title"],
        "why": row["why"],
        "next_step": row["next_step"],
        "new_matter_title": row["new_matter_title"],
        "urgency": row["urgency"],
        "proposed_owner": row["proposed_owner"],
        "source_kind": row["source_kind"],
        "later_until_ms": row["later_until"],
        "started_owner": row["started_owner"],
        "started_item_id": row["started_item_id"],
        "started_matter_public_id": row["started_matter_public_id"],
        "started_dispatch_id": row["started_dispatch_id"],
        "resolved_at_ms": row["resolved_at"],
        "created_at_ms": row["created_at"],
        "updated_at_ms": row["updated_at"],
    }


async def _mutate(request: Request, fn: Callable[..., Any], *args: Any, **kwargs: Any):
    # 「开始」会建事项、行动项并派发，都是阻塞的 sqlite 调用，放线程池（契约 9.1）。
    result = await asyncio.to_thread(_call, fn, *args, **kwargs)
    data = {**result, "suggestion": _suggestion_dto(result["suggestion"])}
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/suggestions/{suggestion_id}/start",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def start_suggestion(
    suggestion_id: int,
    body: SuggestionStartRequest,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    return await _mutate(
        request, service.start_suggestion, suggestion_id, owner=body.owner, actor=_USER
    )


@router.post(
    "/suggestions/{suggestion_id}/later",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def later_suggestion(
    suggestion_id: int,
    body: MutationOnly,
    request: Request,
    settings=Depends(get_settings),
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    # 只有牌堆的「放一边」调用，落点固定是下一个本地日的简报时刻（契约 4.3）。
    proactive = await asyncio.to_thread(
        load_proactive_settings, str(settings.sync_store_db_path)
    )
    later_until_ms = next_brief_at(int(time.time() * 1000), proactive)
    return await _mutate(
        request,
        service.later_suggestion,
        suggestion_id,
        later_until_ms=later_until_ms,
        actor=_USER,
    )


@router.post(
    "/suggestions/{suggestion_id}/decline",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def decline_suggestion(
    suggestion_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    return await _mutate(request, service.decline_suggestion, suggestion_id, actor=_USER)


@router.get("/settings", response_model=SuccessEnvelope[ProactiveSettingsDto])
async def get_proactive_settings(request: Request, settings=Depends(get_settings)):
    data = await asyncio.to_thread(load_proactive_settings, str(settings.sync_store_db_path))
    return success_payload(data, request=request, source="sqlite")


@router.put("/settings", response_model=SuccessEnvelope[ProactiveSettingsDto])
async def update_proactive_settings(
    request: Request,
    body: dict[str, Any],
    settings=Depends(get_settings),
):
    """部分补丁，返回合并后的全量。不用逐字段的请求模型：取值和跨键约束只在
    `sanitize_proactive_settings` 的严格模式里判一次，请求模型的宽松转换（如 ``"1"`` 转成 1）
    会绕过它。"""
    try:
        saved = await asyncio.to_thread(
            save_proactive_settings, str(settings.sync_store_db_path), body
        )
    except ValueError as exc:
        # 消息以键名开头（`settings.py` 的约定）。
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    return success_payload(saved, request=request, source="sqlite")
