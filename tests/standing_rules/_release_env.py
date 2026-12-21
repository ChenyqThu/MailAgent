"""放行路径测试的共用夹具和数据（阶段 4 契约 4.4、5.4、第 9 节、10.6）。

测试模块按名字 import 这里的夹具（pytest 认模块里的夹具对象）。``chat_db_path`` 覆盖
conftest 里的同名夹具：聊天库带 v35 的两列、消息表和工具调用审计表。记忆文档、本人地址、
事件一律打桩，不读真实的库和设置；测试数据全部虚构。
"""

from __future__ import annotations

import itertools
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient

from src.api.app import app  # 先于路由模块 import：路由模块反过来 import app
import src.api.routers.email as email_router  # noqa: E402
import src.services.scheduled_send as scheduled_send  # noqa: E402
import src.standing_rules.grants as grants_mod  # noqa: E402
import src.standing_rules.service as service_mod  # noqa: E402
from src.api.auth import verify_cf_access
from src.api.routers.standing_rules import get_standing_rule_service
from src.contacts.scanner import run_scan
from src.mail.backend.types import SendResult
from src.mail.email_address import derive_sender_email
from src.services import send_guard
from src.standing_rules.service import EvaluateRequest, GatewayFacts, StandingRuleService
from tests.standing_rules._helpers import INTERNAL, SELF

BOOT = "11111111-1111-4111-8111-111111111111"
OTHER_BOOT = "22222222-2222-4222-8222-222222222222"
SECRET = "local-api-token-for-release-tests"
CLEAN = GatewayFacts(
    turn_external_content=False, memory_present=False, compacted=False, risky_content=False
)

_CHAT_V35_DDL = """
CREATE TABLE ai_chat_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    origin TEXT,
    anchor_type TEXT NOT NULL DEFAULT 'general',
    anchor_id INTEGER,
    email_id INTEGER,
    external_content_at INTEGER,
    memory_context_at INTEGER
);
CREATE TABLE ai_chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE chat_tool_call (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES ai_chat_messages(id) ON DELETE CASCADE,
    tool_use_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    input_json TEXT NOT NULL,
    status TEXT NOT NULL,
    confirmation_tier TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
"""


@pytest.fixture()
def chat_db_path(tmp_path: Path) -> str:
    path = str(tmp_path / "ai_chat.db")
    conn = sqlite3.connect(path)
    conn.executescript(_CHAT_V35_DDL)
    conn.commit()
    conn.close()
    return path


@pytest.fixture(autouse=True)
def memory(monkeypatch: pytest.MonkeyPatch) -> dict[str, bool]:
    """记忆文档当前是否非空；缺省为空。"""
    state = {"present": False}
    monkeypatch.setattr(service_mod, "_memory_document_present", lambda: state["present"])
    return state


