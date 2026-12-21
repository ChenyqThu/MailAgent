"""`POST /api/matters/{matter_id}/item-closures` 的请求和返回（阶段 6 契约 3.5）。"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

from src.api.schemas.matters import MutationEnvelope, StrictModel
from src.matters.closure import CLOSE_ITEMS_PER_CARD


class MatterItemClosureRef(StrictModel):
    """确认关闭卡上的一条：行动项和提议时它最新的那次派发。"""

    item_id: int = Field(ge=1)
    dispatch_id: int = Field(ge=1)


class MatterItemClosuresRequest(StrictModel):
    """`mutation.idempotency_key` 不参与幂等：重放按行动项和派发的编号判。"""

    decision: Literal["close", "decline"]
    items: list[MatterItemClosureRef] = Field(min_length=1, max_length=CLOSE_ITEMS_PER_CARD)
    mutation: MutationEnvelope


class MatterItemClosureSkippedDto(BaseModel):
    """没处理的一条：已经不符合提议条件，或关闭时这条行动项刚被别处改过。"""

    item_id: int
    code: Literal["not_candidate", "conflict"]


class MatterItemClosuresData(BaseModel):
    closed: list[int]
    declined: list[int]
    skipped: list[MatterItemClosureSkippedDto]
    version: Optional[int]
