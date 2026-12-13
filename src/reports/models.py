"""报告块模型（ReportDoc DSL）—— LLM 输出 + 后端组装的结构化报告 SSoT。

前端 BlockRenderer 是这套 JSON 的消费方；契约见
docs/archive/2026-06/report-agent-frontend-handoff.md §5。下面的 block builder 函数保证字段名
与前端 TS 类型 1:1 对齐 —— **改字段名必须同步改 handoff 文档 + 前端**。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

REPORT_DOC_VERSION = 1
REPORT_CADENCES = ("daily", "weekly", "monthly", "custom")

# Author id for a report written from manual chat, where no custom agent owns the run. Deliberately
# not a `report_agent` row (the assistant is not a configurable agent) — `/reports/custom` accepts
# it alongside real agent ids, and the Reports tab maps it to a display name instead of showing the
# raw id. Any OTHER unknown id is rejected: without that check the endpoint would mint reports
# belonging to agents that do not exist.
# 🔴 Mirrored in frontend/src/shared/api/reportBlocks.ts (MANUAL_CHAT_REPORT_AGENT_ID).
MANUAL_CHAT_REPORT_AGENT_ID = "custom_ai"

# Public block vocabulary. Frontend runtime schemas mirror this tuple and
# tests/reports/test_block_contract_consistency.py fails loudly on extraction/drift.
REPORT_BLOCK_TYPES = (
    "header",
    "overview",
    "stat_row",
    "section",
    "email_item",
    "key_points",
    "callout",
    "kos_context",
    "action_suggestion",
    "trend",
    "divider",
    "markdown",
    "timeline",
    "checklist",
    "progress",
    "quote",
    "metric_delta",
    "image",
    # 事项进展条目（S5）。新块**必须**同时落前端运行时 schema + 渲染器，否则块契约闸红。
    "matter_item",
)
REPORT_BLOCK_TYPE_SET = frozenset(REPORT_BLOCK_TYPES)

# email_item 的状态徽章键（``badge_keys``），前端按 agents.block.badge.<key> 显示。
# tests/api/test_display_vocab_parity.py 校验前端两份 locale 都有对应键。
REPORT_EMAIL_BADGES = ("replied", "flagged", "pinned")

# Tone enum（与前端 TS Tone 一致）
TONE_NEUTRAL = "neutral"
TONE_INFO = "info"
TONE_SUCCESS = "success"
TONE_WARN = "warn"
TONE_CRITICAL = "critical"


def notion_url(page_id: Optional[str]) -> Optional[str]:
    """notion_page_id → 可点链接（与 repo 全仓一致公式）。"""
    if not page_id:
        return None
    return f"https://www.notion.so/{page_id.replace('-', '')}"


def app_deeplink(internal_id: int) -> str:
    """app 内打开某封邮件的 deeplink 提示（前端可直接用 internal_id 路由）。"""
    return f"mailagent://email/{internal_id}"


def matter_deeplink(public_id: str) -> str:
    """事项的稳定标识形（与 app_deeplink 同款公式）。

    ⚠️ ``mailagent://matter/…`` 目前**不在** electron main 的 deeplink 解析词表里
    （`electron/main/deeplink.ts` 只认 email/calendar/kanban/llm/settings）——
    报告页内点击走 router 导航（`useMatterNavigation`），本字段是给未来外部唤起 /
    复制引用用的稳定形，不是当下的点击实现。
    """
    return f"mailagent://matter/{public_id}"


# ──────────────────────────────────────────────────────────────────────────
# Block builders —— 返回 dict，字段名 = 前端 TS 契约。空字段省略（前端按可选处理）。
# ──────────────────────────────────────────────────────────────────────────

def header(title: str, subtitle: Optional[str] = None, date_label: Optional[str] = None) -> Dict[str, Any]:
    b: Dict[str, Any] = {"type": "header", "title": title}
    if subtitle:
        b["subtitle"] = subtitle
    if date_label:
        b["date_label"] = date_label
    return b


def overview(text: str) -> Dict[str, Any]:
    return {"type": "overview", "text": text}


def stat(key: str, label: str, value: int, tone: str = TONE_NEUTRAL) -> Dict[str, Any]:
    return {"key": key, "label": label, "value": value, "tone": tone}


def stat_row(stats: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"type": "stat_row", "stats": stats}


def section(
    id: str,
    title: str,
    icon: Optional[str] = None,
    intro: Optional[str] = None,
    summary: Optional[str] = None,
) -> Dict[str, Any]:
    b: Dict[str, Any] = {"type": "section", "id": id, "title": title}
    if icon:
        b["icon"] = icon
    if intro:
        b["intro"] = intro
    # summary: 本组整体汇总（可含 [锚文本](#email-<internal_id>) 跳转 + **bold**）。
    # 前端解析 → 下划线跳转链接 / 加粗；缺省则该 section 行为不变（向后兼容）。
    if summary:
        b["summary"] = summary
    return b


def email_item(
    *,
    internal_id: int,
    subject: str,
    sender_name: str,
    time: str,
    sender_addr: Optional[str] = None,
    category: Optional[str] = None,
    priority: Optional[str] = None,
    ai_summary: Optional[str] = None,
    ai_action: Optional[str] = None,
    notion_page_id: Optional[str] = None,
    badges: Optional[List[str]] = None,
    badge_keys: Optional[List[str]] = None,
) -> Dict[str, Any]:
    b: Dict[str, Any] = {
        "type": "email_item",
        "internal_id": internal_id,
        "subject": subject or "(无主题)",
        "sender_name": sender_name or "",
        "time": time,
    }
    if sender_addr:
        b["sender_addr"] = sender_addr
    if category:
        b["category"] = category
    if priority:
        b["priority"] = priority
    if ai_summary:
        b["ai_summary"] = ai_summary
    if ai_action:
        b["ai_action"] = ai_action
    b["source"] = {
        "notion_url": notion_url(notion_page_id),
        "app_deeplink": app_deeplink(internal_id),
    }
    if badges:
        b["badges"] = badges
    if badge_keys:
        b["badge_keys"] = badge_keys
    return b


def matter_item(
    *,
    public_id: str,
    title: str,
    status: str,
    health: str,
    priority: str,
    due_at: Optional[int] = None,
    summary: Optional[str] = None,
    progress: Optional[Dict[str, int]] = None,
    waiting_on: Optional[List[str]] = None,
    next_action: Optional[str] = None,
    signal_count: int = 0,
) -> Dict[str, Any]:
    """事项进展条目（S5）。

    🔴 枚举字段存**原始值**（status/health/priority 的 domain 字面量），中文文案由前端
    i18n 渲染 —— 后端塞中文会同时污染 en-US 与 API 契约（同 matter 事件 payload 纪律）。
    ``due_at`` 同理存 epoch **毫秒**（matter 域的原始时间戳形态），不做本地化格式化。
    """
    b: Dict[str, Any] = {
        "type": "matter_item",
        "public_id": public_id,
        "title": title or "(无标题)",
        "status": status,
        "health": health,
        "priority": priority,
        "deeplink": matter_deeplink(public_id),
    }
    if due_at is not None:
        b["due_at"] = int(due_at)
    if summary:
        b["summary"] = summary
    # 没有完成标志（total=0）时整段省略 —— 渲染一个 0/0 的进度条只是噪音。
    if progress and int(progress.get("total", 0)) > 0:
        b["progress"] = {"done": int(progress.get("done", 0)), "total": int(progress["total"])}
    if waiting_on:
        b["waiting_on"] = list(waiting_on)
    if next_action:
        b["next_action"] = next_action
    if signal_count > 0:
        b["signal_count"] = int(signal_count)
    return b


def key_points(items: List[str], title: Optional[str] = None) -> Dict[str, Any]:
    b: Dict[str, Any] = {"type": "key_points", "items": items}
    if title:
        b["title"] = title
    return b


def callout(body: str, tone: str = TONE_INFO, title: Optional[str] = None) -> Dict[str, Any]:
    b: Dict[str, Any] = {"type": "callout", "tone": tone, "body": body}
    if title:
        b["title"] = title
    return b


def kos_context(entity_slug: str, title: str, snippet: str, source: str = "KOS") -> Dict[str, Any]:
    return {
        "type": "kos_context",
        "entity_slug": entity_slug,
        "title": title,
        "snippet": snippet,
        "source": source,
    }


def action_suggestion(
    id: str, title: str, internal_ids: List[int], action_type: str, detail: Optional[str] = None
) -> Dict[str, Any]:
    # v1 动作按钮禁用态展示（enabled:false），不执行。
    b: Dict[str, Any] = {
        "type": "action_suggestion",
        "id": id,
        "title": title,
        "internal_ids": internal_ids,
        "action_type": action_type,
        "enabled": False,
    }
    if detail:
        b["detail"] = detail
    return b


def trend(
    metric: str,
    points: List[Dict[str, Any]],
    compare: Optional[Dict[str, Any]] = None,
    variant: str = "bar",
) -> Dict[str, Any]:
    b: Dict[str, Any] = {"type": "trend", "metric": metric, "points": points}
    if compare:
        b["compare"] = compare
    if variant != "bar":
        b["variant"] = variant
    return b


def divider() -> Dict[str, Any]:
    return {"type": "divider"}


# Upper bound for a single image block's `src`. Mirrors the markdown block's 50k text cap: the
# only unbounded field a model could otherwise use to push megabytes of base64 into the report
# table (and through every IPC/HTTP hop that later reads the row back). Path-style internal
# references are tens of bytes; the cap only ever bites a runaway data: URI.
# 🔴 Mirrored in frontend/src/shared/api/reportBlocks.ts — tests/reports/test_block_contract_consistency.py
# fails loudly on drift.
MAX_IMAGE_SRC_CHARS = 50_000


def is_internal_image_src(src: str) -> bool:
    """Images in model-authored reports must never trigger an arbitrary network request."""
    return (
        (src.startswith("/") and not src.startswith("//"))
        or src.startswith("mailagent://")
        or src.startswith("app://")
        or src.startswith("data:image/")
    )


def validate_report_blocks(blocks: Any) -> List[Dict[str, Any]]:
    """Defensive server boundary for report_write.

    The gateway performs full zod validation. Python independently pins the public type vocabulary,
    object shape, batch size, and image egress floor before persisting model-authored JSON.
    """
    if not isinstance(blocks, list) or not blocks:
        raise ValueError("blocks must be a non-empty array")
    if len(blocks) > 100:
        raise ValueError("blocks must contain at most 100 items")
    out: List[Dict[str, Any]] = []
    for index, raw in enumerate(blocks):
        if not isinstance(raw, dict):
            raise ValueError(f"blocks[{index}] must be an object")
        block_type = raw.get("type")
        if block_type not in REPORT_BLOCK_TYPE_SET:
            raise ValueError(f"blocks[{index}].type is unsupported: {block_type!r}")
        if block_type == "image":
            src = raw.get("src")
            if not isinstance(src, str) or not is_internal_image_src(src):
                raise ValueError(
                    f"blocks[{index}].src must be an internal app/attachment/data-image reference"
                )
            if len(src) > MAX_IMAGE_SRC_CHARS:
                raise ValueError(
                    f"blocks[{index}].src exceeds {MAX_IMAGE_SRC_CHARS} chars"
                )
        out.append(dict(raw))
    return out


@dataclass
class ReportDoc:
    """一份报告的完整块模型。to_dict() 即前端拿到的 JSON。"""

    agent_id: str
    cadence: str
    report_date: str
    window_start: str
    window_end: str
    generated_at: str
    model: str
    blocks: List[Dict[str, Any]] = field(default_factory=list)
    version: int = REPORT_DOC_VERSION

    def to_dict(self) -> Dict[str, Any]:
        return {
            "version": self.version,
            "agent_id": self.agent_id,
            "cadence": self.cadence,
            "report_date": self.report_date,
            "window": {"start": self.window_start, "end": self.window_end},
            "generated_at": self.generated_at,
            "model": self.model,
            "blocks": self.blocks,
        }

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False)

    def derive_headline(self) -> str:
        """列表展示用的一句话摘要：优先 overview 首句，否则 header.title。"""
        for b in self.blocks:
            if b.get("type") == "overview" and b.get("text"):
                return str(b["text"]).strip()[:80]
        for b in self.blocks:
            if b.get("type") == "header" and b.get("title"):
                return str(b["title"]).strip()[:80]
        return ""
