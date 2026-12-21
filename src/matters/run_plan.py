"""行动项运行的计划步骤（`matter_plan_step`，事项重构阶段 3 契约 5.3 至 5.6）。

写入方只有 Gateway：模型每次 `plan_update` 成功后，步骤上报器把整份计划经本地令牌腿
（`POST /api/matters/{id}/item-dispatches/{dispatch_id}/plan`）报到这里。调用归步在
`run_steps.record_step`。读取方是步骤快照、`plan` 事件和下一轮的检查点。

🔴 计划目标、步骤编号、标题、结论都是模型文字：存库前去掉控制字符和双向控制符、过
`sanitize_untrusted`、截长。不进日志。
🔴 计划步骤跨轮保留，只随派发级联删除；调用行只留当前一轮（序号计数器见 5.6）。
🔴 派发行上只改 `plan_goal`、`plan_rev`、`step_seq*`，不碰 `updated_at`：快照拿它当
`proposed`、`awaiting_input` 的收尾时刻。
"""

from __future__ import annotations

import sqlite3
from typing import Any, Collection, Mapping, Optional, Sequence

from src.agents.fence import sanitize_untrusted
from src.events.publisher import safe_publish
from src.matters.models import (
    PLAN_GOAL_MAX,
    PLAN_REV_LIMIT,
    PLAN_STEP_NOTE_MAX,
    PLAN_STEP_TITLE_MAX,
    MatterItemDispatchState,
    MatterPlanModelStatus,
    MatterPlanStepState,
)
from src.matters.service import MatterError, MatterService

#: 步骤编号的长度上限（`matter_plan_step.step_key` 的 `CHECK`）。
STEP_KEY_MAX = 64

#: 双向文字控制符：U+202A..U+202E、U+2066..U+2069。
_BIDI_CONTROLS = frozenset((*range(0x202A, 0x202F), *range(0x2066, 0x206A)))

#: 进入这些状态时写 `ended_at`；回到 `pending`、`running` 时清空（契约 3.2）。
_ENDED_STATES = frozenset(
    {
        MatterPlanStepState.DONE.value,
        MatterPlanStepState.BLOCKED.value,
        MatterPlanStepState.UNAVAILABLE.value,
        MatterPlanStepState.DROPPED.value,
    }
)

#: 派发状态 → 读取映射表（契约 5.5）的列。
_COLUMN_BY_DISPATCH_STATE = {
    MatterItemDispatchState.RUNNING.value: "running",
    MatterItemDispatchState.AWAITING_INPUT.value: "awaiting",
    MatterItemDispatchState.QUEUED.value: "queued",
    MatterItemDispatchState.PROPOSED.value: "delivered",
    MatterItemDispatchState.DONE.value: "delivered",
    MatterItemDispatchState.FAILED.value: "ended",
    MatterItemDispatchState.CANCELED.value: "ended",
}

#: 存的 `running` 在各列读成什么（等回答那一列另有「位置最前的一个读 needs-me」）。
_RUNNING_READS_AS = {
    "running": "running",
    "queued": "pending",
    "delivered": "done",
    "ended": "stopped",
}


def strip_controls(raw: str) -> str:
    """去掉 C0、C1 控制字符和双向文字控制符，空白折叠成一个空格。

    先删不是空白的控制字符再折叠空白，免得 `a \\x00 b` 留下两个空格；换行、制表这些
    空白类的控制字符由折叠一并去掉。`<b>` 之类原样当文字，不转义、不解析。
    """
    kept = "".join(
        ch
        for ch in raw
        if ch.isspace()
        or not (ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or ord(ch) in _BIDI_CONTROLS)
    )
    return " ".join(kept.split())


def clean_model_text(raw: Optional[str], limit: int) -> Optional[str]:
    """模型文字存库前的清洗：去控制字符、打断围栏标记、截长。清洗后为空返回 None。

    先打断再截：打断会插入零宽空格，截在后面才守得住列上的长度 `CHECK`；截掉尾巴不会
    拼出新的 `UNTRUSTED_`。
    """
    if raw is None:
        return None
    text = sanitize_untrusted(strip_controls(raw))[:limit].rstrip()
    return text or None


