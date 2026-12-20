"""`MatterSuggestionService.mark_suggestions_notified`（阶段 2 契约 6.3、6.4）。

主动层投递过「等不了」后写 `notified_at`：只写还没写过的、不动 `updated_at`、不发
`assistant.changed`（界面上不显示这一列）。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore
from src.matters import suggestions as suggestions_mod
from src.matters.repository import MatterRepository
from src.matters.suggestions import MatterSuggestionService

NOW = 1_800_000_000_000


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    clock = {"now": NOW}
    service = MatterSuggestionService(MatterRepository(path), clock_ms=lambda: clock["now"])
    events: list[dict] = []
    monkeypatch.setattr(suggestions_mod, "safe_publish", lambda name, data=None, **_: events.append(data))
    ids = [
        int(
            service.create_or_merge_suggestion(
                kind="matter", found_by="triage", source_kind="email", dedupe_key=f"k-{i}",
                title=f"虚构建议{i}", new_matter_title=f"虚构事项{i}", urgency="now",
            )["suggestion"]["id"]
        )
        for i in range(2)
    ]
    events.clear()
    return path, service, clock, events, ids


def _rows(path):
    with sqlite3.connect(path) as conn:
        return conn.execute("SELECT id, notified_at, updated_at FROM matter_suggestion ORDER BY id").fetchall()


def test_writes_once_and_keeps_updated_at(env):
    path, service, clock, events, ids = env
    clock["now"] = NOW + 1000
    assert service.mark_suggestions_notified([ids[0]]) == 1
    clock["now"] = NOW + 2000
    assert service.mark_suggestions_notified(ids) == 1
    assert _rows(path) == [(ids[0], NOW + 1000, NOW), (ids[1], NOW + 2000, NOW)]
    assert events == []


def test_nothing_left_to_write(env):
    path, service, clock, events, ids = env
    service.mark_suggestions_notified(ids)
    assert service.mark_suggestions_notified(ids) == 0
    assert service.mark_suggestions_notified([]) == 0
    assert service.mark_suggestions_notified([999]) == 0
    assert events == []
