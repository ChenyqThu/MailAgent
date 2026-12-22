"""一份派发结果落成了什么（`get_update_detail` 的 `outcome`）：写进去的、没写进去的、撤销过没有。"""

from __future__ import annotations

import pytest

from tests.matters.test_update_undo import Env, _patch, _resource


@pytest.fixture
def task(tmp_path, monkeypatch):
    return Env(tmp_path / "outcome.db", monkeypatch)


def _outcome(env, update_id, pid=None):
    return env.service.get_update_detail(pid or env.pid, update_id)["update"]["outcome"]


def _report_changes(env, changes, summary="写好了", profile=None):
    kwargs = {"profile": profile} if profile else {}
    result = env.service.report_item_dispatch(
        env.pid, env.start(**kwargs), {"summary": summary, "changes": changes}
    )
    return int(result["update_id"])


def test_everything_written_is_listed_with_what_can_be_opened(task):
    update_id = task.deliver(
        [
            _patch(description="新说明"),
            {"kind": "action", "text": "约法务"},
            {"kind": "progress", "progress": {"kind": "progress", "title": "对方已回签"}},
            _resource(),
        ],
        summary="回签完成",
    )
    outcome = _outcome(task, update_id)
    assert [write["kind"] for write in outcome["writes"]] == [
        "item_updated", "item_created", "progress_added", "resource_linked", "summary",
    ]
    edited, created, progress, linked, _ = outcome["writes"]
    assert edited["fields"] == ["description"] and edited["item_id"] == task.item_id
    assert created["title"] == "约法务" and created["item_id"] not in (None, task.item_id)
    assert progress["title"] == "对方已回签"
    assert linked["title"] == "Q3 上线计划" and linked["resource_id"]
    assert outcome["dropped"] == []
    assert outcome["reply_drafted"] is False and outcome["undone_kept"] is None


def test_dropped_changes_keep_their_reason_and_say_what_they_were(task):
    other = task.add_item(title="别的任务")
    update_id = _report_changes(
        task,
        [
            {"id": "f", "kind": "fact", "text": "听说要涨价", "sources": []},
            {"id": "a", "kind": "action", "target": {"entity": "item", "id": other},
             "after": "done"},
            {"id": "r", "kind": "resource",
             "resource": {"provider": "nowhere", "kind": "doc", "external_key": "x",
                          "title": "报价表"}},
        ],
    )
    outcome = _outcome(task, update_id)
    assert {(d["label"], d["reason"]) for d in outcome["dropped"]} == {
        ("听说要涨价", "fact_without_source"),
        ("别的任务", "action_target_outside_dispatch"),
        ("报价表", "resource_provider_not_allowed"),
    }
    assert [write["kind"] for write in outcome["writes"]] == ["summary"]


def test_records_without_stored_reasons_only_name_what_is_missing(task):
    update_id = _report_changes(
        task,
        [
            {"id": "ok", "kind": "action", "text": "约法务"},
            {"id": "f", "kind": "fact", "text": "听说要涨价", "sources": []},
            {"id": "blank", "kind": "fact", "sources": []},
        ],
    )
    task.sql(
        "UPDATE matter_update SET original_proposal_json="
        "json_remove(original_proposal_json, '$.dropped') WHERE id=?", update_id,
    )
    assert _outcome(task, update_id)["dropped"] == [
        {"kind": "fact", "reason": None, "label": "听说要涨价"}
    ]


def test_a_proposal_waiting_for_review_has_written_nothing_until_accepted(task):
    update_id = task.deliver([_patch(description="新说明")], summary="看看", accepted=False)
    assert _outcome(task, update_id)["writes"] == []
    task.service.accept_update(
        task.pid, update_id, expected_version=task.version(),
        idempotency_key="accept", source="desktop_ui",
    )
    kinds = [write["kind"] for write in _outcome(task, update_id)["writes"]]
    assert kinds == ["item_updated", "summary"]


def test_undone_results_say_what_was_left_alone(task):
    update_id = task.deliver([_patch(title="新标题", description="新说明")])
    task.patch(task.item_id, title="我改的标题")
    task.undo(update_id)
    assert _outcome(task, update_id)["undone_kept"]["fields"] == ["title"]


def test_updates_not_from_a_dispatch_have_no_outcome(task):
    update_id = task.deliver([_patch(description="新说明")])
    task.sql("UPDATE matter_update SET item_dispatch_id=NULL WHERE id=?", update_id)
    assert _outcome(task, update_id) is None
