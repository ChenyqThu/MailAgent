"""行动项运行的步骤（`matter_step`，事项重构阶段 1B 契约第 6 节、阶段 3 契约 5.4 至 5.8）。

写入方只有 Gateway：行动项运行里每次工具调用的开始和结束，经本地令牌腿
（`POST /api/matters/{id}/item-dispatches/{dispatch_id}/steps`）上报到这里。调用开始时带
`plan_step_key` 且对得上计划步骤的，归到那一步下（计划本身在 `run_plan.py`）。
读取方是事项页的「助手正在做」（`GET /api/matters/{id}/run-steps`）。

🔴 序号由后端在写入事务里分配（一轮内连续，计数器在派发行上）。Gateway 的请求可能被
丢弃或乱序到达，由它分配会在库里留下永远补不上的空洞。
🔴 终态不发步骤事件：派发状态迁移已经发 `matter.item.dispatch.changed`，前端重取快照，
快照里的 `outcome` 和读成 `stopped` 的步骤就是终态。
🔴 工具返回内容不进表、不进事件、不进快照 —— 请求体里根本没有装它的字段。
🔴 没有计划的运行，发出的事件和阶段 1B 逐字节一致：新字段只在有值时才出现在事件里。
"""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any, Mapping, Optional

from src.agents.cost_ledger import dispatch_spent_usd
from src.events.publisher import safe_publish
from src.matters.dispatch_outcome import classify_dispatch_end
from src.matters.inbox import is_inbox
from src.matters.models import (
    SIDE_EFFECT_TOOL_NAMES,
    MatterItemDispatchState,
    MatterItemStatus,
    MatterPlanStepState,
)
from src.matters.run_plan import (
    begin_round_write,
    clean_step_key,
    display_plan_steps,
    finish_round_write,
    load_plan_rows,
    strip_controls,
)
from src.matters.service import MatterError, MatterService
from src.proactive.settings import load_proactive_settings

#: 每轮最多记多少次调用；超出的写入丢弃（`applied: false`）。
MAX_STEPS_PER_RUN = 200
#: 工作说明的长度上限（字符）。
CAPTION_MAX_CHARS = 120
#: 结束了的派发在快照里还留多久（毫秒）。
RECENT_WINDOW_MS = 15 * 60 * 1000
#: 非正常结束、还能「继续」的最新派发在快照里留多久（阶段 3 契约 5.8，Q15）。
RESUMABLE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

_TOOL_NAME_RE = re.compile(r"[A-Za-z0-9_.:-]{1,128}")

#: 不受 15 分钟窗口限制的派发状态：还没跑完，或者跑完了在等回答。
_ALWAYS_SHOWN_STATES = (
    MatterItemDispatchState.QUEUED.value,
    MatterItemDispatchState.RUNNING.value,
    MatterItemDispatchState.AWAITING_INPUT.value,
)

#: 留 7 天的四类；被停止的是用户自己的动作，仍按 15 分钟。
_LONG_KEPT_END_CLASSES = frozenset({"failed", "truncated", "unknown", "never_started"})
_ENDED_ITEM_STATUSES = frozenset({MatterItemStatus.DONE.value, MatterItemStatus.CANCELED.value})

_OUTCOME_BY_DISPATCH_STATE = {
    MatterItemDispatchState.QUEUED.value: "queued",
    MatterItemDispatchState.RUNNING.value: "running",
    MatterItemDispatchState.AWAITING_INPUT.value: "awaiting_input",
    MatterItemDispatchState.PROPOSED.value: "completed",
    MatterItemDispatchState.DONE.value: "completed",
    MatterItemDispatchState.FAILED.value: "failed",
    MatterItemDispatchState.CANCELED.value: "stopped",
}


def _clean_caption(raw: str | None) -> str | None:
    """不可信文字：去掉控制字符和双向文字控制符，空白折叠成一个空格，截到上限。"""
    if raw is None:
        return None
    text = strip_controls(raw)[:CAPTION_MAX_CHARS].rstrip()
    return text or None


def _clean_tool_name(raw: str | None) -> str:
    return raw if raw is not None and _TOOL_NAME_RE.fullmatch(raw) else "unknown"


def _match_plan_step(
    conn: sqlite3.Connection, dispatch_id: int, raw_key: Optional[str]
) -> Optional[sqlite3.Row]:
    """`plan_step_key` 清洗后对上本派发一个不是 `dropped` 的计划步骤（阶段 3 契约 5.4）。"""
    key = clean_step_key(raw_key)
    if key is None:
        return None
    return conn.execute(
        "SELECT id, state FROM matter_plan_step WHERE dispatch_id=? AND step_key=? "
        "AND state<>?",
        (dispatch_id, key, MatterPlanStepState.DROPPED.value),
    ).fetchone()


