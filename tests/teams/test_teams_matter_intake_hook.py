"""Teams 消息入库后写事项信号的挂接（阶段 2 契约 3.1、3.2）。

`TeamsRepository.ingest_normalized_message` 在 outcome 为 inserted 时写一条信号；会话
策略、已删除、系统消息、自己发的、初次同步和基线之前都不写；六项事实从 Teams 库算；
写入失败不影响消息入库。测试数据全部虚构。
"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

import pytest

from src.mail.sync_store import SyncStore
from src.teams.db import TeamsDb
from src.teams.repository import TeamsRepository

ACCOUNT_ID = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
CAROL_MRI = "8:orgid:3333"
DM_ID = "19:1111_3333@unq.gbl.spaces"
GROUP_ID = "19:group-intake@thread.v2"


@pytest.fixture
def env(tmp_path: Path):
    sync_db = tmp_path / "sync_store.db"
    SyncStore(str(sync_db))
    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")), sync_store_db_path=sync_db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, display_name="Bob")
    for conv_id, chat_type in ((DM_ID, "oneOnOne"), (GROUP_ID, "group")):
        repo.upsert_conversation(
            {
                "account_id": ACCOUNT_ID, "conversation_id": conv_id, "chat_type": chat_type,
                "display_name": "虚构会话", "sync_policy_effective": "full", "ai_policy": "enabled",
            }
        )
    return repo, sync_db


def _now_ms() -> int:
    return int(time.time() * 1000)


def _raw(message_id: int, *, sender=CAROL_MRI, sent_ms=None, mention=False, messagetype="Text",
         importance=None, content="请帮忙看一下报价") -> dict:
    sent = _now_ms() - 60_000 if sent_ms is None else sent_ms
    raw = {
        "id": str(message_id), "version": str(message_id), "from": sender,
        "imdisplayname": "Carol", "messagetype": messagetype,
        "originalarrivaltime": str(sent), "content": content, "properties": {},
    }
    if mention:
        raw["content"] = f"@Bob {content}"
        raw["properties"]["mentions"] = json.dumps(
            [{"mri": SELF_MRI, "mentionType": "person", "displayName": "Bob"}]
        )
    if importance:
        raw["properties"]["importance"] = importance
    return raw


def _ingest(repo, conv_id, *raws):
    return repo.ingest_raw_messages(conv_id, ACCOUNT_ID, SELF_MRI, list(raws))


def _rows(sync_db) -> list[dict]:
    with sqlite3.connect(sync_db) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM matter_intake ORDER BY id")]


def test_group_mention_writes_one_intake_with_teams_facts(env):
    repo, sync_db = env
    _ingest(repo, GROUP_ID, _raw(5001, mention=True, importance="high"))
    [row] = _rows(sync_db)
    assert row["source_kind"] == "teams"
    assert row["source_ref"] == f"{ACCOUNT_ID}|{GROUP_ID}|5001"
    assert row["thread_key"] == f"teams:{GROUP_ID}"
    facts = json.loads(row["facts_json"])
    assert {k: facts[k] for k in ("direct_to_me", "mention", "watched", "importance_high",
                                   "teams_chat_type", "teams_trigger_reason")} == {
        "direct_to_me": False, "mention": True, "watched": False, "importance_high": True,
        "teams_chat_type": "group", "teams_trigger_reason": "mention",
    }
    assert "报价" not in row["facts_json"] and "Carol" not in row["facts_json"]


def test_direct_message_and_watched_conversation_reasons(env):
    repo, sync_db = env
    _ingest(repo, DM_ID, _raw(6001))
    repo.set_conversation_watch(GROUP_ID, True, ACCOUNT_ID)
    _ingest(repo, GROUP_ID, _raw(6002))
    dm, watched = (json.loads(r["facts_json"]) for r in _rows(sync_db))
    assert (dm["direct_to_me"], dm["teams_trigger_reason"]) == (True, "direct_message")
    assert (watched["watched"], watched["teams_trigger_reason"]) == (True, "watched_conversation")


def test_updated_message_does_not_write_even_when_it_now_qualifies(env):
    """只认 inserted：第一次入库时因为初次同步没写，编辑后再入库（updated）也不补写。"""
    repo, sync_db = env
    repo.set_sync_state(f"onboarding.in_progress.{ACCOUNT_ID}", "1")
    raw = _raw(7101, mention=True)
    _ingest(repo, GROUP_ID, raw)
    assert _rows(sync_db) == []
    repo.set_sync_state(f"onboarding.in_progress.{ACCOUNT_ID}", "0")
    _ingest(repo, GROUP_ID, {**raw, "version": "7102", "content": "@Bob 改过的内容"})
    assert "改过的内容" in repo.get_message(GROUP_ID, 7101, ACCOUNT_ID)["content_text"]
    assert _rows(sync_db) == []


def test_replayed_or_edited_message_does_not_write_twice(env):
    repo, sync_db = env
    raw = _raw(7001)
    _ingest(repo, GROUP_ID, raw)
    _ingest(repo, GROUP_ID, {**raw, "version": "7002", "content": "改过的内容"})
    assert len(_rows(sync_db)) == 1


@pytest.mark.parametrize(
    "case",
    ["self", "system", "ai_disabled", "ignored", "onboarding", "before_baseline", "too_old"],
)
def test_skipped_cases_write_nothing(env, case):
    repo, sync_db = env
    raw = _raw(8001)
    if case == "self":
        raw = _raw(8001, sender=SELF_MRI)
    elif case == "system":
        raw = _raw(8001, messagetype="ThreadActivity/AddMember", content="<addmember/>")
    elif case == "ai_disabled":
        repo.update_conversation_policy(GROUP_ID, ACCOUNT_ID, ai_policy="disabled")
    elif case == "ignored":
        repo.update_conversation_policy(GROUP_ID, ACCOUNT_ID, sync_policy_effective="ignored")
    elif case == "onboarding":
        repo.set_sync_state(f"onboarding.in_progress.{ACCOUNT_ID}", "1")
    elif case == "before_baseline":
        repo.set_sync_state(f"onboarding.baseline_at_ms.{ACCOUNT_ID}", str(_now_ms()))
    elif case == "too_old":
        raw = _raw(8001, sent_ms=_now_ms() - 49 * 60 * 60 * 1000)
    _ingest(repo, GROUP_ID, raw)
    assert _rows(sync_db) == []


def test_backlog_predicate_boundaries(env):
    repo, _ = env
    assert repo.is_before_onboarding_baseline(ACCOUNT_ID, 5000) is False
    repo.set_sync_state(f"onboarding.baseline_at_ms.{ACCOUNT_ID}", "5000")
    assert repo.is_before_onboarding_baseline(ACCOUNT_ID, 5000) is True
    assert repo.is_before_onboarding_baseline(ACCOUNT_ID, 5001) is False
    repo.set_sync_state(f"onboarding.in_progress.{ACCOUNT_ID}", "1")
    assert repo.is_before_onboarding_baseline(ACCOUNT_ID, 5001) is True


def test_intake_and_attention_share_one_backlog_predicate(env, monkeypatch):
    """提醒引擎和事项信号用同一个「基线之前」判据：只改这一处，两边一起跟着变。"""
    repo, sync_db = env
    monkeypatch.setattr(TeamsRepository, "is_before_onboarding_baseline", lambda *_: True)
    _ingest(repo, GROUP_ID, _raw(8101, mention=True))
    assert _rows(sync_db) == []
    assert repo.count_open_attention(ACCOUNT_ID) == 0

    monkeypatch.setattr(TeamsRepository, "is_before_onboarding_baseline", lambda *_: False)
    repo.set_sync_state(f"onboarding.in_progress.{ACCOUNT_ID}", "1")
    _ingest(repo, GROUP_ID, _raw(8102, mention=True))
    assert len(_rows(sync_db)) == 1
    assert repo.count_open_attention(ACCOUNT_ID) == 1


def test_no_sync_store_means_no_intake(tmp_path):
    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    assert repo.sync_store_db_path is None
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI)
    repo.upsert_conversation(
        {"account_id": ACCOUNT_ID, "conversation_id": GROUP_ID, "chat_type": "group",
         "sync_policy_effective": "full"}
    )
    _ingest(repo, GROUP_ID, _raw(9001, mention=True))
    assert not (tmp_path / "sync_store.db").exists()


def test_intake_failure_does_not_break_ingest(env, monkeypatch):
    repo, sync_db = env

    def boom(*_args, **_kwargs):
        raise RuntimeError("sync db gone")

    monkeypatch.setattr("src.matters.intake.record_teams_intake", boom)
    _ingest(repo, GROUP_ID, _raw(9101, mention=True))
    assert repo.get_message(GROUP_ID, 9101, ACCOUNT_ID) is not None
    assert _rows(sync_db) == []


def test_hook_starts_no_triggered_run(env, monkeypatch):
    """只取 `TeamsTriggerEvaluator` 的判定，不建运行规格（契约 3.2、第 15 节）。"""
    repo, _ = env
    from src.teams.triggers import TeamsTriggerEvaluator

    def forbidden(*_args, **_kwargs):
        raise AssertionError("build_triggered_run_spec must not be called")

    monkeypatch.setattr(TeamsTriggerEvaluator, "build_triggered_run_spec", staticmethod(forbidden))
    _ingest(repo, GROUP_ID, _raw(9201, mention=True))
