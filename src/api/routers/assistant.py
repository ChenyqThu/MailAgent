"""助手主动层的 REST 面（阶段 2 契约 9.4）：建议的三个出口、快速添加、主动层设置、简报、状态、度量；
阶段 5 的在场上报、补课和托盘用的汇总（阶段 5 契约 3.1、3.4）；助手写好的回信的发送、撤回和作废。

建议的写入全部经 `MatterSuggestionService`，它自己在提交后发 `assistant.changed`，这里不再发。
幂等以服务层由建议 id 推出的键为准（契约 4.3），``mutation.idempotency_key`` 在这三个出口上不参与。

鉴权 ``verify_cf_access``，同 ``/api/decisions``、``/api/notifications``。
"""

from __future__ import annotations

import asyncio
import re
import time
from datetime import date
from functools import lru_cache
from typing import Any, Callable, Mapping

from fastapi import APIRouter, Depends, Query, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.schemas import SuccessEnvelope
from src.api.schemas.assistant import (
    AmbientData,
    AssistantActivityData,
    BriefData,
    BriefSeenData,
    CatchUpSeenData,
    ItemDraftData,
    ItemDraftSendRequest,
    PresenceReportData,
    PresenceReportRequest,
    ProactiveMetricsData,
    ProactiveSettingsDto,
    ProactiveStatusData,
    QuickAddData,
    QuickAddRequest,
    SuggestionMutationData,
    SuggestionStartRequest,
)
from src.api.schemas.matters import MutationOnly
from src.chat.db import resolve_ai_chat_db_path
from src.decisions.read_model import suggestion_cards
from src.events.publisher import safe_publish
from src.matters.item_draft_send import drop_draft, send_draft, settle_draft, undo_send
from src.matters.quick_add import quick_add as run_quick_add
from src.matters.repository import MatterRepository
from src.matters.service import Actor, MatterError
from src.matters.suggestions import MatterSuggestionService
from src.proactive import presence, runs
from src.proactive.activity import build_activity
from src.proactive.brief import read_brief
from src.proactive.clock import local_day, next_brief_at, settings_zone
from src.proactive.metrics import METRICS_MAX_DAYS, build_metrics, build_status
from src.proactive.settings import load_proactive_settings, save_proactive_settings

router = APIRouter(
    prefix="/api/assistant",
    tags=["assistant"],
    dependencies=[Depends(verify_cf_access)],
)

_USER = Actor(kind="user", actor_id=None)


@lru_cache(maxsize=4)
def _build_suggestion_service(db_path: str) -> MatterSuggestionService:
    """同 `matters.py:_build_matter_service`：缓存对象不缓存连接。"""
    return MatterSuggestionService(MatterRepository(db_path))


def get_suggestion_service(settings=Depends(get_settings)) -> MatterSuggestionService:
    return _build_suggestion_service(str(settings.sync_store_db_path))