def clean_step_key(raw: Optional[str]) -> Optional[str]:
    return clean_model_text(raw, STEP_KEY_MAX)


def _clean_plan_steps(steps: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """清洗一份计划（契约 5.3 第 1 步）。重复的编号，后出现的改成 `{key}#{序号}`。"""
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for index, step in enumerate(steps, start=1):
        # 清洗后为空的编号没有契约写法；用计划里的序号兜底，免得整份计划被拒。
        key = clean_step_key(step["key"]) or f"#{index}"
        if key in seen:
            n = 2
            while True:
                suffix = f"#{n}"
                candidate = key[: STEP_KEY_MAX - len(suffix)] + suffix
                if candidate not in seen:
                    key = candidate
                    break
                n += 1
        seen.add(key)
        status = MatterPlanModelStatus(step["status"])
        note = step.get("note")
        out.append(
            {
                "key": key,
                "title": clean_model_text(step["title"], PLAN_STEP_TITLE_MAX) or f"步骤 {index}",
                "state": MatterPlanStepState.RUNNING.value
                if status == MatterPlanModelStatus.IN_PROGRESS
                else status.value,
                "note_given": note is not None,
                "note": clean_model_text(note, PLAN_STEP_NOTE_MAX),
            }
        )
    return out


# ── 序号（契约 5.6）───────────────────────────────────────────────────────────


def begin_round_write(conn: sqlite3.Connection, dispatch: Mapping[str, Any], job_id: int) -> int:
    """一次写入（计划或调用）分配序号之前调用，返回本轮当前的最大序号。

    计数器属于别的任务号时，这是本轮的第一条写入：计数从零算，并删掉这个派发其他任务号的
    调用行（「只留当前一轮」）。再与本轮调用行里的最大序号取大，兼容升级前写下的行。
    """
    if dispatch["step_seq_job_id"] == job_id:
        counter = int(dispatch["step_seq"])
    else:
        conn.execute(
            "DELETE FROM matter_step WHERE dispatch_id=? AND job_id<>?",
            (int(dispatch["id"]), job_id),
        )
        counter = 0
    row_max = conn.execute(
        "SELECT COALESCE(MAX(MAX(start_seq, COALESCE(end_seq, 0))), 0) "
        "FROM matter_step WHERE dispatch_id=? AND job_id=?",
        (int(dispatch["id"]), job_id),
    ).fetchone()[0]
    return max(counter, int(row_max))


def finish_round_write(
    conn: sqlite3.Connection, dispatch_id: int, job_id: int, last_seq: int
) -> None:
    conn.execute(
        "UPDATE matter_item_dispatch SET step_seq=?, step_seq_job_id=? WHERE id=?",
        (last_seq, job_id, dispatch_id),
    )


# ── 读取映射（契约 5.5）─────────────────────────────────────────────────────


def display_plan_steps(
    rows: Sequence[Mapping[str, Any]],
    dispatch_state: str,
    *,
    steps_with_round_calls: Collection[int],
) -> list[dict[str, Any]]:
    """把存的计划步骤按派发结局映射成步骤流的显示块。

    `rows` 按显示顺序（`position`）排好，要 `id`、`title`、`state`、`note`。
    `steps_with_round_calls` 是本轮有调用归到它的计划步骤编号。
    `note` 只对读作 stopped 的步骤下发；`done` 的结论只进检查点。
    """
    column = _COLUMN_BY_DISPATCH_STATE[dispatch_state]
    out: list[dict[str, Any]] = []
    needs_me_taken = False
    for row in rows:
        state = row["state"]
        if state == MatterPlanStepState.PENDING.value:
            status = "pending"
        elif state == MatterPlanStepState.RUNNING.value:
            if column == "awaiting":
                status = "pending" if needs_me_taken else "needs-me"
                needs_me_taken = True
            else:
                status = _RUNNING_READS_AS[column]
        elif state == MatterPlanStepState.DONE.value:
            status = "done"
        elif state in (MatterPlanStepState.BLOCKED.value, MatterPlanStepState.UNAVAILABLE.value):
            status = "stopped"
        else:
            if column == "queued" or int(row["id"]) not in steps_with_round_calls:
                continue
            status = "stopped"
        out.append(
            {
                "step_id": f"p{int(row['id'])}",
                "title": row["title"],
                "status": status,
                "note": row["note"] if status == "stopped" else None,
            }
        )
    return out


def load_plan_rows(conn: sqlite3.Connection, dispatch_id: int) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT id, title, state, note FROM matter_plan_step WHERE dispatch_id=? "
        "ORDER BY position, id",
        (dispatch_id,),
    ).fetchall()


