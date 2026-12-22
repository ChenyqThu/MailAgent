"""Matter Attention predicates, episode reconciliation, and triage mutations."""

from __future__ import annotations

import json
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Mapping

from .events import (
    ATTENTION_DISMISSED,
    ATTENTION_OPENED,
    ATTENTION_REOPENED,
    ATTENTION_RESOLVED,
    ATTENTION_SNOOZED,
)
from .models import MATTER_ATTENTION_KINDS, MATTER_ATTENTION_SEVERITIES, MATTER_ATTENTION_STATES
from .repository import MatterRepository
from .service import Actor, MatterError, MatterService

WAIT_OVERDUE_DAYS = 7
DEADLINE_NEAR_DAYS = 3
SNOOZE_3D_MS = 3 * 24 * 60 * 60 * 1000

#: 事件驱动的信号（run 失败等由 `open_signal` 逐次上报，不进 `reconcile` 的判据/清账循环）。
#: 判据型信号（逾期/临期/健康度/待评审）由 `_collect_facts` 每 tick 重算 —— 两类的
#: 「resolved 之后还能不能重开」语义不同，见 `_open_episode_in_conn`。
EVENT_DRIVEN_ATTENTION_KINDS = ("run_failed", "context_gap")

_SEVERITY_RANK = {"info": 0, "warn": 1, "critical": 2}

#: 信号原因的稳定键，写进 ``payload.reason = {code, params}``，前端按
#: ``matters.attention.reason.<code>`` 组句。``why`` 仍是给 Agent / LLM 读的中文。
#: params 只放天数、次数和用户自己写的标题。
ATTENTION_REASON_CODES = (
    "health_down_at_risk",
    "health_down_off_track",
    "deadline_near",
    "deadline_today",
    "wait_overdue",
    "action_overdue",
    "needs_review",
    "run_failed_manual",
    "run_failed_scheduled",
)

_SIGNAL_WITH_MATTER_SQL = (
    "SELECT a.*, m.public_id, m.title AS matter_title, m.builtin AS matter_builtin, "
    "m.status AS matter_status, "
    "m.health AS matter_health, m.priority AS matter_priority "
    "FROM matter_attention a JOIN matter m ON m.id=a.matter_id"
)


@dataclass(frozen=True)
class AttentionFact:
    matter_id: int
    kind: str
    subject_key: str
    severity: str
    why: str
    payload: Mapping[str, Any] | None = None
    reason_code: str | None = None
    reason_params: Mapping[str, Any] | None = None

    def stored_payload(self) -> dict[str, Any] | None:
        if self.reason_code is None:
            return dict(self.payload) if self.payload is not None else None
        if self.reason_code not in ATTENTION_REASON_CODES:
            raise MatterError("E_INVALID_ARG", f"invalid attention reason code: {self.reason_code}")
        return {
            **dict(self.payload or {}),
            "reason": {"code": self.reason_code, "params": dict(self.reason_params or {})},
        }


