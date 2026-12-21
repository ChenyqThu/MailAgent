"""LLM gateway client with multi-model fallback (Anthropic + OpenAI proto).

`LLMClient` routes per model:
  - claude-* → Anthropic Messages streaming (`/v1/messages`) + native tool_use
  - gpt-* / gemini-* / codex-* → OpenAI Chat Completions
    (`/v1/chat/completions`, stream-only on CRS) + tool_calls

`classify()` walks the model chain `[cfg.llm_model, *cfg.llm_fallback_models]`
in order, returning the first success. An LLMCallError on one model triggers
a fallback to the next; the last model's error is re-raised when all fail.

Notes:
  - Cache_control breakpoints are emitted (Anthropic-only). OpenAI legs flatten
    system blocks to plain text and ignore cache_control naturally.
  - The OpenAI leg returns 0 for cache token counters (no cache there).
  - task 07-12 P2：flag `MAILAGENT_LLM_PROVIDER_REGISTRY` on 时模型引用支持
    providerRef（`providerId:modelId`），经 `provider_routing.resolve_route` 按
    provider 行 protocol 路由 + per-provider base/key；off（默认）/ provider 查不到
    （fail-open）→ 上述前缀路由 + 全局 env 配置，字节级不变。
"""

from __future__ import annotations

import inspect
import json as _json
import math
import os
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple, Union

import httpx
from anthropic import AsyncAnthropic
from loguru import logger

from src.agent_config.llm_providers import (
    best_effort_append_probe_log,
    best_effort_append_py_usage,
    get_llm_provider_store,
)
from src.config import config as cfg
from src.llm_agent import provider_routing
from src.llm_agent.model_cost import estimate_cost_usd
from src.llm_agent.privacy_mask import PrivacyMaskError, PythonMaskVault


# CRS/Cloudflare is picky about user agents; mirror the browser-like UA used by
# other working CRS scripts instead of a custom bot-looking token.
_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "Chrome/146.0.0.0 Safari/537.36"
)

# Models matching these prefixes go via the OpenAI Chat Completions endpoint
# on CRS (it routes non-Anthropic providers through /v1/chat/completions).
_OPENAI_PROTO_PREFIXES = ("gpt-", "gemini-", "codex-")


def _leg_for(model: str, route: Optional[provider_routing.ProviderRoute]) -> str:
    """决定一次调用走哪条协议腿：'anthropic' | 'openai' | 'unsupported'（google）。

    route=None（flag off / provider 查不到 fail-open）→ legacy 前缀路由（现状字节级）。
    default provider（seed 自 env 的 CRS 双协议网关）保留前缀路由 —— 等价性验收
    （prd §10.2）：legacy fallback 链里的 gpt-* 在 flag on 后仍走 /v1/chat/completions，
    否则 seed 行 protocol='anthropic' 会把它错送 /v1/messages。非 default 行严格按 protocol。
    """
    if route is None:
        return "openai" if _is_openai_proto(model) else "anthropic"
    if route.protocol == "google":
        return "unsupported"  # v1 不支持 google 协议腿（prd §4.3）——调用方 warning + 跳过
    if route.is_default and route.protocol == "anthropic":
        return "openai" if _is_openai_proto(route.model_id) else "anthropic"
    return "openai" if route.protocol in provider_routing.OPENAI_FAMILY_PROTOCOLS else "anthropic"


@dataclass
class LLMResult:
    tool_input: Dict[str, Any]
    input_tokens: int
    output_tokens: int
    cache_creation_input_tokens: int
    cache_read_input_tokens: int
    model: str
    latency_ms: int
    # 这次调用的美元费用：Gateway 腿取回包的 costUsd（'gateway'），直连腿取 Python 价格表
    # 算出的数（'catalog'）；算不出为 None。主动层按它记预算（stage-2 契约 7.2）。
    cost_usd: Optional[float] = None
    cost_source: Optional[str] = None


# 工具 handler：收 tool input dict → 返字符串结果（同步或异步）。loop 把返回值原样
# 回灌成 tool_result。handler 内部自处理错误（返 "error: ..." 字符串，不要抛）。
ToolHandler = Callable[[Dict[str, Any]], Union[str, Awaitable[str]]]


@dataclass
class ToolLoopResult:
    """run_tool_loop 的产物：final_tool 的 input + token/轮次统计 + 调用轨迹。"""

    final_input: Dict[str, Any]
    iterations: int
    input_tokens: int
    output_tokens: int
    cache_read_input_tokens: int
    model: str
    latency_ms: int
    tool_calls: List[Dict[str, Any]] = field(default_factory=list)  # 审计：[{name,input,output_preview,ms}]
    cache_creation_input_tokens: int = 0


class _GatewayUnavailable(RuntimeError):
    """Sentinel raised when loopback ai-gateway cannot be reached (triggers fail-open fallback)."""


class LLMCallError(RuntimeError):
    """Raised on network/parse/validation failures; caller converts to retry."""


class PrivacyMaskLLMError(LLMCallError):
    """Fail-Closed privacy mask failure (never falls back to another unprotected model)."""


class LLMNoToolCallError(LLMCallError):
    """模型只回了文字、没有调用工具。

    请求统一发 ``tool_choice=auto``（Opus / Sonnet 5.5 起、Fable 5.1 起拒收强制指名），
    由提示词要求调用工具，所以这种情况可能出现；classify 先用原模型重试一次再换模型。
    """


class LLMSchemaDriftError(LLMCallError):
    """tool_use 的参数缺 required 字段 —— 模型 tool-call 格式漂移。

    实测形态（2026-06 起在 Anthropic 腿低频出现，opus-4-8 约 1.4% / sonnet-5 约
    0.9%，OpenAI 腿零发生）：模型写完第一个参数的值后不闭合 JSON，改用 XML 语法把
    剩余参数塞进同一个字符串里，SDK 拿到的是**合法但只有一个 key** 的 dict，例如
    ``{"ai_summary": "正文…</ai_summary>\\n<category>产品管理</category>\\n</invoke>"}``。
    模型不是理解错了而是采样时滑了一下，所以 classify 对它先原模型重试一次再换模型。
    """


def _missing_required(
    tool_input: Dict[str, Any], tool_schema: Dict[str, Any]
) -> List[str]:
    """Return required keys absent from `tool_input` (schema order preserved)."""
    required = (tool_schema.get("input_schema") or {}).get("required") or []
    return [k for k in required if k not in tool_input]


def _decode_stringified_fields(
    tool_input: Dict[str, Any], tool_schema: Dict[str, Any]
) -> Dict[str, Any]:
    """schema 声明为 array / object 的字段收到 JSON 字符串时解析回原结构。

    ``tool_choice=auto`` 下模型会偶发把嵌套参数写成 JSON 字符串；消费方按类型过滤，
    不解析就等于整段内容被静默丢掉。解析不出对应类型时保留原值。
    """
    props = (tool_schema.get("input_schema") or {}).get("properties") or {}
    decoded = dict(tool_input)
    for key, value in tool_input.items():
        if not isinstance(value, str):
            continue
        declared = (props.get(key) or {}).get("type")
        types = declared if isinstance(declared, list) else [declared]
        if "string" in types:
            continue
        expected = tuple(
            t for name, t in (("array", list), ("object", dict)) if name in types
        )
        if not expected:
            continue
        try:
            parsed = _json.loads(value)
        except ValueError:
            continue
        if isinstance(parsed, expected):
            decoded[key] = parsed
    return decoded


def _tool_by_name(tools: List[Dict[str, Any]], name: str) -> Dict[str, Any]:
    return next((t for t in tools if t.get("name") == name), {})


def _is_openai_proto(model: str) -> bool:
    return model.lower().startswith(_OPENAI_PROTO_PREFIXES)


