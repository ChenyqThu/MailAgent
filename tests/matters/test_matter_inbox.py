"""收集箱：第一次用到时建且全库一行；事项一级的改动一律拒绝；不算「一个事项」的地方都不列它；
任务一级的地方照常包含它的任务。

「不列它」的用例都带一个条件完全相同的普通事项作对照，防止因为别的条件没命中而假通过。
全程临时库，数据虚构。
"""

from __future__ import annotations

import json
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.routers.matters import get_matter_service
from src.calendar_sync.agenda import _matter_entries
from src.contacts.repository import list_contact_matters
from src.decisions.read_model import build_decisions
from src.mail.new_watcher import NewWatcher
from src.mail.sync_store import SyncStore
from src.matters.attention import AttentionService
from src.matters.intake import OPEN_MATTER_SQL
from src.matters.repository import MatterRepository
from src.matters.service import MatterError, MatterService
from src.matters.worker import MatterAgendaWorker
from src.proactive.brief import build_brief_output
from src.proactive.settings import load_proactive_settings
from src.reports.matter_data import fetch_matter_briefs
from src.search.intent import interpret
from src.search.sources import _matter_records, search_matters
from tests.decisions.closure_flow import DAY_MS, HOUR_MS, Flow


@pytest.fixture
def flow(tmp_path) -> Flow:
    return Flow(tmp_path)


def _inbox(flow: Flow) -> str:
    return str(flow.service.open_inbox(source="desktop_ui")["matter"]["public_id"])


def _refused(code: str, fn, *args, **kwargs) -> MatterError:
    with pytest.raises(MatterError) as exc:
        fn(*args, **kwargs)
    assert exc.value.code == code
    return exc.value


# ── 建 ───────────────────────────────────────────────────────────────────────


def test_inbox_is_created_on_first_use_and_reused(flow):
    assert flow.service.list_matters(filters={}, cursor=None, limit=10, sort="updated_at")[
        "inbox"
    ] is None

    first = flow.service.open_inbox(source="desktop_ui")
    again = flow.service.open_inbox(source="mcp")

    assert first["matter"]["builtin"] == "inbox"
    assert first["matter"]["title"] == "Inbox"
    assert first["matter"]["status"] == "active"
    assert not first["matter"]["agent_enabled"] and first["matter"]["schedule_json"] is None
    assert again["matter"] == first["matter"]
    assert [e["kind"] for e in flow.events(first["matter"]["public_id"])] == ["matter_created"]


def test_concurrent_first_use_creates_one_row(flow):
    def open_once(_):
        service = MatterService(MatterRepository(flow.db))
        return service.open_inbox(source="desktop_ui")["matter"]["public_id"]

    with ThreadPoolExecutor(max_workers=8) as pool:
        ids = set(pool.map(open_once, range(16)))

    assert len(ids) == 1
    with flow.service.repository.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM matter WHERE builtin='inbox'").fetchone()[0] == 1


# ── 拒绝 ─────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "patch",
    [
        {"title": "杂事"},
        {"status": "done"},
        {"status": "waiting"},
        {"health": "at_risk"},
        {"priority": "p0"},
        {"goal": "清空"},
        {"background": "说明"},
        {"goal_checks": [{"text": "清空"}]},
        {"due_at": 1_800_000_000_000},
        {"tags": ["杂事"]},
        {"waiting_context": {"note": "等人"}},
        {"agent_enabled": True},
        {"matter_instructions": "每天看一遍"},
        {"schedule_json": None},
    ],
)
def test_inbox_fields_cannot_be_changed(flow, patch):
    pid = _inbox(flow)
    before = flow.service.get_matter(pid)["matter"]
    _refused(
        "E_INVALID_STATE", flow.service.patch_matter, pid, patch,
        expected_version=before["version"], **flow._mutation("patch"),
    )
    assert flow.service.get_matter(pid)["matter"] == before


