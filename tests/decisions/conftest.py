"""决策读模型测试共用的临时库与造数工具。

两个库都是临时文件：``sync_store.db`` 由 ``SyncStore`` 建出完整 schema，``ai_chat.db`` 只建
读模型会读的 ``ai_chat_sessions`` 列（真库的 schema 归前端 chat_db.ts）。造数直接写 SQL，
这样每条判据的边界都能精确摆出来。
"""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Callable, Optional

import httpx
import pytest

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.mail.sync_store import SyncStore  # noqa: E402

#: 本组测试统一的「此刻」：2025-12-19T06:00:00Z。
NOW_MS = 1_766_124_000_000
HOUR_MS = 3_600_000
DAY_MS = 86_400_000

_CHAT_DDL = """
CREATE TABLE ai_chat_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    origin TEXT,
    agent_job_id TEXT,
    anchor_type TEXT,
    anchor_id INTEGER,
    archived INTEGER NOT NULL DEFAULT 0,
    paused_marker_json TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
)
"""


def marker(
    approval_id: str = "appr-1",
    *,
    paused_at: Any = NOW_MS - HOUR_MS,
    tool_name: str = "email_draft_reply",
    destructive: Any = False,
    tool_call_id: str = "call-1",
) -> str:
    return json.dumps(
        {
            "toolCallId": tool_call_id,
            "approvalId": approval_id,
            "toolName": tool_name,
            "destructive": destructive,
            "pausedAt": paused_at,
        }
    )


