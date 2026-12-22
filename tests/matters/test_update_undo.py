"""撤销助手自动写进任务的结果（`undo_auto_accepted`）。

钉的是用户看得到的承诺：没动过的完整改回去，动过的一处都不碰，撤不完整的整个不撤。
"""

from __future__ import annotations

import itertools
import json
import sqlite3
import time
from types import SimpleNamespace

import pytest

from src.mail.sync_store import SyncStore
from src.matters.item_move import move_items
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import MatterError
from src.matters.task_list import list_tasks
from src.matters.update_undo import undoable_updates
from src.sync.async_jobs import AsyncJobRepository

LONG_OLD = "旧说明" * 100
LONG_NEW = "新说明" * 100
NOTION_KEY = "page:2f1a4c9e-0000-4b1e-9a55-abcdefabcdef"
_keys = itertools.count()


def _mutation() -> dict[str, str]:
    return {"idempotency_key": f"k{next(_keys)}", "source": "desktop_ui"}


class Env:
    def __init__(self, path, monkeypatch):
        SyncStore(str(path))
        store = SimpleNamespace(
            list_connectors=lambda: [
                SimpleNamespace(connector_id="notion", status="connected", enabled=True)
            ]
        )
        monkeypatch.setattr("src.agent_config.store.get_agent_config_store", lambda: store)
        # 每次取时间都往前走，「采纳之后又动过」才分得开。
        ticks = itertools.count(int(time.time() * 1000), 1000)
        self.path = path
        self.service = MatterRunService(
            MatterRepository(path),
            clock_ms=lambda: next(ticks),
            settings=SimpleNamespace(mcp_connectors_enabled=True),
        )
        self.jobs = AsyncJobRepository(str(path))
        matter = self.service.create_matter({"title": "NexPay 二期"}, **_mutation())["matter"]
        self.pid = str(matter["public_id"])
        self.item_id = self.add_item(title="回签补充协议", description=LONG_OLD, priority="p2")

    def version(self, pid=None) -> int:
        return int(self.service.get_matter(pid or self.pid)["matter"]["version"])

    def add_item(self, pid=None, **fields) -> int:
        return int(self.service.create_item(
            pid or self.pid, {"kind": "action", **fields},
            expected_version=self.version(pid), **_mutation(),
        )["item"]["id"])

    def patch(self, item_id, **patch) -> None:
        self.service.update_item(
            self.pid, item_id, patch, expected_version=self.version(), **_mutation()
        )

    def item(self, item_id=None) -> dict:
        with self.service.repository.connect() as conn:
            row = conn.execute(
                "SELECT * FROM matter_item WHERE id=?", (item_id or self.item_id,)
            ).fetchone()
        return dict(row)

    def matter(self) -> dict:
        return self.service.get_matter(self.pid)["matter"]

    def start(self, item_id=None, pid=None, **kwargs) -> int:
        dispatch = self.service.dispatch_item(
            pid or self.pid, item_id or self.item_id, **{**_mutation(), **kwargs}
        )["dispatch"]
        job = self.jobs.claim_next(types=self.jobs.AGENT_JOB_TYPES)
        assert self.service.mark_dispatch_started(
            int(dispatch["id"]), async_job_id=job.job_id
        ) == "started"
        return int(dispatch["id"])

    def deliver(self, changes, *, summary=None, item_id=None, pid=None, accepted=True) -> int:
        item_id = item_id or self.item_id
        numbered = [{"id": f"c{n}", "sources": [], **change} for n, change in enumerate(changes)]
        for change in numbered:
            if change["kind"] == "action" and "target" not in change and "after" in change:
                change["target"] = {"entity": "item", "id": item_id}
        kwargs = {} if accepted else {"profile": "propose_only"}
        dispatch_id = self.start(item_id, pid, **kwargs)
        result = self.service.report_item_dispatch(
            pid or self.pid, dispatch_id,
            {"changes": numbered, **({"summary": summary} if summary else {})},
        )
        assert result["dropped"] == [] and result["accepted"] is accepted
        return int(result["update_id"])

    def undo(self, update_id, *, pid=None, **kwargs) -> dict:
        return self.service.undo_auto_accepted(
            pid or self.pid, update_id, **{**_mutation(), **kwargs}
        )

    def can_undo(self, update_id) -> bool:
        with self.service.repository.connect() as conn:
            return update_id in undoable_updates(conn, [update_id])

    def events(self, kind) -> list[dict]:
        items = self.service.timeline(self.pid, cursor=None, limit=200)["items"]
        return [event for event in items if event["kind"] == kind]

    def sql(self, sql, *params):
        with sqlite3.connect(self.path) as conn:
            return conn.execute(sql, params).fetchall()

    def forget_snapshot(self, update_id) -> None:
        """变成这个功能之前产生的记录。"""
        self.sql(
            "UPDATE matter_event SET payload_json=json_remove(payload_json,'$.undo_snapshot') "
            "WHERE update_id=? AND kind='update_accepted'", update_id,
        )

    def dump(self) -> dict:
        tables = ("matter", "matter_item", "matter_event", "matter_progress",
                  "matter_resource", "matter_update", "matter_item_dispatch")
        return {table: self.sql(f"SELECT * FROM {table} ORDER BY id") for table in tables}