def _route_or_raise(model: str) -> Optional[provider_routing.ProviderRoute]:
    """resolve_route + MEDIUM-4 语义翻译：显式 providerRef 路由失败（provider 缺失/禁用）
    → 可读 LLMCallError（调用方只捕它），让 fallback 链明确跳下一个模型 + warning。
    None 仍表示 fail-open（flag off / 快照不可读 / 无冒号 legacy id）→ legacy 前缀路由。"""
    try:
        return provider_routing.resolve_route(model)
    except provider_routing.ProviderRouteError as e:
        raise LLMCallError(str(e)) from e


def _redact_upstream(text: str, route: Optional[provider_routing.ProviderRoute]) -> str:
    """上游错误正文脱敏（review HIGH-3）：当前腿的 api_key + 自定义 header 值 → ``***``。
    legacy 腿（route=None）只有全局 key。调用方先脱敏**再**截断（反了会漏 key 前缀）。"""
    if route is not None:
        return provider_routing.redact_secrets(
            text, api_key=route.api_key, headers=route.headers
        )
    return provider_routing.redact_secrets(text, api_key=cfg.llm_api_key or "")


def _resolve_model_chain(override: Optional[List[str]] = None) -> List[str]:
    """Return [primary, *fallbacks] from config (or `override`), de-duplicated."""
    if override is not None:
        chain = [m for m in override if m]
    else:
        chain = [cfg.llm_model] if cfg.llm_model else []
        raw = (cfg.llm_fallback_models or "").strip()
        if raw:
            for m in raw.split(","):
                m = m.strip()
                if m:
                    chain.append(m)
    seen = set()
    deduped: List[str] = []
    for m in chain:
        if m not in seen:
            seen.add(m)
            deduped.append(m)
    return deduped


def _flatten_system_to_text(blocks: List[Dict[str, Any]]) -> str:
    """OpenAI chat doesn't accept multi-block system or cache_control; concat text."""
    parts: List[str] = []
    for b in blocks:
        if not isinstance(b, dict):
            continue
        t = b.get("text")
        if t:
            parts.append(t)
    return "\n\n".join(parts)


def _to_openai_tool(schema: Dict[str, Any]) -> Dict[str, Any]:
    """Convert Anthropic tool schema → OpenAI function tool schema."""
    return {
        "type": "function",
        "function": {
            "name": schema.get("name", ""),
            "description": schema.get("description", ""),
            "parameters": schema.get("input_schema") or {"type": "object", "properties": {}},
        },
    }


def _parse_openai_tool_args(raw: str, *, model: str, tool: str) -> Dict[str, Any]:
    """OpenAI tool_call 的 arguments（JSON 串）→ dict；坏 JSON / 非 object → LLMCallError。"""
    try:
        parsed = _json.loads(raw or "{}")
    except _json.JSONDecodeError as e:
        raise LLMCallError(
            f"OpenAI tool args not valid JSON (model={model}, tool={tool}): {e!r}; "
            f"raw={raw[:200]!r}"
        ) from e
    if not isinstance(parsed, dict):
        raise LLMCallError(
            f"OpenAI tool args not an object (model={model}, tool={tool}): {parsed!r}"
        )
    return parsed


def _last_round_notice(final_tool: str) -> str:
    return f"这是最后一轮，请根据已有信息直接调用 {final_tool} 提交结果，不要再调用其他工具。"


def _serialize_assistant_content(content: Any) -> List[Dict[str, Any]]:
    """Anthropic 返回的 assistant content blocks → 可回灌 messages 的 dict 列表。

    多轮 loop 把上一轮 assistant turn（含 tool_use）加回 messages，必须转成 dict
    （SDK 对象不能直接当 messages content）。只保留 text / tool_use 两类。
    """
    out: List[Dict[str, Any]] = []
    for b in content or []:
        bt = getattr(b, "type", None)
        if bt == "text":
            out.append({"type": "text", "text": getattr(b, "text", "") or ""})
        elif bt == "tool_use":
            out.append(
                {
                    "type": "tool_use",
                    "id": getattr(b, "id", ""),
                    "name": getattr(b, "name", ""),
                    "input": dict(getattr(b, "input", {}) or {}),
                }
            )
    return out