@pytest.mark.parametrize("operation", ["archive", "reopen", "trash", "restore", "permanently_delete"])
def test_inbox_cannot_be_archived_or_deleted(flow, operation):
    pid = _inbox(flow)
    error = _refused(
        "E_INVALID_STATE", getattr(flow.service, operation), pid,
        expected_version=flow.version(pid), **flow._mutation(operation),
    )
    assert "inbox" in error.message
    assert flow.service.get_matter(pid)["matter"]["builtin"] == "inbox"


def test_inbox_cannot_have_a_followup_plan_or_run(flow):
    pid = _inbox(flow)
    _refused(
        "E_INVALID_STATE", flow.service.mutate_followup, pid, "set_enabled", {"enabled": True},
        expected_version=flow.version(pid), **flow._mutation("followup"),
    )
    _refused("E_INVALID_STATE", flow.service.enqueue_run, pid, **flow._mutation("run"))


def test_inbox_cannot_be_related_to_a_matter_from_either_side(flow):
    inbox, other = _inbox(flow), flow.matter("年会筹备")
    for source, target in ((inbox, other), (other, inbox)):
        _refused(
            "E_INVALID_STATE", flow.service.create_relation, source, {"target_public_id": target},
            expected_version=flow.version(source), **flow._mutation("relation"),
        )


# ── 不算一个事项 ─────────────────────────────────────────────────────────────


def _pair(flow: Flow) -> tuple[str, str]:
    """收集箱和一个普通事项，两边各一条同样的任务。"""
    inbox, matter = _inbox(flow), flow.matter("年会筹备")
    for pid in (inbox, matter):
        flow.item(pid, "预订场地")
    return inbox, matter


def test_matter_list_returns_the_inbox_separately(flow):
    inbox, matter = _pair(flow)
    done = flow.item(inbox, "已经做完的")
    flow.patch_item(inbox, done, {"status": "done"})

    for filters in ({}, {"status": "active"}, {"q": "预订场地"}, {"q": "场地"}, {"q": inbox}):
        result = flow.service.list_matters(
            filters=filters, cursor=None, limit=10, sort="updated_at"
        )
        assert inbox not in [m["public_id"] for m in result["items"]], filters
        assert result["total"] == len(result["items"]), filters
        assert result["inbox"]["matter"]["public_id"] == inbox
        assert result["inbox"]["open_item_count"] == 1
    listed = flow.service.list_matters(
        filters={"q": "预订场地"}, cursor=None, limit=10, sort="updated_at"
    )
    assert [m["public_id"] for m in listed["items"]] == [matter]


def test_matter_list_api_exposes_inbox_and_builtin(flow):
    app.dependency_overrides[verify_cf_access] = lambda: {"email": "local"}
    app.dependency_overrides[get_matter_service] = lambda: flow.service
    try:
        client = TestClient(app)
        assert client.get("/api/matters").json()["data"]["inbox"] is None
        opened = client.post("/api/matters/inbox").json()["data"]
        assert opened["matter"]["builtin"] == "inbox" and opened["open_item_count"] == 0
        pid = opened["matter"]["public_id"]
        flow.item(pid, "预订场地")
        listed = client.get("/api/matters").json()["data"]
        assert listed["items"] == []
        assert listed["inbox"]["matter"]["public_id"] == pid
        assert listed["inbox"]["open_item_count"] == 1
        assert client.get(f"/api/matters/{pid}").json()["data"]["matter"]["builtin"] == "inbox"
        refused = client.post(
            f"/api/matters/{pid}/archive",
            json={"mutation": {
                "source": "desktop_ui", "idempotency_key": "a", "expected_version": 2,
            }},
        )
        assert refused.json()["error"]["code"] == "E_INVALID_STATE"
    finally:
        app.dependency_overrides.clear()


