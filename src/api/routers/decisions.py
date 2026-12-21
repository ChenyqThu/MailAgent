"""决策读模型 —— ``GET /api/decisions``（契约 docs/plans/matters-assistant/decision-read-model-contract.md）。

把五类待办（待审提案、事项提醒、行动项派发的提问、工具审批、助手建议）按统一形状一次返回。
只读：不写库、不发事件、不入队任务；作答仍走各自现有的接口，校验一条不变。

鉴权 ``verify_cf_access``，与 ``/api/today``、``/api/matters`` 同一口径。
"""

from __future__ import annotations

import asyncio
import time
from typing import TYPE_CHECKING, Optional

from fastapi import APIRouter, Depends, Query, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.schemas import SuccessEnvelope
from src.api.schemas.decisions import DecisionListData
from src.chat.db import resolve_ai_chat_db_path
from src.decisions.read_model import DECISION_BUCKETS, DECISION_KINDS, build_decisions

if TYPE_CHECKING:  # pragma: no cover
    from src.config import Config

router = APIRouter(prefix="/api", tags=["decisions"])


@router.get(
    "/decisions",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[DecisionListData],
    response_model_exclude_unset=True,
)
async def list_decisions(
    request: Request,
    cfg: "Config" = Depends(get_settings),
    kind: Optional[str] = Query(
        None, description="逗号分隔的 review / reminder / answer / approve / start / close"
    ),
    bucket: Optional[str] = Query(None, description="waiting / expired"),
    matter: Optional[str] = Query(None, description="事项公开编号 MAT-xxxx"),
    limit: int = Query(200, ge=1, le=500),
):
    kinds = {value.strip() for value in (kind or "").split(",") if value.strip()}
    unknown = sorted(kinds - set(DECISION_KINDS))
    if unknown:
        raise APIError("E_INVALID_ARG", f"unknown kind: {','.join(unknown)}", source="sqlite")
    if bucket is not None and bucket not in DECISION_BUCKETS:
        raise APIError("E_INVALID_ARG", f"unknown bucket: {bucket}", source="sqlite")

    # 聚合与 Gateway 探测都是阻塞调用，必须挪到线程池：Gateway 处理探测时会回调本后端生成
    # 预览，留在事件循环上会让那个回调排不上队，每次探测都等到超时。
    data = await asyncio.to_thread(
        build_decisions,
        sync_db_path=str(cfg.sync_store_db_path),
        chat_db_path=resolve_ai_chat_db_path(),
        custom_agents_enabled=bool(cfg.custom_agents_enabled),
        now_ms=int(time.time() * 1000),
        kinds=frozenset(kinds) or None,
        bucket=bucket,
        matter=matter,
        limit=limit,
    )
    return success_payload(data, request=request, meta_extra={"limit": limit})