@pytest.fixture
def env(tmp_path, monkeypatch):
    return Env(tmp_path / "undo.db", monkeypatch)


def _patch(**after) -> dict:
    return {"kind": "action", "after": after}


def _resource() -> dict:
    return {
        "kind": "resource", "operation": "add",
        "resource": {"provider": "notion", "kind": "doc", "external_key": NOTION_KEY,
                     "title": "Q3 上线计划", "canonical_url": "https://www.notion.so/x"},
    }


def _progress() -> dict:
    return {"kind": "progress", "progress": {"kind": "progress", "title": "对方已回签"}}


def _new_item(title="寄出原件") -> dict:
    return {"kind": "action", "target": None, "text": title}


def _none() -> dict:
    return {"fields": [], "item_ids": [], "progress_ids": [], "resource_ids": []}


def test_undo_puts_every_field_back_in_full(env):
    before = env.item()
    env.service.patch_matter(
        env.pid, {"current_summary": "等对方回签"}, expected_version=env.version(), **_mutation()
    )
    summary_before = {k: v for k, v in env.matter().items()
                      if k.startswith(("current_summary", "summary_", "latest_accepted"))}
    done_at = env.service.clock_ms()
    update_id = env.deliver(
        [_patch(title="已回签", description=LONG_NEW, priority="p0", due_at=done_at,
                status="done", completed_at=done_at)],
        summary="对方已经回签。",
    )
    assert env.item()["status"] == "done" and env.can_undo(update_id)
    assert env.matter()["current_summary"] == "对方已经回签。"
    version = env.version()

    result = env.undo(update_id, expected_version=version)

    fields = ("title", "description", "priority", "due_at", "status", "completed_at")
    assert {f: env.item()[f] for f in fields} == {f: before[f] for f in fields}
    assert env.item()["description"] == LONG_OLD
    after = env.matter()
    assert {k: after[k] for k in summary_before} == summary_before
    assert after["version"] == version + 1 == result["version"]
    assert sorted(result["restored"]["fields"]) == sorted([*fields, "current_summary"])
    assert result["kept"] == _none()
    assert result["item"]["title"] == "回签补充协议"
    (event,) = env.events("update_undone")
    assert event["item_id"] == env.item_id and event["update_id"] == update_id
    assert event["payload"]["via_update_id"] == update_id
    assert event["reverses_event_id"] == env.events("update_accepted")[0]["id"]
    assert not env.can_undo(update_id)
    # 派发记录和提案不动。
    assert result["update"]["review_status"] == "accepted"
    assert env.sql("SELECT state FROM matter_item_dispatch") == [("done",)]


def test_completed_at_comes_back_even_when_the_assistant_did_not_write_it(env):
    update_id = env.deliver([_patch(status="done")])
    env.patch(env.item_id, completed_at=env.service.clock_ms())

    result = env.undo(update_id)

    assert (env.item()["status"], env.item()["completed_at"]) == ("open", None)
    assert result["kept"] == _none()


def test_fields_changed_by_the_user_afterwards_are_kept(env):
    update_id = env.deliver([_patch(title="助手的标题", description=LONG_NEW, priority="p0")],
                            summary="助手的近况")
    env.patch(env.item_id, title="我的标题")
    env.service.patch_matter(
        env.pid, {"current_summary": "我写的近况"}, expected_version=env.version(), **_mutation()
    )

    result = env.undo(update_id)

    assert (env.item()["title"], env.item()["description"]) == ("我的标题", LONG_OLD)
    assert env.matter()["current_summary"] == "我写的近况"
    assert sorted(result["restored"]["fields"]) == ["description", "priority"]
    assert sorted(result["kept"]["fields"]) == ["current_summary", "title"]


