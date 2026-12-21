"""常设规则服务层测试的共用夹具：临时 sync_store.db、临时聊天库、桩掉本人地址和事件。"""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from typing import Any

import pytest

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

import src.standing_rules.service as service_mod  # noqa: E402
from src.mail.sync_store import SyncStore  # noqa: E402
from src.standing_rules.service import StandingRuleService  # noqa: E402
from tests.standing_rules._helpers import SELF  # noqa: E402

_CHAT_DDL = """
CREATE TABLE ai_chat_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    origin TEXT,
    anchor_type TEXT,
    anchor_id INTEGER,
    email_id INTEGER
)
"""


@pytest.fixture()
def db_path(tmp_path: Path) -> str:
    path = str(tmp_path / "sync_store.db")
    SyncStore(path)
    return path


@pytest.fixture()
def chat_db_path(tmp_path: Path) -> str:
    path = str(tmp_path / "ai_chat.db")
    conn = sqlite3.connect(path)
    conn.execute(_CHAT_DDL)
    conn.commit()
    conn.close()
    return path


@pytest.fixture()
def events(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    captured: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        service_mod,
        "safe_publish",
        lambda event, **kw: captured.append((event, kw.get("data") or {})),
    )
    return captured


@pytest.fixture(autouse=True)
def _self_addresses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service_mod, "_resolve_self_addresses", lambda conn: frozenset({SELF}))
    # 清理节流按库记，每个测试的库都是新的；这里清掉免得跨测试串。
    monkeypatch.setattr(service_mod, "_last_purge_ms", {})


@pytest.fixture()
def svc(db_path: str, chat_db_path: str, events) -> StandingRuleService:
    return StandingRuleService(db_path, chat_db_path=chat_db_path)