def test_search_and_duplicate_check_skip_the_inbox(flow):
    inbox, matter = _pair(flow)
    with flow.service.repository.connect() as conn:
        assert [r["public_id"] for r in _matter_records(conn)] == [matter]
        intent = interpret("预订场地", now=datetime.now(timezone.utc))
        assert len(search_matters(conn, intent, None)) == 1
        assert conn.execute("SELECT COUNT(*) FROM matter_search_document").fetchone()[0] == 1
    flow.service.rebuild_all_search_documents()
    with flow.service.repository.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM matter_search_document").fetchone()[0] == 1
    candidates = flow.service.duplicate_candidates({"title": "Inbox 预订场地 年会筹备"})
    assert inbox not in str(candidates)


def _add_person(flow: Flow, pid: str, email: str) -> None:
    flow.service.create_stakeholder(
        pid, {"display_name": "Amy", "email_normalized": email},
        expected_version=flow.version(pid), **flow._mutation("person"),
    )


def test_stakeholder_matching_and_contact_matters_skip_the_inbox(flow):
    inbox, matter = _pair(flow)
    for pid in (inbox, matter):
        _add_person(flow, pid, "amy@example.test")
    worker = MatterAgendaWorker(repository=flow.service.repository, sync_store=None)
    assert worker._open_matters_for_emails(["amy@example.test"]) == {
        matter: ["amy@example.test"]
    }
    with flow.service.repository.connect() as conn:
        contact_id = conn.execute(
            "SELECT contact_id FROM matter_stakeholder WHERE contact_id IS NOT NULL LIMIT 1"
        ).fetchone()[0]
        assert [m["public_id"] for m in list_contact_matters(conn, contact_id)] == [matter]


def test_triage_catalog_and_intake_rules_skip_the_inbox(flow):
    _, matter = _pair(flow)
    with flow.service.repository.connect() as conn:
        rows = conn.execute(f"SELECT public_id FROM matter m WHERE {OPEN_MATTER_SQL}").fetchall()
    assert [row[0] for row in rows] == [matter]


@pytest.mark.asyncio
async def test_resource_lookups_and_thread_subscription_skip_the_inbox(flow):
    inbox, matter = _pair(flow)
    for pid in (inbox, matter):
        flow.service.add_resource(
            pid,
            {
                "provider": "mailagent", "external_key": "thread:t-1", "kind": "thread",
                "sub_state": "active",
            },
            expected_version=flow.version(pid), **flow._mutation("thread"),
        )
    links = flow.service.lookup_resource_links("mailagent", ["thread:t-1"])["thread:t-1"]
    assert [link["public_id"] for link in links] == [matter]

    watcher = NewWatcher.__new__(NewWatcher)
    watcher.sync_store = SimpleNamespace(db_path=flow.db)
    await watcher._maybe_link_matter_thread_subscriptions(
        SimpleNamespace(thread_id="t-1", subject="回复"), 99
    )
    keys = {
        pid: [r["resource"]["external_key"] for r in flow.service.list_resources(pid)]
        for pid in (inbox, matter)
    }
    assert "email:99" in keys[matter] and "email:99" not in keys[inbox]


def test_report_data_skips_the_inbox(flow):
    inbox, matter = _pair(flow)
    flow.sql("UPDATE matter SET status='active' WHERE builtin IS NULL")
    now = datetime.fromtimestamp(flow.now / 1000, timezone.utc)
    briefs = fetch_matter_briefs(flow.db, now - timedelta(days=1), now + timedelta(days=1))
    assert [b.title for b in briefs] == ["年会筹备"]


def test_inbox_tasks_get_close_proposals_like_any_other(flow):
    inbox, matter = _inbox(flow), flow.matter("年会筹备")
    items = {pid: flow.item(pid, "预订场地") for pid in (inbox, matter)}
    for pid, item in items.items():
        flow.settle(pid, item)
    assert sorted(flow.candidate_items()) == sorted(items.values())


