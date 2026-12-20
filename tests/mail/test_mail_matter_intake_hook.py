"""邮件同步后写事项信号的挂接（阶段 2 契约 3.1）：`_dispatch_post_sync_hooks`。

钉三件事：新邮件写一条信号、`llm_expected` 按预处理会不会跑来算；同步历史邮件补录的
和关了 AI 分类的文件夹不写；写入失败（含文件夹开关读失败）不外泄、不影响同步。
测试数据全部虚构（example.test 域）。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest

from src.mail import new_watcher_hooks
from src.mail.ingest_provenance import INGEST_HISTORY, INGEST_REALTIME
from src.mail.new_watcher import NewWatcher
from src.mail.sync_store import SyncStore


def _email(mailbox: str = "收件箱") -> SimpleNamespace:
    return SimpleNamespace(
        sender="Amy Chen <amy@example.test>", to="me@example.test", cc="",
        subject="请确认报价", date=datetime.now(timezone.utc) - timedelta(minutes=3),
        thread_id="thread-1", mailbox=mailbox, is_important=False,
    )


@pytest.fixture
def watcher(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    w = NewWatcher.__new__(NewWatcher)
    w.sync_store = MagicMock()
    w.sync_store.db_path = str(path)
    w.sync_store.get.return_value = {"ingest_reason": INGEST_REALTIME}
    w.sync_store.get_folder_gates.return_value = SimpleNamespace(row_exists=True, llm_disabled=False)
    w._llm_runner = object()
    w._bg_tasks = set()
    w._maybe_link_matter_thread_subscriptions = AsyncMock()
    w._maybe_trigger_project_progress_hook = Mock()
    w._maybe_trigger_llm_hook = Mock()
    w._maybe_trigger_kos_hook = Mock()
    w._maybe_trigger_custom_agents = Mock()
    w.db_path = path
    return w


def _rows(path) -> list[dict]:
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM matter_intake")]


@pytest.mark.asyncio
async def test_new_mail_writes_one_intake(watcher):
    await watcher._dispatch_post_sync_hooks(_email(), 42, "")
    [row] = _rows(watcher.db_path)
    assert (row["dedupe_key"], row["state"]) == ("email:42", "pending")
    assert json.loads(row["facts_json"])["llm_expected"] is True


@pytest.mark.asyncio
async def test_llm_expected_is_false_without_a_runner(watcher):
    watcher._llm_runner = None
    await watcher._dispatch_post_sync_hooks(_email(), 42, "")
    assert json.loads(_rows(watcher.db_path)[0]["facts_json"])["llm_expected"] is False


@pytest.mark.asyncio
async def test_history_backfill_writes_nothing(watcher):
    watcher.sync_store.get.return_value = {"ingest_reason": INGEST_HISTORY}
    await watcher._dispatch_post_sync_hooks(_email(), 42, "")
    assert _rows(watcher.db_path) == []


@pytest.mark.asyncio
async def test_custom_folder_with_ai_off_writes_nothing(watcher):
    watcher.sync_store.get_folder_gates.return_value = SimpleNamespace(row_exists=True, llm_disabled=True)
    await watcher._dispatch_post_sync_hooks(_email(mailbox="供应商"), 42, "")
    assert _rows(watcher.db_path) == []


@pytest.mark.asyncio
async def test_custom_folder_with_ai_on_still_writes(watcher):
    await watcher._dispatch_post_sync_hooks(_email(mailbox="供应商"), 42, "")
    assert len(_rows(watcher.db_path)) == 1


@pytest.mark.asyncio
async def test_intake_failures_never_escape_the_hook(watcher, monkeypatch):
    monkeypatch.setattr(
        new_watcher_hooks, "record_email_intake", Mock(side_effect=RuntimeError("db gone"))
    )
    await watcher._dispatch_post_sync_hooks(_email(), 42, "")
    watcher.sync_store.get_folder_gates.side_effect = sqlite3.OperationalError("database is locked")
    await watcher._dispatch_post_sync_hooks(_email(mailbox="供应商"), 43, "")
    # 其余钩子照常跑
    assert watcher._maybe_trigger_custom_agents.call_count == 2


@pytest.mark.asyncio
async def test_intake_failure_does_not_mark_the_mail_failed(watcher, monkeypatch):
    """走 `_sync_single_email_v3` 主路径：信号写入抛错时，邮件照样记为已同步。"""
    monkeypatch.setattr("src.mail.new_watcher.notion_enabled", lambda: False)
    monkeypatch.setattr(
        new_watcher_hooks, "record_email_intake", Mock(side_effect=RuntimeError("db gone"))
    )
    email_obj = _email()
    watcher.backend = SimpleNamespace(
        fetch_email_content_by_id=Mock(return_value={
            "message_id": "<m1@example.test>", "thread_id": "thread-1", "subject": "请确认报价",
            "sender": "amy@example.test", "source": "raw-mime",
        })
    )
    watcher.meeting_sync = SimpleNamespace(has_meeting_invite=Mock(return_value=False))
    watcher._notion_date_floor = Mock(return_value=None)
    watcher._stats = {"emails_synced": 0, "emails_skipped": 0, "meeting_invites": 0,
                      "errors": 0, "retries_attempted": 0, "retries_succeeded": 0}

    async def _build(_full_email, _mailbox):
        return email_obj

    watcher._build_email_object = _build
    watcher._persist_email_metadata_after_parse = Mock()
    watcher._maybe_dual_write_body = Mock()

    await watcher._sync_single_email_v3({"internal_id": 42, "mailbox": "收件箱", "subject": "请确认报价"})

    watcher.sync_store.mark_synced_local.assert_called_once_with(42)
    watcher.sync_store.mark_failed_v3.assert_not_called()
