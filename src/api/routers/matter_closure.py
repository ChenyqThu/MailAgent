"""确认关闭卡的作答（事项重构阶段 6 契约 3.5）。

关闭和「不用了」只由界面经这个接口作答；聊天工具、MCP、Gateway 工具、主动循环都没有入口。
服务端每次都重新核对候选条件，卡片带来的编号不能让不符合条件的行动项被关闭。
鉴权和 ``matters.router`` 同档（``verify_cf_access``）。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Request

from src.api.app import success_payload
from src.api.auth import verify_cf_access
from src.api.routers.matters import _call, _mutation_args, get_matter_service
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.matter_closure import MatterItemClosuresData, MatterItemClosuresRequest
from src.matters.closure import answer_item_closures
from src.matters.service import MatterService

router = APIRouter(
    prefix="/api/matters",
    tags=["matters"],
    dependencies=[Depends(verify_cf_access)],
)


@router.post(
    "/{matter_id}/item-closures",
    response_model=SuccessEnvelope[MatterItemClosuresData],
)
async def answer_matter_item_closures(
    matter_id: str,
    body: MatterItemClosuresRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    service: MatterService = Depends(get_matter_service),
):
    args = _mutation_args(body.mutation, idempotency_key, require_version=False)
    result = _call(
        answer_item_closures,
        service,
        matter_id,
        body.decision,
        [(ref.item_id, ref.dispatch_id) for ref in body.items],
        source=args["source"],
        actor=args["actor"],
        expected_version=body.mutation.expected_version,
    )
    return success_payload(result, request=request)