# ── 写入（契约 5.3）─────────────────────────────────────────────────────────


def record_plan(
    service: MatterService,
    public_id: str,
    dispatch_id: int,
    body: Mapping[str, Any],
) -> dict[str, Any]:
    """合并一份计划。返回 `{applied: true, seq, plan_rev}` 或 `{applied: false}`。

    校验（不新增错误码）：派发不属于这件事项 → `E_CHILD_NOT_FOUND`；任务号不是派发当前
    这一轮、或派发不在执行中 → `E_INVALID_STATE`；计划已被接受 50 次 → `applied: false`。
    """
    job_id = int(body["job_id"])
    goal = clean_model_text(body["goal"], PLAN_GOAL_MAX)
    steps = _clean_plan_steps(body["steps"])
    now = service.clock_ms()
    with service._transaction() as conn:
        matter = service.repository.get_matter(conn, public_id)
        if not matter:
            raise MatterError("E_MATTER_NOT_FOUND", f"matter {public_id} not found")
        dispatch = service.repository.get_dispatch(
            conn, dispatch_id, matter_id=int(matter["id"])
        )
        if dispatch is None:
            raise MatterError("E_CHILD_NOT_FOUND", f"dispatch {dispatch_id} not found")
        if dispatch["async_job_id"] != job_id:
            raise MatterError(
                "E_INVALID_STATE",
                f"job {job_id} is not the current run of dispatch {dispatch_id}",
            )
        if str(dispatch["state"]) != MatterItemDispatchState.RUNNING.value:
            raise MatterError(
                "E_INVALID_STATE", f"dispatch is {dispatch['state']}, not running"
            )
        if int(dispatch["plan_rev"]) >= PLAN_REV_LIMIT:
            return {"applied": False}

        seq = begin_round_write(conn, dispatch, job_id) + 1
        _merge_plan(conn, dispatch, job_id, steps, now)
        plan_rev = int(dispatch["plan_rev"]) + 1
        conn.execute(
            "UPDATE matter_item_dispatch SET plan_goal=?, plan_rev=? WHERE id=?",
            (goal, plan_rev, dispatch_id),
        )
        finish_round_write(conn, dispatch_id, job_id, seq)
        with_calls = {
            int(r[0])
            for r in conn.execute(
                "SELECT DISTINCT plan_step_id FROM matter_step WHERE dispatch_id=? AND job_id=? "
                "AND plan_step_id IS NOT NULL",
                (dispatch_id, job_id),
            )
        }
        display = display_plan_steps(
            load_plan_rows(conn, dispatch_id),
            MatterItemDispatchState.RUNNING.value,
            steps_with_round_calls=with_calls,
        )

    # 提交之后才发：前端按事件写缓存，先发后提交会让随后的重取读到旧快照。
    safe_publish(
        "matter.run.step",
        data={
            "public_id": public_id,
            "item_id": int(dispatch["item_id"]),
            "dispatch_id": dispatch_id,
            "run_id": f"job:{job_id}",
            "events": [
                {"seq": seq, "at_ms": now, "type": "plan", "goal": goal, "steps": display}
            ],
        },
        source="matter-steps",
    )
    return {"applied": True, "seq": seq, "plan_rev": plan_rev}


