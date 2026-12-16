"""reports 路由 — /api/reports/* + /api/report-agents/* (V2.1 远程 Agent 报告 + 配置)。

镜像本地 Electron IPC ``handlers/report.ts``（report:list/get/getConfig/setConfig/
runNow/delete），但 **in-process 复用 ``ReportStore`` + ``src/reports/wire.py``**
（不 fork CLI，照 service-layer 范式）。读形状投影 + config patch 规范化的单一真源
= ``src/reports/wire.py``（CLI + serve-api 共用，避免两份手抄）。

**修「本地 /agents 列表慢」根因**：getConfig 经 ``wire.resolve_agent`` in-process
回填默认 prompt（``get_default_prompt``，~ms），取代旧 ``report.ts`` fork CLI
``report config-get``（冷启 ~759ms+）。本地 ``report.ts`` getConfig 改走本端点。

鉴权：所有端点 ``Depends(verify_cf_access)``（远程 CF Access / 本地 token）。report
写不涉及 outbox / pm2，直接 ReportStore。形状权威 = 前端 ``ReportListItem`` /
``ReportDetail`` / ``ReportAgentConfig`` / ``ReportRunResult``（``types.ts``）。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, Optional, Union

from fastapi import APIRouter, Depends, Query, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_report_store
from src.api.schemas import (
    AgentPluginImportExportData,
    CustomAgentRunEnqueueData,
    ProjectProgressRunItemData,
    ReportAgentConfigData,
    ReportDeleteData,
    ReportDetailData,
    ReportListItemData,
    ReportRunNowData,
    SuccessEnvelope,
)
from src.reports import wire
from src.reports.store import ReservedAgentIdError

router = APIRouter(prefix="/api", tags=["reports"])


def _custom_agents_enabled() -> bool:
    """读 ``MAILAGENT_CUSTOM_AGENTS_ENABLED``（S5 custom agent 产品面门控）。异常 → fail-closed False。

    与 ``agent_runs._custom_agents_enabled`` 同形（thin config 读, 刻意不跨 router import 私有函数）。
    off → create/run-now 的 custom 分支拒收 = flag-off 字节级维持今日行为。
    """
    from src.api.deps import get_settings

    try:
        return bool(get_settings().custom_agents_enabled)
    except Exception:  # noqa: BLE001 — 配置读失败 → 保守当 feature off
        return False


def _require_agent_plugins() -> None:
    from src.skills.flags import agent_plugins_enabled

    if not agent_plugins_enabled():
        raise APIError(
            "E_NOT_FOUND", "agent plugins feature is disabled", http_status=404, source="sqlite"
        )


# ============================================================
# report 产物（读 + 删）
# ============================================================
@router.post(
    "/reports/custom",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReportDetailData],
    response_model_exclude_unset=True,
)
async def write_custom_report(request: Request, body: Optional[dict[str, Any]] = None):
    """Persist a local ReportDoc artifact created by the gateway ``report_write`` tool."""
    from src.reports.models import (
        MANUAL_CHAT_REPORT_AGENT_ID,
        header,
        validate_report_blocks,
    )

    raw = body or {}
    agent_id = str(raw.get("agentId") or raw.get("agent_id") or "").strip()
    title = str(raw.get("title") or "").strip()
    mode = str(raw.get("mode") or "new")
    model = str(raw.get("model") or "custom-agent").strip() or "custom-agent"
    if not agent_id or len(agent_id) > 128:
        raise APIError("E_INVALID_ARG", "agentId is required (max 128 chars)", source="sqlite")
    # 归属校验：真实 agent 行，或 manual chat 的哨兵作者。少了这条，任意字符串都能造出一份
    # 归属于「不存在的 agent」的报告 —— Reports tab 会把它按 agent 分组并显示裸 id，且该组
    # 永远没有对应的 agent 配置可点进去。
    if agent_id != MANUAL_CHAT_REPORT_AGENT_ID and get_report_store().get_agent(agent_id) is None:
        raise APIError(
            "E_INVALID_ARG",
            f"agentId {agent_id!r} is not a known agent",
            source="sqlite",
        )
    if not title or len(title) > 200:
        raise APIError("E_INVALID_ARG", "title is required (max 200 chars)", source="sqlite")
    if mode not in ("new", "replace"):
        raise APIError("E_INVALID_ARG", "mode must be new|replace", source="sqlite")
    try:
        blocks = validate_report_blocks(raw.get("blocks"))
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    if not blocks or blocks[0].get("type") != "header":
        blocks.insert(0, header(title))
    # Preserve readable fallbacks for older frontends whose UnknownBlock only knows title/text.
    for block in blocks:
        if block.get("type") in ("progress", "metric_delta") and not block.get("title"):
            block["title"] = block.get("label") or title
        if block.get("type") == "image" and not block.get("title"):
            block["title"] = block.get("caption") or block.get("alt") or title
    row = get_report_store().write_custom_report(
        agent_id=agent_id,
        title=title,
        blocks=blocks,
        mode=mode,
        model=model,
    )
    return success_payload(wire.report_to_detail(row), request=request, source="sqlite")


@router.get(
    "/reports",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[list[ReportListItemData]],
    response_model_exclude_unset=True,
)
async def list_reports(
    request: Request,
    cadence: Optional[str] = Query(None),
    agent_id: Optional[str] = Query(None, alias="agentId"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    """报告列表（不含 blocks_json）。镜像 report:list → ReportListItem[]。

    task 07-21：meta 加 ``total``（同 cadence/agent_id filter 的 COUNT(*)，一次额外查询）+
    ``limit``/``offset`` 回显 —— 前端据此判断 hasMore / 展示总数，``data`` 形状不变（向后兼容）。
    """
    store = get_report_store()
    rows = store.list_reports(cadence=cadence, agent_id=agent_id, limit=limit, offset=offset)
    items = [wire.report_to_list_item(r) for r in rows]
    total = store.count_reports(cadence=cadence, agent_id=agent_id)
    return success_payload(
        items,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "total": total, "limit": limit, "offset": offset},
    )


@router.get(
    "/reports/{report_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReportDetailData],
    response_model_exclude_unset=True,
)
async def get_report(request: Request, report_id: str):
    """单份报告详情（含 blocks_json → doc）。镜像 report:get → ReportDetail。404 当不存在。"""
    store = get_report_store()
    row = store.get_report(report_id)
    if row is None:
        raise APIError("E_NOT_FOUND", f"report {report_id!r} not found", source="sqlite")
    return success_payload(wire.report_to_detail(row), request=request, source="sqlite")


@router.delete(
    "/reports/{report_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReportDeleteData],
    response_model_exclude_unset=True,
)
async def delete_report(request: Request, report_id: str):
    """删一份报告（写）。镜像 report:delete → {deleted}。404 当不存在。"""
    store = get_report_store()
    if not store.delete_report(report_id):
        raise APIError("E_NOT_FOUND", f"report {report_id!r} not found", source="sqlite")
    return success_payload({"deleted": report_id}, request=request, source="sqlite")


# ============================================================
# report_agent 配置（读 + 改 + 跑）
# ============================================================
@router.get(
    "/report-agents",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[Union[ReportAgentConfigData, list[ReportAgentConfigData]]],
    response_model_exclude_unset=True,
)
async def get_config(
    request: Request,
    agent_id: Optional[str] = Query(None, alias="agentId"),
):
    """agent 配置（in-process resolve，含默认 prompt）。镜像 report:getConfig →
    ReportAgentConfig[]。无 agentId 返回全部。"""
    store = get_report_store()
    if agent_id:
        agent = store.get_agent(agent_id)
        if agent is None:
            raise APIError(
                "E_NOT_FOUND", f"report_agent {agent_id!r} not found", source="sqlite"
            )
        return success_payload(wire.resolve_agent(agent), request=request, source="sqlite")
    agents = [wire.resolve_agent(a) for a in store.list_agents()]
    return success_payload(
        agents, request=request, source="sqlite", meta_extra={"count": len(agents)}
    )


@router.post(
    "/report-agents",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReportAgentConfigData],
    response_model_exclude_unset=True,
)
async def create_agent(request: Request, body: Optional[dict[str, Any]] = None):
    """新建一个 agent（写）。type 多态（'report' / 'search' / 'preprocess' / 'custom'）。body =
    {id, type?, title?, enabled?, model?, prompt?, tools_json?}（tools_json 为数组）→
    ReportAgentConfig。id 冲突 → 409 E_CONFLICT。

    S5：``type='custom'`` 受 ``MAILAGENT_CUSTOM_AGENTS_ENABLED`` 门控——flag off 时 custom 不在
    白名单 = 维持今日 E_INVALID_ARG 拒收（字节级不变）。flag on 时对 create payload 里的 trigger
    深校验（``validate_agent_config_patch``；NULL/缺 = 草稿态, 允许），并持久化 v30 三字段（若带）。
    """
    raw = body or {}
    agent_id = str(raw.get("id") or "").strip()
    if not agent_id:
        raise APIError("E_INVALID_ARG", "id is required", source="sqlite")
    agent_type = str(raw.get("type") or "report")
    # custom 分支仅在 flag on 时进白名单（off → 落到今日的 E_INVALID_ARG 拒收, 字节级不变）。
    allowed_types = ["report", "search", "preprocess"]
    if _custom_agents_enabled():
        allowed_types.append("custom")
    if agent_type not in allowed_types:
        raise APIError(
            "E_INVALID_ARG",
            f"type must be {'|'.join(allowed_types)}, got {agent_type!r}",
            source="sqlite",
        )
    # custom：**在 store.create_agent 之前**深校验 + 结构转换 v30 三字段——trigger 深校验（坏
    # cron/未知 kind/超长 pattern → 400，给 owner 反馈；NULL/缺 = 草稿态放行）+ tool_policy/budget
    # 结构闸（config_patch_to_db 非 dict → ValueError → 400）。放建行前 = 任何坏配置拒收且**不建
    # 行**（create 端点原子性；否则坏 tool_policy/budget 会在建行之后才 400 留下孤儿草稿行）。转换
    # 结果留到建行后 update 落库（store.create_agent 不接受这三列）。
    create_patch: Optional[dict[str, Any]] = None
    description_value: Optional[str] = None
    if "description" in raw:
        try:
            description_value = wire.config_patch_to_db(
                {"description": raw["description"]}
            )["description"]
        except ValueError as exc:
            raise APIError("E_INVALID_ARG", str(exc), source="sqlite")
    if agent_type == "custom":
        from src.agents.trigger import normalize_agent_config_patch

        try:
            normalized_raw = normalize_agent_config_patch(raw, agent_type="custom")
            patch_raw = {
                k: normalized_raw[k]
                for k in ("trigger", "tool_policy", "budget")
                if k in normalized_raw
            }
            if patch_raw:
                create_patch = wire.config_patch_to_db(patch_raw)
        except ValueError as exc:
            raise APIError("E_INVALID_ARG", str(exc), source="sqlite")
    tools = raw.get("tools_json")
    tools_json = (
        json.dumps(tools, ensure_ascii=False) if isinstance(tools, list) else None
    )
    store = get_report_store()
    try:
        agent = store.create_agent(
            agent_id,
            type=agent_type,
            title=raw.get("title"),
            description=description_value,
            enabled=bool(raw.get("enabled", False)),
            model=raw.get("model"),
            prompt=raw.get("prompt"),
            tools_json=tools_json,
        )
    except ReservedAgentIdError as exc:
        # 保留字（主 agent 的群成员 id）不是「冲突」——库里没有这行，是这个 id 本身不许用。
        # 必须排在下面的 ValueError 之前：ReservedAgentIdError 是它的子类。
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite")
    except ValueError as exc:
        raise APIError("E_CONFLICT", str(exc), http_status=409, source="sqlite")
    # custom：v30 三字段（已在建行前深校验+转换）经 update 落库——store.create_agent 不接受这三列，
    # 单独 update，避免「带 trigger 建 agent」时静默丢弃。单源复用 set_config 的规范化（wire）。
    if create_patch:
        agent = store.update_agent(agent_id, create_patch) or agent
    return success_payload(wire.resolve_agent(agent), request=request, source="sqlite")


@router.post(
    "/report-agents/import",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[AgentPluginImportExportData],
    response_model_exclude_unset=True,
)
async def import_agent(request: Request, body: Optional[dict[str, Any]] = None):
    _require_agent_plugins()
    if not _custom_agents_enabled():
        raise APIError("E_NOT_FOUND", "custom agents feature is disabled", http_status=404, source="sqlite")
    from src.agents.plugin_compat import import_custom_agent

    try:
        result = import_custom_agent(body or {}, get_report_store())
    except KeyError as exc:
        raise APIError("E_NOT_FOUND", f"unknown agent template: {exc.args[0]}", http_status=404, source="sqlite") from exc
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), http_status=400, source="sqlite") from exc
    return success_payload(result, request=request, source="sqlite")


@router.get(
    "/report-agents/{agent_id}/export",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[AgentPluginImportExportData],
    response_model_exclude_unset=True,
)
async def export_agent(request: Request, agent_id: str):
    _require_agent_plugins()
    if not _custom_agents_enabled():
        raise APIError("E_NOT_FOUND", "custom agents feature is disabled", http_status=404, source="sqlite")
    row = get_report_store().get_agent(agent_id)
    if row is None or row.get("type") != "custom":
        raise APIError("E_NOT_FOUND", f"custom agent {agent_id!r} not found", http_status=404, source="sqlite")
    from src.agents.plugin_compat import export_custom_agent

    return success_payload(export_custom_agent(row), request=request, source="sqlite")


@router.put(
    "/report-agents/{agent_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReportAgentConfigData],
    response_model_exclude_unset=True,
)
async def set_config(request: Request, agent_id: str, body: Optional[dict[str, Any]] = None):
    """部分更新 agent 配置（写）。镜像 report:setConfig。body = friendly patch
    （ReportConfigPatch）→ ReportAgentConfig。"""
    raw = body or {}
    # S4: 保存时深校验 custom agent trigger（坏 cron/未知 kind/超长 pattern → 400，给 owner 反馈；
    # 运行时 worker/dispatch 仍 fail-closed 双保险）。TriggerValidationError 是 ValueError 子类。
    from src.agents.trigger import normalize_agent_config_patch
    store = get_report_store()
    existing = store.get_agent(agent_id)
    if existing is None:
        raise APIError("E_NOT_FOUND", f"report_agent {agent_id!r} not found", source="sqlite")
    try:
        if existing.get("type") in ("contact_profile", "contact_governance"):
            normalized_raw = dict(raw)
        else:
            normalized_raw = normalize_agent_config_patch(
                raw,
                stored_trigger=existing.get("trigger_json"),
                agent_type=existing.get("type"),
            )
        db_patch = wire.config_patch_to_db(normalized_raw)
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite")
    updated = store.update_agent(agent_id, db_patch)
    if existing.get("type") == "contact_governance" and updated is not None:
        from src.contacts.governance import auto_adopt_pending_suggestions
        from src.contacts.governance_config import get_contact_governance_agent_config

        if get_contact_governance_agent_config(str(store.db_path)).auto_adopt:
            await asyncio.to_thread(auto_adopt_pending_suggestions, str(store.db_path))
    return success_payload(
        wire.resolve_agent(updated) if updated else {}, request=request, source="sqlite"
    )


@router.delete(
    "/report-agents/{agent_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReportDeleteData],
    response_model_exclude_unset=True,
)
async def delete_agent(request: Request, agent_id: str):
    """删一行 agent 配置（写）。镜像 IPC report:deleteAgent → {deleted}。404 当不存在。

    S5 级联（ADR-004 §3.3 ④，codex P1-5）：随删该 agent 的 per-agent policy_rules
    （agent_config.db）—— 悬空规则匹配不到 run，但会在 Settings 留鬼行。best-effort：
    agent_config.db 不可得（裸 worktree）不阻断删除本体。"""
    store = get_report_store()
    if not store.delete_agent(agent_id):
        raise APIError("E_NOT_FOUND", f"report_agent {agent_id!r} not found", source="sqlite")
    try:
        from src.agent_config.store import get_agent_config_store

        get_agent_config_store().delete_policy_rules_for_agent(agent_id)
    except Exception:  # noqa: BLE001 — 级联清理 best-effort，不阻断删除
        pass
    return success_payload({"deleted": agent_id}, request=request, source="sqlite")


@router.post(
    "/report-agents/{agent_id}/run",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[Union[CustomAgentRunEnqueueData, ReportRunNowData]],
    response_model_exclude_unset=True,
)
async def run_now(request: Request, agent_id: str, body: Optional[dict[str, Any]] = None):
    """立即触发一次 agent run（写）。type 分流：

    - ``report`` → 同步 in-process 生成一份报告（路径 B，report 专属，**冻结不扩权**）。镜像
      report:runNow → ReportRunResult。body 可含 {cadence}。
    - ``custom`` → S4 enqueue（``run_queue.enqueue_agent_run`` → AgentRunWorker 认领 → gateway
      headless drain）。幂等键 ``agent_run:{id}:manual:{uuid}``，受 runs/day 门 + budget；返回
      {jobId, skipped}。每日上限命中也写可见 skipped run。**绝不**沿路径 B（tests/agents 有
      tripwire 守）。flag off → 拒收（S4 纪律）。
    - 其它（search/preprocess）→ 拒（manual run 仅 report/custom）。
    """
    opts = body or {}
    store = get_report_store()
    agent = store.get_agent(agent_id)
    if agent is None:
        raise APIError("E_NOT_FOUND", f"report_agent {agent_id!r} not found", source="sqlite")
    agent_type = agent.get("type", "report")

    if agent_type == "custom":
        # flag off → 拒收（对齐 S4 端点纪律；正常态下 custom agent 应在 flag on 时才被创建）。
        if not _custom_agents_enabled():
            raise APIError(
                "E_INVALID_ARG", "custom agents feature is disabled", source="sqlite"
            )
        from src.agents.run_queue import enqueue_manual_agent_run
        from src.api.deps import get_job_repo

        # 手动触发的入队语义（trigger_kind / 随机幂等键 / runs/day 门）见 enqueue_manual_agent_run。
        queued = enqueue_manual_agent_run(
            get_job_repo(), agent_id=agent_id, budget_json=agent.get("budget_json")
        )
        return success_payload(
            {
                "jobId": queued["job_id"],
                "agentId": agent_id,
                "wasCreated": queued["was_created"],
                "skipped": queued["skipped"],
            },
            request=request,
            source="sqlite",
        )

    if agent_type != "report":
        raise APIError(
            "E_INVALID_ARG",
            f"agent {agent_id!r} is type {agent_type!r};"
            " manual run is report/custom only",
            source="sqlite",
        )

    # ── report 路径 B（同步 in-process 生成，report-only 冻结）─────────────────────
    cadence = opts.get("cadence")
    if cadence is not None and cadence not in ("daily", "weekly", "monthly"):
        raise APIError(
            "E_INVALID_ARG", "cadence must be daily | weekly | monthly", source="sqlite"
        )
    # --cadence 覆盖：在副本里改 schedule_json 的 cadence（不落库），对齐 CLI report run。
    # kind:'schedule' 新形状下 cadence_of 以 rule.freq 为权威 → 走共享 helper 一起覆写。
    if cadence is not None:
        from src.reports.store import agent_with_cadence_override

        agent = agent_with_cadence_override(agent, cadence)

    try:
        rid = await asyncio.to_thread(_run_report_once_sync, store, store.db_path, agent)
    except Exception as exc:  # noqa: BLE001 — 兜底成结构化 API error
        raise APIError("E_LLM_FAILED", f"report generation failed: {exc}", source="cli")

    row = store.get_report(rid) or {}
    return success_payload(
        {
            "report_id": rid,
            "status": row.get("status", "unknown"),
            "headline": row.get("headline") or "",
            "cadence": row.get("cadence"),
            "report_date": row.get("report_date"),
            "error": row.get("error"),
        },
        request=request,
        source="cli",
    )


def _run_report_once_sync(store: Any, db_path: str, agent: dict) -> str:
    """同步包装 ``run_report_once``（独立 event loop，与 CLI ``asyncio.run`` 一致）。"""
    from src.reports.worker import run_report_once

    return asyncio.run(run_report_once(store=store, db_path=db_path, agent=agent))


# ============================================================
# 项目周报同步执行历史（读，v1.3.0 dogfood R5）
# ============================================================
def _project_progress_run_item(rec: Any) -> dict[str, Any]:
    """``ProjectProgressSyncRecord`` → 前端 ``ProjectProgressRunItem`` 投影。

    只暴露历史卡需要的字段（状态 / 时间 / 错误 / 邮件标识 / 项目计数）；时间戳保持
    Unix 秒（前端 fmtTime 自适应秒/毫秒）。custom agent 的 async_jobs run 历史体系刻意不复用
    —— 项目周报是确定性 Python 直调、自有 status 词表（processing/completed/failed/skipped）。
    """
    return {
        "internalId": rec.email_internal_id,
        "subject": rec.email_subject,
        "weekTag": rec.week_tag,
        "filename": rec.xlsx_filename,
        "status": rec.status,
        "error": rec.error,
        "startedAt": rec.started_at,
        "completedAt": rec.completed_at,
        "projectsTotal": rec.projects_total,
        "projectsCreated": rec.projects_created,
        "projectsUpdated": rec.projects_updated,
        "projectsFailed": rec.projects_failed,
    }


@router.get(
    "/project-progress/runs",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[list[ProjectProgressRunItemData]],
    response_model_exclude_unset=True,
)
async def list_project_progress_runs(
    request: Request,
    limit: int = Query(20, ge=1, le=100),
):
    """项目周报同步的近期执行记录（读）。包 ``ProjectProgressSyncStore.list_recent``；
    按 completed_at/started_at 倒序。抽屉「执行历史」区数据源。"""
    from src.api.deps import get_project_progress_store

    store = get_project_progress_store()
    rows = store.list_recent(limit=limit)
    items = [_project_progress_run_item(r) for r in rows]
    return success_payload(
        items, request=request, source="sqlite", meta_extra={"count": len(items)}
    )