def test_same_long_prefix_still_counts_as_changed(env):
    """只有 120 字之后不同也是用户改过：不能拿截断的值比。"""
    update_id = env.deliver([_patch(description=LONG_NEW)])
    env.patch(env.item_id, description=LONG_NEW + "，再补一句")

    assert env.undo(update_id)["kept"]["fields"] == ["description"]
    assert env.item()["description"].endswith("再补一句")


def _created_items(env) -> list[int]:
    return [event["item_id"] for event in env.events("item_created")
            if event["payload"].get("via_update_id")]


def test_untouched_subtasks_go_and_touched_ones_stay(env):
    update_id = env.deliver([_new_item(f"子任务{n}") for n in range(4)])
    plain, renamed, dispatched, linked = sorted(_created_items(env))
    env.patch(renamed, title="我改过")
    env.start(dispatched)
    from src.matters.item_deps import add_item_dep

    add_item_dep(env.service, env.pid, linked, env.item_id, expected_version=env.version(),
                 **_mutation())

    result = env.undo(update_id)

    assert result["restored"]["item_ids"] == [plain]
    assert sorted(result["kept"]["item_ids"]) == [renamed, dispatched, linked]
    assert env.item(plain)["deleted_at"] is not None
    assert all(env.item(i)["deleted_at"] is None for i in (renamed, dispatched, linked))


def test_a_subtask_the_user_already_deleted_is_neither_removed_nor_kept(env):
    update_id = env.deliver([_new_item()])
    (created,) = _created_items(env)
    env.service.delete_item(
        env.pid, created, expected_version=env.version(), **_mutation()
    )
    result = env.undo(update_id)
    assert result["restored"] == result["kept"] == _none()


@pytest.mark.parametrize("edited", [False, True])
def test_progress_goes_unless_the_user_edited_it(env, edited):
    update_id = env.deliver([_progress()])
    (entry,) = env.service.list_progress(env.pid)
    if edited:
        env.service.update_progress(
            env.pid, entry["id"], {"title": "我改过"}, expected_version=env.version(), **_mutation()
        )

    result = env.undo(update_id)

    assert len(env.service.list_progress(env.pid)) == int(edited)
    assert (result["kept"] if edited else result["restored"])["progress_ids"] == [entry["id"]]


def _link_state(env) -> tuple:
    return env.sql("SELECT deleted_at IS NULL, confirmed_at FROM matter_resource")[0]


def test_a_newly_linked_resource_is_unlinked(env):
    update_id = env.deliver([_resource()])
    assert _link_state(env)[0] == 1

    result = env.undo(update_id)

    assert _link_state(env)[0] == 0
    assert len(result["restored"]["resource_ids"]) == 1


def _link(env, **extra) -> int:
    spec = {**_resource()["resource"], **extra}
    return int(env.service.add_resource(
        env.pid, spec, expected_version=env.version(), **_mutation()
    )["resources"][0]["resource"]["id"])


def test_a_resource_linked_before_stays_linked(env):
    _link(env)
    update_id = env.deliver([_resource()])
    linked = _link_state(env)

    result = env.undo(update_id)

    assert _link_state(env) == linked and linked[0] == 1
    assert result["restored"] == result["kept"] == _none()


def test_a_revived_resource_is_unlinked_again(env):
    resource_id = _link(env)
    env.service.unlink_resource(
        env.pid, resource_id, expected_version=env.version(), **_mutation()
    )
    update_id = env.deliver([_resource()])
    assert _link_state(env)[0] == 1

    assert env.undo(update_id)["restored"]["resource_ids"] == [resource_id]
    assert _link_state(env)[0] == 0


def test_a_resource_the_user_touched_stays(env):
    update_id = env.deliver([_resource()])
    resource_id = env.sql("SELECT resource_id FROM matter_resource")[0][0]
    env.service.patch_resource(
        env.pid, resource_id, {"pinned": True}, expected_version=env.version(), **_mutation()
    )
    assert env.undo(update_id)["kept"]["resource_ids"] == [resource_id]
    assert _link_state(env)[0] == 1


