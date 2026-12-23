"""决策读模型的第八个来源：写好等发送的回信。

造数直接写 ``matter_item_draft``，期望值一律手写。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.api.schemas.decisions import DecisionListData

from tests.decisions.conftest import HOUR_MS, NOW_MS, find, ids
from tests.decisions.test_decision_read_model_suggestions import run


def _sql(world, statement: str, *args) -> None:
    with sqlite3.connect(world.sync_db) as conn:
        conn.execute(statement, args)


def test_card_carries_everything_needed_to_send(world):
    mid, pid = world.matter(version=6)
    item = world.item(mid, "回复报价")
    draft = world.item_draft(
        mid, item,
        attachments_json='[{"attachment_id": 7, "filename": "报价单.pdf", "size_bytes": 2048}]',
    )

    data = run(world)

    DecisionListData.model_validate(data)
    (card,) = data["items"]
    assert (card["id"], card["kind"], card["urgency"]) == (f"item_draft:{draft}", "send", "info")
    assert card["waiting_since_ms"] == NOW_MS - HOUR_MS and card["answerable"] == "yes"
    assert card["matter"]["public_id"] == pid
    assert card["answer_via"]["route"] == "matter_item_draft"
    assert card["answer_via"]["draft_id"] == draft
    assert card["source_ref"] == {"table": "matter_item_draft", "row_id": draft}
    assert card["send"] == {
        "draft_id": draft,
        "item_id": item,
        "item_title": "回复报价",
        "channel": "email",
        "to": ["amy@example.test"],
        "cc": ["cc@example.test"],
        "subject": "Re: 报价",
        "conversation_name": None,
        "body": "可以，周三见。",
        "attachments": [{"attachment_id": 7, "filename": "报价单.pdf", "size_bytes": 2048}],
        "source_ref": "email:42",
        "source_sender": "Amy",
        "source_excerpt": "周三能给报价吗？",
        "error_code": None,
        "error_message": None,
    }


@pytest.mark.parametrize("state", ["sending", "sent", "dropped", "stale"])
def test_only_waiting_replies_are_listed(world, state):
    mid, _ = world.matter()
    world.item_draft(mid, world.item(mid), state=state)
    assert run(world)["items"] == []


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE matter_item SET status='done'",
        "UPDATE matter_item SET deleted_at=1",
        "UPDATE matter SET archived_at=1",
        "UPDATE matter SET status='canceled'",
    ],
)
def test_a_reply_for_something_closed_is_not_listed(world, statement):
    mid, _ = world.matter()
    world.item_draft(mid, world.item(mid))
    _sql(world, statement)
    assert run(world)["items"] == []


def test_what_could_not_wait_still_cannot(world):
    mid, _ = world.matter()
    item = world.item(mid)
    draft = world.item_draft(mid, item)
    world.suggestion(mid, state="started", urgency="now", resolved_at=NOW_MS)
    _sql(world, "UPDATE matter_suggestion SET started_item_id=?", item)
    assert find(run(world)["items"], f"item_draft:{draft}")["urgency"] == "warn"


def test_the_review_of_the_same_task_gives_way(world):
    """连同它带出来的「有待审提案」提醒。"""
    mid, _ = world.matter()
    item = world.item(mid, "回复报价")
    review = world.update(mid)
    _sql(
        world,
        "UPDATE matter_update SET item_dispatch_id=? WHERE id=?",
        world.dispatch(mid, item, state="proposed"),
        review,
    )
    world.attention(mid, kind="needs_review")
    assert ids(run(world)["items"]) == [f"proposal:{review}"]

    draft = world.item_draft(mid, item)
    assert ids(run(world)["items"]) == [f"item_draft:{draft}"]


def test_the_question_of_the_same_task_gives_way_and_others_stay(world):
    mid, _ = world.matter()
    item, other = world.item(mid, "回复报价"), world.item(mid, "整理资料")
    world.dispatch(mid, item)
    kept = world.dispatch(mid, other)
    unrelated = world.update(mid)
    draft = world.item_draft(mid, item)
    assert sorted(ids(run(world)["items"])) == sorted(
        [f"dispatch:{kept}", f"item_draft:{draft}", f"proposal:{unrelated}"]
    )
