"""任务页的数据：`src/matters/task_list.py`。

钉这些行为：
1. 只看进行中的事项（含收集箱），没做完的全给，做完或取消的只给 14 天内最近的 100 条；
2. 每条带上最近一次派发、有没有被前置挡住、来源种类、等谁、能不能撤销；
3. 稍后的建议到了时间、事项已结束的不给；
4. 超过上限时截断；查询条数不随任务数增加。
全程临时库，数据虚构。
"""

from __future__ import annotations

import sqlite3
from types import SimpleNamespace

import pytest

from src.mail.sync_store import SyncStore
from src.matters import task_list
from src.matters.intake import intake_resource
from src.matters.item_deps import add_item_dep
from src.matters.item_move import move_items
from src.matters.repository import MatterRepository
from src.matters.service import Actor
from src.matters.suggestions import MatterSuggestionService
from src.matters.task_list import list_tasks

NOW = 1_800_000_000_000
DAY = 24 * 60 * 60 * 1000
USER = Actor(kind="user")


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "tasks.db"
    SyncStore(str(path))
    clock = SimpleNamespace(now=NOW)
    service = MatterSuggestionService(MatterRepository(path), clock_ms=lambda: clock.now)
    out = SimpleNamespace(path=path, clock=clock, service=service, seq=iter(range(1, 100_000)))
    out.pid = _matter(out, "年会筹备")
    return out


def _mutation(env, pid: str | None = None) -> dict:
    out = {"idempotency_key": f"k-{next(env.seq)}", "source": "desktop_ui"}
    if pid is not None:
        out["expected_version"] = int(env.service.get_matter(pid)["matter"]["version"])
    return out


def _matter(env, title: str, **data) -> str:
    created = env.service.create_matter({"title": title, **data}, **_mutation(env))
    return str(created["matter"]["public_id"])


def _item(env, title: str, pid: str | None = None, **data) -> int:
    pid = pid or env.pid
    data = {"kind": "action", "title": title, **data}
    return int(env.service.create_item(pid, data, **_mutation(env, pid))["item"]["id"])


def _patch(env, item_id: int, pid: str | None = None, **patch) -> None:
    pid = pid or env.pid
    env.service.update_item(pid, item_id, patch, **_mutation(env, pid))


def _suggest(env, key: str, *, source="email", ref: str | None = None, pid=None, **data) -> int:
    created = env.service.create_or_merge_suggestion(
        kind="task", found_by=data.pop("found_by", "triage"), source_kind=source, dedupe_key=key,
        title=f"建议 {key}", matter_public_id=pid or env.pid,
        source_resource=intake_resource(source, ref) if ref else None, **data,
    )
    return int(created["suggestion"]["id"])


def _sql(env, sql: str, *args) -> None:
    with sqlite3.connect(env.path) as conn:
        conn.execute(sql, args)


def _by_title(env) -> dict[str, dict]:
    return {item["title"]: item for item in list_tasks(env.service)["items"]}


# ── 1. 哪些任务 ─────────────────────────────────────────────────────────────


def test_nothing_yet(env):
    assert list_tasks(env.service) == {"items": [], "later": [], "truncated": False}


def test_only_open_matters_and_the_inbox_are_listed(env):
    inbox = str(env.service.open_inbox(source="desktop_ui")["matter"]["public_id"])
    _item(env, "收集箱里的", inbox)
    _item(env, "进行中的")
    for title in ("归档", "废纸篓", "完成", "取消"):
        pid = _matter(env, title)
        _item(env, f"{title}事项里的", pid)
        if title == "归档":
            env.service.archive(pid, **_mutation(env, pid))
        elif title == "废纸篓":
            env.service.trash(pid, **_mutation(env, pid))
        else:
            status = "done" if title == "完成" else "canceled"
            _sql(env, "UPDATE matter SET status=? WHERE public_id=?", status, pid)

    items = _by_title(env)
    assert set(items) == {"收集箱里的", "进行中的"}
    assert (items["收集箱里的"]["matter_public_id"], items["收集箱里的"]["matter_builtin"]) == (inbox, "inbox")
    mine = items["进行中的"]
    assert (mine["matter_public_id"], mine["matter_title"], mine["matter_builtin"]) == (env.pid, "年会筹备", None)