def test_repeating_the_undo_returns_the_same_result_and_writes_nothing(env):
    update_id = env.deliver([_patch(status="done"), _new_item()], summary="好了")
    first = env.undo(update_id)
    env.patch(env.item_id, status="done")
    before = env.dump()

    # 版本号已经旧了也一样：第二次什么都不写，没有可冲突的。
    second = env.undo(update_id, expected_version=1)

    assert env.dump() == before
    for key in ("event_ids", "restored", "kept"):
        assert second[key] == first[key]


def test_an_idempotency_key_used_elsewhere_is_refused(env):
    update_id = env.deliver([_patch(status="done")])
    env.service.create_item(
        env.pid, {"kind": "action", "title": "别的"}, expected_version=env.version(),
        idempotency_key="taken", source="desktop_ui",
    )
    with pytest.raises(MatterError) as err:
        env.undo(update_id, idempotency_key="taken")
    assert err.value.code == "E_IDEMPOTENCY_CONFLICT"


def _refused(env, update_id, **kwargs) -> None:
    before = env.dump()
    assert not env.can_undo(update_id)
    with pytest.raises(MatterError) as err:
        env.undo(update_id, **kwargs)
    assert err.value.code == "E_INVALID_STATE"
    assert env.dump() == before


def test_a_result_the_user_accepted_cannot_be_undone(env):
    update_id = env.deliver([_patch(status="done")], accepted=False)
    _refused(env, update_id)
    env.service.accept_update(
        env.pid, update_id, expected_version=env.version(), **_mutation()
    )
    _refused(env, update_id)
    assert "undo_snapshot" not in str(env.sql("SELECT payload_json FROM matter_event"))


def test_old_records_are_undone_only_when_the_events_hold_everything(env):
    """说明原来是空的、写进去一大段：前像完整，能撤。"""
    env.patch(env.item_id, description=None)
    update_id = env.deliver([_patch(description=LONG_NEW, status="done")])
    env.forget_snapshot(update_id)
    assert env.can_undo(update_id)

    result = env.undo(update_id)

    assert (env.item()["description"], env.item()["status"]) == (None, "open")
    assert sorted(result["restored"]["fields"]) == ["description", "status"]


def test_an_old_record_that_wrote_a_field_twice_goes_back_to_the_first_value(env):
    update_id = env.deliver([_patch(title="第一版"), _patch(title="第二版")])
    env.forget_snapshot(update_id)
    env.undo(update_id)
    assert env.item()["title"] == "回签补充协议"


@pytest.mark.parametrize("delivery", [
    {"changes": [_patch(description=LONG_NEW), _new_item()]},
    {"changes": [_patch(status="done")], "summary": "好了"},
], ids=["long-text", "matter-summary"])
def test_old_records_missing_a_previous_value_are_refused_whole(env, delivery):
    update_id = env.deliver(**delivery)
    env.forget_snapshot(update_id)
    _refused(env, update_id)


def test_the_item_can_be_dispatched_again_after_an_undo(env):
    first = env.deliver([_patch(status="done")])
    env.undo(first)

    second = env.deliver([_patch(status="done", title="第二次")])

    assert env.can_undo(second) and not env.can_undo(first)
    env.undo(second)
    assert (env.item()["status"], env.item()["title"]) == ("open", "回签补充协议")


def test_a_stale_version_conflicts_only_when_the_task_changed(env):
    update_id = env.deliver([_patch(status="done")])
    seen = env.version()
    env.patch(env.item_id, title="我改过")
    with pytest.raises(MatterError) as err:
        env.undo(update_id, expected_version=seen)
    assert err.value.code == "E_VERSION_CONFLICT"
    assert env.item()["status"] == "done" and env.can_undo(update_id)

    seen = env.version()
    env.add_item(title="不相干")
    env.undo(update_id, expected_version=seen)
    assert env.item()["status"] == "open"


def test_a_failure_midway_leaves_nothing_behind(env, monkeypatch):
    update_id = env.deliver(
        [_patch(status="done"), _new_item(), _progress(), _resource()], summary="好了"
    )
    before = env.dump()
    original = env.service._append_event

    def explode(conn, **kwargs):
        if kwargs["kind"] == "update_undone":
            raise RuntimeError("boom")
        return original(conn, **kwargs)

    with monkeypatch.context() as patched:
        patched.setattr(env.service, "_append_event", explode)
        with pytest.raises(RuntimeError):
            env.undo(update_id)
    assert env.dump() == before

    result = env.undo(update_id)
    assert [len(result["restored"][k]) for k in ("item_ids", "progress_ids", "resource_ids")] == [
        1, 1, 1]


