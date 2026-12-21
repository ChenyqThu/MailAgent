"""判定接口两端的形状一致（阶段 4 契约 5.3）。

Gateway 的请求和回答类型写在 ``frontend/src/ai-gateway/python/domainTypes.ts``，后端的模型写在
``src/api/schemas/standing_rules.py``，两个包各自对着桩开发。字段对不上时后端回 422 或 Gateway
判成形状不对，结果是映射的工具每次都出卡——不会放行，但规则也不再起作用。
"""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import pytest

from src.api.schemas.standing_rules import (
    StandingRuleEvaluateFacts,
    StandingRuleEvaluateRequest,
    StandingRuleVerdictData,
    StandingTaskGrantCreatedData,
    StandingTaskGrantCreateRequest,
)
from src.mail.sync_store import SyncStore
from src.standing_rules.service import StandingRuleService

ROOT = Path(__file__).resolve().parents[2]
DOMAIN_TYPES = ROOT / "frontend" / "src" / "ai-gateway" / "python" / "domainTypes.ts"


def _interface_fields(name: str) -> set[str]:
    source = DOMAIN_TYPES.read_text(encoding="utf-8")
    start = source.index(f"export interface {name} {{")
    body = source[start : source.index("\n}\n", start)]
    # 只取接口第一层的字段（两格缩进），嵌套对象里的字段单独比。
    fields = set(re.findall(r"^  ([A-Za-z]+)\??:", body, re.MULTILINE))
    assert fields, f"{name}: 没有抽到字段，抽取器需更新"
    return fields


def test_evaluate_request_fields_match_the_gateway_type():
    assert _interface_fields("DomainStandingRuleEvaluateRequest") == set(
        StandingRuleEvaluateRequest.model_fields
    )


def test_evaluate_facts_fields_match_the_gateway_type():
    source = DOMAIN_TYPES.read_text(encoding="utf-8")
    start = source.index("export interface DomainStandingRuleEvaluateRequest {")
    facts = source[source.index("  facts: {", start) : source.index("  }\n", start)]
    fields = set(re.findall(r"^    ([A-Za-z]+): boolean", facts, re.MULTILINE))
    assert fields == set(StandingRuleEvaluateFacts.model_fields)


def test_verdict_fields_match_the_gateway_type():
    assert _interface_fields("DomainStandingRuleVerdict") == set(
        StandingRuleVerdictData.model_fields
    )


def test_task_grant_request_and_reply_fields_match_the_gateway_types():
    """建授权的请求模型不收多余的键：Gateway 多带或少带一个字段，授权就建不出来。"""
    assert _interface_fields("DomainTaskGrantCreateRequest") == set(
        StandingTaskGrantCreateRequest.model_fields
    )
    assert _interface_fields("DomainTaskGrantCreated") == set(
        StandingTaskGrantCreatedData.model_fields
    )


def test_read_connection_refuses_writes(tmp_path):
    """判定的只读阶段用的连接写不了库：零规则时不可能顺手落下任何东西。"""
    db_path = tmp_path / "sync.db"
    SyncStore(str(db_path))
    service = StandingRuleService(str(db_path))
    with service._read() as conn:  # noqa: SLF001 — 钉住连接本身的只读属性
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("DELETE FROM standing_rule")
