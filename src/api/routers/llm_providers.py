"""LLM provider 配置面路由 — /api/llm/providers*（task 07-12 P0，prd §4.3b/§4.4）。

端点与鉴权分层（P3 收紧：prd「远程 web 对 provider 配置只读」落到 API 层）：
  - **读**（provider 列表 / per-provider 模型列表）= ``Depends(verify_cf_access)``（owner-only
    双腿：本地 token / CF JWT——远程可看）。列表/详情对 key 只回掩码（``hasKey`` +
    ``keyLast4``），**永不回明文**；自定义 header 同为 secret（review 批2 HIGH-1）——
    CRUD 投影只回 ``headerNames``（名字列表），值 write-only、全值只经 snapshot。
    ``GET /{id}/models`` 是**纯 SQLite 读**（零上游外呼，review 批2 HIGH-2）。
  - **写**（provider POST/PATCH/DELETE + model 行 PUT/DELETE + ``POST /{id}/models/refresh``
    上游拉取 + ``POST /{id}/test`` 连通性测试）= ``Depends(verify_local_token)``（**仅**本地
    ephemeral token，不接受 CF JWT）：本地 renderer 经 chat_local_bridge webRequest 注入
    local token 不受影响；远程 CF 会话恒 403 → Settings 远程只读。refresh/test 归写面：
    它们拿解密 key 发真实上游请求（探测/出网面），不该被远程会话驱动。
  - **``GET /snapshot``** = ``Depends(verify_local_token)``（镜像 island announce / exec
    端点先例）：返回**解密后** key，仅供同机 loopback 的 embedded gateway 消费；远程 CF
    会话经代理路径不可达（403）。

Seed（prd §4.1）：读端点惰性触发 ``ensure_seeded_store()`` —— 表空时把现有 env 配置
（LLM_API_BASE/KEY/MODEL + 热读 .env 的 LLM_ENABLED_MODELS）落成 ``default`` provider 行；
行落地后行权威，env 键降级为首次默认。幂等：有任何 provider 行即跳过。
🔴 seed 本体（``ensure_seeded_store`` / ``_resolve_seed_inputs``）已搬去
``src/agent_config/enabled_models.py``（08-04）：飞书 IM 桥跑在同步进程里，需要同一份
seed + 同一份「在册模型全集」，而它 import 不起本模块（本模块拖 FastAPI）。这里只 import
复用，语义不变。

统一响应走 app.success_envelope / app.APIError（与 llm.py 等 router 一致）。
"""

from __future__ import annotations

import time
import uuid
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import APIRouter, Body, Depends, Query, Request

from src.agent_config.enabled_models import ensure_seeded_store
from src.agent_config.llm_providers import (
    DEFAULT_PROVIDER_ID,
    PROVIDER_PROTOCOLS,
    LlmModelRow,
    LlmProviderRow,
    LlmProviderStore,
    ProviderIdExistsError,
    best_effort_append_probe_log,
)
from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access, verify_local_token
from src.api.schemas import (
    LlmClearedCountData,
    LlmDeletedItemData,
    LlmModelDto,
    LlmPrivacyConfigStateData,
    LlmPrivacyHitsData,
    LlmProviderDto,
    LlmProviderModelsBatchData,
    LlmProviderModelsData,
    LlmProviderProbeData,
    LlmProviderSnapshotData,
    LlmProviderUsageData,
    LlmProvidersListData,
    SuccessEnvelope,
)
from src.services.llm_usage_analytics import (
    VALID_USAGE_RANGES,
    collect_llm_usage_analytics,
)

# URL 归一 + 脱敏单源 = provider_routing（review HIGH-2/HIGH-3：探测面与 runtime 面
# 必须推导出同一 wire URL，禁止 router 里复制实现）。
from src.llm_agent.provider_routing import (
    normalize_anthropic_base,
    normalize_openai_base,
    opencode_session_headers,
    redact_secrets,
)

router = APIRouter(prefix="/api/llm/providers", tags=["llm-providers"])

_UPSTREAM_TIMEOUT = httpx.Timeout(connect=10.0, read=10.0, write=10.0, pool=10.0)

# base_url 为空时的官方默认（prd §4.5 模板语义：空 = 官方端点）。openai-compatible 无默认
# （各家/自建中转地址不同，base_url 必填）。google 走其 OpenAI 兼容面（/models 可用）。
_DEFAULT_BASES: Dict[str, str] = {
    "anthropic": "https://api.anthropic.com",
    "openai": "https://api.openai.com/v1",
    "deepseek": "https://api.deepseek.com",
    "openrouter": "https://openrouter.ai/api/v1",
    "google": "https://generativelanguage.googleapis.com/v1beta/openai",
}

# ---------------------------------------------------------------------------
# 投影 helper（掩码纪律：CRUD 面永不回明文 key，header 值 write-only）
# ---------------------------------------------------------------------------


