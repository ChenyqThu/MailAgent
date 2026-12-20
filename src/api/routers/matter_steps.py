"""事项页「助手正在做」的步骤快照（事项重构阶段 1B 契约 6.3）。

``GET /api/matters/{public_id}/run-steps``：这件事项里未结束的派发，加上 15 分钟内结束
的派发，各自当前这一轮的步骤。鉴权和 ``matters.router`` 同档（``verify_cf_access``）。
写入走 ``matter_agent.py`` 的本地令牌腿，不在这里。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from src.api.app import success_payload
from src.api.auth import verify_cf_access
from src.api.routers.matters import _acall, get_matter_service
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.matters import MatterRunStepsData
from src.matters.run_steps import list_run_steps
from src.matters.service import MatterService

router = APIRouter(
    prefix="/api/matters",
    tags=["matters"],
    dependencies=[Depends(verify_cf_access)],
)


@router.get(
    "/{matter_id}/run-steps",
    response_model=SuccessEnvelope[MatterRunStepsData],
)
async def get_matter_run_steps(
    matter_id: str,
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    result = await _acall(list_run_steps, service, matter_id)
    return success_payload(result, request=request)