def record_step(
    service: MatterService,
    public_id: str,
    dispatch_id: int,
    body: Mapping[str, Any],
) -> dict[str, Any]:
    """记一次调用的开始或结束。返回 `{applied: true, seq}` 或 `{applied: false}`。

    校验（不新增错误码）：派发不属于这件事项 → `E_CHILD_NOT_FOUND`；任务号不是派发
    当前这一轮 → `E_INVALID_STATE`；`start` 时派发不在执行中 → `E_INVALID_STATE`。
    `end` 对已有的行不看派发状态 —— 运行先收尾、最后一次调用的结束后到时不丢。

    归到计划步骤的调用只发 `tool-start`、`tool-end`（带 `step_id`）；那一步还是 `pending`
    时改成 `running` 并多发一条计划步骤的 `step-start`。步骤的结局由计划决定，不发
    `step-done`、`step-failed`。对不上的按 1B 原样发。
    """
    phase = str(body["phase"])
    job_id = int(body["job_id"])
    call_id = str(body["call_id"])
    if phase == "start" and body.get("tool_name") is None:
        raise MatterError("E_INVALID_ARG", "tool_name is required for phase=start")
    if phase == "end" and body.get("ok") is None:
        raise MatterError("E_INVALID_ARG", "ok is required for phase=end")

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
        running = str(dispatch["state"]) == MatterItemDispatchState.RUNNING.value
        if phase == "start" and not running:
            raise MatterError(
                "E_INVALID_STATE", f"dispatch is {dispatch['state']}, not running"
            )
        row = conn.execute(
            "SELECT id, end_seq, tool_name, plan_step_id FROM matter_step "
            "WHERE job_id=? AND call_id=?",
            (job_id, call_id),
        ).fetchone()
        if row is not None and (phase == "start" or row["end_seq"] is not None):
            return {"applied": False}
        if row is None and not running:
            # 结束先到、而运行已经收尾：没有可挂的行，也不该再为这一轮新增行。
            raise MatterError(
                "E_INVALID_STATE", f"dispatch is {dispatch['state']}, not running"
            )
        if row is None:
            count = conn.execute(
                "SELECT COUNT(*) FROM matter_step WHERE dispatch_id=? AND job_id=?",
                (dispatch_id, job_id),
            ).fetchone()[0]
            if count >= MAX_STEPS_PER_RUN:
                return {"applied": False}

        last_seq = begin_round_write(conn, dispatch, job_id)
        tool_name = _clean_tool_name(body.get("tool_name"))
        caption = _clean_caption(body.get("caption"))
        ok = bool(body.get("ok"))
        duration_ms = body.get("duration_ms")
        parent_call_id = body.get("parent_call_id")
        live = body.get("live")
        if row is None:
            plan_step = _match_plan_step(conn, dispatch_id, body.get("plan_step_key"))
            plan_step_id = int(plan_step["id"]) if plan_step is not None else None
        else:
            plan_step = None
            plan_step_id = row["plan_step_id"]
        step_id = f"p{plan_step_id}" if plan_step_id is not None else None
        events: list[dict[str, Any]] = []

        def emit(event_type: str, **fields: Any) -> int:
            seq = last_seq + len(events) + 1
            events.append({"seq": seq, "at_ms": now, "type": event_type, **fields})
            return seq

        # 新字段只在有值时出现，没有计划的事件才和 1B 逐字节一致。
        on_step = {"step_id": step_id} if step_id is not None else {}
        # 归步的调用不发带 caption 的 step-start，工作说明随 tool-start 走。
        start_extra = {
            name: value
            for name, value in (
                ("caption", caption if step_id is not None else None),
                ("parent_call_id", parent_call_id),
                ("live", live),
            )
            if value is not None
        }
        start_seq = end_seq = None
        if row is None:
            if step_id is None:
                emit("step-add", call_id=call_id, tool_name=tool_name)
                emit("step-start", call_id=call_id, caption=caption)
            elif plan_step["state"] == MatterPlanStepState.PENDING.value:
                conn.execute(
                    "UPDATE matter_plan_step SET state=?, started_at=COALESCE(started_at, ?), "
                    "ended_at=NULL, updated_job_id=?, updated_at=? WHERE id=?",
                    (MatterPlanStepState.RUNNING.value, now, job_id, now, plan_step_id),
                )
                emit("step-start", step_id=step_id)
            start_seq = emit(
                "tool-start", call_id=call_id, **on_step, tool_name=tool_name, **start_extra
            )
        if phase == "end":
            end_seq = emit(
                "tool-end", call_id=call_id, **on_step, ok=ok, duration_ms=duration_ms
            )
            if step_id is None:
                end_seq = emit("step-done" if ok else "step-failed", call_id=call_id)
            elif ok and (row["tool_name"] if row is not None else tool_name) in (
                SIDE_EFFECT_TOOL_NAMES
            ):
                conn.execute(
                    "UPDATE matter_plan_step SET side_effect=1, updated_job_id=?, updated_at=? "
                    "WHERE id=?",
                    (job_id, now, plan_step_id),
                )

        if row is None:
            ended = phase == "end"
            conn.execute(
                "INSERT INTO matter_step (matter_id, item_id, dispatch_id, job_id, call_id, "
                "tool_name, caption, state, start_seq, end_seq, started_at, ended_at, "
                "duration_ms, plan_step_id, parent_call_id, live, created_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    int(matter["id"]),
                    int(dispatch["item_id"]),
                    dispatch_id,
                    job_id,
                    call_id,
                    tool_name,
                    caption,
                    ("done" if ok else "failed") if ended else "running",
                    start_seq,
                    end_seq,
                    now,
                    now if ended else None,
                    duration_ms if ended else None,
                    plan_step_id,
                    parent_call_id,
                    live,
                    now,
                ),
            )
        else:
            conn.execute(
                "UPDATE matter_step SET state=?, end_seq=?, ended_at=?, duration_ms=? "
                "WHERE id=?",
                ("done" if ok else "failed", end_seq, now, duration_ms, int(row["id"])),
            )
        finish_round_write(conn, dispatch_id, job_id, events[-1]["seq"])

    # 提交之后才发：前端按事件写缓存，先发后提交会让随后的重取读到旧快照。
    safe_publish(
        "matter.run.step",
        data={
            "public_id": public_id,
            "item_id": int(dispatch["item_id"]),
            "dispatch_id": dispatch_id,
            "run_id": f"job:{job_id}",
            "events": events,
        },
        source="matter-steps",
    )
    return {"applied": True, "seq": events[-1]["seq"]}