@pytest.fixture(autouse=True)
def _fresh_boot(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(grants_mod, "_current_boot_id", None)


def add_clean_session(chat_db_path: str, **columns: Any) -> int:
    """人在本机开的普通会话，没有任何外部内容。``columns`` 覆盖会话表的列。"""
    fields = {"title": "会话", "origin": None, "anchor_type": "general", "anchor_id": None}
    fields.update(columns)
    names = ", ".join(fields)
    marks = ", ".join("?" for _ in fields)
    conn = sqlite3.connect(chat_db_path)
    cur = conn.execute(f"INSERT INTO ai_chat_sessions ({names}) VALUES ({marks})", tuple(fields.values()))
    conn.commit()
    conn.close()
    return int(cur.lastrowid)


def add_tool_call(chat_db_path: str, session_id: int, tool_name: str) -> None:
    now = int(time.time() * 1000)
    conn = sqlite3.connect(chat_db_path)
    msg = conn.execute(
        "INSERT INTO ai_chat_messages (session_id, role, content, status, created_at, updated_at) "
        "VALUES (?, 'assistant', '', 'complete', ?, ?)",
        (session_id, now, now),
    ).lastrowid
    conn.execute(
        "INSERT INTO chat_tool_call (message_id, tool_use_id, tool_name, input_json, status, "
        "confirmation_tier, created_at, updated_at) VALUES (?, ?, ?, '{}', 'ok', 'silent', ?, ?)",
        (msg, f"toolu_{msg}", tool_name, now, now),
    )
    conn.commit()
    conn.close()


_mail_ids = itertools.count(1000)


def _seed_mail(db_path: str, sender: str, to: str) -> None:
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT INTO email_metadata (internal_id, sender, sender_email, to_addr, date_received, "
        "mailbox) VALUES (?, ?, ?, ?, '2026-12-01 10:00:00', '收件箱')",
        (next(_mail_ids), sender, derive_sender_email(sender), to),
    )
    conn.commit()
    conn.close()
    run_scan(db_path, reset_watermark=True, self_addresses=frozenset({SELF}))


def sent_to(db_path: str, address: str) -> None:
    """本人给这个地址发过一封信（经真实的联系人扫描入账）。"""
    _seed_mail(db_path, SELF, address)


def received_from(db_path: str, address: str) -> None:
    """只收到过这个地址的来信。"""
    _seed_mail(db_path, address, SELF)


def mark_former(db_path: str, address: str) -> None:
    conn = sqlite3.connect(db_path)
    conn.execute(
        "UPDATE contact_email SET former_at = 1 WHERE email_normalized = ?", (address,)
    )
    conn.commit()
    conn.close()


def mail_payload(*to: str, cc: tuple[str, ...] = (), bcc: tuple[str, ...] = ()) -> dict[str, Any]:
    return {"to": list(to), "cc": list(cc), "bcc": list(bcc), "internalId": None}


def release_request(session_id: Optional[int], **overrides: Any) -> EvaluateRequest:
    """手动对话里一次干净的发信判定。"""
    fields: dict[str, Any] = {
        "tool_name": "email_prepare_send",
        "context_mode": "manual_chat",
        "phase": "first",
        "tool_call_id": "call-1",
        "session_id": session_id,
        "agent_id": None,
        "job_id": None,
        "full_access": False,
        "payload": mail_payload(INTERNAL),
        "content_hash": "c" * 64,
        "idempotency_key": "idem-1",
        "gateway_boot_id": BOOT,
        "facts": CLEAN,
    }
    fields.update(overrides)
    return EvaluateRequest(**fields)


def hits(db_path: str) -> list[sqlite3.Row]:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute("SELECT * FROM standing_rule_hit ORDER BY id").fetchall()
    finally:
        conn.close()


# ── 经 HTTP 的放行发送（send-approved）──────────────────────────────────────


class StubBackend:
    def __init__(self) -> None:
        self.sent: list = []

    def send_email(self, draft):
        self.sent.append(draft)
        return SendResult(success=True, message_id="<r@example.test>", method="smtp")


@pytest.fixture()
def mail_ctx(db_path: str, monkeypatch: pytest.MonkeyPatch):
    """``send-approved`` 用的服务语境：同一个临时库，邮件后端换成记录调用的桩。"""
    stub = SimpleNamespace(
        config=SimpleNamespace(sync_store_db_path=db_path, user_email=SELF),
        sync_store=SimpleNamespace(get=lambda internal_id: None),
        email_repo=SimpleNamespace(get_attachments=lambda internal_id: []),
        backend=StubBackend(),
    )
    monkeypatch.setattr(email_router, "get_service_ctx", lambda: stub)
    monkeypatch.setattr(scheduled_send, "safe_publish", lambda *a, **kw: None)
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", SECRET)
    return stub


@pytest.fixture()
def api(svc: StandingRuleService, mail_ctx):
    app.dependency_overrides[get_standing_rule_service] = lambda: svc
    app.dependency_overrides[verify_cf_access] = lambda: None
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client
    app.dependency_overrides.pop(get_standing_rule_service, None)
    app.dependency_overrides.pop(verify_cf_access, None)


def approved_body(
    idem: str = "idem-1",
    *,
    to: tuple[str, ...] = (INTERNAL,),
    subject: str = "周报",
    body: str = "本周进展如下",
    **overrides: Any,
) -> dict[str, Any]:
    """Gateway 签过名的 ``send-approved`` 请求体（签名和哈希用真实的 ``send_guard``）。"""
    to_list, cc, bcc = list(to), [], []
    expires_at = int(time.time() * 1000) + 60_000
    content_hash = send_guard.hash_outbound(to_list, cc, bcc, subject, body)
    token = send_guard.sign_send_approval_token(SECRET, content_hash, idem, expires_at)
    payload = {
        "to": to_list,
        "cc": cc,
        "bcc": bcc,
        "subject": subject,
        "bodyText": body,
        "internalId": -1,
        "contentHash": content_hash,
        "idempotencyKey": idem,
        "approvalToken": token,
        "expiresAt": expires_at,
    }
    payload.update(overrides)
    return payload


def queue_rows(db_path: str) -> list[sqlite3.Row]:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute("SELECT * FROM email_scheduled_send ORDER BY created_at").fetchall()
    finally:
        conn.close()
