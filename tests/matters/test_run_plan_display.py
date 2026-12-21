"""计划步骤的读取映射（事项重构阶段 3 契约 5.5）：表里每一格一个用例。"""

from __future__ import annotations

import pytest

from src.matters.run_plan import clean_model_text, display_plan_steps

#: 列 → 代表它的派发状态（「已交付」「失败或停止」各有两个状态，两个都测）。
COLUMNS = {
    "running": ["running"],
    "awaiting": ["awaiting_input"],
    "queued": ["queued"],
    "delivered": ["proposed", "done"],
    "ended": ["failed", "canceled"],
}

#: 契约 5.5 的表。None = 不显示。等回答列的 running 另测（位置最前的一个才读 needs-me）。
TABLE = {
    "pending": {c: "pending" for c in COLUMNS},
    "running": {
        "running": "running",
        "awaiting": "needs-me",
        "queued": "pending",
        "delivered": "done",
        "ended": "stopped",
    },
    "done": {c: "done" for c in COLUMNS},
    "blocked": {c: "stopped" for c in COLUMNS},
    "unavailable": {c: "stopped" for c in COLUMNS},
}

CELLS = [
    (stored, dispatch_state, expected)
    for stored, row in TABLE.items()
    for column, expected in row.items()
    for dispatch_state in COLUMNS[column]
]


def _row(step_id, state, note="模型写的结论", title=None):
    return {"id": step_id, "title": title or f"步骤{step_id}", "state": state, "note": note}


@pytest.mark.parametrize(("stored", "dispatch_state", "expected"), CELLS)
def test_every_cell_of_the_mapping(stored, dispatch_state, expected):
    [shown] = display_plan_steps([_row(7, stored)], dispatch_state, steps_with_round_calls=())

    assert shown["step_id"] == "p7"
    assert shown["status"] == expected
    # note 只对读作 stopped 的步骤下发。
    assert shown["note"] == ("模型写的结论" if expected == "stopped" else None)


@pytest.mark.parametrize(
    "dispatch_state", ["running", "awaiting_input", "proposed", "done", "failed", "canceled"]
)
def test_dropped_step_shows_as_stopped_only_with_calls_this_round(dispatch_state):
    rows = [_row(1, "dropped"), _row(2, "dropped")]

    shown = display_plan_steps(rows, dispatch_state, steps_with_round_calls={2})

    assert [(s["step_id"], s["status"], s["note"]) for s in shown] == [
        ("p2", "stopped", "模型写的结论")
    ]


def test_dropped_step_is_hidden_while_queued_even_with_calls():
    assert display_plan_steps([_row(1, "dropped")], "queued", steps_with_round_calls={1}) == []


def test_only_the_first_running_step_reads_needs_me_while_awaiting_an_answer():
    rows = [_row(1, "done"), _row(2, "running"), _row(3, "pending"), _row(4, "running")]

    shown = display_plan_steps(rows, "awaiting_input", steps_with_round_calls=())

    assert [s["status"] for s in shown] == ["done", "needs-me", "pending", "pending"]


def test_display_keeps_the_given_order_and_text():
    rows = [_row(5, "pending", title="<a href='x'>链接</a>"), _row(2, "done")]

    shown = display_plan_steps(rows, "running", steps_with_round_calls=())

    assert [(s["step_id"], s["title"]) for s in shown] == [
        ("p5", "<a href='x'>链接</a>"),
        ("p2", "步骤2"),
    ]


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, None),
        ("\x00‮", None),
        ("a\tb\n\nc", "a b c"),
        ("<b>粗体</b> **x**", "<b>粗体</b> **x**"),
        ("x UNTRUSTED_CHECKPOINT_END y", "x UNTRUSTED​_CHECKPOINT_END y"),
        ("</mailagent_context_json>", "<​/mailagent_context_json>"),
    ],
)
def test_clean_model_text(raw, expected):
    assert clean_model_text(raw, 200) == expected