def _kept_in_snapshot(
    dispatch: Mapping[str, Any], end_class: Optional[str], *, latest: bool, item_live: bool, now: int
) -> bool:
    """快照范围（阶段 3 契约 5.8）：1B 的范围，加上非正常结束、还能继续的最新派发留 7 天。

    SQL 已按 7 天的下限取过一遍，这里只判 15 分钟和那四类。
    """
    if str(dispatch["state"]) in _ALWAYS_SHOWN_STATES:
        return True
    if (dispatch["ended_at"] or dispatch["updated_at"]) >= now - RECENT_WINDOW_MS:
        return True
    return end_class in _LONG_KEPT_END_CLASSES and latest and item_live


def list_run_steps(service: MatterService, public_id: str) -> dict[str, Any]:
    """这件事项里各派发当前这一轮的步骤快照。

    `queued`、`running`、`awaiting_input` 一直在（等回答的要在这一节里带「去回答」）；
    其余状态（`proposed`、`done`、`failed`、`canceled`）本轮收尾在 15 分钟内才在 ——
    `proposed` 也是跑完了，它等的是审阅，审阅入口在「需要我」的牌堆里。
    收尾时刻取 `ended_at`，没有就取 `updated_at`（同快照的 `ended_at_ms`）。
    失败、被截断、结果未知、从未开始的派发，是这条行动项最新的一个、行动项没删也没结束时
    留 7 天（阶段 3 契约 5.8）。
    """
    now = service.clock_ms()
    db_path = service.repository.db_path
    with service.repository.connect() as conn:
        matter = service.repository.get_matter(conn, public_id)
        if not matter:
            raise MatterError("E_MATTER_NOT_FOUND", f"matter {public_id} not found")
        matter_id = int(matter["id"])
        dispatches = conn.execute(
            "SELECT d.id, d.item_id, d.state, d.async_job_id, d.error_json, d.ended_at, "
            "d.updated_at, d.budget_usd, d.plan_goal, d.step_seq, d.step_seq_job_id, "
            "i.deleted_at AS item_deleted_at, i.status AS item_status, "
            "(SELECT MAX(x.id) FROM matter_item_dispatch x WHERE x.item_id=d.item_id) "
            "AS latest_dispatch_id, "
            "EXISTS(SELECT 1 FROM matter_item_dispatch y WHERE y.item_id=d.item_id "
            "AND y.id<>d.id AND y.ended_at IS NULL) AS item_has_other_active "
            "FROM matter_item_dispatch d JOIN matter_item i ON i.id=d.item_id "
            "WHERE d.matter_id=? AND d.async_job_id IS NOT NULL "
            "AND (d.state IN (?, ?, ?) OR COALESCE(d.ended_at, d.updated_at) >= ?) ORDER BY d.id",
            (matter_id, *_ALWAYS_SHOWN_STATES, now - RESUMABLE_WINDOW_MS),
        ).fetchall()
        # 同事项另有在跑的锚定运行（派发或定时跟进）：排队中的派发要等它（阶段 3 契约 4.3）。
        # 收集箱里的任务各跑各的，不等别的任务。
        matter_busy = not is_inbox(matter) and bool(
            conn.execute(
                "SELECT EXISTS(SELECT 1 FROM matter_item_dispatch WHERE matter_id=? AND state=?) "
                "OR EXISTS(SELECT 1 FROM matter_run WHERE matter_id=? AND started_at IS NOT NULL "
                "AND completed_at IS NULL AND canceled_at IS NULL)",
                (matter_id, MatterItemDispatchState.RUNNING.value, matter_id),
            ).fetchone()[0]
        )
        items = []
        for dispatch in dispatches:
            dispatch_id = int(dispatch["id"])
            job_id = int(dispatch["async_job_id"])
            state = str(dispatch["state"])
            outcome = _OUTCOME_BY_DISPATCH_STATE[state]
            rows = conn.execute(
                "SELECT call_id, tool_name, caption, state, start_seq, end_seq, "
                "started_at, duration_ms, plan_step_id, parent_call_id, live FROM matter_step "
                "WHERE dispatch_id=? AND job_id=? ORDER BY start_seq",
                (dispatch_id, job_id),
            ).fetchall()
            error = json.loads(dispatch["error_json"]) if dispatch["error_json"] else None
            error_code = error.get("code") if isinstance(error, dict) else None
            counter = (
                int(dispatch["step_seq"]) if dispatch["step_seq_job_id"] == job_id else 0
            )
            end_class = classify_dispatch_end(
                state, error_code, rows, round_has_plan_write=counter > 0
            )
            latest = dispatch["latest_dispatch_id"] == dispatch_id
            item_live = (
                dispatch["item_deleted_at"] is None
                and dispatch["item_status"] not in _ENDED_ITEM_STATUSES
            )
            if not _kept_in_snapshot(
                dispatch, end_class, latest=latest, item_live=item_live, now=now
            ):
                continue
            plan_steps = display_plan_steps(
                load_plan_rows(conn, dispatch_id),
                state,
                steps_with_round_calls={
                    int(r["plan_step_id"]) for r in rows if r["plan_step_id"] is not None
                },
            )
            items.append(
                {
                    "run_id": f"job:{job_id}",
                    "job_id": job_id,
                    "dispatch_id": dispatch_id,
                    "item_id": int(dispatch["item_id"]),
                    "dispatch_state": state,
                    "outcome": outcome,
                    "error_code": error_code,
                    "started_at_ms": min((r["started_at"] for r in rows), default=None),
                    # 派发行没有「本轮结束」列：proposed / awaiting_input 不写 ended_at，
                    # 进入这两态那一刻的 updated_at 就是本轮收尾的时刻。
                    "ended_at_ms": None
                    if outcome in ("queued", "running")
                    else dispatch["ended_at"] or dispatch["updated_at"],
                    # 计数器之外再取本轮调用行的最大序号：兼容升级前写下的行。
                    "seq": max(
                        counter,
                        max((max(r["start_seq"], r["end_seq"] or 0) for r in rows), default=0),
                    ),
                    "steps": [
                        {
                            "call_id": r["call_id"],
                            "tool_name": r["tool_name"],
                            "caption": r["caption"],
                            "state": "stopped"
                            if r["state"] == "running" and outcome != "running"
                            else r["state"],
                            "started_at_ms": r["started_at"],
                            "duration_ms": r["duration_ms"],
                            "step_id": f"p{r['plan_step_id']}"
                            if r["plan_step_id"] is not None
                            else None,
                            "parent_call_id": r["parent_call_id"],
                            "live": r["live"],
                        }
                        for r in rows
                    ],
                    "plan_goal": dispatch["plan_goal"],
                    "plan_steps": plan_steps,
                    "end_class": end_class,
                    # 契约 10.4 第 2 至 5 条；预算、确认标记和依赖由按钮文案和服务端的 409 处理。
                    "resumable": end_class is not None
                    and latest
                    and item_live
                    and not dispatch["item_has_other_active"],
                    "budget_usd": dispatch["budget_usd"],
                    "waiting_on": "same_matter"
                    if state == MatterItemDispatchState.QUEUED.value and matter_busy
                    else None,
                }
            )

    # 账本和设置各自开连接读，放在快照的读连接关掉之后。
    default_budget: Optional[float] = None
    for item in items:
        item["spent_usd"] = dispatch_spent_usd(db_path, item["dispatch_id"])
        if item["budget_usd"] is None:
            if default_budget is None:
                default_budget = float(load_proactive_settings(db_path)["task_budget_usd"])
            item["budget_usd"] = default_budget
    return {"items": items}