def _call(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    try:
        return fn(*args, **kwargs)
    except MatterError as exc:
        raise APIError(
            exc.code, exc.message, hint=exc.hint, source="sqlite", data=exc.data
        ) from exc


def suggestion_dto(row: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "kind": row["kind"],
        "state": row["state"],
        "found_by": row["found_by"],
        "matter_public_id": row["matter_public_id"],
        "title": row["title"],
        "why": row["why"],
        "next_step": row["next_step"],
        "new_matter_title": row["new_matter_title"],
        "urgency": row["urgency"],
        "proposed_owner": row["proposed_owner"],
        "source_kind": row["source_kind"],
        "later_until_ms": row["later_until"],
        "started_owner": row["started_owner"],
        "started_item_id": row["started_item_id"],
        "started_matter_public_id": row["started_matter_public_id"],
        "started_dispatch_id": row["started_dispatch_id"],
        "resolved_at_ms": row["resolved_at"],
        "created_at_ms": row["created_at"],
        "updated_at_ms": row["updated_at"],
    }


async def _mutate(request: Request, fn: Callable[..., Any], *args: Any, **kwargs: Any):
    # 「开始」会建事项、行动项并派发，都是阻塞的 sqlite 调用，放线程池（契约 9.1）。
    result = await asyncio.to_thread(_call, fn, *args, **kwargs)
    data = {**result, "suggestion": suggestion_dto(result["suggestion"])}
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/suggestions/{suggestion_id}/start",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def start_suggestion(
    suggestion_id: int,
    body: SuggestionStartRequest,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    return await _mutate(
        request, service.start_suggestion, suggestion_id, owner=body.owner, actor=_USER
    )


@router.post(
    "/suggestions/{suggestion_id}/later",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def later_suggestion(
    suggestion_id: int,
    body: MutationOnly,
    request: Request,
    settings=Depends(get_settings),
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    # 只有牌堆的「放一边」调用，落点固定是下一个本地日的简报时刻（契约 4.3）。
    proactive = await asyncio.to_thread(
        load_proactive_settings, str(settings.sync_store_db_path)
    )
    later_until_ms = next_brief_at(int(time.time() * 1000), proactive)
    return await _mutate(
        request,
        service.later_suggestion,
        suggestion_id,
        later_until_ms=later_until_ms,
        actor=_USER,
    )


@router.post(
    "/suggestions/{suggestion_id}/decline",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def decline_suggestion(
    suggestion_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    return await _mutate(request, service.decline_suggestion, suggestion_id, actor=_USER)


@router.post(
    "/suggestions/{suggestion_id}/organize",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def organize_suggestion(
    suggestion_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    """接受整理收集箱的提议。返回的 `matter` 是新事项；有任务移不走时 409 `E_ITEM_MOVE_BLOCKED`。"""
    return await _mutate(request, service.organize_suggestion, suggestion_id, actor=_USER)


@router.post(
    "/suggestions/{suggestion_id}/undo",
    response_model=SuccessEnvelope[SuggestionMutationData],
)
async def undo_suggestion(
    suggestion_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    """撤销已经开始的建议，助手自己开始的也一样；整理提议是把任务移回收集箱。"""
    return await _mutate(request, service.undo_suggestion, suggestion_id, actor=_USER)


async def _item_draft(request: Request, fn: Callable[..., Any], *args: Any, **kwargs: Any):
    data = await asyncio.to_thread(_call, fn, *args, **kwargs)
    return success_payload(data, request=request, source="sqlite")


@router.post("/item-drafts/{draft_id}/send", response_model=SuccessEnvelope[ItemDraftData])
async def send_item_draft(
    draft_id: int,
    body: ItemDraftSendRequest,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    """发送助手写好的回信：进 10 秒延迟队列。不能发时 409，``data.reason`` 是原因。

    🔴 只给界面上的「发送」用，不做成模型工具，也不进对外 MCP。"""
    return await _item_draft(request, send_draft, service, draft_id, body=body.body)


@router.post("/item-drafts/{draft_id}/undo", response_model=SuccessEnvelope[ItemDraftData])
async def undo_item_draft_send(
    draft_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    """窗口内撤回，草稿回到等发送。"""
    return await _item_draft(request, undo_send, service, draft_id)


@router.post("/item-drafts/{draft_id}/settle", response_model=SuccessEnvelope[ItemDraftData])
async def settle_item_draft(
    draft_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    """窗口过后问结果。发出了就顺手把任务标完成，不等后台循环。"""
    return await _item_draft(request, settle_draft, service, draft_id)


@router.post("/item-drafts/{draft_id}/drop", response_model=SuccessEnvelope[ItemDraftData])
async def drop_item_draft(
    draft_id: int,
    body: MutationOnly,
    request: Request,
    service: MatterSuggestionService = Depends(get_suggestion_service),
):
    """不用这份回信，任务不动。"""
    return await _item_draft(request, drop_draft, service, draft_id)


@router.post("/quick-add", response_model=SuccessEnvelope[QuickAddData])
async def quick_add(body: QuickAddRequest, request: Request, settings=Depends(get_settings)):
    """把一段话拆成建议。只落成建议，不执行动作；不占主动预算，暂停时照常可用（契约 10.6）。
    ``mutation.idempotency_key`` 在这里参与重放：同键同文本原样返回，同键不同文本 409。"""
    db_path = str(settings.sync_store_db_path)
    try:
        outcome = await run_quick_add(
            db_path,
            body.text,
            idempotency_key=body.mutation.idempotency_key,
            now_ms=_now_ms(),
        )
    except MatterError as exc:
        raise APIError(exc.code, exc.message, source="sqlite") from exc
    items = await asyncio.to_thread(suggestion_cards, db_path, outcome.suggestion_ids)
    data = {
        "run_id": outcome.run_id,
        "fallback": outcome.fallback,
        "fallback_reason": outcome.fallback_reason,
        "items": items,
    }
    return success_payload(data, request=request, source="sqlite")


@router.get("/settings", response_model=SuccessEnvelope[ProactiveSettingsDto])
async def get_proactive_settings(request: Request, settings=Depends(get_settings)):
    data = await asyncio.to_thread(load_proactive_settings, str(settings.sync_store_db_path))
    return success_payload(data, request=request, source="sqlite")


@router.put("/settings", response_model=SuccessEnvelope[ProactiveSettingsDto])
async def update_proactive_settings(
    request: Request,
    body: dict[str, Any],
    settings=Depends(get_settings),
):
    """部分补丁，返回合并后的全量。不用逐字段的请求模型：取值和跨键约束只在
    `sanitize_proactive_settings` 的严格模式里判一次，请求模型的宽松转换（如 ``"1"`` 转成 1）
    会绕过它。"""
    try:
        saved = await asyncio.to_thread(
            save_proactive_settings, str(settings.sync_store_db_path), body
        )
    except ValueError as exc:
        # 消息以键名开头（`settings.py` 的约定）。
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    # 主进程据此立即重读在场和快捷键开关，不用等下一次心跳（阶段 5 契约 3.5）。
    safe_publish("assistant.changed", data={"scope": "settings"})
    return success_payload(saved, request=request, source="sqlite")


# ── 简报、状态、度量（契约 9.4、11）──────────────────────────────────────────

_DAY_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _now_ms() -> int:
    return int(time.time() * 1000)


def _parse_day(day: str) -> str:
    try:
        if _DAY_RE.fullmatch(day):
            return date.fromisoformat(day).isoformat()
    except ValueError:
        pass
    raise APIError("E_INVALID_ARG", "day must be YYYY-MM-DD", source="sqlite")


def _brief(db_path: str, day: str | None, now_ms: int) -> dict[str, Any]:
    if day is None:
        day = local_day(now_ms, settings_zone(load_proactive_settings(db_path)))
    return read_brief(db_path, day, now_ms=now_ms)


@router.get("/brief", response_model=SuccessEnvelope[BriefData])
async def get_brief(
    request: Request,
    day: str | None = Query(None, description="本地日期 YYYY-MM-DD，缺省今天（设置时区）"),
    settings=Depends(get_settings),
):
    parsed = None if day is None else _parse_day(day)
    data = await asyncio.to_thread(_brief, str(settings.sync_store_db_path), parsed, _now_ms())
    return success_payload(data, request=request, source="sqlite")


@router.post("/brief/{run_id}/seen", response_model=SuccessEnvelope[BriefSeenData])
async def mark_brief_seen(run_id: int, request: Request, settings=Depends(get_settings)):
    """收起简报条。重复调用返回第一次的时刻。"""
    seen_at = await asyncio.to_thread(
        runs.mark_brief_seen, str(settings.sync_store_db_path), run_id, _now_ms()
    )
    if seen_at is None:
        raise APIError("E_NOT_FOUND", f"brief {run_id} not found", source="sqlite")
    return success_payload({"seen_at_ms": seen_at}, request=request, source="sqlite")


def _status(db_path: str, now_ms: int) -> dict[str, Any]:
    return build_status(db_path, load_proactive_settings(db_path), now_ms=now_ms)


@router.get("/status", response_model=SuccessEnvelope[ProactiveStatusData])
async def get_status(request: Request, settings=Depends(get_settings)):
    data = await asyncio.to_thread(_status, str(settings.sync_store_db_path), _now_ms())
    return success_payload(data, request=request, source="sqlite")


def _activity(db_path: str, now_ms: int) -> dict[str, Any]:
    return build_activity(
        db_path, resolve_ai_chat_db_path(), load_proactive_settings(db_path), now_ms=now_ms
    )


@router.get("/activity", response_model=SuccessEnvelope[AssistantActivityData])
async def get_activity(request: Request, settings=Depends(get_settings)):
    """上一个工作日下班以来看过多少，今天没有先问就做了什么。"""
    data = await asyncio.to_thread(_activity, str(settings.sync_store_db_path), _now_ms())
    return success_payload(data, request=request, source="sqlite")


def _metrics(db_path: str, days: int, now_ms: int) -> dict[str, Any]:
    return build_metrics(db_path, load_proactive_settings(db_path), now_ms=now_ms, days=days)


@router.get("/metrics", response_model=SuccessEnvelope[ProactiveMetricsData])
async def get_metrics(
    request: Request,
    days: int = Query(7, description="窗口天数，1 到 30，含今天"),
    settings=Depends(get_settings),
):
    if not 1 <= days <= METRICS_MAX_DAYS:
        raise APIError("E_INVALID_ARG", f"days must be 1-{METRICS_MAX_DAYS}", source="sqlite")
    data = await asyncio.to_thread(_metrics, str(settings.sync_store_db_path), days, _now_ms())
    return success_payload(data, request=request, source="sqlite")


# ── 在场、补课、托盘汇总（阶段 5 契约 3.1、3.4）──────────────────────────────


@router.get("/ambient", response_model=SuccessEnvelope[AmbientData])
async def get_ambient(request: Request, settings=Depends(get_settings)):
    """只读。读模型和 Gateway 探测都是阻塞调用，放线程池（同 ``GET /api/decisions``）。"""
    data = await asyncio.to_thread(
        presence.build_ambient,
        sync_db_path=str(settings.sync_store_db_path),
        chat_db_path=resolve_ai_chat_db_path(),
        custom_agents_enabled=bool(settings.custom_agents_enabled),
        now_ms=_now_ms(),
    )
    return success_payload(data, request=request, source="sqlite")


def _report(db_path: str, state: str, custom_agents_enabled: bool, now_ms: int):
    record, away_written = presence.report_presence(db_path, state, now_ms)
    enabled = bool(load_proactive_settings(db_path)["presence_enabled"])
    data = {
        "presence": presence.presence_now(record, now_ms, enabled),
        "catch_up": presence.read_catch_up(
            db_path, resolve_ai_chat_db_path(), custom_agents_enabled, now_ms, record
        ),
    }
    return data, away_written


@router.post("/presence", response_model=SuccessEnvelope[PresenceReportData])
async def report_presence(
    body: PresenceReportRequest, request: Request, settings=Depends(get_settings)
):
    """主进程的在场上报。请求体只有 ``state``；不收也不记前台应用、窗口标题之类（契约 S4）。"""
    data, away_written = await asyncio.to_thread(
        _report,
        str(settings.sync_store_db_path),
        body.state,
        bool(settings.custom_agents_enabled),
        _now_ms(),
    )
    if away_written:
        safe_publish("assistant.changed", data={"scope": "presence"})
    return success_payload(data, request=request, source="sqlite")


@router.post("/catch-up/seen", response_model=SuccessEnvelope[CatchUpSeenData])
async def mark_catch_up_seen(request: Request, settings=Depends(get_settings)):
    """收起补课行。没有离开记录时也返回成功。"""
    changed = await asyncio.to_thread(
        presence.mark_catch_up_seen, str(settings.sync_store_db_path)
    )
    if changed:
        safe_publish("assistant.changed", data={"scope": "presence"})
    return success_payload({"ok": True}, request=request, source="sqlite")