def test_followup_schedule_never_fires_for_the_inbox(flow):
    _, matter = _pair(flow)
    schedule = {
        "kind": "schedule", "timezone": "UTC", "anchor": "2026-12-01",
        "rule": {
            "freq": "daily", "interval": 1, "weekdays": [1], "monthMode": "date", "monthDay": 1,
            "ordinal": 1, "weekday": 1, "hour": 9, "minute": 0, "clamp": False,
        },
    }
    flow.sql("UPDATE matter SET schedule_json=?", (json.dumps(schedule),))
    nine_utc = int(datetime(2026, 12, 16, 9, 1, tzinfo=timezone.utc).timestamp() * 1000)
    worker = MatterAgendaWorker(
        repository=flow.service.repository, sync_store=SyncStore(flow.db), clock_ms=lambda: nine_utc
    )
    assert worker._schedule_tick() == {flow.matter_id(matter)}


# ── 任务一级照常 ─────────────────────────────────────────────────────────────


def _decision_refs(flow: Flow) -> dict[str, list[str]]:
    data = build_decisions(
        sync_db_path=flow.db, chat_db_path=flow.db + ".none", custom_agents_enabled=False,
        now_ms=flow.now,
    )
    refs: dict[str, list[str]] = {}
    for item in data["items"]:
        refs.setdefault(item["kind"], []).append((item.get("matter") or {}).get("public_id"))
    return refs


def test_overdue_inbox_task_raises_a_signal_and_shows_as_due(flow):
    inbox = _inbox(flow)
    flow.item(inbox, "交房租", due_at=flow.now - 2 * DAY_MS)
    soon = flow.item(inbox, "预订场地", due_at=flow.now + HOUR_MS)
    attention = AttentionService(flow.service.repository, clock_ms=lambda: flow.now)
    attention.reconcile()

    signals = attention.list_attention(state="open")
    assert [(s["kind"], s["matter"]["public_id"]) for s in signals] == [("action_overdue", inbox)]

    now = datetime.fromtimestamp(flow.now / 1000, timezone.utc)
    entries = _matter_entries(
        db_path=flow.db, window_start=now, window_end=now + timedelta(days=1)
    )
    assert [e["title"] for e in entries] == ["预订场地"]

    output = build_brief_output(
        flow.db, load_proactive_settings(flow.db), now_ms=flow.now, day="2026-12-14", deferred=0
    )
    assert str(soon) in str(output) and inbox in str(output)


def test_inbox_dispatch_shows_as_working_and_its_result_waits_for_me(flow):
    inbox = _inbox(flow)
    item = flow.item(inbox, "预订场地")
    flow.dispatch(inbox, item)
    working = flow.service.list_live_item_dispatches(states=["queued"], limit=10)
    assert [row["item_id"] for row in working["items"]] == [item]

    flow.service.cancel_dispatch(
        inbox, int(working["items"][0]["id"]),
        expected_version=flow.version(inbox), **flow._mutation("cancel"),
    )
    flow.deliver(inbox, item)
    assert [ref for refs in _decision_refs(flow).values() for ref in refs] == [inbox]


def test_accepting_one_inbox_result_leaves_other_tasks_alone(flow):
    """普通事项里采纳一份提案会作废其余的；收集箱的任务互不相干，不能这样。"""
    inbox = _inbox(flow)
    first, second = flow.item(inbox, "预订场地"), flow.item(inbox, "交房租")
    _, first_update = flow.deliver(inbox, first)
    flow.tick()
    second_dispatch, second_update = flow.deliver(inbox, second)
    flow.tick()

    flow.accept(inbox, first_update)

    matter = flow.service.get_matter(inbox)["matter"]
    assert matter["current_summary"] is None and matter["latest_accepted_update_id"] is None
    with flow.service.repository.connect() as conn:
        assert tuple(
            conn.execute(
                "SELECT review_status, is_stale FROM matter_update WHERE id=?", (second_update,)
            ).fetchone()
        ) == ("pending", 0)
        assert conn.execute(
            "SELECT state FROM matter_item_dispatch WHERE id=?", (second_dispatch,)
        ).fetchone()[0] == "proposed"
    flow.accept(inbox, second_update)
    assert flow.get_item(inbox, second)["description"] == "三家报价已经比完，第二家最低"