class AttentionService(MatterService):
    def __init__(self, repository: MatterRepository, *, clock_ms=None):
        super().__init__(repository, clock_ms=clock_ms)

    def reconcile(self) -> dict[str, Any]:
        now = self.clock_ms()
        changed_matter_ids: set[int] = set()
        with self.repository.transaction() as conn:
            facts = self._collect_facts(conn, now)
            facts_by_key = {
                (fact.matter_id, fact.kind, fact.subject_key): fact for fact in facts
            }
            rows = conn.execute(
                "SELECT * FROM matter_attention WHERE kind NOT IN ("
                + ",".join("?" for _ in EVENT_DRIVEN_ATTENTION_KINDS)
                + ")",
                EVENT_DRIVEN_ATTENTION_KINDS,
            ).fetchall()
            existing = {
                (int(row["matter_id"]), row["kind"], row["subject_key"]): dict(row)
                for row in rows
                if row["state"] in ("open", "snoozed")
            }
            for key, fact in facts_by_key.items():
                row = existing.get(key)
                if row is None:
                    opened = self._open_episode_in_conn(conn, fact, now)
                    if opened is not None:
                        changed_matter_ids.add(fact.matter_id)
                    continue
                changes: dict[str, Any] = {"last_observed_at": now, "why": fact.why}
                stored = fact.stored_payload()
                if stored is not None:
                    changes["payload_json"] = self._dump(stored)
                if row["state"] == "snoozed" and row["snoozed_until"] is not None and now > int(row["snoozed_until"]):
                    changes.update(
                        state="open", snoozed_until=None, last_notified_at=None
                    )
                    changed_matter_ids.add(fact.matter_id)
                if _SEVERITY_RANK[fact.severity] > _SEVERITY_RANK[row["severity"]]:
                    changes.update(severity=fact.severity, last_notified_at=None)
                    changed_matter_ids.add(fact.matter_id)
                conn.execute(
                    "UPDATE matter_attention SET "
                    + ", ".join(f"{column}=?" for column in changes)
                    + " WHERE id=?",
                    (*changes.values(), row["id"]),
                )
            for key, row in existing.items():
                if key in facts_by_key:
                    continue
                signal_id = int(row["id"])
                resolved_payload: dict[str, Any] = {"resolved_by": "system"}
                reason = (self._project_attention(row).get("payload") or {}).get("reason")
                if reason is not None:
                    resolved_payload["reason"] = reason
                conn.execute(
                    "UPDATE matter_attention SET state='resolved', resolved_at=?, "
                    "cleared_at=COALESCE(cleared_at, ?), snoozed_until=NULL, "
                    "payload_json=? WHERE id=?",
                    (now, now, self._dump(resolved_payload), signal_id),
                )
                self._append_attention_event(
                    conn,
                    matter_id=int(row["matter_id"]),
                    signal_id=signal_id,
                    kind=ATTENTION_RESOLVED,
                    actor=Actor(kind="system"),
                    source="matter_agenda",
                    now=now,
                    payload={"signal_id": signal_id, "resolved_by": "system"},
                )
                changed_matter_ids.add(int(row["matter_id"]))
            for row in rows:
                key = (int(row["matter_id"]), row["kind"], row["subject_key"])
                if (
                    row["state"] in ("resolved", "dismissed")
                    and row["cleared_at"] is None
                    and key not in facts_by_key
                ):
                    conn.execute(
                        "UPDATE matter_attention SET cleared_at=? WHERE id=?",
                        (now, row["id"]),
                    )
        return {"changed_matter_ids": sorted(changed_matter_ids)}

    def list_attention(
        self,
        *,
        public_id: str | None = None,
        state: str | None = "open",
        kind: str | None = None,
    ) -> list[dict[str, Any]]:
        if state is not None and state not in MATTER_ATTENTION_STATES:
            raise MatterError("E_INVALID_ARG", f"invalid attention state: {state}")
        if kind is not None and kind not in MATTER_ATTENTION_KINDS:
            raise MatterError("E_INVALID_ARG", f"invalid attention kind: {kind}")
        with self.repository.connect() as conn:
            clauses: list[str] = []
            params: list[Any] = []
            if public_id is not None:
                matter = self._require_matter(conn, public_id)
                clauses.append("a.matter_id=?")
                params.append(matter["id"])
            else:
                # run_failed / context_gap 不进 reconcile，事项归档或进回收站后仍是 open。
                clauses.append("m.archived_at IS NULL AND m.deleted_at IS NULL")
            if state is not None:
                clauses.append("a.state=?")
                params.append(state)
            if kind is not None:
                clauses.append("a.kind=?")
                params.append(kind)
            rows = conn.execute(
                _SIGNAL_WITH_MATTER_SQL
                + " WHERE "
                + " AND ".join(clauses)
                + " ORDER BY a.first_opened_at DESC, a.id DESC",
                params,
            ).fetchall()
            return [self._project_attention(row) for row in rows]

    def open_signal(
        self,
        *,
        matter_id: int,
        kind: str,
        subject_key: str,
        severity: str,
        why: str,
        payload: Mapping[str, Any] | None = None,
        reason_code: str | None = None,
        reason_params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        fact = AttentionFact(
            matter_id, kind, subject_key, severity, why, payload, reason_code, reason_params
        )
        now = self.clock_ms()
        with self.repository.transaction() as conn:
            return self._open_episode_in_conn(conn, fact, now)

    def resolve_subject(
        self,
        conn: sqlite3.Connection,
        *,
        matter_id: int,
        kind: str,
        subject_key: str,
        state: str,
        now: int,
        actor: Actor,
        source: str,
    ) -> None:
        target = "dismissed" if state == "dismissed" else "resolved"
        timestamp_column = "dismissed_at" if target == "dismissed" else "resolved_at"
        row = conn.execute(
            "SELECT * FROM matter_attention WHERE matter_id=? AND kind=? AND subject_key=? "
            "AND state IN ('open','snoozed') ORDER BY id DESC LIMIT 1",
            (matter_id, kind, subject_key),
        ).fetchone()
        if row is None:
            return
        conn.execute(
            f"UPDATE matter_attention SET state=?, {timestamp_column}=?, snoozed_until=NULL WHERE id=?",
            (target, now, row["id"]),
        )
        event_kind = ATTENTION_DISMISSED if target == "dismissed" else ATTENTION_RESOLVED
        self._append_attention_event(
            conn,
            matter_id=matter_id,
            signal_id=int(row["id"]),
            kind=event_kind,
            actor=actor,
            source=source,
            now=now,
            payload={
                "signal_id": int(row["id"]),
                "resolved_by": actor.kind,
                **self._previous_state(row),
            },
        )

    def triage(
        self,
        public_id: str,
        signal_id: int,
        action: str,
        *,
        idempotency_key: str,
        reason: str | None = None,
        until: int | None = None,
    ) -> dict[str, Any]:
        if action not in ("resolve", "snooze", "dismiss"):
            raise MatterError("E_INVALID_ARG", f"unsupported attention action: {action}")
        now = self.clock_ms()
        with self.repository.transaction() as conn:
            matter = self._require_matter(conn, public_id)
            expected_event = {
                "resolve": ATTENTION_RESOLVED,
                "snooze": ATTENTION_SNOOZED,
                "dismiss": ATTENTION_DISMISSED,
            }[action]
            replayed = self._replay_signal(
                conn, matter, signal_id, idempotency_key, expected_event
            )
            if replayed is not None:
                return replayed
            row = self._require_signal(conn, matter, signal_id)
            if action == "snooze":
                if until is None or int(until) <= now:
                    raise MatterError("E_INVALID_ARG", "snooze until must be in the future")
                changes = {"state": "snoozed", "snoozed_until": int(until)}
                event_kind = ATTENTION_SNOOZED
            elif action == "dismiss":
                changes = {"state": "dismissed", "dismissed_at": now, "snoozed_until": None}
                event_kind = ATTENTION_DISMISSED
            else:
                changes = {"state": "resolved", "resolved_at": now, "snoozed_until": None}
                event_kind = ATTENTION_RESOLVED
            cursor = conn.execute(
                "UPDATE matter_attention SET "
                + ", ".join(f"{column}=?" for column in changes)
                + " WHERE id=? AND matter_id=? AND state IN ('open','snoozed')",
                (*changes.values(), signal_id, matter["id"]),
            )
            if cursor.rowcount != 1:
                raise MatterError("E_INVALID_STATE", "attention signal is already closed")
            event_id = self._append_attention_event(
                conn,
                matter_id=int(matter["id"]),
                signal_id=signal_id,
                kind=event_kind,
                actor=Actor(kind="user"),
                source="desktop_ui",
                now=now,
                payload={
                    "signal_id": signal_id,
                    "reason": reason,
                    **changes,
                    **self._previous_state(row),
                },
                dedupe_key=idempotency_key,
            )
            result = self._signal_mutation(conn, matter, signal_id, [event_id])
        self._publish_attention_changed(matter)
        return result

    def reopen(
        self,
        public_id: str,
        signal_id: int,
        *,
        idempotency_key: str,
        reason: str | None = None,
    ) -> dict[str, Any]:
        """撤销最近一次「已处理 / 稍后 / 忽略」，把信号还原到那次操作之前的状态。

        不动 ``last_notified_at``：撤销不是新信号，不该再弹一次系统通知。
        """
        now = self.clock_ms()
        with self.repository.transaction() as conn:
            matter = self._require_matter(conn, public_id)
            replayed = self._replay_signal(
                conn, matter, signal_id, idempotency_key, ATTENTION_REOPENED
            )
            if replayed is not None:
                return replayed
            row = self._require_signal(conn, matter, signal_id)
            if row["state"] == "open":
                return self._signal_mutation(conn, matter, signal_id, [])
            rival = conn.execute(
                _SIGNAL_WITH_MATTER_SQL
                + " WHERE a.matter_id=? AND a.kind=? AND a.subject_key=? "
                "AND a.state IN ('open','snoozed') AND a.id<>?",
                (matter["id"], row["kind"], row["subject_key"], signal_id),
            ).fetchone()
            if rival is not None:
                raise MatterError(
                    "E_CONFLICT",
                    "a newer signal is already active for the same subject",
                    data={"signal": self._project_attention(rival)},
                )
            closing = self._last_triage_event(conn, int(matter["id"]), signal_id)
            previous = json.loads(closing["payload_json"]) if closing is not None else {}
            until = previous.get("previous_snoozed_until")
            # 关闭事件没记下之前的状态（老数据）时按 open 还原。
            still_snoozed = (
                previous.get("previous_state") == "snoozed"
                and until is not None
                and int(until) > now
            )
            changes = {
                "state": "snoozed" if still_snoozed else "open",
                "snoozed_until": int(until) if still_snoozed else None,
            }
            # cleared_at 一并清掉：它表示「关闭之后判据消失过」，留在活信号上会让下一次
            # 「忽略」压不住 reconcile 重开。
            conn.execute(
                "UPDATE matter_attention SET state=?, snoozed_until=?, resolved_at=NULL, "
                "dismissed_at=NULL, cleared_at=NULL WHERE id=?",
                (changes["state"], changes["snoozed_until"], signal_id),
            )
            event_id = self._append_attention_event(
                conn,
                matter_id=int(matter["id"]),
                signal_id=signal_id,
                kind=ATTENTION_REOPENED,
                actor=Actor(kind="user"),
                source="desktop_ui",
                now=now,
                payload={"signal_id": signal_id, "reason": reason, **changes},
                dedupe_key=idempotency_key,
                reverses_event_id=int(closing["id"]) if closing is not None else None,
            )
            result = self._signal_mutation(conn, matter, signal_id, [event_id])
        self._publish_attention_changed(matter)
        return result

    @staticmethod
    def _previous_state(row: Mapping[str, Any]) -> dict[str, Any]:
        """关闭信号的事件随手记下改前的状态，``reopen`` 靠它还原。"""
        return {
            "previous_state": row["state"],
            "previous_snoozed_until": row["snoozed_until"],
        }

    def _last_triage_event(
        self, conn: sqlite3.Connection, matter_id: int, signal_id: int
    ) -> sqlite3.Row | None:
        """最近一条还没被撤销的人工关闭事件（系统自动解决的不算）。"""
        return conn.execute(
            "SELECT * FROM matter_event e WHERE e.matter_id=? AND e.kind IN (?,?,?) "
            "AND e.actor_kind<>'system' AND json_extract(e.payload_json,'$.signal_id')=? "
            "AND NOT EXISTS (SELECT 1 FROM matter_event r WHERE r.matter_id=e.matter_id "
            "AND r.kind=? AND r.reverses_event_id=e.id) ORDER BY e.id DESC LIMIT 1",
            (
                matter_id, ATTENTION_RESOLVED, ATTENTION_SNOOZED, ATTENTION_DISMISSED,
                signal_id, ATTENTION_REOPENED,
            ),
        ).fetchone()

    def _require_signal(
        self, conn: sqlite3.Connection, matter: Mapping[str, Any], signal_id: int
    ) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM matter_attention WHERE id=? AND matter_id=?",
            (signal_id, matter["id"]),
        ).fetchone()
        if row is None:
            raise MatterError("E_CHILD_NOT_FOUND", f"signal {signal_id} not found")
        return row

    def _signal_mutation(
        self,
        conn: sqlite3.Connection,
        matter: Mapping[str, Any],
        signal_id: int,
        event_ids: list[int],
    ) -> dict[str, Any]:
        current = conn.execute(
            _SIGNAL_WITH_MATTER_SQL + " WHERE a.id=?", (signal_id,)
        ).fetchone()
        return self._mutation(
            self.repository.get_matter_by_id(conn, int(matter["id"])),
            event_ids,
            signal=self._project_attention(current),
        )

    def _replay_signal(
        self,
        conn: sqlite3.Connection,
        matter: Mapping[str, Any],
        signal_id: int,
        idempotency_key: str,
        expected_event: str,
    ) -> dict[str, Any] | None:
        replay = self.repository.find_event(conn, idempotency_key)
        if replay is None:
            return None
        replay_signal_id = (replay.get("payload") or {}).get("signal_id")
        if replay["kind"] != expected_event or int(replay_signal_id or 0) != signal_id:
            raise MatterError(
                "E_IDEMPOTENCY_CONFLICT",
                "idempotency key was used for another mutation",
            )
        return self._signal_mutation(conn, matter, signal_id, [int(replay["id"])])

    def _publish_attention_changed(self, matter: Mapping[str, Any]) -> None:
        """提交后广播：别的窗口的今日页 / 事项页靠它重拉信号（与 worker 同一事件形状）。"""
        self._safe_publish(
            "matter.attention",
            data={
                "matter_ids": [int(matter["id"])],
                "public_ids": [matter["public_id"]],
            },
        )

    def acknowledge_notified(self, public_id: str, signal_id: int) -> dict[str, Any]:
        now = self.clock_ms()
        with self.repository.transaction() as conn:
            matter = self._require_matter(conn, public_id)
            cursor = conn.execute(
                "UPDATE matter_attention SET last_notified_at=? WHERE id=? AND matter_id=? "
                "AND state='open'",
                (now, signal_id, matter["id"]),
            )
            if cursor.rowcount != 1:
                row = conn.execute(
                    "SELECT id FROM matter_attention WHERE id=? AND matter_id=?",
                    (signal_id, matter["id"]),
                ).fetchone()
                if row is None:
                    raise MatterError("E_CHILD_NOT_FOUND", f"signal {signal_id} not found")
                raise MatterError("E_INVALID_STATE", "attention signal is not open")
            return {"signal_id": signal_id, "last_notified_at": now}

    def eligible_notifications(self, level: str) -> list[dict[str, Any]]:
        if level == "off":
            return []
        with self.repository.connect() as conn:
            clauses = ["a.state='open'", "a.last_notified_at IS NULL"]
            if level == "high":
                clauses.append("(a.severity='critical' OR a.kind='needs_review')")
            rows = conn.execute(
                "SELECT a.*, m.public_id, m.title AS matter_title, m.builtin AS matter_builtin "
                "FROM matter_attention a "
                "JOIN matter m ON m.id=a.matter_id WHERE " + " AND ".join(clauses)
                + " ORDER BY a.first_opened_at, a.id"
            ).fetchall()
            return [self._project_attention(row) for row in rows]

    def _collect_facts(self, conn: sqlite3.Connection, now: int) -> list[AttentionFact]:
        facts: list[AttentionFact] = []
        today = datetime.fromtimestamp(now / 1000).date()
        cutoff = now - WAIT_OVERDUE_DAYS * 24 * 60 * 60 * 1000
        matters = conn.execute(
            "SELECT * FROM matter WHERE deleted_at IS NULL AND archived_at IS NULL "
            "AND status NOT IN ('done','canceled')"
        ).fetchall()
        for matter in matters:
            matter_id = int(matter["id"])
            if matter["health"] in ("at_risk", "off_track"):
                severity = "warn" if matter["health"] == "at_risk" else "critical"
                facts.append(AttentionFact(
                    matter_id, "health_down", "health", severity,
                    "事项健康度为有风险" if severity == "warn" else "事项健康度为偏离计划",
                    reason_code=f"health_down_{matter['health']}",
                ))
            due_at = matter["due_at"]
            if due_at is not None:
                due_date = datetime.fromtimestamp(int(due_at) / 1000).date()
                days = (due_date - today).days
                if 0 <= days <= DEADLINE_NEAR_DAYS:
                    facts.append(AttentionFact(
                        matter_id, "deadline_near", f"due:{due_date.isoformat()}", "warn",
                        f"事项将在 {days} 天后到期" if days else "事项今天到期",
                        reason_code="deadline_near" if days else "deadline_today",
                        reason_params={"days": days} if days else None,
                    ))
            items = conn.execute(
                "SELECT * FROM matter_item WHERE matter_id=? AND kind='action' AND deleted_at IS NULL",
                (matter_id,),
            ).fetchall()
            for item in items:
                item_id = int(item["id"])
                status = item["status"]
                due_date = (
                    datetime.fromtimestamp(int(item["due_at"]) / 1000).date()
                    if item["due_at"] is not None else None
                )
                if status == "waiting" and (
                    (due_date is not None and due_date < today) or int(item["updated_at"]) <= cutoff
                ):
                    days = max(1, (now - int(item["updated_at"])) // (24 * 60 * 60 * 1000))
                    facts.append(AttentionFact(
                        matter_id, "wait_overdue", f"item:{item_id}", "critical",
                        f"等待「{item['title']}」已 {days} 天",
                        reason_code="wait_overdue",
                        reason_params={"days": days, "title": item["title"], "item_id": item_id},
                    ))
                if status in ("open", "in_progress") and due_date is not None and due_date < today:
                    days = (today - due_date).days
                    facts.append(AttentionFact(
                        matter_id, "action_overdue", f"item:{item_id}", "critical",
                        f"行动项「{item['title']}」已逾期 {days} 天",
                        reason_code="action_overdue",
                        reason_params={"days": days, "title": item["title"], "item_id": item_id},
                    ))
            updates = conn.execute(
                "SELECT id FROM matter_update WHERE matter_id=? AND review_status='pending'",
                (matter_id,),
            ).fetchall()
            for update in updates:
                update_id = int(update["id"])
                facts.append(AttentionFact(
                    matter_id, "needs_review", f"update:{update_id}", "info",
                    "有一条 Agent 提案等待评审", {"update_id": update_id},
                    reason_code="needs_review",
                ))
        return facts

    def _open_episode_in_conn(
        self, conn: sqlite3.Connection, fact: AttentionFact, now: int
    ) -> dict[str, Any] | None:
        if fact.kind not in MATTER_ATTENTION_KINDS or fact.severity not in MATTER_ATTENTION_SEVERITIES:
            raise MatterError("E_INVALID_ARG", "invalid attention signal vocabulary")
        stored = fact.stored_payload()
        active = conn.execute(
            "SELECT * FROM matter_attention WHERE matter_id=? AND kind=? AND subject_key=? "
            "AND state IN ('open','snoozed') ORDER BY id DESC LIMIT 1",
            (fact.matter_id, fact.kind, fact.subject_key),
        ).fetchone()
        if active is not None:
            return None
        previous = conn.execute(
            "SELECT * FROM matter_attention WHERE matter_id=? AND kind=? AND subject_key=? "
            "ORDER BY id DESC LIMIT 1",
            (fact.matter_id, fact.kind, fact.subject_key),
        ).fetchone()
        # 判据仍为真时，owner 的「解决/忽略」= 直到判据翻转前不再报（0813 A20）：
        # `cleared_at IS NULL` = 判据自上次人工处置后从未消失过 —— reconcile 观察到判据
        # 翻转才停 `cleared_at`，之后同一事实再成立才算新 episode（recurrence_no+1）。
        # 此前只认 dismissed，用户点「解决」而逾期仍为真时，下一 tick 就原样重开 ——
        # 「解决」按不灭。resolved 的豁免只给判据型信号：run_failed/context_gap 是
        # 事件驱动、没有清账循环，resolved 也豁免会把「同一 run 再次失败」永久静默。
        if previous is not None and previous["cleared_at"] is None:
            if previous["state"] == "dismissed":
                return None
            if (
                previous["state"] == "resolved"
                and fact.kind not in EVENT_DRIVEN_ATTENTION_KINDS
            ):
                return None
        recurrence_no = int(previous["recurrence_no"]) + 1 if previous is not None else 1
        cursor = conn.execute(
            "INSERT INTO matter_attention(matter_id,kind,subject_key,state,severity,why," 
            "recurrence_no,first_opened_at,last_observed_at,payload_json) VALUES (?,?,?,'open',?,?,?,?,?,?)",
            (
                fact.matter_id, fact.kind, fact.subject_key, fact.severity, fact.why,
                recurrence_no, now, now,
                self._dump(stored) if stored is not None else None,
            ),
        )
        signal_id = int(cursor.lastrowid)
        self._append_attention_event(
            conn,
            matter_id=fact.matter_id,
            signal_id=signal_id,
            kind=ATTENTION_OPENED,
            actor=Actor(kind="system"),
            source="matter_agenda",
            now=now,
            payload={"signal_id": signal_id, "kind": fact.kind, "severity": fact.severity},
        )
        row = conn.execute("SELECT * FROM matter_attention WHERE id=?", (signal_id,)).fetchone()
        return self._project_attention(row)

    def _append_attention_event(
        self,
        conn: sqlite3.Connection,
        *,
        matter_id: int,
        signal_id: int,
        kind: str,
        actor: Actor,
        source: str,
        now: int,
        payload: Mapping[str, Any],
        dedupe_key: str | None = None,
        reverses_event_id: int | None = None,
    ) -> int:
        return self._append_event(
            conn,
            matter_id=matter_id,
            kind=kind,
            actor=actor,
            source=source,
            # 重新打开过的信号会被系统再次关闭，键只带 signal_id 会撞唯一约束。
            dedupe_key=dedupe_key or f"attention:{kind}:{signal_id}:{uuid.uuid4().hex}",
            payload=payload,
            happened_at=now,
            reason=None,
            reverses_event_id=reverses_event_id,
        )

    @classmethod
    def _project_attention(cls, row: sqlite3.Row | Mapping[str, Any]) -> dict[str, Any]:
        result = dict(row)
        payload = result.pop("payload_json", None)
        try:
            result["payload"] = json.loads(payload) if payload else None
        except (TypeError, json.JSONDecodeError):
            result["payload"] = None
        payload_dict = result["payload"] if isinstance(result["payload"], dict) else {}
        result["reason"] = payload_dict.get("reason")
        if "public_id" in result:
            result["matter"] = {
                "public_id": result.pop("public_id"),
                "title": result.pop("matter_title"),
                "builtin": result.pop("matter_builtin"),
                "status": result.pop("matter_status", None),
                "health": result.pop("matter_health", None),
                "priority": result.pop("matter_priority", None),
            }
        return result
