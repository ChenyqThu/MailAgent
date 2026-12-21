"""email 路由 — /api/email/*。

读端点经 EmailRepository (Depends(get_repository))，写端点经进程内 MailWriteService。
契约: BACKEND-INTERFACES §2.4 + email-*.schema.json (list/get/body/search/resync)。

本 router 端点:
  GET  /api/email/list                  — repo.list_metadata        (EmailMeta[])
  GET  /api/email/pinned-ids            — repo.list_pinned_ids       (PinnedIds)
  GET  /api/email/{internal_id}         — repo metadata/body-summary/attachments projection
  GET  /api/email/{internal_id}/body    — repo.get_body_content      (EmailBody)
  GET  /api/email/search                — repo.search_email_bodies  (SearchResult)
  GET  /api/email/contacts              — repo.suggest_contacts     (ContactSuggestResult)
  POST /api/email/draft                 — service MailWriteService.compose_draft (DraftResult)
  POST /api/email/send                  — service MailWriteService.send (SendResult);
                                           带 delaySeconds 时改为排队 (schedule_send)
  POST /api/email/send/{schedule_id}/cancel — 撤回一封还在等待发送的信
  GET  /api/email/send/{schedule_id}    — 延迟发送的状态与结果
  POST /api/email/{internal_id}/resync  — service MailWriteService.resync (ResyncResult|plan)
  POST /api/email/{internal_id}/flag    — service MailWriteService.set_flags (Sprint 15 outbox SSoT)
  POST /api/email/{internal_id}/archive — service MailWriteService.archive (davmail-only)
  POST /api/email/{internal_id}/draft-plan — service MailWriteService.compose_plan (DraftPlanResult)
  POST /api/email/{internal_id}/pin     — service MailWriteService.set_pin (pin toggle)
  POST /api/email/{internal_id}/reply-suggestion — service MailWriteService.set_reply_suggestion
  POST /api/email/{internal_id}/ai-fields — service MailWriteService.set_ai_fields (AI 分类)

设计纪律 (实现规格 + sibling 已写的 envelope/schemas):
  - 读端点 ``data`` 形状 = CLI 同名命令 emit 的 ``data`` (复用
    docs/cli-schema/email-*.schema.json), 直接镜像 CLI commands/email.py 的
    ``_meta_to_dict`` / ``_body_summary`` / ``_attachment_to_dict`` /
    ``_meta_record_to_list_item`` helper, 让 cli.gen.ts 校验不变。
  - 统一响应走 app.success_envelope / app.APIError (全局 handler 转 envelope error +
    正确 HTTP)。meta.source='sqlite' (repo 直查) / 'cli' (in-process service, 历史沿用
    命名 — 语义是「CLI 等价写语义」而非字面传输方式)。
  - flag / resync (A2) + archive / pin (A3) + compose draft/send/draft-plan (A4) 写端点均走
    进程内 MailWriteService (不再 fork CLI)。flag/resync 恒 allow_concurrent (mail-sync 生产
    在线 → pm2 检测会拒); archive/pin/compose 不做 pm2 检测; send 端点恒 confirmed=True (前端
    已弹 SendConfirmDialog)。
  - E2-C: legacy ``POST /update-flag`` (直写 Notion 页, 无 outbox) 已随 serve-api 内部
    fork-CLI 转发层整体退役一并删除 —— 前端早改道 outbox ``/flag`` 端点, 此 HTTP
    wrapper 无活跃消费者 (BASE-1 残留清理)。CLI 命令本体 ``mailagent notion
    update-flag`` 不受影响、不改动 (仍被灵动岛 src/notify/island_response.py 复用,
    走独立 fork 血统, 与本文件写端点无关)。
"""

from __future__ import annotations

import asyncio
import time as _time
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Literal, Optional, Union

from fastapi import APIRouter, Depends, Query, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_repository, get_service_ctx
from src.api.schemas import (
    ArchivePlan,
    ArchiveResult,
    is_strict_sqlite_id,
    ComposeAttachmentStageResult,
    ContactSuggestResult,
    DeleteDraftResult,
    DraftPlanResult,
    DraftResult,
    EmailBody,
    EmailListItem,
    EmailRecord,
    FlagPlan,
    FlagResult,
    MoveResult,
    PinnedIds,
    PinResult,
    ReplySuggestionResult,
    ResyncPlan,
    ResyncResult,
    SearchResult,
    SendResult,
    SetAIFieldsResult,
    SuccessEnvelope,
)
from src.api.schemas.email import VALID_SYNC_STATUSES as _VALID_SYNC_STATUSES
from src.services import wire
from src.services.errors import ServiceError
from src.services.email_body_preview import (
    EMAIL_BODY_HTML_SOURCE_CHARS,
    EMAIL_BODY_PREVIEW_CHARS,
    EMAIL_BODY_PREVIEW_THRESHOLD_BYTES,
    preview_html,
)
from src.services.guards import Actor
from src.services.mail_write import MailWriteService
from src.services.scheduled_send import (
    MAX_DELAY_SECONDS,
    ScheduledSend,
    ScheduledSendStateError,
    ScheduledSendStore,
    report_cancelled_releases,
)

if TYPE_CHECKING:
    from src.repository import EmailRepository

router = APIRouter(prefix="/api/email", tags=["email"])


# ---------------------------------------------------------------------------
# wire-shape 投影 → src/services/wire.py (D2a 去重, CLI + API 共用单一真源)。
# GET /email/{id} 用 wire.meta_to_dict(include_important=True) 给前端 EmailDetail
# 扩展 is_important; 其余 (list / body / attachment) 与 CLI 逐字段相同。
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# validation constants — 与 CLI email.py 对齐 (相同上限/枚举, 错误才一致)
# ---------------------------------------------------------------------------

VALID_INCLUDE = {"body", "attachments", "all"}
# 🔴 **没有 raw**（issue #72，与 skills 面 88e9458e 同一结论）：SSoT 只存 raw MIME 的
# sha256，不存 MIME 本身。旧 raw 分支把 64 字符哈希当 ``content`` 返回，形状像正文、实为哈希。
# 哈希没有丢 —— ``email get --include body`` / ``GET /api/email/{id}?include=body`` 的
# ``body.raw_mime_sha256`` 如实投影它（src/services/wire.py::body_summary）。
VALID_BODY_FORMATS = {"markdown", "html"}
VALID_STATUSES = _VALID_SYNC_STATUSES
LIST_LIMIT_MAX = 500
SEARCH_LIMIT_MAX = 200


def _parse_include(include: str) -> set[str]:
    """逗号分隔 → set; 'all' 展开为 {body, attachments}。镜像 email.py::_parse_include。"""
    if not include:
        return set()
    parts = {p.strip().lower() for p in include.split(",") if p.strip()}
    unknown = parts - VALID_INCLUDE
    if unknown:
        raise APIError(
            "E_INVALID_ARG",
            f"Unknown include value(s): {sorted(unknown)}; "
            f"valid: {sorted(VALID_INCLUDE)}",
            source="sqlite",
        )
    if "all" in parts:
        return {"body", "attachments"}
    return parts


# G-B1a P2: total_indexed 进程级 TTL 缓存 (修每请求 ~35ms COUNT 税)。
# FTS5 contentful COUNT(*) 非 O(1)，每 /search 请求跑一次 ≈35ms；TS 进程内核
# 路径缓存 ~1ms。收敛单核后桌面搜索改走本端点 ⇒ 按键延迟敏感，故缓存。
# 语料数变化慢，30s 陈旧对 footer 数字无害 (同 TS 缓存语义)；读取竞态只会多算
# 一次 COUNT，良性。
_COUNT_CACHE: dict[str, "float | int | None"] = {"value": None, "ts": 0.0}
_COUNT_TTL_S = 30.0


def _count_fts_indexed(repo: "EmailRepository") -> int:
    """`SELECT count(*) FROM email_body_fts` — SearchResult.total_indexed 用 (TTL 缓存)."""
    now = _time.monotonic()
    cached = _COUNT_CACHE["value"]
    if cached is not None and (now - float(_COUNT_CACHE["ts"] or 0.0)) < _COUNT_TTL_S:
        return int(cached)

    if hasattr(repo, "count_body_fts_indexed"):
        val = int(repo.count_body_fts_indexed())
    else:
        from src.repository.email_search_fts import _EmailSearchFtsMixin

        val = int(_EmailSearchFtsMixin.count_body_fts_indexed(repo))  # type: ignore[arg-type]

    _COUNT_CACHE["value"] = val
    _COUNT_CACHE["ts"] = now
    return val


# ---------------------------------------------------------------------------
# service 错误 → APIError 桥接 (写端点共用)
# ---------------------------------------------------------------------------


def _raise_from_service_error(exc: ServiceError) -> None:
    """把 in-process service 抛的 ServiceError 转成 APIError (全局 handler 据 code 映 HTTP)。

    code 用 service 自报的 ``ServiceError.code`` (E_NOT_FOUND / E_PM2_RUNNING / ...),
    http_status 由 app.ERROR_CODE_TO_HTTP[code] 推导。``source='cli'`` 维持既有 wire 契约
    (meta.source, 语义是「CLI 等价写语义」而非字面传输方式)。
    """
    raise APIError(exc.code, exc.message, hint=exc.hint, source="cli") from exc


# ===========================================================================
# GET /api/email/list — repo.list_metadata → EmailMeta[]
# ===========================================================================


