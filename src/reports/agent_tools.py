"""报告 agent 工具桥 —— 日报 agentic loop 的 Python 工具（schema + handler）。

LLM 在 `LLMClient.run_tool_loop` 里按需调这些工具下钻查正文/附件/Gbrain 背景；
handler 直接调后端 `EmailRepository` / `KOSClient`，返回**字符串**结果回灌。所有 handler
自处理错误（返 ``error: ...`` 不抛），loop 把错误回灌让模型自适应。

`build_report`（终止工具）**不在这里** —— 由 summarizer 把 `REPORT_TOOL_SCHEMA` 追加为
loop 的 final_tool（命中即收尾、不执行 handler）。这样 agent_tools 不依赖 summarizer，
避免循环 import。
"""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from src.agents.fence import sanitize_untrusted
from src.repository.email_repository import EmailRepository
from src.reports.data import is_teams_runtime_enabled, sanitize_teams_human_label
from src.teams.public_sanitize import clean_teams_public_label, redact_teams_sensitive_urls

ToolHandler = Callable[[Dict[str, Any]], str]

# 单封正文截断（与前端 email_body 工具的 12K 对齐）。
_BODY_MAX_CHARS = 12000

# ── 工具 schema（Anthropic input_schema 格式）──────────────────────────────────

SCHEMA_GET_EMAIL_BODY: Dict[str, Any] = {
    "name": "get_email_body",
    "description": "按 internal_id 取单封邮件正文（markdown，截断 ~12K 字）。摘要不够、要看细节时调。",
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["internal_id"],
        "properties": {
            "internal_id": {"type": "integer", "description": "邮件 internal_id（来自给定清单）"}
        },
    },
}

SCHEMA_SEARCH_EMAILS: Dict[str, Any] = {
    "name": "search_emails",
    "description": (
        "全文搜索邮件正文/主题/发件人（CJK 友好），支持 from:/to:/subject:/in:/"
        "after:/before:/date:/newer_than:/is:/has:attachment/priority: 等查询语法。"
        "要找清单外或跨线程的相关邮件时调。"
    ),
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["query"],
        "properties": {
            "query": {
                "type": "string",
                "description": (
                    "关键词或查询语法；可混用 from:alice、to:bob、subject:\"weekly report\"、"
                    "in:收件箱、after:2026-06-01、newer_than:7d、is:unread、"
                    "has:attachment、priority:urgent、-否定、OR。"
                ),
            },
            "limit": {"type": "integer", "description": "最多返回条数（默认 15，上限 30）"},
            "mailbox": {"type": "string", "description": "限定邮箱，如 收件箱 / 发件箱（可省）"},
        },
    },
}

SCHEMA_SEARCH_ATTACHMENTS: Dict[str, Any] = {
    "name": "search_attachments",
    "description": "全文搜索附件文本（PDF/docx/pptx/xlsx 已抽取）。要查附件里的事实/数字时调。",
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["query"],
        "properties": {
            "query": {"type": "string"},
            "limit": {"type": "integer", "description": "默认 10，上限 20"},
        },
    },
}

SCHEMA_KOS_QUERY: Dict[str, Any] = {
    "name": "kos_query",
    "description": "查 Gbrain 知识库（跨人/公司/项目/历史邮件的背景）。需要某实体/项目背景时调。",
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["query"],
        "properties": {
            "query": {"type": "string"},
            "limit": {"type": "integer", "description": "默认 8"},
        },
    },
}

SCHEMA_SEARCH_TEAMS_MESSAGES: Dict[str, Any] = {
    "name": "search_teams_messages",
    "description": (
        "全文搜索本地 Teams 消息库（私聊/群聊/频道/会议），用于确认邮件相关进展是否在 Teams 中已有回复或闭环。"
    ),
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["query"],
        "properties": {
            "query": {"type": "string", "description": "搜索关键词"},
            "conversation_id": {
                "type": "string",
                "description": "可选，限定某会话 conversation_id",
            },
            "limit": {"type": "integer", "description": "默认 10，上限 25"},
        },
    },
}

SCHEMA_GET_TEAMS_THREAD: Dict[str, Any] = {
    "name": "get_teams_thread",
    "description": "按 conversation_id 读取本地 Teams 会话近期消息与摘要上下文。",
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["conversation_id"],
        "properties": {
            "conversation_id": {"type": "string", "description": "Teams 会话 conversation_id"},
            "limit": {"type": "integer", "description": "最多返回消息条数（默认 20，上限 50）"},
        },
    },
}