class World:
    def __init__(self, root: Path):
        self.sync_db = str(root / "sync_store.db")
        self.chat_db = str(root / "ai_chat.db")
        SyncStore(self.sync_db)
        with sqlite3.connect(self.chat_db) as conn:
            conn.execute(_CHAT_DDL)
        self._seq = 0

    # ── 写入工具（测试造数用）──────────────────────────────────────────────
    def _insert(self, db: str, table: str, values: dict[str, Any]) -> int:
        cols = ",".join(values)
        marks = ",".join("?" for _ in values)
        with sqlite3.connect(db) as conn:
            cur = conn.execute(
                f"INSERT INTO {table} ({cols}) VALUES ({marks})", tuple(values.values())
            )
            return int(cur.lastrowid)

    def matter(
        self,
        title: str = "供应商比价",
        *,
        priority: str = "p1",
        version: int = 1,
        archived: bool = False,
        deleted: bool = False,
        status: str = "active",
    ) -> tuple[int, str]:
        self._seq += 1
        public_id = f"MAT-{self._seq:04d}"
        mid = self._insert(
            self.sync_db,
            "matter",
            {
                "public_id": public_id,
                "title": title,
                "priority": priority,
                "version": version,
                "status": status,
                "archived_at": NOW_MS if archived else None,
                "deleted_at": NOW_MS if deleted else None,
                "created_at": NOW_MS - DAY_MS,
                "updated_at": NOW_MS - DAY_MS,
            },
        )
        return mid, public_id

    def update(
        self,
        matter_id: int,
        *,
        created_at: int = NOW_MS - HOUR_MS,
        review_status: str = "pending",
        is_stale: int = 0,
        summary: Optional[str] = "把截止日改到周五",
        changes: Optional[list] = None,
        anchored_version: int = 1,
        confidence: Optional[float] = 0.8,
        created_by_kind: str = "agent",
        agent_run_id: Optional[int] = 7,
    ) -> int:
        return self._insert(
            self.sync_db,
            "matter_update",
            {
                "matter_id": matter_id,
                "review_status": review_status,
                "is_stale": is_stale,
                "summary": summary,
                "changes_json": json.dumps(changes if changes is not None else [{"id": "c1"}]),
                "anchored_matter_version": anchored_version,
                "confidence": confidence,
                "created_by_kind": created_by_kind,
                "agent_run_id": agent_run_id,
                "created_at": created_at,
            },
        )

    def attention(
        self,
        matter_id: int,
        *,
        kind: str = "wait_overdue",
        state: str = "open",
        severity: str = "warn",
        first_opened_at: int = NOW_MS - 2 * HOUR_MS,
        last_observed_at: int = NOW_MS - HOUR_MS,
        payload: Any = None,
        recurrence_no: int = 1,
    ) -> int:
        self._seq += 1
        return self._insert(
            self.sync_db,
            "matter_attention",
            {
                "matter_id": matter_id,
                "kind": kind,
                "subject_key": f"subject-{self._seq}",
                "state": state,
                "severity": severity,
                "why": "后端拼好的句子",
                "recurrence_no": recurrence_no,
                "first_opened_at": first_opened_at,
                "last_observed_at": last_observed_at,
                "payload_json": json.dumps(payload) if payload is not None else None,
            },
        )

    def item(self, matter_id: int, title: str = "把报价单发给财务", *, deleted: bool = False) -> int:
        return self._insert(
            self.sync_db,
            "matter_item",
            {
                "matter_id": matter_id,
                "kind": "action",
                "title": title,
                "created_by_kind": "user",
                "deleted_at": NOW_MS if deleted else None,
                "created_at": NOW_MS - DAY_MS,
                "updated_at": NOW_MS - DAY_MS,
            },
        )

    def dispatch(
        self,
        matter_id: int,
        item_id: int,
        *,
        state: str = "awaiting_input",
        question: Any = None,
        answers: Any = None,
        awaiting_since: Optional[int] = NOW_MS - 3 * HOUR_MS,
        updated_at: int = NOW_MS - 2 * HOUR_MS,
        ended: bool = False,
        attempt_count: int = 1,
    ) -> int:
        return self._insert(
            self.sync_db,
            "matter_item_dispatch",
            {
                "matter_id": matter_id,
                "item_id": item_id,
                "state": state,
                "executor_kind": "agent",
                "executor_id": "matter_followup",
                "exec_profile": "propose_only",
                "question_json": json.dumps(
                    question
                    if question is not None
                    else {"question": "要按哪一版报价发？", "options": ["第 2 版", "第 3 版"]}
                ),
                "answers_json": json.dumps(answers if answers is not None else []),
                "attempt_count": attempt_count,
                "created_by_kind": "user",
                "dispatched_at": NOW_MS - 4 * HOUR_MS,
                "awaiting_since": awaiting_since,
                "ended_at": NOW_MS if ended else None,
                "created_at": NOW_MS - 4 * HOUR_MS,
                "updated_at": updated_at,
            },
        )

    def suggestion(
        self,
        matter_id: Optional[int] = None,
        *,
        kind: str = "task",
        state: str = "pending",
        title: str = "把报价单发给财务",
        why: Optional[str] = "供应商周三来信催报价",
        next_step: Optional[str] = "先核对第 3 版报价",
        new_matter_title: Optional[str] = None,
        urgency: str = "later",
        proposed_owner: str = "me",
        found_by: str = "triage",
        source_kind: str = "email",
        source_resource: Any = None,
        later_until: Optional[int] = None,
        created_at: int = NOW_MS - HOUR_MS,
        resolved_at: Optional[int] = None,
    ) -> int:
        self._seq += 1
        return self._insert(
            self.sync_db,
            "matter_suggestion",
            {
                "kind": kind,
                "state": state,
                "found_by": found_by,
                "matter_id": matter_id,
                "title": title,
                "why": why,
                "next_step": next_step,
                "new_matter_title": new_matter_title,
                "urgency": urgency,
                "proposed_owner": proposed_owner,
                "source_kind": source_kind,
                "source_resource_json": (
                    json.dumps(source_resource) if source_resource is not None else None
                ),
                "dedupe_key": f"dedupe-{self._seq}",
                "intake_count": 1,
                "later_until": later_until,
                "resolved_at": resolved_at,
                "created_at": created_at,
                "updated_at": created_at + 1000,
            },
        )

    def item_draft(self, matter_id: int, item_id: int, **columns: Any) -> int:
        return self._insert(
            self.sync_db,
            "matter_item_draft",
            {
                "matter_id": matter_id,
                "item_id": item_id,
                "channel": "email",
                "source_ref": "email:42",
                "source_sender": "Amy",
                "source_excerpt": "周三能给报价吗？",
                "to_json": '["amy@example.test"]',
                "cc_json": '["cc@example.test"]',
                "subject": "Re: 报价",
                "body": "可以，周三见。",
                "state": "ready",
                "created_at": NOW_MS - HOUR_MS,
                "updated_at": NOW_MS - HOUR_MS,
                **columns,
            },
        )

    def agent(self, agent_id: str, title: Optional[str]) -> None:
        self._insert(
            self.sync_db,
            "report_agent",
            {"id": agent_id, "type": "custom", "enabled": 1, "title": title, "updated_at": 0},
        )

    def job(
        self,
        *,
        job_type: str = "agent_run",
        target_key: str = "inbox_helper",
        status: str = "succeeded",
        result: Optional[dict] = None,
        params: Optional[dict] = None,
        created_at: float = (NOW_MS - 2 * HOUR_MS) / 1000,
        finished_at: Optional[float] = (NOW_MS - HOUR_MS) / 1000,
    ) -> int:
        return self._insert(
            self.sync_db,
            "async_jobs",
            {
                "job_type": job_type,
                "target_kind": "agent",
                "target_key": target_key,
                "params_json": json.dumps(params or {}),
                "status": status,
                "result_json": json.dumps(result) if result is not None else None,
                "created_at": created_at,
                "updated_at": finished_at if finished_at is not None else created_at,
                "finished_at": finished_at,
            },
        )

    def paused_job(self, session_id: Optional[int] = 501, **kwargs: Any) -> int:
        result: dict[str, Any] = {
            "outcome": "paused_handoff",
            "approval_state": "pending",
            "approvalTtlSec": 86_400,
        }
        if session_id is not None:
            result["sessionId"] = session_id
        result.update(kwargs.pop("result_extra", {}))
        return self.job(result=result, **kwargs)

    def chat(
        self,
        marker_json: Optional[str] = None,
        *,
        title: str = "回复供应商报价",
        origin: Optional[str] = None,
        agent_job_id: Optional[str] = None,
        anchor_type: str = "general",
        anchor_id: Optional[int] = None,
        archived: int = 0,
    ) -> int:
        return self._insert(
            self.chat_db,
            "ai_chat_sessions",
            {
                "title": title,
                "origin": origin,
                "agent_job_id": agent_job_id,
                "anchor_type": anchor_type,
                "anchor_id": anchor_id,
                "archived": archived,
                "paused_marker_json": marker_json if marker_json is not None else marker(),
            },
        )

    # ── 观察工具 ───────────────────────────────────────────────────────────
    def snapshot(self) -> tuple[str, str]:
        dumps = []
        for db in (self.sync_db, self.chat_db):
            with sqlite3.connect(db) as conn:
                dumps.append("\n".join(conn.iterdump()))
        return dumps[0], dumps[1]