@router.get(
    "/list",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[list[EmailListItem]],
    response_model_exclude_unset=True,
)
async def list_emails(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
    mailbox: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    since: Optional[str] = Query(None, alias="sinceDate", description="YYYY-MM-DD (date_from)"),
    until: Optional[str] = Query(None, alias="untilDate", description="YYYY-MM-DD (date_to)"),
    from_addr: Optional[str] = Query(None, alias="fromAddr", description="sender 子串"),
    subject: Optional[str] = Query(None, description="subject 子串"),
    is_read: Optional[bool] = Query(None, alias="isRead"),
    is_flagged: Optional[bool] = Query(None, alias="isFlagged"),
    has_notion: Optional[bool] = Query(None, alias="hasNotion"),
    exclude_drafts: bool = Query(False),
    limit: int = Query(50, ge=1, le=LIST_LIMIT_MAX),
    offset: int = Query(0, ge=0),
    matter_id: Optional[int] = Query(None, ge=1),
):
    """列出邮件 metadata (分页 + 过滤)。

    F2 (实现规格): query 键全用前端 types.ts ``ListOpts`` 的 camelCase 契约
    (sinceDate / untilDate / fromAddr / isRead / isFlagged / hasNotion)。旧实现只
    给 ``from`` 起 alias, 其余用 snake_case → 前端发的 camelCase 键被 FastAPI 静默
    丢弃 → 过滤被无声忽略。mailbox / status / subject / limit / offset 在两侧同名,
    无需 alias。
    data = EmailMeta[] (email-list.schema.json email_list_item),
    meta += {total, limit, offset, count} (email-list.schema.json meta)。

    ``exclude_drafts`` (opt-in, 默认 false → 响应与该参数引入前逐字节相同): true 时
    排除草稿行, 给「跨邮箱列表不该混入未发出内容」的调用方 (gateway
    ``email_list_filter`` 未指定 mailbox 时恒传 true, 对齐 UI ``/list-enriched``
    的默认排除)。🔴 键名是 snake_case 而非本端点其余的 camelCase —— 这是 harness
    工具面的跨 lane 契约名 (prd 07-27 C-1), 改成 ``excludeDrafts`` 会让 gateway
    传的键被 FastAPI 静默丢弃 = 草稿又混回 AI 的列表结果 (F2 那个坑的复刻)。

    ``mailbox`` 走变体展开 (C-2, 见 repo.list_metadata): 内建 canonical 与其变体
    ('草稿箱'/'草稿'/'Drafts') 互通, 自定义文件夹维持精确匹配。
    """
    if status is not None and status not in VALID_STATUSES:
        raise APIError(
            "E_INVALID_ARG",
            f"status must be one of {sorted(VALID_STATUSES)}, got {status!r}",
            source="sqlite",
        )

    result = repo.list_metadata(
        mailbox=mailbox,
        status=status,
        date_from=since,
        date_to=until,
        sender_substr=from_addr,
        subject_substr=subject,
        is_read=is_read,
        is_flagged=is_flagged,
        has_notion=has_notion,
        exclude_drafts=exclude_drafts,
        limit=limit,
        offset=offset,
        matter_id=matter_id,
    )
    rows = result.get("emails", [])
    data = [wire.meta_record_to_list_item(r) for r in rows]
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={
            "total": result.get("total", len(rows)),
            "limit": result.get("limit", limit),
            "offset": result.get("offset", offset),
            "count": len(data),
        },
    )


# ===========================================================================
# GET /api/email/{internal_id} — get_email_full / get_metadata → EmailFull
# ===========================================================================


@router.get(
    "/{internal_id:int}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[EmailRecord],
    response_model_exclude_unset=True,
)
async def get_email(
    request: Request,
    internal_id: int,
    repo: "EmailRepository" = Depends(get_repository),
    include: str = Query(
        "", description="逗号分隔: body / attachments / all (默认仅 metadata)"
    ),
    matter_scope: Optional[int] = Query(
        None, ge=1,
        description="Matters P4 (D5): 在场时校验 internal_id ∈ 该 matter 的 allowed "
        "关联集，否则 403 E_MATTER_SCOPE（headless matter run 的 email_get 守卫）",
    ),
):
    """获取单封邮件 metadata + 可选 body 摘要 / attachments。

    ?include=body,attachments → 分别读取轻量 body summary / attachments。data 形状镜像
    `email get` (email-get.schema.json email_record): 始终含 ``body`` (摘要 | null)
    + ``attachments`` (list | [])。404 (E_NOT_FOUND) 当 metadata 缺失。
    body 是 SUMMARY (format/size_bytes/...), 非内容 — 内容走 /body 端点。
    """
    if matter_scope is not None and not repo.matter_scope_contains(
        matter_scope, internal_id
    ):
        raise APIError(
            "E_MATTER_SCOPE",
            f"email {internal_id} is outside matter {matter_scope} scope",
            hint="Only resources linked to this matter with access_policy=allowed are readable.",
            source="sqlite",
        )
    parts = _parse_include(include)

    if parts:
        meta = repo.get_metadata(internal_id)
        if meta is None:
            raise APIError(
                "E_NOT_FOUND",
                f"Email with internal_id={internal_id} not found",
                hint="Use GET /api/email/list to find available IDs",
                source="sqlite",
            )
        data = wire.meta_to_dict(meta, include_important=True)
        data["body"] = (
            wire.body_summary(repo.get_body_summary(internal_id))
            if "body" in parts
            else None
        )
        data["attachments"] = (
            [wire.attachment_to_dict(a) for a in repo.get_attachments(internal_id)]
            if "attachments" in parts
            else []
        )
        data["has_meeting_invite"] = repo.has_meeting_invite(internal_id)
    else:
        meta = repo.get_metadata(internal_id)
        if meta is None:
            raise APIError(
                "E_NOT_FOUND",
                f"Email with internal_id={internal_id} not found",
                hint="Use GET /api/email/list to find available IDs",
                source="sqlite",
            )
        data = wire.meta_to_dict(meta, include_important=True)
        data["body"] = None
        data["attachments"] = []
        data["has_meeting_invite"] = repo.has_meeting_invite(internal_id)

    return success_payload(data, request=request, source="sqlite")


# ===========================================================================
# GET /api/email/{internal_id}/body — get_body, 按 format 取字段
# ===========================================================================


@router.get(
    "/{internal_id:int}/body",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[EmailBody],
    response_model_exclude_unset=True,
)
async def get_email_body(
    request: Request,
    internal_id: int,
    repo: "EmailRepository" = Depends(get_repository),
    format: str = Query("markdown", description="markdown (default) / html"),
    mode: str = Query("full", description="full (default) / preview"),
):
    """返回邮件正文 — markdown / html。raw MIME 不入库, 哈希见 ``?include=body``。

    data = EmailBody (email-body.schema.json): {internal_id, format, content,
    size_bytes, truncated, fetched_at, fetched_source}。正文只投影请求格式单列；
    preview 模式对超大正文先在 SQL 层限制读取前缀。
    404 (E_NOT_FOUND) 当无 body 行 或 该 format 字段为 None。
    """
    fmt = format.lower()
    if fmt not in VALID_BODY_FORMATS:
        raise APIError(
            "E_INVALID_ARG",
            f"format must be one of {sorted(VALID_BODY_FORMATS)}, got {format!r}",
            hint=(
                f"raw MIME 不入库; 哈希见 GET /api/email/{internal_id}?include=body "
                "的 body.raw_mime_sha256"
            ) if fmt == "raw" else None,
            source="sqlite",
        )
    if mode not in {"full", "preview"}:
        raise APIError(
            "E_INVALID_ARG",
            f"mode must be one of ['full', 'preview'], got {mode!r}",
            source="sqlite",
        )

    summary = repo.get_body_summary(internal_id)
    if summary is None:
        reason = "body_missing" if repo.get_metadata(internal_id) else "metadata_missing"
        raise APIError(
            "E_NOT_FOUND",
            f"{reason}: internal_id={internal_id}",
            hint=f"mailagent backfill body --internal-ids {internal_id}",
            source="sqlite",
        )

    truncated = (
        mode == "preview"
        and summary.body_size_bytes > EMAIL_BODY_PREVIEW_THRESHOLD_BYTES
    )
    max_chars = 0
    if truncated:
        max_chars = (
            EMAIL_BODY_HTML_SOURCE_CHARS if fmt == "html" else EMAIL_BODY_PREVIEW_CHARS
        )
    body_record = repo.get_body_content(internal_id, fmt, max_chars=max_chars)
    if body_record is None:
        raise APIError(
            "E_NOT_FOUND",
            f"format_missing: {fmt} for internal_id={internal_id}",
            hint=f"mailagent backfill body --internal-ids {internal_id}",
            source="sqlite",
        )
    content = body_record.content

    if content is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Body format {fmt!r} unavailable for internal_id={internal_id}",
            hint="可能仅 dual-write 了另一种 format; 试 ?format=html / markdown",
            source="sqlite",
        )

    data = {
        "internal_id": internal_id,
        "format": fmt,
        "content": preview_html(content) if truncated and fmt == "html" else content,
        "size_bytes": body_record.body_size_bytes,
        "truncated": truncated,
        "fetched_at": body_record.fetched_at,
        "fetched_source": body_record.fetched_source,
    }
    return success_payload(data, request=request, source="sqlite")


# ===========================================================================
# GET /api/email/search — FTS5 bm25 + snippet
# ===========================================================================


def _probe_email_semantic(repo: "EmailRepository") -> tuple[Optional[Any], dict[str, Any]]:
    """Cheap status probe (zero ONNX model load) for email search Stage 1→2."""
    try:
        from src.semantic.service import get_semantic_service

        svc = get_semantic_service(getattr(repo, "db_path", None))
        st = svc.status()
        avail = bool(st.get("available"))
        return svc, {
            "available": avail,
            "model": st.get("model_id") if avail else None,
            "indexed_emails": int(st.get("indexed_emails") or 0),
        }
    except Exception:  # noqa: BLE001 — degrade silently to pure FTS
        return None, {"available": False, "model": None, "indexed_emails": 0}


