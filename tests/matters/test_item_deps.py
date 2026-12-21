"""行动项之间的前置依赖（阶段 3 契约第 9 节、10.4 第 7 条）。

9.1 每条规则一个用例（含间接成环）；派发和继续被挡；归属接口被挡时只改归属；前置完成之后
不自动派发；事件和 `matter.changed`；建议「开始」的首派档位不受影响。全程临时库，数据虚构。
"""

from __future__ import annotations

import sqlite3
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from src.mail.sync_store import SyncStore
from src.matters.events import ITEM_DEP_ADDED, ITEM_DEP_REMOVED
from src.matters.item_deps import (
    MAX_DEPS_PER_ITEM,
    add_item_dep,
    blocked_by,
    list_item_deps,
    remove_item_dep,
)
from src.matters.item_owner import set_item_owner
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import Actor, MatterError
from src.sync.async_jobs import AsyncJobRepository


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    monkeypatch.setattr("src.matters.run_plan.safe_publish", lambda *a, **k: None)
    path = tmp_path / "deps.db"
    SyncStore(str(path))
    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "年会筹备"}, idempotency_key="m", source="desktop_ui")
    return SimpleNamespace(
        path=path,
        service=service,
        pid=str(matter["matter"]["public_id"]),
        jobs=AsyncJobRepository(str(path)),
        seq=iter(range(1, 10_000)),
    )


def _key(env, prefix: str) -> str:
    return f"{prefix}-{next(env.seq)}"


def _version(env, pid=None) -> int:
    return int(env.service.get_matter(pid or env.pid)["matter"]["version"])


def _item(env, title="订场地", pid=None, **data) -> int:
    pid = pid or env.pid
    return int(
        env.service.create_item(
            pid,
            {"kind": "action", "title": title, **data},
            expected_version=_version(env, pid),
            idempotency_key=_key(env, "item"),
            source="desktop_ui",
        )["item"]["id"]
    )


def _add(env, item_id, depends_on, key=None, pid=None):
    return add_item_dep(
        env.service,
        pid or env.pid,
        item_id,
        depends_on,
        expected_version=None,
        idempotency_key=key or _key(env, "dep"),
        source="desktop_ui",
    )


def _remove(env, dep_id, key=None):
    return remove_item_dep(
        env.service,
        env.pid,
        dep_id,
        expected_version=None,
        idempotency_key=key or _key(env, "undep"),
        source="desktop_ui",
    )


def _refused(code, fn, *args, **kwargs) -> MatterError:
    with pytest.raises(MatterError) as exc:
        fn(*args, **kwargs)
    assert exc.value.code == code
    return exc.value


def _set_item(env, item_id, patch_data):
    env.service.update_item(
        env.pid, item_id, patch_data,
        expected_version=_version(env), idempotency_key=_key(env, "patch"), source="desktop_ui",
    )


def _dispatch(env, item_id, key=None):
    return env.service.dispatch_item(
        env.pid, item_id, idempotency_key=key or _key(env, "dispatch"), source="desktop_ui"
    )


def _dispatches(env, item_id) -> list[dict]:
    return env.service.list_dispatches(env.pid, item_id=item_id)


def _item_run_jobs(env) -> int:
    with sqlite3.connect(env.path) as conn:
        return conn.execute(
            "SELECT COUNT(*) FROM async_jobs WHERE job_type='matter_item_run'"
        ).fetchone()[0]


def _blocked(env, item_id) -> list[dict]:
    with env.service.repository.connect() as conn:
        return blocked_by(conn, item_id)


# ── 9.1 规则 ──────────────────────────────────────────────────────────────────


