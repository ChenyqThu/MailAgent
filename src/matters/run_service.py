"""Matter 跟进 Agent run 编排（P4 lane ①，decisions D3/D4/D6）。

职责（与 ``MatterService`` 同域、共用 repository/事件习语，故子类化复用）：
  - 水位指纹 ``compute_watermark``（D4 形状，键序稳定）+ 便宜比对 ``watermark_diff``；
  - ``enqueue_run``：单事务内幂等重放 / 单活跃合并（coalesce）/ 建 queued 行，事务外
    enqueue ``matter_followup`` async job（同 db 文件 —— job 写必须在 BEGIN IMMEDIATE
    事务外，否则第二连接等锁到超时）；
  - ``cancel_run``：queued → CAS abort job + canceled_at；running → cancel_requested_at
    + best-effort POST loopback gateway ``/api/ai/run/stop``；
  - ``lifecycle_state`` 七值单源（queued/running/ok/noop/warn/fail/canceled）；
  - ``propose_update``：run 语境专属提案落库（防幻觉校验 + 每 run 至多一个 + 不 bump
    matter.version）；
  - worker 终态 helpers（``mark_started`` CAS / ``finish_run`` / dropped 暂存）。

matter 无 runs/day 预算（单活跃 + 合并即节流），**不走** ``run_queue.enqueue_agent_run``。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any, Literal, Mapping, Optional, Sequence

from loguru import logger

from src.agents import gateway_stop
from src.notify.center import NotifyCenter
from src.notify.prefs import load_notification_prefs

from .events import UPDATE_PROPOSED
from .attention import AttentionFact, AttentionService
from .inbox import notice_title, refuse_inbox
from .item_draft import prepare_draft, save_draft
from .models import (
    MATTER_CHANGE_KINDS,
    MATTER_PROGRESS_KINDS,
    MATTER_RUN_STATUSES,
    MatterItemDispatchState,
    MatterItemExecProfile,
    MatterRunTrigger,
    normalize_progress_refs,
)
from .resource_proposal import (
    ResourceProposalError,
    canonical_new_resource_spec,
    new_resource_spec,
    normalize_new_resource,
    propose_allowed_providers,
)
from .service import Actor, MatterError, MatterService, proposal_change_count
from .service_dispatch import CLOSED_ITEM_STATUSES
from .update_undo import undoable_updates

MATTER_FOLLOWUP_JOB_TYPE = "matter_followup"

#: 行动项 run 允许提的 change 种类（task 08-25 批次 3）。🔴 `field` **有意不在里面**：那是
#: 事项本身的 status/health/priority/due_at/background/goal 一类字段，而派出去的是**一条
#: 行动项**，不是重写这件事的授权。autonomous 档落库即采纳，这条边界因此是无人值守能改到
#: 什么的实际半径，不是产品口味。
ITEM_RUN_CHANGE_KINDS = frozenset({"fact", "inference", "action", "resource", "progress"})

#: 允许走 `propose_system_update`（不绑定运行的系统提案）的来源。封闭集合：来源同时是
#: 提案行的 `created_by_id`、事件的 `actor_id` 和 `source`，集合之外的一律拒绝。
#: 时间线的事件来源文案闸会抽这个集合，新增来源要同时补 `matters.eventSource` 文案。
SYSTEM_PROPOSAL_SOURCES = frozenset({"teams_digest", "teams_transcript"})

#: 通知中心行的 `source` 值（design §2.3 的信源枚举）。
#: 🔴 写成常量而不是字面量是有原因的：时间线 i18n 闸
#: (`frontend/tests/shared/matterTimelineModel.test.ts`) 会把 `src/matters/*.py` 里所有
#: `source="…"` 字面量当成 **matter_event 的 source** 抽走、要求配一条事件来源文案。
#: 这里的 source 是 notification 行的，与事件来源是两回事，不该进那份文案表。
_NOTIFY_SOURCE = "matter"
#: 自动采纳撞上版本号变化时一共试几次。
_AUTO_ACCEPT_TRIES = 3

# lifecycle 七值（status 四值 + 三过程态）；REST 与前端只认它（D3）。
MATTER_RUN_LIFECYCLE_STATES = (
    "queued", "running", "ok", "noop", "warn", "fail", "canceled",
)

#: 跟进 Agent 的提案能触及的 matter 字段（`kind='field'` 的 `target.field` 值域）。
#:
#: S3（08-18）加了背景与目标、完成标志；v61（08-19）把前者拆成 `background` / `goal`
#: 两项。owner 的裁决是「main agent（本人在场）直写 + 审批卡；跟进 Agent 只能提案」，
#: 所以这三个字段在这里出现，但**不进** headless run 的直写路径（matter_followup 的
#: 矩阵行本来就拒 domain_write）。
#:
#: 🔴 改这个元组必须同步 `proposal_scope.PROPOSAL_TOUCHABLE_FIELDS` —— 那里是提案失效
#: （stale）判据的目标集。漏加 = owner 一边手改背景 / 目标、Agent 的旧提案一边还带着旧
#: 文案等着 accept，accept 时**静默覆盖** owner 刚写的新值。有闸盯着两者一致。
PROPOSAL_FIELD_WHITELIST = (
    "status",
    "health",
    "priority",
    "due_at",
    "waiting_context",
    "background",
    "goal",
    "goal_checks",
)


def lifecycle_state(run: Mapping[str, Any]) -> str:
    """matter_run 行 → 七值读态（派生单源，不落库）。"""
    if run.get("canceled_at") is not None:
        return "canceled"
    if run.get("completed_at") is not None:
        status = run.get("status")
        return status if status in MATTER_RUN_STATUSES else "fail"
    if run.get("started_at") is not None:
        return "running"
    return "queued"


def watermark_diff(
    baseline: Optional[Mapping[str, Any]], current: Mapping[str, Any]
) -> dict[str, Any]:
    """便宜比对（D4）：与上个完成 run 的 output_watermark 比。无基线 = 首跑恒有变化。

    ``computed_at`` / ``matter_version`` / ``latest_accepted_update_id`` 不参与判定
    （version 每次 accept 必涨且必伴随事件；时间戳恒不同）——判据 = resources rev 集
    + ``max_event_id``。``touched_resources`` = 变更 + 新增（metadata_only 分类的输入）。
    """
    cur_resources = {str(k): str(v) for k, v in (current.get("resources") or {}).items()}
    if not baseline:
        touched = sorted(cur_resources)
        return {
            "changed": True,
            "first_run": True,
            "changed_resources": [],
            "added_resources": touched,
            "removed_resources": [],
            "touched_resources": touched,
            "new_events": 0,
        }
    prev_resources = {str(k): str(v) for k, v in (baseline.get("resources") or {}).items()}
    changed = sorted(
        k for k in cur_resources
        if k in prev_resources and cur_resources[k] != prev_resources[k]
    )
    added = sorted(k for k in cur_resources if k not in prev_resources)
    removed = sorted(k for k in prev_resources if k not in cur_resources)
    try:
        prev_max = int(baseline.get("max_event_id") or 0)
    except (TypeError, ValueError):
        prev_max = 0
    try:
        cur_max = int(current.get("max_event_id") or 0)
    except (TypeError, ValueError):
        cur_max = 0
    new_events = max(0, cur_max - prev_max)
    return {
        "changed": bool(changed or added or removed or new_events),
        "first_run": False,
        "changed_resources": changed,
        "added_resources": added,
        "removed_resources": removed,
        "touched_resources": sorted({*changed, *added}),
        "new_events": new_events,
    }


class MatterRunService(MatterService):
    """run 编排面（子类化 ``MatterService`` 复用 repository/事件/校验习语）。"""

    def __init__(self, repository, *, job_repo=None, clock_ms=None, settings=None):
        super().__init__(repository, clock_ms=clock_ms)
        if job_repo is None:
            from src.sync.async_jobs import AsyncJobRepository

            job_repo = AsyncJobRepository(str(repository.db_path))
        self.job_repo = job_repo
        #: 通知中心写面（只持 db_path，不开连接；per-call connect 在 NotifyCenter 内部）。
        self._notify_center = NotifyCenter(str(repository.db_path))
        #: 提案 provider 白名单要问「总闸开没开 + 哪些 connector 连着」。None = 惰性取
        #: 全局 config（镜像 run_spec._default_settings 的 settings=None 习语），测试可注入。
        self._settings = settings

    def _resolve_settings(self) -> Any:
        if self._settings is None:
            from src.config import config

            self._settings = config
        return self._settings

    # ── watermark（D4）─────────────────────────────────────────────────────────

    def current_watermark(self, matter_id: int) -> dict[str, Any]:
        with self.repository.connect() as conn:
            matter = self.repository.get_matter_by_id(conn, matter_id)
            if matter is None:
                raise MatterError("E_MATTER_NOT_FOUND", f"matter {matter_id} not found")
            return self._compute_watermark(conn, matter)

    def _compute_watermark(
        self, conn: sqlite3.Connection, matter: Mapping[str, Any]
    ) -> dict[str, Any]:
        """D4 形状（键序稳定；resources 按 key 排序）。

        资源集 = 未删关联 ∩ access_policy ∈ {allowed, metadata_only}（excluded 完全
        不进指纹 —— 不可见即不产生「变化」）。rev 按 kind：thread = "{成员邮件数}:
        {max_internal_id}"；email = "1"（不可变）；其余 = revision（无则 updated_at）。
        """
        resources: dict[str, str] = {}
        rows = conn.execute(
            "SELECT r.id, r.kind, r.external_key, r.revision, r.updated_at "
            "FROM matter_resource mr JOIN resource r ON r.id=mr.resource_id "
            "WHERE mr.matter_id=? AND mr.deleted_at IS NULL "
            "AND r.access_policy IN ('allowed','metadata_only')",
            (matter["id"],),
        ).fetchall()
        for row in rows:
            kind = row["kind"]
            if kind == "email":
                rev = "1"
            elif kind == "thread":
                thread_id = (
                    row["external_key"].split(":", 1)[1]
                    if ":" in row["external_key"] else ""
                )
                member = conn.execute(
                    "SELECT COUNT(*) AS n, COALESCE(MAX(internal_id), 0) AS max_id "
                    "FROM email_metadata WHERE thread_id=?",
                    (thread_id,),
                ).fetchone()
                rev = f"{int(member['n'])}:{int(member['max_id'])}"
            else:
                rev = (
                    str(row["revision"])
                    if row["revision"] is not None
                    else str(row["updated_at"])
                )
            resources[str(row["id"])] = rev
        max_event = conn.execute(
            "SELECT COALESCE(MAX(id), 0) AS max_id FROM matter_event WHERE matter_id=?",
            (matter["id"],),
        ).fetchone()
        return {
            "computed_at": datetime.now(timezone.utc).isoformat(),
            "matter_version": int(matter["version"]),
            "max_event_id": int(max_event["max_id"]),
            "latest_accepted_update_id": matter.get("latest_accepted_update_id"),
            "resources": dict(sorted(resources.items())),
        }

    def last_output_watermark(
        self, matter_id: int, *, exclude_run_id: Optional[int] = None
    ) -> Optional[dict[str, Any]]:
        """上一个完成 run 的 output_watermark（无则 None = 空基线 = 首跑恒有变化）。"""
        with self.repository.connect() as conn:
            sql = (
                "SELECT output_watermark_json FROM matter_run "
                "WHERE matter_id=? AND completed_at IS NOT NULL "
                "AND output_watermark_json IS NOT NULL"
            )
            params: list[Any] = [matter_id]
            if exclude_run_id is not None:
                sql += " AND id != ?"
                params.append(exclude_run_id)
            sql += " ORDER BY completed_at DESC, id DESC LIMIT 1"
            row = conn.execute(sql, params).fetchone()
            if row is None:
                return None
            parsed = self.repository._json(row["output_watermark_json"], None)
            return parsed if isinstance(parsed, dict) else None

    def touched_all_metadata_only(
        self, matter_id: int, touched_resource_ids: list[str]
    ) -> bool:
        """「变更集仅 metadata_only 资源」判定（D3 warn 条件之一）。空集 → False。"""
        ids = []
        for raw in touched_resource_ids:
            try:
                ids.append(int(raw))
            except (TypeError, ValueError):
                continue
        if not ids:
            return False
        placeholders = ",".join("?" for _ in ids)
        with self.repository.connect() as conn:
            rows = conn.execute(
                f"SELECT access_policy FROM resource WHERE id IN ({placeholders})",
                tuple(ids),
            ).fetchall()
        return bool(rows) and all(r["access_policy"] == "metadata_only" for r in rows)

    # ── enqueue / cancel（D3）──────────────────────────────────────────────────

    def enqueue_run(
        self,
        public_id: str,
        *,
        expected_version: Optional[int] = None,
        idempotency_key: str,
        source: str,
        actor: Actor = Actor(),
        reason: str | None = None,
        reverses_event_id: int | None = None,
        trigger_kind: str = MatterRunTrigger.MANUAL.value,
    ) -> dict[str, Any]:
        # 值域 = MatterRunTrigger 全集（matter_run 列的 CHECK 同源）。此前只放行
        # manual/schedule —— P6-B 给 worker 加 event/condition 触发时漏改这里，真实
        # run_service 下 event/condition trigger 一 fire 就被拒，被 `_schedule_tick`
        # 的 per-trigger 兜底吞成 warning（测试用 FakeRuns 不经过本函数，全绿）。
        if trigger_kind not in set(MatterRunTrigger):
            raise MatterError("E_INVALID_ARG", f"unsupported trigger_kind: {trigger_kind}")
        key = self._dedupe(idempotency_key)
        now = self.clock_ms()
        with self._transaction() as conn:
            matter = self._require_matter(conn, public_id)
            refuse_inbox(matter, "followed up")
            matter_id = int(matter["id"])
            run_key = (
                f"{MATTER_FOLLOWUP_JOB_TYPE}:{matter_id}:manual:{key}"
                if trigger_kind == MatterRunTrigger.MANUAL.value
                else key
            )
            existing = conn.execute(
                "SELECT * FROM matter_run WHERE idempotency_key=?", (run_key,)
            ).fetchone()
            if existing is not None:
                # 幂等重放：同 key 重发返回既有 run（不校验 version、不合并计数）。
                return {
                    "run": self._project_run(conn, dict(existing)),
                    "coalesced": False,
                }
            # expected_version 作 input anchor（D10）：可缺省（gateway 工具面不强制带），
            # 带了但不符 → E_VERSION_CONFLICT（提示先刷新）。不做 CAS bump（run 不是
            # aggregate 变更）。
            if expected_version is not None and int(matter["version"]) != int(
                expected_version
            ):
                raise self._version_conflict()
            active = conn.execute(
                "SELECT * FROM matter_run WHERE matter_id=? "
                "AND completed_at IS NULL AND canceled_at IS NULL "
                "ORDER BY id DESC LIMIT 1",
                (matter_id,),
            ).fetchone()
            if active is not None:
                conn.execute(
                    "UPDATE matter_run SET coalesced_trigger_count="
                    "coalesced_trigger_count+1 WHERE id=?",
                    (active["id"],),
                )
                merged = conn.execute(
                    "SELECT * FROM matter_run WHERE id=?", (active["id"],)
                ).fetchone()
                return {
                    "run": self._project_run(conn, dict(merged)),
                    "coalesced": True,
                }
            watermark = self._compute_watermark(conn, matter)
            cursor = conn.execute(
                "INSERT INTO matter_run (matter_id, agent_profile_id, trigger_kind, "
                "trigger_payload_json, idempotency_key, input_watermark_json, "
                "queued_at, created_at) VALUES (?,?,?,?,?,?,?,?)",
                (
                    matter_id,
                    matter.get("agent_profile_id"),
                    trigger_kind,
                    self._dump({"source": source, "reason": reason}),
                    run_key,
                    self._dump(watermark),
                    now,
                    now,
                ),
            )
            run_id = int(cursor.lastrowid)
        # 🔴 事务外 enqueue（async_jobs 用独立连接写同一 db 文件；放事务内会等
        # BEGIN IMMEDIATE 的写锁直到超时）。失败 → run 标 fail，错误上抛。
        try:
            job_id, _ = self.job_repo.enqueue(
                job_type=MATTER_FOLLOWUP_JOB_TYPE,
                target_kind="matter",
                target_key=public_id,
                params={
                    "matter_id": matter_id,
                    "matter_run_id": run_id,
                    "trigger_kind": trigger_kind,
                },
                idempotency_key=run_key,
            )
        except Exception as exc:  # noqa: BLE001 — enqueue 失败必须收敛 run，不留悬挂 queued
            logger.error(f"[matter-run] enqueue job failed run_id={run_id}: {exc}")
            self.finish_run(
                run_id, "fail",
                error={"code": "E_ENQUEUE_FAILED", "message": str(exc)},
            )
            raise MatterError(
                "E_INTERNAL", "failed to enqueue matter follow-up job"
            ) from exc
        with self._transaction() as conn:
            conn.execute(
                "UPDATE matter_run SET async_job_id=? WHERE id=?", (job_id, run_id)
            )
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=?", (run_id,)
            ).fetchone()
            result = {"run": self._project_run(conn, dict(row)), "coalesced": False}
        # 新 queued run 落库+挂上 job 后广播 (幂等重放/coalesce 不发 —— 无新行)。
        self._publish_run_changed(run_id, public_id)
        return result

    def cancel_run(
        self,
        public_id: str,
        run_id: int,
        *,
        idempotency_key: str,
        source: str,
        actor: Actor = Actor(),
        reason: str | None = None,
        reverses_event_id: int | None = None,
    ) -> dict[str, Any]:
        self._dedupe(idempotency_key)
        now = self.clock_ms()
        with self.repository.connect() as conn:
            matter = self._require_matter(conn, public_id)
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=? AND matter_id=?",
                (run_id, matter["id"]),
            ).fetchone()
            if row is None:
                raise MatterError("E_CHILD_NOT_FOUND", f"run {run_id} not found")
            run = dict(row)
        if run["canceled_at"] is not None or run["completed_at"] is not None:
            raise MatterError("E_INVALID_STATE", "run is already terminal")
        if run["started_at"] is None:
            # queued → CAS abort job（claim 竞态由 expect_status='queued' 裁决：
            # CAS 赢 = job 未被 claim → 直接 canceled；输 = worker 已在跑 → 落
            # running 分支走 cancel_requested。async_job_id 尚未回写（enqueue 窗口）
            # 也按 CAS 赢处理 —— worker 无从认领一个不存在的 job。
            job_id = run.get("async_job_id")
            cas_won = True
            if job_id is not None:
                try:
                    cas_won = self.job_repo.mark_terminal(
                        int(job_id),
                        status="aborted",
                        result={"outcome": "stopped", "reason": reason or "user_cancelled"},
                        expect_status="queued",
                    )
                except Exception as exc:  # noqa: BLE001 — job 侧失败按 CAS 输保守处理
                    logger.warning(f"[matter-run] cancel job CAS failed: {exc}")
                    cas_won = False
            if cas_won:
                canceled_result = None
                with self._transaction() as conn:
                    cursor = conn.execute(
                        "UPDATE matter_run SET canceled_at=?, "
                        "cancel_requested_at=COALESCE(cancel_requested_at, ?) "
                        "WHERE id=? AND started_at IS NULL "
                        "AND completed_at IS NULL AND canceled_at IS NULL",
                        (now, now, run_id),
                    )
                    if cursor.rowcount == 1:
                        row = conn.execute(
                            "SELECT * FROM matter_run WHERE id=?", (run_id,)
                        ).fetchone()
                        canceled_result = {"run": self._project_run(conn, dict(row))}
                if canceled_result is not None:
                    # 提交后广播 queued→canceled。
                    self._publish_run_changed(run_id, public_id)
                    return canceled_result
            refreshed = self.get_run(run_id)
            if refreshed is None:
                raise MatterError("E_CHILD_NOT_FOUND", f"run {run_id} not found")
            run = refreshed
            if run["canceled_at"] is not None or run["completed_at"] is not None:
                raise MatterError("E_INVALID_STATE", "run is already terminal")
        # running → cancel_requested_at + 尽力而为地按任务号和领取令牌停住 Gateway 里的这一轮
        # （阶段 3 契约 4.7）。令牌还没写入 = 还没发给 Gateway，没有可停的；停不住时 worker
        # 在终态看到 cancel_requested_at 仍会收敛 canceled。
        with self._transaction() as conn:
            conn.execute(
                "UPDATE matter_run SET cancel_requested_at="
                "COALESCE(cancel_requested_at, ?) WHERE id=?",
                (now, run_id),
            )
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=?", (run_id,)
            ).fetchone()
            run = dict(row)
            projection = self._project_run(conn, run)
        # 提交后广播 running→cancel_requested (前端 runs 列表即时显示「取消中」)。
        self._publish_run_changed(run_id, public_id)
        gateway_stop.stop_job_round(self.job_repo, run.get("async_job_id"))
        return {"run": projection}

    # ── 读面（runs REST / worker）──────────────────────────────────────────────

    def get_run(self, run_id: int) -> Optional[dict[str, Any]]:
        with self.repository.connect() as conn:
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=?", (run_id,)
            ).fetchone()
            return dict(row) if row else None

    def get_run_projection(self, public_id: str, run_id: int) -> dict[str, Any]:
        with self.repository.connect() as conn:
            matter = self._require_matter(conn, public_id)
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=? AND matter_id=?",
                (run_id, matter["id"]),
            ).fetchone()
            if row is None:
                raise MatterError("E_CHILD_NOT_FOUND", f"run {run_id} not found")
            return self._project_run(conn, dict(row))

    def list_runs(
        self,
        public_id: str,
        *,
        cursor: Optional[int] = None,
        limit: int = 50,
        status: Optional[str] = None,
        trigger_kind: Optional[str] = None,
    ) -> dict[str, Any]:
        if status is not None and status not in MATTER_RUN_LIFECYCLE_STATES:
            raise MatterError("E_INVALID_ARG", f"invalid run status filter: {status}")
        with self.repository.connect() as conn:
            matter = self._require_matter(conn, public_id)
            clauses = ["matter_id=?"]
            params: list[Any] = [matter["id"]]
            if trigger_kind:
                clauses.append("trigger_kind=?")
                params.append(trigger_kind)
            if cursor is not None:
                clauses.append("id < ?")
                params.append(cursor)
            params.append(limit + 1)
            rows = conn.execute(
                f"SELECT * FROM matter_run WHERE {' AND '.join(clauses)} "
                "ORDER BY id DESC LIMIT ?",
                params,
            ).fetchall()
            next_cursor = int(rows[limit - 1]["id"]) if len(rows) > limit else None
            items = [self._project_run(conn, dict(row)) for row in rows[:limit]]
            if status is not None:
                # lifecycle 是派生态（非列），窗口内内存过滤（agent_runs state 过滤同口径）。
                items = [item for item in items if item["lifecycle_state"] == status]
            return {"items": items, "next_cursor": next_cursor}

    def _project_run(
        self, conn: sqlite3.Connection, run: Mapping[str, Any]
    ) -> dict[str, Any]:
        out = dict(run)
        out["lifecycle_state"] = lifecycle_state(run)
        for source, target in (
            ("input_watermark_json", "input_watermark"),
            ("output_watermark_json", "output_watermark"),
            ("usage_json", "usage"),
            ("error_json", "error"),
            ("trigger_payload_json", "trigger_payload"),
        ):
            out[target] = self.repository._json(out.pop(source, None), None)
        upd = conn.execute(
            "SELECT id FROM matter_update WHERE agent_run_id=? ORDER BY id LIMIT 1",
            (run["id"],),
        ).fetchone()
        out["update_id"] = int(upd["id"]) if upd else None
        started = run.get("started_at")
        completed = run.get("completed_at")
        out["duration_ms"] = (
            max(0, int(completed) - int(started))
            if started is not None and completed is not None else None
        )
        return out

    # ── worker 终态 helpers（D3/D4）────────────────────────────────────────────

    def _publish_run_changed(
        self, run_id: int, public_id: Optional[str] = None
    ) -> None:
        """run lifecycle 迁移 → ``matter.run.changed``（perf-sse-realtime R1-5）。

        🔴 payload 用 **public_id**（sse-events.md 硬规则 —— 前端缓存键
        ``['matters','detail',publicId,'runs']`` 用的就是它, 内部数字 id 对不上）。
        只在事务提交后调; lossy 总线, 吞错; 前端降频后的 30s 兜底轮询仍在。
        """
        try:
            if public_id is None:
                with self.repository.connect() as conn:
                    row = conn.execute(
                        "SELECT m.public_id FROM matter_run mr "
                        "JOIN matter m ON m.id = mr.matter_id WHERE mr.id=?",
                        (run_id,),
                    ).fetchone()
                if row is None:
                    return
                public_id = str(row["public_id"])
            from src.events.publisher import safe_publish

            safe_publish(
                "matter.run.changed",
                data={"public_id": public_id, "run_id": int(run_id)},
                source="matter-run",
            )
        except Exception:
            pass

    def mark_started(self, run_id: int) -> Literal["started", "busy", "not_queued"]:
        """started_at CAS，返回三值（阶段 3 契约 4.3，与 `mark_dispatch_started` 同口径）：

        - ``started``：这一次写下了 started_at。
        - ``busy``：同事项另有执行中的派发，或另有已开始未结束的跟进运行（含撞上
          ``uq_matter_run_one_active``）。什么都不改，worker 把任务退回排队。
        - ``not_queued``：已开始 / 已结束 / 已取消 / 行不在了。
        """
        now = self.clock_ms()
        outcome: Literal["started", "busy", "not_queued"] = "not_queued"
        try:
            with self._transaction() as conn:
                run = conn.execute(
                    "SELECT matter_id FROM matter_run WHERE id=? AND started_at IS NULL "
                    "AND completed_at IS NULL AND canceled_at IS NULL",
                    (run_id,),
                ).fetchone()
                if run is not None:
                    matter_id = int(run["matter_id"])
                    busy = conn.execute(
                        "SELECT EXISTS(SELECT 1 FROM matter_item_dispatch WHERE matter_id=? "
                        "AND state=?) OR EXISTS(SELECT 1 FROM matter_run WHERE matter_id=? "
                        "AND id<>? AND started_at IS NOT NULL AND completed_at IS NULL "
                        "AND canceled_at IS NULL)",
                        (matter_id, MatterItemDispatchState.RUNNING.value, matter_id, run_id),
                    ).fetchone()[0]
                    if busy:
                        outcome = "busy"
                    elif conn.execute(
                        "UPDATE matter_run SET started_at=? WHERE id=? "
                        "AND started_at IS NULL AND completed_at IS NULL "
                        "AND canceled_at IS NULL",
                        (now, run_id),
                    ).rowcount == 1:
                        outcome = "started"
        except sqlite3.IntegrityError:
            return "busy"
        if outcome == "started":
            self._publish_run_changed(run_id)
        return outcome

    def finish_run(
        self,
        run_id: int,
        status: Optional[str] = None,
        *,
        output_watermark: Optional[Mapping[str, Any]] = None,
        usage: Optional[Mapping[str, Any]] = None,
        model: Optional[str] = None,
        cost_usd: Optional[float] = None,
        error: Optional[Mapping[str, Any]] = None,
        canceled: bool = False,
        chat_session_id: Optional[int] = None,
    ) -> bool:
        """写终态（幂等：已终态的行 no-op 返回 False）。

        ``canceled=True`` → 置 canceled_at、status 保持 NULL（D3）；否则 status 必须
        ∈ ok/noop/warn/fail + completed_at。error 与既有 error_json（propose 暂存的
        dropped）**合并**不覆盖。
        """
        if not canceled and status not in MATTER_RUN_STATUSES:
            raise ValueError(f"invalid matter_run status: {status!r}")
        now = self.clock_ms()
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=?", (run_id,)
            ).fetchone()
            if row is None:
                return False
            run = dict(row)
            if run["completed_at"] is not None or run["canceled_at"] is not None:
                return False
            error_payload = self.repository._json(run.get("error_json"), None)
            if not isinstance(error_payload, dict):
                error_payload = {}
            if error:
                error_payload.update(dict(error))
            sets: dict[str, Any] = {}
            if canceled:
                sets["canceled_at"] = now
            else:
                sets["status"] = status
                sets["completed_at"] = now
            if output_watermark is not None:
                sets["output_watermark_json"] = self._dump(dict(output_watermark))
            if usage is not None:
                sets["usage_json"] = self._dump(dict(usage))
            if model:
                sets["model"] = str(model)
            if cost_usd is not None:
                sets["cost_usd"] = float(cost_usd)
            if error_payload:
                sets["error_json"] = self._dump(error_payload)
            if isinstance(chat_session_id, int) and chat_session_id > 0:
                sets["chat_session_id"] = chat_session_id
            assignments = ", ".join(f"{column}=?" for column in sets)
            conn.execute(
                f"UPDATE matter_run SET {assignments} WHERE id=?",
                (*sets.values(), run_id),
            )
        # 事务提交后广播终态 (ok/noop/warn/fail/canceled)。
        self._publish_run_changed(run_id)
        return True

    def update_id_for_run(self, run_id: int) -> Optional[int]:
        with self.repository.connect() as conn:
            row = conn.execute(
                "SELECT id FROM matter_update WHERE agent_run_id=? ORDER BY id LIMIT 1",
                (run_id,),
            ).fetchone()
            return int(row["id"]) if row else None

    @classmethod
    def dropped_of(cls, run: Mapping[str, Any]) -> list[Any]:
        """error_json.dropped（propose 校验暂存的剔除明细）。"""
        raw = run.get("error_json")
        try:
            parsed = json.loads(raw) if isinstance(raw, str) else (raw or {})
        except (TypeError, json.JSONDecodeError):
            parsed = {}
        dropped = parsed.get("dropped") if isinstance(parsed, dict) else None
        return list(dropped) if isinstance(dropped, list) else []

    def recover_orphaned_runs(self) -> int:
        """worker 启动扫尾：async job 已 failed/aborted 但 run 未终态 → 收敛 fail。"""
        with self.repository.connect() as conn:
            try:
                rows = conn.execute(
                    "SELECT mr.id FROM matter_run mr "
                    "JOIN async_jobs aj ON aj.job_id = mr.async_job_id "
                    "WHERE mr.completed_at IS NULL AND mr.canceled_at IS NULL "
                    "AND aj.job_type=? AND aj.status IN ('failed','aborted')",
                    (MATTER_FOLLOWUP_JOB_TYPE,),
                ).fetchall()
            except sqlite3.OperationalError:
                return 0
        count = 0
        for row in rows:
            if self.finish_run(int(row["id"]), "fail", error={"code": "E_ORPHANED"}):
                count += 1
        if count:
            logger.warning(f"[matter-run] converged {count} orphaned run(s) → fail")
        return count

    # ── propose（D6）──────────────────────────────────────────────────────────

    def propose_update(
        self, public_id: str, run_id: int, payload: Mapping[str, Any]
    ) -> dict[str, Any]:
        """run 语境专属提案落库。**不 bump matter.version**（提案不是 aggregate 变更）。

        matter_id/run_id/from_event_id/to_event_id/anchored_matter_version 全部
        服务端从 run 语境盖章（入参 schema 里根本没有这些字段）。
        """
        now = self.clock_ms()
        with self._transaction() as conn:
            matter = self._require_matter(conn, public_id)
            row = conn.execute(
                "SELECT * FROM matter_run WHERE id=? AND matter_id=?",
                (run_id, matter["id"]),
            ).fetchone()
            if row is None:
                raise MatterError("E_CHILD_NOT_FOUND", f"run {run_id} not found")
            run = dict(row)
            if run["started_at"] is None:
                raise MatterError("E_INVALID_STATE", "run has not started")
            if run["completed_at"] is not None or run["canceled_at"] is not None:
                raise MatterError("E_INVALID_STATE", "run is already terminal")
            existing = conn.execute(
                "SELECT id FROM matter_update WHERE agent_run_id=? LIMIT 1",
                (run_id,),
            ).fetchone()
            if existing is not None:
                raise MatterError(
                    "E_PROPOSAL_EXISTS", "this run already submitted a proposal"
                )
            raw_changes = [
                dict(change)
                for change in (payload.get("changes") or [])
                if isinstance(change, Mapping)
            ]
            validated, dropped = self._validate_changes(conn, matter, raw_changes)
            summary = self._optional_text(payload.get("summary"))
            if dropped:
                self._stash_dropped(conn, run_id, dropped)
            if not validated and summary is None:
                # 全剔 + 无 summary → 不落 Update（终态 warn 由 worker 凭 dropped 判）。
                return {"update_id": None, "dropped": dropped}
            from_event_id, to_event_id = self._proposal_event_bounds(conn, int(matter["id"]))
            created_by_id = run.get("agent_profile_id") or f"matter:{matter['public_id']}"
            citations = [
                dict(source)
                for change in validated
                for source in (change.get("sources") or [])
                if isinstance(source, Mapping)
            ]
            confidence = payload.get("confidence")
            update_id = self.repository.insert_update(
                conn,
                {
                    "matter_id": matter["id"],
                    "review_status": "pending",
                    "summary": summary,
                    "from_event_id": from_event_id,
                    "to_event_id": to_event_id,
                    "anchored_matter_version": int(matter["version"]),
                    "original_proposal_json": self._dump(dict(payload)),
                    "changes_json": self._dump(validated),
                    "citations_json": self._dump(citations),
                    "confidence": (
                        float(confidence) if isinstance(confidence, (int, float)) else None
                    ),
                    "agent_run_id": run_id,
                    "created_by_kind": "agent",
                    "created_by_id": created_by_id,
                    "created_at": now,
                },
            )
            self._append_event(
                conn,
                matter_id=matter["id"],
                kind=UPDATE_PROPOSED,
                actor=Actor(kind="agent", actor_id=created_by_id),
                source="agent_run",
                dedupe_key=f"matter_run:{run_id}:update_proposed",
                reason=None,
                update_id=update_id,
                payload={
                    "update_id": update_id,
                    "run_id": run_id,
                    "change_count": proposal_change_count(validated, summary),
                },
                happened_at=now,
            )
            AttentionService(self.repository, clock_ms=self.clock_ms)._open_episode_in_conn(
                conn,
                AttentionFact(
                    int(matter["id"]),
                    "needs_review",
                    f"update:{update_id}",
                    "info",
                    "有一条 Agent 提案等待评审",
                    {"update_id": update_id},
                    reason_code="needs_review",
                ),
                now,
            )
        # 🔴 事务 **commit 之后**才发通知（`_flush_changed` 同款纪律）：事务内发 =
        # 通知先到、DB 后提交，用户点进面板看不到那条提案；而且 NotifyCenter 另开连接写
        # 同一个库，事务里调会直接撞 `database is locked`（BEGIN IMMEDIATE 还没提交）。
        self._publish_update_notification(
            str(matter["public_id"]), notice_title(matter), update_id, summary
        )
        return {"update_id": update_id, "dropped": dropped}

    def propose_system_update(
        self,
        public_id: str,
        *,
        source: str,
        dedupe_key: str,
        proposal: Mapping[str, Any],
        citations: Sequence[Mapping[str, Any]],
        event_payload: Mapping[str, Any],
    ) -> dict[str, Any]:
        """不绑定运行的系统提案落库（Teams 会话摘要 / 会议纪要）。**只产出待审提案**。

        `proposal` 至少含 `summary` 和 `changes`，整份原样存进 `original_proposal_json`；
        摘要、纪要的文本是不可信内容，这里只当提案正文存，不据此做任何决定。
        幂等以事件的 `dedupe_key` 为准：同一个键再调一次不写任何东西、不广播。
        不推进 matter.version（提案不是事项本身的变更，同 `propose_update`）。
        """
        if source not in SYSTEM_PROPOSAL_SOURCES:
            raise MatterError("E_INVALID_ARG", f"unsupported system proposal source: {source!r}")
        dedupe_key = self._dedupe(dedupe_key)
        now = self.clock_ms()
        with self._transaction() as conn:
            if self.repository.find_event(conn, dedupe_key) is not None:
                return {"update_id": None, "dropped": []}
            matter = self._require_matter(conn, public_id)
            raw_changes = [
                dict(change)
                for change in (proposal.get("changes") or [])
                if isinstance(change, Mapping)
            ]
            validated, dropped = self._validate_changes(conn, matter, raw_changes)
            summary = self._optional_text(proposal.get("summary"))
            if dropped:
                logger.warning(
                    f"[matter-proposal] {source} dropped changes "
                    f"matter={public_id} dedupe_key={dedupe_key}: {dropped}"
                )
            if not validated and summary is None:
                return {"update_id": None, "dropped": dropped}
            from_event_id, to_event_id = self._proposal_event_bounds(conn, int(matter["id"]))
            update_id = self.repository.insert_update(
                conn,
                {
                    "matter_id": matter["id"],
                    "review_status": "pending",
                    "summary": summary,
                    "from_event_id": from_event_id,
                    "to_event_id": to_event_id,
                    "anchored_matter_version": int(matter["version"]),
                    "original_proposal_json": self._dump(dict(proposal)),
                    "changes_json": self._dump(validated),
                    "citations_json": self._dump([dict(c) for c in citations]),
                    "confidence": None,
                    "agent_run_id": None,
                    "created_by_kind": "system",
                    "created_by_id": source,
                    "created_at": now,
                },
            )
            self._append_event(
                conn,
                matter_id=matter["id"],
                kind=UPDATE_PROPOSED,
                actor=Actor(kind="system", actor_id=source),
                source=source,
                dedupe_key=dedupe_key,
                reason=None,
                update_id=update_id,
                payload={**event_payload, "update_id": update_id},
                happened_at=now,
            )
        return {"update_id": update_id, "dropped": dropped}

    # ── 行动项派发 run 的交付（task 08-25 批次 3）───────────────────────────────────

    def _proposal_event_bounds(
        self, conn: sqlite3.Connection, matter_id: int
    ) -> tuple[Any, Any]:
        """提案锚的事件窗 ``(from_event_id, to_event_id)``：上次被接受的提案看到哪 → 现在到哪。"""
        from_row = conn.execute(
            "SELECT to_event_id FROM matter_update WHERE matter_id=? "
            "AND review_status='accepted' "
            "ORDER BY COALESCE(accepted_at, created_at) DESC, id DESC LIMIT 1",
            (matter_id,),
        ).fetchone()
        to_row = conn.execute(
            "SELECT MAX(id) AS max_id FROM matter_event WHERE matter_id=?",
            (matter_id,),
        ).fetchone()
        return (
            from_row["to_event_id"] if from_row else None,
            to_row["max_id"] if to_row else None,
        )

    def report_item_dispatch(
        self, public_id: str, dispatch_id: int, payload: Mapping[str, Any]
    ) -> dict[str, Any]:
        """行动项派发 run 的**唯一**交付通道（`matter_item_report` 工具的落库端）。

        二选一，且必居其一：
          · 有产出 → summary / changes 落成 pending 提案，派发 `running → proposed`；
          · 缺关键信息 → question 落在派发行上，`running → awaiting_input`，本轮结束。
        `reply_draft` 是写好等用户发的回信，跟着 summary 一起交，落在 `matter_item_draft`；
        正文不合格时整次交付被拒，派发留在 `running`，模型当轮就能重写。

        🔴 分支约束（XOR）**在这里判**，不进 tool schema 顶层 —— schema 分支两次把整条工具链
        打瘫的前科见 `_validate_changes` 上方的 D11 注记。
        🔴 状态迁移一律走 CAS（`deliver_dispatch`），不信 agent 自述：「已经交付过一次」因此
        是结构性的（第二次调用撞 `state != running` → 409），不靠额外记一个标志位。
        """
        with self.repository.connect() as conn:
            matter = self._require_matter(conn, public_id)
            dispatch = self.repository.get_dispatch(
                conn, dispatch_id, matter_id=int(matter["id"])
            )
        if dispatch is None:
            raise MatterError("E_CHILD_NOT_FOUND", f"dispatch {dispatch_id} not found")
        if str(dispatch["state"]) != MatterItemDispatchState.RUNNING.value:
            raise MatterError(
                "E_INVALID_STATE",
                f"dispatch is {dispatch['state']}, not running",
                hint="Each dispatch attempt delivers at most once.",
            )
        needs_input = payload.get("needs_input")
        reply_draft = payload.get("reply_draft")
        summary = self._optional_text(payload.get("summary"))
        raw_changes = [
            dict(change)
            for change in (payload.get("changes") or [])
            if isinstance(change, Mapping)
        ]
        if needs_input is not None and (
            raw_changes or summary is not None or reply_draft is not None
        ):
            raise MatterError(
                "E_INVALID_ARG",
                "needs_input and a result (summary/changes/reply_draft) are mutually exclusive",
            )
        if reply_draft is not None and summary is None:
            raise MatterError("E_INVALID_ARG", "reply_draft must come with a summary")
        if needs_input is None and not raw_changes and summary is None:
            raise MatterError(
                "E_INVALID_ARG",
                "report needs either a result (summary/changes) or needs_input",
            )
        if needs_input is not None:
            delivered = self.deliver_dispatch(dispatch_id, question=needs_input)
            return {
                "dispatch_id": dispatch_id,
                "state": delivered.get("state"),
                "update_id": None,
                "dropped": [],
                "accepted": False,
            }

        item_id = int(dispatch["item_id"])
        attempt = int(dispatch["attempt_count"])
        autonomous = (
            str(dispatch["exec_profile"]) == MatterItemExecProfile.AUTONOMOUS.value
        )
        draft = (
            prepare_draft(self, dispatch, reply_draft) if reply_draft is not None else None
        )
        now = self.clock_ms()
        with self._transaction() as conn:
            matter = self._require_matter(conn, public_id)
            validated, dropped = self._validate_changes(conn, matter, raw_changes)
            validated, out_of_scope = self._scope_changes_to_item(validated, item_id)
            dropped = [*dropped, *out_of_scope]
            if draft is not None:
                validated, unsent = self._drop_closing_changes(validated)
                dropped = [*dropped, *unsent]
                save_draft(conn, draft, now)
            if not validated and summary is None:
                # 全剔且没有 summary → 不落提案，派发**留在 running**：模型拿着 dropped 明细
                # 还能在同一轮里改对再报一次。「每次派发至多一次交付」说的是**成功**那一次。
                return {
                    "dispatch_id": dispatch_id,
                    "state": str(dispatch["state"]),
                    "update_id": None,
                    "dropped": dropped,
                    "accepted": False,
                }
            from_event_id, to_event_id = self._proposal_event_bounds(
                conn, int(matter["id"])
            )
            created_by_id = str(dispatch["executor_id"])
            citations = [
                dict(source)
                for change in validated
                for source in (change.get("sources") or [])
                if isinstance(source, Mapping)
            ]
            update_id = self.repository.insert_update(
                conn,
                {
                    "matter_id": matter["id"],
                    "review_status": "pending",
                    "summary": summary,
                    "from_event_id": from_event_id,
                    "to_event_id": to_event_id,
                    "anchored_matter_version": int(matter["version"]),
                    # 回信只存在它自己的表里，提案不另留一份。没写进去的跟提案一起留着，
                    # 结果里要向用户说明。
                    "original_proposal_json": self._dump(
                        {
                            **{k: v for k, v in payload.items() if k != "reply_draft"},
                            "dropped": dropped,
                        }
                    ),
                    "changes_json": self._dump(validated),
                    "citations_json": self._dump(citations),
                    "confidence": None,
                    "agent_run_id": None,
                    "item_dispatch_id": dispatch_id,
                    "created_by_kind": "agent",
                    "created_by_id": created_by_id,
                    "created_at": now,
                },
            )
            self._append_event(
                conn,
                matter_id=matter["id"],
                kind=UPDATE_PROPOSED,
                actor=Actor(kind="agent", actor_id=created_by_id),
                source="agent_run",
                dedupe_key=f"item_dispatch:{dispatch_id}:update_proposed:{attempt}",
                reason=None,
                item_id=item_id,
                update_id=update_id,
                payload={
                    "update_id": update_id,
                    "dispatch_id": dispatch_id,
                    "change_count": proposal_change_count(validated, summary),
                },
                happened_at=now,
            )
            if not autonomous:
                # autonomous 档下一步就自动采纳了 —— 开一条「有提案待评审」的关注信号、再在
                # 一秒内被清账循环收掉，只是噪音。等人审的两档才需要它。
                AttentionService(
                    self.repository, clock_ms=self.clock_ms
                )._open_episode_in_conn(
                    conn,
                    AttentionFact(
                        int(matter["id"]),
                        "needs_review",
                        f"update:{update_id}",
                        "info",
                        "有一条 Agent 提案等待评审",
                        {"update_id": update_id},
                        reason_code="needs_review",
                    ),
                    now,
                )
        # 事务外：先把派发行推进到 proposed（accept 的回钩认的就是这一步的状态），
        # 再看要不要自动采纳。顺序不能反 —— `_settle_dispatch_for_update` 只结算停在
        # proposed 的行。
        delivered = self.deliver_dispatch(dispatch_id, update_id=update_id)
        state = str(delivered.get("state") or MatterItemDispatchState.PROPOSED.value)
        accepted = False
        if autonomous:
            accepted = self._auto_accept_item_update(
                public_id, update_id, dispatch_id, attempt
            )
        if accepted:
            state = MatterItemDispatchState.DONE.value
            self._publish_auto_accepted_notification(
                str(matter["public_id"]),
                notice_title(matter),
                item_id,
                update_id,
                dispatch,
                summary,
                reply_ready=draft is not None,
            )
        else:
            # 自动采纳没做成的提案也走这里：它在等人审，不能没有声音。
            self._publish_update_notification(
                str(matter["public_id"]), notice_title(matter), update_id, summary, dispatch
            )
        return {
            "dispatch_id": dispatch_id,
            "state": state,
            "update_id": update_id,
            "dropped": dropped,
            "accepted": accepted,
        }

    def _drop_closing_changes(
        self, changes: list[dict[str, Any]]
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """回信还没发，任务不算完：去掉把这条行动项标成完成或取消的那部分改动。"""
        kept: list[dict[str, Any]] = []
        dropped: list[dict[str, Any]] = []
        for change in changes:
            patch: dict[str, Any] = {}
            if change.get("kind") == "action" and change.get("target") is not None:
                patch = self._action_item_patch(str(change.get("id") or ""), change)
            if patch.get("status") not in CLOSED_ITEM_STATUSES:
                kept.append(change)
                continue
            dropped.append(
                {
                    "id": str(change.get("id") or ""),
                    "kind": "action",
                    "reason": "reply_not_sent_yet",
                }
            )
            rest = {
                key: value for key, value in patch.items() if key not in ("status", "completed_at")
            }
            if rest:
                kept.append({**change, "after": rest})
        return kept, dropped

    @staticmethod
    def _scope_changes_to_item(
        changes: list[dict[str, Any]], item_id: int
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """把 change 集裁到「这一条行动项」的半径内。返回 (保留的, 剔除明细)。

        🔴 这是 autonomous 档的实际作用半径，不只是产品口味：那一档落库即采纳，所以
        「派出去推一条行动项」绝不能顺手改掉事项本身的状态 / 目标（`kind=field`），也不能
        去动别的条目。越界的一律剔除并把明细回给模型 —— 它当轮就知道自己写错了什么。
        """
        kept: list[dict[str, Any]] = []
        dropped: list[dict[str, Any]] = []

        def drop(change: Mapping[str, Any], reason: str, **extra: Any) -> None:
            dropped.append(
                {
                    "id": str(change.get("id") or ""),
                    "kind": str(change.get("kind") or ""),
                    "reason": reason,
                    **extra,
                }
            )

        for change in changes:
            kind = str(change.get("kind") or "")
            if kind not in ITEM_RUN_CHANGE_KINDS:
                drop(change, "change_kind_not_allowed_for_item_run")
                continue
            if kind == "action":
                target = change.get("target")
                target_id = target.get("id") if isinstance(target, Mapping) else None
                # target 为空 = 新建一条子任务（合法）；带 target 就必须是**这一条**。
                # `_validate_changes` 已经保证了 target_id 是本事项里活着的 item。
                if target_id is not None and int(target_id) != item_id:
                    drop(
                        change,
                        "action_target_outside_dispatch",
                        target_id=target_id,
                    )
                    continue
            kept.append(change)
        return kept, dropped

    def _auto_accept_item_update(
        self, public_id: str, update_id: int, dispatch_id: int, attempt: int
    ) -> bool:
        """autonomous 档：提案落库后**立即**按既有 accept 内核采纳（actor=system）。

        🔴 走的是与 owner 点「接受」完全同一条路径（`accept_update`）—— 逐条应用、写
        `update_accepted` 事件、把派发结算成 done、可撤销面照旧。这一档省掉的只是「等人点」，
        不是审计与可逆性。

        失败（提案被并发写作废 / 版本竞态）不抛：提案已经在库里了，退回「等 owner 审」比
        把这一轮判死更诚实。返回是否真的采纳了。
        """
        try:
            for tries_left in reversed(range(_AUTO_ACCEPT_TRIES)):
                with self.repository.connect() as conn:
                    matter = self._require_matter(conn, public_id)
                try:
                    self.accept_update(
                        public_id,
                        update_id,
                        expected_version=int(matter["version"]),
                        idempotency_key=f"item_dispatch:{dispatch_id}:auto_accept:{attempt}",
                        source="agent_run",
                        actor=Actor(kind="system"),
                    )
                    return True
                except MatterError as exc:
                    # 读版本号和写之间别的写入落了库（收集箱里几条任务会同时交付）：按新版本
                    # 再来。改到同一处的写入会把提案标成过期，那种走外层，不会被重试盖过去。
                    if exc.code != "E_VERSION_CONFLICT" or not tries_left:
                        raise
        except Exception as exc:  # noqa: BLE001 — 采纳失败退回等人审，绝不反噬已落库的提案
            logger.warning(
                f"[matter-dispatch] autonomous accept failed "
                f"dispatch_id={dispatch_id} update_id={update_id}: {exc}"
            )
            return False

    def _publish_auto_accepted_notification(
        self,
        public_id: str,
        matter_title: str,
        item_id: int,
        update_id: int,
        dispatch: Mapping[str, Any],
        summary: Optional[str],
        *,
        reply_ready: bool = False,
    ) -> None:
        """自动采纳之后告诉用户做了什么：没有评审卡，这条通知是任务做完的唯一提示。
        `reply_ready` = 交出的是一封等用户发的回信。

        投递方式照用户给「后台 Agent 完成结果」选的来（同 `run_worker._announce_terminal`），
        助手自己开始的在免打扰时段只进通知中心。
        整段吞异常，理由同 `_publish_update_notification`。
        """
        dispatch_id = int(dispatch["id"])
        try:
            delivery = str(
                load_notification_prefs(self.repository.db_path)["agentResultsDelivery"]
            )
            if delivery == "off":
                return
            if self.hold_dispatch_banner(dispatch):
                delivery = "center_only"
            with self.repository.connect() as conn:
                item = conn.execute(
                    "SELECT title FROM matter_item WHERE id=?", (item_id,)
                ).fetchone()
                undoable = update_id in undoable_updates(conn, [update_id])
            item_title = str(item["title"]) if item is not None else "行动项"
            self._notify_center.publish(
                category="results",
                source=_NOTIFY_SOURCE,
                title=(
                    f"{matter_title} · 回信写好了：「{item_title}」"
                    if reply_ready
                    else f"{matter_title} · 助手处理了「{item_title}」"
                ),
                body=(summary or "").strip() or (
                    "结果已经写进事项，可以在事项里撤销。" if undoable else "结果已经写进事项。"
                ),
                severity="info",
                dedupe_key=f"item_dispatch_done:{dispatch_id}",
                payload={
                    "link": {"type": "matter", "publicId": public_id, "itemId": item_id},
                    "dispatch_id": dispatch_id,
                    "delivery": delivery,
                },
                system_only=delivery == "system_only",
            )
        except Exception as exc:  # noqa: BLE001 — 通知失败不反噬已采纳的提案
            logger.warning(
                f"[matter-run] notify auto-accepted failed dispatch_id={dispatch_id}: {exc}"
            )

    def _publish_update_notification(
        self,
        public_id: str,
        matter_title: str,
        update_id: int,
        summary: Optional[str],
        dispatch: Mapping[str, Any] | None = None,
    ) -> None:
        """提案落库 → 通知中心「待审阅」条目（task 08-20-notification-center, design §7）。
        ``dispatch`` 是交出这份提案的行动项派发，别的来源没有。

        与同事务开的 `needs_review` attention 信号并存：那是事项内的关注信号，这是
        全局收件面的一条待审阅。整段吞异常 —— 提案已经提交了，通知失败不该让这次写
        看起来失败（`MatterService._flush_changed` 同款纪律）。
        """
        try:
            quiet = dispatch is not None and self.hold_dispatch_banner(dispatch)
            self._notify_center.publish(
                category="reviews",
                source=_NOTIFY_SOURCE,
                title=f"{matter_title} · 有新提案待审阅",
                body=(summary or "").strip(),
                severity="info",
                dedupe_key=f"matter_update:{update_id}",
                payload={
                    "link": {
                        "type": "matter",
                        "publicId": public_id,
                        **({"itemId": int(dispatch["item_id"])} if dispatch is not None else {}),
                    },
                    "update_id": update_id,
                    **({"delivery": "center_only"} if quiet else {}),
                },
            )
        except Exception as exc:  # noqa: BLE001 — 通知失败不反噬已提交的提案
            logger.warning(
                f"[matter-run] notify publish failed update_id={update_id}: {exc}"
            )

    def _validate_changes(
        self,
        conn: sqlite3.Connection,
        matter: Mapping[str, Any],
        changes: list[dict[str, Any]],
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """防幻觉校验（D6 逐条）。返回 (保留的 changes, 剔除明细)。

        0812 起多一条通道：``kind=resource`` 除了「确认既有 link」，还能描述一份**新**外部
        资料（``change.resource`` = provider/kind/external_key/title/canonical_url）。新形状
        走 ``resource_proposal`` 单源校验：provider 必须落在「builtin + 已连接 connector」
        白名单里，external_key 按各 provider 既有约定，mailagent 侧还要真的存在。任一环节
        推导不出 → **剔除该 change**（fail-closed，不是放行）。
        """
        linked_resource_ids = {
            int(row["resource_id"])
            for row in conn.execute(
                "SELECT resource_id FROM matter_resource "
                "WHERE matter_id=? AND deleted_at IS NULL",
                (matter["id"],),
            )
        }
        live_item_ids = {
            int(row["id"])
            for row in conn.execute(
                "SELECT id FROM matter_item WHERE matter_id=? AND deleted_at IS NULL",
                (matter["id"],),
            )
        }
        validated: list[dict[str, Any]] = []
        dropped: list[dict[str, Any]] = []

        def drop(change: Mapping[str, Any], reason: str, **extra: Any) -> None:
            dropped.append(
                {
                    "id": str(change.get("id") or ""),
                    "kind": str(change.get("kind") or ""),
                    "reason": reason,
                    **extra,
                }
            )

        # 🔴 两趟：先把 kind=resource 的**新建**形状裁完，第二趟才轮到 fact —— 否则
        # 「fact 引用同一份提案里正在新建的 resource」这条合法引用会因为次序而认不出来。
        # 第一趟只记结论，change 的原始顺序由第二趟保持。
        new_resources, resource_errors = self._validate_new_resources(conn, changes)

        for change in changes:
            change_id = str(change.get("id") or "")
            kind = str(change.get("kind") or "")
            if kind not in MATTER_CHANGE_KINDS:
                drop(change, "invalid_kind")
                continue
            if kind == "resource" and change_id in resource_errors:
                error = resource_errors[change_id]
                drop(change, error.reason, detail=error.detail)
                continue
            if kind == "resource" and change_id in new_resources:
                # 归一后的身份回写进 change —— accept 侧读的是这份服务端产物，不是模型原话。
                change["resource"] = dict(new_resources[change_id])
            kept_sources: list[dict[str, Any]] = []
            foreign_sources: list[Any] = []
            for source in change.get("sources") or []:
                if not isinstance(source, Mapping):
                    continue
                resource_id = source.get("resource_id")
                source_change_id = source.get("change_id")
                if isinstance(resource_id, int) and resource_id in linked_resource_ids:
                    kept_sources.append(dict(source))
                elif (
                    resource_id is None
                    and isinstance(source_change_id, str)
                    and source_change_id in new_resources
                ):
                    # 本提案正在新建的资料：还没有 resource_id，用 change_id 引用。
                    kept_sources.append(dict(source))
                else:
                    foreign_sources.append(
                        resource_id if resource_id is not None else source_change_id
                    )
            change["sources"] = kept_sources
            if kind == "fact" and not kept_sources:
                drop(change, "fact_without_source", foreign_sources=foreign_sources)
                continue
            if kind == "field":
                target = change.get("target")
                field = target.get("field") if isinstance(target, Mapping) else None
                if field not in PROPOSAL_FIELD_WHITELIST:
                    drop(change, "field_not_allowed", field=field)
                    continue
                # A3：due_at 必须是 epoch 毫秒。在 propose 侧就剔除（agent 当轮拿到
                # dropped 明细能自纠），不让秒值躺进提案等 owner accept 时才炸。
                if field == "due_at":
                    try:
                        self._require_epoch_ms("due_at", change.get("after"))
                    except MatterError:
                        drop(
                            change, "timestamp_not_epoch_ms",
                            field="due_at", value=change.get("after"),
                        )
                        continue
                # 其余字段的值（状态枚举 / 完成标志形状）用 accept 落库的同一份判据预检。
                try:
                    self._field_change_columns(change_id, field, change.get("after"))
                except MatterError as exc:
                    drop(change, "field_value_invalid", field=field, detail=exc.message)
                    continue
            if kind == "inference":
                change["is_inference"] = True
            if kind == "progress":
                # task 08-25：跟进 run 对进展的唯一通道。三条判据与 service 落行时那道
                # backstop 同源；在这里剔除是为了让 agent **当轮**就从 dropped 明细里
                # 看到自己写错了什么（accept 时才炸的话，报错落在 owner 头上）。
                # 🔴 分支约束一律在这里判，不进 tool schema 顶层（prompt/schema 两连败）。
                spec = change.get("progress")
                if not isinstance(spec, Mapping):
                    drop(change, "progress_spec_missing")
                    continue
                progress_kind = str(spec.get("kind") or "")
                if progress_kind not in MATTER_PROGRESS_KINDS:
                    drop(change, "progress_kind_invalid", progress_kind=progress_kind)
                    continue
                if not str(spec.get("title") or "").strip():
                    drop(change, "progress_title_missing")
                    continue
                if spec.get("happened_at") is not None:
                    try:
                        self._require_epoch_ms("happened_at", spec.get("happened_at"))
                    except MatterError:
                        drop(
                            change, "timestamp_not_epoch_ms",
                            field="happened_at", value=spec.get("happened_at"),
                        )
                        continue
                # refs 形状同判（与 accept 落行的 normalize_progress_refs 同一判据，
                # 它抛 ValueError）—— 坏 ref 若留到 accept 才炸，掀掉的是 owner 的整次接受。
                try:
                    normalize_progress_refs(spec.get("refs"))
                except ValueError:
                    drop(change, "progress_refs_invalid", refs=spec.get("refs"))
                    continue
            if kind == "action":
                target = change.get("target")
                if target is not None:
                    item_id = (
                        target.get("id") if isinstance(target, Mapping) else None
                    )
                    if not isinstance(item_id, int) or item_id not in live_item_ids:
                        drop(change, "action_target_missing", target_id=item_id)
                        continue
                after = change.get("after")
                if isinstance(after, Mapping):
                    bad_ts = None
                    for ts_field in ("due_at", "completed_at"):
                        if ts_field in after:
                            try:
                                self._require_epoch_ms(ts_field, after.get(ts_field))
                            except MatterError:
                                bad_ts = ts_field
                                break
                    if bad_ts is not None:
                        drop(
                            change, "timestamp_not_epoch_ms",
                            field=bad_ts, value=after.get(bad_ts),
                        )
                        continue
                try:
                    if target is not None:
                        self._action_item_patch(change_id, change)
                    else:
                        # 评审界面显示和修改的是 text，标题写在 after 里时补过去。
                        change["text"] = self._new_action_fields(change_id, change)["title"]
                except MatterError as exc:
                    drop(change, "action_value_invalid", detail=exc.message)
                    continue
            validated.append(change)
        return validated, dropped

    def _validate_new_resources(
        self, conn: sqlite3.Connection, changes: list[dict[str, Any]]
    ) -> tuple[dict[str, dict[str, Any]], dict[str, ResourceProposalError]]:
        """第一趟：裁 ``kind=resource`` 里描述**新**资料的那些条。

        返回 ``({change_id: 归一后的 spec}, {change_id: 失败原因})``。既有形状
        （``target.id`` 确认既有 link）不出现在任何一张表里 —— 那条分支一字未动。
        """

        def find_email(message_id: str) -> int | None:
            # 尖括号有的来源存了、有的没存；两种写法各有一封时说不清是哪封，当作没找到。
            bare = message_id.strip("<>")
            rows = conn.execute(
                "SELECT internal_id FROM email_metadata WHERE message_id IN (?, ?)",
                (bare, f"<{bare}>"),
            ).fetchall()
            return int(rows[0]["internal_id"]) if len(rows) == 1 else None

        allowed = propose_allowed_providers(self._resolve_settings())
        kept: dict[str, dict[str, Any]] = {}
        errors: dict[str, ResourceProposalError] = {}
        for change in changes:
            if str(change.get("kind") or "") != "resource":
                continue
            spec = new_resource_spec(change)
            if spec is None:
                continue
            change_id = str(change.get("id") or "")
            target = change.get("target")
            if isinstance(target, Mapping) and target.get("id") is not None:
                # 「确认既有 link」与「新建关联」是互斥的两个形态（gateway zod 也这么拒）。
                # 两个都给 = 说不清要做哪件事 —— 不猜，剔除。
                errors[change_id] = ResourceProposalError(
                    "resource_spec_invalid",
                    "a resource change confirms target.id or proposes resource, never both",
                )
                continue
            try:
                kept[change_id] = normalize_new_resource(
                    canonical_new_resource_spec(spec, find_email=find_email),
                    allowed_providers=allowed,
                    exists=lambda provider, kind, key: self.repository.resource_available(
                        conn, provider, kind, key
                    ),
                )
            except ResourceProposalError as exc:
                errors[change_id] = exc
        return kept, errors

    def _stash_dropped(
        self, conn: sqlite3.Connection, run_id: int, dropped: list[dict[str, Any]]
    ) -> None:
        """把剔除明细并进 run.error_json（worker 终态时凭它判 warn 并保留进最终 error_json）。"""
        row = conn.execute(
            "SELECT error_json FROM matter_run WHERE id=?", (run_id,)
        ).fetchone()
        payload = self.repository._json(row["error_json"], None) if row else None
        if not isinstance(payload, dict):
            payload = {}
        payload["dropped"] = [*payload.get("dropped", []), *dropped]
        conn.execute(
            "UPDATE matter_run SET error_json=? WHERE id=?",
            (self._dump(payload), run_id),
        )