class LLMClient:
    """LLM client with per-model protocol routing + automatic fallback chain."""

    def __init__(self):
        self._client: Optional[AsyncAnthropic] = None
        self._http: Optional[httpx.AsyncClient] = None
        # flag on（provider registry）：per-provider 客户端缓存 {provider_id: (sig, client)}。
        # sig = (base,key,headers) 配置签名 —— 30s TTL 热读到新行值（key 轮换等）时签名失配
        # 即重建；旧实例进 _retired，由 close() 统一关（同步路径不能 await close）。
        self._anthropic_by_provider: Dict[str, Any] = {}
        self._http_by_provider: Dict[str, Any] = {}
        self._gateway_http: Optional[httpx.AsyncClient] = None
        self._retired: List[Any] = []

    def _lazy(self) -> AsyncAnthropic:
        if self._client is None:
            if not cfg.llm_api_key:
                raise LLMCallError("LLM_API_KEY is empty; cannot call LLM")
            self._client = AsyncAnthropic(
                api_key=cfg.llm_api_key,
                base_url=cfg.llm_api_base,
                timeout=float(cfg.llm_timeout_sec),
                default_headers={
                    "User-Agent": _UA,
                },
            )
        return self._client

    def _lazy_http(self) -> httpx.AsyncClient:
        if self._http is None:
            if not cfg.llm_api_key:
                raise LLMCallError("LLM_API_KEY is empty; cannot call LLM")
            base = (cfg.llm_api_base or "").rstrip("/")
            self._http = httpx.AsyncClient(
                base_url=base,
                timeout=float(cfg.llm_timeout_sec),
                headers={
                    "Authorization": f"Bearer {cfg.llm_api_key}",
                    "User-Agent": _UA,
                    "Accept": "text/event-stream",
                },
            )
        return self._http

    # ---- per-provider clients（flag on 路径；provider_routing 决议后按行构造）--------

    @staticmethod
    def _route_sig(route: provider_routing.ProviderRoute) -> tuple:
        """行配置签名：失配（TTL 热读到 key 轮换 / base 改动）即重建客户端。"""
        return (route.base_url, route.api_key, tuple(sorted(route.headers.items())))

    def _anthropic_for(self, route: provider_routing.ProviderRoute) -> AsyncAnthropic:
        """per-provider AsyncAnthropic（懒建；base 行值原样，SDK 自动加 /v1/messages）。"""
        sig = self._route_sig(route)
        cached = self._anthropic_by_provider.get(route.provider_id)
        if cached is not None and cached[0] == sig:
            return cached[1]
        if not route.api_key:
            # 行无 key = 未配置 或 Fernet 解密失败（store 解密失败按 absent 投影）。
            raise LLMCallError(
                f"provider '{route.provider_id}' has no API key "
                "(not configured, or it failed to decrypt); cannot call LLM"
            )
        inst = AsyncAnthropic(
            api_key=route.api_key,
            base_url=provider_routing.normalize_anthropic_base(route.base_url),
            timeout=float(cfg.llm_timeout_sec),
            default_headers={
                "User-Agent": _UA,
                **route.headers,
                # anthropic 腿不按请求区分会话：同一客户端实例（按 provider 缓存）共用一个 ID。
                **provider_routing.opencode_session_headers(
                    route.base_url, str(uuid.uuid4()), route.headers
                ),
            },
        )
        self._anthropic_by_provider[route.provider_id] = (sig, inst)
        if cached is not None:
            self._retired.append(cached[1])
        return inst

    def _http_for(self, route: provider_routing.ProviderRoute) -> httpx.AsyncClient:
        """per-provider httpx（openai 腿；base 已归一含 /vN，POST 路径恒 /chat/completions）。

        key 允许为空（本地 openai-compatible 服务无鉴权）→ 不发 Authorization。
        """
        sig = self._route_sig(route)
        cached = self._http_by_provider.get(route.provider_id)
        if cached is not None and cached[0] == sig:
            return cached[1]
        base = provider_routing.openai_base_for(route)
        if not base:
            raise LLMCallError(
                f"provider '{route.provider_id}' ({route.protocol}) has no base_url configured"
            )
        headers = {"User-Agent": _UA, "Accept": "text/event-stream", **route.headers}
        if route.api_key:
            headers["Authorization"] = f"Bearer {route.api_key}"
        inst = httpx.AsyncClient(
            base_url=base, timeout=float(cfg.llm_timeout_sec), headers=headers
        )
        self._http_by_provider[route.provider_id] = (sig, inst)
        if cached is not None:
            self._retired.append(cached[1])
        return inst

    @staticmethod
    def _gateway_loopback_endpoint() -> Optional[Tuple[str, str]]:
        """Return (base_url, local_token) when loopback gateway routing is enabled and armed."""
        if not getattr(cfg, "mailagent_ai_gateway_loopback", True):
            return None
        token = (os.environ.get("MAILAGENT_LOCAL_API_TOKEN") or "").strip()
        if not token:
            return None
        port_raw = (os.environ.get("MAILAGENT_AI_GATEWAY_PORT") or "").strip() or "8300"
        return (f"http://127.0.0.1:{port_raw}", token)

    def _get_gateway_http(self) -> httpx.AsyncClient:
        if self._gateway_http is None:
            self._gateway_http = httpx.AsyncClient(timeout=float(cfg.llm_timeout_sec))
        return self._gateway_http

    @staticmethod
    def _convert_system_blocks(blocks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for b in blocks or []:
            if not isinstance(b, dict):
                continue
            text = b.get("text")
            if isinstance(text, str) and text:
                out.append({"text": text, "cacheControl": bool(b.get("cache_control"))})
        return out

    @staticmethod
    def _parse_gateway_usage(usage: Any) -> Tuple[int, int, int, int]:
        """Convert AI SDK total inputTokens -> Python uncached-only convention."""
        u = usage if isinstance(usage, dict) else {}
        total_in = int(u.get("inputTokens") or 0)
        out_tok = int(u.get("outputTokens") or 0)
        cache_read = int(u.get("cacheReadTokens") or 0)
        cache_write = int(u.get("cacheWriteTokens") or 0)
        no_cache = u.get("noCacheTokens")
        if isinstance(no_cache, (int, float)) and not isinstance(no_cache, bool) and no_cache >= 0:
            uncached_in = int(no_cache)
        else:
            uncached_in = max(0, total_in - cache_read - cache_write)
        return uncached_in, out_tok, cache_read, cache_write

    async def _post_gateway_complete(
        self, base_url: str, token: str, payload: Dict[str, Any]
    ) -> Dict[str, Any]:
        http = self._get_gateway_http()
        try:
            resp = await http.post(
                f"{base_url}/api/ai/internal/complete",
                json=payload,
                headers={
                    "X-MailAgent-Local-Token": token,
                    "Content-Type": "application/json",
                },
            )
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.NetworkError) as exc:
            raise _GatewayUnavailable(str(exc)) from exc
        except httpx.HTTPError as exc:
            raise LLMCallError(f"gateway HTTP error: {exc!r}") from exc

        try:
            data = resp.json()
        except ValueError as exc:
            raise LLMCallError(
                f"gateway returned non-JSON HTTP {resp.status_code}"
            ) from exc

        if resp.status_code >= 400 or not data.get("ok"):
            err = data.get("error") if isinstance(data, dict) else {}
            code = err.get("code", "E_UPSTREAM") if isinstance(err, dict) else "E_UPSTREAM"
            msg = err.get("message", f"HTTP {resp.status_code}") if isinstance(err, dict) else f"HTTP {resp.status_code}"
            raise LLMCallError(f"gateway {code} (HTTP {resp.status_code}): {msg}")
        return data

    async def _classify_via_gateway(
        self,
        *,
        base_url: str,
        token: str,
        model: str,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tool_schema: Dict[str, Any],
        tool_name: str,
        usage_surface: Optional[str] = None,
    ) -> LLMResult:
        payload: Dict[str, Any] = {
            "model": model,
            "systemBlocks": self._convert_system_blocks(system_blocks),
            "messages": [{"role": "user", "content": user_content}],
            "tools": [
                {
                    "name": tool_schema.get("name", tool_name),
                    "description": tool_schema.get("description", ""),
                    "inputSchema": tool_schema.get("input_schema") or {"type": "object", "properties": {}},
                }
            ],
            "toolChoice": "auto",
            "maxTokens": int(cfg.llm_max_tokens),
            "surface": usage_surface or "py_loopback",
            "recordUsage": bool(usage_surface),
        }
        data = await self._post_gateway_complete(base_url, token, payload)
        calls = data.get("toolCalls") or []
        chosen = next((c for c in calls if isinstance(c, dict) and c.get("toolName") == tool_name), None)
        if chosen is None and calls and isinstance(calls[0], dict):
            chosen = calls[0]
        if chosen is None:
            raise LLMNoToolCallError(f"gateway did not return tool_use (model={model})")
        if chosen.get("toolName") != tool_name:
            raise LLMCallError(
                f"gateway expected tool {tool_name!r} but got {chosen.get('toolName')!r} (model={model})"
            )
        tool_input = chosen.get("input")
        if not isinstance(tool_input, dict):
            raise LLMCallError(f"gateway tool input is not an object (model={model})")
        uncached_in, out_tok, cache_read, cache_write = self._parse_gateway_usage(data.get("usage"))
        cost = data.get("costUsd")
        cost_usd = (
            float(cost)
            if isinstance(cost, (int, float)) and not isinstance(cost, bool) and math.isfinite(cost) and cost >= 0
            else None
        )
        return LLMResult(
            tool_input=tool_input,
            input_tokens=uncached_in,
            output_tokens=out_tok,
            cache_creation_input_tokens=cache_write,
            cache_read_input_tokens=cache_read,
            model=str(data.get("model") or model),
            latency_ms=int(data.get("latencyMs") or 0),
            cost_usd=cost_usd,
            cost_source="gateway" if cost_usd is not None else None,
        )

    async def _tool_loop_via_gateway(
        self,
        *,
        base_url: str,
        token: str,
        model: str,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tools: List[Dict[str, Any]],
        tool_handlers: Dict[str, ToolHandler],
        final_tool: str,
        max_iter: int,
        max_tokens: int,
        usage_surface: Optional[str] = None,
    ) -> ToolLoopResult:
        sys_converted = self._convert_system_blocks(system_blocks)
        tools_converted = [
            {
                "name": t.get("name", ""),
                "description": t.get("description", ""),
                "inputSchema": t.get("input_schema") or {"type": "object", "properties": {}},
            }
            for t in tools
        ]
        messages: List[Dict[str, Any]] = [{"role": "user", "content": user_content}]
        session_id = str(uuid.uuid4())
        total_in = total_out = total_cache_read = total_cache_write = 0
        tool_calls_audit: List[Dict[str, Any]] = []
        t0 = time.monotonic()

        for it in range(max_iter):
            payload: Dict[str, Any] = {
                "model": model,
                "systemBlocks": sys_converted,
                "messages": messages,
                "tools": tools_converted,
                "toolChoice": "auto",
                "maxTokens": max_tokens,
                "sessionId": session_id,
                "surface": usage_surface or "py_loopback",
                "recordUsage": bool(usage_surface),
            }
            try:
                data = await self._post_gateway_complete(base_url, token, payload)
            except _GatewayUnavailable:
                if it == 0:
                    raise
                raise LLMCallError(f"gateway became unavailable mid-loop (model={model}, iter={it})")

            u_in, u_out, c_read, c_write = self._parse_gateway_usage(data.get("usage"))
            total_in += u_in
            total_out += u_out
            total_cache_read += c_read
            total_cache_write += c_write

            calls = [c for c in (data.get("toolCalls") or []) if isinstance(c, dict)]
            final_call = next((c for c in calls if c.get("toolName") == final_tool), None)
            if final_call is not None:
                final_input = final_call.get("input")
                if not isinstance(final_input, dict):
                    final_input = {}
                return ToolLoopResult(
                    final_input=_decode_stringified_fields(
                        final_input, _tool_by_name(tools, final_tool)
                    ),
                    iterations=it + 1,
                    input_tokens=total_in,
                    output_tokens=total_out,
                    cache_read_input_tokens=total_cache_read,
                    model=str(data.get("model") or model),
                    latency_ms=int((time.monotonic() - t0) * 1000),
                    tool_calls=tool_calls_audit,
                    cache_creation_input_tokens=total_cache_write,
                )

            if not calls:
                messages.append({"role": "assistant", "content": str(data.get("text") or "")})
                messages.append(
                    {"role": "user", "content": f"请基于以上信息调用 {final_tool} 工具完成本次任务。"}
                )
                continue

            messages.append(
                {
                    "role": "assistant",
                    "content": str(data.get("text") or ""),
                    "toolCalls": [
                        {
                            "toolCallId": str(c.get("toolCallId") or f"tc_{it}_{idx}"),
                            "toolName": str(c.get("toolName") or ""),
                            "input": c.get("input") if isinstance(c.get("input"), dict) else {},
                        }
                        for idx, c in enumerate(calls)
                    ],
                }
            )
            results: List[Dict[str, Any]] = []
            for idx, c in enumerate(calls):
                name = str(c.get("toolName") or "")
                tinput = c.get("input") if isinstance(c.get("input"), dict) else {}
                tc_id = str(c.get("toolCallId") or f"tc_{it}_{idx}")
                handler = tool_handlers.get(name)
                ts = time.monotonic()
                if handler is None:
                    out = f"error: unknown tool {name!r}"
                else:
                    try:
                        res = handler(tinput)
                        out = await res if inspect.isawaitable(res) else res
                        out = out if isinstance(out, str) else _json.dumps(out, ensure_ascii=False)
                    except Exception as e:  # noqa: BLE001
                        out = f"error: {e!r}"
                tool_calls_audit.append(
                    {
                        "name": name,
                        "input": tinput,
                        "output_preview": out[:200],
                        "ms": int((time.monotonic() - ts) * 1000),
                    }
                )
                results.append({"toolCallId": tc_id, "toolName": name, "output": out})
            messages.append({"role": "tool", "results": results})
            if it == max_iter - 2:
                messages.append({"role": "user", "content": _last_round_notice(final_tool)})

        raise LLMCallError(
            f"tool loop exhausted {max_iter} iters without calling {final_tool!r} (model={model})"
        )

    @staticmethod
    def _record_direct_usage(
        *,
        usage_surface: Optional[str],
        model: str,
        protocol: Optional[str],
        input_tokens: int,
        output_tokens: int,
        cache_read_tokens: int,
        cache_write_tokens: int,
        latency_ms: int,
    ) -> Optional[float]:
        """记一行直连用量，并把算出的费用（算不出为 None）交回给调用方。"""
        if not usage_surface:
            return None
        cost_usd = estimate_cost_usd(
            model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cache_read_tokens=cache_read_tokens,
            cache_write_tokens=cache_write_tokens,
            protocol=protocol,
        )
        best_effort_append_py_usage(
            surface=usage_surface,
            model=model,
            protocol=protocol,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cache_read_tokens=cache_read_tokens,
            cache_write_tokens=cache_write_tokens,
            cost_usd=cost_usd,
            latency_ms=latency_ms,
            status="ok",
        )
        return cost_usd

    async def classify(
        self,
        *,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tool_schema: Dict[str, Any],
        tool_name: str,
        model_chain: Optional[List[str]] = None,
        usage_surface: Optional[str] = None,
    ) -> LLMResult:
        """Call LLM forcing tool_use; walk fallback chain on LLMCallError.

        `model_chain` defaults to [cfg.llm_model, *cfg.llm_fallback_models].

        每次调用回来都校验 required 字段齐全；缺字段（LLMSchemaDriftError）先**原模型
        重试一次**——漂移是随机滑移，重跑一次通常就正常，且换模型会连带换掉分类口径
        （不同模型对同一封邮件的 category / priority 判断不一致）。重试仍缺才走下面
        换模型的 fallback。
        """
        chain = _resolve_model_chain(model_chain)
        if not chain:
            raise LLMCallError("model chain is empty (LLM_MODEL unset?)")

        async def _call(model: str) -> LLMResult:
            endpoint = self._gateway_loopback_endpoint()
            if endpoint is not None:
                base_url, token = endpoint
                try:
                    result = await self._classify_via_gateway(
                        base_url=base_url,
                        token=token,
                        model=model,
                        system_blocks=system_blocks,
                        user_content=user_content,
                        tool_schema=tool_schema,
                        tool_name=tool_name,
                        usage_surface=usage_surface,
                    )
                    result.tool_input = _decode_stringified_fields(
                        result.tool_input, tool_schema
                    )
                    missing = _missing_required(result.tool_input, tool_schema)
                    if missing:
                        raise LLMSchemaDriftError(
                            f"tool args missing required {missing} (model={model}, "
                            f"tool={tool_name}); got_keys={sorted(result.tool_input)}"
                        )
                    return result
                except _GatewayUnavailable as exc:
                    logger.debug(
                        f"[llm] gateway loopback unavailable for {model}, falling back to direct SDK: {exc}"
                    )

            # flag off / fail-open → route=None → legacy 前缀路由（现状字节级）；
            # 显式 ref 路由失败 → LLMCallError → 调用方 except 走 fallback（MEDIUM-4）。
            route = _route_or_raise(model)
            leg = _leg_for(model, route)
            if leg == "unsupported":
                raise LLMCallError(
                    f"provider protocol 'google' is not supported on the Python leg "
                    f"(model={model}); skipping"
                )
            classify_leg = (
                self._classify_openai if leg == "openai" else self._classify_anthropic
            )
            eff_system = system_blocks
            eff_user = user_content
            vault: Optional[PythonMaskVault] = None
            if route is not None and route.privacy_mask_enabled:
                try:
                    vault = PythonMaskVault(route.privacy_mask_config)
                    eff_system = vault.mask_system_blocks(system_blocks)
                    eff_user = vault.mask_string(user_content)
                except PrivacyMaskError as exc:
                    raise PrivacyMaskLLMError(f"E_PRIVACY_MASK_FAILED: {exc}") from exc
                except Exception as exc:  # noqa: BLE001
                    raise PrivacyMaskLLMError(
                        f"E_PRIVACY_MASK_FAILED: outbound privacy masking failed: {exc}"
                    ) from exc
            result = await classify_leg(
                model=model,
                system_blocks=eff_system,
                user_content=eff_user,
                tool_schema=tool_schema,
                tool_name=tool_name,
                route=route,
            )
            result.tool_input = _decode_stringified_fields(result.tool_input, tool_schema)
            if vault is not None:
                if vault.hits:
                    try:
                        get_llm_provider_store().record_privacy_hits(vault.hits)
                    except Exception:  # noqa: BLE001
                        pass
                result.tool_input = vault.unmask_value(result.tool_input)
            result.cost_usd = self._record_direct_usage(
                usage_surface=usage_surface,
                model=result.model,
                protocol=route.protocol if route else None,
                input_tokens=result.input_tokens,
                output_tokens=result.output_tokens,
                cache_read_tokens=result.cache_read_input_tokens,
                cache_write_tokens=result.cache_creation_input_tokens,
                latency_ms=result.latency_ms,
            )
            if result.cost_usd is not None:
                result.cost_source = "catalog"
            missing = _missing_required(result.tool_input, tool_schema)
            if missing:
                raise LLMSchemaDriftError(
                    f"tool args missing required {missing} (model={model}, "
                    f"tool={tool_name}); got_keys={sorted(result.tool_input)}"
                )
            return result

        last_err: Optional[BaseException] = None
        for i, model in enumerate(chain):
            try:
                try:
                    return await _call(model)
                except (LLMNoToolCallError, LLMSchemaDriftError) as e:
                    logger.warning(f"[llm] unusable tool output on {model}, retrying once: {e}")
                    return await _call(model)
            except PrivacyMaskLLMError:
                raise
            except LLMCallError as e:
                last_err = e
                best_effort_append_probe_log(
                    kind="runtime_error",
                    ok=False,
                    model=model,
                    error_code="E_LLM_CALL",
                    message=str(e),
                )
                if i + 1 < len(chain):
                    nxt = chain[i + 1]
                    logger.warning(
                        f"[llm] model={model} failed, falling back to {nxt}: {e}"
                    )
                    continue
                logger.warning(f"[llm] model={model} failed (last in chain): {e}")
                raise
        # unreachable
        raise last_err or LLMCallError("model chain exhausted without result")

    # ---- Anthropic leg -----------------------------------------------------

    async def _stream_anthropic_message(
        self, *, client: Optional[AsyncAnthropic] = None, **kwargs: Any
    ) -> Any:
        """Call Anthropic Messages in streaming mode and return the final Message.

        CRS routes Sonnet more reliably through the streaming path; callers still
        consume a completed Message so the rest of the LLM pipeline stays
        unchanged. `client` 缺省用全局单例（legacy）；flag on 传 per-provider 实例。
        """
        client = client or self._lazy()
        async with client.messages.stream(**kwargs) as stream:
            async for _event in stream:
                pass
            return await stream.get_final_message()

    async def _classify_anthropic(
        self,
        *,
        model: str,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tool_schema: Dict[str, Any],
        tool_name: str,
        route: Optional[provider_routing.ProviderRoute] = None,
    ) -> LLMResult:
        t0 = time.monotonic()
        try:
            msg = await self._stream_anthropic_message(
                client=self._anthropic_for(route) if route else None,
                model=route.model_id if route else model,
                max_tokens=provider_routing.clamp_max_tokens(cfg.llm_max_tokens, route),
                system=system_blocks,
                tools=[tool_schema],
                tool_choice={"type": "auto"},
                messages=[{"role": "user", "content": user_content}],
            )
        except Exception as e:
            if route is not None and getattr(e, "status_code", None) == 429:
                provider_routing.mark_key_rate_limited(route.provider_id, route.api_key)
            raise LLMCallError(
                f"Anthropic call failed (model={model}): {_redact_upstream(repr(e), route)}"
            ) from e

        latency_ms = int((time.monotonic() - t0) * 1000)

        tool_use = None
        for block in msg.content:
            if getattr(block, "type", None) == "tool_use":
                tool_use = block
                break
        if tool_use is None:
            text_blocks = [
                b for b in msg.content if getattr(b, "type", None) == "text"
            ]
            preview = text_blocks[0].text if text_blocks else repr(msg.content)
            raise LLMNoToolCallError(
                f"LLM did not return tool_use (model={model}); "
                f"stop_reason={msg.stop_reason} preview={preview[:200]!r}"
            )
        if tool_use.name != tool_name:
            raise LLMCallError(
                f"Expected tool {tool_name!r} but got {tool_use.name!r} (model={model})"
            )

        usage = msg.usage
        return LLMResult(
            tool_input=dict(tool_use.input or {}),
            input_tokens=int(getattr(usage, "input_tokens", 0) or 0),
            output_tokens=int(getattr(usage, "output_tokens", 0) or 0),
            cache_creation_input_tokens=int(
                getattr(usage, "cache_creation_input_tokens", 0) or 0
            ),
            cache_read_input_tokens=int(
                getattr(usage, "cache_read_input_tokens", 0) or 0
            ),
            model=msg.model,
            latency_ms=latency_ms,
        )

    # ---- OpenAI leg --------------------------------------------------------

    async def _classify_openai(
        self,
        *,
        model: str,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tool_schema: Dict[str, Any],
        tool_name: str,
        route: Optional[provider_routing.ProviderRoute] = None,
    ) -> LLMResult:
        """Call OpenAI Chat Completions (stream=true is mandatory on CRS)."""
        http = self._http_for(route) if route else self._lazy_http()
        # legacy base 不含 /vN（拼 /v1/...）；route base 已由 openai_base_for 归一含 /vN。
        path = "/chat/completions" if route else "/v1/chat/completions"
        sys_text = _flatten_system_to_text(system_blocks)
        body: Dict[str, Any] = {
            "model": route.model_id if route else model,
            "max_tokens": provider_routing.clamp_max_tokens(cfg.llm_max_tokens, route),
            "stream": True,
            "messages": [
                {"role": "system", "content": sys_text},
                {"role": "user", "content": user_content},
            ],
            "tools": [_to_openai_tool(tool_schema)],
            "tool_choice": "auto",
        }
        if route is not None:
            body["stream_options"] = {"include_usage": True}

        t0 = time.monotonic()
        tool_args = ""
        seen_tool_name = ""
        prompt_tokens = 0
        completion_tokens = 0
        cached_prompt_tokens = 0

        try:
            async with http.stream(
                "POST",
                path,
                json=body,
                headers={
                    "Content-Type": "application/json",
                    # 单次分类 = 一段独立对话，每次一个新 ID。
                    **provider_routing.opencode_session_headers(
                        route.base_url if route else None, str(uuid.uuid4())
                    ),
                },
            ) as resp:
                if resp.status_code >= 400:
                    if resp.status_code == 429 and route is not None:
                        hdrs = getattr(resp, "headers", None) or {}
                        ra = hdrs.get("retry-after") if hasattr(hdrs, "get") else None
                        provider_routing.mark_key_rate_limited(
                            route.provider_id,
                            route.api_key,
                            provider_routing.parse_retry_after_seconds(ra),
                        )
                    err_body = (await resp.aread()).decode("utf-8", errors="replace")
                    raise LLMCallError(
                        f"OpenAI HTTP {resp.status_code} (model={model}): "
                        f"{_redact_upstream(err_body, route)[:300]}"
                    )

                async for line in resp.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        break
                    try:
                        evt = _json.loads(payload)
                    except _json.JSONDecodeError:
                        continue

                    if isinstance(evt, dict) and evt.get("error"):
                        raise LLMCallError(
                            f"OpenAI stream error (model={model}): "
                            f"{_redact_upstream(str(evt['error']), route)}"
                        )

                    choices = evt.get("choices") or []
                    if choices:
                        delta = (choices[0] or {}).get("delta") or {}
                        for tc in (delta.get("tool_calls") or []):
                            fn = (tc or {}).get("function") or {}
                            if fn.get("name"):
                                seen_tool_name = fn["name"]
                            if fn.get("arguments"):
                                tool_args += fn["arguments"]

                    usage = evt.get("usage")
                    if isinstance(usage, dict):
                        prompt_tokens = (
                            int(usage.get("prompt_tokens") or 0) or prompt_tokens
                        )
                        completion_tokens = (
                            int(usage.get("completion_tokens") or 0) or completion_tokens
                        )
                        details = usage.get("prompt_tokens_details")
                        if isinstance(details, dict) and details.get("cached_tokens"):
                            cached_prompt_tokens = int(details["cached_tokens"] or 0)
        except LLMCallError:
            raise
        except Exception as e:
            raise LLMCallError(f"OpenAI stream failed (model={model}): {e!r}") from e

        latency_ms = int((time.monotonic() - t0) * 1000)

        if not tool_args:
            raise LLMNoToolCallError(
                f"OpenAI returned no tool_calls (model={model}); "
                f"got_name={seen_tool_name!r}"
            )
        if seen_tool_name and seen_tool_name != tool_name:
            raise LLMCallError(
                f"Expected tool {tool_name!r} but got {seen_tool_name!r} (model={model})"
            )
        try:
            tool_input = _json.loads(tool_args)
        except _json.JSONDecodeError as e:
            raise LLMCallError(
                f"OpenAI tool args not valid JSON (model={model}): {e!r}; "
                f"raw={tool_args[:200]!r}"
            ) from e
        if not isinstance(tool_input, dict):
            raise LLMCallError(
                f"OpenAI tool args not an object (model={model}): {tool_input!r}"
            )

        uncached_in = max(0, prompt_tokens - cached_prompt_tokens) if cached_prompt_tokens else prompt_tokens
        return LLMResult(
            tool_input=tool_input,
            input_tokens=uncached_in,
            output_tokens=completion_tokens,
            cache_creation_input_tokens=0,
            cache_read_input_tokens=cached_prompt_tokens,
            model=model,
            latency_ms=latency_ms,
        )

    # ---- Multi-turn tool loop (Anthropic-only) -----------------------------

    async def run_tool_loop(
        self,
        *,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tools: List[Dict[str, Any]],
        tool_handlers: Dict[str, ToolHandler],
        final_tool: str,
        model_chain: Optional[List[str]] = None,
        max_iter: int = 8,
        max_tokens: int = 64000,
        usage_surface: Optional[str] = None,
    ) -> ToolLoopResult:
        """多轮 tool_use loop（优先走 ai-gateway loopback，不可达回落 Anthropic/OpenAI 双腿）。

        模型按需调 ``tools`` 里的工具（``tool_handlers`` 执行 + 回灌 tool_result），
        直到它调用 ``final_tool`` —— 返回该工具的 input（**不执行 handler**，交给 caller
        消费，如 build_report → ReportDraft）。最后一轮之前会提示模型直接提交
        ``final_tool``；轮次用尽仍未提交则抛 LLMCallError 走 model chain。
        """
        endpoint = self._gateway_loopback_endpoint()
        if provider_routing.registry_enabled():
            chain = []
            for m in _resolve_model_chain(model_chain):
                try:
                    r = provider_routing.resolve_route(m)
                except provider_routing.ProviderRouteError:
                    chain.append(m)
                    continue
                # 仅在走直连 Python 腿（gateway 不可达或关闭）时跳过 google 协议。
                if endpoint is None and r is not None and r.protocol == "google":
                    logger.warning(
                        f"[llm] loop skipping model={m}: provider protocol 'google' "
                        "is not supported on the Python leg"
                    )
                    continue
                chain.append(m)
            if not chain:
                raise LLMCallError(
                    "run_tool_loop has no usable model in the chain "
                    "(google-protocol models are skipped)"
                )
        elif endpoint is not None:
            chain = _resolve_model_chain(model_chain)
            if not chain:
                raise LLMCallError("model chain is empty (LLM_MODEL unset?)")
        else:
            chain = [m for m in _resolve_model_chain(model_chain) if not _is_openai_proto(m)]
            if not chain:
                raise LLMCallError("run_tool_loop needs an Anthropic model in the chain")

        last_err: Optional[BaseException] = None
        for i, model in enumerate(chain):
            try:
                route = _route_or_raise(model)
                eff_max_tokens = provider_routing.clamp_max_tokens(max_tokens, route)
                if endpoint is not None:
                    base_url, token = endpoint
                    try:
                        return await self._tool_loop_via_gateway(
                            base_url=base_url,
                            token=token,
                            model=model,
                            system_blocks=system_blocks,
                            user_content=user_content,
                            tools=tools,
                            tool_handlers=tool_handlers,
                            final_tool=final_tool,
                            max_iter=max_iter,
                            max_tokens=eff_max_tokens,
                            usage_surface=usage_surface,
                        )
                    except _GatewayUnavailable as exc:
                        logger.debug(
                            f"[llm] gateway loopback unavailable for loop {model}, falling back to direct SDK: {exc}"
                        )

                leg = _leg_for(model, route)
                if leg == "unsupported":
                    # google 仅能走 gateway loopback，fallback 时跳过进 chain 下一位。
                    raise LLMCallError(
                        f"provider protocol 'google' is not supported (model={model})"
                    )
                eff_system = system_blocks
                eff_user = user_content
                eff_handlers = tool_handlers
                vault: Optional[PythonMaskVault] = None
                if route is not None and route.privacy_mask_enabled:
                    try:
                        vault = PythonMaskVault(route.privacy_mask_config)
                        eff_system = vault.mask_system_blocks(system_blocks)
                        eff_user = vault.mask_string(user_content)
                    except PrivacyMaskError as exc:
                        raise PrivacyMaskLLMError(f"E_PRIVACY_MASK_FAILED: {exc}") from exc
                    except Exception as exc:  # noqa: BLE001
                        raise PrivacyMaskLLMError(
                            f"E_PRIVACY_MASK_FAILED: outbound privacy masking failed: {exc}"
                        ) from exc

                    def _wrap_handler(orig: ToolHandler, v: PythonMaskVault) -> ToolHandler:
                        async def _wrapped(inp: Dict[str, Any]) -> str:
                            unmasked_inp = v.unmask_value(inp) if isinstance(inp, dict) else inp
                            res = orig(unmasked_inp)
                            out_val = await res if inspect.isawaitable(res) else res
                            out_str = (
                                out_val
                                if isinstance(out_val, str)
                                else _json.dumps(out_val, ensure_ascii=False)
                            )
                            return v.mask_string(out_str)

                        return _wrapped

                    eff_handlers = {
                        name: _wrap_handler(fn, vault) for name, fn in tool_handlers.items()
                    }
                if leg == "openai":
                    loop_res = await self._run_loop_openai(
                        model=model,
                        route=route,
                        system_blocks=eff_system,
                        user_content=eff_user,
                        tools=tools,
                        tool_handlers=eff_handlers,
                        final_tool=final_tool,
                        max_iter=max_iter,
                        max_tokens=eff_max_tokens,
                    )
                else:
                    loop_res = await self._run_loop_anthropic(
                        model=model,
                        route=route,
                        system_blocks=eff_system,
                        user_content=eff_user,
                        tools=tools,
                        tool_handlers=eff_handlers,
                        final_tool=final_tool,
                        max_iter=max_iter,
                        max_tokens=eff_max_tokens,
                    )
                if vault is not None:
                    if vault.hits:
                        try:
                            get_llm_provider_store().record_privacy_hits(vault.hits)
                        except Exception:  # noqa: BLE001
                            pass
                    loop_res.final_input = vault.unmask_value(loop_res.final_input)
                self._record_direct_usage(
                    usage_surface=usage_surface,
                    model=loop_res.model,
                    protocol=route.protocol if route else None,
                    input_tokens=loop_res.input_tokens,
                    output_tokens=loop_res.output_tokens,
                    cache_read_tokens=loop_res.cache_read_input_tokens,
                    cache_write_tokens=loop_res.cache_creation_input_tokens,
                    latency_ms=loop_res.latency_ms,
                )
                return loop_res
            except PrivacyMaskLLMError:
                raise
            except LLMCallError as e:
                last_err = e
                best_effort_append_probe_log(
                    kind="runtime_error",
                    ok=False,
                    model=model,
                    error_code="E_LLM_CALL",
                    message=str(e),
                )
                if i + 1 < len(chain):
                    logger.warning(f"[llm] loop model={model} failed, fallback to {chain[i+1]}: {e}")
                    continue
                logger.warning(f"[llm] loop model={model} failed (last in chain): {e}")
                raise
        raise last_err or LLMCallError("loop model chain exhausted")

    async def _run_loop_anthropic(
        self,
        *,
        model: str,
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tools: List[Dict[str, Any]],
        tool_handlers: Dict[str, ToolHandler],
        final_tool: str,
        max_iter: int,
        max_tokens: int,
        route: Optional[provider_routing.ProviderRoute] = None,
    ) -> ToolLoopResult:
        client = self._anthropic_for(route) if route else None
        wire_model = route.model_id if route else model
        messages: List[Dict[str, Any]] = [{"role": "user", "content": user_content}]
        total_in = total_out = total_cache_read = total_cache_write = 0
        tool_calls: List[Dict[str, Any]] = []
        t0 = time.monotonic()

        for it in range(max_iter):
            try:
                msg = await self._stream_anthropic_message(
                    client=client,
                    model=wire_model,
                    max_tokens=max_tokens,
                    system=system_blocks,
                    tools=tools,
                    tool_choice={"type": "auto"},
                    messages=messages,
                )
            except Exception as e:
                if route is not None and getattr(e, "status_code", None) == 429:
                    provider_routing.mark_key_rate_limited(route.provider_id, route.api_key)
                raise LLMCallError(
                    f"loop messages.stream failed (model={model}, iter={it}): {_redact_upstream(repr(e), route)}"
                ) from e

            usage = msg.usage
            total_in += int(getattr(usage, "input_tokens", 0) or 0)
            total_out += int(getattr(usage, "output_tokens", 0) or 0)
            total_cache_read += int(getattr(usage, "cache_read_input_tokens", 0) or 0)
            total_cache_write += int(getattr(usage, "cache_creation_input_tokens", 0) or 0)

            blocks = msg.content or []
            tool_uses = [b for b in blocks if getattr(b, "type", None) == "tool_use"]

            # 命中 final_tool → 收尾返回它的 input（不执行 handler）。
            final_block = next(
                (b for b in tool_uses if getattr(b, "name", "") == final_tool), None
            )
            if final_block is not None:
                return ToolLoopResult(
                    final_input=_decode_stringified_fields(
                        dict(getattr(final_block, "input", {}) or {}),
                        _tool_by_name(tools, final_tool),
                    ),
                    iterations=it + 1,
                    input_tokens=total_in,
                    output_tokens=total_out,
                    cache_read_input_tokens=total_cache_read,
                    model=getattr(msg, "model", model),
                    latency_ms=int((time.monotonic() - t0) * 1000),
                    tool_calls=tool_calls,
                    cache_creation_input_tokens=total_cache_write,
                )

            # 回灌上一轮 assistant turn（含 tool_use）。
            messages.append(
                {"role": "assistant", "content": _serialize_assistant_content(blocks)}
            )

            if not tool_uses:
                # 既没调工具也没调 final_tool（纯 end_turn）→ 提示收尾，再给一轮机会。
                # 措辞与 final_tool 无关（MCP connector PR3 起本 loop 还被邮件预处理**分类**
                # 复用，原来那句「产出最终报告」会把分类模型往报告形状上带）。
                messages.append(
                    {"role": "user", "content": f"请基于以上信息调用 {final_tool} 工具完成本次任务。"}
                )
                continue

            # 执行非 final 工具 + 回灌 tool_result（错误也回灌，让模型自适应）。
            results: List[Dict[str, Any]] = []
            for tu in tool_uses:
                name = getattr(tu, "name", "")
                tinput = dict(getattr(tu, "input", {}) or {})
                handler = tool_handlers.get(name)
                ts = time.monotonic()
                if handler is None:
                    out = f"error: unknown tool {name!r}"
                else:
                    try:
                        res = handler(tinput)
                        out = await res if inspect.isawaitable(res) else res
                        out = out if isinstance(out, str) else _json.dumps(out, ensure_ascii=False)
                    except Exception as e:  # noqa: BLE001 — 工具错误回灌给模型，不中断 loop
                        out = f"error: {e!r}"
                tool_calls.append(
                    {
                        "name": name,
                        "input": tinput,
                        "output_preview": out[:200],
                        "ms": int((time.monotonic() - ts) * 1000),
                    }
                )
                results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": getattr(tu, "id", ""),
                        "content": out,
                        "is_error": out.startswith("error:"),
                    }
                )
            if it == max_iter - 2:
                results.append({"type": "text", "text": _last_round_notice(final_tool)})
            messages.append({"role": "user", "content": results})

        raise LLMCallError(
            f"tool loop exhausted {max_iter} iters without calling {final_tool!r} (model={model})"
        )

    # ---- Multi-turn tool loop (OpenAI leg, task 07-12 P2) --------------------

    async def _openai_stream_turn(
        self,
        *,
        http: httpx.AsyncClient,
        path: str,
        body: Dict[str, Any],
        model: str,
        ctx: str,
        route: Optional[provider_routing.ProviderRoute] = None,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """单轮 OpenAI Chat Completions 流式请求 → 聚合 {text, tool_calls, finish_reason, tokens}。

        tool_calls delta 按 ``index`` 聚合：id / function.name 出现即覆写（标准协议整段
        下发，覆写兼容全量重发的实现），``function.arguments`` 分片拼接。
        """
        text_parts: List[str] = []
        calls: Dict[int, Dict[str, str]] = {}
        finish_reason = ""
        prompt_tokens = 0
        completion_tokens = 0
        cached_prompt_tokens = 0
        try:
            async with http.stream(
                "POST",
                path,
                json=body,
                headers={"Content-Type": "application/json", **(extra_headers or {})},
            ) as resp:
                if resp.status_code >= 400:
                    if resp.status_code == 429 and route is not None:
                        hdrs = getattr(resp, "headers", None) or {}
                        ra = hdrs.get("retry-after") if hasattr(hdrs, "get") else None
                        provider_routing.mark_key_rate_limited(
                            route.provider_id,
                            route.api_key,
                            provider_routing.parse_retry_after_seconds(ra),
                        )
                    err_body = (await resp.aread()).decode("utf-8", errors="replace")
                    raise LLMCallError(
                        f"OpenAI HTTP {resp.status_code} (model={model}, {ctx}): "
                        f"{_redact_upstream(err_body, route)[:300]}"
                    )
                async for line in resp.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        break
                    try:
                        evt = _json.loads(payload)
                    except _json.JSONDecodeError:
                        continue
                    if isinstance(evt, dict) and evt.get("error"):
                        raise LLMCallError(
                            f"OpenAI stream error (model={model}, {ctx}): "
                            f"{_redact_upstream(str(evt['error']), route)}"
                        )
                    choices = evt.get("choices") or []
                    if choices:
                        ch0 = choices[0] or {}
                        delta = ch0.get("delta") or {}
                        if delta.get("content"):
                            text_parts.append(delta["content"])
                        for tc in (delta.get("tool_calls") or []):
                            tc = tc or {}
                            idx = int(tc.get("index") or 0)
                            slot = calls.setdefault(
                                idx, {"id": "", "name": "", "arguments": ""}
                            )
                            if tc.get("id"):
                                slot["id"] = tc["id"]
                            fn = tc.get("function") or {}
                            if fn.get("name"):
                                slot["name"] = fn["name"]
                            if fn.get("arguments"):
                                slot["arguments"] += fn["arguments"]
                        if ch0.get("finish_reason"):
                            finish_reason = ch0["finish_reason"]
                    usage = evt.get("usage")
                    if isinstance(usage, dict):
                        prompt_tokens = int(usage.get("prompt_tokens") or 0) or prompt_tokens
                        completion_tokens = (
                            int(usage.get("completion_tokens") or 0) or completion_tokens
                        )
                        details = usage.get("prompt_tokens_details")
                        if isinstance(details, dict) and details.get("cached_tokens"):
                            cached_prompt_tokens = int(details["cached_tokens"] or 0)
        except LLMCallError:
            raise
        except Exception as e:
            raise LLMCallError(f"OpenAI stream failed (model={model}, {ctx}): {e!r}") from e
        return {
            "text": "".join(text_parts),
            "tool_calls": [calls[k] for k in sorted(calls)],
            "finish_reason": finish_reason,
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "cached_tokens": cached_prompt_tokens,
        }

    async def _run_loop_openai(
        self,
        *,
        model: str,
        route: Optional[provider_routing.ProviderRoute],
        system_blocks: List[Dict[str, Any]],
        user_content: str,
        tools: List[Dict[str, Any]],
        tool_handlers: Dict[str, ToolHandler],
        final_tool: str,
        max_iter: int,
        max_tokens: int,
    ) -> ToolLoopResult:
        """OpenAI Chat Completions 多轮 tool loop（与 anthropic 腿同语义）。

        协议差异：assistant ``tool_calls`` 消息重放 + ``role:"tool"`` 结果回传（tool_call_id
        对齐）；流式 tool_call delta 按 index 聚合；cache_control 在 system 打平时自然丢弃。
        命中 ``final_tool`` 返回其 input（不执行 handler）；工具错误回灌让模型自适应。
        """
        http = self._http_for(route) if route else self._lazy_http()
        path = "/chat/completions" if route else "/v1/chat/completions"
        wire_model = route.model_id if route else model
        # 一次 tool loop = 一段对话：各轮共用同一个会话 ID（OpenCode 按它路由与缓存）。
        session_headers = provider_routing.opencode_session_headers(
            route.base_url if route else None,
            str(uuid.uuid4()),
            route.headers if route else None,
        )
        sys_text = _flatten_system_to_text(system_blocks)
        tools_payload = [_to_openai_tool(t) for t in tools]
        messages: List[Dict[str, Any]] = [
            {"role": "system", "content": sys_text},
            {"role": "user", "content": user_content},
        ]
        total_in = total_out = total_cache_read = 0
        tool_calls_audit: List[Dict[str, Any]] = []
        t0 = time.monotonic()

        for it in range(max_iter):
            body: Dict[str, Any] = {
                "model": wire_model,
                "max_tokens": max_tokens,
                "stream": True,
                "messages": messages,
                "tools": tools_payload,
                "tool_choice": "auto",
            }
            if route is not None:
                body["stream_options"] = {"include_usage": True}
            turn = await self._openai_stream_turn(
                http=http,
                path=path,
                body=body,
                model=model,
                ctx=f"iter={it}",
                route=route,
                extra_headers=session_headers,
            )
            c_read = int(turn.get("cached_tokens") or 0)
            p_tok = int(turn["prompt_tokens"] or 0)
            total_in += max(0, p_tok - c_read) if c_read else p_tok
            total_cache_read += c_read
            total_out += turn["completion_tokens"]

            calls = turn["tool_calls"]
            # 个别实现单 tool call 可省 id —— 回传 role:"tool" 必须对齐 id，缺则补
            # 确定性 id（it+序号，跨轮唯一）。
            for j, c in enumerate(calls):
                if not c["id"]:
                    c["id"] = f"call_auto_{it}_{j}"

            final_call = next((c for c in calls if c["name"] == final_tool), None)
            if final_call is not None:
                return ToolLoopResult(
                    final_input=_decode_stringified_fields(
                        _parse_openai_tool_args(
                            final_call["arguments"], model=model, tool=final_tool
                        ),
                        _tool_by_name(tools, final_tool),
                    ),
                    iterations=it + 1,
                    input_tokens=total_in,
                    output_tokens=total_out,
                    cache_read_input_tokens=total_cache_read,
                    model=model,
                    latency_ms=int((time.monotonic() - t0) * 1000),
                    tool_calls=tool_calls_audit,
                )

            if not calls:
                # 纯文本收尾（未调工具）→ 提示收尾，再给一轮机会（镜像 anthropic 腿）。
                messages.append({"role": "assistant", "content": turn["text"] or ""})
                messages.append(
                    {"role": "user", "content": f"请基于以上信息调用 {final_tool} 工具完成本次任务。"}
                )
                continue

            # assistant tool_calls 消息重放（OpenAI 多轮协议要求原样回放上一轮 assistant turn）。
            messages.append(
                {
                    "role": "assistant",
                    "content": turn["text"] or "",
                    "tool_calls": [
                        {
                            "id": c["id"],
                            "type": "function",
                            "function": {
                                "name": c["name"],
                                "arguments": c["arguments"] or "{}",
                            },
                        }
                        for c in calls
                    ],
                }
            )
            # 执行非 final 工具 + role:"tool" 结果回传（错误也回灌，让模型自适应）。
            for c in calls:
                name = c["name"]
                ts = time.monotonic()
                tinput: Optional[Dict[str, Any]]
                try:
                    parsed = _json.loads(c["arguments"]) if c["arguments"] else {}
                    tinput = parsed if isinstance(parsed, dict) else None
                except _json.JSONDecodeError:
                    tinput = None
                handler = tool_handlers.get(name)
                if tinput is None:
                    out = f"error: tool arguments not valid JSON: {c['arguments'][:200]!r}"
                elif handler is None:
                    out = f"error: unknown tool {name!r}"
                else:
                    try:
                        res = handler(tinput)
                        out = await res if inspect.isawaitable(res) else res
                        out = out if isinstance(out, str) else _json.dumps(out, ensure_ascii=False)
                    except Exception as e:  # noqa: BLE001 — 工具错误回灌给模型，不中断 loop
                        out = f"error: {e!r}"
                tool_calls_audit.append(
                    {
                        "name": name,
                        "input": tinput if isinstance(tinput, dict) else {},
                        "output_preview": out[:200],
                        "ms": int((time.monotonic() - ts) * 1000),
                    }
                )
                messages.append({"role": "tool", "tool_call_id": c["id"], "content": out})
            if it == max_iter - 2:
                messages.append({"role": "user", "content": _last_round_notice(final_tool)})

        raise LLMCallError(
            f"tool loop exhausted {max_iter} iters without calling {final_tool!r} (model={model})"
        )

    async def close(self):
        if self._client is not None:
            try:
                await self._client.close()
            except Exception as e:
                logger.debug(f"[llm-client] anthropic close ignored err: {e!r}")
            self._client = None
        if self._http is not None:
            try:
                await self._http.aclose()
            except Exception as e:
                logger.debug(f"[llm-client] httpx close ignored err: {e!r}")
            self._http = None
        if self._gateway_http is not None:
            try:
                await self._gateway_http.aclose()
            except Exception as e:
                logger.debug(f"[llm-client] gateway httpx close ignored err: {e!r}")
            self._gateway_http = None
        # per-provider 客户端 + 签名失配换下来的旧实例（flag on 路径）。
        for _sig, inst in self._anthropic_by_provider.values():
            try:
                await inst.close()
            except Exception as e:
                logger.debug(f"[llm-client] provider anthropic close ignored err: {e!r}")
        self._anthropic_by_provider = {}
        for _sig, inst in self._http_by_provider.values():
            try:
                await inst.aclose()
            except Exception as e:
                logger.debug(f"[llm-client] provider httpx close ignored err: {e!r}")
        self._http_by_provider = {}
        for inst in self._retired:
            try:
                if hasattr(inst, "aclose"):
                    await inst.aclose()
                else:
                    await inst.close()
            except Exception as e:
                logger.debug(f"[llm-client] retired client close ignored err: {e!r}")
        self._retired = []
