"""晨间简报（阶段 2 契约 6.2、9.4）：`src/proactive/brief.py` 和 worker 里的简报一段。

钉这些行为：触发窗口；启动后补生成当天一份、不补前一天；同一天只一行；`top` 的四个顺位
和不重复；`counts` 各项（含延后条数）；读的时候按编号重新取值、来源没了的条目去掉；seen。
测试数据全部虚构。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import Actor
from src.matters.suggestions import MatterSuggestionService
from src.proactive import runs
from src.proactive import worker as worker_mod
from src.proactive.brief import brief_due_day, build_brief_output, read_brief
from src.proactive.settings import sanitize_proactive_settings, save_proactive_settings
from src.proactive.worker import ProactiveWorker

DAY = "2027-01-18"  # 周一
SETTINGS = sanitize_proactive_settings({"timezone": "UTC"})
USER = Actor(kind="user")


def at(hhmm: str, day: str = DAY) -> int:
    return int(datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc).timestamp() * 1000)


# ── 触发窗口 ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("when", "expected"),
    [
        (at("08:29"), None),
        (at("08:30"), DAY),
        (at("17:59"), DAY),
        (at("18:00"), None),  # 不早于 work_end 就不补
        (at("09:00", "2027-01-16"), None),  # 周六
    ],
)
def test_brief_window(when, expected):
    assert brief_due_day(when, SETTINGS) == expected


def test_brief_time_inside_quiet_hours_moves_to_quiet_end():
    settings = sanitize_proactive_settings({"timezone": "UTC", "quiet_end": "09:00"})
    assert brief_due_day(at("08:45"), settings) is None
    assert brief_due_day(at("09:00"), settings) == DAY


def test_no_brief_inside_quiet_hours_even_before_work_end():
    settings = sanitize_proactive_settings({"timezone": "UTC", "quiet_start": "17:00"})
    assert brief_due_day(at("16:59"), settings) == DAY
    assert brief_due_day(at("17:30"), settings) is None


def test_empty_work_days_means_no_brief():
    settings = sanitize_proactive_settings({"timezone": "UTC", "work_days": []})
    assert brief_due_day(at("09:00"), settings) is None


# ── 夹具 ────────────────────────────────────────────────────────────────────


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    save_proactive_settings(path, {"timezone": "UTC"})
    clock = SimpleNamespace(now=at("07:00"))
    service = MatterSuggestionService(MatterRepository(path), clock_ms=lambda: clock.now)
    matters = {
        name: service.create_matter(
            {"title": title, "status": "active", "priority": priority},
            idempotency_key=f"seed-{name}", source="desktop_ui",
        )["matter"]
        for name, title, priority in (
            ("a", "年度合同续签", "p1"),
            ("b", "机房搬迁", "p0"),
        )
    }
    events: list[str] = []
    monkeypatch.setattr(worker_mod, "safe_publish", lambda name, data=None, **_: events.append(data["scope"]))
    worker = ProactiveWorker(path, clock_ms=lambda: clock.now)
    return SimpleNamespace(path=path, clock=clock, service=service, m=matters, worker=worker, events=events)


def _suggest(env, title: str, *, urgency="later", matter="a", kind="task") -> int:
    values = {
        "kind": kind, "found_by": "triage", "source_kind": "email",
        "dedupe_key": f"t:{title}", "title": title, "urgency": urgency,
        "next_step": f"{title}的下一步",
    }
    if kind == "task":
        values["matter_public_id"] = env.m[matter]["public_id"]
    else:
        values["new_matter_title"] = title
    return int(env.service.create_or_merge_suggestion(**values)["suggestion"]["id"])


def _item(env, title: str, *, due_at=None, matter="a") -> int:
    public_id = env.m[matter]["public_id"]
    version = env.service.get_matter(public_id)["matter"]["version"]
    return int(
        env.service.create_item(
            public_id, {"kind": "action", "title": title, "due_at": due_at},
            expected_version=version, idempotency_key=f"item-{title}", source="desktop_ui", actor=USER,
        )["item"]["id"]
    )


def _proposal(env, *, matter="a", created_at, summary="合同条款更新") -> int:
    with sqlite3.connect(env.path) as conn:
        return int(
            conn.execute(
                "INSERT INTO matter_update (matter_id, review_status, summary, anchored_matter_version, "
                "created_by_kind, created_at) VALUES (?, 'pending', ?, 1, 'agent', ?)",
                (env.m[matter]["id"], summary, created_at),
            ).lastrowid
        )


def _dispatch(env, item_id: int, *, awaiting_since: int, matter="a") -> int:
    with sqlite3.connect(env.path) as conn:
        return int(
            conn.execute(
                "INSERT INTO matter_item_dispatch (matter_id, item_id, state, executor_kind, executor_id, "
                "exec_profile, created_by_kind, dispatched_at, awaiting_since, created_at, updated_at) "
                "VALUES (?, ?, 'awaiting_input', 'agent', 'matter_followup', 'propose_only', 'user', ?, ?, ?, ?)",
                (env.m[matter]["id"], item_id, awaiting_since, awaiting_since, awaiting_since, awaiting_since),
            ).lastrowid
        )


def _attention(env, kind: str, *, matter="a") -> None:
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            "INSERT INTO matter_attention (matter_id, kind, subject_key, severity, why, first_opened_at, "
            "last_observed_at) VALUES (?, ?, ?, 'info', '虚构', 1, 1)",
            (env.m[matter]["id"], kind, f"{kind}:1"),
        )


def _output(env, *, now=None, deferred=0) -> dict:
    return build_brief_output(env.path, SETTINGS, now_ms=now or at("08:30"), day=DAY, deferred=deferred)


# ── 生成：一天一份、补生成、不补前一天 ─────────────────────────────────────


@pytest.mark.asyncio
async def test_startup_backfills_today_once_and_never_yesterday(env):
    env.clock.now = at("19:00", "2027-01-17")  # 周日晚上开着
    await env.worker.tick()
    env.clock.now = at("15:00")  # 周一下午才再打开
    await env.worker.tick()
    env.clock.now = at("15:01")
    await env.worker.tick()
    briefs = [r for r in _all_runs(env) if r["kind"] == "brief"]
    assert [(b["local_day"], b["slot_key"], b["status"]) for b in briefs] == [(DAY, f"brief:{DAY}", "ok")]
    assert env.events.count("brief") == 1


@pytest.mark.asyncio
async def test_missed_whole_window_writes_nothing(env):
    env.clock.now = at("18:30")
    await env.worker.tick()
    assert [r for r in _all_runs(env) if r["kind"] == "brief"] == []


@pytest.mark.asyncio
async def test_brief_notification_fields(env):
    _suggest(env, "回复法务", urgency="now")
    env.clock.now = at("08:30")  # 工作时段之前，不在免打扰
    await env.worker.tick()
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        [note] = conn.execute("SELECT * FROM notification").fetchall()
    assert (note["source"], note["category"], note["severity"], note["title"]) == (
        "proactive.brief", "results", "info", "今天的简报"
    )
    assert note["body"] == "需要我 0 件 · 助手建议 1 条 · 今天到期 0 件"
    assert json.loads(note["payload_json"]) == {
        "link": {"type": "route", "to": "/today"}, "proactive": {"kind": "brief"}
    }


def _all_runs(env) -> list[dict]:
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM proactive_run ORDER BY id")]


# ── 聚合 ────────────────────────────────────────────────────────────────────


def test_counts(env):
    _suggest(env, "回复法务", urgency="now")
    later = _suggest(env, "整理纪要")
    env.service.later_suggestion(later, later_until_ms=at("08:00"), actor=USER)  # 已到期，照样算
    hidden = _suggest(env, "下周再说")
    env.service.later_suggestion(hidden, later_until_ms=at("12:00"), actor=USER)  # 未到期，不算
    _item(env, "今天交", due_at=at("17:00"))
    _item(env, "昨天就该交", due_at=at("17:00", "2027-01-17"))
    _item(env, "明天交", due_at=at("17:00", "2027-01-19"))
    done = _item(env, "已经交了", due_at=at("10:00"))
    env.service.update_item(
        env.m["a"]["public_id"], done, {"status": "done"},
        expected_version=env.service.get_matter(env.m["a"]["public_id"])["matter"]["version"],
        idempotency_key="done", source="desktop_ui", actor=USER,
    )
    _proposal(env, created_at=at("07:00"))
    _attention(env, "needs_review")  # 同事项已有待审提案，D1 去掉
    _attention(env, "deadline_near", matter="b")
    item = _item(env, "等回答", matter="b")
    _dispatch(env, item, awaiting_since=at("07:30"), matter="b")
    counts = _output(env, deferred=2)["counts"]
    assert counts == {
        "decisions_waiting": 3,
        "suggestions_open": 2,
        "due_today": 1,
        "overdue": 1,
        "deferred": 2,
    }


def test_due_today_and_overdue_are_counted_apart(env):
    late_p1 = _item(env, "上周就该交", due_at=at("17:00", "2027-01-11"))
    today_p1_early = _item(env, "今早交", due_at=at("07:00"))
    today_p0_late = _item(env, "今晚交", due_at=at("20:00"), matter="b")
    _item(env, "今天下午交", due_at=at("15:00"))
    _item(env, "明天交", due_at=at("09:00", "2027-01-19"))
    output = _output(env)
    assert (output["counts"]["due_today"], output["counts"]["overdue"]) == (3, 1)
    # 第二顺位：p0 在前，其余先到期的在前（已逾期的最早）
    assert [t["item_id"] for t in output["top"]] == [today_p0_late, late_p1, today_p1_early]


def test_top_tiers_in_order(env):
    today = _suggest(env, "今天内看看", urgency="today")
    _proposal(env, created_at=at("06:00"))
    _item(env, "昨天就该交", due_at=at("17:00", "2027-01-17"))
    now_id = _suggest(env, "立刻回复", urgency="now")
    top = _output(env)["top"]
    assert top == [
        {"type": "suggestion", "suggestion_id": now_id},
        {"type": "due", "matter_public_id": env.m["a"]["public_id"], "item_id": top[1]["item_id"]},
        {"type": "decision", "card_id": top[2]["card_id"]},
    ]
    assert top[2]["card_id"].startswith("proposal:")
    assert {"type": "suggestion", "suggestion_id": today} not in top


def test_due_tier_puts_p0_first_then_oldest(env):
    _item(env, "p1 早到期", due_at=at("06:00"))
    _item(env, "p0 晚到期", due_at=at("16:00"), matter="b")
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter SET due_at=? WHERE id=?", (at("12:00"), env.m["a"]["id"]))
    top = _output(env)["top"]
    assert [(t["matter_public_id"], t["item_id"] is None) for t in top] == [
        (env.m["b"]["public_id"], False),
        (env.m["a"]["public_id"], False),
        (env.m["a"]["public_id"], True),
    ]


def test_decision_tier_oldest_first_and_today_suggestions_last(env):
    item = _item(env, "等回答")
    dispatch = _dispatch(env, item, awaiting_since=at("05:00"))
    proposal = _proposal(env, created_at=at("06:00"))
    today = _suggest(env, "今天内看看", urgency="today")
    _suggest(env, "可以等", urgency="later")
    assert _output(env)["top"] == [
        {"type": "decision", "card_id": f"dispatch:{dispatch}"},
        {"type": "decision", "card_id": f"proposal:{proposal}"},
        {"type": "suggestion", "suggestion_id": today},
    ]


def test_top_has_no_duplicates_and_at_most_three(env):
    for index in range(5):
        _suggest(env, f"急事{index}", urgency="now")
    top = _output(env)["top"]
    assert len(top) == 3 and len({json.dumps(t, sort_keys=True) for t in top}) == 3


# ── 读取 ────────────────────────────────────────────────────────────────────


def _store_brief(env, output: dict) -> int:
    run_id = runs.start_run(env.path, kind="brief", local_day=DAY, now_ms=at("08:30"), slot_key=f"brief:{DAY}")
    runs.finish_run(env.path, run_id, status="ok", now_ms=at("08:31"), output=output)
    return run_id


def test_read_resolves_current_titles_and_drops_gone_sources(env):
    keep = _suggest(env, "回复法务", urgency="now")
    gone = _suggest(env, "签字", urgency="now")
    proposal = _proposal(env, created_at=at("06:00"))
    item = _item(env, "交报价", due_at=at("12:00"))
    output = _output(env)
    output["top"] = [
        {"type": "suggestion", "suggestion_id": keep},
        {"type": "suggestion", "suggestion_id": gone},
        {"type": "decision", "card_id": f"proposal:{proposal}"},
        {"type": "due", "matter_public_id": env.m["a"]["public_id"], "item_id": item},
        {"type": "due", "matter_public_id": env.m["b"]["public_id"], "item_id": None},
    ]
    run_id = _store_brief(env, output)
    env.service.decline_suggestion(gone, actor=USER)
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter_item SET title='交报价（改）' WHERE id=?", (item,))
    data = read_brief(env.path, DAY, now_ms=at("09:00"))
    assert (data["run_id"], data["generated_at_ms"], data["seen_at_ms"]) == (run_id, at("08:31"), None)
    assert data["counts"] == output["counts"]
    a = env.m["a"]
    assert data["top"] == [
        {
            "type": "suggestion", "ref": f"suggestion:{keep}", "title": "回复法务",
            "next_step": "回复法务的下一步", "matter_public_id": a["public_id"],
            "matter_title": "年度合同续签", "matter_builtin": None, "due_at_ms": None, "urgency": "now",
        },
        {
            "type": "decision", "ref": f"proposal:{proposal}", "title": "合同条款更新",
            "next_step": None, "matter_public_id": a["public_id"], "matter_title": "年度合同续签", "matter_builtin": None,
            "due_at_ms": None, "urgency": None,
        },
        {
            "type": "due", "ref": f"item:{a['public_id']}:{item}", "title": "交报价（改）",
            "next_step": None, "matter_public_id": a["public_id"], "matter_title": "年度合同续签", "matter_builtin": None,
            "due_at_ms": at("12:00"), "urgency": None,
        },
    ]


def test_read_drops_later_suggestions_until_due_and_closed_matters(env):
    later = _suggest(env, "放一边的")
    on_closed = _suggest(env, "归档事项上的", matter="b")
    output = _output(env)
    output["top"] = [
        {"type": "suggestion", "suggestion_id": later},
        {"type": "suggestion", "suggestion_id": on_closed},
    ]
    _store_brief(env, output)
    env.service.later_suggestion(later, later_until_ms=at("10:00"), actor=USER)
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter SET archived_at=1 WHERE id=?", (env.m["b"]["id"],))
    assert read_brief(env.path, DAY, now_ms=at("09:00"))["top"] == []
    assert [t["ref"] for t in read_brief(env.path, DAY, now_ms=at("10:00"))["top"]] == [
        f"suggestion:{later}"
    ]


def test_read_without_a_finished_brief(env):
    empty = {"local_day": DAY, "run_id": None, "generated_at_ms": None, "seen_at_ms": None, "counts": None, "top": []}
    assert read_brief(env.path, DAY, now_ms=at("09:00")) == empty
    runs.start_run(env.path, kind="brief", local_day=DAY, now_ms=at("08:30"), slot_key=f"brief:{DAY}")
    assert read_brief(env.path, DAY, now_ms=at("09:00")) == empty  # 没收尾的行也不算


def test_seen_keeps_the_first_time_and_only_for_briefs(env):
    run_id = _store_brief(env, _output(env))
    assert runs.mark_brief_seen(env.path, run_id, at("09:00")) == at("09:00")
    assert runs.mark_brief_seen(env.path, run_id, at("09:05")) == at("09:00")
    assert read_brief(env.path, DAY, now_ms=at("09:10"))["seen_at_ms"] == at("09:00")
    other = runs.start_run(env.path, kind="check_in", local_day=DAY, now_ms=at("09:00"))
    assert runs.mark_brief_seen(env.path, other, at("09:00")) is None
    assert runs.mark_brief_seen(env.path, 999, at("09:00")) is None


def test_deferred_counts_only_rows_since_the_last_brief(env):
    def run(kind, deferred, when):
        run_id = runs.start_run(env.path, kind=kind, local_day=DAY, now_ms=when)
        runs.finish_run(env.path, run_id, status="ok", now_ms=when, output={"delivery": "x", "deferred": deferred})

    run("direct", 1, at("07:00", "2027-01-15"))  # 上一份简报之前
    prev = runs.start_run(env.path, kind="brief", local_day="2027-01-15", now_ms=at("08:30", "2027-01-15"))
    run("direct", 1, at("19:00", "2027-01-15"))
    run("check_in", 1, at("11:30", "2027-01-15"))
    run("check_in", 0, at("14:00", "2027-01-15"))
    run("quick_add", 1, at("15:00", "2027-01-15"))  # 不是查看或直达，不算
    assert prev is not None
    # 新简报在写自己那一行之前取数
    assert runs.deferred_since_last_brief(env.path) == 2
