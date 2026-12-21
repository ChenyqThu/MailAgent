"""classify 的费用回填和 Gateway 腿的工具选择（stage-2 契约 7.2、8.3）。"""

from __future__ import annotations

import json
from typing import Any, Dict, List

import httpx
import pytest

from src.llm_agent import provider_routing
from src.llm_agent.client import LLMCallError, LLMClient, LLMResult
from src.llm_agent.model_cost import estimate_cost_usd

TOOL = "pick_category"


def _schema() -> Dict[str, Any]:
    return {
        "name": TOOL,
        "description": "Pick a category",
        "input_schema": {
            "type": "object",
            "properties": {"category": {"type": "string"}},
            "required": ["category"],
        },
    }


def _ok_body(model: str, **extra: Any) -> Dict[str, Any]:
    body = {
        "ok": True,
        "model": model,
        "text": "",
        "toolCalls": [{"toolCallId": "t1", "toolName": TOOL, "input": {"category": "work"}}],
        "finishReason": "tool-calls",
        "usage": {"inputTokens": 100, "outputTokens": 20, "cacheReadTokens": 0, "cacheWriteTokens": 0},
        "latencyMs": 4,
    }
    body.update(extra)
    return body


async def _classify_via_gateway(monkeypatch, handler, model: str, **kwargs: Any) -> LLMResult:
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", "tok-test")
    monkeypatch.setattr(provider_routing, "registry_enabled", lambda: False)
    client = LLMClient()
    client._gateway_http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        return await client.classify(
            system_blocks=[{"text": "sys"}],
            user_content="hi",
            tool_schema=_schema(),
            tool_name=TOOL,
            model_chain=[model],
            **kwargs,
        )
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_gateway_leg_fills_cost_from_cost_usd(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_ok_body("claude-sonnet-5-5", costUsd=0.0123))

    res = await _classify_via_gateway(monkeypatch, handler, "claude-sonnet-5-5")
    assert res.cost_usd == 0.0123
    assert res.cost_source == "gateway"


@pytest.mark.asyncio
@pytest.mark.parametrize("cost", [None, "0.5", True, -1, "missing"])
async def test_gateway_leg_without_usable_cost_leaves_it_empty(monkeypatch, cost):
    def handler(request: httpx.Request) -> httpx.Response:
        body = _ok_body("claude-sonnet-5-5")
        if cost != "missing":
            body["costUsd"] = cost
        return httpx.Response(200, json=body)

    res = await _classify_via_gateway(monkeypatch, handler, "claude-sonnet-5-5")
    assert res.cost_usd is None
    assert res.cost_source is None


@pytest.mark.asyncio
@pytest.mark.parametrize("model", ["claude-opus-5-6", "claude-opus-4-8", "gpt-5"])
async def test_gateway_leg_sends_auto_tool_choice(monkeypatch, model):
    seen: List[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode("utf-8"))["toolChoice"])
        return httpx.Response(200, json=_ok_body(model))

    res = await _classify_via_gateway(monkeypatch, handler, model)
    assert seen == ["auto"]
    assert res.tool_input == {"category": "work"}


@pytest.mark.asyncio
async def test_gateway_tool_loop_tells_model_to_submit_on_last_round(monkeypatch):
    """各轮都发 auto；最后一轮之前在用户消息里明说直接提交。"""
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", "tok")
    monkeypatch.setattr(provider_routing, "registry_enabled", lambda: False)
    model = "claude-opus-5-6"
    seen: List[Dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode("utf-8")))
        if len(seen) == 1:
            lookup = [{"toolCallId": "c1", "toolName": "lookup", "input": {}}]
            return httpx.Response(200, json=_ok_body(model, toolCalls=lookup))
        return httpx.Response(200, json=_ok_body(model))

    client = LLMClient()
    client._gateway_http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        res = await client.run_tool_loop(
            system_blocks=[{"type": "text", "text": "sys"}],
            user_content="hi",
            tools=[{"name": "lookup", "description": "", "input_schema": {"type": "object"}}],
            tool_handlers={"lookup": lambda _inp: "found"},
            final_tool=TOOL,
            model_chain=[model],
            max_iter=2,
        )
    finally:
        await client.close()
    assert [b["toolChoice"] for b in seen] == ["auto", "auto"]
    last = seen[1]["messages"][-1]
    assert last["role"] == "user" and TOOL in last["content"]
    assert res.final_input == {"category": "work"}


@pytest.mark.asyncio
async def test_gateway_auto_without_tool_call_takes_existing_error_path(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        body = _ok_body("claude-opus-5-5", toolCalls=[], text="I think it's work.", finishReason="stop")
        return httpx.Response(200, json=body)

    with pytest.raises(LLMCallError, match="gateway did not return tool_use"):
        await _classify_via_gateway(monkeypatch, handler, "claude-opus-5-5")


def _direct_client(monkeypatch, model: str) -> LLMClient:
    monkeypatch.delenv("MAILAGENT_LOCAL_API_TOKEN", raising=False)
    monkeypatch.setattr(provider_routing, "registry_enabled", lambda: False)
    client = LLMClient()

    async def fake_anthropic(**kwargs: Any) -> LLMResult:
        return LLMResult(
            tool_input={"category": "direct"},
            input_tokens=1200,
            output_tokens=300,
            cache_creation_input_tokens=0,
            cache_read_input_tokens=0,
            model=model,
            latency_ms=7,
        )

    monkeypatch.setattr(client, "_classify_anthropic", fake_anthropic)
    return client


async def _classify_direct(client: LLMClient, model: str, **kwargs: Any) -> LLMResult:
    try:
        return await client.classify(
            system_blocks=[{"text": "sys"}],
            user_content="hi",
            tool_schema=_schema(),
            tool_name=TOOL,
            model_chain=[model],
            **kwargs,
        )
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_direct_leg_backfills_recorded_catalog_cost(monkeypatch):
    from src.agent_config.llm_providers import get_llm_provider_store

    model = "claude-sonnet-4-6"
    res = await _classify_direct(_direct_client(monkeypatch, model), model, usage_surface="assistant_triage")
    expected = estimate_cost_usd(model, input_tokens=1200, output_tokens=300)
    assert expected is not None and expected > 0
    assert res.cost_usd == pytest.approx(expected)
    assert res.cost_source == "catalog"
    with get_llm_provider_store()._connection() as conn:
        rows = conn.execute("SELECT surface, cost_usd FROM py_llm_usage_log").fetchall()
    assert [(r["surface"], r["cost_usd"]) for r in rows] == [("assistant_triage", pytest.approx(expected))]


@pytest.mark.asyncio
async def test_direct_leg_unpriced_model_leaves_cost_empty(monkeypatch):
    model = "claude-fictional-9"
    res = await _classify_direct(_direct_client(monkeypatch, model), model, usage_surface="assistant_triage")
    assert res.cost_usd is None
    assert res.cost_source is None


@pytest.mark.asyncio
async def test_direct_leg_without_usage_surface_unchanged(monkeypatch):
    from src.agent_config.llm_providers import get_llm_provider_store

    model = "claude-sonnet-4-6"
    res = await _classify_direct(_direct_client(monkeypatch, model), model)
    assert res.tool_input == {"category": "direct"}
    assert res.cost_usd is None
    assert res.cost_source is None
    with get_llm_provider_store()._connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM py_llm_usage_log").fetchone()[0] == 0


def test_llm_result_new_fields_default_to_none():
    r = LLMResult({}, 1, 2, 0, 0, "m", 3)
    assert r.cost_usd is None and r.cost_source is None
