"""常设规则接口（阶段 4 契约 5.3、第 7、8 节、12.1）。

鉴权按接口分开挂，不挂在路由器上：

- 判定 ``POST /api/standing-rules/evaluate`` 和建授权 ``POST /api/standing-rules/task-grants`` 只收
  本地令牌（``verify_local_token``），唯一调用方是同机的 Gateway。
- 其余（列表、预览、新建、撤销、命中记录、授权的列表和撤销）只走界面的 ``verify_cf_access``。
  规则只能从界面建：
  这里不接对外密钥的鉴权，Gateway、对外 MCP、飞书、命令行都没有建规则和撤规则的入口。

读接口挪到线程池跑；建和撤持写锁，直接调（同 ``matter_deps.py`` 的先例）。判定以读为主、
只在命中规则时写一条记录，整个挪到线程池，免得等写锁时压住事件循环。
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Callable, Optional

from fastapi import APIRouter, Depends, Query, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access, verify_local_token
from src.api.deps import get_settings
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.standing_rules import (
    StandingRuleCreateRequest,
    StandingRuleDto,
    StandingRuleEvaluateRequest,
    StandingRuleHitListData,
    StandingRuleListData,
    StandingRulePreviewData,
    StandingRulePreviewRequest,
    StandingRuleRevokeData,
    StandingRuleVerdictData,
    StandingTaskGrantCreatedData,
    StandingTaskGrantCreateRequest,
    StandingTaskGrantListData,
    StandingTaskGrantRevokeData,
)
from src.standing_rules.service import (
    EvaluateRequest,
    GatewayFacts,
    StandingRuleError,
    StandingRuleService,
)

if TYPE_CHECKING:  # pragma: no cover
    from src.config import Config

router = APIRouter(prefix="/api/standing-rules", tags=["standing-rules"])


def get_standing_rule_service(cfg: "Config" = Depends(get_settings)) -> StandingRuleService:
    return StandingRuleService(str(cfg.sync_store_db_path))


def _call(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    try:
        return fn(*args, **kwargs)
    except StandingRuleError as exc:
        raise APIError(exc.code, exc.message, source="sqlite") from exc


async def _acall(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    return await asyncio.to_thread(_call, fn, *args, **kwargs)


@router.get(
    "",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingRuleListData],
)
async def list_standing_rules(
    request: Request, service: StandingRuleService = Depends(get_standing_rule_service)
):
    data = await _acall(service.list_rules)
    return success_payload(data, request=request)


@router.post(
    "/preview",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingRulePreviewData],
)
async def preview_standing_rule(
    body: StandingRulePreviewRequest,
    request: Request,
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    data = await _acall(
        service.preview,
        tool_name=body.tool_name,
        action_class=body.action_class,
        recipients=body.recipients,
        session_id=body.session_id,
        agent_id=body.agent_id,
    )
    return success_payload(data, request=request)


@router.post(
    "",
    status_code=201,
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingRuleDto],
)
async def create_standing_rule(
    body: StandingRuleCreateRequest,
    request: Request,
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    data = _call(
        service.create_rule,
        action_class=body.action_class,
        level=body.level,
        scope_kind=body.scope_kind,
        scope_matter_id=body.scope_matter_id,
        scope_agent_id=body.scope_agent_id,
        recipients=body.recipients,
        created_via=body.created_via,
        created_ref=body.created_ref,
    )
    return success_payload(data, request=request)


@router.post(
    "/{rule_id}/revoke",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingRuleRevokeData],
)
async def revoke_standing_rule(
    rule_id: int,
    request: Request,
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    rule, cancelled = _call(service.revoke_rule, rule_id)
    return success_payload({"rule": rule, "cancelled_schedule_ids": cancelled}, request=request)


@router.get(
    "/hits",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingRuleHitListData],
)
async def list_standing_rule_hits(
    request: Request,
    rule_id: Optional[int] = Query(None, ge=1),
    grant_id: Optional[int] = Query(None, ge=1),
    outcome: Optional[str] = Query(None),
    before: Optional[int] = Query(None, ge=1, description="上一页最后一条的命中编号"),
    limit: int = Query(50, ge=1, le=200),
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    data = await _acall(
        service.list_hits,
        rule_id=rule_id,
        grant_id=grant_id,
        outcome=outcome,
        before=before,
        limit=limit,
    )
    return success_payload(data, request=request, meta_extra={"limit": limit})


@router.post(
    "/evaluate",
    dependencies=[Depends(verify_local_token)],
    response_model=SuccessEnvelope[StandingRuleVerdictData],
)
async def evaluate_standing_rules(
    body: StandingRuleEvaluateRequest,
    request: Request,
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    req = EvaluateRequest(
        tool_name=body.toolName,
        context_mode=body.contextMode,
        phase=body.phase,
        tool_call_id=body.toolCallId,
        session_id=body.sessionId,
        agent_id=body.agentId,
        job_id=body.jobId,
        full_access=body.fullAccess,
        payload=body.payload,
        content_hash=body.contentHash,
        idempotency_key=body.idempotencyKey,
        gateway_boot_id=body.gatewayBootId,
        facts=GatewayFacts(
            turn_external_content=body.facts.turnExternalContent,
            memory_present=body.facts.memoryPresent,
            compacted=body.facts.compacted,
            risky_content=body.facts.riskyContent,
        ),
    )
    # 提交失败等异常不在这里吞：落到全局处理器成 500，Gateway 出卡（契约 6.2）。
    data = await _acall(service.evaluate, req)
    return success_payload(data, request=request)


@router.post(
    "/task-grants",
    status_code=201,
    dependencies=[Depends(verify_local_token)],
    response_model=SuccessEnvelope[StandingTaskGrantCreatedData],
)
async def create_task_grant(
    body: StandingTaskGrantCreateRequest,
    request: Request,
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    """Gateway 在人批准、发送成功之后建「本任务内」授权（契约 9.4）。过不了硬性清单回 409。"""
    data = await _acall(
        service.create_task_grant,
        session_id=body.sessionId,
        context_mode=body.contextMode,
        source_tool_call_id=body.sourceToolCallId,
        gateway_boot_id=body.gatewayBootId,
        payload=body.payload.model_dump(),
        facts=GatewayFacts(
            turn_external_content=body.facts.turnExternalContent,
            memory_present=body.facts.memoryPresent,
            compacted=body.facts.compacted,
            risky_content=body.facts.riskyContent,
        ),
    )
    return success_payload(data, request=request)


@router.get(
    "/task-grants",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingTaskGrantListData],
)
async def list_task_grants(
    request: Request, service: StandingRuleService = Depends(get_standing_rule_service)
):
    data = await _acall(service.list_task_grants)
    return success_payload(data, request=request)


@router.post(
    "/task-grants/{grant_id}/revoke",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[StandingTaskGrantRevokeData],
)
async def revoke_task_grant(
    grant_id: int,
    request: Request,
    service: StandingRuleService = Depends(get_standing_rule_service),
):
    grant, cancelled = _call(service.revoke_task_grant, grant_id)
    return success_payload({"grant": grant, "cancelled_schedule_ids": cancelled}, request=request)