def test_dep_between_two_action_items_of_the_same_matter(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")

    result = _add(env, a, b)

    dep = result["dep"]
    assert dep["item_id"] == a and dep["depends_on_item_id"] == b
    assert dep["depends_on_title"] == "定预算" and dep["depends_on_status"] == "open"
    assert result["version"] == _version(env)
    assert [d["dep_id"] for d in list_item_deps(env.service, env.pid)] == [dep["dep_id"]]


def test_item_of_another_matter_is_not_found(env):
    other = str(env.service.create_matter({"title": "别的事"}, idempotency_key="m2", source="desktop_ui")["matter"]["public_id"])
    a = _item(env)
    foreign = _item(env, "别处的行动项", pid=other)

    _refused("E_CHILD_NOT_FOUND", _add, env, a, foreign)
    _refused("E_CHILD_NOT_FOUND", _add, env, foreign, a)
    assert list_item_deps(env.service, env.pid) == []


@pytest.mark.parametrize("side", ["successor", "predecessor"])
def test_only_action_items(env, side):
    action = _item(env)
    note = _item(env, "备注", kind="note")
    pair = (note, action) if side == "successor" else (action, note)

    _refused("E_INVALID_ARG", _add, env, *pair)


@pytest.mark.parametrize("side", ["successor", "predecessor"])
def test_deleted_items_are_refused(env, side):
    a, b = _item(env), _item(env, "定预算")
    env.service.delete_item(
        env.pid, a if side == "successor" else b,
        expected_version=_version(env), idempotency_key="del", source="desktop_ui",
    )

    _refused("E_CHILD_NOT_FOUND", _add, env, a, b)


def test_cannot_depend_on_itself(env):
    a = _item(env)

    _refused("E_INVALID_ARG", _add, env, a, a)


def test_at_most_eight_prerequisites(env):
    a = _item(env)
    for n in range(MAX_DEPS_PER_ITEM):
        _add(env, a, _item(env, f"前置 {n}"))

    _refused("E_INVALID_STATE", _add, env, a, _item(env, "第九个"))
    assert MAX_DEPS_PER_ITEM == 8
    assert len(list_item_deps(env.service, env.pid)) == 8


def test_deleted_predecessor_frees_a_slot(env):
    a = _item(env)
    first = _item(env, "前置 0")
    _add(env, a, first)
    for n in range(1, MAX_DEPS_PER_ITEM):
        _add(env, a, _item(env, f"前置 {n}"))
    env.service.delete_item(
        env.pid, first, expected_version=_version(env), idempotency_key="del", source="desktop_ui"
    )

    _add(env, a, _item(env, "补上的"))


def test_adding_the_same_pair_again_returns_the_existing_row(env):
    a, b = _item(env), _item(env, "定预算")
    first = _add(env, a, b)
    version = _version(env)

    again = _add(env, a, b)

    assert again["dep"] == first["dep"]
    assert again["event_ids"] == []
    assert _version(env) == version
    with sqlite3.connect(env.path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM matter_item_dep").fetchone()[0] == 1


def test_same_key_replays_without_a_second_event(env):
    a, b = _item(env), _item(env, "定预算")
    first = _add(env, a, b, key="same")

    replay = _add(env, a, b, key="same")

    assert replay["event_ids"] == first["event_ids"]
    assert replay["dep"] == first["dep"]
    with pytest.raises(MatterError) as exc:
        _remove(env, first["dep"]["dep_id"], key="same")
    assert exc.value.code == "E_IDEMPOTENCY_CONFLICT"


def test_removal_is_a_soft_delete_and_the_pair_can_be_added_again(env):
    a, b = _item(env), _item(env, "定预算")
    dep_id = _add(env, a, b)["dep"]["dep_id"]

    _remove(env, dep_id)

    assert list_item_deps(env.service, env.pid) == []
    with sqlite3.connect(env.path) as conn:
        assert conn.execute(
            "SELECT deleted_at IS NOT NULL FROM matter_item_dep WHERE id=?", (dep_id,)
        ).fetchone()[0] == 1
    _refused("E_CHILD_NOT_FOUND", _remove, env, dep_id)
    again = _add(env, a, b)["dep"]
    assert again["dep_id"] != dep_id


def test_direct_cycle_is_refused(env):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)

    err = _refused("E_DEP_CYCLE", _add, env, b, a)
    assert "定预算" not in err.message and "订场地" not in err.message


def test_indirect_cycle_is_refused(env):
    a, b, c = _item(env, "A"), _item(env, "B"), _item(env, "C")
    _add(env, a, b)
    _add(env, b, c)

    _refused("E_DEP_CYCLE", _add, env, c, a)
    assert len(list_item_deps(env.service, env.pid)) == 2


def test_cycle_check_only_walks_live_deps(env):
    a, b, c = _item(env, "A"), _item(env, "B"), _item(env, "C")
    _add(env, a, b)
    dep_bc = _add(env, b, c)["dep"]["dep_id"]
    _remove(env, dep_bc)

    _add(env, c, a)


def test_diamond_is_not_a_cycle(env):
    a, b, c, d = (_item(env, t) for t in "ABCD")
    _add(env, a, b)
    _add(env, a, c)
    _add(env, b, d)
    _add(env, c, d)

    assert len(list_item_deps(env.service, env.pid)) == 4


def test_prerequisite_done_is_complete_canceled_is_not_deleted_does_not_count(env):
    a, done, canceled, deleted, open_ = (_item(env, t) for t in ("A", "完成的", "取消的", "删掉的", "进行中"))
    for pre in (done, canceled, deleted, open_):
        _add(env, a, pre)
    _set_item(env, done, {"status": "done"})
    _set_item(env, canceled, {"status": "canceled"})
    env.service.delete_item(
        env.pid, deleted, expected_version=_version(env), idempotency_key="del", source="desktop_ui"
    )

    assert _blocked(env, a) == [
        {"item_id": canceled, "title": "取消的", "status": "canceled"},
        {"item_id": open_, "title": "进行中", "status": "open"},
    ]
    listed = {d["depends_on_item_id"] for d in list_item_deps(env.service, env.pid)}
    assert listed == {done, canceled, open_}


def test_list_returns_titles_as_plain_text(env):
    a = _item(env)
    b = _item(env, "<a href=\"x\">**粗体**</a>")
    _add(env, a, b)

    assert list_item_deps(env.service, env.pid)[0]["depends_on_title"] == "<a href=\"x\">**粗体**</a>"


# ── 事件和 matter.changed ─────────────────────────────────────────────────────


def test_events_carry_the_successor_and_only_ids(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    added = _add(env, a, b)
    dep_id = added["dep"]["dep_id"]
    removed = _remove(env, dep_id)

    events = {e["id"]: e for e in env.service.timeline(env.pid, cursor=None, limit=50)["items"]}
    for result, kind in ((added, ITEM_DEP_ADDED), (removed, ITEM_DEP_REMOVED)):
        event = events[result["event_ids"][0]]
        assert event["kind"] == kind
        assert event["item_id"] == a
        payload = {k: v for k, v in event["payload"].items() if k not in ("source", "reason", "idempotency_key")}
        assert payload == {"dep_id": dep_id, "depends_on_item_id": b}


def test_writes_publish_matter_changed_after_commit(env):
    a, b = _item(env), _item(env, "定预算")
    with patch("src.matters.service.safe_publish") as publish:
        dep_id = _add(env, a, b)["dep"]["dep_id"]
        _add(env, a, b)  # 已有的那一行：没落事件，不发
        _remove(env, dep_id)
    changed = [c.kwargs["data"]["public_id"] for c in publish.call_args_list if c.args[0] == "matter.changed"]
    assert changed == [env.pid, env.pid]


def test_refused_write_changes_nothing(env):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)
    version = _version(env)
    with patch("src.matters.service.safe_publish") as publish:
        _refused("E_DEP_CYCLE", _add, env, b, a)
    assert _version(env) == version
    assert not [c for c in publish.call_args_list if c.args[0] == "matter.changed"]


# ── 9.4 派发闸门、10.4 第 7 条 ─────────────────────────────────────────────────


def test_dispatch_is_blocked_by_an_unfinished_prerequisite(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    _add(env, a, b)

    err = _refused("E_DEP_BLOCKED", _dispatch, env, a)

    assert str(b) in err.message
    assert "定预算" not in err.message and "定预算" not in (err.hint or "")
    assert _dispatches(env, a) == []
    assert _item_run_jobs(env) == 0


@pytest.mark.parametrize(
    ("status", "blocks"),
    [
        ("open", True),
        ("in_progress", True),
        ("waiting", True),
        ("blocked", True),
        ("canceled", True),
        ("done", False),
    ],
)
def test_only_a_done_prerequisite_stops_blocking(env, status, blocks):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)
    if status != "open":
        _set_item(env, b, {"status": status})

    if blocks:
        _refused("E_DEP_BLOCKED", _dispatch, env, a)
        assert [x["item_id"] for x in _blocked(env, a)] == [b]
    else:
        assert _dispatch(env, a)["dispatch"]["state"] == "queued"


def test_removing_through_another_matter_is_not_found_and_keeps_blocking(env):
    a, b = _item(env), _item(env, "定预算")
    dep_id = _add(env, a, b)["dep"]["dep_id"]
    other = str(
        env.service.create_matter({"title": "别的事"}, idempotency_key="m2", source="desktop_ui")[
            "matter"
        ]["public_id"]
    )

    _refused(
        "E_CHILD_NOT_FOUND", remove_item_dep, env.service, other, dep_id,
        expected_version=None, idempotency_key="cross", source="desktop_ui",
    )

    assert [d["dep_id"] for d in list_item_deps(env.service, env.pid)] == [dep_id]
    _refused("E_DEP_BLOCKED", _dispatch, env, a)


def test_dispatch_is_allowed_after_the_prerequisite_is_done(env):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)
    _set_item(env, b, {"status": "done"})

    assert _dispatch(env, a)["dispatch"]["state"] == "queued"


