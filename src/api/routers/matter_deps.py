"""同一事项里行动项之间的前置依赖（事项重构阶段 3 契约 9、12.1）。

依赖只由界面经这三个接口建和解除；聊天工具、MCP、Gateway 工具都没有入口（Q8）。
阻塞信息只从这里和归属接口给，行动项的返回模型不带（它被聊天工具和对外 MCP 工具共用）。
鉴权和 ``matters.router`` 同档（``verify_cf_access``）。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Request

from src.api.app import success_payload
from src.api.auth import verify_cf_access
from src.api.routers.matters import _acall, _call, _mutation_args, get_matter_service
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.matters import (
    MatterItemDepCreateRequest,
    MatterItemDepMutationData,
    MatterItemDepsListData,
    MatterMutationData,
    MutationOnly,
)
from src.matters.item_deps import add_item_dep, list_item_deps, remove_item_dep
from src.matters.service import MatterService

router = APIRouter(
    prefix="/api/matters",
    tags=["matters"],
    dependencies=[Depends(verify_cf_access)],
)


@router.get(
    "/{matter_id}/item-deps",
    response_model=SuccessEnvelope[MatterItemDepsListData],
)
async def list_matter_item_deps(
    matter_id: str,
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    items = await _acall(list_item_deps, service, matter_id)
    return success_payload({"items": items}, request=request)


@router.post(
    "/{matter_id}/item-deps",
    status_code=201,
    response_model=SuccessEnvelope[MatterItemDepMutationData],
    response_model_exclude_unset=True,
)
async def add_matter_item_dep(
    matter_id: str,
    body: MatterItemDepCreateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        add_item_dep,
        service,
        matter_id,
        body.item_id,
        body.depends_on_item_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)


@router.delete(
    "/{matter_id}/item-deps/{dep_id}",
    response_model=SuccessEnvelope[MatterMutationData],
    response_model_exclude_unset=True,
)
async def remove_matter_item_dep(
    matter_id: str,
    dep_id: int,
    body: MutationOnly,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    result = _call(
        remove_item_dep,
        service,
        matter_id,
        dep_id,
        **_mutation_args(body.mutation, idempotency_key),
    )
    return success_payload(result, request=request)