def test_blockers_and_questions_are_tasks_and_deleted_items_are_not(env):
    _item(env, "阻塞", kind="blocker")
    _item(env, "问题", kind="question")
    _item(env, "里程碑", kind="milestone")
    gone = _item(env, "删掉的")
    env.service.delete_item(env.pid, gone, **_mutation(env, env.pid))
    assert set(_by_title(env)) == {"阻塞", "问题"}


def test_items_keep_the_shape_of_the_matter_page(env):
    _item(env, "一条", checklist=[])
    [item] = list_tasks(env.service)["items"]
    [plain] = env.service.list_items(env.pid)
    extra = {
        "matter_public_id", "matter_title", "matter_builtin", "latest_dispatch", "blocked",
        "source_kind", "waiting_on_name", "waiting_since",
    }
    assert set(item) - set(plain) == extra
    assert {key: item[key] for key in plain} == plain


def test_ended_tasks_go_back_14_days(env):
    ended = {}
    for title, status, ago in (
        ("刚做完", "done", 0), ("14 天整", "done", 14 * DAY), ("超过 14 天", "done", 14 * DAY + 1),
        ("刚取消", "canceled", 0), ("早就取消", "canceled", 15 * DAY),
    ):
        ended[title] = item_id = _item(env, title)
        _patch(env, item_id, status=status)
        at = NOW - ago
        completed = at if status == "done" else None
        _sql(env, "UPDATE matter_item SET completed_at=?, updated_at=? WHERE id=?", completed, at, item_id)
    # 做完之后又改过标题：按做完的时刻算，不按改动的时刻。
    _sql(env, "UPDATE matter_item SET updated_at=? WHERE id=?", NOW, ended["超过 14 天"])
    _item(env, "很久没动的")
    _sql(env, "UPDATE matter_item SET updated_at=1 WHERE title='很久没动的'")
    assert set(_by_title(env)) == {"刚做完", "14 天整", "刚取消", "很久没动的"}


def _bulk(env, count: int, status: str, completed_at: int | None = None) -> None:
    with sqlite3.connect(env.path) as conn:
        matter_id = conn.execute("SELECT id FROM matter WHERE public_id=?", (env.pid,)).fetchone()[0]
        conn.executemany(
            "INSERT INTO matter_item (matter_id, kind, title, position, status, owner_kind, "
            "completed_at, created_by_kind, version, created_at, updated_at) "
            "VALUES (?, 'action', ?, ?, ?, 'user', ?, 'user', 1, ?, ?)",
            [
                (matter_id, f"{status}-{n}", n, status, completed_at and completed_at + n, NOW + n, NOW + n)
                for n in range(count)
            ],
        )


def test_ended_tasks_stop_at_100_newest_first(env):
    _bulk(env, 101, "done", NOW - DAY)
    data = list_tasks(env.service)
    assert [item["title"] for item in data["items"]] == [f"done-{n}" for n in range(100, 0, -1)]
    assert data["truncated"] is False


@pytest.mark.parametrize(("count", "truncated"), [(1000, False), (1001, True)])
def test_open_tasks_are_cut_at_1000(env, count, truncated):
    _bulk(env, count, "open")
    data = list_tasks(env.service)
    assert (len(data["items"]), data["truncated"]) == (1000, truncated)
    assert data["items"][0]["title"] == f"open-{count - 1}"


# ── 2. 每条带的东西 ──────────────────────────────────────────────────────────


def test_the_latest_dispatch_comes_with_its_question(env):
    item_id, idle = _item(env, "派过两次"), _item(env, "没派过")
    for key in ("d1", "d2"):
        dispatch = env.service.dispatch_item(
            env.pid, item_id, idempotency_key=key, source="desktop_ui"
        )["dispatch"]
        if key == "d1":
            _sql(env, "UPDATE matter_item_dispatch SET state='failed', ended_at=? WHERE id=?", NOW, dispatch["id"])
    items = {item["id"]: item for item in list_tasks(env.service)["items"]}
    assert items[item_id]["latest_dispatch"] == env.service.list_dispatches(env.pid, item_id=item_id)[0]
    assert items[item_id]["latest_dispatch"]["id"] == dispatch["id"]
    assert items[idle]["latest_dispatch"] is None