def test_a_task_moved_elsewhere_is_refused_until_it_comes_back(env):
    update_id = env.deliver([_patch(status="done"), _new_item()])
    other = env.service.create_matter({"title": "另一件"}, **_mutation())["matter"]["public_id"]
    move_items(env.service, env.pid, [env.item_id], other, expected_version=None, **_mutation())
    _refused(env, update_id, pid=other)

    move_items(env.service, other, [env.item_id], env.pid, expected_version=None, **_mutation())
    env.undo(update_id)
    assert env.item()["status"] == "open"


def test_a_deleted_task_is_refused(env):
    update_id = env.deliver([_patch(status="done")])
    env.service.delete_item(
        env.pid, env.item_id, expected_version=env.version(), **_mutation()
    )
    _refused(env, update_id)


def test_inbox_results_leave_the_matter_itself_alone(env):
    inbox = str(env.service.open_inbox(source="desktop_ui")["matter"]["public_id"])
    item_id = env.add_item(inbox, title="交房租")
    update_id = env.deliver(
        [_patch(status="done")], summary="交了", item_id=item_id, pid=inbox
    )
    result = env.undo(update_id, pid=inbox)
    assert result["restored"]["fields"] == ["status"] and result["kept"] == _none()
    assert env.item(item_id)["status"] == "open"


def test_full_previous_values_never_leave_through_event_reads(env):
    update_id = env.deliver([_patch(description=LONG_NEW)], summary="好了")
    assert LONG_OLD in env.sql(
        "SELECT payload_json FROM matter_event WHERE kind='update_accepted'")[0][0]

    pages = [
        env.service.timeline(env.pid, cursor=None, limit=200),
        env.service.get_matter(env.pid, include=["timeline"]),
        env.service.get_update_detail(env.pid, update_id),
        env.service.context_snapshot(env.pid),
    ]
    text = json.dumps(pages, ensure_ascii=False)
    assert "undo_snapshot" not in text and LONG_OLD not in text


def test_undo_announces_the_matter_changed(env, monkeypatch):
    update_id = env.deliver([_patch(status="done")])
    sent: list[str] = []
    monkeypatch.setattr(env.service, "_flush_changed", lambda ids: sent.extend(ids))
    env.undo(update_id)
    env.undo(update_id)
    assert sent == [env.pid]


def test_many_updates_are_checked_with_one_query(env):
    ids = [env.deliver([_patch(status="done")])]
    env.undo(ids[0])
    ids += [env.deliver([_patch(title="助手的标题")])]
    seen: list[str] = []
    with env.service.repository.connect() as conn:
        conn.set_trace_callback(seen.append)
        assert set(undoable_updates(conn, ids)) == {ids[1]}
        conn.set_trace_callback(None)
    assert sum("matter_update u" in sql for sql in seen) == 1


def _undoable_flags(env, item_id=None) -> tuple:
    """(update_id, 能不能撤销)；事项详情和任务页说的必须一样。"""
    item_id = item_id or env.item_id
    [shown] = env.service.list_dispatches(env.pid, item_id=item_id)
    [task] = [task for task in list_tasks(env.service)["items"] if task["id"] == item_id]
    assert task["latest_dispatch"] == shown
    return shown["update_id"], shown["update_undoable"]


def test_dispatches_say_whether_their_result_can_be_undone(env):
    waiting, running = env.add_item(title="等确认"), env.add_item(title="在跑")
    update_id = env.deliver([{"kind": "action", "after": "done"}])
    waiting_id = env.deliver(
        [{"kind": "action", "after": "done"}], item_id=waiting, accepted=False
    )
    env.start(running)
    assert _undoable_flags(env) == (update_id, True)
    assert _undoable_flags(env, waiting) == (waiting_id, False)
    assert _undoable_flags(env, running) == (None, False)

    env.undo(update_id)
    assert _undoable_flags(env) == (update_id, False)


def test_an_inbox_report_wrote_nothing_and_cannot_be_undone(env):
    inbox = str(env.service.open_inbox(source="desktop_ui")["matter"]["public_id"])
    item_id = env.add_item(inbox, title="查一下航班")
    update_id = env.deliver([], summary="查好了。", item_id=item_id, pid=inbox)
    assert not env.can_undo(update_id)