def _masked_provider_dict(
    store: LlmProviderStore,
    row: LlmProviderRow,
    counts: Optional[Tuple[int, int]] = None,
    last_tests: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    key = store.get_provider_api_key(row.id) if row.has_key else None
    extra_keys = store.get_provider_extra_api_keys(row.id) if row.has_extra_keys else []
    if counts is None:
        counts = store.model_counts_by_provider().get(row.id, (0, 0))
    if last_tests is None:
        last_tests = store.latest_tests_by_provider()
    total_count, enabled_count = counts
    return {
        "id": row.id,
        "protocol": row.protocol,
        "displayName": row.display_name,
        "baseUrl": row.base_url,
        # header 值同 key 是潜在 secret（Authorization/网关签名等，review 批2 HIGH-1）：
        # CRUD 面只回名字；全值只经 snapshot（verify_local_token）供 gateway/runtime。
        "headerNames": sorted(row.headers.keys()),
        "enabled": row.enabled,
        "sortOrder": row.sort_order,
        "hasKey": row.has_key,
        # last4 供 UI 识别是哪把 key（掩码显示业界标配）；解密失败 → None（hasKey 仍 True）。
        "keyLast4": key[-4:] if key else None,
        "keyCount": (1 if row.has_key else 0) + len(extra_keys),
        "extraKeyLast4s": [k[-4:] if len(k) >= 4 else "····" for k in extra_keys],
        "customIcon": row.custom_icon,
        "privacyMaskEnabled": row.privacy_mask_enabled,
        "enabledModelCount": enabled_count,
        "totalModelCount": total_count,
        "isDefault": row.id == DEFAULT_PROVIDER_ID,
        # 最近一次「测试连接」的结果；没测过为 None。
        "lastTest": last_tests.get(row.id),
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


def _model_dict(m: LlmModelRow) -> Dict[str, Any]:
    return {
        "id": m.model_id,
        "displayName": m.display_name,
        "groupName": m.group_name,
        "enabled": m.enabled,
        "capabilities": m.capabilities,
        "maxOutput": m.max_output,
        "contextWindow": m.context_window,
        "source": m.source,
        "fetchedAt": m.fetched_at,
    }


def _require_provider(store: LlmProviderStore, provider_id: str) -> LlmProviderRow:
    prov = store.get_provider(provider_id)
    if prov is None:
        raise APIError(
            "E_NOT_FOUND", f"llm provider not found: {provider_id!r}", source="sqlite"
        )
    return prov


def _resolve_base(protocol: str, base_url: str) -> str:
    return (base_url or "").strip() or _DEFAULT_BASES.get(protocol, "")


def _outbound_base_problem(base: str) -> Optional[str]:
    """出网 base_url 最小策略（review 批2 HIGH-2）：仅 http/https、拒 userinfo
    （``user:pass@host`` 形态 URL）。返回可读错误；None = 通过。

    刻意**不封私网 IP**——本地 ollama / 自建 one-api 是合法场景，且两个外呼端点
    （/models/refresh + /test）已收紧 verify_local_token，远程面已消除。"""
    try:
        url = httpx.URL(base)
    except Exception:  # noqa: BLE001 — 任何解析失败都按坏 URL 拒
        return "base_url is not a valid URL"
    if url.scheme not in ("http", "https"):
        return f"base_url scheme must be http or https, got {url.scheme or '(none)'!r}"
    if url.username or url.password:
        return "base_url must not embed credentials (user:pass@host)"
    if not url.host:
        return "base_url is missing a host"
    return None


# ---------------------------------------------------------------------------
# 上游探测（模型发现 + 连通性测试）。transport 参数 = 测试注入缝（httpx.MockTransport）。
# ---------------------------------------------------------------------------


def _anthropic_model_meta(item: Dict[str, Any]) -> Dict[str, Any]:
    """anthropic ``/v1/models`` 行 → meta。它只多给一个 ``display_name``
    （"Claude Sonnet 4.5"），没有 context / 能力标注 —— 那些靠前端 models.dev 目录兜底。"""
    return {"display_name": item.get("display_name")}


def _openrouter_model_meta(item: Dict[str, Any]) -> Dict[str, Any]:
    """openrouter ``/models`` 行 → meta。这是唯一一家在 /models 里就把上下文窗口与能力
    枚举齐了的上游，故值得逐字段解析。

    ``supported_parameters`` 是**完整枚举**（不是「已知支持的一部分」），故这里给出的
    capabilities 三键都是显式 true/false —— 与「上游未标注 = NULL」不冲突：能拿到这个
    数组本身就是标注。拿不到数组时整个 capabilities 缺席（不臆造全 false）。

    🔴 有意不解析 ``pricing``：``llm_model`` 没有价格列，成本估算走前端目录快照
    （`modelCost.ts`）。解析一个没有落点的字段等于写一段死代码。"""
    top = item.get("top_provider")
    arch = item.get("architecture")
    modalities = arch.get("input_modalities") if isinstance(arch, dict) else None
    params = item.get("supported_parameters")
    meta: Dict[str, Any] = {
        "display_name": item.get("name"),
        "context_window": item.get("context_length"),
        "max_output": top.get("max_completion_tokens") if isinstance(top, dict) else None,
    }
    if isinstance(params, list):
        meta["capabilities"] = {
            "tools": "tools" in params,
            "reasoning": "reasoning" in params,
            "vision": isinstance(modalities, list) and "image" in modalities,
        }
    return meta


def _parse_models_payload(body: Any, protocol: str) -> List[Tuple[str, Dict[str, Any]]]:
    """GET /models 响应解析 ``(id, meta)``（OpenAI / Anthropic / OpenRouter 三家 data[] 同形）。

    meta 按 protocol 分流：anthropic 与 openrouter 各自的 /models 带元数据（见上面两个
    helper）；其余（openai / openai-compatible / deepseek / google 的 OpenAI 兼容面）的响应
    行里只有 id + 时间戳，meta 恒空。meta 的键 = ``llm_model`` 列名子集，语义由
    ``merge_fetched_models`` 定：只填 NULL 列，绝不覆盖用户手填值。"""
    if not isinstance(body, dict):
        return []
    data = body.get("data")
    if not isinstance(data, list):
        return []
    out: List[Tuple[str, Dict[str, Any]]] = []
    for item in data:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        if protocol == "anthropic":
            meta = _anthropic_model_meta(item)
        elif protocol == "openrouter":
            meta = _openrouter_model_meta(item)
        else:
            meta = {}
        out.append((item["id"], meta))
    return out


def _merge_headers(
    provider_headers: Optional[Dict[str, str]], system: Dict[str, str]
) -> Dict[str, str]:
    """provider 自定义头 + 系统生成头合并（review MEDIUM-5）。同名（大小写不敏感）时
    系统鉴权头赢——防用户自定义 header 意外顶掉真实 key。"""
    system_lower = {k.lower() for k in system}
    merged = {
        k: v for k, v in (provider_headers or {}).items() if k.lower() not in system_lower
    }
    merged.update(system)
    return merged


def _models_request(
    protocol: str,
    base: str,
    api_key: str,
    headers: Optional[Dict[str, str]] = None,
) -> Tuple[str, Dict[str, str]]:
    """按 protocol 组装模型发现请求（url, headers）。URL 归一与 runtime 同源
    （provider_routing，review HIGH-2）：anthropic = canonical_root + ``/v1/models``；
    openai 家族 = canonical_api_base + ``/models``。google 的 OpenAI 兼容面挂在
    ``/v1beta/openai`` 下（无 /vN 尾段，Python runtime 无 google 腿）→ 原样拼接。
    provider 自定义 header 合入、系统鉴权头优先（MEDIUM-5）。"""
    if protocol == "anthropic":
        root = normalize_anthropic_base(base) or ""
        auth = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        return f"{root}/v1/models", _merge_headers(headers, auth)
    auth = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    if protocol == "google":
        return f"{base.rstrip('/')}/models", _merge_headers(headers, auth)
    return f"{normalize_openai_base(base)}/models", _merge_headers(headers, auth)


async def _fetch_provider_models(
    protocol: str,
    base: str,
    api_key: str,
    *,
    headers: Optional[Dict[str, str]] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> List[Tuple[str, Dict[str, Any]]]:
    """按 protocol 拉上游模型列表，返回 ``(id, meta)``。anthropic 腿 401 时再退 Bearer 一轮
    （CRS 类中转两种鉴权头都存在，镜像 llm.py 双协议探测风格）。失败抛 ValueError（消息可读、
    不含 key），由端点转成 payload 的 error 字段（不 5xx —— 中转不透传 /models 时手动添加是
    正路）。"""
    url, req_headers = _models_request(protocol, base, api_key, headers)
    async with httpx.AsyncClient(timeout=_UPSTREAM_TIMEOUT, transport=transport) as client:
        try:
            r = await client.get(url, headers=req_headers)
            if protocol == "anthropic" and r.status_code == 401 and api_key:
                retry = _merge_headers(headers, {"Authorization": f"Bearer {api_key}"})
                r = await client.get(url, headers=retry)
        except httpx.HTTPError as exc:
            raise ValueError(f"connection failed: {exc.__class__.__name__}") from exc
    if r.status_code in (401, 403):
        raise ValueError(f"authentication failed (HTTP {r.status_code}) — check the API key")
    if r.status_code == 404:
        raise ValueError(
            "models endpoint not available (HTTP 404) — this upstream may not expose "
            "/models; add models manually"
        )
    if not r.is_success:
        raise ValueError(f"models endpoint returned HTTP {r.status_code}")
    try:
        models = _parse_models_payload(r.json(), protocol)
    except ValueError as exc:
        raise ValueError("models endpoint returned non-JSON payload") from exc
    return models


def _completion_request(
    protocol: str,
    base: str,
    api_key: str,
    model_id: str,
    headers: Optional[Dict[str, str]] = None,
) -> Tuple[str, Dict[str, str], Dict[str, Any]]:
    """max_tokens=1 的最小补全请求（连通性测试兜底，/models 不透传时用）。URL 归一与
    runtime 同源（HIGH-2）、header 合并同 ``_models_request``（MEDIUM-5）。"""
    body = {"model": model_id, "max_tokens": 1, "messages": [{"role": "user", "content": "ping"}]}
    # OpenCode 拒收不带会话头的补全请求；一次探测自成一段对话。
    session = opencode_session_headers(base, str(uuid.uuid4()), headers)
    if protocol == "anthropic":
        root = normalize_anthropic_base(base) or ""
        auth = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        return f"{root}/v1/messages", _merge_headers(headers, {**auth, **session}), body
    auth = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    if protocol == "google":
        return f"{base.rstrip('/')}/chat/completions", _merge_headers(headers, auth), body
    url = f"{normalize_openai_base(base)}/chat/completions"
    return url, _merge_headers(headers, {**auth, **session}), body


def _upstream_error_detail(
    resp: httpx.Response, *, api_key: str, headers: Optional[Dict[str, str]]
) -> str:
    """上游错误的 allowlist 摘要（review HIGH-3）：只提 JSON ``error`` 的 type/code/message
    三字段（或纯字符串 error），过 redact_secrets 再截断——**绝不**透传任意上游正文
    （自建中转/调试代理可能在正文回显 Authorization / key / 自定义签名头）。
    非 JSON / 无 error 字段 → ''（调用方只报状态码）。"""
    try:
        body = resp.json()
    except ValueError:
        return ""
    err = body.get("error") if isinstance(body, dict) else None
    parts: List[str] = []
    if isinstance(err, str):
        parts.append(err)
    elif isinstance(err, dict):
        for k in ("type", "code", "message"):
            v = err.get(k)
            if isinstance(v, (str, int)) and str(v).strip():
                parts.append(f"{k}={v}")
    detail = redact_secrets("; ".join(parts), api_key=api_key, headers=headers)
    return detail[:200]


async def _probe_provider(
    protocol: str,
    base: str,
    api_key: str,
    probe_model: Optional[str],
    *,
    headers: Optional[Dict[str, str]] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> Optional[str]:
    """连通性测试：先试 models 端点，404 再发 max_tokens=1 最小补全（业界三家标配的
    check 语义）。返回 None = ok；str = 可读错误 = 状态码 + 异常类名 + allowlist 字段
    （HIGH-3：**不含 key / 不透传任意上游正文**）。"""
    url, req_headers = _models_request(protocol, base, api_key, headers)
    async with httpx.AsyncClient(timeout=_UPSTREAM_TIMEOUT, transport=transport) as client:
        try:
            r = await client.get(url, headers=req_headers)
        except httpx.HTTPError as exc:
            return f"connection failed: {exc.__class__.__name__}"
        if r.is_success:
            return None
        if r.status_code in (401, 403):
            return f"authentication failed (HTTP {r.status_code}) — check the API key"
        if r.status_code != 404:
            return f"models endpoint returned HTTP {r.status_code}"
        # 404 → 中转不透传 /models：退最小补全探测。
        if not probe_model:
            return (
                "models endpoint not available (HTTP 404) and no model configured for a "
                "completion probe — add a model to this provider first"
            )
        curl, cheaders, cbody = _completion_request(protocol, base, api_key, probe_model, headers)
        try:
            cr = await client.post(curl, headers=cheaders, json=cbody)
        except httpx.HTTPError as exc:
            return f"connection failed: {exc.__class__.__name__}"
        if cr.is_success:
            return None
        if cr.status_code in (401, 403):
            return f"authentication failed (HTTP {cr.status_code}) — check the API key"
        detail = _upstream_error_detail(cr, api_key=api_key, headers=headers)
        suffix = f": {detail}" if detail else ""
        return f"completion probe failed (HTTP {cr.status_code}){suffix}"


# ---------------------------------------------------------------------------
# GET /api/llm/providers/snapshot（gateway 内部消费面 —— 仅本地 token，含解密 key）
# 注册在参数路由之前（虽无 GET /{id} 冲突，防御性保序）。
# ---------------------------------------------------------------------------


@router.get(
    "/snapshot",
    dependencies=[Depends(verify_local_token)],
    response_model=SuccessEnvelope[LlmProviderSnapshotData],
    response_model_exclude_unset=True,
)
async def provider_snapshot(request: Request):
    """§4.3b 快照（version + enabled providers + 解密 key + 全部模型行带 enabled）。

    **仅** ``verify_local_token``（不接受 CF JWT）：唯一合法调用方是同机 loopback 的
    embedded gateway；远程 CF 会话（含经 serve-api 代理路径）恒 403 —— 解密 key 不出本机。
    """
    store = ensure_seeded_store()
    return success_payload(store.snapshot(), request=request, source="sqlite")


@router.get(
    "/usage",
    response_model=SuccessEnvelope[LlmProviderUsageData],
    response_model_exclude_unset=True,
)
async def get_llm_usage_analytics(
    request: Request,
    range_key: str = Query("7d", alias="range"),
    _: None = Depends(verify_cf_access),
):
    """Phase 4 WP-4D — 跨库统一 LLM 用量 / Prompt Cache 命中率 / 最近 50 条探测诊断日志。"""
    if range_key not in VALID_USAGE_RANGES:
        raise APIError(
            "E_INVALID_ARG",
            f"'range' must be one of {VALID_USAGE_RANGES}",
            source="sqlite",
        )
    ensure_seeded_store()
    payload = collect_llm_usage_analytics(range_key=range_key)
    return success_payload(payload, request=request, source="sqlite")


@router.delete(
    "/probelog",
    response_model=SuccessEnvelope[LlmClearedCountData],
    response_model_exclude_unset=True,
)
async def clear_llm_probe_log(
    request: Request,
    _: None = Depends(verify_local_token),
):
    """Phase 4 WP-4D — 清空诊断探测日志（仅本地写面鉴权）。"""
    store = ensure_seeded_store()
    cleared = store.clear_probe_logs()
    return success_payload({"cleared": cleared}, request=request, source="sqlite")


@router.get(
    "/privacy-config",
    response_model=SuccessEnvelope[LlmPrivacyConfigStateData],
    response_model_exclude_unset=True,
)
async def get_privacy_mask_config(
    request: Request,
    _: None = Depends(verify_cf_access),
):
    """Phase 5 WP-5A — 读全局隐私脱敏规则与本地命中计数（只含类别计数，零明文）。"""
    store = ensure_seeded_store()
    return success_payload(
        {
            "config": store.get_privacy_mask_config(),
            "hits": store.get_privacy_hits(),
        },
        request=request,
        source="sqlite",
    )


@router.put(
    "/privacy-config",
    response_model=SuccessEnvelope[LlmPrivacyConfigStateData],
    response_model_exclude_unset=True,
)
async def put_privacy_mask_config(
    request: Request,
    body: Optional[Dict[str, Any]] = Body(default=None),
    _: None = Depends(verify_local_token),
):
    """Phase 5 WP-5A — 保存全局隐私脱敏规则并刷新 gateway snapshot version（仅本地写入）。"""
    store = ensure_seeded_store()
    try:
        saved = store.set_privacy_mask_config(body or {})
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    return success_payload(
        {
            "config": saved,
            "hits": store.get_privacy_hits(),
        },
        request=request,
        source="sqlite",
    )


@router.post(
    "/privacy-hits",
    response_model=SuccessEnvelope[LlmPrivacyHitsData],
    response_model_exclude_unset=True,
)
async def post_privacy_mask_hits(
    request: Request,
    body: Optional[Dict[str, Any]] = Body(default=None),
    _: None = Depends(verify_local_token),
):
    """Phase 5 WP-5A — 记录本地脱敏命中次数（gateway loopback 内部写口）。"""
    counts = (body or {}).get("counts")
    if not isinstance(counts, dict):
        raise APIError("E_INVALID_ARG", "'counts' must be an object", source="sqlite")
    store = ensure_seeded_store()
    store.record_privacy_hits(counts)
    return success_payload({"hits": store.get_privacy_hits()}, request=request, source="sqlite")


@router.delete(
    "/privacy-hits",
    response_model=SuccessEnvelope[LlmClearedCountData],
    response_model_exclude_unset=True,
)
async def clear_privacy_mask_hits(
    request: Request,
    _: None = Depends(verify_local_token),
):
    """Phase 5 WP-5A — 清零脱敏命中统计（仅本地写入）。"""
    store = ensure_seeded_store()
    cleared = store.clear_privacy_hits()
    return success_payload({"cleared": cleared}, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# provider CRUD（owner 面，掩码）
# ---------------------------------------------------------------------------


@router.get(
    "",
    response_model=SuccessEnvelope[LlmProvidersListData],
    response_model_exclude_unset=True,
)
async def list_providers(request: Request, _: None = Depends(verify_cf_access)):
    """provider 列表（含 disabled 行；key 掩码 hasKey + keyLast4，永不回明文）。"""
    store = ensure_seeded_store()
    counts_map = store.model_counts_by_provider()
    last_tests = store.latest_tests_by_provider()
    providers = [
        _masked_provider_dict(store, p, counts_map.get(p.id, (0, 0)), last_tests)
        for p in store.list_providers()
    ]
    return success_payload(
        {"providers": providers, "version": store.get_snapshot_version()},
        request=request,
        source="sqlite",
    )


# provider create/PATCH 的严格入参约束（终审 MEDIUM-4：对齐 model upsert 的 MEDIUM-6 纪律，
# 拒未知字段与隐式类型转换——`enabled:"false"` 曾被 bool() 转成 True 写成相反状态、拼错的
# 字段名被静默忽略、对象值曾被 str() 字符串化入库或在 SQLite 绑定阶段炸成未捕获 500）。
_PROVIDER_CREATE_KEYS = frozenset(
    {
        "id",
        "protocol",
        "displayName",
        "baseUrl",
        "apiKey",
        "extraApiKeys",
        "headers",
        "customIcon",
        "privacyMaskEnabled",
        "enabled",
        "sortOrder",
    }
)
_PROVIDER_PATCH_KEYS = frozenset((_PROVIDER_CREATE_KEYS - {"id"}) | {"headerPatch"})
_SORT_ORDER_CEILING = 10_000
_PROBE_KEYS = frozenset({"protocol", "baseUrl", "apiKey", "providerId", "modelId", "headers"})


def _validate_provider_body(body: Dict[str, Any], *, allowed: frozenset) -> None:
    """create/PATCH 共用的严格 schema 闸（出现的键才校验——PATCH 省略=不改语义不受影响）。

    - 未知顶层字段 400；`protocol` 枚举；`displayName`/`baseUrl` 严格 string（清空传 ''，
      不收 null）；`apiKey` string 或 null（null = 无 key / PATCH 清除，前端契约）；
    - `extraApiKeys` string[] 或 null；
    - `headers` 平坦 string→string map 或 null；`headerPatch` 平坦 string→(string|null)；
    - `customIcon` string（≤200）或 null；
    - `enabled` 严格 bool；`sortOrder` 0..10000 有界整数（bool 是 int 子类，显式拒）。
    """
    unknown = set(body) - allowed
    if unknown:
        raise APIError(
            "E_INVALID_ARG",
            f"unknown fields: {sorted(unknown)}",
            hint=f"allowed: {sorted(allowed)}",
            source="sqlite",
        )
    if "protocol" in body and body["protocol"] not in PROVIDER_PROTOCOLS:
        raise APIError(
            "E_INVALID_ARG",
            f"'protocol' must be one of {PROVIDER_PROTOCOLS}",
            source="sqlite",
        )
    for key in ("displayName", "baseUrl"):
        if key in body and not isinstance(body[key], str):
            raise APIError(
                "E_INVALID_ARG", f"'{key}' must be a string (use '' to clear)", source="sqlite"
            )
    if "apiKey" in body and body["apiKey"] is not None and not isinstance(body["apiKey"], str):
        raise APIError(
            "E_INVALID_ARG", "'apiKey' must be a string (null clears the key)", source="sqlite"
        )
    if "extraApiKeys" in body and body["extraApiKeys"] is not None:
        extra = body["extraApiKeys"]
        if not isinstance(extra, list) or not all(isinstance(x, str) for x in extra):
            raise APIError(
                "E_INVALID_ARG",
                "'extraApiKeys' must be a string array or null",
                source="sqlite",
            )
    if "headers" in body and "headerPatch" in body:
        raise APIError(
            "E_INVALID_ARG",
            "cannot specify both 'headers' and 'headerPatch'",
            source="sqlite",
        )
    if "headers" in body and body["headers"] is not None:
        headers = body["headers"]
        if not isinstance(headers, dict) or not all(
            isinstance(k, str) and isinstance(v, str) for k, v in headers.items()
        ):
            raise APIError(
                "E_INVALID_ARG",
                "'headers' must be a flat string→string object (null/{} clears)",
                source="sqlite",
            )
    if "headerPatch" in body:
        hp = body["headerPatch"]
        if not isinstance(hp, dict) or not all(
            isinstance(k, str) and (v is None or isinstance(v, str)) for k, v in hp.items()
        ):
            raise APIError(
                "E_INVALID_ARG",
                "'headerPatch' must map string keys to string or null",
                source="sqlite",
            )
    if "customIcon" in body and body["customIcon"] is not None:
        icon = body["customIcon"]
        if not isinstance(icon, str) or len(icon.strip()) > 200:
            raise APIError(
                "E_INVALID_ARG",
                "'customIcon' must be a string (<=200 chars) or null",
                source="sqlite",
            )
    if "enabled" in body and not isinstance(body["enabled"], bool):
        raise APIError("E_INVALID_ARG", "'enabled' must be a boolean", source="sqlite")
    if "privacyMaskEnabled" in body and not isinstance(body["privacyMaskEnabled"], bool):
        raise APIError(
            "E_INVALID_ARG", "'privacyMaskEnabled' must be a boolean", source="sqlite"
        )
    if "sortOrder" in body:
        sort_order = body["sortOrder"]
        if (
            isinstance(sort_order, bool)
            or not isinstance(sort_order, int)
            or not 0 <= sort_order <= _SORT_ORDER_CEILING
        ):
            raise APIError(
                "E_INVALID_ARG",
                f"'sortOrder' must be an integer in 0..{_SORT_ORDER_CEILING}",
                source="sqlite",
            )


@router.post(
    "/probe",
    response_model=SuccessEnvelope[LlmProviderProbeData],
    response_model_exclude_unset=True,
)
async def probe_provider_draft(
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """免落库（或复用已存密钥+自定义模型）连通性探活。归写面 = verify_local_token。"""
    body = body or {}
    unknown = set(body) - _PROBE_KEYS
    if unknown:
        raise APIError(
            "E_INVALID_ARG",
            f"unknown fields: {sorted(unknown)}",
            hint=f"allowed: {sorted(_PROBE_KEYS)}",
            source="sqlite",
        )
    store = ensure_seeded_store()
    prov: Optional[LlmProviderRow] = None
    if "providerId" in body and body["providerId"] is not None:
        pid = body["providerId"]
        if not isinstance(pid, str) or not pid.strip():
            raise APIError("E_INVALID_ARG", "'providerId' must be a non-empty string", source="sqlite")
        prov = _require_provider(store, pid.strip())

    protocol = body.get("protocol") if "protocol" in body else (prov.protocol if prov else None)
    if not isinstance(protocol, str) or protocol not in PROVIDER_PROTOCOLS:
        raise APIError(
            "E_INVALID_ARG",
            f"'protocol' must be one of {PROVIDER_PROTOCOLS}",
            source="sqlite",
        )
    raw_base = body["baseUrl"] if "baseUrl" in body else (prov.base_url if prov else "")
    if not isinstance(raw_base, str):
        raise APIError("E_INVALID_ARG", "'baseUrl' must be a string", source="sqlite")
    raw_key = body.get("apiKey")
    if raw_key is not None and not isinstance(raw_key, str):
        raise APIError("E_INVALID_ARG", "'apiKey' must be a string", source="sqlite")
    if raw_key:
        api_key = raw_key
    elif prov is not None:
        all_keys = store.get_provider_api_keys(prov.id)
        api_key = all_keys[0] if all_keys else ""
    else:
        api_key = ""

    headers = body.get("headers") if "headers" in body else (prov.headers if prov else None)
    if headers is not None and (
        not isinstance(headers, dict)
        or not all(isinstance(k, str) and isinstance(v, str) for k, v in headers.items())
    ):
        raise APIError("E_INVALID_ARG", "'headers' must be a flat string→string map", source="sqlite")

    model_id = body.get("modelId")
    if model_id is not None and not isinstance(model_id, str):
        raise APIError("E_INVALID_ARG", "'modelId' must be a string", source="sqlite")
    probe_model = model_id.strip() if isinstance(model_id, str) and model_id.strip() else None
    if probe_model is None and prov is not None:
        models = store.list_models(prov.id)
        probe_model = next((m.model_id for m in models if m.enabled), None) or (
            models[0].model_id if models else None
        )

    base = _resolve_base(protocol, raw_base)
    problem = (
        "base_url not configured for this provider" if not base else _outbound_base_problem(base)
    )
    if problem:
        best_effort_append_probe_log(
            provider_id=prov.id if prov else None,
            protocol=protocol,
            model=probe_model,
            kind="probe",
            ok=False,
            latency_ms=0,
            message=problem,
        )
        return success_payload(
            {"ok": False, "latencyMs": 0, "error": problem},
            request=request,
            source="upstream",
        )
    t0 = time.monotonic()
    try:
        error = await _probe_provider(
            protocol, base, api_key, probe_model, headers=headers
        )
    except Exception:  # noqa: BLE001 — 防御兜底；不 5xx
        error = "unexpected error during connectivity test"
    latency_ms = int((time.monotonic() - t0) * 1000)
    best_effort_append_probe_log(
        provider_id=prov.id if prov else None,
        protocol=protocol,
        model=probe_model,
        kind="probe",
        ok=(error is None),
        latency_ms=latency_ms,
        message=error,
    )
    return success_payload(
        {"ok": error is None, "latencyMs": latency_ms, "error": error},
        request=request,
        source="upstream",
    )


@router.put(
    "/reorder",
    response_model=SuccessEnvelope[LlmProvidersListData],
    response_model_exclude_unset=True,
)
async def reorder_providers(
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """按 ids 数组顺序批量更新 sortOrder（拖拽排序单次提交）。"""
    body = body or {}
    if set(body) - {"ids"}:
        raise APIError("E_INVALID_ARG", "body only accepts 'ids'", source="sqlite")
    ids = body.get("ids")
    if not isinstance(ids, list) or not all(isinstance(x, str) and x.strip() for x in ids):
        raise APIError("E_INVALID_ARG", "'ids' must be a list of non-empty strings", source="sqlite")
    store = ensure_seeded_store()
    rows = store.reorder_providers([x.strip() for x in ids])
    counts_map = store.model_counts_by_provider()
    last_tests = store.latest_tests_by_provider()
    return success_payload(
        {
            "providers": [
                _masked_provider_dict(store, p, counts_map.get(p.id, (0, 0)), last_tests)
                for p in rows
            ],
            "version": store.get_snapshot_version(),
        },
        request=request,
        source="sqlite",
    )


@router.post(
    "",
    response_model=SuccessEnvelope[LlmProviderDto],
    response_model_exclude_unset=True,
)
async def create_provider(
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """新建 provider。body: {id, protocol, displayName?, baseUrl?, apiKey?, extraApiKeys?,
    headers?, customIcon?, enabled?, sortOrder?}。apiKey 明文入参 → 落库即 Fernet 密文；响应恒掩码。
    严格 schema 见 ``_validate_provider_body``（终审 MEDIUM-4）。"""
    body = body or {}
    _validate_provider_body(body, allowed=_PROVIDER_CREATE_KEYS)
    provider_id = body.get("id")
    protocol = body.get("protocol")
    if not isinstance(provider_id, str) or not isinstance(protocol, str):
        raise APIError(
            "E_INVALID_ARG",
            "body must include string fields 'id' and 'protocol'",
            hint=f"protocol ∈ {PROVIDER_PROTOCOLS}",
            source="sqlite",
        )
    store = ensure_seeded_store()
    try:
        row = store.create_provider(
            provider_id,
            protocol=protocol,
            display_name=body.get("displayName") or "",
            base_url=body.get("baseUrl") or "",
            api_key=body.get("apiKey"),
            extra_api_keys=body.get("extraApiKeys"),
            headers=body.get("headers"),
            custom_icon=body.get("customIcon"),
            privacy_mask_enabled=body.get("privacyMaskEnabled", False),
            enabled=body.get("enabled", True),
            sort_order=body.get("sortOrder", 0),
        )
    except ProviderIdExistsError as exc:
        raise APIError("E_CONFLICT", str(exc), source="sqlite") from exc
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    return success_payload(_masked_provider_dict(store, row, (0, 0)), request=request, source="sqlite")


@router.patch(
    "/{provider_id}",
    response_model=SuccessEnvelope[LlmProviderDto],
    response_model_exclude_unset=True,
)
async def update_provider(
    provider_id: str,
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """部分更新（body 里出现的键才动）。``apiKey``：非空 str = 轮换；空串/null = 清除。
    ``extraApiKeys``：备用池覆盖。``headers``：全量替换；``headerPatch``：单键增删改。
    严格 schema 见 ``_validate_provider_body``（终审 MEDIUM-4）。"""
    body = body or {}
    _validate_provider_body(body, allowed=_PROVIDER_PATCH_KEYS)
    store = ensure_seeded_store()
    _require_provider(store, provider_id)
    kwargs: Dict[str, Any] = {}
    if "protocol" in body:
        kwargs["protocol"] = body["protocol"]
    if "displayName" in body:
        kwargs["display_name"] = body["displayName"]
    if "baseUrl" in body:
        kwargs["base_url"] = body["baseUrl"]
    if "apiKey" in body:
        kwargs["api_key"] = body["apiKey"]
    if "extraApiKeys" in body:
        kwargs["extra_api_keys"] = body["extraApiKeys"]
    if "headers" in body:
        kwargs["headers"] = body["headers"]
    if "headerPatch" in body:
        kwargs["header_patch"] = body["headerPatch"]
    if "customIcon" in body:
        kwargs["custom_icon"] = body["customIcon"]
    if "privacyMaskEnabled" in body:
        kwargs["privacy_mask_enabled"] = body["privacyMaskEnabled"]
    if "enabled" in body:
        kwargs["enabled"] = body["enabled"]
    if "sortOrder" in body:
        kwargs["sort_order"] = body["sortOrder"]
    try:
        row = store.update_provider(provider_id, **kwargs)
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    if row is None:
        raise APIError(
            "E_NOT_FOUND", f"llm provider not found: {provider_id!r}", source="sqlite"
        )
    return success_payload(_masked_provider_dict(store, row), request=request, source="sqlite")


@router.delete(
    "/{provider_id}",
    response_model=SuccessEnvelope[LlmDeletedItemData],
    response_model_exclude_unset=True,
)
async def delete_provider(
    provider_id: str,
    request: Request,
    _: None = Depends(verify_local_token),
):
    """删 provider（级联删其模型行）。``default`` 行禁删（legacy providerRef 落点）→ 400。"""
    store = ensure_seeded_store()
    try:
        removed = store.delete_provider(provider_id)
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    if not removed:
        raise APIError(
            "E_NOT_FOUND", f"llm provider not found: {provider_id!r}", source="sqlite"
        )
    return success_payload({"deleted": provider_id}, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# per-provider 模型发现（prd §4.4）
# ---------------------------------------------------------------------------


@router.get(
    "/{provider_id}/models",
    response_model=SuccessEnvelope[LlmProviderModelsData],
    response_model_exclude_unset=True,
)
async def list_provider_models(
    provider_id: str,
    request: Request,
    _: None = Depends(verify_cf_access),
):
    """provider 的模型列表（``llm_model`` 表）——**纯 SQLite 读，零上游外呼**（review 批2
    HIGH-2：cf_access 读端点不得驱动服务端出网/写表）。上游拉取拆去
    ``POST /{id}/models/refresh``（verify_local_token）。旧 ``?refresh=true`` 入参直接
    忽略（未声明的 query 参数 FastAPI 自然丢弃）——旧 UI 短暂共存期不 400。
    响应形状保持 {provider, models, fetchedNew:0, error:null}（消费端零改）。"""
    store = ensure_seeded_store()
    _require_provider(store, provider_id)
    models = [_model_dict(m) for m in store.list_models(provider_id)]
    return success_payload(
        {"provider": provider_id, "models": models, "fetchedNew": 0, "error": None},
        request=request,
        source="sqlite",
    )


@router.post(
    "/{provider_id}/models/refresh",
    response_model=SuccessEnvelope[LlmProviderModelsData],
    response_model_exclude_unset=True,
)
async def refresh_provider_models(
    provider_id: str,
    request: Request,
    _: None = Depends(verify_local_token),
):
    """按 protocol 拉上游 ``/models`` merge 进表（新 id source='fetched' enabled=0；
    **不覆盖** manual 行与已有 enabled 状态），再返回全量模型行。归写面 =
    verify_local_token（review 批2 HIGH-2：出网 + merge 写表，远程 CF 会话恒 403）。
    拉取失败 → 恒 200 + ``error`` 可读消息 + 现存行照常返回（中转不透传 /models 时
    走手动添加兜底）。响应形状与旧 ``GET ?refresh=true`` 一致。

    响应里带的元数据（display_name / context_window / max_output / capabilities）只来自
    **该 provider 自己的 ``/models``**（anthropic 与 openrouter 会给，见
    ``_parse_models_payload``），且只填 NULL 列 —— 用户手填过的值恒赢。此端点只在用户
    手动点「刷新」时出网；App 另有独立的云端目录更新通道，缓存/内置快照兜底，
    见 ``frontend/src/shared/modelCatalog/NOTICE.md``）。"""
    store = ensure_seeded_store()
    prov = _require_provider(store, provider_id)
    error: Optional[str] = None
    fetched_new = 0
    t0 = time.monotonic()
    base = _resolve_base(prov.protocol, prov.base_url)
    if not base:
        error = "base_url not configured for this provider"
    else:
        error = _outbound_base_problem(base)
    if error is None:
        all_keys = store.get_provider_api_keys(provider_id)
        api_key = all_keys[0] if all_keys else ""
        try:
            fetched = await _fetch_provider_models(
                prov.protocol, base, api_key, headers=prov.headers
            )
            fetched_new = store.merge_fetched_models(provider_id, fetched)
        except ValueError as exc:
            error = str(exc)
        except Exception:  # noqa: BLE001 — 防御兜底；不 5xx
            error = "unexpected error while fetching upstream models"
    latency_ms = int((time.monotonic() - t0) * 1000)
    best_effort_append_probe_log(
        provider_id=provider_id,
        protocol=prov.protocol,
        kind="models_refresh",
        ok=(error is None),
        latency_ms=latency_ms,
        message=error,
    )
    models = [_model_dict(m) for m in store.list_models(provider_id)]
    return success_payload(
        {"provider": provider_id, "models": models, "fetchedNew": fetched_new, "error": error},
        request=request,
        source="upstream",
    )


# ---------------------------------------------------------------------------
# model 行写面（P3：Settings 模型管理的启用勾选 / 手动添加 / maxOutput 编辑）。
# model_id 走 body/query 而非 path 段——OpenRouter 等家的 wire id 含 '/'（如
# 'openai/gpt-4o'），进 path 段会撞路由分段。
# ---------------------------------------------------------------------------

# model upsert 的入参约束（review 批2 MEDIUM-6：拒未知字段与隐式类型转换）。
_MODEL_UPSERT_KEYS = frozenset(
    {"id", "displayName", "groupName", "enabled", "capabilities", "maxOutput", "contextWindow"}
)
_CAPABILITY_KEYS = frozenset({"tools", "vision", "reasoning"})
_MAX_OUTPUT_CEILING = 2_000_000


@router.post(
    "/{provider_id}/models/batch",
    response_model=SuccessEnvelope[LlmProviderModelsBatchData],
    response_model_exclude_unset=True,
)
async def batch_update_provider_models(
    provider_id: str,
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """批量启停或清理未启用的拉取模型。body: {action, modelIds?}。"""
    body = body or {}
    unknown = set(body) - {"action", "modelIds"}
    if unknown:
        raise APIError("E_INVALID_ARG", f"unknown fields: {sorted(unknown)}", source="sqlite")
    action = body.get("action")
    if action not in ("enable", "disable", "clear_unenabled_fetched"):
        raise APIError(
            "E_INVALID_ARG",
            "'action' must be one of enable / disable / clear_unenabled_fetched",
            source="sqlite",
        )
    model_ids = body.get("modelIds")
    if model_ids is not None and (
        not isinstance(model_ids, list) or not all(isinstance(m, str) for m in model_ids)
    ):
        raise APIError("E_INVALID_ARG", "'modelIds' must be a list of strings", source="sqlite")
    store = ensure_seeded_store()
    _require_provider(store, provider_id)
    affected = store.batch_update_models(provider_id, action=action, model_ids=model_ids)
    models = [_model_dict(m) for m in store.list_models(provider_id)]
    return success_payload(
        {"provider": provider_id, "models": models, "affected": affected},
        request=request,
        source="sqlite",
    )


@router.put(
    "/{provider_id}/models",
    response_model=SuccessEnvelope[LlmModelDto],
    response_model_exclude_unset=True,
)
async def upsert_provider_model(
    provider_id: str,
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """model 行 upsert。body: {id, displayName?, groupName?, enabled?, capabilities?, maxOutput?, contextWindow?}。

    merge 语义：body 里出现的键才动，未出现的键保留现行值（store.upsert_model 是全字段
    覆盖 → 端点先读现行行回填，避免「勾启用」把 maxOutput/capabilities 清掉）。新行 =
    手动添加（source='manual'，enabled 缺省 True——owner 手动加模型就是为了用）。

    严格校验（MEDIUM-6）：未知顶层字段 400；``enabled`` 必须 bool（不收 "false"/1）；
    ``capabilities`` 只允许 tools/vision/reasoning 三键且值为 bool；``maxOutput`` 与
    ``contextWindow`` = null 或 1..2_000_000 正整数。
    """
    body = body or {}
    unknown = set(body) - _MODEL_UPSERT_KEYS
    if unknown:
        raise APIError(
            "E_INVALID_ARG",
            f"unknown fields: {sorted(unknown)}",
            hint=f"allowed: {sorted(_MODEL_UPSERT_KEYS)}",
            source="sqlite",
        )
    model_id = body.get("id")
    if not isinstance(model_id, str) or not model_id.strip():
        raise APIError("E_INVALID_ARG", "body must include string field 'id'", source="sqlite")
    model_id = model_id.strip()
    store = ensure_seeded_store()
    _require_provider(store, provider_id)
    existing = next(
        (m for m in store.list_models(provider_id) if m.model_id == model_id), None
    )

    def _pick(key: str, current: Any) -> Any:
        return body[key] if key in body else current

    display_name = _pick("displayName", existing.display_name if existing else None)
    if display_name is not None and not isinstance(display_name, str):
        raise APIError("E_INVALID_ARG", "'displayName' must be a string", source="sqlite")
    group_name = _pick("groupName", existing.group_name if existing else None)
    if group_name is not None and (not isinstance(group_name, str) or len(group_name) > 120):
        raise APIError("E_INVALID_ARG", "'groupName' must be a string (<=120 chars) or null", source="sqlite")
    enabled = _pick("enabled", existing.enabled if existing else True)
    if not isinstance(enabled, bool):
        raise APIError("E_INVALID_ARG", "'enabled' must be a boolean", source="sqlite")
    capabilities = _pick("capabilities", existing.capabilities if existing else None)
    if capabilities is not None:
        if not isinstance(capabilities, dict):
            raise APIError("E_INVALID_ARG", "'capabilities' must be an object", source="sqlite")
        if set(capabilities) - _CAPABILITY_KEYS or not all(
            isinstance(v, bool) for v in capabilities.values()
        ):
            raise APIError(
                "E_INVALID_ARG",
                f"'capabilities' allows only boolean keys {sorted(_CAPABILITY_KEYS)}",
                source="sqlite",
            )
    max_output = _pick("maxOutput", existing.max_output if existing else None)
    if max_output is not None and (
        isinstance(max_output, bool)
        or not isinstance(max_output, int)
        or not 1 <= max_output <= _MAX_OUTPUT_CEILING
    ):
        raise APIError(
            "E_INVALID_ARG",
            f"'maxOutput' must be null or an integer in 1..{_MAX_OUTPUT_CEILING}",
            source="sqlite",
        )
    context_window = _pick("contextWindow", existing.context_window if existing else None)
    if context_window is not None and (
        isinstance(context_window, bool)
        or not isinstance(context_window, int)
        or not 1 <= context_window <= _MAX_OUTPUT_CEILING
    ):
        raise APIError(
            "E_INVALID_ARG",
            f"'contextWindow' must be null or an integer in 1..{_MAX_OUTPUT_CEILING}",
            source="sqlite",
        )
    try:
        row = store.upsert_model(
            provider_id,
            model_id,
            display_name=display_name,
            group_name=group_name,
            enabled=enabled,
            capabilities=capabilities,
            max_output=max_output,
            context_window=context_window,
            source=existing.source if existing else "manual",
        )
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    return success_payload(_model_dict(row), request=request, source="sqlite")


@router.delete(
    "/{provider_id}/models",
    response_model=SuccessEnvelope[LlmDeletedItemData],
    response_model_exclude_unset=True,
)
async def delete_provider_model(
    provider_id: str,
    request: Request,
    model_id: str = Query(..., alias="modelId"),
    _: None = Depends(verify_local_token),
):
    """删一个 model 行（query ``modelId``，理由同上——wire id 可含 '/'）。缺行 → 404。"""
    store = ensure_seeded_store()
    _require_provider(store, provider_id)
    if not store.delete_model(provider_id, model_id):
        raise APIError(
            "E_NOT_FOUND",
            f"model not found: {model_id!r} (provider {provider_id!r})",
            source="sqlite",
        )
    return success_payload({"deleted": model_id}, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# 连通性测试（prd §4.5：Settings 编辑面的 check 按钮）
# ---------------------------------------------------------------------------


@router.post(
    "/{provider_id}/test",
    response_model=SuccessEnvelope[LlmProviderProbeData],
    response_model_exclude_unset=True,
)
async def test_provider(
    provider_id: str,
    request: Request,
    body: Optional[Dict[str, Any]] = None,
    _: None = Depends(verify_local_token),
):
    """连通性测试：先试 models 端点，404 再发 max_tokens=1 最小补全。可选传 ``{modelId}`` 指定探测模型。恒 200，
    data = {ok, latencyMs, error?}（error 可读、不泄 key）。"""
    if body:
        unknown = set(body) - {"modelId"}
        if unknown:
            raise APIError("E_INVALID_ARG", f"unknown fields: {sorted(unknown)}", source="sqlite")
        if "modelId" in body and body["modelId"] is not None and not isinstance(body["modelId"], str):
            raise APIError("E_INVALID_ARG", "'modelId' must be a string", source="sqlite")
    store = ensure_seeded_store()
    prov = _require_provider(store, provider_id)
    base = _resolve_base(prov.protocol, prov.base_url)
    problem = (
        "base_url not configured for this provider" if not base else _outbound_base_problem(base)
    )
    if problem:
        best_effort_append_probe_log(
            provider_id=provider_id,
            protocol=prov.protocol,
            kind="test",
            ok=False,
            latency_ms=0,
            message=problem,
        )
        return success_payload(
            {"ok": False, "latencyMs": 0, "error": problem},
            request=request,
            source="upstream",
        )
    all_keys = store.get_provider_api_keys(provider_id)
    api_key = all_keys[0] if all_keys else ""
    explicit_model = (
        body.get("modelId").strip()
        if body and isinstance(body.get("modelId"), str) and body.get("modelId").strip()
        else None
    )
    models = store.list_models(provider_id)
    probe_model = explicit_model or next((m.model_id for m in models if m.enabled), None) or (
        models[0].model_id if models else None
    )
    t0 = time.monotonic()
    try:
        error = await _probe_provider(
            prov.protocol, base, api_key, probe_model, headers=prov.headers
        )
    except Exception:  # noqa: BLE001 — 防御兜底；不 5xx（error 恒可读）
        error = "unexpected error during connectivity test"
    latency_ms = int((time.monotonic() - t0) * 1000)
    best_effort_append_probe_log(
        provider_id=provider_id,
        protocol=prov.protocol,
        model=probe_model,
        kind="test",
        ok=(error is None),
        latency_ms=latency_ms,
        message=error,
    )
    return success_payload(
        {"ok": error is None, "latencyMs": latency_ms, "error": error},
        request=request,
        source="upstream",
    )