@pytest.fixture
def world(tmp_path) -> World:
    return World(tmp_path)


class FakeGateway:
    """按 sessionId 给出探测返回的 ``httpx.MockTransport``，并记下每次请求。"""

    def __init__(self, responses: Optional[dict[int, Callable[[], httpx.Response]]] = None):
        self.responses = responses or {}
        self.requests: list[httpx.Request] = []
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        session_id = int(request.url.params["sessionId"])
        respond = self.responses.get(session_id)
        if respond is None:
            return httpx.Response(404, json={"pending": False})
        return respond()

    @property
    def probed_sessions(self) -> list[int]:
        return [int(r.url.params["sessionId"]) for r in self.requests]


def hit(approval_id: str = "appr-1", **extra: Any) -> Callable[[], httpx.Response]:
    body = {
        "pending": True,
        "approvalId": approval_id,
        "toolName": "email_send",
        "inputPreview": "发给 alice@example.com：报价确认",
        "input": {"to": ["alice@example.com"], "body": "secret body"},
        "editableFields": [],
        "contextMode": "manual_chat",
        "agentId": None,
        "jobId": None,
        "destructive": True,
        "ageMs": 1000,
    }
    body.update(extra)
    return lambda: httpx.Response(200, json=body)


def connect_error() -> httpx.Response:
    raise httpx.ConnectError("connection refused")


def find(items: list[dict], item_id: str) -> dict:
    matches = [item for item in items if item["id"] == item_id]
    assert len(matches) == 1, f"{item_id} 应恰好出现一次，实际 {len(matches)}"
    return matches[0]


def ids(items: list[dict]) -> list[str]:
    return [item["id"] for item in items]
