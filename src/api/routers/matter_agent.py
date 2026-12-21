"""Matter 内部 Agent 端点（P4 decisions D6 + task 08-25 批次 3）。

四条，鉴权同档：
- ``POST /api/matters/{public_id}/runs/{run_id}/proposal`` —— gateway
  ``matter_update_propose`` 工具（跟进 run）的**唯一**落库通道；
- ``POST /api/matters/{public_id}/item-dispatches/{dispatch_id}/report`` —— gateway
  ``matter_item_report`` 工具（行动项派发 run）的**唯一**落库通道；
- ``POST /api/matters/{public_id}/item-dispatches/{dispatch_id}/steps`` —— gateway 上报
  行动项运行里每次工具调用的起止（事项重构阶段 1B），不经模型；
- ``POST /api/matters/{public_id}/item-dispatches/{dispatch_id}/plan`` —— gateway 上报
  模型最近一次成功的 ``plan_update``（事项重构阶段 3）。

🔴 鉴权 = ``verify_local_token``（仅本地 ephemeral token 腿，**不接受 CF JWT**，
Remote Web 不可调 —— 同 ``/api/agent-runs`` 纪律：唯一调用方是 Electron 主进程内嵌
gateway 的 domainClient，同机 loopback）。

body = 工具入参原样（``{summary, changes[], open_questions?, confidence?}``，
无 mutation 信封）；matter_id/run_id 全在 path —— run 语境盖章由 service 完成，
模型结构性传不进锚字段（schema extra=forbid）。每 run 至多一个提案（重复 →
409 E_PROPOSAL_EXISTS）；**不 bump matter.version**。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from src.api.app import success_payload
from src.api.auth import verify_local_token
from src.api.routers.matters import (
    _call,
    get_matter_run_service,
    get_matter_service,
)
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.matters import (
    MatterItemReportRequest,
    MatterProposalRequest,
    MatterRunPlanRequest,
    MatterRunPlanWriteData,
    MatterRunStepRequest,
    MatterRunStepWriteData,
)
from src.api.schemas.platform import MatterDispatchReportData, MatterProposalData
from src.matters.run_plan import record_plan
from src.matters.run_service import MatterRunService
from src.matters.run_steps import record_step
from src.matters.service import MatterService

router = APIRouter(
    prefix="/api/matters",
    tags=["matter-agent"],
    dependencies=[Depends(verify_local_token)],
)


@router.post(
    "/{matter_id}/runs/{run_id}/proposal",
    response_model=SuccessEnvelope[MatterProposalData],
    response_model_exclude_unset=True,
)
async def propose_matter_update(
    matter_id: str,
    run_id: int,
    body: MatterProposalRequest,
    request: Request,
    service: MatterRunService = Depends(get_matter_run_service),
):
    """校验 run 归属/在跑 → 防幻觉校验（D6 逐条）→ pending 提案落库 + UPDATE_PROPOSED
    事件。返回 ``{update_id, dropped:[...]}``（剔除明细同时暂存进 run.error_json，
    worker 终态凭它判 warn）。"""
    payload = body.model_dump(exclude_unset=True)
    result = _call(service.propose_update, matter_id, run_id, payload)
    return success_payload(result, request=request, source="matter-agent")


@router.post(
    "/{matter_id}/item-dispatches/{dispatch_id}/report",
    response_model=SuccessEnvelope[MatterDispatchReportData],
    response_model_exclude_unset=True,
)
async def report_item_dispatch(
    matter_id: str,
    dispatch_id: int,
    body: MatterItemReportRequest,
    request: Request,
    service: MatterRunService = Depends(get_matter_run_service),
):
    """行动项派发 run 的交付（task 08-25 批次 3）—— gateway ``matter_item_report`` 工具的
    **唯一**落库通道，鉴权与上面的提案端点同档（仅本地 token，Remote Web 不可调）。

    二选一：``needs_input`` → 派发 `running → awaiting_input`（问题落在派发行上等 owner）；
    ``summary``/``changes`` → 落成 pending 提案 + `running → proposed`，autonomous 档再
    立即按既有 accept 内核采纳。分支约束、作用范围裁剪、状态 CAS 全在 service 单判 ——
    这里只是薄转发（matter_id / dispatch_id 在 path，模型传不进锚字段）。

    返回 ``{dispatch_id, state, update_id, dropped[], accepted}``；重复交付（这一轮已经报过）
    → 409 E_INVALID_STATE。
    """
    payload = body.model_dump(exclude_unset=True)
    result = _call(service.report_item_dispatch, matter_id, dispatch_id, payload)
    return success_payload(result, request=request, source="matter-agent")


@router.post(
    "/{matter_id}/item-dispatches/{dispatch_id}/steps",
    response_model=SuccessEnvelope[MatterRunStepWriteData],
    response_model_exclude_unset=True,
)
async def report_item_dispatch_step(
    matter_id: str,
    dispatch_id: int,
    body: MatterRunStepRequest,
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    """行动项运行里一次工具调用的开始或结束（阶段 1B 契约 6.3）。

    唯一调用方是 Gateway 的步骤上报器（本地令牌腿，远程用户和渲染进程调不到）。
    任务号必须是这个派发当前这一轮，Gateway 只能给自己正在跑的那一轮写步骤。
    请求体没有能装工具返回内容的字段（extra=forbid）。重复写入、超过每轮上限返回
    ``{applied: false}``，不报错。
    """
    payload = body.model_dump()
    result = _call(record_step, service, matter_id, dispatch_id, payload)
    return success_payload(result, request=request, source="matter-agent")


@router.post(
    "/{matter_id}/item-dispatches/{dispatch_id}/plan",
    response_model=SuccessEnvelope[MatterRunPlanWriteData],
    response_model_exclude_unset=True,
)
async def report_item_dispatch_plan(
    matter_id: str,
    dispatch_id: int,
    body: MatterRunPlanRequest,
    request: Request,
    service: MatterService = Depends(get_matter_service),
):
    """行动项运行里模型最近一次成功的计划（阶段 3 契约 5.3）。

    唯一调用方是 Gateway 的步骤上报器（本地令牌腿，远程用户和渲染进程调不到）。
    任务号必须是这个派发当前这一轮、派发在执行中。请求体没有能装工具返回的字段
    （extra=forbid）。计划已被接受 50 次时返回 ``{applied: false}``，不报错。
    """
    payload = body.model_dump()
    result = _call(record_plan, service, matter_id, dispatch_id, payload)
    return success_payload(result, request=request, source="matter-agent")