@pytest.mark.parametrize(
    ("status", "blocked"), [("open", True), ("canceled", True), ("done", False)]
)
def test_blocked_until_the_prerequisite_is_done(env, status, blocked):
    before, after = _item(env, "先做"), _item(env, "后做")
    add_item_dep(env.service, env.pid, after, before, **_mutation(env, env.pid))
    if status != "open":
        _patch(env, before, status=status)
    items = _by_title(env)
    assert (items["后做"]["blocked"], items["先做"]["blocked"]) == (blocked, False)


def test_a_deleted_prerequisite_blocks_nothing(env):
    before, after = _item(env, "先做"), _item(env, "后做")
    add_item_dep(env.service, env.pid, after, before, **_mutation(env, env.pid))
    env.service.delete_item(env.pid, before, **_mutation(env, env.pid))
    assert _by_title(env)["后做"]["blocked"] is False


def _resource(env, item_id: int, provider: str, kind: str) -> None:
    with sqlite3.connect(env.path) as conn:
        resource_id = conn.execute(
            "INSERT INTO resource (kind, provider, external_key, created_at, updated_at) "
            "VALUES (?, ?, ?, 1, 1)",
            (kind, provider, f"{provider}:{kind}:{item_id}"),
        ).lastrowid
        conn.execute("UPDATE matter_item SET source_resource_id=? WHERE id=?", (resource_id, item_id))


@pytest.mark.parametrize(
    ("provider", "kind", "expected"),
    [
        ("mailagent", "email", "email"), ("mailagent", "thread", "email"),
        ("mailagent", "event", "calendar"), ("mailagent", "file", "file"),
        ("msteams", "thread", "teams"), ("web", "url", "link"), ("notion", "doc", "link"),
    ],
)
def test_source_kind_follows_the_source_resource(env, provider, kind, expected):
    _resource(env, _item(env, "一条"), provider, kind)
    assert _by_title(env)["一条"]["source_kind"] == expected


def test_source_kind_without_a_resource(env):
    _item(env, "手工加的")
    env.service.auto_start_suggestion(_suggest(env, "teams", source="teams"), owner="me")
    quick = _suggest(env, "quick", source="quick_add", found_by="quick_add")
    env.service.start_suggestion(quick, owner="me", actor=USER)
    kinds = {title: item["source_kind"] for title, item in _by_title(env).items()}
    assert kinds == {"手工加的": "manual", "建议 teams": "teams", "建议 quick": "quick_add"}


def test_waiting_on_name_falls_back_to_the_address_and_skips_removed_people(env):
    for title, person in (
        ("有名字", {"display_name": "林某", "email": "lin@example.test"}),
        ("只有邮箱", {"email": "zhao@example.test"}),
        ("已移除", {"display_name": "周某", "email": "zhou@example.test"}),
    ):
        added = env.service.create_stakeholder(env.pid, person, **_mutation(env, env.pid))
        person_id = int(added["stakeholder"]["id"])
        _item(env, title, waiting_on_stakeholder_id=person_id)
    _sql(env, "UPDATE matter_stakeholder SET deleted_at=1 WHERE id=?", person_id)
    _item(env, "不等谁")
    assert {title: item["waiting_on_name"] for title, item in _by_title(env).items()} == {
        "有名字": "林某", "只有邮箱": "zhao@example.test", "已移除": None, "不等谁": None,
    }