def _semantic_candidate_items(
    repo: "EmailRepository",
    candidate_ids: list[int],
    *,
    query: str,
    mailbox: Optional[str],
    since: Optional[str],
    until: Optional[str],
    matter_id: Optional[int],
    map_priority: Any,
) -> dict[int, dict[str, Any]]:
    """Filter semantic hit IDs by active structured/matter filters & hydrate UI fields."""
    if not candidate_ids or not hasattr(repo, "_connect"):
        return {}
    if hasattr(repo, "query_semantic_candidates"):
        return repo.query_semantic_candidates(
            candidate_ids,
            query=query,
            mailbox=mailbox,
            since=since,
            until=until,
            matter_id=matter_id,
            map_priority=map_priority,
        )
    from src.repository.email_search_fts import _EmailSearchFtsMixin

    return _EmailSearchFtsMixin.query_semantic_candidates(
        repo,  # type: ignore[arg-type]
        candidate_ids,
        query=query,
        mailbox=mailbox,
        since=since,
        until=until,
        matter_id=matter_id,
        map_priority=map_priority,
    )


@router.get(
    "/search",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[SearchResult],
    response_model_exclude_unset=True,
)
async def search_emails(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
    q: str = Query("", description="自然语言关键词，或 from:/subject:/after:/has:attachment 等查询语法 (空=仅取 footer)"),
    mailbox: Optional[str] = Query(None),
    since: Optional[str] = Query(None, description="YYYY-MM-DD"),
    until: Optional[str] = Query(None, description="YYYY-MM-DD"),
    limit: int = Query(50, ge=0, le=SEARCH_LIMIT_MAX),
    raw: bool = Query(False, description="true=直传 FTS5; false(默认)=查询语法 + CJK smart"),
    matter_id: Optional[int] = Query(None, ge=1),
    search_mode: Literal["fts", "hybrid"] = Query("fts", description="fts=仅关键词; hybrid=FTS5+本地向量RRF"),
):
    """FTS5 全文搜索邮件正文 + subject + sender，支持按需本地轻量语义混合检索。"""
    mode = "raw" if raw else "smart"

    # G-B1a P1: 空 query / limit==0 → footer-only 早返回 (不跑检索)。
    if not q.strip() or limit == 0:
        total_indexed = _count_fts_indexed(repo)
        _sem_svc, sem_info = _probe_email_semantic(repo)
        data: dict[str, Any] = {
            "items": [],
            "total_indexed": total_indexed,
            "total_matches": 0,
            "has_more": False,
            "mode": mode,
            "search_mode": "fts",
            "semantic": sem_info,
        }
        meta_extra: dict[str, Any] = {
            "query": q,
            "mode": mode,
            "total_hits": 0,
            "limit": limit,
            "count": 0,
            "total_indexed": total_indexed,
            "has_more": False,
        }
        return success_payload(
            data, request=request, source="sqlite", meta_extra=meta_extra
        )

    search_result = repo.search_email_bodies_with_meta(
        q,
        mode=mode,
        limit=limit,
        mailbox=mailbox,
        since_date=since,
        until_date=until,
        matter_id=matter_id,
    )
    hits = search_result.hits
    transformed_query = search_result.transformed_query

    # MED-2: 复用 email_views 的 priority/language 映射 (镜像 ai_mapping.ts), 不另造枚举。
    # 函数内 import 破 email ↔ email_views 模块级循环 (两者都被 app 批量 import)。
    from src.api.routers.email_views import _map_language, _map_priority

    fts_items = [
        {
            "internal_id": hit.internal_id,
            "subject": hit.subject,
            "sender": hit.sender,
            "date_received": hit.date_received,
            "mailbox": hit.mailbox,
            "rank": hit.rank,
            "snippet": hit.snippet,
            "notion_page_id": hit.notion_page_id,
            "notion_url": hit.notion_url,
            "source": hit.source,
            "filename": hit.filename,
            # MED-2: raw priority/lang 串 → wire enum (镜像 ai_mapping.ts / 旧 TS 搜索)。
            # 复用 email_views 的 _map_priority/_map_language, 不另造枚举。命令面板
            # EmailHitRow 据此渲染优先级 chip + lang pip。
            "ai_priority": _map_priority(hit.ai_priority),
            "lang": _map_language(hit.lang),
        }
        for hit in hits
    ]

    sem_svc, sem_info = _probe_email_semantic(repo)
    eff_search_mode = "fts"
    items = fts_items
    if (
        search_mode == "hybrid"
        and not raw
        and sem_svc is not None
        and sem_info["available"]
        and sem_info["indexed_emails"] > 0
    ):
        try:
            from src.library.repository import rrf_fuse
            from src.repository.search_query import parse_search_query

            parsed_q = parse_search_query(q)
            has_nl = bool(
                parsed_q.fts_terms
                or parsed_q.fts_phrases
                or parsed_q.fts_or_groups
                or not parsed_q.filters
            )
            if has_nl:
                vec_pairs = sem_svc.search_emails(q, limit=max(limit, 30))
                eff_search_mode = "hybrid"
                if vec_pairs:
                    fts_by_id = {int(it["internal_id"]): it for it in fts_items}
                    fts_ids = [int(it["internal_id"]) for it in fts_items]
                    vec_ids_raw = [iid for iid, _sc in vec_pairs]
                    missing_ids = [iid for iid in vec_ids_raw if iid not in fts_by_id]
                    hydrated = (
                        _semantic_candidate_items(
                            repo,
                            missing_ids,
                            query=q,
                            mailbox=mailbox,
                            since=since,
                            until=until,
                            matter_id=matter_id,
                            map_priority=_map_priority,
                        )
                        if missing_ids
                        else {}
                    )
                    # Also validate vec hits already in FTS (guaranteed valid), dropping filtered-out IDs.
                    valid_vec_ids = [
                        iid for iid in vec_ids_raw if iid in fts_by_id or iid in hydrated
                    ]
                    if valid_vec_ids:
                        fused = rrf_fuse(
                            {"fts": fts_ids, "vec": valid_vec_ids}, limit=limit
                        )
                        merged: list[dict[str, Any]] = []
                        for iid, score, lane in fused:
                            row = fts_by_id.get(iid) or hydrated.get(iid)
                            if row is None:
                                continue
                            cloned = dict(row)
                            cloned["rank"] = -float(score)
                            cloned["lane"] = lane
                            merged.append(cloned)
                        items = merged
        except Exception:  # noqa: BLE001 — hybrid degradation must never break search
            eff_search_mode = "fts"
            items = fts_items

    total_indexed = _count_fts_indexed(repo)
    # Phase A G-A2: 本次命中数 (= len(items), ≤ limit) + 是否还有更多 (repo limit+1 探针)。
    # total_matches 取代 total_indexed (语料总量) 作搜索 agent 的自我收敛信号。
    total_matches = len(items)
    has_more = search_result.has_more
    # data = 前端 SearchResult 形状 (items + total_indexed + total_matches + has_more +
    # transformed_query? + mode)。
    data = {
        "items": items,
        "coverage": search_result.coverage,
        "effective_filters": search_result.effective_filters,
        "total_indexed": total_indexed,
        "total_matches": total_matches,
        "has_more": has_more,
        "mode": mode,
        "search_mode": eff_search_mode,
        "semantic": sem_info,
    }
    transformed_changed = (not raw) and transformed_query != q
    if transformed_changed:
        data["transformed_query"] = transformed_query
    if search_result.parse_warnings:
        data["parse_warnings"] = search_result.parse_warnings

    meta_extra = {
        "query": q,
        "mode": mode,
        "total_hits": len(items),
        "limit": limit,
        "count": len(items),
        "total_indexed": total_indexed,
        "has_more": has_more,
    }
    if transformed_changed:
        meta_extra["transformed_query"] = transformed_query
    if search_result.parse_warnings:
        meta_extra["parse_warnings"] = search_result.parse_warnings

    return success_payload(
        data, request=request, source="sqlite", meta_extra=meta_extra
    )


# ===========================================================================
# GET /api/email/contacts — compose contact suggestions
# ===========================================================================


@router.get(
    "/contacts",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ContactSuggestResult],
    response_model_exclude_unset=True,
)
async def suggest_contacts(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
    q: str = Query("", description="联系人搜索词，空值返回 score top"),
    limit: int = Query(8, ge=1, le=50),
    exclude: Optional[str] = Query(None, description="逗号分隔的本账号邮箱，需排除"),
):
    """compose 收件人自动补全候选。

    data = {items:[{email,name?,org?,score,last_seen?}]}；数据来自本地
    email_metadata 聚合 + 通讯录 (contact 三表) 合流，不访问 davmail/GAL。
    通讯录里的 display_name 覆盖邮件头猜出来的名字，零往来的人也进候选。
    """
    suggestions = await asyncio.to_thread(
        repo.suggest_contacts, q, limit=limit, exclude=exclude
    )
    items = [
        {
            "email": item.email,
            "name": item.name,
            "org": item.org,
            "score": item.score,
            "last_seen": item.last_seen,
        }
        for item in suggestions
    ]
    return success_payload(
        {"items": items},
        request=request,
        source="sqlite",
        meta_extra={"query": q, "limit": limit, "count": len(items)},
    )


# ===========================================================================
# POST /api/email/{internal_id}/resync — CLI `email resync`
# ===========================================================================