def test_canceled_prerequisite_still_blocks_until_removed(env):
    a, b = _item(env), _item(env, "定预算")
    dep_id = _add(env, a, b)["dep"]["dep_id"]
    _set_item(env, b, {"status": "canceled"})

    _refused("E_DEP_BLOCKED", _dispatch, env, a)
    _remove(env, dep_id)
    assert _dispatch(env, a)["dispatch"]["state"] == "queued"


def test_removed_dep_no_longer_blocks(env):
    a, b = _item(env), _item(env, "定预算")
    dep_id = _add(env, a, b)["dep"]["dep_id"]
    _remove(env, dep_id)

    assert _dispatch(env, a)["dispatch"]["state"] == "queued"


def test_deleted_prerequisite_no_longer_blocks(env):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)
    env.service.delete_item(
        env.pid, b, expected_version=_version(env), idempotency_key="del", source="desktop_ui"
    )

    assert _dispatch(env, a)["dispatch"]["state"] == "queued"


def test_prerequisite_does_not_block_the_other_direction(env):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)

    assert _dispatch(env, b)["dispatch"]["state"] == "queued"


def test_active_dispatch_check_comes_before_the_dep_gate(env):
    a, b = _item(env), _item(env, "定预算")
    _dispatch(env, a)
    _add(env, a, b)

    _refused("E_DISPATCH_ACTIVE", _dispatch, env, a)


