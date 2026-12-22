"""主动层的度量和状态（阶段 2 契约第 11 节、9.4）：`src/proactive/metrics.py`。

钉这些行为：四个指标的算法；分母为 0 时为 null；窗口天数；按设置时区切日界；状态接口的
各项来源。测试数据全部虚构。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

import pytest

from src.mail.sync_store import SyncStore
from src.notify.center import NotifyCenter
from src.proactive import runs
from src.proactive.metrics import build_metrics, build_status, next_check_in_at
from src.proactive.settings import sanitize_proactive_settings

DAY = "2027-01-18"  # 周一
PREV = "2027-01-17"
UTC = sanitize_proactive_settings({"timezone": "UTC"})
LA = sanitize_proactive_settings({"timezone": "America/Los_Angeles"})


def at(hhmm: str, day: str = DAY) -> int:
    return int(datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc).timestamp() * 1000)


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO matter (public_id, title, created_at, updated_at) VALUES ('MAT-0001', '示例', 1, 1)"
        )
    return path


def _run(db, kind, day, *, status="ok", reason=None, cost=None, source=None, when=None, error=None):
    run_id = runs.start_run(db, kind=kind, local_day=day, now_ms=when or at("10:00", day))
    runs.finish_run(
        db, run_id, status=status, reason=reason, now_ms=when or at("10:00", day),
        cost_usd=cost, cost_source=source, error_code=error,
    )
    return run_id


def _suggestion(db, state, *, created_at, resolved_at=None, found_by="triage", key=None):
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO matter_suggestion (kind, state, found_by, title, new_matter_title, source_kind, "
            "dedupe_key, later_until, resolved_at, created_at, updated_at) "
            "VALUES ('matter', ?, ?, '虚构', '虚构', 'email', ?, ?, ?, ?, ?)",
            (state, found_by, key or f"k:{state}:{created_at}:{resolved_at}",
             created_at if state == "later" else None, resolved_at, created_at, created_at),
        )


def _intake(db, ref, *, created_at, state="done", verdict="ignore", verdict_by="rule"):
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, occurred_at, state, verdict, "
            "verdict_by, created_at, updated_at) VALUES ('email', ?, ?, ?, ?, ?, ?, ?, ?)",
            (str(ref), f"email:{ref}", created_at, state, verdict, verdict_by, created_at, created_at),
        )


def _notify(db, when, key, source="proactive.direct"):
    NotifyCenter(str(db), clock_ms=lambda: when).publish(
        category="action_required", source=source, title="虚构", dedupe_key=key
    )


def test_empty_window_has_null_rates_and_one_row_per_day(db):
    data = build_metrics(db, UTC, now_ms=at("12:00"), days=3)
    assert data["timezone"] == "UTC"
    assert [d["local_day"] for d in data["days"]] == [DAY, PREV, "2027-01-16"]
    assert data["window"] == {"adoption_rate": None, "started": 0, "declined": 0, "skip_rate": None}
    assert data["days"][0]["notification_limit"] == 6 and data["days"][0]["budget_usd"] == 20.0


def test_adoption_rate_counts_only_triage_and_leaves_expired_out(db):
    for _ in range(3):
        _suggestion(db, "started", created_at=at("09:00", PREV), resolved_at=at("10:00"))
    _suggestion(db, "declined", created_at=at("09:00", PREV), resolved_at=at("11:00", PREV))
    _suggestion(db, "expired", created_at=at("09:00", PREV), resolved_at=at("11:00"))
    _suggestion(db, "declined", created_at=at("09:00"), resolved_at=at("11:00"), found_by="quick_add")
    _suggestion(db, "started", created_at=at("09:00", "2027-01-10"), resolved_at=at("09:00", "2027-01-10"))
    _suggestion(db, "pending", created_at=at("09:00"))
    data = build_metrics(db, UTC, now_ms=at("12:00"), days=2)
    today, prev = data["days"]
    assert (today["suggestions_started"], today["suggestions_declined"], today["suggestions_expired"]) == (3, 0, 1)
    assert (prev["suggestions_declined"], prev["suggestions_created"]) == (1, 5)
    assert today["suggestions_created"] == 1  # quick_add 不算
    assert data["window"]["adoption_rate"] == pytest.approx(0.75)
    assert (data["window"]["started"], data["window"]["declined"]) == (3, 1)


def test_adoption_rate_leaves_out_automatic_starts_and_organize_proposals(db):
    _suggestion(db, "started", created_at=at("09:00"), resolved_at=at("10:00"), key="by-user")
    _suggestion(db, "started", created_at=at("09:00"), resolved_at=at("10:00"), key="by-assistant")
    for state in ("started", "declined"):
        _suggestion(db, state, created_at=at("09:00"), resolved_at=at("10:00"), key=f"organize:{state}")
    with sqlite3.connect(db) as conn:
        matter_id = conn.execute(
            "INSERT INTO matter (public_id, title, created_at, updated_at) VALUES ('MAT-9', '虚构', 1, 1)"
        ).lastrowid
        conn.execute(
            "UPDATE matter_suggestion SET kind='organize', matter_id=? WHERE dedupe_key LIKE 'organize:%'",
            (matter_id,),
        )
        item_id = conn.execute(
            "INSERT INTO matter_item (matter_id, kind, title, created_by_kind, created_at, updated_at) "
            "VALUES (?, 'action', '虚构', 'system', 1, 1)", (matter_id,),
        ).lastrowid
        conn.execute(
            "UPDATE matter_suggestion SET started_item_id=? WHERE dedupe_key='by-assistant'", (item_id,)
        )
    data = build_metrics(db, UTC, now_ms=at("12:00"), days=1)
    assert data["days"][0]["suggestions_created"] == 2
    assert (data["window"]["started"], data["window"]["declined"]) == (1, 0)


def test_notifications_per_day_and_costs(db):
    _notify(db, at("09:00"), "a")
    _notify(db, at("09:30"), "b", source="proactive.brief")
    _notify(db, at("09:31"), "b", source="proactive.brief")  # 计次，不加行
    _notify(db, at("10:00"), "c", source="matter")
    _notify(db, at("09:00", PREV), "d")
    _run(db, "triage", DAY, cost=0.25, source="catalog")
    _run(db, "triage", DAY, cost=0.5, source="fallback")
    _run(db, "triage", DAY, status="failed", cost=0.0, error="E_LLM_CALL")
    _run(db, "quick_add", DAY, cost=0.5, source="fallback")
    today, prev = build_metrics(db, UTC, now_ms=at("12:00"), days=2)["days"]
    assert (today["notifications_sent"], prev["notifications_sent"]) == (2, 1)
    assert today["proactive_cost_usd"] == pytest.approx(0.75)
    assert today["quick_add_cost_usd"] == pytest.approx(0.5)
    assert today["fallback_charged_calls"] == 1  # 只算计入主动预算的
    assert prev["proactive_cost_usd"] == 0


def test_skip_rate_only_counts_check_ins(db):
    _run(db, "check_in", DAY)
    _run(db, "check_in", DAY, status="skipped", reason="no_change")
    _run(db, "check_in", PREV, status="skipped", reason="no_change")
    _run(db, "check_in", PREV, status="failed", error="E_ORPHANED")
    _run(db, "triage", DAY, status="skipped", reason="nothing_queued")
    data = build_metrics(db, UTC, now_ms=at("12:00"), days=2)
    today, prev = data["days"]
    assert (today["check_ins"], today["check_ins_skipped_no_change"]) == (2, 1)
    assert (prev["check_ins"], prev["check_ins_skipped_no_change"]) == (1, 1)
    assert data["window"]["skip_rate"] == pytest.approx(2 / 3)


def test_intake_counts(db):
    _intake(db, 1, created_at=at("09:00"))
    _intake(db, 2, created_at=at("09:01"), verdict="suggest_task", verdict_by="model")
    _intake(db, 3, created_at=at("09:02"), verdict="attach", verdict_by="rule")
    _intake(db, 4, created_at=at("09:03"), state="queued", verdict=None, verdict_by=None)
    [today] = build_metrics(db, UTC, now_ms=at("12:00"), days=1)["days"]
    assert (today["intakes_recorded"], today["intakes_ignored_by_rule"], today["intakes_triaged_by_model"]) == (
        4, 1, 1
    )


def test_day_boundaries_follow_the_settings_timezone(db):
    # 洛杉矶 1 月是 UTC-8：UTC 07:59 还是前一天，08:00 起是当天
    _notify(db, at("07:59"), "late")
    _notify(db, at("08:00"), "early")
    _suggestion(db, "started", created_at=at("07:00"), resolved_at=at("07:59"))
    data = build_metrics(db, LA, now_ms=at("20:00"), days=2)
    assert data["timezone"] == "America/Los_Angeles"
    today, prev = data["days"]
    assert today["local_day"] == DAY
    assert (today["notifications_sent"], prev["notifications_sent"]) == (1, 1)
    assert (today["suggestions_started"], prev["suggestions_started"]) == (0, 1)
    # proactive_run 按写入时记下的 local_day 归日，不回算
    _run(db, "triage", PREV, cost=0.1, source="catalog", when=at("09:00"))
    assert build_metrics(db, LA, now_ms=at("20:00"), days=2)["days"][1]["proactive_cost_usd"] == pytest.approx(0.1)


# ── 状态 ────────────────────────────────────────────────────────────────────


def test_status_reports_budget_triage_notifications_and_brief(db):
    _run(db, "triage", DAY, cost=0.5, source="fallback", when=at("09:00"))
    _run(db, "triage", DAY, status="failed", error="E_UPSTREAM", when=at("09:10"))
    runs.record_blocked_once(db, kind="triage", local_day=DAY, reason="budget", now_ms=at("09:20"))
    _intake(db, 1, created_at=at("09:00"), state="queued", verdict=None, verdict_by=None)
    _notify(db, at("09:30"), "a")
    brief = runs.start_run(db, kind="brief", local_day=DAY, now_ms=at("08:30"), slot_key=f"brief:{DAY}")
    data = build_status(db, UTC, now_ms=at("10:00"))
    assert data["brief"] == {"run_id": None, "generated_at_ms": None}  # 还在生成
    runs.finish_run(db, brief, status="ok", now_ms=at("08:31"), output={"v": 1})
    data = build_status(db, UTC, now_ms=at("10:00"))
    assert data == {
        "paused": False,
        "timezone": "UTC",
        "local_day": DAY,
        "zone": "work",
        "budget": {"limit_usd": 20.0, "spent_usd": 0.5, "blocked": True, "fallback_charged_calls": 1},
        "notifications": {"limit": 6, "sent": 1},
        "triage": {
            "queued": 1,
            "failed_today": 1,
            "last_run_at_ms": at("09:20"),
            "last_status": "blocked",
            "last_error_code": None,
        },
        "brief": {"run_id": brief, "generated_at_ms": at("08:31")},
        "next_check_in_at_ms": at("11:30"),
        "task_budget": {"limit_usd": 30.0, "spent_usd": 0.0},
    }
    json.dumps(data)


def test_next_check_in_skips_to_the_next_work_day():
    assert next_check_in_at(at("16:31"), UTC) == at("11:30", "2027-01-19")
    friday = "2027-01-22"
    assert next_check_in_at(at("17:00", friday), UTC) == at("11:30", "2027-01-25")
    assert next_check_in_at(at("10:00"), sanitize_proactive_settings({"timezone": "UTC", "work_days": []})) is None
