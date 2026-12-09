"""Tail-window pagination tests for ChatDb.list_messages and GET /api/chat/sessions/{id}/messages."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from src.api.app import app
from src.chat.db import ChatDb

_AI_CHAT_DDL = """
CREATE TABLE ai_chat_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id INTEGER,
    anchor_type TEXT NOT NULL DEFAULT 'email' CHECK (anchor_type IN ('email','general','matter')),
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


@pytest.fixture
def paginated_chat_db(tmp_path: Path) -> ChatDb:
    db_path = tmp_path / "ai_chat.db"
    now = int(time.time() * 1000)
    conn = sqlite3.connect(str(db_path))
    conn.executescript(_AI_CHAT_DDL)
    conn.execute(
        "INSERT INTO ai_chat_sessions (id, email_id, anchor_type, anchor_id, backend_kind, "
        "created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
        (SESSION_ID, None, "general", None, "ai-sdk", now, now),
    )
    for idx in range(1, 13):
        role = "user" if idx % 2 == 1 else "assistant"
        ts = now + idx * 100
        conn.execute(
            "INSERT INTO ai_chat_messages (id, session_id, role, content, status, created_at, "
            "updated_at) VALUES (?,?,?,?,?,?,?)",
            (idx, SESSION_ID, role, f"message-{idx}", "complete", ts, ts),
        )
    conn.commit()
    conn.close()
    return ChatDb(str(db_path))


@pytest.fixture
def chat_client(
    paginated_chat_db: ChatDb, monkeypatch: pytest.MonkeyPatch
) -> Iterator[TestClient]:
    monkeypatch.setattr("src.api.routers.chat.get_chat_db", lambda: paginated_chat_db)
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client


def test_chat_db_list_messages_unpaginated_and_paginated(paginated_chat_db: ChatDb) -> None:
    all_rows = paginated_chat_db.list_messages(SESSION_ID)
    assert [row["id"] for row in all_rows] == list(range(1, 13))

    tail = paginated_chat_db.list_messages(SESSION_ID, limit=5)
    assert [row["id"] for row in tail] == [8, 9, 10, 11, 12]

    page_2 = paginated_chat_db.list_messages(SESSION_ID, limit=5, before_id=8)
    assert [row["id"] for row in page_2] == [3, 4, 5, 6, 7]

    page_3 = paginated_chat_db.list_messages(SESSION_ID, limit=5, before_id=3)
    assert [row["id"] for row in page_3] == [1, 2]

    before_only = paginated_chat_db.list_messages(SESSION_ID, before_id=4)
    assert [row["id"] for row in before_only] == [1, 2, 3]


def test_api_list_messages_unpaginated_returns_all_in_order(chat_client: TestClient) -> None:
    r = chat_client.get(f"/api/chat/sessions/{SESSION_ID}/messages")
    assert r.status_code == 200
    data = r.json()["data"]
    assert [row["id"] for row in data] == list(range(1, 13))


def test_api_list_messages_tail_window_and_before_id_pages(chat_client: TestClient) -> None:
    r1 = chat_client.get(f"/api/chat/sessions/{SESSION_ID}/messages", params={"limit": 5})
    assert r1.status_code == 200
    assert [row["id"] for row in r1.json()["data"]] == [8, 9, 10, 11, 12]

    r2 = chat_client.get(
        f"/api/chat/sessions/{SESSION_ID}/messages", params={"limit": 5, "beforeId": 8}
    )
    assert r2.status_code == 200
    assert [row["id"] for row in r2.json()["data"]] == [3, 4, 5, 6, 7]

    r3 = chat_client.get(
        f"/api/chat/sessions/{SESSION_ID}/messages", params={"limit": 5, "beforeId": 3}
    )
    assert r3.status_code == 200
    assert [row["id"] for row in r3.json()["data"]] == [1, 2]


@pytest.mark.parametrize(
    "params",
    [
        {"limit": 0},
        {"limit": 501},
        {"beforeId": 0},
    ],
)
def test_api_list_messages_invalid_query_params_return_422(
    chat_client: TestClient, params: dict[str, int]
) -> None:
    r = chat_client.get(f"/api/chat/sessions/{SESSION_ID}/messages", params=params)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "E_INVALID_ARG"