def test_replayed_dispatch_is_not_blocked_by_a_later_dep(env):
    a, b = _item(env), _item(env, "定预算")
    first = _dispatch(env, a, key="d-same")
    _add(env, a, b)

    assert _dispatch(env, a, key="d-same")["dispatch"]["id"] == first["dispatch"]["id"]


def _failed_dispatch(env, item_id) -> int:
    dispatch_id = int(_dispatch(env, item_id)["dispatch"]["id"])
    job = env.jobs.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert env.service.mark_dispatch_started(dispatch_id, async_job_id=job.job_id) == "started"
    assert env.service.fail_dispatch(dispatch_id, code="E_AGENT")
    return dispatch_id


def _resume(env, dispatch_id):
    return env.service.resume_dispatch(
        env.pid, dispatch_id, idempotency_key=_key(env, "resume"), source="desktop_ui"
    )


def test_resume_is_blocked_by_an_unfinished_prerequisite(env):
    a, b = _item(env), _item(env, "定预算")
    dispatch_id = _failed_dispatch(env, a)
    _add(env, a, b)

    err = _refused("E_DEP_BLOCKED", _resume, env, dispatch_id)

    assert str(b) in err.message and "定预算" not in err.message
    with env.service.repository.connect() as conn:
        assert env.service.repository.get_dispatch(conn, dispatch_id)["state"] == "failed"


def test_resume_is_allowed_after_the_prerequisite_is_done(env):
    a, b = _item(env), _item(env, "定预算")
    dispatch_id = _failed_dispatch(env, a)
    _add(env, a, b)
    _set_item(env, b, {"status": "done"})

    assert _resume(env, dispatch_id)["dispatch"]["state"] == "queued"


# ── 归属接口（9.4）和前置完成之后（9.5）───────────────────────────────────────


def _owner(env, item_id, owner="agent"):
    return set_item_owner(
        env.service, env.pid, item_id, owner=owner,
        idempotency_key=_key(env, "owner"), source="desktop_ui", actor=Actor(),
    )


def test_owner_agent_when_blocked_changes_the_owner_but_does_not_dispatch(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    _add(env, a, b)

    result = _owner(env, a)

    assert result["item"]["owner_kind"] == "agent"
    assert result["dispatch"] is None
    assert result["dispatch_error_code"] is None
    assert result["blocked_by"] == [{"item_id": b, "title": "定预算", "status": "open"}]
    assert _dispatches(env, a) == []
    assert _item_run_jobs(env) == 0


def test_owner_agent_when_not_blocked_dispatches_as_before(env):
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)
    _set_item(env, b, {"status": "done"})

    result = _owner(env, a)

    assert result["dispatch"]["state"] == "queued"
    assert result["dispatch"]["exec_profile"] == "propose_only"
    assert "blocked_by" not in result


def test_finishing_the_prerequisite_does_not_dispatch_the_successor(env):
    """Q7：前置完成只解除阻塞。自动派发等于无人值守地开跑。"""
    a, b = _item(env), _item(env, "定预算")
    _add(env, a, b)
    assert _owner(env, a)["dispatch"] is None
    jobs_before = _item_run_jobs(env)

    _set_item(env, b, {"status": "done"})

    assert _blocked(env, a) == []
    assert _dispatches(env, a) == []
    assert _item_run_jobs(env) == jobs_before == 0


def test_removing_the_dep_does_not_dispatch_the_successor(env):
    a, b = _item(env), _item(env, "定预算")
    dep_id = _add(env, a, b)["dep"]["dep_id"]
    assert _owner(env, a)["dispatch"] is None

    _remove(env, dep_id)

    assert _dispatches(env, a) == []
    assert _item_run_jobs(env) == 0