def test_waiting_since_is_when_the_wait_began_not_the_last_edit(env):
    def person(pid: str) -> int:
        data = {"display_name": "林某", "email": "lin@example.test"}
        return int(env.service.create_stakeholder(pid, data, **_mutation(env, pid))["stakeholder"]["id"])

    lin = person(env.pid)
    _item(env, "一建好就在等", waiting_on_stakeholder_id=lin)
    later = _item(env, "后来才等")
    _item(env, "不等谁")
    env.clock.now = NOW + DAY
    _patch(env, later, waiting_on_stakeholder_id=lin)
    env.clock.now = NOW + 3 * DAY
    _patch(env, later, title="改过标题")
    assert {title: item["waiting_since"] for title, item in _by_title(env).items()} == {
        "一建好就在等": NOW, "改过标题": NOW + DAY, "不等谁": None,
    }

    # 换到另一件事项，那边也有这个人：接着等，不重新算
    target = _matter(env, "另一件")
    person(target)
    move_items(env.service, env.pid, [later], target, **_mutation(env, env.pid))
    moved = _by_title(env)["改过标题"]
    assert (moved["waiting_on_name"], moved["waiting_since"]) == ("林某", NOW + DAY)


def test_only_tasks_the_assistant_added_can_be_undone(env):
    auto, by_hand, moved = (_suggest(env, key) for key in ("auto", "hand", "moved"))
    env.service.auto_start_suggestion(auto, owner="me")
    env.service.start_suggestion(by_hand, owner="me", actor=USER)
    item_id = env.service.auto_start_suggestion(moved, owner="me")["item"]["id"]
    target = _matter(env, "别的事项")
    move_items(env.service, env.pid, [item_id], target, **_mutation(env, env.pid))

    items = _by_title(env)
    assert {title: item["undo_suggestion_id"] for title, item in items.items()} == {
        "建议 auto": auto, "建议 hand": None, "建议 moved": moved,
    }
    for pid in (env.pid, target):
        for plain in env.service.list_items(pid):
            assert items[plain["title"]]["undo_suggestion_id"] == plain["undo_suggestion_id"]


# ── 3. 稍后的建议 ───────────────────────────────────────────────────────────


def test_later_suggestions_wait_for_their_time_in_open_matters(env):
    closed = _matter(env, "已归档")
    for key, until, pid in (
        ("明天", NOW + DAY, env.pid), ("今晚", NOW + 1000, env.pid), ("归档的", NOW + DAY, closed),
    ):
        env.service.later_suggestion(_suggest(env, key, pid=pid), later_until_ms=until, actor=USER)
    _suggest(env, "没放过")
    env.service.archive(closed, **_mutation(env, closed))

    later = list_tasks(env.service)["later"]
    assert [row["title"] for row in later] == ["建议 今晚", "建议 明天"]
    assert (later[0]["matter_public_id"], later[0]["matter_title"]) == (env.pid, "年会筹备")

    env.clock.now = NOW + 1000
    assert [row["title"] for row in list_tasks(env.service)["later"]] == ["建议 明天"]


# ── 4. 查询条数 ─────────────────────────────────────────────────────────────


def _count_queries(env, monkeypatch) -> int:
    seen: list[str] = []
    connect = env.service.repository.connect

    def traced():
        conn = connect()
        conn.set_trace_callback(seen.append)
        return conn

    monkeypatch.setattr(env.service.repository, "connect", traced)
    list_tasks(env.service)
    monkeypatch.setattr(env.service.repository, "connect", connect)
    return sum(sql.lstrip().upper().startswith(("SELECT", "WITH")) for sql in seen)


def test_the_number_of_queries_does_not_grow(env, monkeypatch):
    before = _count_queries(env, monkeypatch)
    for n in range(12):
        item_id = _item(env, f"任务 {n}")
        env.service.dispatch_item(env.pid, item_id, idempotency_key=f"q{n}", source="desktop_ui")
        env.service.auto_start_suggestion(_suggest(env, f"q{n}", ref=str(n)), owner="me")
        env.service.later_suggestion(_suggest(env, f"l{n}"), later_until_ms=NOW + DAY, actor=USER)
    assert _count_queries(env, monkeypatch) == before == 8
    assert len(list_tasks(env.service)["items"]) == 24


def test_limits_match_the_page_contract():
    assert (task_list.OPEN_TASK_LIMIT, task_list.ENDED_TASK_LIMIT) == (1000, 100)
