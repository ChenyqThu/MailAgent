"""email enriched 视图路由 — /api/email/* (enriched 读端点)。

与 routers/email.py **同 prefix 不同文件**: email.py 装 CLI-契约镜像的 CRUD/搜索/写端点，
本文件专装收件箱 UI 主力的 **enriched 读视图** (email_metadata +
llm_processing 的 JOIN，非 repo-backed 单表)。tags=['email-enriched'] 便于 OpenAPI 分组。

实现的 5 端点 (handoff §2 + gotcha #4):
  GET  /api/email/list-enriched        — listEnriched (metadata snippet + AI chip JOIN)
  GET  /api/email/mailboxes            — listMailboxes (mailbox 汇总计数，**本 sprint 必须**)
  GET  /api/email/thread/{thread_id}   — listByThread (单线程兄弟邮件，ASC)
  POST /api/email/threads              — listByThreads (批量线程 → {thread_id: items[]})
  POST /api/email/ai-fields            — aiFields (ids → {id: AIFields}，LLM 标签 JOIN)

这些视图的 wire ``data`` 形状 1:1 镜像 **Electron 主进程 handler**
(frontend/src/electron/main/handlers/email.ts 的 listEmailsEnriched / listMailboxes /
listEmailsByThread(s) / getAIFields)，让 web HttpApi 能与
ElectronApi 同形复用 EnrichedEmailMeta / MailboxSummary / AIFields
(frontend/src/shared/api/types.ts) 类型，无须跨 main/renderer 边界。

**SQLite SSoT 直读**: 不经 CLI subprocess，借 ``repo._connect()`` 起短命连接 (timeout=30,
per-call open/close)，WAL 下与 mail-sync writer 并发安全 (gotcha #13)。

**防御式 schema 适配** (gotcha #4 "graceful 返回空/降级，勿 throw" + 现有 search 端点
吞 OperationalError 的同款韧性)：enriched JOIN 依赖 v13/v14 迁移列
(``processing_status`` / ``ai_priority`` / ``ai_action``) 与 ``llm_processing`` 表
(src/llm_agent/store.py 建)。生产库齐全；裸/旧库或测试 fixture 可能缺。本模块**启动前探测**
实际 schema，缺失的列/表降级为 NULL (该行 AI 字段空着)，核心 enriched 列表/mailbox 仍可用，
绝不让端点因 schema 漂移 500。

统一响应走 app.success_envelope / app.APIError；鉴权挂 Depends(verify_cf_access)。
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any, Mapping, Optional

from fastapi import APIRouter, Body, Depends, Query, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_repository
from src.api.schemas import (
    EmailAIFieldsItem,
    EmailListItem,
    EnrichedEmailItem,
    MailboxSummaryItem,
    SuccessEnvelope,
)
from src.repository import email_views_repository as _ev_repo

if TYPE_CHECKING:
    from src.repository import EmailRepository

router = APIRouter(prefix="/api/email", tags=["email-enriched"])

# C10: batch 端点 (threads / ai-fields / list-enriched internalIds) 从请求体/
# query 构 ``IN (...)`` SQL。无界列表会撑爆 SQLite 变量上限 (SQLITE_MAX_VARIABLE_NUMBER,
# 默认 999) 并阻塞连接。统一 cap 批量基数 ≤500 (远低于变量上限, 留余量给其它绑定参数),
# 超限 → 400 E_INVALID_ARG (调用方应分页/分批)。
BATCH_IDS_MAX = 500


def _reject_oversized_batch(n: int, *, field: str) -> None:
    """批量基数 > BATCH_IDS_MAX → raise E_INVALID_ARG (→ 400)。

    在 SQL 构建前调用 (de-dupe 后的实际计数), 避免无界 ``IN (...)`` 撑爆 SQLite
    变量限制 / 长时间占用连接。``field`` 是出错的请求字段名 (内嵌进 message)。
    """
    if n > BATCH_IDS_MAX:
        raise APIError(
            "E_INVALID_ARG",
            f"{field} batch too large: {n} > {BATCH_IDS_MAX} max; "
            "split into smaller batches",
            source="sqlite",
        )


# ===========================================================================
# AI label mapping — Python 端口，1:1 对齐 frontend/src/shared/lib/ai_mapping.ts
# (handlers/email.ts 用同名 helper 把 labels_json 原始值映成前端 enum)。
# 改这里时同步改 ai_mapping.ts，否则 web 与 electron 行为分叉。
# ===========================================================================


def _map_priority(raw: Optional[str]) -> Optional[str]:
    """emoji-中文 priority → 5-slug enum (critical/urgent/important/normal/low)。

    镜像 ai_mapping.ts::mapPriority — 按中文子串匹配 (不依赖 emoji)，顺序敏感
    ('重要' 在 '一般' 前)。无法识别 → None。
    """
    if not raw or not isinstance(raw, str):
        return None
    if "紧急" in raw or "Critical" in raw:
        return "critical"
    if "紧迫" in raw or "严重" in raw or "Urgent" in raw:
        return "urgent"
    if "重要" in raw or "Important" in raw:
        return "important"
    if "一般" in raw or "普通" in raw or "Normal" in raw:
        return "normal"
    if "低" in raw or "Low" in raw:
        return "low"
    return None


def _map_language(raw: Optional[str]) -> str:
    """LLM 语言串 → 2-letter ('zh'/'en'/'unknown')。镜像 ai_mapping.ts::mapLanguage。"""
    if not raw or not isinstance(raw, str):
        return "unknown"
    s = raw.lower()
    if "中文" in raw or s in ("chinese", "zh", "zh-cn"):
        return "zh"
    if s in ("english", "en", "en-us", "en-gb"):
        return "en"
    return "unknown"


def _map_sentiment(raw: Optional[str]) -> Optional[str]:
    """sentiment 透传 (agent 暂不产出)。镜像 ai_mapping.ts::mapSentiment。"""
    if not raw or not isinstance(raw, str):
        return None
    return raw


def _map_review_status(raw: Optional[str]) -> Optional[str]:
    """llm_processing.status → 'pending'/'reviewed'/None。镜像 ai_mapping.ts::mapReviewStatus。"""
    if not raw or not isinstance(raw, str):
        return None
    if raw == "success":
        return "reviewed"
    if raw in ("failed", "gave_up", "pending"):
        return "pending"
    return None


def _parse_labels(raw: Optional[str]) -> Optional[dict[str, Any]]:
    """labels_json 安全解析 → dict | None。镜像 ai_mapping.ts::parseLabels (容错 malformed)。"""
    if not raw or not isinstance(raw, str):
        return None
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _as_bool(n: Any) -> bool:
    """SQLite int → bool。镜像 handlers/email.ts::asBool (仅 1 为 True)。"""
    return n == 1


def _notion_url(page_id: Optional[str]) -> Optional[str]:
    """page_id → bare notion.so URL。镜像 handlers/email.ts::notionUrl。"""
    if not page_id:
        return None
    return f"https://www.notion.so/{page_id.replace('-', '')}"


# ===========================================================================
# Schema 探测 — 适配生产 (全列 + llm_processing) vs 裸/旧/测试库 (缺迁移列/表)。
# 结果按 db_path 进程内 memo (schema 在进程生命周期内不变；mail-sync 迁移在另一进程，
# 但 serve-api 与之共享同一物理库且 v4 迁移在 SyncStore 初始化期完成，API 进程只读)。
# ===========================================================================

# {db_path_str: {"meta_cols": set[str], "has_llm": bool}}
_SCHEMA_CACHE: dict[str, dict[str, Any]] = {}


def _probe_schema(repo: "EmailRepository") -> dict[str, Any]:
    """探测 email_metadata 列集合 + llm_processing 表是否存在 (下沉至 email_views_repository)."""
    return _ev_repo.probe_schema(repo, cache=_SCHEMA_CACHE)


_list_item_meta_cols = _ev_repo.list_item_meta_cols


def _shape_list_item(row: Mapping[str, Any]) -> dict[str, Any]:
    """email_metadata 行 → EmailList_EmailListItem wire dict。

    镜像 handlers/email.ts::shapeListItem (前端 EmailMeta 形状)。enriched 视图与
    listByThread(s) 共用此基。``subject``/``sender`` 空缺归 ''；bool 列归一。
    """
    return {
        "internal_id": row["internal_id"],
        "message_id": row["message_id"],
        "thread_id": row["thread_id"],
        "subject": row["subject"] or "",
        "sender": row["sender"] or "",
        "sender_name": row["sender_name"],
        # to_addr 早就在 SELECT 列里，只是从没投影出来 ——
        # 列表面的「收件人是我」筛选轴要它 (handlers/email.ts::shapeListItem 同步镜像)。
        "to_addr": row["to_addr"],
        # v58 派生列 (task 08-14 WP-5): sender 的归一裸小写地址。前端列表的
        # isBotSender 读它 —— sender 不保证是裸地址 (68% 的行是整个 From 头),
        # 拿 sender 判会去读发件人自己填的显示名。旧库无此列时降级 NULL
        # (见 _list_item_meta_cols 的 schema 探测)。
        "sender_email": row["sender_email"],
        "date_received": row["date_received"],
        "mailbox": row["mailbox"],
        "is_read": _as_bool(row["is_read"]),
        "is_flagged": _as_bool(row["is_flagged"]),
        "sync_status": row["sync_status"],
        "notion_page_id": row["notion_page_id"],
        "notion_url": _notion_url(row["notion_page_id"]),
        "snippet": row["snippet"],
    }


# ===========================================================================
# ORDER BY 白名单 — handlers/email.ts::ENRICHED_ORDER_BY 的手抄镜像。
#
# 🔴 跨语言一致性闸 = tests/config/test_email_sort_parity.py（词表 + 逐条 SQL 模板）。
# 消灭不掉这份镜像：桌面走 better-sqlite3 主进程 DAO、远程走 serve-api，两条 wire
# 各自建 SQL，没有可共享的运行时载体。漂了的后果是「同一封邮件在桌面和远程网页排在
# 不同位置」，两边各自看都自洽，没有任何报错。
#
# 用户输入不拼进 SQL：order_by / sort_dir 先经 _normalize_* 落到词表内，再查这张
# **常量**表取整段模板，`{dir}` 只会被 'ASC' / 'DESC' 两个字面量替换。
# ===========================================================================

# 名次值与 frontend/src/shared/lib/emailSort.ts::PRIORITY_RANK 一致；中文子串匹配
# 顺序与 _map_priority / ai_mapping.ts::mapPriority 一致（'重要' 在 '一般' 之前）。
_PRIORITY_RANK_UNKNOWN = 0

# `priority_raw` 是 SELECT 的输出别名（SQLite 允许 ORDER BY 表达式里引用它），所以
# 这段 CASE 自动继承上面 COALESCE(主表列, labels_json) 的取数语义与 schema 降级。
_PRIORITY_RANK_SQL = """CASE
      WHEN priority_raw LIKE '%紧急%' OR priority_raw LIKE '%Critical%' THEN 5
      WHEN priority_raw LIKE '%紧迫%' OR priority_raw LIKE '%严重%' OR priority_raw LIKE '%Urgent%' THEN 4
      WHEN priority_raw LIKE '%重要%' OR priority_raw LIKE '%Important%' THEN 3
      WHEN priority_raw LIKE '%一般%' OR priority_raw LIKE '%普通%' OR priority_raw LIKE '%Normal%' THEN 2
      WHEN priority_raw LIKE '%低%' OR priority_raw LIKE '%Low%' THEN 1
      ELSE 0
    END"""

# 未分类（LLM 没跑过 / 值无法识别 → 名次 0）恒沉到最末：升序时若只按名次排，
# 「由低到高」会把一整片没跑过 AI 的邮件顶到最前面。故首列是与方向无关的 null-guard。
ENRICHED_ORDER_BY: dict[str, str] = {
    "date": "m.date_received {dir} NULLS LAST, m.internal_id {dir}",
    # 显示名优先、空串回落地址 —— 列表行显示的就是这个值，按「看到的字」排。
    "sender": (
        "COALESCE(NULLIF(m.sender_name, ''), m.sender) COLLATE NOCASE {dir}, "
        "m.internal_id {dir}"
    ),
    "subject": "m.subject COLLATE NOCASE {dir}, m.internal_id {dir}",
    "importance": (
        f"(CASE WHEN ({_PRIORITY_RANK_SQL}) = {_PRIORITY_RANK_UNKNOWN} "
        f"THEN 1 ELSE 0 END) ASC, ({_PRIORITY_RANK_SQL}) {{dir}}, "
        "m.internal_id {dir}"
    ),
}

EMAIL_SORT_KEYS = ["date", "sender", "subject", "importance"]
EMAIL_SORT_DIRS = ["desc", "asc"]
DEFAULT_SORT_KEY = "date"
DEFAULT_SORT_DIR = "desc"

_SQL_DIR = {"asc": "ASC", "desc": "DESC"}


def _build_enriched_order_by(
    order_by: Optional[str], sort_dir: Optional[str]
) -> str:
    """(order_by, sort_dir) → ORDER BY 子句。

    非法/缺省值静默回落到 date DESC（镜像 emailSort.ts::normalizeSortKey/Dir 的
    宽容语义：唯一的调用方是我们自己带类型的前端，为一个拼错的 query 参数把整页
    列表 400 掉不划算）。
    """
    key = order_by if order_by in EMAIL_SORT_KEYS else DEFAULT_SORT_KEY
    direction = sort_dir if sort_dir in EMAIL_SORT_DIRS else DEFAULT_SORT_DIR
    return ENRICHED_ORDER_BY[key].replace("{dir}", _SQL_DIR[direction])


# ===========================================================================
# GET /api/email/list-enriched — listEnriched (收件箱主列表，本 sprint 必须)
# ===========================================================================

ENRICHED_LIMIT_MAX = 3000  # 对齐 handlers/email.ts (前端 MAX_PAGES*PAGE_SIZE=3000)


@router.get(
    "/list-enriched",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[list[EnrichedEmailItem]],
    response_model_exclude_unset=True,
)
async def list_enriched(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
    # camelCase = 前端 ListOpts 契约 (types.ts)；snake_case alias 兼容 CLI 口径
    # (与 email.py list 端点 F2 修法一致: 两种都绑，避免静默丢弃 filter)。
    mailbox: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    since: Optional[str] = Query(None, alias="sinceDate"),
    until: Optional[str] = Query(None, alias="untilDate"),
    from_addr: Optional[str] = Query(None, alias="fromAddr"),
    subject: Optional[str] = Query(None),
    is_read: Optional[bool] = Query(None, alias="isRead"),
    is_flagged: Optional[bool] = Query(None, alias="isFlagged"),
    has_notion: Optional[bool] = Query(None, alias="hasNotion"),
    internal_ids: Optional[str] = Query(
        None,
        alias="internalIds",
        description="逗号分隔 internal_id 白名单 (pinned-supplement / 已知 id 批量取)",
    ),
    order_by: Optional[str] = Query(
        None,
        alias="orderBy",
        description="排序键 date|sender|subject|importance (缺省/非法 → date)",
    ),
    sort_dir: Optional[str] = Query(
        None,
        alias="sortDir",
        description="排序方向 desc|asc (缺省/非法 → desc)",
    ),
    limit: int = Query(100, ge=1, le=ENRICHED_LIMIT_MAX),
    offset: int = Query(0, ge=0),
):
    """收件箱 enriched 列表 — metadata + snippet + AI chip + attach_count + 线程。

    data = EnrichedEmailMeta[] (types.ts): EmailMeta + {snippet/
    lang/ai_priority/ai_action/ai_category/attach_count/is_important/processing_status}。
    1:1 镜像 handlers/email.ts::listEmailsEnriched —— 含 ``skipped`` 守卫 (调用方未显式
    查 status 时排除陈旧/过滤行，与 mailbox 计数口径一致)。snippet 直接读取
    email_metadata 去规范化列，列表查询不 JOIN / 不读取 email_body blob。

    AI 字段经 ``llm_processing.labels_json`` LEFT JOIN + 主表 ai_priority/ai_action
    COALESCE 提升 (v14)。schema 缺这些列/表时 (旧/裸/测试库) 降级 NULL，列表仍出数据。

    ``orderBy`` / ``sortDir`` = 列表排序（白名单见 ENRICHED_ORDER_BY，与桌面 DAO
    逐条对账）。排序下沉到 SQL 而非前端切片：``LIMIT`` 决定的是「取哪 N 封」，
    在前端排只会把「按发件人排序的前 800 封」变成「按日期取的 800 封里再排一遍」。
    """
    parsed_ids: Optional[list[int]] = None
    if internal_ids:
        try:
            parsed_ids = [
                int(x) for x in internal_ids.split(",") if x.strip() != ""
            ]
        except ValueError:
            raise APIError(
                "E_INVALID_ARG",
                f"internalIds must be comma-separated integers, got {internal_ids!r}",
                source="sqlite",
            )
        # C10: cap the IN(...) whitelist size before it reaches SQL.
        _reject_oversized_batch(len(parsed_ids), field="internalIds")

    opts: dict[str, Any] = {
        "mailbox": mailbox,
        "status": status,
        "since": since,
        "until": until,
        "from_addr": from_addr,
        "subject": subject,
        "is_read": is_read,
        "is_flagged": is_flagged,
        "has_notion": has_notion,
        "internal_ids": parsed_ids,
    }

    schema = _probe_schema(repo)
    rows = _ev_repo.query_enriched_rows(
        repo,
        opts=opts,
        meta_cols=schema["meta_cols"],
        has_llm=schema["has_llm"],
        order_by_sql=_build_enriched_order_by(order_by, sort_dir),
        limit=limit,
        offset=offset,
    )

    data = [_shape_enriched_item(r) for r in rows]
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(data), "limit": limit, "offset": offset},
    )


def _shape_enriched_item(row: Mapping[str, Any]) -> dict[str, Any]:
    """enriched 行 → EnrichedEmailMeta wire dict。镜像 handlers/email.ts::shapeEnrichedItem。

    snippet 直接来自 email_metadata 去规范化列；lang/ai_priority 经映射；
    ai_action/ai_category 原样透传 (中文 label)。
    """
    base = _shape_list_item(row)
    base.update(
        {
            "is_important": _as_bool(row["is_important"]),
            "snippet": row["snippet"],
            "lang": _map_language(row["lang_raw"]),
            "ai_priority": _map_priority(row["priority_raw"]),
            "ai_action": row["action_raw"] if row["action_raw"] is not None else None,
            "ai_category": (
                row["category_raw"] if row["category_raw"] is not None else None
            ),
            "attach_count": row["attach_count"] or 0,
            "processing_status": (
                row["processing_status"]
                if row["processing_status"] is not None
                else None
            ),
            # 原始 llm_processing.status (pending/success/failed) —— 见 SELECT 处注释。
            "llm_status": (
                row["llm_status"] if row["llm_status"] is not None else None
            ),
        }
    )
    return base


# ===========================================================================
# GET /api/email/mailboxes — listMailboxes (sidebar 汇总，本 sprint 必须)
# ===========================================================================


@router.get(
    "/mailboxes",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[list[MailboxSummaryItem]],
    response_model_exclude_unset=True,
)
async def list_mailboxes(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
):
    """mailbox 维度汇总 — total/unread/flagged/failed (sidebar 虚拟条目用)。

    data = MailboxSummary[] (types.ts): {mailbox, total, unread, flagged, failed}。
    1:1 镜像 handlers/email.ts::listMailboxes —— 排除 ``skipped`` (口径对齐
    list-enriched，否则 sidebar 数 ≠ 列表数) + NULL/空 mailbox。total DESC 排序。
    """
    rows = _ev_repo.query_mailbox_summaries(repo)

    data = [
        {
            "mailbox": r["mailbox"],
            "total": r["total"] or 0,
            "unread": r["unread"] or 0,
            "flagged": r["flagged"] or 0,
            "failed": r["failed"] or 0,
        }
        for r in rows
        if r["mailbox"]
    ]
    return success_payload(
        data, request=request, source="sqlite", meta_extra={"count": len(data)}
    )


# ===========================================================================
# GET /api/email/thread/{thread_id} — listByThread (单线程兄弟邮件)
# ===========================================================================


@router.get(
    "/thread/{thread_id}",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[list[EmailListItem]],
    response_model_exclude_unset=True,
)
async def list_by_thread(
    request: Request,
    thread_id: str,
    repo: "EmailRepository" = Depends(get_repository),
):
    """单线程的兄弟邮件 list-item — Thread 侧栏用。

    data = EmailMeta[] (EmailList_EmailListItem)。1:1 镜像
    handlers/email.ts::listEmailsByThread —— **ASC** 日期序 (会话自上而下读) +
    **全 sync_status** (不锁 synced，与渲染列表一致；区别 repo.get_thread_members
    的 synced_only=True/DESC，那是 Notion fanout 专用语义)。空 thread_id → []。
    """
    if not thread_id:
        return success_payload(
            [], request=request, source="sqlite", meta_extra={"count": 0}
        )

    schema = _probe_schema(repo)
    rows = _ev_repo.query_thread_rows(repo, thread_id, meta_cols=schema["meta_cols"])

    data = [_shape_list_item(r) for r in rows]
    return success_payload(
        data, request=request, source="sqlite", meta_extra={"count": len(data)}
    )


# ===========================================================================
# POST /api/email/threads — listByThreads (批量线程 → {thread_id: items[]})
# ===========================================================================


@router.post(
    "/threads",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[dict[str, list[EmailListItem]]],
    response_model_exclude_unset=True,
)
async def list_by_threads(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
    body: dict[str, Any] = Body(
        default={},
        description='{"threadIds": ["thread-A", ...]} — 批量取兄弟邮件，单 SQL',
    ),
):
    """批量线程兄弟邮件 — 一次 SQL 取多 thread_id，替代前端 per-thread fan-out。

    body = {threadIds: string[]}；data = {thread_id: EmailMeta[]} (键缺即无命中)。
    1:1 镜像 handlers/email.ts::listEmailsByThreads —— de-dupe + 丢空 id，组内
    ASC 日期序 (与 list-by-thread 同形)。空/非法输入 → {}。
    """
    thread_ids_raw = body.get("threadIds") if isinstance(body, dict) else None
    if not isinstance(thread_ids_raw, list):
        return success_payload(
            {}, request=request, source="sqlite", meta_extra={"count": 0}
        )
    # de-dupe + 丢空 (保序无关，IN 集合)；不信任调用方预清洗。
    seen: set[str] = set()
    ids: list[str] = []
    for t in thread_ids_raw:
        if isinstance(t, str) and t and t not in seen:
            seen.add(t)
            ids.append(t)
    if not ids:
        return success_payload(
            {}, request=request, source="sqlite", meta_extra={"count": 0}
        )
    # C10: cap the IN(...) batch size (de-duped count) before SQL.
    _reject_oversized_batch(len(ids), field="threadIds")

    schema = _probe_schema(repo)
    rows = _ev_repo.query_threads_rows(repo, ids, meta_cols=schema["meta_cols"])

    out: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        item = _shape_list_item(r)
        tid = item["thread_id"]
        if not tid:
            continue
        out.setdefault(tid, []).append(item)
    return success_payload(
        out, request=request, source="sqlite", meta_extra={"count": len(out)}
    )


# ===========================================================================
# POST /api/email/ai-fields — aiFields (ids → {id: AIFields})
# ===========================================================================


@router.post(
    "/ai-fields",
    dependencies=[Depends(verify_cf_access)],
    response_model=SuccessEnvelope[dict[str, EmailAIFieldsItem]],
    response_model_exclude_unset=True,
)
async def ai_fields(
    request: Request,
    repo: "EmailRepository" = Depends(get_repository),
    body: dict[str, Any] = Body(
        default={},
        description='{"internalIds": [1001, ...]} — 按 id 批量取 LLM 标签字段',
    ),
):
    """按 internal_id 批量取 AI 字段 (LLM 标签 + processing_status + 来源模型)。

    body = {internalIds: number[]}；data = {internal_id(str): AIFields}。
    单条 AIFields (types.ts) 镜像 handlers/email.ts::getAIFields:
    {internal_id, processing_status, mailbox, is_read, is_flagged, ai_priority,
    ai_action, ai_review_status, sentiment, ai_model, labels_raw}。
    handoff §2 矩阵指定 batch (ids → map)，对齐 /snippets 形 (前端可一次取整页可见行)。

    AI 来源 = llm_processing (labels_json/status/model)。schema 无 processing_status
    列 / 无 llm_processing 表时 (旧/裸/测试库) 这些字段降级 NULL，仍返回 metadata 部分。
    无对应 email_metadata 行的 id 不出现在 map。
    """
    ids_raw = body.get("internalIds") if isinstance(body, dict) else None
    if not isinstance(ids_raw, list):
        return success_payload(
            {}, request=request, source="sqlite", meta_extra={"count": 0}
        )
    seen: set[int] = set()
    ids: list[int] = []
    for n in ids_raw:
        if isinstance(n, bool):
            continue
        if isinstance(n, int) and n >= 0 and n not in seen:
            seen.add(n)
            ids.append(n)
    if not ids:
        return success_payload(
            {}, request=request, source="sqlite", meta_extra={"count": 0}
        )
    # C10: cap the IN(...) batch size (de-duped count) before SQL.
    _reject_oversized_batch(len(ids), field="internalIds")

    schema = _probe_schema(repo)
    rows = _ev_repo.query_ai_fields_rows(
        repo,
        ids,
        meta_cols=schema["meta_cols"],
        has_llm=schema["has_llm"],
    )

    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        out[str(r["internal_id"])] = _shape_ai_fields(r)
    return success_payload(
        out, request=request, source="sqlite", meta_extra={"count": len(out)}
    )


def _shape_ai_fields(row: Mapping[str, Any]) -> dict[str, Any]:
    """ai-fields 行 → AIFields wire dict。镜像 handlers/email.ts::getAIFields。

    labels_json 安全解析后提升 priority/action_type/sentiment；ai_review_status
    映自 llm_processing.status；ai_model = llm_processing.model (不在 labels_json)。

    task 08-27 P4a 追加六个字段（团队页预处理执行详情用，命名沿 llm_processing 列名）：
    ``llm_status``（🔴 **原始** status 透传 —— ``ai_review_status`` 把 failed/pending
    都映成 'pending'，失败行在读侧因此分不出来，这是 r10 §0 抓到的缺陷的根子）·
    ``latency_ms`` · ``input_tokens`` · ``output_tokens`` · ``retry_count`` ·
    ``last_error``。无 llm_processing 行 / 旧库缺表时全部 null。
    """
    labels = _parse_labels(row["labels_json"])
    priority_raw = (
        labels.get("priority")
        if labels and isinstance(labels.get("priority"), str)
        else None
    )
    action_raw = (
        labels.get("action_type")
        if labels and isinstance(labels.get("action_type"), str)
        else None
    )
    sentiment_raw = (
        labels.get("sentiment")
        if labels and isinstance(labels.get("sentiment"), str)
        else None
    )
    return {
        "internal_id": row["internal_id"],
        "processing_status": (
            row["processing_status"]
            if row["processing_status"] is not None
            else None
        ),
        "mailbox": row["mailbox"] if row["mailbox"] is not None else None,
        "is_read": _as_bool(row["is_read"]),
        "is_flagged": _as_bool(row["is_flagged"]),
        "ai_priority": _map_priority(priority_raw),
        "ai_action": action_raw,
        "ai_review_status": _map_review_status(row["llm_status"]),
        "sentiment": _map_sentiment(sentiment_raw),
        "ai_model": row["llm_model"] if row["llm_model"] is not None else None,
        "labels_raw": labels,
        "llm_status": row["llm_status"] if row["llm_status"] is not None else None,
        "latency_ms": row["latency_ms"] if row["latency_ms"] is not None else None,
        "input_tokens": (
            row["input_tokens"] if row["input_tokens"] is not None else None
        ),
        "output_tokens": (
            row["output_tokens"] if row["output_tokens"] is not None else None
        ),
        "retry_count": row["retry_count"] if row["retry_count"] is not None else None,
        "last_error": row["last_error"] if row["last_error"] is not None else None,
    }
