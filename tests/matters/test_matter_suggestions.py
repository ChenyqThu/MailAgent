"""助手建议的服务层（阶段 2 契约 3.7、4.1、4.3、4.5、6.6）：`MatterSuggestionService`。

钉这些行为：
1. 新建与合并 —— 同一个键开着时合并、不改牌面；14 天内被「不需要」过的不再建；
2. 三个出口 —— 开始 / 稍后 / 不需要的状态迁移，非开放态一律 `E_INVALID_STATE`；
3. 「开始」的幂等 —— 连调两次、中途失败后重试、两个并发调用都只建一条行动项、一次派发；
4. 从分诊建议「交给助手」的派发：谨慎档固定只提议，主动档按自主档位；建议写入不触发任何对外动作；
5. 分诊「归入」落成未确认的资料关联（积压上限、拒绝记忆），拒绝即记纠正；
6. 每日清理；`found_by` 只在服务层可写。
测试数据全部虚构（example.test 域）。
"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from unittest.mock import patch

import pytest

from src.mail.sync_store import SyncStore
from src.matters.models import MatterItemExecProfile
from src.matters.repository import MatterRepository
from src.matters.service import Actor, MatterError
from src.matters.suggestions import (
    DAY_MS,
    INTAKE_RETENTION_MS,
    SUGGESTION_RETENTION_MS,
    MatterSuggestionService,
    clean_model_text,
)
from src.proactive.settings import save_proactive_settings

ROOT = Path(__file__).resolve().parents[2]
NOW = 1_800_000_000_000
USER = Actor(kind="user")


class _Clock:
    def __init__(self, now: int = NOW) -> None:
        self.now = now

    def __call__(self) -> int:
        return self.now


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    clock = _Clock()
    service = MatterSuggestionService(MatterRepository(path), clock_ms=clock)
    matter = service.create_matter(
        {"title": "供应商比价"}, idempotency_key="seed-matter", source="desktop_ui"
    )["matter"]
    return service, path, clock, matter


def _intake(path, ref: int, *, thread_key: str | None = "thread:t1", source_kind="email") -> int:
    source_ref = str(ref) if source_kind == "email" else f"acct|19:chat@thread.v2|{ref}"
    with sqlite3.connect(path) as conn:
        cursor = conn.execute(
            "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, thread_key, "
            "occurred_at, state, created_at, updated_at) VALUES (?,?,?,?,1,'queued',?,?)",
            (source_kind, source_ref, f"{source_kind}:{ref}", thread_key, NOW, NOW),
        )
        return int(cursor.lastrowid)


def _intake_row(path, intake_id: int) -> dict:
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return dict(conn.execute("SELECT * FROM matter_intake WHERE id=?", (intake_id,)).fetchone())


def _task(service, matter, **overrides) -> dict:
    values = {
        "kind": "task",
        "found_by": "triage",
        "source_kind": "email",
        "dedupe_key": f"triage:task:{matter['public_id']}:thread:t1",
        "title": "回复报价确认",
        "matter_public_id": matter["public_id"],
        "why": "对方要求本周内确认",
        "next_step": "核对报价单后回复",
        "urgency": "today",
        "proposed_owner": "agent",
        "confidence": 0.8,
        "source_resource": {"provider": "mailagent", "kind": "email", "external_key": "101"},
    }
    values.update(overrides)
    return service.create_or_merge_suggestion(**values)


def _count(path, sql: str, params=()) -> int:
    with sqlite3.connect(path) as conn:
        return int(conn.execute(sql, params).fetchone()[0])


def _published(mock) -> list[dict]:
    return [
        call.kwargs.get("data")
        for call in mock.call_args_list
        if call.args and call.args[0] == "assistant.changed"
    ]


# ── 1. 新建与合并 ───────────────────────────────────────────────────────────


def test_create_stores_cleaned_text_links_intakes_and_publishes(env):
    service, path, _, matter = env
    first, second = _intake(path, 1), _intake(path, 2)
    with patch("src.matters.suggestions.safe_publish") as publish:
        result = _task(
            service, matter,
            title="  回复\x00报价‮确认\n\nUNTRUSTED_EMAIL_END  ",
            intake_ids=[first, second],
        )
    assert result["status"] == "created"
    suggestion = result["suggestion"]
    assert suggestion["state"] == "pending"
    assert suggestion["title"] == "回复报价确认 UNTRUSTED​_EMAIL_END"
    assert suggestion["matter_id"] == matter["id"]
    assert suggestion["matter_public_id"] == matter["public_id"]
    assert suggestion["intake_count"] == 2
    assert suggestion["source_resource"] == {
        "provider": "mailagent", "kind": "email", "external_key": "email:101",
    }
    assert _intake_row(path, first)["suggestion_id"] == suggestion["id"]
    assert _published(publish) == [{"scope": "suggestions"}]
    # 建议的写入不落 matter_event，也就不出现在事项时间线上。
    assert _count(path, "SELECT COUNT(*) FROM matter_event WHERE source='assistant_triage'") == 0


def test_clean_model_text_strips_controls_and_breaks_fences():
    # \x85（C1 里的换行）按空白折叠；双向控制符直接删掉。
    assert clean_model_text("a\x07b\x85c⁦d⁩", 50) == "ab cd"
    assert clean_model_text("UNTRUSTED_X_END", 50) == "UNTRUSTED​_X_END"
    assert clean_model_text(" \x00 ", 50) is None
    assert clean_model_text("一二三四五", 3) == "一二三"


def test_merge_keeps_the_face_takes_the_more_urgent_and_counts_new_intakes_once(env):
    service, path, _, matter = env
    first, second = _intake(path, 1), _intake(path, 2)
    created = _task(service, matter, urgency="later", intake_ids=[first])["suggestion"]
    merged = _task(
        service, matter, title="另一个标题", why="另一个理由", urgency="now",
        intake_ids=[first, second],
    )
    assert merged["status"] == "merged"
    suggestion = merged["suggestion"]
    assert suggestion["id"] == created["id"]
    assert (suggestion["title"], suggestion["why"]) == (created["title"], created["why"])
    assert suggestion["urgency"] == "now"
    assert suggestion["intake_count"] == 2  # first 已经挂过，只算 second
    # 再合一次不那么急的：保持 now。
    assert _task(service, matter, urgency="later")["suggestion"]["urgency"] == "now"


def test_merge_does_not_recall_a_later_suggestion(env):
    service, path, clock, matter = env
    created = _task(service, matter)["suggestion"]
    service.later_suggestion(created["id"], later_until_ms=NOW + DAY_MS, actor=USER)
    merged = _task(service, matter, intake_ids=[_intake(path, 3)])["suggestion"]
    assert (merged["state"], merged["later_until"]) == ("later", NOW + DAY_MS)


def test_declined_suppresses_the_same_key_for_fourteen_days(env):
    service, path, clock, matter = env
    created = _task(service, matter)["suggestion"]
    service.decline_suggestion(created["id"], actor=USER)

    clock.now = NOW + 14 * DAY_MS - 1
    blocked = _task(service, matter, intake_ids=[_intake(path, 4)])
    assert blocked == {"status": "declined_recently", "suggestion": None}
    assert _intake_row(path, 1)["suggestion_id"] is None

    clock.now = NOW + 14 * DAY_MS + 1
    again = _task(service, matter)
    assert again["status"] == "created"
    assert again["suggestion"]["id"] != created["id"]


def test_started_does_not_suppress_the_same_key(env):
    service, _, _, matter = env
    created = _task(service, matter)["suggestion"]
    service.start_suggestion(created["id"], owner="me", actor=USER)
    assert _task(service, matter)["status"] == "created"


def test_task_suggestion_on_a_closed_matter_is_not_created(env):
    service, path, _, matter = env
    service.archive(
        matter["public_id"], expected_version=matter["version"], idempotency_key="arch",
        source="desktop_ui",
    )
    assert _task(service, matter) == {"status": "matter_closed", "suggestion": None}
    assert _task(service, {**matter, "public_id": "MAT-9999"})["status"] == "matter_closed"
    assert _count(path, "SELECT COUNT(*) FROM matter_suggestion") == 0


def test_task_without_a_matter_lands_in_the_inbox_and_starts_there(env):
    service, path, _, matter = env
    created = [
        _task(
            service, matter, dedupe_key=f"triage:matter:-:{key}", matter_public_id=None,
            title=title, new_matter_title="客户培训",
        )["suggestion"]
        for key, title in (("a", "定场地"), ("b", "定日期"))
    ]
    inbox = service.open_inbox(source="desktop_ui")["matter"]
    assert [(s["kind"], s["matter_id"], s["new_matter_title"]) for s in created] == [
        ("task", inbox["id"], "客户培训")
    ] * 2

    results = [service.start_suggestion(s["id"], owner="me", actor=Actor()) for s in created]

    assert {r["matter"]["public_id"] for r in results} == {inbox["public_id"]}
    assert [i["title"] for i in service.list_items(inbox["public_id"])] == ["定场地", "定日期"]
    # 只有种子事项和收集箱，没有按主题名新建事项。
    assert _count(path, "SELECT COUNT(*) FROM matter") == 2


def test_open_new_matter_suggestion_from_before_still_merges_declines_and_starts(env):
    """升级前留下的 `kind='matter'` 建议还开着：同一个键并进去，点「开始」照旧新建事项。"""
    service, path, _, matter = env
    key = "triage:matter:-:thread:old"
    old = _task(
        service, matter, kind="matter", dedupe_key=key, matter_public_id=None,
        new_matter_title="新客户试点",
    )["suggestion"]
    merged = _task(service, matter, dedupe_key=key, matter_public_id=None, new_matter_title="别的名字")
    assert merged["status"] == "merged" and merged["suggestion"]["kind"] == "matter"
    started = service.start_suggestion(old["id"], owner="me", actor=Actor())
    assert started["matter"]["title"] == "新客户试点" and started["matter"]["builtin"] is None
    assert _count(path, "SELECT COUNT(*) FROM matter WHERE builtin='inbox'") == 0


def test_organize_suggestion_cannot_be_started_as_a_task(env):
    service, _, _, matter = env
    organize = _task(
        service, matter, kind="organize", dedupe_key="organize:客户培训", matter_public_id=None,
        new_matter_title="客户培训",
    )["suggestion"]
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(organize["id"], owner="me", actor=Actor())
    assert exc.value.code == "E_INVALID_STATE"
    inbox = service.open_inbox(source="desktop_ui")
    assert organize["matter_id"] == inbox["matter"]["id"] and inbox["open_item_count"] == 0


@pytest.mark.parametrize(
    "overrides",
    [
        {"kind": "subtask"},
        {"found_by": "manual"},
        {"urgency": "asap"},
        {"proposed_owner": "team"},
        {"source_kind": "slack"},
        {"dedupe_key": " "},
        {"title": "\x00 ‮"},
        {"confidence": 1.2},
        {"confidence": True},
        {"kind": "matter", "new_matter_title": "新事项"},  # matter 类不该带所属事项
        {"source_resource": {"provider": "mailagent", "kind": "email", "external_key": "abc"}},
    ],
)
def test_create_rejects_invalid_arguments(env, overrides):
    service, _, _, matter = env
    with pytest.raises(MatterError) as exc:
        _task(service, matter, **overrides)
    assert exc.value.code == "E_INVALID_ARG"


def test_task_suggestion_drops_a_stray_new_matter_title(env):
    """任务建议落在已有事项下：模型多给的 new_matter_title 不存，牌面不会出「新事项：」一行。"""
    service, path, _, matter = env
    created = _task(service, matter, new_matter_title="不该出现的新事项")["suggestion"]
    assert created["new_matter_title"] is None
    with sqlite3.connect(path) as conn:
        stored = conn.execute(
            "SELECT new_matter_title FROM matter_suggestion WHERE id=?", (created["id"],)
        ).fetchone()[0]
    assert stored is None


def test_matter_kind_requires_a_new_matter_title(env):
    service, _, _, matter = env
    with pytest.raises(MatterError) as exc:
        _task(service, matter, kind="matter", matter_public_id=None, new_matter_title=" ")
    assert exc.value.code == "E_INVALID_ARG"


# ── 2. 稍后 / 不需要 ────────────────────────────────────────────────────────


def test_later_moves_pending_and_later_to_later(env):
    service, _, _, matter = env
    created = _task(service, matter)["suggestion"]
    with patch("src.matters.suggestions.safe_publish") as publish:
        result = service.later_suggestion(
            created["id"], later_until_ms=NOW + DAY_MS, actor=USER
        )
    assert (result["suggestion"]["state"], result["suggestion"]["later_until"]) == (
        "later", NOW + DAY_MS,
    )
    assert result["suggestion"]["resolved_at"] is None
    assert _published(publish) == [{"scope": "suggestions"}]
    again = service.later_suggestion(created["id"], later_until_ms=NOW + 2 * DAY_MS, actor=USER)
    assert again["suggestion"]["later_until"] == NOW + 2 * DAY_MS


@pytest.mark.parametrize("later_until", [NOW, NOW - 1, 1_800_000_000, "tomorrow"])
def test_later_requires_a_future_epoch_ms(env, later_until):
    service, _, _, matter = env
    created = _task(service, matter)["suggestion"]
    with pytest.raises(MatterError) as exc:
        service.later_suggestion(created["id"], later_until_ms=later_until, actor=USER)
    assert exc.value.code == "E_INVALID_ARG"


def test_decline_records_corrections_on_the_linked_intakes(env):
    service, path, clock, matter = env
    first, other = _intake(path, 1), _intake(path, 2)
    created = _task(service, matter, intake_ids=[first])["suggestion"]
    clock.now = NOW + 5
    result = service.decline_suggestion(created["id"], actor=USER)
    assert (result["suggestion"]["state"], result["suggestion"]["resolved_at"]) == (
        "declined", NOW + 5,
    )
    row = _intake_row(path, first)
    assert (row["corrected_to"], row["corrected_at"]) == ("declined", NOW + 5)
    assert _intake_row(path, other)["corrected_to"] is None


@pytest.mark.parametrize("terminal", ["declined", "started", "expired"])
def test_exits_on_a_closed_suggestion_are_409(env, terminal):
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    if terminal == "declined":
        service.decline_suggestion(created["id"], actor=USER)
    elif terminal == "started":
        service.start_suggestion(created["id"], owner="me", actor=USER)
    else:
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE matter_suggestion SET state='expired', resolved_at=1")
    calls = [
        lambda: service.later_suggestion(created["id"], later_until_ms=NOW + DAY_MS, actor=USER),
        lambda: service.decline_suggestion(created["id"], actor=USER),
    ]
    if terminal != "started":
        calls.append(lambda: service.start_suggestion(created["id"], owner="me", actor=USER))
    for call in calls:
        with pytest.raises(MatterError) as exc:
            call()
        assert exc.value.code == "E_INVALID_STATE"


def test_exits_on_a_missing_suggestion_are_404(env):
    service, _, _, _ = env
    for call in (
        lambda: service.start_suggestion(404, owner="me", actor=USER),
        lambda: service.later_suggestion(404, later_until_ms=NOW + DAY_MS, actor=USER),
        lambda: service.decline_suggestion(404, actor=USER),
    ):
        with pytest.raises(MatterError) as exc:
            call()
        assert exc.value.code == "E_NOT_FOUND"


# ── 3. 开始 ─────────────────────────────────────────────────────────────────


def _items(service, matter) -> list[dict]:
    return service.list_items(matter["public_id"])


def test_start_me_creates_an_action_item_without_dispatch(env):
    service, path, _, matter = env
    created = _task(service, matter, title="回" * 120)["suggestion"]
    with patch("src.matters.suggestions.safe_publish") as publish:
        result = service.start_suggestion(created["id"], owner="me", actor=USER)

    [item] = _items(service, matter)
    assert item["kind"] == "action"
    assert item["title"] == "回" * 80
    assert (item["owner_kind"], item["found_by"]) == ("user", "triage")
    assert item["description"] is None
    resource = service.repository.get_resource(service.repository.connect(), item["source_resource_id"])
    assert (resource["provider"], resource["external_key"]) == ("mailagent", "email:101")
    # 只建资料身份，不把它关联到事项上。
    assert _count(path, "SELECT COUNT(*) FROM matter_resource") == 0
    assert result["dispatch"] is None and result["dispatch_error_code"] is None
    suggestion = result["suggestion"]
    assert suggestion["state"] == "started"
    assert (suggestion["started_owner"], suggestion["started_item_id"]) == ("me", item["id"])
    assert suggestion["started_matter_id"] == matter["id"]
    assert suggestion["resolved_at"] == NOW
    assert result["item"]["id"] == item["id"] and result["matter"]["id"] == matter["id"]
    assert _published(publish) == [{"scope": "suggestions"}]
    events = [
        (event["kind"], event["source"])
        for event in service.timeline(matter["public_id"], cursor=None, limit=20)["items"]
    ]
    assert ("item_created", "assistant_suggestion") in events


def test_start_agent_from_triage_runs_autonomously_in_proactive_mode(env):
    service, _, _, matter = env
    triage = _task(service, matter)["suggestion"]

    started = service.start_suggestion(triage["id"], owner="agent", actor=USER)

    assert started["dispatch"]["exec_profile"] == "autonomous"
    # 行动项上不写档位：那一列只放用户自己选过的。
    assert started["item"]["exec_profile"] is None


def test_start_agent_from_triage_pins_propose_only_in_careful_mode(env, monkeypatch):
    """出厂档改成别的也不影响：谨慎档下从分诊建议交给助手的第一次派发恒为只提议档。"""
    service, path, _, matter = env
    save_proactive_settings(path, {"autonomy": "careful"})
    monkeypatch.setattr(
        "src.matters.service_dispatch.MATTER_ITEM_DISPATCH_DEFAULT_PROFILE",
        MatterItemExecProfile.AUTONOMOUS,
    )
    triage = _task(service, matter)["suggestion"]
    quick = _task(
        service, matter, found_by="quick_add", source_kind="quick_add",
        dedupe_key="quick_add:k:0", source_resource=None,
    )["suggestion"]

    from_triage = service.start_suggestion(triage["id"], owner="agent", actor=USER)
    from_quick = service.start_suggestion(quick["id"], owner="agent", actor=USER)

    assert from_triage["item"]["owner_kind"] == "agent"
    assert from_triage["dispatch"]["exec_profile"] == "propose_only"
    assert from_triage["dispatch"]["state"] == "queued"
    assert from_triage["suggestion"]["started_dispatch_id"] == from_triage["dispatch"]["id"]
    # 快速添加的建议是用户自己写的，按行动项自己的档位（这里是改过的出厂档）。
    assert from_quick["dispatch"]["exec_profile"] == "autonomous"


def test_start_twice_returns_the_same_result(env):
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    first = service.start_suggestion(created["id"], owner="agent", actor=USER)
    with patch("src.matters.suggestions.safe_publish") as publish:
        second = service.start_suggestion(created["id"], owner="me", actor=USER)
    assert second["item"]["id"] == first["item"]["id"]
    assert second["dispatch"]["id"] == first["dispatch"]["id"]
    assert second["suggestion"]["started_owner"] == "agent"
    assert len(_items(service, matter)) == 1
    assert _count(path, "SELECT COUNT(*) FROM matter_item_dispatch") == 1
    assert _count(path, "SELECT COUNT(*) FROM async_jobs") == 1
    assert _published(publish) == []


def test_start_resumes_after_a_failure_between_steps(env, monkeypatch):
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    original = MatterSuggestionService.dispatch_item

    def boom(self, *args, **kwargs):
        raise RuntimeError("process killed")

    monkeypatch.setattr(MatterSuggestionService, "dispatch_item", boom)
    with pytest.raises(RuntimeError):
        service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert len(_items(service, matter)) == 1
    pending = service.repository.get_suggestion(service.repository.connect(), created["id"])
    assert pending["state"] == "pending"

    monkeypatch.setattr(MatterSuggestionService, "dispatch_item", original)
    result = service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert len(_items(service, matter)) == 1
    assert result["item"]["id"] == _items(service, matter)[0]["id"]
    assert _count(path, "SELECT COUNT(*) FROM matter_item_dispatch") == 1
    assert result["suggestion"]["state"] == "started"


def test_start_resumes_after_the_dispatch_but_before_recording_started(env, monkeypatch):
    """派发已经落库、建议还没记成 started 时中断：重试拿回同一次派发，不再派第二次。"""
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    original = MatterSuggestionService._start_result

    def boom(self, *args, **kwargs):
        raise RuntimeError("process killed")

    monkeypatch.setattr(MatterSuggestionService, "_start_result", boom)
    with pytest.raises(RuntimeError):
        service.start_suggestion(created["id"], owner="agent", actor=USER)
    [first_dispatch] = service.repository.list_dispatches(
        service.repository.connect(), matter_id=matter["id"]
    )
    pending = service.repository.get_suggestion(service.repository.connect(), created["id"])
    assert pending["state"] == "pending"

    monkeypatch.setattr(MatterSuggestionService, "_start_result", original)
    result = service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert result["dispatch"]["id"] == first_dispatch["id"]
    assert result["dispatch_error_code"] is None
    assert result["suggestion"]["started_dispatch_id"] == first_dispatch["id"]
    assert _count(path, "SELECT COUNT(*) FROM matter_item_dispatch") == 1
    assert _count(path, "SELECT COUNT(*) FROM async_jobs") == 1


def test_start_loses_to_a_decline_that_lands_midway(env, monkeypatch):
    """「开始」做到一半时别处点了「不需要」：最后一步的条件更新撞上，报 409，不改回 started。"""
    service, _, _, matter = env
    created = _task(service, matter)["suggestion"]
    original = MatterSuggestionService.create_item

    def create_then_decline(self, *args, **kwargs):
        result = original(self, *args, **kwargs)
        service.decline_suggestion(created["id"], actor=USER)
        return result

    monkeypatch.setattr(MatterSuggestionService, "create_item", create_then_decline)
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="me", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    after = service.repository.get_suggestion(service.repository.connect(), created["id"])
    assert (after["state"], after["started_item_id"]) == ("declined", None)
    # 输给「不需要」时，这次建出的行动项一并撤掉，不留在事项里。
    assert _items(service, matter) == []


def test_start_losing_to_a_decline_after_the_dispatch_cancels_it_and_removes_the_item(
    env, monkeypatch
):
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    original = MatterSuggestionService.dispatch_item

    def dispatch_then_decline(self, *args, **kwargs):
        result = original(self, *args, **kwargs)
        service.decline_suggestion(created["id"], actor=USER)
        return result

    monkeypatch.setattr(MatterSuggestionService, "dispatch_item", dispatch_then_decline)
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    assert _items(service, matter) == []
    assert _count(path, "SELECT COUNT(*) FROM matter_item_dispatch WHERE state<>'canceled'") == 0
    # 重试直接 409，不再建第二条。
    with pytest.raises(MatterError):
        service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert _count(path, "SELECT COUNT(*) FROM matter_item") == 1


def test_start_matter_kind_losing_to_a_decline_trashes_the_new_matter(env, monkeypatch):
    service, path, _, matter = env
    created = _task(
        service, matter, kind="matter", matter_public_id=None,
        new_matter_title="年度审计准备", dedupe_key="triage:matter:-:thread:t9",
    )["suggestion"]
    original = MatterSuggestionService.create_item

    def create_then_decline(self, *args, **kwargs):
        result = original(self, *args, **kwargs)
        service.decline_suggestion(created["id"], actor=USER)
        return result

    monkeypatch.setattr(MatterSuggestionService, "create_item", create_then_decline)
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="me", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    assert _count(path, "SELECT COUNT(*) FROM matter WHERE deleted_at IS NULL") == 1
    assert _count(path, "SELECT COUNT(*) FROM matter_item WHERE deleted_at IS NULL") == 0


def test_start_on_an_existing_matter_losing_to_a_decline_keeps_the_matter(env, monkeypatch):
    """建议挂在已有事项上：输掉后只删这次的行动项，事项哪怕已经空了也不进废纸篓。"""
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    original = MatterSuggestionService.create_item

    def create_then_decline(self, *args, **kwargs):
        result = original(self, *args, **kwargs)
        service.decline_suggestion(created["id"], actor=USER)
        return result

    monkeypatch.setattr(MatterSuggestionService, "create_item", create_then_decline)
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="me", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    assert _items(service, matter) == []
    assert _count(
        path, "SELECT COUNT(*) FROM matter WHERE id=? AND deleted_at IS NULL", (matter["id"],)
    ) == 1


def test_start_matter_kind_losing_to_a_decline_keeps_a_new_matter_that_has_other_items(
    env, monkeypatch
):
    """新事项里已经有别的行动项时，只删这次的行动项，新事项和别的行动项都留着。"""
    service, path, _, matter = env
    created = _task(
        service, matter, kind="matter", matter_public_id=None,
        new_matter_title="年度审计准备", dedupe_key="triage:matter:-:thread:t9",
    )["suggestion"]
    original = MatterSuggestionService.create_item

    def create_add_other_then_decline(self, public_id, *args, **kwargs):
        result = original(self, public_id, *args, **kwargs)
        original(
            self, public_id, {"kind": "action", "title": "另一件手加的事"},
            expected_version=result["matter"]["version"], idempotency_key="other-item",
            source="desktop_ui",
        )
        service.decline_suggestion(created["id"], actor=USER)
        return result

    monkeypatch.setattr(MatterSuggestionService, "create_item", create_add_other_then_decline)
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="me", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    assert _count(path, "SELECT COUNT(*) FROM matter WHERE deleted_at IS NULL") == 2
    titles = [
        row[0]
        for row in sqlite3.connect(path).execute(
            "SELECT title FROM matter_item WHERE deleted_at IS NULL"
        )
    ]
    assert titles == ["另一件手加的事"]


def test_start_losing_to_a_decline_after_a_proposal_leaves_the_dispatch_and_removes_the_item(
    env, monkeypatch
):
    """派发已经交出提案（不在可取消的状态）：不取消、不报别的错，行动项照删。"""
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    original = MatterSuggestionService.dispatch_item

    def dispatch_propose_then_decline(self, *args, **kwargs):
        result = original(self, *args, **kwargs)
        with sqlite3.connect(path) as conn:
            conn.execute(
                "UPDATE matter_item_dispatch SET state='proposed' WHERE id=?",
                (result["dispatch"]["id"],),
            )
        service.decline_suggestion(created["id"], actor=USER)
        return result

    monkeypatch.setattr(MatterSuggestionService, "dispatch_item", dispatch_propose_then_decline)
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    assert _items(service, matter) == []
    assert _count(path, "SELECT COUNT(*) FROM matter_item_dispatch WHERE state='proposed'") == 1


def test_concurrent_starts_create_one_item_and_one_dispatch(env):
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]
    results: list[dict] = []
    errors: list[BaseException] = []

    def run():
        try:
            results.append(service.start_suggestion(created["id"], owner="agent", actor=USER))
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    assert {result["item"]["id"] for result in results} == {_items(service, matter)[0]["id"]}
    assert len(_items(service, matter)) == 1
    assert _count(path, "SELECT COUNT(*) FROM matter_item_dispatch") == 1


def test_start_records_started_when_the_dispatch_fails_to_enqueue(env):
    service, path, _, matter = env
    created = _task(service, matter)["suggestion"]

    class BrokenJobs:
        def enqueue(self, **kwargs):
            raise RuntimeError("queue unavailable")

    service.job_repo = BrokenJobs()
    result = service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert result["suggestion"]["state"] == "started"
    assert result["dispatch"]["state"] == "failed"
    assert result["dispatch_error_code"] == "E_ENQUEUE_FAILED"
    assert result["suggestion"]["started_dispatch_id"] == result["dispatch"]["id"]
    replay = service.start_suggestion(created["id"], owner="agent", actor=USER)
    assert replay["dispatch_error_code"] == "E_ENQUEUE_FAILED"


def test_start_matter_kind_creates_one_new_active_matter(env):
    service, path, _, matter = env
    created = _task(
        service, matter, kind="matter", matter_public_id=None,
        new_matter_title="年度审计准备", dedupe_key="triage:matter:-:thread:t9",
    )["suggestion"]
    before = _count(path, "SELECT COUNT(*) FROM matter")
    result = service.start_suggestion(created["id"], owner="me", actor=USER)
    again = service.start_suggestion(created["id"], owner="me", actor=USER)

    assert _count(path, "SELECT COUNT(*) FROM matter") == before + 1
    new_matter = result["matter"]
    assert new_matter["id"] != matter["id"]
    assert (new_matter["title"], new_matter["status"]) == ("年度审计准备", "active")
    assert result["item"]["matter_id"] == new_matter["id"]
    assert result["suggestion"]["started_matter_id"] == new_matter["id"]
    assert result["suggestion"]["started_matter_public_id"] == new_matter["public_id"]
    assert again["matter"]["id"] == new_matter["id"]
    assert _items(service, matter) == []


def test_start_on_a_closed_matter_is_409_and_creates_nothing(env):
    service, _, _, matter = env
    created = _task(service, matter)["suggestion"]
    service.patch_matter(
        matter["public_id"], {"status": "done"}, expected_version=matter["version"],
        idempotency_key="done", source="desktop_ui",
    )
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="me", actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    assert _items(service, matter) == []


def test_start_rejects_an_unknown_owner(env):
    service, _, _, matter = env
    created = _task(service, matter)["suggestion"]
    with pytest.raises(MatterError) as exc:
        service.start_suggestion(created["id"], owner="user", actor=USER)
    assert exc.value.code == "E_INVALID_ARG"


def test_suggestion_writes_never_reach_send_or_teams_paths():
    """建议的代码路径里没有发送、审批、Teams 写接口（契约 12「越权写入」）。"""
    source = (ROOT / "src/matters/suggestions.py").read_text()
    for needle in ("send_guard", "approval", "teams_send", "send_message", "mail_write", "httpx"):
        assert needle not in source


# ── 4. 分诊「归入」与纠正 ───────────────────────────────────────────────────


def _links(path) -> list[dict]:
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(row) for row in conn.execute("SELECT * FROM matter_resource ORDER BY id")]


def test_propose_intake_resource_links_an_unconfirmed_agent_suggestion(env):
    service, path, _, matter = env
    intake_id = _intake(path, 101)
    before = service.get_matter(matter["public_id"])["matter"]["version"]
    with patch("src.matters.service.safe_publish") as publish:
        result = service.propose_intake_resource(matter["public_id"], _intake_row(path, intake_id))
    assert result["status"] == "proposed"
    [link] = _links(path)
    assert (link["confirmed_at"], link["added_by_kind"]) == (None, "agent")
    provenance = json.loads(link["provenance_json"])
    assert provenance["reason"] == "triage"
    assert provenance["intake_id"] == intake_id
    assert provenance["evidence"] == ["thread:thread:t1"]
    assert service.get_matter(matter["public_id"])["matter"]["version"] == before + 1
    [event] = [
        e for e in service.timeline(matter["public_id"], cursor=None, limit=20)["items"]
        if e["kind"] == "resource_linked"
    ]
    assert event["source"] == "assistant_triage"
    assert event["payload"]["suggested"] is True
    assert [c.kwargs["data"] for c in publish.call_args_list] == [
        {"public_id": matter["public_id"]}
    ]
    again = service.propose_intake_resource(matter["public_id"], _intake_row(path, intake_id))
    assert again["status"] == "already_linked"


def test_propose_intake_resource_for_teams_uses_the_message_anchor(env):
    service, path, _, matter = env
    intake_id = _intake(path, 1700000000001, source_kind="teams", thread_key=None)
    result = service.propose_intake_resource(matter["public_id"], _intake_row(path, intake_id))
    assert result["status"] == "proposed"
    resource = service.repository.get_resource(service.repository.connect(), result["resource_id"])
    assert (resource["provider"], resource["kind"], resource["external_key"]) == (
        "msteams", "doc", "msg:19:chat@thread.v2/1700000000001",
    )
    provenance = json.loads(_links(path)[0]["provenance_json"])
    assert provenance["evidence"] == [
        "intake:teams:acct|19:chat@thread.v2|1700000000001"
    ]


def test_propose_intake_resource_respects_the_backlog_cap(env):
    service, path, _, matter = env
    for ref in range(1, 11):
        assert service.propose_intake_resource(
            matter["public_id"], _intake_row(path, _intake(path, ref))
        )["status"] == "proposed"
    capped = service.propose_intake_resource(
        matter["public_id"], _intake_row(path, _intake(path, 11))
    )
    assert capped == {"status": "backlog_capped"}
    assert len(_links(path)) == 10


def test_reject_records_attach_rejected_and_rejection_memory_holds(env):
    service, path, clock, matter = env
    intake_id = _intake(path, 101)
    proposed = service.propose_intake_resource(matter["public_id"], _intake_row(path, intake_id))
    clock.now = NOW + 7
    service.reject_resource_suggestion(
        matter["public_id"], proposed["resource_id"],
        expected_version=service.get_matter(matter["public_id"])["matter"]["version"],
        idempotency_key="reject", source="desktop_ui",
    )
    row = _intake_row(path, intake_id)
    assert (row["corrected_to"], row["corrected_at"]) == ("attach_rejected", NOW + 7)

    retry = service.propose_intake_resource(
        matter["public_id"], _intake_row(path, _intake(path, 102, thread_key="thread:t1"))
    )
    # 另一封邮件是另一份资料，不受拒绝记忆影响；同一封同一证据再来就被挡住。
    assert retry["status"] == "proposed"
    again = service.propose_intake_resource(matter["public_id"], _intake_row(path, intake_id))
    assert again == {"status": "rejected_same_evidence"}


def test_bulk_reject_records_attach_rejected_only_for_triage_links(env):
    service, path, _, matter = env
    intake_id = _intake(path, 101)
    triage = service.propose_intake_resource(matter["public_id"], _intake_row(path, intake_id))
    calendar = service.propose_calendar_event_resource(
        matter["public_id"], ical_uid="uid-1@example.test", title="周会", recurrence_id=None,
        occurrence_start_ms=None, occurrence_end_ms=None, matched_emails=["amy@example.test"],
    )
    service.bulk_resolve_resource_suggestions(
        matter["public_id"], [triage["resource_id"], calendar["resource_id"]], "reject",
        expected_version=service.get_matter(matter["public_id"])["matter"]["version"],
        idempotency_key="bulk", source="desktop_ui",
    )
    assert _intake_row(path, intake_id)["corrected_to"] == "attach_rejected"
    assert _count(path, "SELECT COUNT(*) FROM matter_intake WHERE corrected_to IS NOT NULL") == 1


def test_propose_intake_resource_on_a_closed_matter_links_nothing(env):
    service, path, _, matter = env
    service.patch_matter(
        matter["public_id"], {"status": "canceled"}, expected_version=matter["version"],
        idempotency_key="cancel", source="desktop_ui",
    )
    result = service.propose_intake_resource(matter["public_id"], _intake_row(path, _intake(path, 1)))
    assert result == {"status": "matter_closed"}
    assert _links(path) == []


# ── 5. 每日清理 ─────────────────────────────────────────────────────────────


def test_daily_cleanup_expires_and_purges_both_tables(env):
    service, path, clock, matter = env
    stale_pending = _task(service, matter, dedupe_key="a")["suggestion"]
    clock.now = NOW + 10 * DAY_MS
    stale_later = _task(service, matter, dedupe_key="b")["suggestion"]
    service.later_suggestion(stale_later["id"], later_until_ms=NOW + 11 * DAY_MS, actor=USER)
    clock.now = NOW + 20 * DAY_MS
    fresh = _task(service, matter, dedupe_key="c")["suggestion"]
    old_declined = _task(service, matter, dedupe_key="d")["suggestion"]
    service.decline_suggestion(old_declined["id"], actor=USER)

    fresh_intake = _intake(path, 1)
    old_queued = _intake(path, 2)
    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE matter_intake SET updated_at=? WHERE id=?",
            (NOW + 25 * DAY_MS - 60 * 60 * 1000, fresh_intake),
        )
        conn.execute(
            "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, occurred_at, state, "
            "verdict, verdict_by, created_at, updated_at, decided_at) "
            "VALUES ('email','9','email:9',1,'done','ignore','rule',1,1,?)",
            (NOW + 25 * DAY_MS - INTAKE_RETENTION_MS - 1,),
        )
        conn.execute(
            "UPDATE matter_suggestion SET resolved_at=? WHERE id=?",
            (NOW + 25 * DAY_MS - SUGGESTION_RETENTION_MS - 1, old_declined["id"]),
        )

    clock.now = NOW + 25 * DAY_MS + 1
    with patch("src.matters.suggestions.safe_publish") as publish:
        counts = service.daily_cleanup()

    assert counts == {
        "intake_expired": 1,
        "intake_deleted": 1,
        "suggestions_expired": 2,
        "suggestions_deleted": 1,
    }
    conn = service.repository.connect()
    states = {
        sid: service.repository.get_suggestion(conn, sid)
        for sid in (stale_pending["id"], stale_later["id"], fresh["id"], old_declined["id"])
    }
    assert states[stale_pending["id"]]["state"] == "expired"
    assert states[stale_pending["id"]]["resolved_at"] == NOW + 25 * DAY_MS + 1
    assert states[stale_later["id"]]["state"] == "expired"
    assert states[fresh["id"]]["state"] == "pending"
    assert states[old_declined["id"]] is None
    assert _intake_row(path, old_queued)["state"] == "expired"
    assert _intake_row(path, fresh_intake)["state"] == "queued"
    assert _published(publish) == [{"scope": "suggestions"}]


# ── 6. found_by 只在服务层可写 ─────────────────────────────────────────────


def test_create_item_validates_found_by(env):
    service, _, _, matter = env
    with pytest.raises(MatterError) as exc:
        service.create_item(
            matter["public_id"], {"kind": "action", "title": "x", "found_by": "manual"},
            expected_version=matter["version"], idempotency_key="bad", source="desktop_ui",
        )
    assert exc.value.code == "E_INVALID_ARG"
    item = service.create_item(
        matter["public_id"], {"kind": "action", "title": "x", "found_by": "quick_add"},
        expected_version=matter["version"], idempotency_key="ok", source="desktop_ui",
    )["item"]
    assert item["found_by"] == "quick_add"
    # 普通更新不动来源。
    updated = service.update_item(
        matter["public_id"], item["id"], {"title": "y"},
        expected_version=service.get_matter(matter["public_id"])["matter"]["version"],
        idempotency_key="upd", source="desktop_ui",
    )["item"]
    assert updated["found_by"] == "quick_add"


def test_found_by_is_not_open_on_rest_mcp_or_gateway_write_models():
    from pydantic import ValidationError

    from src.api.schemas.matters import MatterItemCreateRequest, MatterItemPatchRequest

    mutation = {"idempotency_key": "k", "source": "desktop_ui"}
    for model, body in (
        (MatterItemCreateRequest, {"kind": "action", "title": "x"}),
        (MatterItemPatchRequest, {}),
    ):
        assert "found_by" not in model.model_fields
        with pytest.raises(ValidationError):
            model.model_validate({**body, "found_by": "triage", "mutation": mutation})
    for rel in (
        "src/skills/builtin/matter_write.py",
        "frontend/src/ai-gateway/tools/schema_parts/matters.ts",
    ):
        assert "found_by" not in (ROOT / rel).read_text()
