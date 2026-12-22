"""决策读模型的聚合：八个来源只读读取 → 判定能否作答 → 去重 → 过滤 → 排序 → 截断。

契约：``docs/plans/matters-assistant/decision-read-model-contract.md``（冻结 v1）。

只读（契约 S1）：整条路径只有 SELECT。事项库和 ``ai_chat.db`` 的连接都设
``PRAGMA query_only = ON``，即使有人在这里误加写语句也会被 SQLite 拒绝；``async_jobs`` 与
``report_agent`` 经各自仓储的现成只读方法读取，主动层设置经 ``load_proactive_settings`` 读
（一条 SELECT）。不调用 ``reconcile``，不发事件，不入队任务。
对外只有一种调用：向本机 Gateway 发 ``GET /api/ai/approval/pending``。

整个函数是同步阻塞的，调用方必须放进线程池：Gateway 处理探测时会回调后端生成预览，在事件
循环上同步探测会让后端腾不出手处理那个回调（契约第 15 节风险 1）。

日志只写来源名和异常类型，不写事项标题、提案摘要、反问原文、会话标题。
"""

from __future__ import annotations

import json
import math
import os
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Iterator, Optional, Sequence

import httpx
from loguru import logger

from src.agents.run_state import derive_agent_run_state
from src.decisions.gateway_probe import ApprovalProbe, probe_pending_approval
from src.matters.attention import ATTENTION_REASON_CODES, AttentionService
from src.matters.closure import (
    CLOSE_ITEMS_PER_CARD,
    CLOSE_QUIET_MS,
    CLOSE_WINDOW_MS,
    closure_candidates,
)
from src.matters.organize import topic_items
from src.matters.repository import MatterRepository
from src.matters.service_common import proposal_change_count
from src.proactive.clock import first_wrap_up_at_or_after
from src.proactive.settings import load_proactive_settings
from src.reports.store import ReportStore
from src.sync.async_jobs import AsyncJobRepository

DECISION_KINDS = ("review", "reminder", "answer", "approve", "start", "close", "send")
DECISION_BUCKETS = ("waiting", "expired")
DECISION_SOURCES = (
    "proposal",
    "attention",
    "dispatch",
    "agent_run",
    "chat_session",
    "suggestion",
    "closure",
    "item_draft",
)

DECISION_PROBE_MAX = 20
CHAT_APPROVAL_LOOKBACK_MS = 604_800_000
# 审批记录与暂存的最长有效期（契约 5.2 第 1 步）。
CHAT_APPROVAL_TTL_MS = 86_400_000
# 与「今天」页相同的观察窗口，不是截断（契约 8.2）。
AGENT_RUN_WINDOW = 100
MATTER_SOURCE_LIMIT = 500
CHAT_SOURCE_LIMIT = 200

_URGENCY_RANK = {"critical": 3, "warn": 2, "info": 1}
# 建议的「等不了」对应 warn，其余 info（阶段 2 契约 9.3）。
_SUGGESTION_URGENCY = {"now": "warn", "today": "info", "later": "info"}
_PRIORITY_RANK = {"p0": 0, "p1": 1, "p2": 2, "p3": 3}
# 同等紧急程度内建议卡排在其余几种之后，确认关闭卡排最后（阶段 2 契约 9.3、阶段 6 契约 3.3）。
_KIND_TIER = {"start": 1, "close": 2}
_SESSION_ORIGINS = frozenset({"interactive", "im", "team", "group"})

