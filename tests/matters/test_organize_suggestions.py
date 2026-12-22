"""整理收集箱的提议：`src/matters/organize.py` 和 `MatterSuggestionService.organize_suggestion`。

钉这些行为：
1. 同一主题没做完的任务 2 个不提、3 个提；做完、删掉、移走的不算；同一主题同时只有一条；
2. 用户有过态度（拒绝、接受、撤销、放到过期）之后 30 天内不再提；条数不够由系统收回的不算；
3. 接受一步完成：新建事项、任务都移过去；重试不重复，移不走时什么都不变；
4. 撤销把任务移回收集箱，空事项进废纸篓。
测试数据全部虚构。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore
from src.matters import suggestions as suggestions_mod
from src.matters.organize import ORGANIZE_SUPPRESS_MS, refresh_organize_suggestions
from src.matters.repository import MatterRepository
from src.matters.service import Actor, MatterError
from src.matters.suggestions import DAY_MS, SUGGESTION_STALE_MS, MatterSuggestionService
from src.matters.triage import prepare_batch
from src.proactive.settings import DEFAULT_PROACTIVE_SETTINGS

NOW = 1_800_000_000_000
USER = Actor(kind="user")
TOPIC = "客户培训"


class Env:
    def __init__(self, path) -> None:
        self.path, self.now, self._n = path, NOW, 0
        SyncStore(str(path))
        self.service = MatterSuggestionService(MatterRepository(path), clock_ms=lambda: self.now)

    def task(self, topic: str = TOPIC, owner: str = "me") -> dict:
        self._n += 1
        created = self.service.create_or_merge_suggestion(
            kind="task", found_by="triage", source_kind="email", dedupe_key=f"t:{self._n}",
            title=f"任务 {self._n}", new_matter_title=topic, proposed_owner=owner, confidence=0.9,
        )
        return self.service.start_suggestion(
            int(created["suggestion"]["id"]), owner=owner, actor=USER
        )["item"]

    def rows(self, sql: str, *params) -> list[dict]:
        with sqlite3.connect(self.path) as conn:
            conn.row_factory = sqlite3.Row
            return [dict(r) for r in conn.execute(sql, params)]

    def run(self, sql: str, *params) -> None:
        with sqlite3.connect(self.path) as conn:
            conn.execute(sql, params)

    def refresh(self) -> list[dict]:
        refresh_organize_suggestions(self.service)
        return self.open()

    def open(self) -> list[dict]:
        return self.rows(
            "SELECT * FROM matter_suggestion WHERE kind='organize' AND state IN ('pending','later')"
        )

    def where(self) -> list[str]:
        """每条任务现在在哪个事项里。"""
        return [
            r["title"]
            for r in self.rows(
                "SELECT COALESCE(m.builtin, m.title) AS title FROM matter_item i "
                "JOIN matter m ON m.id=i.matter_id WHERE i.deleted_at IS NULL ORDER BY i.id"
            )
        ]


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path / "sync.db")


def _three(env) -> dict:
    for _ in range(3):
        env.task()
    [suggestion] = env.refresh()
    return suggestion


# ── 1. 提不提 ───────────────────────────────────────────────────────────────


def test_two_tasks_do_not_propose_three_do(env):
    assert env.refresh() == []
    env.task()
    env.task()
    env.task("别的主题")
    assert env.refresh() == []
    env.task()
    [suggestion] = env.refresh()
    assert (suggestion["kind"], suggestion["new_matter_title"]) == ("organize", TOPIC)
    assert suggestion["title"] == "把「客户培训」的任务归成一个事项"
    assert (suggestion["urgency"], suggestion["found_by"]) == ("later", "triage")


@pytest.mark.parametrize("how", ["done", "canceled", "deleted", "moved"])
def test_only_open_tasks_still_in_the_inbox_count(env, how):
    env.task()
    env.task()
    item = env.task()
    if how == "deleted":
        env.run("UPDATE matter_item SET deleted_at=? WHERE id=?", NOW, item["id"])
    elif how == "moved":
        other = env.service.create_matter(
            {"title": "别处"}, idempotency_key="other", source="desktop_ui"
        )["matter"]
        env.run("UPDATE matter_item SET matter_id=? WHERE id=?", other["id"], item["id"])
    else:
        env.run("UPDATE matter_item SET status=? WHERE id=?", how, item["id"])
    assert env.refresh() == []


def test_one_open_proposal_per_topic_and_repeating_changes_nothing(env):
    before = _three(env)
    env.task()
    env.now += 60_000
    assert env.refresh() == [before]
    env.service.later_suggestion(before["id"], later_until_ms=env.now + DAY_MS, actor=USER)
    env.refresh()
    assert len(env.rows("SELECT 1 FROM matter_suggestion WHERE kind='organize'")) == 1


def test_a_proposal_does_not_use_up_the_daily_triage_allowance(env):
    _three(env)
    env.run(
        "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, occurred_at, state, "
        "facts_json, created_at, updated_at) VALUES ('email','1','email:1',?,'queued','{}',?,?)",
        NOW, NOW, NOW,
    )
    settings = {**DEFAULT_PROACTIVE_SETTINGS, "timezone": "UTC"}
    batch = prepare_batch(env.path, settings, now_ms=NOW, fast_lane_only=False)
    assert batch.suggestions_today == 3


def test_nothing_is_proposed_while_a_task_is_being_worked_on(env):
    env.task()
    env.task()
    env.task(owner="agent")
    assert env.refresh() == []
    env.run("UPDATE matter_item_dispatch SET state='canceled', ended_at=?", NOW)
    assert len(env.refresh()) == 1


# ── 2. 不再提 ───────────────────────────────────────────────────────────────


def test_declined_topics_stay_quiet_for_thirty_days(env):
    suggestion = _three(env)
    env.service.decline_suggestion(suggestion["id"], actor=USER)
    env.now += ORGANIZE_SUPPRESS_MS
    assert env.refresh() == []
    env.now += 1
    assert len(env.refresh()) == 1


def test_a_proposal_left_to_expire_counts_as_an_answer(env):
    _three(env)
    env.now += SUGGESTION_STALE_MS + 1
    env.service.daily_cleanup()
    assert env.refresh() == []
    env.now += ORGANIZE_SUPPRESS_MS + 1
    assert len(env.refresh()) == 1


def test_a_proposal_that_no_longer_holds_is_withdrawn_and_may_come_back(env):
    suggestion = _three(env)
    [first] = env.rows("SELECT MIN(id) AS id FROM matter_item")
    env.run("UPDATE matter_item SET status='done' WHERE id=?", first["id"])
    env.now += 60_000
    assert env.refresh() == []
    [row] = env.rows("SELECT state FROM matter_suggestion WHERE id=?", suggestion["id"])
    assert row["state"] == "expired"
    env.task()
    assert len(env.refresh()) == 1


# ── 3. 接受 ─────────────────────────────────────────────────────────────────


def test_accepting_makes_the_matter_and_moves_the_tasks(env):
    suggestion = _three(env)
    env.task("别的主题")
    env.task()  # 提议之后又来的一条同主题任务一起带走
    result = env.service.organize_suggestion(suggestion["id"], actor=USER)
    assert (result["matter"]["title"], result["matter"]["status"]) == (TOPIC, "active")
    assert result["suggestion"]["state"] == "started"
    assert env.where() == [TOPIC, TOPIC, TOPIC, "inbox", TOPIC]

    again = env.service.organize_suggestion(suggestion["id"], actor=USER)
    assert again["matter"]["public_id"] == result["matter"]["public_id"]
    assert len(env.rows("SELECT 1 FROM matter WHERE title=?", TOPIC)) == 1
    env.now += 60_000
    assert env.refresh() == []


def test_a_restart_between_the_steps_does_not_make_two_matters(env, monkeypatch):
    suggestion = _three(env)
    with monkeypatch.context() as patched:
        def crash(*_args, **_kwargs):
            raise RuntimeError("fictional crash")

        patched.setattr(suggestions_mod, "move_items", crash)
        with pytest.raises(RuntimeError):
            env.service.organize_suggestion(suggestion["id"], actor=USER)
    env.service.organize_suggestion(suggestion["id"], actor=USER)
    assert env.where() == [TOPIC] * 3
    assert len(env.rows("SELECT 1 FROM matter WHERE title=?", TOPIC)) == 1


def test_a_task_in_progress_blocks_the_whole_move_and_nothing_changes(env):
    suggestion = _three(env)
    env.task(owner="agent")
    with pytest.raises(MatterError) as exc:
        env.service.organize_suggestion(suggestion["id"], actor=USER)
    assert exc.value.code == "E_ITEM_MOVE_BLOCKED"
    assert env.where() == ["inbox"] * 4
    assert env.rows("SELECT 1 FROM matter WHERE title=?", TOPIC) == []
    assert len(env.open()) == 1


def test_a_task_that_starts_during_the_move_leaves_no_empty_matter(env, monkeypatch):
    suggestion = _three(env)
    real = suggestions_mod.move_items

    def blocked(*_args, **_kwargs):
        raise MatterError("E_ITEM_MOVE_BLOCKED", "fictional race")

    monkeypatch.setattr(suggestions_mod, "move_items", blocked)
    for _ in range(2):
        with pytest.raises(MatterError):
            env.service.organize_suggestion(suggestion["id"], actor=USER)
        [matter] = env.rows("SELECT deleted_at FROM matter WHERE title=?", TOPIC)
        assert matter["deleted_at"] is not None
    monkeypatch.setattr(suggestions_mod, "move_items", real)
    env.service.organize_suggestion(suggestion["id"], actor=USER)
    [matter] = env.rows("SELECT deleted_at FROM matter WHERE title=?", TOPIC)
    assert matter["deleted_at"] is None
    assert env.where() == [TOPIC] * 3


def test_organize_and_start_do_not_mix(env):
    suggestion = _three(env)
    with pytest.raises(MatterError):
        env.service.start_suggestion(suggestion["id"], owner="me", actor=USER)
    created = env.service.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind="email", dedupe_key="plain", title="单独一件"
    )
    with pytest.raises(MatterError) as exc:
        env.service.organize_suggestion(int(created["suggestion"]["id"]), actor=USER)
    assert exc.value.code == "E_INVALID_STATE"


def test_a_declined_or_emptied_proposal_cannot_be_accepted(env):
    suggestion = _three(env)
    env.run("UPDATE matter_item SET status='done'")
    with pytest.raises(MatterError) as exc:
        env.service.organize_suggestion(suggestion["id"], actor=USER)
    assert exc.value.code == "E_INVALID_STATE"
    env.service.decline_suggestion(suggestion["id"], actor=USER)
    with pytest.raises(MatterError):
        env.service.organize_suggestion(suggestion["id"], actor=USER)
    assert env.rows("SELECT 1 FROM matter WHERE title=?", TOPIC) == []


# ── 4. 撤销 ─────────────────────────────────────────────────────────────────


def test_undo_moves_the_tasks_back_and_trashes_the_empty_matter(env):
    suggestion = _three(env)
    env.service.organize_suggestion(suggestion["id"], actor=USER)
    env.service.undo_suggestion(suggestion["id"], actor=USER)
    assert env.where() == ["inbox"] * 3
    [matter] = env.rows("SELECT deleted_at FROM matter WHERE title=?", TOPIC)
    assert matter["deleted_at"] is not None
    env.service.undo_suggestion(suggestion["id"], actor=USER)
    # 撤销就是不想归：30 天内不再提。
    env.now += 60_000
    assert env.refresh() == []


def test_undo_keeps_a_matter_the_user_has_added_to(env):
    suggestion = _three(env)
    matter = env.service.organize_suggestion(suggestion["id"], actor=USER)["matter"]
    env.service.create_item(
        matter["public_id"], {"kind": "action", "title": "自己加的"},
        expected_version=matter["version"], idempotency_key="own", source="desktop_ui", actor=USER,
    )
    env.service.undo_suggestion(suggestion["id"], actor=USER)
    assert env.where() == ["inbox"] * 3 + [TOPIC]
    [row] = env.rows("SELECT deleted_at FROM matter WHERE title=?", TOPIC)
    assert row["deleted_at"] is None