@router.post(
    "/{internal_id:int}/resync",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[Union[ResyncPlan, ResyncResult]],
    response_model_exclude_unset=True,
)
async def resync_email(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """重传单封邮件到 Notion (A2: in-process MailWriteService, 不再 fork CLI)。

    body (ResyncOpts, 全可选): {replaceExisting, skipParentLookup, dryRun}。
    data = oneOf plan | result (email-resync.schema.json)。
    **恒 allow_concurrent=True** (mail-sync 生产在线 → pm2 检测会拒; 「恒并发」决策上移到
    HTTP 适配器)；dry-run 跳过 auth (plan_resync 纯预览, 无写)。
    """
    opts = body or {}
    dry_run = bool(opts.get("dryRun"))
    replace_existing = bool(opts.get("replaceExisting"))
    skip_parent_lookup = bool(opts.get("skipParentLookup"))

    svc = MailWriteService(get_service_ctx())
    try:
        if dry_run:
            data = await asyncio.to_thread(
                svc.plan_resync,
                internal_id,
                replace_existing=replace_existing,
                skip_parent_lookup=skip_parent_lookup,
            )
        else:
            result = await asyncio.to_thread(
                svc.resync,
                internal_id,
                replace_existing=replace_existing,
                skip_parent_lookup=skip_parent_lookup,
                actor=Actor(kind="http", authenticated=True, label="cf-access"),
                allow_concurrent=True,
            )
            data = {
                "internal_id": result.internal_id,
                "old_page_id": result.old_page_id,
                "new_page_id": result.new_page_id,
                "archived_page_id": result.archived_page_id,
                "action": result.action,
                "dry_run": False,
            }
    except ServiceError as exc:
        _raise_from_service_error(exc)

    return success_payload(data, request=request, source="cli")


# ===========================================================================
# GET /api/email/pinned-ids — repo.list_pinned_ids → PinnedIds
# ===========================================================================
# NOTE: 该动态段 ``/{internal_id:int}`` 用 ``:int`` 转换器, "pinned-ids" 本就不匹配,
# 顺序无所谓 (此处定义只为可读)。


@router.get(
    "/pinned-ids",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[PinnedIds],
    response_model_exclude_unset=True,
)
async def list_pinned_ids(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
):
    """列出所有置顶邮件的 internal_id (repo.list_pinned_ids, pinned_at DESC)。

    data = PinnedIds {pinned_ids: int[], count}。前端 InboxView 用它在分页列表外
    补齐置顶项 (置顶可能落在当前页之外)。纯 SQLite 读, 无 auth。
    """
    pinned_ids = repo.list_pinned_ids()
    data = {"pinned_ids": pinned_ids, "count": len(pinned_ids)}
    return success_payload(data, request=request, source="sqlite")


# ===========================================================================
# POST /api/email/{internal_id}/flag  +  POST /api/email/flag (batch)
#   — A2: in-process MailWriteService.set_flags / plan_flags (Sprint 15 outbox SSoT)
# ===========================================================================
# A2 起不再 fork CLI: 端点解析 body 后直接调进程内 service (asyncio.to_thread)。两个
# 入口共享 _extract_flag_mutation (取 is_read/is_flagged/processing_status) + _run_flag_service,
# 只在 **target** 段不同:
#   - 单封: path ``/{id}/flag`` → positional id (body 也可带 ids[] 走批量, 互斥时 path 被忽略)。
#   - 批量: ``/flag`` (无 path id) → 必带 body ``ids[]``, 空/缺 ids → 400 (C8 契约,
#     对齐 types.ts flag(null,{ids}))。
# **恒 allow_concurrent=True** (gotcha #9: mail-sync 生产恒在线, 否则 pm2 检测拒写;「恒并发」
#   决策上移到 HTTP 适配器)。EmailFlagOpts.allowConcurrent 是 client field, 服务端**恒忽略**。
# email flag 不走 LongTaskContext → 无 partial_failure: 逐项 not_found 落 data.not_found
#   (HTTP 200), 不再有 207 路径。


def _extract_flag_mutation(
    opts: dict[str, Any],
) -> tuple[Optional[bool], Optional[bool], Optional[str]]:
    """从 EmailFlagOpts 取出 (is_read, is_flagged, processing_status)。

    至少一个 isRead / isFlagged / processingStatus, 否则 raise E_INVALID_ARG (→ 400)。
    isRead/isFlagged 仅接受严格 bool（传非 None 非 bool 值直接 400 E_INVALID_ARG）;
    processingStatus 空串/非串视作未给。
    """
    is_read = opts.get("isRead")
    if is_read is not None and type(is_read) is not bool:
        raise APIError(
            "E_INVALID_ARG",
            f"isRead must be a strict boolean, got {is_read!r}",
            source="cli",
        )
    is_flagged = opts.get("isFlagged")
    if is_flagged is not None and type(is_flagged) is not bool:
        raise APIError(
            "E_INVALID_ARG",
            f"isFlagged must be a strict boolean, got {is_flagged!r}",
            source="cli",
        )
    processing_status = opts.get("processingStatus")
    has_processing = isinstance(processing_status, str) and len(processing_status) > 0

    if is_read is None and is_flagged is None and not has_processing:
        raise APIError(
            "E_INVALID_ARG",
            "at least one of isRead / isFlagged / processingStatus required",
            source="cli",
        )
    return is_read, is_flagged, (processing_status if has_processing else None)


async def _run_flag_service(
    request: Request,
    internal_ids: list[int],
    *,
    is_read: Optional[bool],
    is_flagged: Optional[bool],
    processing_status: Optional[str],
    cascade_thread: bool = False,
    dry_run: bool,
):
    """in-process ``MailWriteService.set_flags`` / ``plan_flags`` + envelope。

    **恒 allow_concurrent=True** (gotcha #9)。dry-run 跳过 auth (plan_flags 纯预览, 无写);
    执行路径用已鉴权 Actor (请求已过 verify_cf_access)。data 形状 = email-flag.schema.json
    (executed flag_result | dry-run plan)。

    ``cascade_thread`` (线程虚拟头「标完成」) 只对执行路径有意义 —— dry-run 的
    ``plan_flags`` 是纯 payload 预览, 不查线程成员, 故不透传 (预览不声称级联范围)。
    级联到的成员 id 不进 data (见 FlagResult.cascade_ids docstring), 前端经 SSE 拿。
    """
    svc = MailWriteService(get_service_ctx())

    if dry_run:
        data = svc.plan_flags(
            internal_ids,
            is_read=is_read,
            is_flagged=is_flagged,
            processing_status=processing_status,
        )
        return success_payload(
            data,
            request=request,
            source="cli",
            meta_extra={"count": len(internal_ids)},
        )

    try:
        result = await asyncio.to_thread(
            svc.set_flags,
            internal_ids,
            is_read=is_read,
            is_flagged=is_flagged,
            processing_status=processing_status,
            cascade_thread=cascade_thread,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
            allow_concurrent=True,
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    data = {
        "dry_run": False,
        "updated_ids": result.updated_ids,
        "payload": result.payload,
        "outbox_entries": result.outbox_entries,
    }
    if result.not_found:
        data["not_found"] = result.not_found
    if result.previous:
        data["previous"] = result.previous
    return success_payload(
        data,
        request=request,
        source="cli",
        meta_extra={
            "count": len(result.updated_ids),
            "not_found_count": len(result.not_found),
        },
    )


def _coerce_flag_ids(ids: Any) -> list[int]:
    """校验 batch ``ids`` 为非空 SQLite int64 non-negative int 列表; 否则 raise E_INVALID_ARG (flag / pin 共用)。

    bool 是 int 子类, 显式排除 (True/False 不是合法 id), 同时封顶 SQLite int64 最大值。
    空列表 / 非列表 → 400 (C8: 批量端点拒绝空 ids, 不静默 fallback)。
    """
    if not isinstance(ids, list) or len(ids) == 0:
        raise APIError(
            "E_INVALID_ARG",
            "ids must be a non-empty list of non-negative integers",
            source="cli",
        )
    for i in ids:
        if not is_strict_sqlite_id(i, allow_zero=True):
            raise APIError(
                "E_INVALID_ARG",
                f"ids must be non-negative SQLite int64 integers, got {i!r}",
                source="cli",
            )
    return ids


@router.post(
    "/{internal_id:int}/flag",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[Union[FlagPlan, FlagResult]],
    response_model_exclude_unset=True,
)
async def flag_email(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """写 flag / processing_status intent 到 SQLite + outbox 双 target (CLI `email flag`)。

    Sprint 15 SSoT inversion 主写路径 (区别 legacy notion.updateFlag 直写 Notion)。
    body (EmailFlagOpts): {isRead?, isFlagged?, processingStatus?, ids?, cascadeThread?, dryRun?}。
    - 单封: path ``internal_id`` (body 不传 ids)。
    - 批量: body ``ids: [1,2,3]`` (与 path id 互斥, 此时忽略 path)。
      (无 path id 的纯批量入口见 ``POST /api/email/flag``。)
    - ``cascadeThread``: 线程虚拟头「标完成」—— 给定 id 应用完整 mutation 后, 按其
      thread_id 把线程内其他仍带旗的成员一并摘旗 (仅 ``isFlagged=false`` 时合法)。
    至少给一个 isRead / isFlagged / processingStatus, 否则 400。
    A2: in-process service, 恒 allow_concurrent (#9)。dry-run 跳过 auth。
    data = email-flag.schema.json (executed flag_result | dry-run plan)。
    """
    opts = body or {}
    dry_run = bool(opts.get("dryRun"))
    is_read, is_flagged, processing_status = _extract_flag_mutation(opts)

    # target: --ids 批量 与 单封 path id 互斥 (镜像 emailFlagArgs in write_ops.ts)。
    ids = opts.get("ids")
    if isinstance(ids, list) and len(ids) > 0:
        internal_ids = _coerce_flag_ids(ids)
    else:
        if not is_strict_sqlite_id(internal_id, allow_zero=True):
            raise APIError(
                "E_INVALID_ARG",
                f"internal_id must be a non-negative SQLite int64 integer, got {internal_id!r}",
                source="cli",
            )
        internal_ids = [internal_id]

    return await _run_flag_service(
        request,
        internal_ids,
        is_read=is_read,
        is_flagged=is_flagged,
        processing_status=processing_status,
        cascade_thread=bool(opts.get("cascadeThread")),
        dry_run=dry_run,
    )


@router.post(
    "/flag",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[Union[FlagPlan, FlagResult]],
    response_model_exclude_unset=True,
)
async def flag_emails_batch(
    request: Request,
    body: Optional[dict[str, Any]] = None,
):
    """批量写 flag / processing_status intent (CLI `email flag --ids`) — 无 path id。

    C8 契约: 对齐 types.ts ``flag(null, {ids: [...], isRead: ...})``。body
    (EmailFlagOpts): {ids: [1,2,3], isRead?, isFlagged?, processingStatus?, cascadeThread?, dryRun?}。
    ``ids`` **必填且非空** (空/缺 → 400, 不像单封端点那样静默 fallback 到 path id)。
    至少给一个 isRead / isFlagged / processingStatus, 否则 400。
    A2: in-process service, 恒 allow_concurrent (#9)。dry-run 跳过 auth。
    data = email-flag.schema.json。

    NOTE: 与单封 ``/{id}/flag`` 不冲突 —— 后者用 ``:int`` 转换器, 字面量 "flag" 不匹配整数段。
    """
    opts = body or {}
    dry_run = bool(opts.get("dryRun"))
    is_read, is_flagged, processing_status = _extract_flag_mutation(opts)
    internal_ids = _coerce_flag_ids(opts.get("ids"))

    return await _run_flag_service(
        request,
        internal_ids,
        is_read=is_read,
        is_flagged=is_flagged,
        processing_status=processing_status,
        cascade_thread=bool(opts.get("cascadeThread")),
        dry_run=dry_run,
    )


# ===========================================================================
# POST /api/email/{internal_id}/archive — CLI `email archive` (davmail-only)
# ===========================================================================


@router.post(
    "/{internal_id:int}/archive",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[Union[ArchivePlan, ArchiveResult]],
    response_model_exclude_unset=True,
)
async def archive_email(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """归档收件箱邮件: IMAP MOVE INBOX→Archive + Mailbox→存档 (A3: in-process MailWriteService)。

    body (可选): {dryRun?}。davmail-only — 非 davmail backend 时 service 抛
    E_INVALID_ARG → 400 (gotcha #6)。archive **不做** pm2 检测 → 无 allow_concurrent
    (gotcha #9)。dry-run 跳过 auth (plan_archive 纯预览, 无写)。
    data = ArchiveResult (success/from_mailbox/to_mailbox/notion_updated/...)。
    """
    opts = body or {}
    dry_run = bool(opts.get("dryRun"))

    svc = MailWriteService(get_service_ctx())
    try:
        if dry_run:
            data = await asyncio.to_thread(svc.plan_archive, internal_id)
        else:
            result = await asyncio.to_thread(
                svc.archive,
                internal_id,
                actor=Actor(kind="http", authenticated=True, label="cf-access"),
            )
            data = {
                "internal_id": result.internal_id,
                "action": "archive",
                "success": True,
                "from_mailbox": result.from_mailbox,
                "to_mailbox": result.to_mailbox,
                "notion_updated": result.notion_updated,
                "notion_error": result.notion_error,
                "dry_run": False,
            }
    except ServiceError as exc:
        _raise_from_service_error(exc)

    return success_payload(data, request=request, source="cli")


# ===========================================================================
# POST /api/email/{internal_id}/move — 多文件夹同步: 移动到任意文件夹 (davmail-only)
# ===========================================================================


@router.post(
    "/{internal_id:int}/move",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[MoveResult],
    response_model_exclude_unset=True,
)
async def move_email(
    request: Request,
    internal_id: int,
    body: dict[str, Any],
):
    """把邮件移到任意目标文件夹 (IMAP MOVE + Mailbox 更新)。davmail-only。

    body: {dstImapName} (IMAP 原始名 modified-UTF7)。data = MoveResult。
    """
    dst = (body or {}).get("dstImapName") or ""
    if not dst:
        raise APIError("E_INVALID_ARG", "dstImapName required", source="cli")
    svc = MailWriteService(get_service_ctx())
    try:
        result = await asyncio.to_thread(
            svc.move_to_folder,
            internal_id,
            dst,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
        )
        data = {
            "internal_id": result.internal_id,
            "action": "move",
            "success": True,
            "from_mailbox": result.from_mailbox,
            "to_mailbox": result.to_mailbox,
            "notion_updated": result.notion_updated,
            "notion_error": result.notion_error,
        }
    except ServiceError as exc:
        _raise_from_service_error(exc)
    return success_payload(data, request=request, source="cli")


# ===========================================================================
# Compose (draft / send / draft-plan) — A4: in-process MailWriteService
# ===========================================================================
# bodyHtml (TipTap getHTML()) **直接传字符串** 给 service (不再落临时文件
# ``--body-html-file`` —— A4 净简化); DraftPlanResult 保持 snake_case (reply_html /
# forward_intro_html / reply_source), **勿 camelCase** (历史 bug)。

VALID_COMPOSE_MODES = {"reply", "reply-all", "forward", "new"}


def _validate_compose_mode(mode: Any) -> str:
    """校验 compose mode ∈ {reply, reply-all, forward, new}; 缺省 reply-all。"""
    if mode is None:
        return "reply-all"
    m = str(mode)
    if m not in VALID_COMPOSE_MODES:
        raise APIError(
            "E_INVALID_ARG",
            f"mode must be one of {sorted(VALID_COMPOSE_MODES)}, got {mode!r}",
            source="cli",
        )
    return m


def _parse_compose_attachments(opts: dict[str, Any]) -> Optional[list[dict]]:
    """body.attachments → ``ComposeRequest.attachments`` 引用列表 (prd 07-04 D1;
    library_file_id 见 09-02 design §9.4)。

    canonical = snake_case (``stage_id`` / ``attachment_id`` / ``library_file_id``,
    prd 契约), 容忍 camelCase 镜像 (stageId / attachmentId / libraryFileId) 防双
    lane 漂移。``local_path`` 形态是 CLI in-process 专用 — HTTP 面一律拒 (信任边界,
    不在下方判别集合里, 落「都没给」分支)。键缺省 → None (forward 保持自动收集原
    附件); ``[]`` → 显式空列表 (forward 不带附件)。
    """
    if "attachments" not in opts or opts.get("attachments") is None:
        return None
    raw = opts["attachments"]
    if not isinstance(raw, list):
        raise APIError(
            "E_INVALID_ARG",
            f"attachments must be a list, got {type(raw).__name__}",
            source="cli",
        )
    out: list[dict] = []
    for i, item in enumerate(raw):
        if not isinstance(item, dict):
            raise APIError(
                "E_INVALID_ARG", f"attachments[{i}] must be an object", source="cli"
            )
        sid = item.get("stage_id", item.get("stageId"))
        aid = item.get("attachment_id", item.get("attachmentId"))
        lid = item.get("library_file_id", item.get("libraryFileId"))
        if len([v for v in (sid, aid, lid) if v is not None]) != 1:
            raise APIError(
                "E_INVALID_ARG",
                f"attachments[{i}] must have exactly one of stage_id / "
                "attachment_id / library_file_id",
                source="cli",
            )
        if sid is not None:
            if not isinstance(sid, str) or not sid.strip():
                raise APIError(
                    "E_INVALID_ARG",
                    f"attachments[{i}].stage_id must be a non-empty string",
                    source="cli",
                )
            out.append({"stage_id": sid})
        elif aid is not None:
            if not isinstance(aid, int) or isinstance(aid, bool):
                raise APIError(
                    "E_INVALID_ARG",
                    f"attachments[{i}].attachment_id must be an int",
                    source="cli",
                )
            out.append({"attachment_id": aid})
        else:
            if not isinstance(lid, int) or isinstance(lid, bool):
                raise APIError(
                    "E_INVALID_ARG",
                    f"attachments[{i}].library_file_id must be an int",
                    source="cli",
                )
            out.append({"library_file_id": lid})
    return out


def _compose_request_from_body(internal_id: int, opts: dict[str, Any]):
    """HTTP body (camelCase + list 收件人) → ``ComposeRequest`` (service 入参)。

    to/cc/bcc 是 list → join 成逗号串 (service ``_split_addrs`` 再提纯); bodyHtml 直接
    传字符串 (A4: 不再落临时文件)。mode 缺省 reply-all (校验早于 service 构造)。
    attachments = 附件引用列表 (prd 07-04 D1, 见 ``_parse_compose_attachments``)。
    """
    from src.services.mail_write import ComposeRequest

    def _join(v: Any) -> Optional[str]:
        return ",".join(str(x) for x in v) if isinstance(v, list) and v else None

    subject = opts.get("subject")
    body_html = opts.get("bodyHtml")
    body_text = opts.get("bodyText")
    # sourceDraftId (D1 Bug A): mode='new' (草稿编辑发送/保存) 传草稿行自己的
    # internal_id → service 读 draft_* linkage 列恢复 threading。非 int 静默置 None
    # (对齐本函数其余字段的宽松形状处理)。
    source_draft_id = opts.get("sourceDraftId")
    if not isinstance(source_draft_id, int) or isinstance(source_draft_id, bool):
        source_draft_id = None
    return ComposeRequest(
        internal_id=internal_id,
        mode=_validate_compose_mode(opts.get("mode")),
        to=_join(opts.get("to")),
        cc=_join(opts.get("cc")),
        bcc=_join(opts.get("bcc")),
        subject=subject if isinstance(subject, str) else None,
        # forceSubject: reply/reply-all 改主题断线程守卫的逃生口 — 前端 composer 恒传
        # true (用户在主题框里改是明确意图; 守卫防 agent/CLI 误用)。
        force_subject=bool(opts.get("forceSubject")),
        body_html=body_html if isinstance(body_html, str) and body_html else None,
        body_text=body_text if isinstance(body_text, str) and body_text else None,
        # quoteOriginal=True → 即便传显式正文也在其下拼原文引用 (chat email_draft_reply /
        # 正文 Craft: 只给纯回复正文, 服务端拼引用)。缺省 False → 既有 compose 语义不变
        # (前端已把引用预填进 bodyHtml)。
        quote_original=bool(opts.get("quoteOriginal", False)),
        importance=opts.get("importance") if isinstance(opts.get("importance"), str) else None,
        attachments=_parse_compose_attachments(opts),
        source_draft_id=source_draft_id,
    )


def _require_compose_internal_id(opts: dict[str, Any]) -> int:
    """从 body 取 ``internalId``, 校验早于 service 构造。

    mode='new' (写新邮件): 无源邮件, 前端传哨兵 internalId=-1 → 放宽非负校验
    (service ``_prepare_draft`` 对 mode='new' 不依赖源 record)。其余模式必须非负
    (源邮件 ROWID, 用于线程派生 / 引用块 / 附件)。
    """
    internal_id = opts.get("internalId")
    is_new = opts.get("mode") == "new"
    if (
        not isinstance(internal_id, int)
        or isinstance(internal_id, bool)
        or (internal_id < 0 and not is_new)
    ):
        raise APIError(
            "E_INVALID_ARG",
            f"internalId (non-negative int) required, got {internal_id!r}",
            source="cli",
        )
    return internal_id


def _require_delay_seconds(opts: dict[str, Any]) -> int:
    """从 body 取 ``delaySeconds`` (撤销发送的等待秒数)。缺省 = 0 = 立即发送。"""
    delay = opts.get("delaySeconds")
    if delay is None:
        return 0
    if (
        not isinstance(delay, int)
        or isinstance(delay, bool)
        or not 0 <= delay <= MAX_DELAY_SECONDS
    ):
        raise APIError(
            "E_INVALID_ARG",
            f"delaySeconds must be an integer between 0 and {MAX_DELAY_SECONDS}, "
            f"got {delay!r}",
            source="cli",
        )
    return delay


def _iso_utc(epoch_seconds: float) -> str:
    return datetime.fromtimestamp(epoch_seconds, tz=timezone.utc).isoformat(
        timespec="milliseconds"
    )


def _scheduled_send_data(item: ScheduledSend) -> dict[str, Any]:
    """延迟发送一行的 wire 形状 (排队 / 撤回 / 查询三个响应共用)。

    ``result`` 只在 sent 时有值, 形状与立即发送的响应 data 相同。
    """
    return {
        "schedule_id": item.schedule_id,
        "internal_id": item.internal_id,
        "status": item.status,
        "send_at": _iso_utc(item.send_at),
        "result": item.result,
        "error_code": item.error_code,
        "error_message": item.error_message,
        "created_at": _iso_utc(item.created_at),
        "updated_at": _iso_utc(item.updated_at),
    }


@router.put(
    "/compose-attachment",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ComposeAttachmentStageResult],
    response_model_exclude_unset=True,
)
async def upload_compose_attachment(
    request: Request,
    filename: str = Query(..., description="原始文件名 (URL-encoded)"),
):
    """compose 附件两段式上传第 ① 段 — raw bytes 暂存 (prd 07-04 D1)。

    ``Content-Type: application/octet-stream``, body = 文件原始字节 (**不引入**
    python-multipart)。落 ``data/compose_staging/{stage_id}/{filename}`` (uuid 目录,
    与 ``data/attachments/`` SSoT id 空间严格隔离); filename 经 sanitize (basename
    化, 路径穿越防御)。单文件 cap = ``MAX_COMPOSE_ATTACH_BYTES`` (20MB)。
    data = ``{stage_id, filename, size, mime}`` (filename 为实际落盘名, mime 按
    扩展名猜)。第 ② 段: compose/send body 带 ``attachments: [{"stage_id": ...}]``。
    """
    from src.services.compose_staging import stage_attachment, sweep_stale
    from src.services.mail_write import MAX_COMPOSE_ATTACH_BYTES

    if not filename.strip():
        raise APIError("E_INVALID_ARG", "filename query param required", source="cli")
    raw = await request.body()
    if not raw:
        raise APIError("E_INVALID_ARG", "empty attachment body", source="cli")
    if len(raw) > MAX_COMPOSE_ATTACH_BYTES:
        raise APIError(
            "E_INVALID_ARG",
            f"attachment exceeds {MAX_COMPOSE_ATTACH_BYTES // (1024 * 1024)}MB cap",
            source="cli",
        )
    cfg = get_service_ctx().config
    # 机会式 TTL 清扫: 顺带回收 >24h 未消费的暂存 (存草稿留下的 / 放弃的 compose)。
    await asyncio.to_thread(sweep_stale, cfg)
    data = await asyncio.to_thread(stage_attachment, cfg, filename, raw)
    return success_payload(data, request=request, source="cli")


@router.post(
    "/draft",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[DraftResult],
    response_model_exclude_unset=True,
)
async def compose_draft(
    request: Request,
    body: Optional[dict[str, Any]] = None,
):
    """把 compose 内容写进 Drafts folder (IMAP APPEND, A4: in-process MailWriteService)。

    body (ComposeDraftOpts): {internalId, mode, to?, cc?, bcc?, subject?, bodyHtml?, bodyText?, quoteOriginal?}。
    quoteOriginal=True: 即便传显式正文 (bodyText/bodyHtml) 也在其下拼原文引用 (reply/
    reply-all) — 用于"只给纯回复正文、服务端拼引用"的调用方 (正文 Craft / chat 工具)。
    bodyHtml (TipTap getHTML()) 直接传字符串 (不再落临时文件)。davmail-only
    (append_draft 走 IMAP); 非 davmail → service 报错透传。data = DraftResult。
    """
    opts = body or {}
    internal_id = _require_compose_internal_id(opts)
    req = _compose_request_from_body(internal_id, opts)
    svc = MailWriteService(get_service_ctx())
    try:
        result = await asyncio.to_thread(
            svc.compose_draft,
            req,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
            # task 08-20 draft-save 批2: serve 进程常驻 → IMAP APPEND (4-28s) 后台化,
            # 本地镜像先落库即返回 (appended_uid=None, uid 后台落行)。CLI 恒同步
            # (短命进程 daemon 线程随退出即死)。
            defer_append=True,
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    data = {
        "internal_id": result.internal_id,
        "success": True,
        "drafts_folder": result.drafts_folder,
        "appended_uid": result.appended_uid,
        "method": result.method,
        "mode": result.mode,
        "to_count": result.to_count,
        "cc_count": result.cc_count,
        "attachments": result.attachments,
        "warnings": result.warnings,
        "dry_run": False,
        # task 08-20 draft-save C-1 replace: 前端保存成功后把替换锚 (sourceDraftId)
        # 与附件引用换到本地镜像新行 — 旧行已删, 漏换则第二次保存回退成新建/引用
        # 解析失败。镜像失败时 mirror_internal_id=None (前端保持旧锚, 降级可接受)。
        "mirror_internal_id": result.mirror_internal_id,
        "mirror_attachment_ids": result.mirror_attachment_ids,
        "replaced_source_draft_id": result.replaced_source_draft_id,
    }
    return success_payload(data, request=request, source="cli")


@router.delete(
    "/draft/{internal_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[DeleteDraftResult],
    response_model_exclude_unset=True,
)
async def delete_draft(
    request: Request,
    internal_id: int,
):
    """删除草稿 (IMAP \\Deleted+EXPUNGE + 本地行清理)。

    草稿箱列表行的删除按钮走这里 — 区别于收件箱删除按钮的归档语义。
    davmail-only; 仅 mailbox=草稿箱 的行 (否则 E_INVALID_ARG)。
    """
    svc = MailWriteService(get_service_ctx())
    try:
        result = await asyncio.to_thread(
            svc.delete_draft,
            internal_id,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    data = {
        "internal_id": result.internal_id,
        "imap_uid": result.imap_uid,
        "local_deleted": result.local_deleted,
        "success": True,
    }
    return success_payload(data, request=request, source="cli")


@router.post(
    "/send",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[SendResult],
    response_model_exclude_unset=True,
)
async def compose_send(
    request: Request,
    body: Optional[dict[str, Any]] = None,
):
    """SMTP 真实发送 (不可逆, A4: in-process MailWriteService.send)。

    body (SendEmailOpts = ComposeDraftOpts): {internalId, mode, to?, cc?, bcc?,
    subject?, bodyHtml?}。前端已弹 SendConfirmDialog → 端点恒 ``confirmed=True``。
    data = SendResult (sent/message_id/archived_to_sent/method)。

    body 带 ``delaySeconds`` (1..30, 撤销发送) 时不立即发: 校验与立即发送相同, 通过后
    排队, 到点由 serve-api 的延迟发送循环发出。data = {sent: false, scheduled: true,
    schedule_id, send_at, internal_id, status, ...}。缺省或 0 走下面的立即发送。
    """
    opts = body or {}
    internal_id = _require_compose_internal_id(opts)
    delay_seconds = _require_delay_seconds(opts)
    req = _compose_request_from_body(internal_id, opts)
    svc = MailWriteService(get_service_ctx())
    if delay_seconds:
        try:
            scheduled = await asyncio.to_thread(
                svc.schedule_send,
                req,
                actor=Actor(kind="http", authenticated=True, label="cf-access"),
                delay_seconds=delay_seconds,
            )
        except ServiceError as exc:
            _raise_from_service_error(exc)
        return success_payload(
            {"sent": False, "scheduled": True, **_scheduled_send_data(scheduled)},
            request=request,
            source="cli",
        )
    try:
        result = await asyncio.to_thread(
            svc.send,
            req,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
            confirmed=True,
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    data = {
        "internal_id": result.internal_id,
        "sent": True,
        "mode": result.mode,
        "message_id": result.message_id,
        "archived_to_sent": result.archived_to_sent,
        "method": result.method,
        "to_count": result.to_count,
        "cc_count": result.cc_count,
        "attachments": result.attachments,
        "warnings": result.warnings,
    }
    return success_payload(data, request=request, source="cli")


@router.post(
    "/send/{schedule_id}/cancel",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[dict[str, Any]],
    response_model_exclude_unset=True,
)
async def cancel_scheduled_send(request: Request, schedule_id: str):
    """撤回一封还在等待发送的信 (pending → cancelled)。

    已撤回的再撤一次仍算成功。正在发 / 已发出 / 发送失败 → 409 ``E_INVALID_STATE``,
    data 是这一行的当前形状 (data.status = sending / sent / failed, 界面据此选文案,
    message 是中文兜底); id 不存在 → 404。
    """
    svc = MailWriteService(get_service_ctx())
    try:
        item = await asyncio.to_thread(
            svc.cancel_scheduled_send,
            schedule_id,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
        )
    except ScheduledSendStateError as exc:
        raise APIError(
            exc.code, exc.message, source="cli", data=_scheduled_send_data(exc.item)
        ) from exc
    except ServiceError as exc:
        _raise_from_service_error(exc)
    return success_payload(
        {"cancelled": True, **_scheduled_send_data(item)},
        request=request,
        source="cli",
    )


@router.post(
    "/send/cancel-releases",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[dict[str, Any]],
    response_model_exclude_unset=True,
)
async def cancel_released_sends(
    request: Request,
    body: Optional[dict[str, Any]] = None,
):
    """撤回全部被规则或授权放行、还在排队的信。主进程退出前调, 之后只等人批准的信发完。

    body = ``{reason: 'app_quit'}``, 只接受这一个原因。人批准的行不动。
    data = ``{cancelled: n}``, 没有可撤回的行时 n = 0。
    """
    reason = (body or {}).get("reason")
    if reason != "app_quit":
        raise APIError(
            "E_INVALID_ARG", f"reason must be 'app_quit', got {reason!r}", source="cli"
        )
    db_path = get_service_ctx().config.sync_store_db_path

    def _cancel() -> int:
        cancelled = ScheduledSendStore(db_path).cancel_all_pending_releases(
            reason=reason, now=_time.time()
        )
        report_cancelled_releases(db_path, cancelled)
        return len(cancelled)

    count = await asyncio.to_thread(_cancel)
    return success_payload({"cancelled": count}, request=request, source="sqlite")


@router.get(
    "/send",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[dict[str, Any]],
    response_model_exclude_unset=True,
)
async def list_unfinished_sends(request: Request):
    """还没有结果的延迟发送 (pending / sending)。主进程退出前查它, 等这些信发完再停后台。

    data = {items: [{schedule_id, status, send_at, release_basis}]}, 按到点先后, 不含收件人
    和正文。``release_basis`` 是 ``human`` 的才是人批准的信, 退出时主进程只等这些。
    """
    store = ScheduledSendStore(get_service_ctx().config.sync_store_db_path)
    items = await asyncio.to_thread(store.list_unfinished)
    return success_payload(
        {
            "items": [
                {
                    "schedule_id": item.schedule_id,
                    "status": item.status,
                    "send_at": _iso_utc(item.send_at),
                    "release_basis": item.release_basis,
                }
                for item in items
            ]
        },
        request=request,
        source="sqlite",
    )


@router.get(
    "/send/{schedule_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[dict[str, Any]],
    response_model_exclude_unset=True,
)
async def get_scheduled_send(request: Request, schedule_id: str):
    """延迟发送的状态 (pending / sending / sent / failed / cancelled) 与结果或错误。

    多带 ``release_basis`` (human / rule / task_grant) 和 ``cancel_reason`` (系统撤回的原因,
    人点撤销是 user, 没撤回为空), 聊天卡据此显示放行标记和撤回原因。
    """
    store = ScheduledSendStore(get_service_ctx().config.sync_store_db_path)
    item = await asyncio.to_thread(store.get, schedule_id)
    if item is None:
        raise APIError(
            "E_NOT_FOUND",
            f"找不到这次发送的记录: {schedule_id}",
            source="sqlite",
        )
    return success_payload(
        {
            **_scheduled_send_data(item),
            "release_basis": item.release_basis,
            "cancel_reason": item.cancel_reason,
        },
        request=request,
        source="sqlite",
    )


@router.post(
    "/send-approved",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[SendResult],
    response_model_exclude_unset=True,
)
async def send_approved(
    request: Request,
    body: Optional[dict[str, Any]] = None,
):
    """高风险外发真实发送 — AI SDK Gateway ``email_prepare_send`` 工具的二调落点 (P4 Phase 04b)。

    双 guard 的 Python 半 (phase-04 §6 / architecture §13.10.3): 在任何真实发送前独立校验
    ① HMAC 审批令牌签名 (共享 local API token 为 key) ② 令牌未过期 ③ 重算 content hash 与
    传入 contentHash 匹配 (内容完整性) ④ send ledger idempotency 未用 (防重放)。全过 → 才走
    ``MailWriteService.send`` (mode='new', 显式收件人/正文) 真实 SMTP 发送。任一失败 → 错误
    envelope, **邮件绝不发出**。

    body: ``{to:[], cc:[], bcc:[], subject, bodyText, internalId?, contentHash, idempotencyKey,
    approvalToken, expiresAt, delaySeconds?}``。data = SendResult (sent/message_id/archived_to_sent/method)。

    带 ``delaySeconds`` (1..30) 时与 ``POST /email/send`` 一样不立即发: 双 guard 全过、占用
    幂等键之后排进延迟发送队列, 到点才发, 到点前可经 ``/send/{schedule_id}/cancel`` 撤回。
    撤回后这次批准也用掉了 (幂等键不放回), 想改了再发要重新批准。data 同 ``/email/send``
    的排队响应。

    带 ``releaseHitId`` 的是被常设规则或「本任务内」授权放行、没出卡的发送 (阶段 4 契约
    10.6): 双 guard 和占用幂等键之后, ``bind_release`` 在一个事务里核对放行记录、排队、标记
    用掉; 不对回 409、不排队、不发。放行的发送一律排队, 窗口用设置里的放行窗口, 请求里的
    ``delaySeconds`` 不看。不带 ``releaseHitId`` 的请求不查放行记录。
    """
    from src.services import send_guard
    from src.services.mail_write import ComposeRequest
    from src.standing_rules.release import ReleaseBindError, bind_release

    opts = body or {}

    def _str_list(v: Any) -> list[str]:
        if not isinstance(v, list):
            return []
        return [x.strip() for x in v if isinstance(x, str) and x.strip()]

    to = _str_list(opts.get("to"))
    cc = _str_list(opts.get("cc"))
    bcc = _str_list(opts.get("bcc"))
    subject = opts.get("subject") if isinstance(opts.get("subject"), str) else ""
    body_text = opts.get("bodyText") if isinstance(opts.get("bodyText"), str) else ""
    content_hash = opts.get("contentHash")
    idempotency_key = opts.get("idempotencyKey")
    approval_token = opts.get("approvalToken")
    expires_at = opts.get("expiresAt")
    internal_id = opts.get("internalId", -1)
    release_hit_id = opts.get("releaseHitId")
    if release_hit_id is not None and (
        not isinstance(release_hit_id, int)
        or isinstance(release_hit_id, bool)
        or release_hit_id < 1
    ):
        raise APIError(
            "E_INVALID_ARG", "releaseHitId must be a positive integer", source="cli"
        )
    delay_seconds = _require_delay_seconds(opts) if release_hit_id is None else 0

    if not to:
        raise APIError("E_INVALID_ARG", "at least one recipient (to) required", source="cli")
    if not body_text.strip():
        raise APIError("E_INVALID_ARG", "bodyText required", source="cli")
    # prd 07-04 D3: send-approved 本期不支持附件 — 审批 hash 契约 (hashOutbound,
    # Node/Python 双侧镜像) 只覆盖 to/cc/bcc/subject/body, 若静默接受附件 = 审批
    # 未覆盖的内容被发出 (旁路)。显式拒绝, fail-closed。
    if opts.get("attachments"):
        raise APIError(
            "E_INVALID_ARG",
            "attachments not supported on send-approved (approval hash does not cover attachments)",
            source="cli",
        )
    if not (
        isinstance(content_hash, str)
        and isinstance(idempotency_key, str)
        and isinstance(approval_token, str)
        and isinstance(expires_at, (int, float))
        and not isinstance(expires_at, bool)
    ):
        raise APIError(
            "E_INVALID_ARG",
            "contentHash / idempotencyKey / approvalToken / expiresAt required",
            source="cli",
        )

    secret = send_guard.get_send_approval_secret()
    ts = send_guard.now_ms()
    # double guard 1-3: signature + expiry + payload hash (stateless).
    try:
        send_guard.verify_send_approval(
            token=approval_token,
            content_hash=content_hash,
            idempotency_key=idempotency_key,
            expires_at=int(expires_at),
            to=to,
            cc=cc,
            bcc=bcc,
            subject=subject,
            body=body_text,
            secret=secret,
            now_ms=ts,
        )
    except send_guard.SendApprovalError as exc:
        raise APIError(exc.code, str(exc), source="cli")

    ctx = get_service_ctx()
    ledger = send_guard.SendLedger(ctx.config.sync_store_db_path)
    # double guard 4: reserve idempotency BEFORE the send — a replay raises E_SEND_ALREADY_SENT
    # and never double-sends. If the send below fails, the key stays reserved (fail-closed).
    try:
        ledger.reserve(idempotency_key, content_hash, now_ms=ts)
    except send_guard.SendApprovalError as exc:
        raise APIError(exc.code, str(exc), source="cli")

    req = ComposeRequest(
        internal_id=internal_id
        if isinstance(internal_id, int) and not isinstance(internal_id, bool)
        else -1,
        mode="new",
        to=",".join(to),
        cc=",".join(cc) or None,
        bcc=",".join(bcc) or None,
        subject=subject or None,
        body_text=body_text,
    )
    svc = MailWriteService(ctx)
    # 人批准和放行共用这一个排队调用点 (出口快照只认这一处)。不写成嵌套 def: 快照按函数名
    # 归属调用点, 嵌套函数会变成另一个调用点。人批准时四个参数都取缺省, 和原来的调用相同。
    enqueue = lambda conn=None, basis="human", hit_id=None, delay=delay_seconds: (  # noqa: E731
        svc.schedule_send(
            req,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
            delay_seconds=delay,
            release_basis=basis,
            release_hit_id=hit_id,
            conn=conn,
        )
    )
    if release_hit_id is not None:
        # 放行的发送一律排队, 立即发送分支对它不可达。
        try:
            scheduled = await asyncio.to_thread(
                bind_release,
                ctx.config.sync_store_db_path,
                release_hit_id,
                idempotency_key=idempotency_key,
                content_hash=content_hash,
                enqueue=enqueue,
            )
        except ReleaseBindError as exc:
            raise APIError(exc.code, exc.message, source="sqlite") from exc
        except ServiceError as exc:
            _raise_from_service_error(exc)
        return success_payload(
            {"sent": False, "scheduled": True, **_scheduled_send_data(scheduled)},
            request=request,
            source="cli",
        )
    if delay_seconds:
        try:
            scheduled = await asyncio.to_thread(enqueue)
        except ServiceError as exc:
            _raise_from_service_error(exc)
        return success_payload(
            {"sent": False, "scheduled": True, **_scheduled_send_data(scheduled)},
            request=request,
            source="cli",
        )
    try:
        result = await asyncio.to_thread(
            svc.send,
            req,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
            confirmed=True,
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    # Real send succeeded — record it in the ledger (audit; the reservation already prevents replay).
    ledger.mark_sent(idempotency_key, result.message_id, now_ms=ts)

    data = {
        "internal_id": result.internal_id,
        "sent": True,
        "mode": result.mode,
        "message_id": result.message_id,
        "archived_to_sent": result.archived_to_sent,
        "method": result.method,
        "to_count": result.to_count,
        "cc_count": result.cc_count,
        "attachments": result.attachments,
        "warnings": result.warnings,
    }
    return success_payload(data, request=request, source="cli")


@router.post(
    "/{internal_id:int}/draft-plan",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[DraftPlanResult],
    response_model_exclude_unset=True,
)
async def draft_plan(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """compose 预填单一数据源 (A4: in-process MailWriteService.compose_plan)。

    body (DraftPlanOpts 子集): {mode}。返回收件人 / 主题 / 正文 HTML
    (reply 用 LLM reply_suggestion 转的 HTML, forward 用原文引用块 HTML)。
    dry-run → 无 auth。data = DraftPlanResult **snake_case 原样透传**
    (reply_html / forward_intro_html / reply_source) —— 勿 camelCase (gotcha #8)。
    """
    opts = body or {}
    # draft-plan 无 body/recipient override, 仅 mode (compose 打开时调一次)。
    req = _compose_request_from_body(internal_id, {"mode": opts.get("mode")})
    svc = MailWriteService(get_service_ctx())
    try:
        data = await asyncio.to_thread(svc.compose_plan, req)
    except ServiceError as exc:
        _raise_from_service_error(exc)

    return success_payload(data, request=request, source="cli")


# ===========================================================================
# POST /api/email/{internal_id}/pin — CLI `email pin|unpin`
# ===========================================================================


@router.post(
    "/{internal_id:int}/pin",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[PinResult],
    response_model_exclude_unset=True,
)
async def pin_email(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """置顶 / 取消置顶邮件 (A3: in-process MailWriteService.set_pin / set_pins / plan_pin)。

    body (PinOpts): {pinned: bool, ids?, cascadeThread?, dryRun?}。``pinned=true`` → pin,
    ``false`` → unpin (镜像 write_ops.ts pinArgs: ``email pin|unpin <id>``)。写 SQLite
    is_pinned; mail-sync 不读不写该字段 → **不做** pm2 检测。dry-run 跳过 auth。
    - 单封 (无 ids / 无 cascadeThread): data = {internal_id, is_pinned, changed, dry_run}
      (历史形状, ElectronApi/HttpApi 只读 is_pinned)。
    - 批量 ``ids: [1,2,3]`` (与 path id 互斥, 镜像 flag) 或 ``cascadeThread`` (线程虚拟头
      级联取消置顶, 仅 ``pinned=false`` 合法): data **额外**带 {internal_ids, changed_ids,
      not_found?}, ``internal_id`` 仍是主 id (path / ids 首项) 以兼容既有读法。
    dry-run 只支持单封 (plan_pin 是纯预览, 不查线程成员)。
    """
    opts = body or {}
    pinned = opts.get("pinned")
    if not isinstance(pinned, bool):
        raise APIError(
            "E_INVALID_ARG",
            f"pinned (bool) required, got {pinned!r}",
            source="cli",
        )
    dry_run = bool(opts.get("dryRun"))
    cascade_thread = bool(opts.get("cascadeThread"))
    ids = opts.get("ids")
    has_ids = isinstance(ids, list) and len(ids) > 0
    if has_ids:
        internal_ids = _coerce_flag_ids(ids)
    else:
        if not is_strict_sqlite_id(internal_id, allow_zero=True):
            raise APIError(
                "E_INVALID_ARG",
                f"internal_id must be a non-negative SQLite int64 integer, got {internal_id!r}",
                source="cli",
            )
        internal_ids = [internal_id]
    # 显式意图决定响应形状: 传了 ids / cascadeThread 就给批量块 (哪怕只有一个 id),
    # 什么都没传才走历史单封形状。
    batch_mode = cascade_thread or has_ids

    svc = MailWriteService(get_service_ctx())
    try:
        if dry_run:
            data = await asyncio.to_thread(svc.plan_pin, internal_ids[0], pinned=pinned)
        elif batch_mode:
            batch = await asyncio.to_thread(
                svc.set_pins,
                internal_ids,
                pinned=pinned,
                cascade_thread=cascade_thread,
                actor=Actor(kind="http", authenticated=True, label="cf-access"),
            )
            data = {
                "internal_id": internal_ids[0],
                "is_pinned": batch.is_pinned,
                "changed": bool(batch.changed_ids),
                "internal_ids": batch.updated_ids,
                "changed_ids": batch.changed_ids,
                "dry_run": False,
            }
            if batch.not_found:
                data["not_found"] = batch.not_found
        else:
            result = await asyncio.to_thread(
                svc.set_pin,
                internal_ids[0],
                pinned=pinned,
                actor=Actor(kind="http", authenticated=True, label="cf-access"),
            )
            data = {
                "internal_id": result.internal_id,
                "is_pinned": result.is_pinned,
                "changed": result.changed,
                "dry_run": False,
            }
    except ServiceError as exc:
        _raise_from_service_error(exc)

    return success_payload(data, request=request, source="cli")


# ===========================================================================
# POST /api/email/{internal_id}/reply-suggestion — 写 reply_suggestion_md (SSoT)
# ===========================================================================


@router.post(
    "/{internal_id:int}/reply-suggestion",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[ReplySuggestionResult],
    response_model_exclude_unset=True,
)
async def set_reply_suggestion(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """写邮件回复建议 markdown 到 SQLite ``llm_processing.labels_json`` (SSoT)。

    body: {replySuggestionMd: str}。SQLite 是 reply_suggestion 的 SSoT (LLM 生成 +
    前端 chat / 用户改动回灌); compose 取建议时读同一字段。**不做** pm2 检测
    (mail-sync 不读写该字段)。404 当 internal_id 无对应邮件。
    data = {internal_id, reply_suggestion_md, chars}。
    """
    opts = body or {}
    reply_md = opts.get("replySuggestionMd")
    if not isinstance(reply_md, str) or not reply_md.strip():
        raise APIError(
            "E_INVALID_ARG",
            f"replySuggestionMd (non-empty string) required, got {reply_md!r}",
            source="cli",
        )

    svc = MailWriteService(get_service_ctx())
    try:
        result = await asyncio.to_thread(
            svc.set_reply_suggestion,
            internal_id,
            reply_md,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    data = {
        "internal_id": result.internal_id,
        "reply_suggestion_md": result.reply_suggestion_md,
        "chars": result.chars,
    }
    return success_payload(data, request=request, source="cli")


# ===========================================================================
# POST /api/email/{internal_id}/ai-fields — 写 AI Action / Priority / Review Status
# ===========================================================================


@router.post(
    "/{internal_id:int}/ai-fields",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[SetAIFieldsResult],
    response_model_exclude_unset=True,
)
async def set_ai_fields(
    request: Request,
    internal_id: int,
    body: Optional[dict[str, Any]] = None,
):
    """覆盖邮件的 AI 分类字段 (AI Action / Priority / Review Status) 到 SQLite SSoT。

    body (camelCase): {aiAction?, aiPriority?, aiReviewStatus?}。至少一项非空。合法枚举
    严格取自 src/llm_agent/schema.py (aiAction 按邮件 mailbox 收/发件箱分; aiPriority ∈
    PRIORITY_ENUM; aiReviewStatus ∈ {reviewed, pending})。非法值 → 400; 缺邮件 → 404。
    **不做** pm2 检测。data = {internal_id, ai_action, ai_priority, ai_review_status}
    (实际落库值, 未传字段为 null)。
    """
    opts = body or {}
    action = opts.get("aiAction")
    priority = opts.get("aiPriority")
    review_status = opts.get("aiReviewStatus")

    # 类型校验 (非空时必须是 str) — 早于 service 构造, 与 reply-suggestion 同款。
    for name, val in (
        ("aiAction", action),
        ("aiPriority", priority),
        ("aiReviewStatus", review_status),
    ):
        if val is not None and not isinstance(val, str):
            raise APIError(
                "E_INVALID_ARG",
                f"{name} must be a string when provided, got {val!r}",
                source="cli",
            )
    if action is None and priority is None and review_status is None:
        raise APIError(
            "E_INVALID_ARG",
            "at least one of aiAction / aiPriority / aiReviewStatus required",
            source="cli",
        )

    svc = MailWriteService(get_service_ctx())
    try:
        result = await asyncio.to_thread(
            svc.set_ai_fields,
            internal_id,
            action=action,
            priority=priority,
            review_status=review_status,
            actor=Actor(kind="http", authenticated=True, label="cf-access"),
        )
    except ServiceError as exc:
        _raise_from_service_error(exc)

    data = {
        "internal_id": result.internal_id,
        "ai_action": result.action,
        "ai_priority": result.priority,
        "ai_review_status": result.review_status,
    }
    return success_payload(data, request=request, source="cli")