# 各来源按「排序后会排在前面」的顺序读，截断时留下的正是会先显示的那些。
_PROPOSAL_SQL = (
    "SELECT u.*, (SELECT d.item_id FROM matter_item_dispatch d "
    "WHERE d.id = u.item_dispatch_id) AS dispatch_item_id, m.public_id AS matter_public_id, m.title AS matter_title, "
    "m.builtin AS matter_builtin, m.priority AS matter_priority, m.version AS matter_version "
    "FROM matter_update u JOIN matter m ON m.id = u.matter_id "
    "WHERE u.review_status = 'pending' AND u.is_stale = 0 "
    "AND m.deleted_at IS NULL AND m.archived_at IS NULL "
    "ORDER BY u.created_at ASC, u.id ASC LIMIT ?"
)
_ATTENTION_SQL = (
    "SELECT a.*, m.public_id, m.title AS matter_title, "
    "m.builtin AS matter_builtin, m.priority AS matter_priority, m.version AS matter_version "
    "FROM matter_attention a JOIN matter m ON m.id = a.matter_id "
    "WHERE a.state = 'open' AND m.deleted_at IS NULL AND m.archived_at IS NULL "
    "ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, "
    "a.first_opened_at ASC, a.id ASC LIMIT ?"
)
_DISPATCH_SQL = (
    "SELECT d.*, m.public_id AS matter_public_id, m.title AS matter_title, "
    "m.builtin AS matter_builtin, m.priority AS matter_priority, m.version AS matter_version, "
    "i.title AS item_title, i.kind AS item_kind "
    "FROM matter_item_dispatch d "
    "JOIN matter m ON m.id = d.matter_id "
    "JOIN matter_item i ON i.id = d.item_id "
    "WHERE d.state = 'awaiting_input' "
    "AND d.id = (SELECT MAX(x.id) FROM matter_item_dispatch x WHERE x.item_id = d.item_id) "
    "AND m.deleted_at IS NULL AND m.archived_at IS NULL AND i.deleted_at IS NULL "
    "ORDER BY COALESCE(d.awaiting_since, d.updated_at) ASC, d.id ASC LIMIT ?"
)
# 7 天窗口先在 SQL 里粗筛，让单来源上限只算窗口内的候选；标记的完整校验在 Python 里做。
# CASE 保证坏 JSON 不进 json_extract（那会让整条查询报错）。
_CHAT_SQL = (
    "SELECT id, title, origin, anchor_type, anchor_id, paused_marker_json "
    "FROM ai_chat_sessions "
    "WHERE paused_marker_json IS NOT NULL AND archived = 0 "
    "AND COALESCE(origin, 'interactive') <> 'agent' AND agent_job_id IS NULL "
    "AND (CASE WHEN json_valid(paused_marker_json) "
    "THEN json_extract(paused_marker_json, '$.pausedAt') END) >= ? "
    "ORDER BY id DESC LIMIT ?"
)
# 到期的 later 视同待处理（阶段 2 契约 4.1）。kind='task' 只列所属事项还在进行中的，口径同
# 服务层「开始」的检查（suggestions.py 的 _is_open_matter），免得列出来点开始只得到 409；
# kind='matter' 没有所属事项，不看这一条。
_SUGGESTION_SQL = (
    "SELECT s.*, m.public_id AS matter_public_id, m.title AS matter_title, "
    "m.builtin AS matter_builtin, m.priority AS matter_priority, m.version AS matter_version "
    "FROM matter_suggestion s LEFT JOIN matter m ON m.id = s.matter_id "
    "WHERE (s.state = 'pending' OR (s.state = 'later' AND s.later_until <= ?)) "
    "AND (s.kind = 'matter' OR (m.id IS NOT NULL "
    "AND m.deleted_at IS NULL AND m.archived_at IS NULL "
    "AND m.status NOT IN ('done', 'canceled'))) "
    "ORDER BY CASE s.urgency WHEN 'now' THEN 0 ELSE 1 END, "
    "CASE s.state WHEN 'later' THEN s.later_until ELSE s.created_at END ASC, s.id ASC LIMIT ?"
)
_SUGGESTION_BY_ID_SQL = (
    "SELECT s.*, m.public_id AS matter_public_id, m.title AS matter_title, "
    "m.builtin AS matter_builtin, m.priority AS matter_priority, m.version AS matter_version "
    "FROM matter_suggestion s LEFT JOIN matter m ON m.id = s.matter_id "
    "WHERE s.id IN ({placeholders})"
)
# 正在发的不列：界面自己留着那张卡，到撤回窗口过完为止。
_ITEM_DRAFT_SQL = (
    "SELECT r.*, m.public_id AS matter_public_id, m.title AS matter_title, "
    "m.builtin AS matter_builtin, m.priority AS matter_priority, m.version AS matter_version, "
    "i.title AS item_title, "
    "EXISTS (SELECT 1 FROM matter_suggestion s WHERE s.started_item_id = i.id "
    "AND s.urgency = 'now') AS cannot_wait "
    "FROM matter_item_draft r "
    "JOIN matter m ON m.id = r.matter_id JOIN matter_item i ON i.id = r.item_id "
    "WHERE r.state = 'ready' AND i.deleted_at IS NULL "
    "AND COALESCE(i.status, 'open') NOT IN ('done', 'canceled') "
    "AND m.deleted_at IS NULL AND m.archived_at IS NULL "
    "AND m.status NOT IN ('done', 'canceled') "
    "ORDER BY cannot_wait DESC, r.created_at ASC, r.id ASC LIMIT ?"
)
_ANCHOR_MATTER_SQL = (
    "SELECT id, public_id, title, priority, builtin FROM matter "
    "WHERE deleted_at IS NULL AND id IN ({placeholders})"
)


@dataclass
class _Card:
    dto: dict[str, Any]
    # 事项内部主键，只用于 D1 去重，不进返回体。
    matter_id: Optional[int] = None
    # 说的是哪条行动项，只用于和写好的回信去重。
    item_id: Optional[int] = None
    # 只在 chat_session 卡片上有值，用于和探测结果比对；不进返回体。
    expected_approval_id: Optional[str] = field(default=None, repr=False)


@dataclass
class _SourceResult:
    cards: list[_Card]
    truncated: bool = False


