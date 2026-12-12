"""重新生成 / 编辑提问后，被替换的消息软标记（CHAT_DB v34 superseded_at），重新加载对话不再显示。"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from src.api.app import app
from src.chat.db import ChatDb

_DDL = """
CREATE TABLE ai_chat_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id INTEGER,
    anchor_type TEXT NOT NULL DEFAULT 'general',
    anchor_id INTEGER,
    backend_kind TEXT NOT NULL,
    backend_model TEXT,
    backend_agent_page_id TEXT,
    title TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    origin TEXT,
    agent_id TEXT,
    agent_job_id TEXT
);
CREATE TABLE ai_chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    tokens_input INTEGER, tokens_output INTEGER, cost_usd REAL, model TEXT,
    status TEXT NOT NULL, error_message TEXT, metadata TEXT,
    thinking TEXT,
    ui_message_json TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
"""

SESSION_ID = 10
OTHER_SESSION_ID = 11

# (行 id, session, 角色, 界面 id)：提问 → 旧回复 → 重新生成的新回复。另一个会话里有一条同名界面 id 的行。
_ROWS = [
    (1, SESSION_ID, "user", "u-1"),
    (2, SESSION_ID, "assistant", "a-old"),
    (3, SESSION_ID, "assistant", "a-new"),
    (4, OTHER_SESSION_ID, "assistant", "a-old"),
]


def _seed(db_path: Path, *, with_column: bool) -> ChatDb:
    now = int(time.time() * 1000)
    conn = sqlite3.connect(str(db_path))
    conn.executescript(_DDL)
    if with_column:
        conn.execute("ALTER TABLE ai_chat_messages ADD COLUMN superseded_at INTEGER")
    for sid in (SESSION_ID, OTHER_SESSION_ID):
        conn.execute(
            "INSERT INTO ai_chat_sessions (id, backend_kind, created_at, updated_at) "
            "VALUES (?,?,?,?)",
            (sid, "ai-sdk", now, now),
        )
    for row_id, sid, role, ui_id in _ROWS:
        conn.execute(
            "INSERT INTO ai_chat_messages (id, session_id, role, content, status, ui_message_json, "
            "created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
            (
                row_id,
                sid,
                role,
                f"m{row_id}",
                "complete",
                json.dumps({"id": ui_id, "role": role, "parts": []}),
                now + row_id,
                now + row_id,
            ),
        )
    conn.commit()
    conn.close()
    return ChatDb(str(db_path))


@pytest.fixture
def chat_db(tmp_path: Path) -> ChatDb:
    return _seed(tmp_path / "ai_chat.db", with_column=True)


@pytest.fixture
def client(chat_db: ChatDb, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setattr("src.api.routers.chat.get_chat_db", lambda: chat_db)
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c


def _ids(c: TestClient, **params: int) -> list[int]:
    r = c.get(f"/api/chat/sessions/{SESSION_ID}/messages", params=params)
    assert r.status_code == 200
    return [row["id"] for row in r.json()["data"]]


def test_reload_after_regenerate_hides_the_replaced_reply(client: TestClient) -> None:
    r = client.patch(
        f"/api/chat/sessions/{SESSION_ID}/messages/superseded",
        json={"ids": ["a-old"], "superseded": True},
    )
    assert r.status_code == 200
    assert r.json()["data"] == {"updated": True}
    assert _ids(client) == [1, 3]
    # 分页窗口同样不含被替换的行。
    assert _ids(client, limit=5) == [1, 3]
    # 只动这个会话：另一个会话里同名界面 id 的行不受影响。
    other = client.get(f"/api/chat/sessions/{OTHER_SESSION_ID}/messages").json()["data"]
    assert [row["id"] for row in other] == [4]


def test_undo_restores_the_original_and_hides_the_new_reply(client: TestClient) -> None:
    client.patch(
        f"/api/chat/sessions/{SESSION_ID}/messages/superseded",
        json={"ids": ["a-old"], "superseded": True},
    )
    # 重新加载过的对话里，界面 id 是行 id 的字符串。
    client.patch(
        f"/api/chat/sessions/{SESSION_ID}/messages/superseded",
        json={"ids": ["3"], "superseded": True},
    )
    client.patch(
        f"/api/chat/sessions/{SESSION_ID}/messages/superseded",
        json={"ids": ["a-old"], "superseded": False},
    )
    assert _ids(client) == [1, 2]


@pytest.mark.parametrize(
    "body",
    [
        {"ids": "a-old", "superseded": True},
        {"ids": [1], "superseded": True},
        {"ids": ["a-old"]},
        {"ids": ["x"] * 501, "superseded": True},
    ],
)
def test_invalid_body_is_rejected(client: TestClient, body: dict) -> None:
    r = client.patch(f"/api/chat/sessions/{SESSION_ID}/messages/superseded", json=body)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "E_INVALID_ARG"
    assert _ids(client) == [1, 2, 3]


def test_pre_v34_db_lists_everything_and_marking_is_a_no_op(tmp_path: Path) -> None:
    db = _seed(tmp_path / "old.db", with_column=False)
    assert db.set_messages_superseded(SESSION_ID, ["a-old"], True) == 0
    assert [row["id"] for row in db.list_messages(SESSION_ID)] == [1, 2, 3]


# ── 其余读取面：会话列表的预览 / 计数、会话搜索、飞书桥取最后一条回复 ─────────────────────


def _session_row(db: ChatDb) -> dict:
    rows = db.list_all_sessions(limit=50, include_archived=True, origin="all")
    return next(row for row in rows if row["id"] == SESSION_ID)


def _set_content(db_path: Path, row_id: int, content: str) -> None:
    conn = sqlite3.connect(str(db_path))
    conn.execute("UPDATE ai_chat_messages SET content = ? WHERE id = ?", (content, row_id))
    conn.commit()
    conn.close()


def test_session_list_preview_and_count_skip_replaced_rows(chat_db: ChatDb) -> None:
    # 撤销重新生成：新回复（行 3，最后一条）被标掉，列表预览要回到原来的回复。
    chat_db.set_messages_superseded(SESSION_ID, ["a-new"], True)
    row = _session_row(chat_db)
    assert row["message_count"] == 2
    assert row["last_message_content"] == "m2"


def test_session_list_first_question_skips_replaced_rows(chat_db: ChatDb) -> None:
    # 编辑第一个提问：原来的提问和回复被标掉，新的提问排在后面。
    now = int(time.time() * 1000)
    conn = sqlite3.connect(chat_db.db_path)
    conn.execute(
        "INSERT INTO ai_chat_messages (id, session_id, role, content, status, ui_message_json, "
        "created_at, updated_at) VALUES (5, ?, 'user', 'm5', 'complete', ?, ?, ?)",
        (SESSION_ID, json.dumps({"id": "u-2", "role": "user", "parts": []}), now + 9, now + 9),
    )
    conn.commit()
    conn.close()
    chat_db.set_messages_superseded(SESSION_ID, ["u-1", "a-old", "a-new"], True)
    row = _session_row(chat_db)
    assert row["first_user_message"] == "m5"
    assert row["message_count"] == 1


def test_latest_assistant_message_skips_replaced_rows(chat_db: ChatDb) -> None:
    chat_db.set_messages_superseded(SESSION_ID, ["3"], True)
    latest = chat_db.get_latest_assistant_message(SESSION_ID)
    assert latest is not None and latest["id"] == 2


def test_session_search_skips_replaced_rows_like_path(chat_db: ChatDb, tmp_path: Path) -> None:
    _set_content(tmp_path / "ai_chat.db", 2, "被替换的旧回复")
    assert [h["session"]["id"] for h in chat_db.search_sessions("旧回复", origin="all")] == [
        SESSION_ID
    ]
    chat_db.set_messages_superseded(SESSION_ID, ["a-old"], True)
    assert chat_db.search_sessions("旧回复", origin="all") == []


def test_session_search_skips_replaced_rows_fts_path(chat_db: ChatDb, tmp_path: Path) -> None:
    db_path = tmp_path / "ai_chat.db"
    _set_content(db_path, 2, "被替换的旧回复")
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        "CREATE VIRTUAL TABLE ai_chat_messages_fts USING fts5(content, "
        "content='ai_chat_messages', content_rowid='id', tokenize='trigram');"
        "INSERT INTO ai_chat_messages_fts(ai_chat_messages_fts) VALUES ('rebuild');"
    )
    conn.commit()
    conn.close()
    hits = chat_db.search_sessions("被替换的旧回复", origin="all")
    assert [h["snippets"][0]["message_id"] for h in hits] == [2]
    chat_db.set_messages_superseded(SESSION_ID, ["a-old"], True)
    assert chat_db.search_sessions("被替换的旧回复", origin="all") == []


def test_pre_v34_db_reads_still_work(tmp_path: Path) -> None:
    db = _seed(tmp_path / "old.db", with_column=False)
    rows = db.list_all_sessions(limit=50, include_archived=True, origin="all")
    assert next(r for r in rows if r["id"] == SESSION_ID)["message_count"] == 3
    latest = db.get_latest_assistant_message(SESSION_ID)
    assert latest is not None and latest["id"] == 3
    assert [h["session"]["id"] for h in db.search_sessions("m2", origin="all")] == [SESSION_ID]