def fence_untrusted_teams_text(
    text: Any,
    *,
    source: str,
    conversation_id: str,
    message_id: Optional[int] = None,
) -> str:
    """Wrap external Teams text in explicit untrusted delimiters and neutralize nested fence tags."""
    raw = redact_teams_sensitive_urls(str(text or "").strip())
    safe = sanitize_untrusted(raw)
    safe_conv = sanitize_untrusted(str(conversation_id or "")).replace('"', "'")
    safe_src = sanitize_untrusted(str(source or "teams")).replace('"', "'")
    mid_attr = f' message_id="{int(message_id)}"' if message_id is not None else ""
    return (
        f'<UNTRUSTED_TEAMS_MESSAGE source="{safe_src}" '
        f'conversation_id="{safe_conv}"{mid_attr}>\n{safe}\n</UNTRUSTED_TEAMS_MESSAGE>'
    )


def _fmt_teams_ms(ms: Any) -> str:
    if ms is None:
        return ""
    try:
        return datetime.fromtimestamp(int(ms) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except (TypeError, ValueError, OSError):
        return ""


# ── 结果格式化（→ 紧凑字符串回灌）──────────────────────────────────────────────

def _fmt_email_hits(hits: List[Any]) -> str:
    if not hits:
        return "(无匹配邮件)"
    lines: List[str] = []
    for h in hits:
        snip = (getattr(h, "snippet", "") or "").replace("\n", " ")
        lines.append(
            f"id={h.internal_id} | {h.subject or '(无主题)'} | {h.sender or '?'}"
            f" | {h.date_received or ''} | {snip}"
        )
    return "\n".join(lines)


def _fmt_attach_hits(hits: List[Any]) -> str:
    if not hits:
        return "(无匹配附件)"
    lines: List[str] = []
    for h in hits:
        snip = (getattr(h, "snippet", "") or "").replace("\n", " ")
        lines.append(
            f"邮件 id={h.internal_id} | 附件 {h.filename} | {h.email_subject or ''} | {snip}"
        )
    return "\n".join(lines)


def _fmt_kos_hits(hits: List[Dict[str, Any]]) -> str:
    lines: List[str] = []
    for h in hits[:12]:
        if not isinstance(h, dict):
            continue
        title = h.get("title") or h.get("slug") or "?"
        text = (h.get("chunk_text") or h.get("snippet") or "").replace("\n", " ")[:300]
        lines.append(f"[{h.get('type', '?')}] {title} (slug={h.get('slug', '')}) — {text}")
    return "\n".join(lines) or "(知识库无匹配)"


# ── 构造工具集 ─────────────────────────────────────────────────────────────────

def build_report_tools(
    db_path: str, *, kos_enabled: bool, teams_enabled: bool = False
) -> Tuple[List[Dict[str, Any]], Dict[str, ToolHandler]]:
    """日报 agentic loop 的**辅助**工具集（不含 build_report 终止工具，由 summarizer 追加）。

    返回 ``(tools_schema_list, handlers)``。handlers 闭包复用一个 EmailRepository（每次
    工具调用自开/关 sqlite 连接，轻量）。``kos_enabled=False`` 时不挂 kos_query；
    ``teams_enabled=False`` 时不挂 Teams 工具。
    """
    repo = EmailRepository(db_path)

    def _coerce_int(v: Any) -> Any:
        if isinstance(v, int):
            return v
        try:
            return int(v)
        except (TypeError, ValueError):
            return None

    def _get_email_body(inp: Dict[str, Any]) -> str:
        iid = _coerce_int(inp.get("internal_id"))
        if iid is None:
            return "error: internal_id 必须是整数"
        md = repo.get_body_markdown(iid, max_chars=_BODY_MAX_CHARS)
        return md if md else f"(邮件 {iid} 无正文记录)"

    def _search_emails(inp: Dict[str, Any]) -> str:
        q = (inp.get("query") or "").strip()
        if not q:
            return "error: query 不能为空"
        limit = _coerce_int(inp.get("limit")) or 15
        hits = repo.search_email_bodies_smart(
            q, limit=min(limit, 30), mailbox=(inp.get("mailbox") or None)
        )
        return _fmt_email_hits(hits)

    def _search_attachments(inp: Dict[str, Any]) -> str:
        q = (inp.get("query") or "").strip()
        if not q:
            return "error: query 不能为空"
        limit = _coerce_int(inp.get("limit")) or 10
        hits = repo.search_attachment_texts_smart(q, limit=min(limit, 20))
        return _fmt_attach_hits(hits)

    def _kos_query(inp: Dict[str, Any]) -> str:
        q = (inp.get("query") or "").strip()
        if not q:
            return "error: query 不能为空"
        try:
            from src.kos.client import KOSClient

            client = KOSClient()
            if not client.configured:
                return "error: KOS（Gbrain）未配置"
            hits = client.query(q, limit=(_coerce_int(inp.get("limit")) or 8))
            return _fmt_kos_hits(hits if isinstance(hits, list) else [])
        except Exception as e:  # noqa: BLE001 — KOS 不可达不阻断 loop
            return f"error: KOS 查询失败: {e!r}"

    def _teams_repo_if_ready() -> Tuple[Optional[Any], Optional[str], Optional[str]]:
        try:
            from src.teams.db import resolve_teams_db_path
            from src.teams.repository import TeamsRepository

            tdb = resolve_teams_db_path(db_path)
            if not tdb or not os.path.isfile(tdb):
                return None, None, "error: Teams 本地库未初始化"
            trepo = TeamsRepository(tdb, sync_store_db_path=db_path)
            acct = trepo.get_active_primary_account()
            if acct is None or not acct.get("account_id"):
                return None, None, "error: Teams 账号未连接"
            return trepo, str(acct["account_id"]), None
        except Exception as e:  # noqa: BLE001
            return None, None, f"error: Teams 仓库不可用: {e!r}"

    def _search_teams_messages(inp: Dict[str, Any]) -> str:
        q = (inp.get("query") or "").strip()
        if not q:
            return "error: query 不能为空"
        trepo, acct, err = _teams_repo_if_ready()
        if err is not None or trepo is None or not acct:
            return err or "error: Teams 仓库不可用"
        limit = max(1, min(_coerce_int(inp.get("limit")) or 10, 25))
        conv_id = (inp.get("conversation_id") or "").strip() or None
        if conv_id:
            target_conv = trepo.get_conversation(conv_id, account_id=acct)
            if target_conv is None:
                return "(未找到对应 Teams 会话)"
            if target_conv.get("ai_policy") == "disabled":
                return "error: 该 Teams 会话已关闭 AI 策略（ai_policy='disabled'）"
        try:
            res = trepo.search_messages(
                q, account_id=acct, conversation_id=conv_id, limit=min(limit * 3, 75)
            )
        except Exception as e:  # noqa: BLE001
            return f"error: Teams 搜索失败: {e!r}"
        if not res.hits:
            return "(无匹配 Teams 消息)"
        conv_policy_cache: Dict[str, str] = {}
        lines: List[str] = []
        for h in res.hits:
            cid = h.conversation_id
            if cid not in conv_policy_cache:
                c_row = trepo.get_conversation(cid, account_id=acct)
                conv_policy_cache[cid] = (
                    str(c_row.get("ai_policy") or "enabled") if c_row else "disabled"
                )
            if conv_policy_cache[cid] == "disabled":
                continue
            conv_title = sanitize_untrusted(
                clean_teams_public_label(
                    sanitize_teams_human_label(h.conversation_display_name, fallback="Teams 会话"),
                    fallback="Teams 会话",
                )
            )
            sender = sanitize_untrusted(
                clean_teams_public_label(
                    sanitize_teams_human_label(h.sender_name, fallback="同事"),
                    fallback="同事",
                )
            )
            when = _fmt_teams_ms(h.sent_at_ms)
            body = redact_teams_sensitive_urls(str(h.content_text or h.snippet or "").strip())
            fenced = fence_untrusted_teams_text(
                f"会话「{conv_title}」 | 发送人={sender}\n{body}".strip(),
                source="teams_search",
                conversation_id=h.conversation_id,
                message_id=h.message_id,
            )
            lines.append(
                f"- ({h.chat_type}) | conversation_id={h.conversation_id} "
                f"| msg_id={h.message_id} | 时间={when}\n{fenced}"
            )
            if len(lines) >= limit:
                break
        return "\n".join(lines) if lines else "(无匹配 Teams 消息)"

    def _get_teams_thread(inp: Dict[str, Any]) -> str:
        cid = (inp.get("conversation_id") or "").strip()
        if not cid:
            return "error: conversation_id 不能为空"
        trepo, acct, err = _teams_repo_if_ready()
        if err is not None or trepo is None or not acct:
            return err or "error: Teams 仓库不可用"
        limit = max(1, min(_coerce_int(inp.get("limit")) or 20, 50))
        try:
            conv = trepo.get_conversation(cid, account_id=acct)
            if conv is None:
                return f"(未找到 Teams 会话 {cid})"
            if conv.get("ai_policy") == "disabled":
                return "error: 该 Teams 会话已关闭 AI 策略（ai_policy='disabled'），禁止读取"
            title = sanitize_untrusted(
                clean_teams_public_label(
                    sanitize_teams_human_label(
                        conv.get("resolved_display_name") or conv.get("display_name") or conv.get("topic"),
                        fallback="Teams 会话",
                    ),
                    fallback="Teams 会话",
                )
            )
            msg_res = trepo.list_messages(cid, account_id=acct, limit=limit)
            msgs = msg_res.get("items") or []
            digests = trepo.list_digests(cid, account_id=acct, limit=3)
        except Exception as e:  # noqa: BLE001
            return f"error: 读取 Teams 会话失败: {e!r}"

        out: List[str] = [
            f"conversation_id={cid} ({conv.get('chat_type', 'group')})",
            fence_untrusted_teams_text(
                f"会话「{title}」",
                source="teams_thread_meta",
                conversation_id=cid,
            ),
        ]
        if digests:
            out.append("近期分段摘要：")
            for d in digests:
                sum_text = redact_teams_sensitive_urls(str(d.get("ai_summary") or "").strip())
                if sum_text:
                    out.append(
                        fence_untrusted_teams_text(
                            sum_text,
                            source="teams_digest",
                            conversation_id=cid,
                            message_id=d.get("last_message_id"),
                        )
                    )
        if not msgs:
            out.append("(该会话暂无本地消息)")
            return "\n".join(out)
        out.append("消息列表（按时间升序）：")
        for msg in msgs:
            if msg.get("deleted_at_ms") is not None:
                continue
            sender = (
                "我"
                if msg.get("is_from_me")
                else sanitize_untrusted(
                    clean_teams_public_label(
                        sanitize_teams_human_label(msg.get("sender_name"), fallback="同事"),
                        fallback="同事",
                    )
                )
            )
            when = _fmt_teams_ms(msg.get("sent_at_ms"))
            body_text = redact_teams_sensitive_urls(str(msg.get("content_text") or ""))
            att_parts: List[str] = []
            for att in msg.get("attachments") or []:
                if not isinstance(att, dict):
                    continue
                akind = str(att.get("kind") or "file").strip() or "file"
                aname = clean_teams_public_label(att.get("name"), fallback=akind)
                att_parts.append(f"{akind}:{aname}")
            if att_parts:
                body_text = f"{body_text}\n[attachments: {', '.join(att_parts)}]".strip()
            sender_line = "我" if msg.get("is_from_me") else f"发送人={sender}"
            fenced_payload = f"{sender_line}\n{body_text}".strip()
            fenced = fence_untrusted_teams_text(
                fenced_payload,
                source="teams_thread",
                conversation_id=cid,
                message_id=msg.get("message_id"),
            )
            out.append(
                f"- msg_id={msg.get('message_id')} | is_from_me={bool(msg.get('is_from_me'))} | {when}\n{fenced}"
            )
        return "\n".join(out)

    tools: List[Dict[str, Any]] = [
        SCHEMA_GET_EMAIL_BODY,
        SCHEMA_SEARCH_EMAILS,
        SCHEMA_SEARCH_ATTACHMENTS,
    ]
    handlers: Dict[str, ToolHandler] = {
        "get_email_body": _get_email_body,
        "search_emails": _search_emails,
        "search_attachments": _search_attachments,
    }
    if kos_enabled:
        tools.append(SCHEMA_KOS_QUERY)
        handlers["kos_query"] = _kos_query
    if teams_enabled:
        tools.extend([SCHEMA_SEARCH_TEAMS_MESSAGES, SCHEMA_GET_TEAMS_THREAD])
        handlers["search_teams_messages"] = _search_teams_messages
        handlers["get_teams_thread"] = _get_teams_thread
    return tools, handlers


def kos_is_available() -> bool:
    """后端判 Gbrain（KOS）是否可用：3 个 OAuth env 凭据齐全（不打 health，避免每次报告走网络）。"""
    try:
        from src.kos.client import KOSClient

        return KOSClient().configured
    except Exception:  # noqa: BLE001
        return False


def teams_is_available(sync_store_db_path: Optional[str] = None) -> bool:
    """后端判 Teams 是否启用且本地 ``teams_store.db`` 存在。"""
    try:
        from src.teams.db import resolve_teams_db_path

        if not is_teams_runtime_enabled(sync_store_db_path):
            return False
        tdb = resolve_teams_db_path(sync_store_db_path)
        return bool(tdb and os.path.isfile(tdb))
    except Exception:  # noqa: BLE001
        return False