@contextmanager
def _query_only(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    try:
        conn.execute("PRAGMA query_only = ON")
        yield conn
    finally:
        conn.close()


def _matter_conn(sync_db_path: str):
    return _query_only(MatterRepository(sync_db_path).connect())


def _card(
    *,
    id: str,
    kind: str,
    urgency: str,
    waiting_since_ms: int,
    matter: Optional[dict[str, Any]],
    basis: dict[str, Any],
    route: str,
    source_ref: dict[str, Any],
    detail: dict[str, Any],
    bucket: str = "waiting",
    answerable: str = "yes",
    **via: Any,
) -> dict[str, Any]:
    answer_via = {
        "route": route,
        "matter_public_id": None,
        "update_id": None,
        "signal_id": None,
        "dispatch_id": None,
        "session_id": None,
        "expected_version": None,
        "suggestion_id": None,
        "draft_id": None,
    }
    answer_via.update(via)
    dto: dict[str, Any] = {
        "id": id,
        "kind": kind,
        "bucket": bucket,
        "urgency": urgency,
        "waiting_since_ms": waiting_since_ms,
        "answerable": answerable,
        "answerable_reason": None,
        "matter": matter,
        "basis": {
            "matter_version": None,
            "anchored_matter_version": None,
            "source_updated_at_ms": None,
            "attempt": None,
            **basis,
        },
        "answer_via": answer_via,
        "source_ref": source_ref,
        "review": None,
        "reminder": None,
        "answer": None,
        "approve": None,
        "start": None,
        "close": None,
        "send": None,
    }
    dto[kind] = detail
    return dto


def _matter_ref(row: dict[str, Any], public_id_key: str = "matter_public_id") -> dict[str, Any]:
    return {
        "public_id": row[public_id_key],
        "title": row["matter_title"],
        "priority": row["matter_priority"],
        "builtin": row.get("matter_builtin"),
    }


def _limited(rows: list[Any], limit: int) -> tuple[list[Any], bool]:
    return rows[:limit], len(rows) > limit


# ── 事项三张表 ────────────────────────────────────────────────────────────────


def _read_proposals(sync_db_path: str) -> _SourceResult:
    with _matter_conn(sync_db_path) as conn:
        rows = conn.execute(_PROPOSAL_SQL, (MATTER_SOURCE_LIMIT + 1,)).fetchall()
    rows, truncated = _limited(rows, MATTER_SOURCE_LIMIT)
    cards = []
    for row in rows:
        update = MatterRepository._update_row(row)
        summary = update["summary"]
        cards.append(
            _Card(
                _card(
                    id=f"proposal:{update['id']}",
                    kind="review",
                    urgency="info",
                    waiting_since_ms=int(update["created_at"]),
                    matter=_matter_ref(update),
                    basis={
                        "matter_version": update["matter_version"],
                        "anchored_matter_version": update["anchored_matter_version"],
                        "source_updated_at_ms": update["created_at"],
                    },
                    route="matter_update_review",
                    matter_public_id=update["matter_public_id"],
                    update_id=update["id"],
                    expected_version=update["matter_version"],
                    source_ref={"table": "matter_update", "row_id": update["id"]},
                    detail={
                        "update_id": update["id"],
                        "summary": summary if summary != "" else None,
                        "change_count": proposal_change_count(update["changes"], summary),
                        "confidence": update["confidence"],
                        "created_by_kind": update["created_by_kind"],
                        "agent_run_id": update["agent_run_id"],
                    },
                ),
                matter_id=int(update["matter_id"]),
                item_id=row["dispatch_item_id"],
            )
        )
    return _SourceResult(cards, truncated)


def _attention_reason(raw: Any) -> Optional[dict[str, Any]]:
    if not isinstance(raw, dict) or raw.get("code") not in ATTENTION_REASON_CODES:
        return None
    params = raw.get("params")
    return {"code": raw["code"], "params": params if isinstance(params, dict) else {}}


def _read_attention(sync_db_path: str) -> _SourceResult:
    with _matter_conn(sync_db_path) as conn:
        rows = conn.execute(_ATTENTION_SQL, (MATTER_SOURCE_LIMIT + 1,)).fetchall()
    rows, truncated = _limited(rows, MATTER_SOURCE_LIMIT)
    cards = []
    for row in rows:
        # 不返回 `why`：它是后端拼好的句子（契约 4.5、11.2）。
        signal = AttentionService._project_attention(row)
        matter = signal["matter"]
        cards.append(
            _Card(
                _card(
                    id=f"signal:{signal['id']}",
                    kind="reminder",
                    urgency=signal["severity"],
                    waiting_since_ms=int(signal["first_opened_at"]),
                    matter={
                        "public_id": matter["public_id"],
                        "title": matter["title"],
                        "priority": matter["priority"],
                        "builtin": matter["builtin"],
                    },
                    basis={
                        "matter_version": signal["matter_version"],
                        "source_updated_at_ms": signal["last_observed_at"],
                    },
                    route="matter_attention_triage",
                    matter_public_id=matter["public_id"],
                    signal_id=signal["id"],
                    source_ref={"table": "matter_attention", "row_id": signal["id"]},
                    detail={
                        "signal_id": signal["id"],
                        "attention_kind": signal["kind"],
                        "reason": _attention_reason(signal["reason"]),
                        "recurrence_no": signal["recurrence_no"],
                        "last_observed_at_ms": signal["last_observed_at"],
                    },
                ),
                matter_id=int(signal["matter_id"]),
            )
        )
    return _SourceResult(cards, truncated)


def _read_dispatches(sync_db_path: str) -> _SourceResult:
    with _matter_conn(sync_db_path) as conn:
        rows = conn.execute(_DISPATCH_SQL, (MATTER_SOURCE_LIMIT + 1,)).fetchall()
    rows, truncated = _limited(rows, MATTER_SOURCE_LIMIT)
    cards = []
    for row in rows:
        # 解码后的 `answers`（历史回答，含用户原文）和 `error` 一概不取（契约 4.5）。
        dispatch = MatterRepository._dispatch_row(row)
        question = dispatch["question"] if isinstance(dispatch["question"], dict) else {}
        text = question.get("question")
        options = question.get("options")
        awaiting_since = dispatch["awaiting_since"]
        cards.append(
            _Card(
                _card(
                    id=f"dispatch:{dispatch['id']}",
                    kind="answer",
                    urgency="warn",
                    waiting_since_ms=int(
                        awaiting_since if awaiting_since is not None else dispatch["updated_at"]
                    ),
                    matter=_matter_ref(dispatch),
                    basis={
                        "matter_version": dispatch["matter_version"],
                        "source_updated_at_ms": dispatch["updated_at"],
                        "attempt": dispatch["attempt_count"],
                    },
                    route="matter_dispatch_answer",
                    matter_public_id=dispatch["matter_public_id"],
                    dispatch_id=dispatch["id"],
                    source_ref={"table": "matter_item_dispatch", "row_id": dispatch["id"]},
                    detail={
                        "dispatch_id": dispatch["id"],
                        "item_id": dispatch["item_id"],
                        "item_title": dispatch["item_title"],
                        "item_kind": dispatch["item_kind"],
                        "question": text if isinstance(text, str) else None,
                        "options": (
                            [o for o in options if isinstance(o, str)]
                            if isinstance(options, list)
                            else []
                        ),
                        "attempt_count": dispatch["attempt_count"],
                        "executor_id": dispatch["executor_id"],
                    },
                ),
                matter_id=int(dispatch["matter_id"]),
                item_id=int(dispatch["item_id"]),
            )
        )
    return _SourceResult(cards, truncated)


# ── 助手建议（阶段 2）────────────────────────────────────────────────────────


def _suggestion_card(conn: sqlite3.Connection, row: sqlite3.Row) -> _Card:
    suggestion = MatterRepository._suggestion_row(row)
    sid = suggestion["id"]
    on_matter = suggestion["kind"] != "matter"
    organize = suggestion["kind"] == "organize"
    resource = suggestion["source_resource"]
    # 不带 matter_id：建议卡不参与 D1–D4（阶段 2 契约 9.3）。
    return _Card(
        _card(
            id=f"suggestion:{sid}",
            kind="start",
            urgency=_SUGGESTION_URGENCY[suggestion["urgency"]],
            waiting_since_ms=int(
                suggestion["later_until"]
                if suggestion["state"] == "later"
                else suggestion["created_at"]
            ),
            matter=_matter_ref(suggestion) if on_matter else None,
            basis={
                "matter_version": suggestion["matter_version"],
                "source_updated_at_ms": suggestion["updated_at"],
            },
            route="matter_suggestion",
            matter_public_id=suggestion["matter_public_id"],
            suggestion_id=sid,
            source_ref={"table": "matter_suggestion", "row_id": sid},
            detail={
                "suggestion_id": sid,
                "suggestion_kind": suggestion["kind"],
                "title": suggestion["title"],
                "why": suggestion["why"],
                "next_step": suggestion["next_step"],
                "new_matter_title": suggestion["new_matter_title"],
                "found_by": suggestion["found_by"],
                "urgency": suggestion["urgency"],
                "proposed_owner": suggestion["proposed_owner"],
                "source_kind": suggestion["source_kind"],
                "source_resource": (
                    {
                        key: str(resource[key])
                        for key in ("provider", "kind", "external_key")
                    }
                    if resource
                    else None
                ),
                "intake_count": suggestion["intake_count"],
                "later_until_ms": suggestion["later_until"],
                "created_at_ms": suggestion["created_at"],
                "organize_items": [
                    {"item_id": int(item["item_id"]), "item_title": str(item["item_title"])}
                    for item in topic_items(conn, suggestion["new_matter_title"])
                ]
                if organize
                else [],
            },
        ),
    )


def _read_suggestions(sync_db_path: str, now_ms: int) -> _SourceResult:
    with _matter_conn(sync_db_path) as conn:
        rows = conn.execute(_SUGGESTION_SQL, (now_ms, MATTER_SOURCE_LIMIT + 1)).fetchall()
        rows, truncated = _limited(rows, MATTER_SOURCE_LIMIT)
        return _SourceResult([_suggestion_card(conn, row) for row in rows], truncated)


def suggestion_cards(sync_db_path: str, suggestion_ids: Sequence[int]) -> list[dict[str, Any]]:
    """按建议编号取 start 卡，形状和 `GET /api/decisions` 里的一致（快速添加的返回体，阶段 2
    契约 9.4）。按给定的顺序返回，不存在的跳过；不看建议的状态和所属事项是否还在进行中：
    快速添加重放时原样返回上一次建出的那些。"""
    ids = [int(i) for i in suggestion_ids]
    if not ids:
        return []
    with _matter_conn(sync_db_path) as conn:
        rows = conn.execute(
            _SUGGESTION_BY_ID_SQL.format(placeholders=",".join("?" * len(ids))), ids
        ).fetchall()
        by_id = {int(row["id"]): row for row in rows}
        return [_suggestion_card(conn, by_id[i]).dto for i in ids if i in by_id]


# ── 收尾提议（阶段 6）────────────────────────────────────────────────────────


def _read_closures(sync_db_path: str, now_ms: int) -> _SourceResult:
    """一件事项一张确认关闭卡（阶段 6 契约 3.3）。

    数据条件在 ``closure_candidates``，这里只判时间：结果被采纳不超过 ``CLOSE_WINDOW_MS``，
    并且安静期满之后的第一个收尾时刻已经到了。「全部暂停」时不提议。
    """
    settings = load_proactive_settings(sync_db_path)
    if settings["paused"]:
        return _SourceResult([])
    with _matter_conn(sync_db_path) as conn:
        rows = closure_candidates(
            conn, since_ms=now_ms - CLOSE_WINDOW_MS, limit=MATTER_SOURCE_LIMIT + 1
        )
    rows, truncated = _limited(rows, MATTER_SOURCE_LIMIT)
    due: dict[str, list[tuple[int, dict[str, Any]]]] = {}
    for row in rows:
        proposed_at = first_wrap_up_at_or_after(int(row["seen_at"]) + CLOSE_QUIET_MS, settings)
        if proposed_at is not None and proposed_at <= now_ms:
            due.setdefault(row["matter_public_id"], []).append((proposed_at, row))
    cards = []
    for public_id, entries in due.items():
        # 行按 seen_at 升序读出：超过一张卡的量时留下最早看过的，其余等这些处理完再出现。
        entries = entries[:CLOSE_ITEMS_PER_CARD]
        items = [row for _, row in entries]
        top_dispatch = max(int(row["dispatch_id"]) for row in items)
        cards.append(
            # 不带 matter_id：确认关闭卡不参与 D1–D4。有待审提案的事项本来就不出这张卡。
            _Card(
                _card(
                    # 有新的行动项加进来时是一张新卡，其余时候是同一张。
                    id=f"closure:{public_id}:{top_dispatch}",
                    kind="close",
                    urgency="info",
                    waiting_since_ms=min(proposed_at for proposed_at, _ in entries),
                    matter=_matter_ref(items[0]),
                    basis={
                        "matter_version": items[0]["matter_version"],
                        "source_updated_at_ms": max(int(row["seen_at"]) for row in items),
                    },
                    route="matter_item_closure",
                    matter_public_id=public_id,
                    source_ref={"table": "matter_item_dispatch", "row_id": top_dispatch},
                    detail={
                        "items": [
                            {
                                "item_id": int(row["item_id"]),
                                "item_title": row["item_title"],
                                "dispatch_id": int(row["dispatch_id"]),
                                "seen_at_ms": int(row["seen_at"]),
                            }
                            for row in items
                        ]
                    },
                )
            )
        )
    return _SourceResult(cards, truncated)


# ── 写好的回信 ────────────────────────────────────────────────────────────────


def _read_item_drafts(sync_db_path: str) -> _SourceResult:
    with _matter_conn(sync_db_path) as conn:
        rows = conn.execute(_ITEM_DRAFT_SQL, (MATTER_SOURCE_LIMIT + 1,)).fetchall()
    rows, truncated = _limited(rows, MATTER_SOURCE_LIMIT)
    cards = []
    for raw in rows:
        row = dict(raw)
        cards.append(
            _Card(
                _card(
                    id=f"item_draft:{row['id']}",
                    kind="send",
                    urgency="warn" if row["cannot_wait"] else "info",
                    waiting_since_ms=int(row["created_at"]),
                    matter=_matter_ref(row),
                    basis={
                        "matter_version": row["matter_version"],
                        "source_updated_at_ms": row["updated_at"],
                    },
                    route="matter_item_draft",
                    matter_public_id=row["matter_public_id"],
                    draft_id=row["id"],
                    source_ref={"table": "matter_item_draft", "row_id": row["id"]},
                    detail={
                        "draft_id": row["id"],
                        "item_id": row["item_id"],
                        "item_title": row["item_title"],
                        "channel": row["channel"],
                        "to": json.loads(row["to_json"]),
                        "cc": json.loads(row["cc_json"]),
                        "subject": row["subject"],
                        "conversation_name": row["conversation_name"],
                        "body": row["body"],
                        "attachments": json.loads(row["attachments_json"]),
                        "source_ref": row["source_ref"],
                        "source_sender": row["source_sender"],
                        "source_excerpt": row["source_excerpt"],
                        "error_code": row["error_code"],
                        "error_message": row["error_message"],
                    },
                ),
                item_id=int(row["item_id"]),
            )
        )
    return _SourceResult(cards, truncated)


# ── 无人值守运行 ──────────────────────────────────────────────────────────────


def _approve_detail(source: str, session_id: Optional[int], paused_at_ms: int, **values: Any) -> dict[str, Any]:
    detail = {
        "approval_source": source,
        "session_id": session_id,
        "tool_name": None,
        "destructive": None,
        "paused_at_ms": paused_at_ms,
        "job_id": None,
        "agent_id": None,
        "agent_title": None,
        "run_state": None,
        "trigger_kind": None,
        "trigger_fired_at_iso": None,
        "session_title": None,
        "session_origin": None,
    }
    detail.update(values)
    return detail


def _fired_at_iso(trigger_kind: Optional[str], fire_key: Any, created_at: float) -> str:
    """与 ``src/api/routers/agent_runs.py::_fired_at_iso`` 同形（契约 4.5 trigger_fired_at_iso）。

    抄一份而不是导入：那是路由模块，导入它会拉起 ``src.api.app``，在应用未加载时形成循环导入。
    两处一致由 tests/decisions/test_decision_read_model.py 的对照用例钉住。
    """
    if trigger_kind == "cron" and isinstance(fire_key, str):
        try:
            dt = datetime.strptime(fire_key, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
            return dt.isoformat()
        except (ValueError, TypeError):
            pass
    return datetime.fromtimestamp(created_at, tz=timezone.utc).isoformat()


def _read_agent_runs(sync_db_path: str, now_ms: int) -> _SourceResult:
    jobs = AsyncJobRepository(sync_db_path).list_agent_runs(limit=AGENT_RUN_WINDOW)
    store = ReportStore(sync_db_path)
    titles: dict[str, str] = {}
    cards = []
    for job in jobs:
        result = job.result if isinstance(job.result, dict) else {}
        state = derive_agent_run_state(
            {
                "status": job.status,
                "result": result,
                "finished_at": job.finished_at,
                "updated_at": job.updated_at,
            },
            now_fn=lambda: now_ms / 1000,
        )
        if state not in ("paused_pending", "paused_expired"):
            continue
        raw_session = result.get("sessionId")
        session_id = (
            raw_session if isinstance(raw_session, int) and not isinstance(raw_session, bool) else None
        )
        paused_at_ms = round(
            (job.finished_at if job.finished_at is not None else job.created_at) * 1000
        )
        if job.target_key not in titles:
            agent = store.get_agent(job.target_key)
            titles[job.target_key] = ((agent or {}).get("title") or job.target_key).strip()
        params = job.params if isinstance(job.params, dict) else {}
        raw_trigger = params.get("trigger_kind")
        trigger_kind = raw_trigger if isinstance(raw_trigger, str) and raw_trigger else None
        cards.append(
            _Card(
                _card(
                    id=f"run:{job.job_id}",
                    kind="approve",
                    bucket="waiting" if state == "paused_pending" else "expired",
                    answerable="unknown",
                    urgency="warn",
                    waiting_since_ms=paused_at_ms,
                    matter=None,
                    basis={"source_updated_at_ms": paused_at_ms},
                    route="approval_session",
                    session_id=session_id,
                    source_ref={"table": "async_jobs", "row_id": job.job_id},
                    detail=_approve_detail(
                        "agent_run",
                        session_id,
                        paused_at_ms,
                        job_id=job.job_id,
                        agent_id=job.target_key,
                        agent_title=titles[job.target_key],
                        run_state=state,
                        trigger_kind=trigger_kind,
                        trigger_fired_at_iso=(
                            _fired_at_iso(trigger_kind, params.get("fire_key"), job.created_at)
                            if trigger_kind is not None
                            else None
                        ),
                    ),
                )
            )
        )
    return _SourceResult(cards)


# ── 手动聊天会话 ──────────────────────────────────────────────────────────────


def _parse_marker(raw: Any) -> Optional[dict[str, Any]]:
    """`PausedApprovalMarker`（chat_model.ts）合法才返回；任何一项不合格整行跳过（契约 3.2 第 4 条）。"""
    try:
        marker = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(marker, dict):
        return None
    for key in ("toolCallId", "approvalId", "toolName"):
        value = marker.get(key)
        if not isinstance(value, str) or not value:
            return None
    if not isinstance(marker.get("destructive"), bool):
        return None
    paused_at = marker.get("pausedAt")
    if (
        isinstance(paused_at, bool)
        or not isinstance(paused_at, (int, float))
        or not math.isfinite(paused_at)
        or paused_at <= 0
    ):
        return None
    return marker


def _read_chat_sessions(chat_db_path: str, sync_db_path: str, now_ms: int) -> _SourceResult:
    # 库不存在时不 connect（connect 会在那个位置建一个空库），与 src/chat/db.py 的读取惯例一致。
    if not os.path.exists(chat_db_path):
        return _SourceResult([])
    # 不用 mode=ro：只读 URI 读不到前端 writer 还没 checkpoint 的 WAL（同 ChatDb._connection）。
    conn = sqlite3.connect(chat_db_path, timeout=30.0)
    conn.row_factory = sqlite3.Row
    with _query_only(conn):
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(ai_chat_sessions)")}
        if "paused_marker_json" not in columns:
            return _SourceResult([])
        rows = conn.execute(
            _CHAT_SQL, (now_ms - CHAT_APPROVAL_LOOKBACK_MS, CHAT_SOURCE_LIMIT + 1)
        ).fetchall()
    rows, truncated = _limited(rows, CHAT_SOURCE_LIMIT)

    entries = []
    for row in rows:
        marker = _parse_marker(row["paused_marker_json"])
        if marker is None:
            continue
        paused_at_ms = round(marker["pausedAt"])
        if now_ms - paused_at_ms > CHAT_APPROVAL_LOOKBACK_MS:
            continue
        entries.append((row, marker, paused_at_ms))

    anchor_ids = sorted(
        {
            row["anchor_id"]
            for row, _, _ in entries
            if row["anchor_type"] == "matter" and isinstance(row["anchor_id"], int)
        }
    )
    matters: dict[int, dict[str, Any]] = {}
    if anchor_ids:
        with _matter_conn(sync_db_path) as matter_conn:
            for matter in matter_conn.execute(
                _ANCHOR_MATTER_SQL.format(placeholders=",".join("?" * len(anchor_ids))),
                anchor_ids,
            ):
                matters[matter["id"]] = {
                    "public_id": matter["public_id"],
                    "title": matter["title"],
                    "priority": matter["priority"],
                    "builtin": matter["builtin"],
                }

    cards = []
    for row, marker, paused_at_ms in entries:
        session_id = int(row["id"])
        origin = row["origin"] if row["origin"] is not None else "interactive"
        matter = matters.get(row["anchor_id"]) if row["anchor_type"] == "matter" else None
        cards.append(
            _Card(
                _card(
                    id=f"chat:{session_id}:{paused_at_ms}",
                    kind="approve",
                    answerable="unknown",
                    urgency="warn",
                    waiting_since_ms=paused_at_ms,
                    matter=matter,
                    basis={"source_updated_at_ms": paused_at_ms},
                    route="approval_session",
                    session_id=session_id,
                    source_ref={"table": "ai_chat_sessions", "row_id": session_id},
                    detail=_approve_detail(
                        "chat_session",
                        session_id,
                        paused_at_ms,
                        tool_name=marker["toolName"],
                        destructive=marker["destructive"],
                        session_title=row["title"],
                        session_origin=origin if origin in _SESSION_ORIGINS else None,
                    ),
                ),
                expected_approval_id=marker["approvalId"],
            )
        )
    return _SourceResult(cards, truncated)


# ── 能否作答（契约第 5 节）────────────────────────────────────────────────────


def _settle(card: _Card, answerable: str, reason: Optional[str]) -> None:
    dto = card.dto
    dto["answerable"] = answerable
    dto["answerable_reason"] = reason
    # chat_session 没有后端读态，Gateway 是唯一真值：确认不可批才归 expired（契约 5.3）。
    # agent_run 的分桶只认读态，读出来就定了。
    if dto["approve"]["approval_source"] == "chat_session":
        dto["bucket"] = "expired" if answerable == "no" else "waiting"


def _apply_probe(card: _Card, probe: ApprovalProbe) -> None:
    approve = card.dto["approve"]
    if probe.outcome == "gone":
        _settle(card, "no", "approval_gone")
    elif probe.outcome != "hit":
        _settle(card, "unknown", "probe_failed")
    elif approve["approval_source"] == "chat_session":
        if probe.approval_id == card.expected_approval_id:
            _settle(card, "yes", None)
        else:
            _settle(card, "unknown", "approval_mismatch")
    elif probe.job_id is not None and probe.job_id != approve["job_id"]:
        _settle(card, "unknown", "approval_mismatch")
    else:
        approve["tool_name"] = probe.tool_name
        approve["destructive"] = probe.destructive
        _settle(card, "yes", None)


def _judge_approvals(
    cards: list[_Card], now_ms: int, transport: Optional[httpx.BaseTransport]
) -> str:
    to_probe = []
    for card in cards:
        approve = card.dto["approve"]
        if approve["approval_source"] == "agent_run":
            if approve["run_state"] == "paused_expired":
                _settle(card, "no", "approval_expired")
                continue
            if approve["session_id"] is None:
                _settle(card, "unknown", "session_missing")
                continue
        elif now_ms - approve["paused_at_ms"] > CHAT_APPROVAL_TTL_MS:
            _settle(card, "no", "approval_expired")
            continue
        to_probe.append(card)

    # 契约没规定超出上限时先探哪些：先探最近暂停的，它们最可能还活着。
    to_probe.sort(key=lambda c: (-c.dto["approve"]["paused_at_ms"], c.dto["id"]))
    probes = 0
    reached = False
    unreachable = False
    for card in to_probe:
        if probes >= DECISION_PROBE_MAX:
            _settle(card, "unknown", "probe_skipped")
            continue
        if unreachable:
            # 一次连不上就不再逐条等超时（契约 5.2 第 3 步）。
            _settle(card, "unknown", "gateway_unreachable")
            continue
        probes += 1
        probe = probe_pending_approval(card.dto["approve"]["session_id"], transport=transport)
        if probe.outcome == "unreachable":
            unreachable = True
            _settle(card, "unknown", "gateway_unreachable")
            continue
        reached = True
        _apply_probe(card, probe)
    if unreachable:
        return "unreachable"
    return "reachable" if reached else "not_probed"


# ── 组装 ──────────────────────────────────────────────────────────────────────


def _sort_key(card: _Card) -> tuple:
    dto = card.dto
    if dto["bucket"] == "waiting":
        # 没有所属事项按 p1 计（matter.priority 的列缺省值），既不插前也不压后（契约 6.1）。
        priority = dto["matter"]["priority"] if dto["matter"] else "p1"
        return (
            0,
            -_URGENCY_RANK[dto["urgency"]],
            _KIND_TIER.get(dto["kind"], 0),
            dto["waiting_since_ms"],
            _PRIORITY_RANK[priority],
            dto["id"],
        )
    return (1, -dto["waiting_since_ms"], dto["id"])


def build_decisions(
    *,
    sync_db_path: str,
    chat_db_path: str,
    custom_agents_enabled: bool,
    now_ms: int,
    kinds: Optional[frozenset[str]] = None,
    bucket: Optional[str] = None,
    matter: Optional[str] = None,
    limit: int = 200,
    transport: Optional[httpx.BaseTransport] = None,
) -> dict[str, Any]:
    """`GET /api/decisions` 的 ``data``。``now_ms`` 是本次请求唯一的「此刻」。"""
    statuses: dict[str, dict[str, Any]] = {}
    results: dict[str, list[_Card]] = {}

    def read(source: str, fn: Callable[[], _SourceResult]) -> None:
        try:
            result = fn()
        except Exception as exc:  # noqa: BLE001 — 单个来源失败不拖垮整个接口（契约第 10 节）
            logger.warning(f"[decisions] 来源 {source} 读取失败: {type(exc).__name__}")
            statuses[source] = _source_status(source, "failed")
            results[source] = []
            return
        statuses[source] = _source_status(source, "ok", truncated=result.truncated)
        results[source] = result.cards

    read("proposal", lambda: _read_proposals(sync_db_path))
    read("attention", lambda: _read_attention(sync_db_path))
    read("dispatch", lambda: _read_dispatches(sync_db_path))
    if custom_agents_enabled:
        read("agent_run", lambda: _read_agent_runs(sync_db_path, now_ms))
    else:
        statuses["agent_run"] = _source_status("agent_run", "disabled")
        results["agent_run"] = []
    read("chat_session", lambda: _read_chat_sessions(chat_db_path, sync_db_path, now_ms))
    # 不论是否请求 start 都读，同 D3「先读后滤」（阶段 2 契约 9.3）。
    read("suggestion", lambda: _read_suggestions(sync_db_path, now_ms))
    read("closure", lambda: _read_closures(sync_db_path, now_ms))
    read("item_draft", lambda: _read_item_drafts(sync_db_path))

    gateway = _judge_approvals(results["agent_run"] + results["chat_session"], now_ms, transport)

    # D1–D4：在任何参数过滤之前，用本次读到的未过期待审提案去掉同一事项的 needs_review 提醒。
    reviewed_matters = {card.matter_id for card in results["proposal"]}
    reminders = [
        card
        for card in results["attention"]
        if not (
            card.dto["reminder"]["attention_kind"] == "needs_review"
            and card.matter_id in reviewed_matters
        )
    ]
    # 一条行动项已经有写好的回信时，不再另出它的待审和反问（确认关闭在 `closure_candidates` 里排除）。
    drafted = {card.item_id for card in results["item_draft"]}
    cards = (
        [
            card
            for card in results["proposal"] + results["dispatch"]
            if card.item_id not in drafted
        ]
        + reminders
        + results["agent_run"]
        + results["chat_session"]
        + results["suggestion"]
        + results["closure"]
        + results["item_draft"]
    )
    cards = [
        card
        for card in cards
        if (kinds is None or card.dto["kind"] in kinds)
        and (bucket is None or card.dto["bucket"] == bucket)
        and (matter is None or (card.dto["matter"] or {}).get("public_id") == matter)
    ]
    cards.sort(key=_sort_key)
    sources = [statuses[source] for source in DECISION_SOURCES]
    return {
        "items": [card.dto for card in cards[:limit]],
        "has_more": len(cards) > limit or any(s["truncated"] for s in sources),
        "next_cursor": None,
        "total": len(cards),
        "sources": sources,
        "gateway": gateway,
        "generated_at_ms": now_ms,
    }


def _source_status(source: str, status: str, *, truncated: bool = False) -> dict[str, Any]:
    return {
        "source": source,
        "status": status,
        "error_code": "E_SOURCE_READ_FAILED" if status == "failed" else None,
        "truncated": truncated,
    }