def _merge_plan(
    conn: sqlite3.Connection,
    dispatch: Mapping[str, Any],
    job_id: int,
    steps: Sequence[Mapping[str, Any]],
    now: int,
) -> None:
    """按步骤键合并、排位置、改状态（契约 5.3 第 2 至 4 步）。

    位置分三段：这次计划里没有、但已经 `done` 的旧步骤（按旧位置）；这次计划里的步骤
    （按计划顺序）；其余旧步骤（按旧位置，改成 `dropped`）。
    """
    dispatch_id = int(dispatch["id"])
    existing = conn.execute(
        "SELECT id, step_key, state, note, started_at, ended_at, position "
        "FROM matter_plan_step WHERE dispatch_id=? ORDER BY position, id",
        (dispatch_id,),
    ).fetchall()
    by_key = {row["step_key"]: row for row in existing}
    plan_keys = {step["key"] for step in steps}
    kept_done = [
        r for r in existing
        if r["step_key"] not in plan_keys and r["state"] == MatterPlanStepState.DONE.value
    ]
    dropped = [
        r for r in existing
        if r["step_key"] not in plan_keys and r["state"] != MatterPlanStepState.DONE.value
    ]

    position = 0
    for row in kept_done:
        _move(conn, row, position)
        position += 1

    for step in steps:
        state = step["state"]
        row = by_key.get(step["key"])
        if row is None:
            conn.execute(
                "INSERT INTO matter_plan_step (matter_id, dispatch_id, step_key, title, "
                "position, state, note, side_effect, created_job_id, updated_job_id, "
                "started_at, ended_at, created_at, updated_at) "
                "VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?,?)",
                (
                    int(dispatch["matter_id"]),
                    dispatch_id,
                    step["key"],
                    step["title"],
                    position,
                    state,
                    step["note"],
                    job_id,
                    job_id,
                    now if state == MatterPlanStepState.RUNNING.value else None,
                    now if state in _ENDED_STATES else None,
                    now,
                    now,
                ),
            )
        else:
            conn.execute(
                "UPDATE matter_plan_step SET title=?, position=?, state=?, note=?, "
                "updated_job_id=?, started_at=?, ended_at=?, updated_at=? WHERE id=?",
                (
                    step["title"],
                    position,
                    state,
                    step["note"] if step["note_given"] else row["note"],
                    job_id,
                    _started_at(row, state, now),
                    _ended_at(row, state, now),
                    now,
                    int(row["id"]),
                ),
            )
        position += 1

    for row in dropped:
        if row["state"] == MatterPlanStepState.DROPPED.value:
            _move(conn, row, position)
        else:
            conn.execute(
                "UPDATE matter_plan_step SET position=?, state=?, updated_job_id=?, "
                "ended_at=?, updated_at=? WHERE id=?",
                (position, MatterPlanStepState.DROPPED.value, job_id, now, now, int(row["id"])),
            )
        position += 1


def _move(conn: sqlite3.Connection, row: Mapping[str, Any], position: int) -> None:
    if int(row["position"]) != position:
        conn.execute(
            "UPDATE matter_plan_step SET position=? WHERE id=?", (position, int(row["id"]))
        )


def _started_at(row: Mapping[str, Any], state: str, now: int) -> Optional[int]:
    """第一次进入 `running` 时写，之后不再改。"""
    if row["started_at"] is None and state == MatterPlanStepState.RUNNING.value:
        return now
    return row["started_at"]


def _ended_at(row: Mapping[str, Any], state: str, now: int) -> Optional[int]:
    """进入结束类状态时写；状态没变就保留原来的时刻；回到 `pending`、`running` 时清空。"""
    if state not in _ENDED_STATES:
        return None
    return row["ended_at"] if row["state"] == state else now
