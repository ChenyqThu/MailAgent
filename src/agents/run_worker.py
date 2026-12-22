"""``AgentRunWorker`` —— custom agent headless run 的执行外壳（S4 W2, ADR D1/D2/D4）。

调度器（阶段 3 契约 4.1 至 4.3）：交互、后台两条通道各有并发上限（``src/agents/lanes.py``），
领取时跳过占用键冲突的任务（同事项的锚定运行、同一个助手、联系人治理、电脑操作各一次一个）。
它**不跑** tool loop —— 只 claim + poke，真正的多轮 tool loop 在 gateway 路径 C（W3）：

    list_queued → claim_job → set_claim_token(能力令牌) → POST gateway /api/ai/agent-run
    {jobId, claimToken}（poke，不带权威事实）→ gateway 回拉 spec（本 wave 的 /api/agent-runs/
    {id}/spec CAS one-shot）→ drain → 同步响应 {ok,outcome,...} → 映射 async_jobs 终态。

🔴 绝不悬挂 running：任何路径（gateway 未起 / 超时 / 连接拒绝 / 非 2xx / 坏响应 / 未预期异常）
都收敛到结构化 ``failed`` + last_error（``E_GATEWAY_DOWN`` / ``E_RUN_TIMEOUT`` / gateway 错误码
透传）。gateway 端点 W3 才存在——本 wave 全靠 mock httpx 测；真实环境连不上 → E_GATEWAY_DOWN。

孤儿回收走 ``recover_orphaned_agents``（仅 agent 族，不碰维护 job → 无 JobWorker 竞态），
在任何通道开跑之前只做一次。flag ``MAILAGENT_CUSTOM_AGENTS_ENABLED`` 门控启动（off
→ service.py 零启动）。
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import secrets
import sqlite3
import threading
import time
import traceback
from typing import TYPE_CHECKING, Any, Callable, Optional

import httpx
from loguru import logger

from src.agents import gateway_stop
from src.agents.lanes import LANE_CAPACITY, lane_of, occupancy_keys
from src.agents.run_state import derive_agent_run_state
from src.agents.trigger import Budget, parse_budget
from src.notify.center import NotifyCenter
from src.notify.prefs import (
    MEETING_PREP_PRESET_AGENT_ID,
    load_notification_prefs,
    record_meeting_prep_session,
)

if TYPE_CHECKING:
    from src.reports.store import ReportStore
    from src.sync.async_jobs import AsyncJob, AsyncJobRepository

# gateway loopback 默认端口（与 ai_gateway_proxy._resolve_gateway_port / config.ts 同源）。
_DEFAULT_AI_GATEWAY_PORT = 8300
# httpx 总超时 = spec.maxRunSeconds + 余量（drain 有界，超时兜底防 worker 卡死）。
_HTTP_MARGIN_SEC = 30
_CONNECT_TIMEOUT_SEC = 10.0
# 「待审批」待办通知的 dedupe_key 前缀（publish / resolve / 过期归档三处共用一个常量）。
_PAUSED_DEDUPE_PREFIX = "agent_run_paused:"
# 审批 TTL 过期归档的扫描节拍与窗口（寄生主循环空闲轮，不新增 tick）。
_PAUSED_SWEEP_INTERVAL_SEC = 60.0
# 后台维护的节拍（审批过期归档、每个本地日一次的账本清理）。
_MAINTENANCE_INTERVAL_SEC = 60.0
# 开始 CAS 返回 busy 的任务退回排队后，这么久之内调度器不再领它（阶段 3 契约 4.3）。
_BUSY_BACKOFF_SEC = 30.0
# 调度器每次从排队表取多少条；还有通道没满时接着往下翻。
_QUEUE_PAGE_SIZE = 100
_PAUSED_SWEEP_SCAN_LIMIT = 100
# 行动项运行收尾后，等这么久再判要不要发受阻、结果未知通知（阶段 3 契约 10.5）：Gateway
# 不等上报队列排空就回包，带副作用调用的成功结束可能晚到几秒。
_ATTENTION_DELAY_SEC = 5.0
# 受阻、结果未知通知的标题里行动项标题的上限（契约 10.5）。
_ATTENTION_TITLE_MAX_CHARS = 80
# 契约 10.5 的正文：写死的句子，不含任何用户内容。
_ATTENTION_BODY = {
    "E_BUDGET_TASK": "这个任务的费用到了上限，打开事项可以继续。",
    # 每日总额受阻发的是当天的汇总，一天一条（_notify_daily_budget_once）。
    "E_BUDGET_DAILY": "今天的任务预算已经用完，之后受阻的任务不再逐条通知。",
    "unknown": "这一轮在改动资料库、存回信草稿或操作别的应用时中断，可能已经生效，请先确认。",
}
# 当天任务预算用完的汇总通知：一个本地日一条，键是这个前缀加日期。
_DAILY_BUDGET_DEDUPE_PREFIX = "item_dispatch_budget_daily:"
_DAILY_BUDGET_TITLE = "任务预算 · 受阻"
# matter run.error_json 里 gateway 原文的两段上限（读者不同，见 _matter_error_payload）。
_ERROR_MESSAGE_MAX_CHARS = 500
_ERROR_DETAIL_MAX_CHARS = 1500

# 通知正文里的错误码说明。last_error 仍存错误码（契约不变），只有给人看的文案换成说明，
# 并在括号里保留原码便于排查。未收录的码原样显示。
_ERROR_CODE_TEXT = {
    "E_RUN_TIMEOUT": "运行超时，AI 在时限内没有完成",
    "E_GATEWAY_DOWN": "AI 服务未启动或连接不上",
    "E_GATEWAY_BAD_RESPONSE": "AI 服务返回了无法识别的结果",
    "E_AGENT": "AI 调用出错",
    "E_BUDGET_TIME": "运行超出时间预算",
    "E_QUOTA": "AI 额度不足",
    "E_UPSTREAM": "AI 上游服务出错",
    "E_RUN_STOPPED": "运行被手动停止",
    "E_RUN_ERROR": "运行出错",
    "E_WORKER_CRASH": "后台执行进程异常退出",
    "E_RUN_ACTIVE": "同一会话已有运行在进行",
}


def describe_error_code(code: Optional[str]) -> str:
    """错误码 → 「说明（原码）」。空 → 空串；未收录 → 原码。"""
    code = (code or "").strip()
    if not code:
        return ""
    if code.startswith("E_GATEWAY_HTTP_"):
        return f"AI 服务请求失败（{code}）"
    text = _ERROR_CODE_TEXT.get(code)
    return f"{text}（{code}）" if text else code


def _crash_where(exc: BaseException) -> str:
    """崩溃日志里的异常：只写类型和抛出的「文件名:行号」。

    异常消息可能带邮件内容，不进日志；消息里的花括号还会让 loguru 格式化时抛 KeyError。
    """
    frame = traceback.extract_tb(exc.__traceback__)[-1]
    return f"{type(exc).__name__} at {os.path.basename(frame.filename)}:{frame.lineno}"


class _GatewayPokeError(Exception):
    """poke gateway 失败的结构化载体（code → async_jobs.last_error, message → result_json.errorMessage）。"""

    def __init__(self, code: str, message: Optional[str] = None):
        super().__init__(code)
        self.code = code
        self.message = message


class AgentRunWorker:
    """agent 族任务的调度器（两条通道 + 占用键，认领 → poke → 写终态）。

    P4 泛化：构造器不再硬依赖 ``ReportStore`` 类型 —— title/timeout 经注入的
    resolver 取（缺省 resolver 复用 store 的既有逻辑，report 路径行为字节级不变）；
    ``_execute`` 按 ``job.job_type`` 分派（``matter_followup`` → ``_execute_matter``，
    含 flag pre-flight / 便宜比对 noop 短路 / started CAS / 终态四值映射）。
    """

    def __init__(
        self,
        *,
        repo: "AsyncJobRepository",
        store: Optional["ReportStore"] = None,
        poll_interval_sec: int = 5,
        now_fn: Callable[[], float] = time.time,
        title_resolver: Optional[Callable[["AsyncJob"], Optional[str]]] = None,
        timeout_resolver: Optional[Callable[["AsyncJob"], float]] = None,
    ):
        self.repo = repo
        self.store = store
        self.poll_interval_sec = poll_interval_sec
        self.now_fn = now_fn
        self._title_resolver = title_resolver or self._default_title_resolver
        self._timeout_resolver = timeout_resolver or self._default_timeout_resolver
        self._matter_service_cache = None
        # 通知中心写面（只持 db_path，不开连接；per-call connect 在 NotifyCenter 内部）。
        self._notify_center = NotifyCenter(self.repo.db_path)
        # 上一次「审批过期归档」扫描时刻（0 = 启动后第一次空闲轮就扫一次）。
        self._paused_sweep_at = 0.0
        self._stop_event = asyncio.Event()
        self._stats = {"claimed": 0, "succeeded": 0, "failed": 0}
        # 调度器的内存状态（只在 run() 所在的事件循环里读写）：
        #   在跑的执行任务 → (任务号, 通道, 占用键)；各通道在跑几个；占用中的键；退避到期时刻。
        self._executions: dict[asyncio.Task, tuple[int, str, frozenset]] = {}
        self._lane_busy: dict[str, int] = {lane: 0 for lane in LANE_CAPACITY}
        self._occupied: set[str] = set()
        self._backoff_until: dict[int, float] = {}
        # 「有任务结束 / 请求停止」的唤醒信号；在 run() 里建（3.9 的 Event 绑定构造时的事件循环）。
        self._wake: Optional[asyncio.Event] = None
        # 上一次清理费用账本的本地日（每个本地日清一次）。
        self._ledger_cleaned_day: Optional[str] = None
        # 收尾后延迟判类的通知任务（不占通道位；worker 退出时一并取消）。
        self._attention_delay_sec = _ATTENTION_DELAY_SEC
        self._attention_tasks: set[asyncio.Task] = set()
        # 启动扫尾后对孤儿发停止的任务（不挡调度；退出时等它发完，不取消）。
        self._orphan_stop_task: Optional[asyncio.Task] = None
        # 当天预算汇总通知「查发过没有再发」的锁：延迟判类在几个线程里同时到时只发一条。
        self._daily_budget_notice_lock = threading.Lock()

    @property
    def stats(self) -> dict:
        return dict(self._stats)

    def stop(self) -> None:
        """请求退出：不再领新任务；在跑的执行任务跑完即止。"""
        self._stop_event.set()
        if self._wake is not None:
            self._wake.set()

    async def run(self) -> None:
        """扫尾一次，再起调度循环和后台维护两个子任务。调用方 asyncio.create_task(worker.run())。

        🔴 扫尾在任何通道开跑之前只做一次：放进循环里每拍做，会把本进程刚领到的任务判成孤儿。
        run() 被取消或抛错时取消全部子任务和在跑的执行任务并等它们结束 —— supervise 重启
        时不留孤儿执行任务，新一次 run() 的扫尾把它们的任务判 ``E_ORPHANED``（阶段 3 契约 4.2）。
        """
        # 判孤儿之前先取出在跑任务的领取令牌，判完再对每一个发一次停止（契约 4.6）。
        try:
            orphan_claims = self.repo.list_running_claims(self.repo.AGENT_JOB_TYPES)
        except Exception as exc:  # noqa: BLE001 — 取不到令牌只是停不住旧的一轮，不阻断扫尾
            logger.warning(f"[agent-run-worker] list running claims failed: {type(exc).__name__}")
            orphan_claims = []
        recovered = self.repo.recover_orphaned_agents()
        self._recover_matter_runs()
        orphaned_dispatches = self._recover_item_dispatches()
        logger.info(
            f"[agent-run-worker] starting poll_interval={self.poll_interval_sec}s "
            f"(failed {recovered} orphaned agent_run job(s))"
        )
        # 停止在后台发：Gateway 卡住时每个最多等 5 秒，不让调度跟着晚开。
        self._orphan_stop_task = asyncio.create_task(self._stop_orphans(orphan_claims))
        # 孤儿那一轮已不在 worker 手里，没有晚到的结束可等，立即判（契约 10.5）。
        for dispatch_id in orphaned_dispatches:
            self._notify_dispatch_attention(dispatch_id)
        self._wake = asyncio.Event()
        children = [
            asyncio.create_task(self._dispatch_loop()),
            asyncio.create_task(self._maintenance_loop()),
        ]
        try:
            await asyncio.gather(*children)
        finally:
            pending = children + list(self._executions) + list(self._attention_tasks)
            for task in pending:
                task.cancel()
            # 孤儿停止不取消：每个孤儿都要发到一次（契约 4.6），它自带 5 秒超时。
            await asyncio.gather(*pending, self._orphan_stop_task, return_exceptions=True)
            logger.info(f"[agent-run-worker] stopped. stats={self._stats}")

    async def _dispatch_loop(self) -> None:
        """调度循环：每一拍按通道和占用键领任务；没有可领的就等「有任务结束」或一个轮询间隔。

        停止后不再领新任务，等在跑的执行任务跑完再返回。
        """
        assert self._wake is not None
        while not self._stop_event.is_set():
            self._wake.clear()
            try:
                self._dispatch_tick()
            except Exception as exc:  # noqa: BLE001 — 一拍出错不杀调度循环，下一拍再来
                logger.error(f"[agent-run-worker] dispatch tick crash: {type(exc).__name__}")
            if self._stop_event.is_set():
                break
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=self.poll_interval_sec)
            except asyncio.TimeoutError:
                pass
        if self._executions:
            await asyncio.gather(*list(self._executions), return_exceptions=True)

    def _dispatch_tick(self) -> None:
        """看一遍排队中的任务，把能放的都领走（阶段 3 契约 4.2 第 2、3 步）。

        按任务号升序一页一页往下看，直到没有更多排队任务或所有通道都满了。只看第一页的话，
        一大批后台任务排在前面时，后面用户刚点的任务落在页外，交互通道空着也领不到它。
        """
        now = self.now_fn()
        for job_id, until in list(self._backoff_until.items()):
            if until <= now:
                del self._backoff_until[job_id]
        after_job_id: Optional[int] = None
        while not self._all_lanes_full():
            page = self.repo.list_queued(
                types=self.repo.AGENT_JOB_TYPES,
                limit=_QUEUE_PAGE_SIZE,
                after_job_id=after_job_id,
            )
            self._claim_from(page)
            if len(page) < _QUEUE_PAGE_SIZE:
                return
            after_job_id = page[-1].job_id

    def _all_lanes_full(self) -> bool:
        return all(self._lane_busy[lane] >= cap for lane, cap in LANE_CAPACITY.items())

    def _claim_from(self, queued: list) -> None:
        for job in queued:
            if self._all_lanes_full():
                return
            lane = lane_of(job.job_type, job.params)
            if self._lane_busy[lane] >= LANE_CAPACITY[lane]:
                continue
            keys = occupancy_keys(job)
            if keys & self._occupied:
                continue
            if job.job_id in self._backoff_until:
                continue
            if not self.repo.claim_job(job.job_id):
                continue  # 被别处领走或已不在排队
            self._stats["claimed"] += 1
            self._lane_busy[lane] += 1
            self._occupied.update(keys)
            task = asyncio.create_task(self._execute(job))
            self._executions[task] = (job.job_id, lane, keys)
            # 释放放在完成回调里而不是执行体的 finally：还没开跑就被取消的任务不会进 finally。
            task.add_done_callback(self._on_execution_done)
            logger.info(
                f"[agent-run-worker] claimed job_id={job.job_id} lane={lane} "
                f"keys={sorted(keys)}"
            )

    def _on_execution_done(self, task: "asyncio.Task") -> None:
        """一个执行任务结束（不论结果）：释放通道位和占用键，唤醒调度循环。"""
        job_id, lane, keys = self._executions.pop(task)
        self._lane_busy[lane] -= 1
        self._occupied.difference_update(keys)
        exc = None if task.cancelled() else task.exception()
        if exc is not None:
            # _execute 自身吞尽异常；真漏出来了不影响其他在跑的任务，任务本身仍收敛成失败，
            # 不留 running（只在它还是 running 时写，已写过的终态不覆盖）。被取消的不在这里
            # 收敛，留给下一次 run() 的扫尾判孤儿。
            code = f"E_WORKER_CRASH: {type(exc).__name__}"
            logger.error(f"[agent-run-worker] execution escaped job_id={job_id}: {code}")
            try:
                self.repo.mark_terminal(
                    job_id, status="failed", last_error=code, expect_status="running"
                )
            except Exception:  # noqa: BLE001 — 回调里不再抛
                pass
        if self._wake is not None:
            self._wake.set()

    def _requeue_busy(self, job_id: int) -> None:
        """开始 CAS 撞上同事项另有在跑的运行：把任务退回排队，30 秒内不再领它。

        不判失败、不写派发或跟进运行的终态 —— 它只是还没轮到（阶段 3 契约 4.3）。
        """
        released = self.repo.release_claim(job_id)
        self._backoff_until[job_id] = self.now_fn() + _BUSY_BACKOFF_SEC
        logger.info(
            f"[agent-run-worker] start busy job_id={job_id} released={released}"
        )

    async def _maintenance_loop(self) -> None:
        """后台维护：审批过期归档（自带节拍）；费用账本每个本地日清一次。"""
        while not self._stop_event.is_set():
            await self._sweep_expired_paused_notifications()
            await self._cleanup_cost_ledger()
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(), timeout=_MAINTENANCE_INTERVAL_SEC
                )
            except asyncio.TimeoutError:
                pass

    async def _cleanup_cost_ledger(self) -> None:
        """`agent_job_cost` 超过保留期的行，每个本地日清一次（阶段 3 契约 3.11）。"""
        from src.agents import cost_ledger
        from src.proactive.clock import local_day, settings_zone
        from src.proactive.settings import load_proactive_settings

        try:
            now_ms = int(self.now_fn() * 1000)
            settings = await asyncio.to_thread(load_proactive_settings, self.repo.db_path)
            day = local_day(now_ms, settings_zone(settings))
            if day == self._ledger_cleaned_day:
                return
            await asyncio.to_thread(cost_ledger.cleanup, self.repo.db_path, now_ms)
            self._ledger_cleaned_day = day
        except Exception as exc:  # noqa: BLE001 — 清理失败下一拍再试，不影响调度
            logger.warning(f"[agent-run-worker] cost ledger cleanup failed: {type(exc).__name__}")

    async def _execute(self, job: "AsyncJob") -> None:
        """跑单个 agent_run：set token → poke → 映射终态 → 岛结果通知。**绝不悬挂 running**（全路径写终态）。"""
        if job.job_type == "matter_followup":
            await self._execute_matter(job)
            return
        if job.job_type == "matter_item_run":
            await self._execute_item_dispatch(job)
            return
        job_id = job.job_id
        # perf-sse-realtime R1-5: claim 后即广播 running (matter_followup 不在此发 ——
        # 它走 MatterRunService 的 matter.run.changed)。lossy, 吞错。
        self._publish_run_changed(job_id, "running", agent_id=job.target_key)
        suggestions_before = (
            self._contact_suggestion_count() if job.job_type == "contact_governance" else None
        )
        status = "failed"
        result: Optional[dict] = None
        last_error: Optional[str] = None
        try:
            claim_token = secrets.token_urlsafe(32)
            self.repo.set_claim_token(job_id, claim_token)
            timeout_s = self._resolve_timeout(job)
            try:
                resp = await self._poke_gateway(job_id, claim_token, timeout_s)
                status, result, last_error = self._map_response(resp)
            except _GatewayPokeError as exc:
                err_res = {"errorMessage": exc.message} if exc.message else None
                status, result, last_error = "failed", err_res, exc.code
        except Exception as exc:  # noqa: BLE001 — 兜底：任何未预期异常也不留 running
            logger.error(f"[agent-run-worker] execute crash job_id={job_id}: {_crash_where(exc)}")
            err_msg = f"{type(exc).__name__}: {exc}".strip()[:_ERROR_DETAIL_MAX_CHARS]
            err_res = {"errorMessage": err_msg} if err_msg else None
            status, result, last_error = "failed", err_res, f"E_WORKER_CRASH: {type(exc).__name__}"
        if suggestions_before is not None:
            suggestions_after = self._contact_suggestion_count()
            if suggestions_after is not None:
                result = dict(result) if isinstance(result, dict) else {}
                result["suggestions_created"] = max(0, suggestions_after - suggestions_before)
        self._mark(job_id, status, result=result, last_error=last_error)
        # 终态落库后推灵动岛「运行结果」通知（completed/error）。绝不放在 _mark 前（通知失败不得
        # 影响 job 终态）、也不放进 _mark（那是纯 DB 写, 无 agent/触发源上下文）。终态已落库，
        # 通知是 best-effort：整体兜一层，任何未预期异常都不得逃出 _execute 杀死 worker 主循环
        # （run() 不 guard _execute，靠此处「自身吞尽异常」契约）。
        try:
            await self._announce_terminal(job, status, result, last_error)
        except Exception as exc:  # noqa: BLE001 — 通知路径绝不影响 job 终态 / worker 存活
            logger.warning(f"[agent-run-worker] announce_terminal crash job_id={job_id}: {exc}")

    # ── matter_followup 分派（Matters P4, D3/D4）────────────────────────────────

    def _matter_service(self):
        """惰性构造 ``MatterRunService``（repo 同 db 文件；连接 per-call 短命）。"""
        if self._matter_service_cache is None:
            from src.matters.repository import MatterRepository
            from src.matters.run_service import MatterRunService

            self._matter_service_cache = MatterRunService(
                MatterRepository(str(self.repo.db_path))
            )
        return self._matter_service_cache

    def _recover_matter_runs(self) -> None:
        """启动扫尾：failed/aborted 的 matter_followup job 反查 matter_run 收敛 fail。"""
        try:
            self._matter_service().recover_orphaned_runs()
        except Exception as exc:  # noqa: BLE001 — 扫尾失败不阻断 worker 启动
            logger.warning(f"[agent-run-worker] matter orphan sweep failed: {exc}")

    def _recover_item_dispatches(self) -> list[int]:
        """启动扫尾：failed/aborted 的 matter_item_run job 反查派发行收敛 fail（批次 3）。
        返回收敛了的派发编号。

        🔴 与 `recover_orphaned_agents` 同一条硬纪律：**绝不 requeue** —— LLM run 非幂等，
        重放一轮孤儿等于让 agent 把没做完的事按自己的记忆再演一遍。
        """
        try:
            return self._matter_service().recover_orphaned_dispatches()
        except Exception as exc:  # noqa: BLE001 — 扫尾失败不阻断 worker 启动
            logger.warning(f"[agent-run-worker] item dispatch orphan sweep failed: {exc}")
            return []

    async def _stop_orphans(self, claims: list) -> None:
        """对扫尾判掉的每一轮发一次停止（尽力而为，在线程池里发，不阻塞事件循环）。"""
        if not claims:
            return
        results = await asyncio.gather(
            *(
                asyncio.to_thread(gateway_stop.post_agent_run_stop, job_id, claim_token)
                for job_id, claim_token in claims
            ),
            return_exceptions=True,
        )
        stopped = sum(1 for result in results if result is True)
        logger.info(
            f"[agent-run-worker] stop sent for {len(claims)} orphaned job(s), stopped={stopped}"
        )

    async def _execute_matter(self, job: "AsyncJob") -> None:
        """matter_followup：便宜比对（noop 短路不 poke）→ started CAS
        → poke→map 链 → 终态四值映射（ok/noop/warn/fail + canceled）。

        **绝不悬挂**：任何路径同时收敛 async job 终态 + matter_run 终态。
        """
        job_id = job.job_id
        params = job.params or {}
        run_id = params.get("matter_run_id")
        try:
            svc = self._matter_service()
            if not isinstance(run_id, int):
                self._mark(job_id, "failed", last_error="E_MATTER_RUN_MISSING")
                return
            run = svc.get_run(run_id)
            matter_id = params.get("matter_id")
            if run is None or run.get("matter_id") != matter_id:
                self._mark(job_id, "failed", last_error="E_MATTER_RUN_MISSING")
                return
            if run.get("canceled_at") is not None or run.get("completed_at") is not None:
                # 已被取消/终态（cancel 竞态窗）→ job 收敛 aborted，不再执行。
                self._mark(
                    job_id, "aborted",
                    result={"outcome": "stopped", "reason": "run_already_terminal"},
                )
                return
            # ① 便宜比对（D4）：无差异 → noop，不 poke gateway、零 LLM token。
            current = svc.current_watermark(int(matter_id))
            from src.matters.run_service import watermark_diff

            baseline_source = svc.last_output_watermark(
                int(matter_id), exclude_run_id=run_id
            )
            diff = watermark_diff(baseline_source, current)
            if not diff["changed"]:
                svc.finish_run(run_id, "noop", output_watermark=current)
                self._mark(job_id, "succeeded", result={"outcome": "noop"})
                return
            metadata_only = svc.touched_all_metadata_only(
                int(matter_id), diff.get("touched_resources") or []
            )
            # ② started CAS。busy = 同事项另有在跑的锚定运行 → 退回排队，不判失败、不写
            # run 终态（阶段 3 契约 4.3）。not_queued → run 一并收敛 fail —— 留着 queued 会
            # 永久堵住后续 enqueue 的单活跃检查。
            started = svc.mark_started(run_id)
            if started == "busy":
                self._requeue_busy(job_id)
                return
            if started != "started":
                svc.finish_run(run_id, "fail", error={"code": "E_RUN_ACTIVE"})
                self._mark(job_id, "failed", last_error="E_RUN_ACTIVE")
                return
            # ③ 既有 poke→map 链（spec 由 gateway 回拉，_assemble_spec 按 job_type 分派）。
            claim_token = secrets.token_urlsafe(32)
            self.repo.set_claim_token(job_id, claim_token)
            timeout_s = self._resolve_timeout(job)
            try:
                resp = await self._poke_gateway(job_id, claim_token, timeout_s)
            except _GatewayPokeError as exc:
                self._finish_matter_transport_failure(svc, run_id, job_id, exc.code)
                return
            self._map_matter_response(
                svc, run_id, job_id, resp,
                output_watermark=current, metadata_only=metadata_only,
            )
        except Exception as exc:  # noqa: BLE001 — 兜底：不留 running/queued 悬挂
            logger.error(
                f"[agent-run-worker] matter execute crash job_id={job_id}: {_crash_where(exc)}"
            )
            try:
                if isinstance(run_id, int):
                    self._matter_service().finish_run(
                        run_id, "fail",
                        error={"code": f"E_WORKER_CRASH: {type(exc).__name__}"},
                    )
            except Exception:  # noqa: BLE001
                pass
            self._mark(
                job_id, "failed", last_error=f"E_WORKER_CRASH: {type(exc).__name__}"
            )
            if isinstance(run_id, int):
                self._publish_matter_failure(
                    run_id, f"E_WORKER_CRASH: {type(exc).__name__}"
                )

    # ── matter_item_run 分派（Matters 批次 3 —— 一条行动项的派发 run）──────────────

    def _read_dispatch(self, dispatch_id: int) -> Optional[dict]:
        """派发行只读投影（走 repository —— worker 不需要 service 再包一层读面）。"""
        svc = self._matter_service()
        with svc.repository.connect() as conn:
            return svc.repository.get_dispatch(conn, dispatch_id)

    async def _execute_item_dispatch(self, job: "AsyncJob") -> None:
        """matter_item_run：认领 CAS → poke→map 链 → 派发行终态。

        与 `_execute_matter` 的三处**有意不同**：
          ① **没有便宜比对短路** —— 派发是 owner 显式按下的动作，"这轮没什么变化"不是跳过
             它的理由（跟进 run 是定时自动跑的，那里才需要省 token）；
          ② 账本在 `matter_item_dispatch` 行上，不写 `matter_run`（两张表各管各的执行史）；
          ③ 一轮跑完**没交付**（状态仍 running）→ 派发收敛 failed(`no_report`)：run 本身
             没报错，但这条行动项什么也没等到，那就是失败，不许静默留在 running。

        **绝不悬挂**：任何路径同时收敛 async job 终态 + 派发行终态。

        阶段 3 加三处（契约 8.3、10.5）：开始 CAS 之前查两个预算额度，超了按预算码收敛、
        不调 Gateway；调过 Gateway 的每一轮在账本记一行；收尾后排一个延迟任务判要不要发
        受阻、结果未知通知（不占通道位）。
        """
        job_id = job.job_id
        params = job.params or {}
        dispatch_id = params.get("dispatch_id")
        # 收尾后要判通知的派发：派发行核过之后才有；退回排队的不判（这一轮还没开始）。
        attention_dispatch_id: Optional[int] = None
        dispatch: Optional[dict] = None
        resp: Optional[dict] = None
        poked = False
        try:
            if not isinstance(dispatch_id, int):
                self._mark(job_id, "failed", last_error="E_ITEM_DISPATCH_MISSING")
                return
            svc = self._matter_service()
            dispatch = self._read_dispatch(dispatch_id)
            if dispatch is None or dispatch.get("matter_id") != params.get("matter_id"):
                self._mark(job_id, "failed", last_error="E_ITEM_DISPATCH_MISSING")
                return
            attention_dispatch_id = dispatch_id
            if dispatch.get("ended_at") is not None:
                # 已被取消 / 已收敛（cancel 竞态窗）→ job 收敛 aborted，不再执行。
                self._mark(
                    job_id, "aborted",
                    result={"outcome": "stopped", "reason": "dispatch_already_terminal"},
                )
                return
            # 开始前的预算检查（契约 8.3）：和规格组装同一口径，超了不调 Gateway。
            budget_code = self._budget_block_code(dispatch)
            if budget_code is not None:
                svc.fail_dispatch(dispatch_id, code=budget_code)
                self._mark(job_id, "failed", last_error=budget_code)
                return
            # 认领 CAS（queued → running）。busy = 同事项另有在跑的锚定运行 → 任务退回排队，
            # 派发留在 queued，不判失败（阶段 3 契约 4.3）。not_queued 的两种病因判据不同：行已
            # 终态 = owner 抢在前面取消了（job 收 aborted，不该记成失败）；否则是重复认领 / 状态
            # 漂移 —— 派发与 job 一起收敛 fail，绝不留一个永远不会有人推进的 running。
            started = svc.mark_dispatch_started(dispatch_id, async_job_id=job_id)
            if started == "busy":
                attention_dispatch_id = None
                self._requeue_busy(job_id)
                return
            if started != "started":
                current = self._read_dispatch(dispatch_id) or {}
                if current.get("ended_at") is not None:
                    self._mark(
                        job_id, "aborted",
                        result={"outcome": "stopped", "reason": "dispatch_already_terminal"},
                    )
                    return
                svc.fail_dispatch(dispatch_id, code="E_DISPATCH_CLAIM_FAILED")
                self._mark(job_id, "failed", last_error="E_DISPATCH_CLAIM_FAILED")
                return
            claim_token = secrets.token_urlsafe(32)
            self.repo.set_claim_token(job_id, claim_token)
            timeout_s = self._resolve_timeout(job)
            poked = True
            try:
                resp = await self._poke_gateway(job_id, claim_token, timeout_s)
            except _GatewayPokeError as exc:
                # 先记账再收敛派发：派发一收敛就能「继续」，继续要看到这一轮的花费。
                self._record_item_cost(job_id, dispatch, None)
                self._finish_item_failure(svc, dispatch_id, job_id, exc.code, resp=None)
                return
            self._record_item_cost(job_id, dispatch, resp)
            self._map_item_response(svc, dispatch_id, job_id, resp)
        except Exception as exc:  # noqa: BLE001 — 兜底：不留 running/queued 悬挂
            logger.error(
                f"[agent-run-worker] item dispatch crash job_id={job_id}: {_crash_where(exc)}"
            )
            code = f"E_WORKER_CRASH: {type(exc).__name__}"
            if poked and dispatch is not None:
                # 已经记过的（崩在记账之后）由任务号唯一挡住，不会重复。
                self._record_item_cost(job_id, dispatch, resp)
            if isinstance(dispatch_id, int):
                try:
                    self._matter_service().fail_dispatch(dispatch_id, code=code)
                except Exception:  # noqa: BLE001
                    pass
            self._mark(job_id, "failed", last_error=code)
        except asyncio.CancelledError:
            # worker 退出时被取消：这一轮留给下一次 run() 的扫尾判孤儿、立即判通知；此刻再排
            # 延迟任务会漏在 run() 的取消清单之外。
            attention_dispatch_id = None
            raise
        finally:
            if attention_dispatch_id is not None:
                self._schedule_dispatch_attention(attention_dispatch_id)

    def _budget_block_code(self, dispatch: dict) -> Optional[str]:
        """开始前的预算检查：当天已花不低于每日总额、或本派发已花不低于上限时返回预算码。

        直接用规格组装的 `_cost_budget`，口径一字不差（契约 8.3）：派发行上限为空取当前设置；
        两个都超时余额小的先到，相等取每日的码。
        """
        from src.matters.run_spec import ITEM_SPEC_BUDGET_CODES, _cost_budget
        from src.matters.service import MatterError

        try:
            _cost_budget(str(self.repo.db_path), dispatch)
        except MatterError as exc:
            if exc.code in ITEM_SPEC_BUDGET_CODES:
                return exc.code
            raise
        return None

    def _record_item_cost(self, job_id: int, dispatch: dict, resp: Optional[dict]) -> None:
        """账本记这一轮（契约 8.3、8.4）：回包里有费用用它，没有回包记 0、来源 `unknown`。

        任务号唯一，重放不重复记。记账失败只记 warning：收尾不能因为它停在半路。
        """
        from src.agents import cost_ledger
        from src.agents.cost_models import AGENT_JOB_COST_SOURCES

        cost_usd, cost_source, model = 0.0, "unknown", None
        if resp is not None:
            raw_cost = resp.get("costUsd")
            if (
                isinstance(raw_cost, (int, float))
                and not isinstance(raw_cost, bool)
                and math.isfinite(raw_cost)
                and raw_cost >= 0
            ):
                cost_usd = float(raw_cost)
            if resp.get("costSource") in AGENT_JOB_COST_SOURCES:
                cost_source = str(resp["costSource"])
            if isinstance(resp.get("model"), str):
                model = resp["model"]
        try:
            cost_ledger.record_job_cost(
                self.repo.db_path,
                job_id=job_id,
                matter_id=int(dispatch["matter_id"]),
                dispatch_id=int(dispatch["id"]),
                model=model,
                cost_usd=cost_usd,
                cost_source=cost_source,
                now_ms=int(self.now_fn() * 1000),
            )
        except Exception as exc:  # noqa: BLE001 — 记账失败不影响收尾
            logger.warning(
                f"[agent-run-worker] record job cost failed job_id={job_id} "
                f"dispatch_id={dispatch.get('id')}: {type(exc).__name__}"
            )

    def _schedule_dispatch_attention(self, dispatch_id: int) -> None:
        """排一个延迟任务判通知（契约 10.5）。它不是执行任务，不占通道位和占用键。"""
        task = asyncio.create_task(self._delayed_dispatch_attention(dispatch_id))
        self._attention_tasks.add(task)
        task.add_done_callback(self._attention_tasks.discard)

    async def _delayed_dispatch_attention(self, dispatch_id: int) -> None:
        await asyncio.sleep(self._attention_delay_sec)
        await asyncio.to_thread(self._notify_dispatch_attention, dispatch_id)

    def _notify_dispatch_attention(self, dispatch_id: int) -> None:
        """派发停在两个预算码或「结果未知」时发一条通知（契约 10.5），其余什么都不做。

        判类用 `classify_dispatch_end`，和步骤快照同一套判据（经 `_dispatch_end_class`）；
        发的那一刻再读一遍派发行，已经被继续了的不发。同一轮的去重键相同，只有一条。
        通知里除行动项标题外没有用户内容；整段吞异常，通知不反噬已经落库的终态。
        """
        from src.matters.run_plan import strip_controls
        from src.matters.service_dispatch import dispatch_attention_dedupe_key

        try:
            svc = self._matter_service()
            with svc.repository.connect() as conn:
                dispatch = svc.repository.get_dispatch(conn, dispatch_id)
                if dispatch is None:
                    return
                end_class = svc._dispatch_end_class(conn, dispatch)
                error = dispatch.get("error")
                code = error.get("code") if isinstance(error, dict) else None
                if end_class == "unknown":
                    body, label = _ATTENTION_BODY["unknown"], "结果未知"
                elif end_class == "truncated" and code in ("E_BUDGET_TASK", "E_BUDGET_DAILY"):
                    body, label = _ATTENTION_BODY[code], "受阻"
                else:
                    return
                matter_id = int(dispatch["matter_id"])
                matter = svc.repository.get_matter_by_id(conn, matter_id)
                item = svc.repository.get_item(conn, matter_id, int(dispatch["item_id"]))
            if matter is None:
                return
            payload = {
                "link": {
                    "type": "matter",
                    "publicId": matter["public_id"],
                    "itemId": int(dispatch["item_id"]),
                },
                "dispatch_id": dispatch_id,
                "end_class": end_class,
                "error_code": code,
                **({"delivery": "center_only"} if svc.hold_dispatch_banner(dispatch) else {}),
            }
            if label == "受阻" and code == "E_BUDGET_DAILY":
                self._notify_daily_budget_once(body, payload)
                return
            item_title = strip_controls(str((item or {}).get("title") or ""))
            item_title = item_title[:_ATTENTION_TITLE_MAX_CHARS] or "行动项"
            self._notify_center.publish(
                category="action_required",
                source="matter_dispatch",
                title=f"{item_title} · {label}",
                body=body,
                severity="warn",
                dedupe_key=dispatch_attention_dedupe_key(
                    dispatch_id, int(dispatch["attempt_count"])
                ),
                payload=payload,
            )
        except Exception as exc:  # noqa: BLE001 — 通知路径绝不影响派发和任务终态
            logger.warning(
                f"[agent-run-worker] notify dispatch attention failed "
                f"dispatch_id={dispatch_id}: {type(exc).__name__}"
            )

    def _notify_daily_budget_once(self, body: str, payload: dict) -> None:
        """当天任务预算用完：一个本地日只发一条汇总，之后被拦住的任务不再各发。

        判「今天发过没有」不看通知状态：用户关掉了这一条，当天也不再发。不能交给同键计次，
        计次会把它改回未读、再弹一次横幅。链接和编号取第一个被拦住的派发。
        """
        from src.proactive.clock import local_day, settings_zone
        from src.proactive.settings import load_proactive_settings

        settings = load_proactive_settings(self.repo.db_path)
        day = local_day(int(self.now_fn() * 1000), settings_zone(settings))
        dedupe_key = f"{_DAILY_BUDGET_DEDUPE_PREFIX}{day}"
        with self._daily_budget_notice_lock:
            with self._matter_service().repository.connect() as conn:
                sent = conn.execute(
                    "SELECT 1 FROM notification WHERE dedupe_key=? LIMIT 1", (dedupe_key,)
                ).fetchone()
            if sent is not None:
                return
            self._notify_center.publish(
                category="action_required",
                source="matter_dispatch",
                title=_DAILY_BUDGET_TITLE,
                body=body,
                severity="warn",
                dedupe_key=dedupe_key,
                payload=payload,
            )

    def _finish_item_failure(
        self, svc, dispatch_id: int, job_id: int, code: str, *, resp: Optional[dict]
    ) -> None:
        """run 侧失败 → 派发收敛（**已交付过的不动**）+ job 记 failed。

        🔴 判据是「有没有交付」，与 matter 那条链同旨（0813 dogfood #17）：交付之后 drain 报错
        收尾，那一轮**有产出**——把它按失败推回去会同时抹掉提案指针和 owner 眼前的那张卡。
        """
        current = self._read_dispatch(dispatch_id) or {}
        if current.get("state") == "running":
            svc.fail_dispatch(
                dispatch_id, code=code, message=self._gateway_error_message(resp)
            )
        self._mark(job_id, "failed", last_error=code)

    @staticmethod
    def _gateway_error_message(resp: Optional[dict]) -> Optional[str]:
        """gateway 透传的人读原因（截头，与 `_matter_error_payload` 同一上限）。"""
        message = (resp or {}).get("errorMessage")
        if isinstance(message, str) and message.strip():
            return message.strip()[:_ERROR_MESSAGE_MAX_CHARS]
        return None

    def _map_item_response(
        self, svc, dispatch_id: int, job_id: int, resp: dict
    ) -> None:
        """gateway 响应 → 派发行终态 + async job 终态。

        `ok && outcome=='completed'` 是唯一的正常路径，此时派发行的状态由**交付**决定
        （report 端点已经 CAS 过）：`proposed`/`done`/`awaiting_input` = 这轮有结果；仍
        `running` = 模型一次 `matter_item_report` 都没调 → `no_report`。
        其余（error / ok=false / paused_handoff）走失败收敛 —— 含 paused：这个场地不该有
        审批卡（工具面只读 + 交付工具 guard-free），真停在那儿也没有人能批，如实记失败。
        """
        session_id = resp.get("sessionId") if isinstance(resp.get("sessionId"), int) else None
        if bool(resp.get("ok")) and resp.get("outcome") == "completed":
            current = self._read_dispatch(dispatch_id) or {}
            state = str(current.get("state") or "")
            if state == "running":
                svc.fail_dispatch(dispatch_id, code="no_report")
                state = "failed"
            result = self._result_json(resp)
            result["itemDispatchState"] = state
            if current.get("update_id") is not None:
                result["updateId"] = current["update_id"]
            if session_id is not None:
                result["sessionId"] = session_id
            self._mark(job_id, "succeeded", result=result)
            return
        err = str(resp.get("error") or "E_RUN_ERROR")
        self._finish_item_failure(svc, dispatch_id, job_id, err, resp=resp)

    def _publish_matter_failure(self, run_id: int, code: str) -> None:
        """matter_followup **硬失败且无提案** → results/warn 通知（design §7 缺口 ④）。

        matter_followup 不经 `_announce_terminal`（`_execute` 提前分派走了），所以这条
        跟进链此前零通知面 —— 失败只能翻运行历史才看得见。

        🔴 判据是「**没有**提案」，在这里单点判定（三个调用点不各判一遍）：
        `_map_matter_response` 的 ``warn`` = 提案已交出、只是收尾报错，那轮**有产出**，
        把它说成失败正是 0813 dogfood #17 的老毛病。dedupe_key 按 matter：同一事项连败
        合并计次，不刷屏。整段吞异常 —— job/run 终态都已落库，通知不得反噬。
        """
        try:
            svc = self._matter_service()
            if svc.update_id_for_run(run_id) is not None:
                return  # 有提案 = 有产出（warn 语义），不是失败
            run = svc.get_run(run_id) or {}
            matter_id = run.get("matter_id")
            if matter_id is None:
                return
            with svc.repository.connect() as conn:
                matter = svc.repository.get_matter_by_id(conn, int(matter_id))
            if matter is None:
                return
            self._notify_center.publish(
                category="results",
                source="matter",
                title=f"{matter['title']} · 跟进失败",
                body=f"本轮跟进没有产出提案：{describe_error_code(code)}",
                severity="warn",
                dedupe_key=f"matter_followup_failed:{matter_id}",
                payload={
                    "link": {"type": "matter", "publicId": matter["public_id"]},
                    "run_id": run_id,
                    "error_code": code,
                },
            )
        except Exception as exc:  # noqa: BLE001 — 通知路径绝不影响 run/job 终态
            logger.warning(
                f"[agent-run-worker] notify publish matter failure run_id={run_id}: {exc}"
            )

    def _finish_matter_transport_failure(
        self, svc, run_id: int, job_id: int, code: str
    ) -> None:
        """transport 失败（poke 异常 / 非 2xx）→ fail；cancel_requested 在场 → canceled。"""
        run = svc.get_run(run_id) or {}
        if run.get("cancel_requested_at") is not None:
            svc.finish_run(run_id, canceled=True)
            self._mark(
                job_id, "aborted",
                result={"outcome": "stopped", "reason": "user_cancelled"},
            )
            return
        # 同 `_map_matter_response` 的判据：提案已交出 ⇒ 降级完成而不是失败（0813 dogfood #17）。
        # 🔴 与那条路径的唯一差别是**不写 output_watermark** —— 连响应都没拿到，无从断言这轮
        # 已经把当前指纹看完了；留空基线让下一轮重新比对（宁可多跑一轮，不要静默漏掉变化）。
        if svc.update_id_for_run(run_id) is not None:
            svc.finish_run(run_id, "warn", error={"code": code})
            self._mark(job_id, "failed", last_error=code)
            return
        svc.finish_run(run_id, "fail", error={"code": code})
        self._mark(job_id, "failed", last_error=code)
        self._publish_matter_failure(run_id, code)

    @staticmethod
    def _matter_error_payload(code: str, resp: dict) -> dict[str, Any]:
        """run.error_json 的载荷：错误码 + gateway 透传的人读原因（0813 dogfood #17）。

        码本身是分不清病因的（``E_AGENT`` 是 gateway 侧一切非 APICallError 的兜底），而原文
        此前只进 console.error —— 打包 app 里它哪儿都不去。

        ``message`` 与 ``detail`` 读者不同，**有意不合成一段**：
          · ``message`` = 给人看的一行提示（头 500 字）。唯一 UI 消费点 ``RunOverlay`` 把它
            整段渲染进一个 340px 宽的固定浮层，放长了当场撑爆 —— 所以这一半一个字不放宽。
          · ``detail`` = 被 ``message`` 截掉的**尾部**（≤1500 字，仅超长时出现），落 sqlite 供
            排查。0825 dogfood 实证（matter_run 30 的 ``AI_TypeValidationError``）：校验类错误
            把「哪个字段不合法」写在长文最末，旧的单段截头正好把唯一的诊断信息截没。
        """
        payload: dict[str, Any] = {"code": code}
        message = resp.get("errorMessage")
        if isinstance(message, str) and message.strip():
            text = message.strip()
            payload["message"] = text[:_ERROR_MESSAGE_MAX_CHARS]
            tail = text[_ERROR_MESSAGE_MAX_CHARS:]
            if tail:
                payload["detail"] = tail[-_ERROR_DETAIL_MAX_CHARS:]
        return payload

    def _map_matter_response(
        self,
        svc,
        run_id: int,
        job_id: int,
        resp: dict,
        *,
        output_watermark: dict,
        metadata_only: bool,
    ) -> None:
        """gateway 响应 → matter_run 终态四值（D3 映射）+ async job 终态。

        succeeded + 有提案 → ok；无提案 → noop；校验剔除过 change（error_json.dropped，
        propose 端点暂存）或变更集仅 metadata_only 资源 → warn；transport failed/aborted
        → fail（cancel_requested_at 在场 → canceled，status 留 NULL）。

        🔴 0813 dogfood #17「手动跟进明明成功了，界面还是提示失败」——**提案已交出的 run 不是
        失败**。实测活库：run 4 于 23:49:49 交出提案（update 6，owner 后来还接受了），23:50:06
        drain 报错收尾 ⇒ 旧映射把它记成 ``fail`` + ``E_AGENT``，UI 说「运行失败」、agenda worker
        还开一条 critical「手动跟进运行失败」信号。提案是这条 run 的**唯一**产出通道且每 run 至多
        一个（``E_PROPOSAL_EXISTS``），交出之后剩下的只是收尾叙述，所以此处按 ``warn`` 记
        （既有语义正是「已产出提案 · 部分降级」）并把错误码/原文留在 error_json 里。没有提案时
        一字不变仍是 ``fail``。async job 侧照旧记 failed —— 那条记的是「gateway 这次调用出错了」，
        与「这轮跟进产出了什么」是两件事，各自如实。
        """
        session_id = resp.get("sessionId") if isinstance(resp.get("sessionId"), int) else None
        ok = bool(resp.get("ok"))
        outcome = resp.get("outcome")
        if ok and outcome == "completed":
            run = svc.get_run(run_id) or {}
            update_id = svc.update_id_for_run(run_id)
            dropped = svc.dropped_of(run)
            degraded = bool(dropped) or metadata_only
            status = "warn" if degraded else ("ok" if update_id is not None else "noop")
            usage = {
                key: resp[key] for key in ("usage", "steps") if resp.get(key) is not None
            }
            svc.finish_run(
                run_id,
                status,
                output_watermark=output_watermark,
                usage=usage or None,
                model=resp.get("model"),
                cost_usd=resp.get("costUsd") if isinstance(resp.get("costUsd"), (int, float)) else None,
                chat_session_id=session_id,
            )
            result = self._result_json(resp)
            result["matterRunStatus"] = status
            if update_id is not None:
                result["updateId"] = update_id
            self._mark(job_id, "succeeded", result=result)
            return
        # 非 completed（error / ok=false / 未预期 outcome）→ transport 失败语义。
        run = svc.get_run(run_id) or {}
        if run.get("cancel_requested_at") is not None:
            svc.finish_run(run_id, canceled=True, chat_session_id=session_id)
            self._mark(
                job_id, "aborted",
                result={"outcome": "stopped", "reason": "user_cancelled"},
            )
            return
        err = str(resp.get("error") or "E_RUN_ERROR")
        error_payload = self._matter_error_payload(err, resp)
        update_id = svc.update_id_for_run(run_id)
        if update_id is not None:
            # 已交出提案 → 降级完成（warn），不是失败。output_watermark 与 completed 分支同写：
            # 那份提案覆盖的就是这个指纹，下一轮的便宜比对该从这里起算。
            usage = {
                key: resp[key] for key in ("usage", "steps") if resp.get(key) is not None
            }
            svc.finish_run(
                run_id,
                "warn",
                output_watermark=output_watermark,
                usage=usage or None,
                model=resp.get("model"),
                cost_usd=resp.get("costUsd") if isinstance(resp.get("costUsd"), (int, float)) else None,
                error=error_payload,
                chat_session_id=session_id,
            )
            result = self._result_json(resp)
            result["matterRunStatus"] = "warn"
            result["updateId"] = update_id
            self._mark(job_id, "failed", result=result, last_error=err)
            return
        svc.finish_run(
            run_id, "fail", error=error_payload, chat_session_id=session_id
        )
        self._mark(job_id, "failed", last_error=err)
        self._publish_matter_failure(run_id, err)

    def _mark(
        self, job_id: int, status: str, *, result: Optional[dict] = None, last_error: Optional[str] = None
    ) -> None:
        try:
            self.repo.mark_terminal(job_id, status=status, result=result, last_error=last_error)
        except Exception as exc:  # noqa: BLE001 — mark 失败只 log（下轮 recover 兜底不了本条, 但不杀 worker）
            logger.error(f"[agent-run-worker] mark_terminal failed job_id={job_id}: {exc}")
        self._stats[status] = self._stats.get(status, 0) + 1
        # 终态落库后广播 (含 paused 审批面: 待审批计数/红点由此即时刷新)。
        self._publish_run_changed(job_id, status)

    @staticmethod
    def _publish_run_changed(
        job_id: int, status: str, *, agent_id: Optional[str] = None
    ) -> None:
        """agent_run 状态迁移 → ``agent.run.changed``（perf-sse-realtime R1-5）。

        payload 只带定位字段 (job_id/status/agent_id), 是 invalidation hint 不是数据 ——
        前端失效 agent-runs 计数/列表 + agentUnread。lossy 总线, 吞错不影响 run 终态。
        """
        try:
            from src.events.publisher import safe_publish

            data: dict = {"job_id": job_id, "status": status}
            if agent_id:
                data["agent_id"] = agent_id
            safe_publish("agent.run.changed", data=data, source="agent-run-worker")
        except Exception:
            pass

    def _contact_suggestion_count(self) -> Optional[int]:
        try:
            conn = sqlite3.connect(str(self.repo.db_path), timeout=5.0)
            try:
                row = conn.execute("SELECT COUNT(*) FROM contact_suggestion").fetchone()
                return int(row[0]) if row is not None else 0
            finally:
                conn.close()
        except sqlite3.Error as exc:
            logger.warning(f"[agent-run-worker] contact suggestion count failed: {exc}")
            return None

    # ── 终态「运行结果」通知：通知中心落库 + 灵动岛（S5 W1, ADR-004 P7）──────────────

    async def _announce_terminal(
        self, job: "AsyncJob", status: str, result: Optional[dict], last_error: Optional[str]
    ) -> None:
        """终态后发「运行结果」通知（completed/error）：通知中心落库 + 灵动岛卡片，两条并存。
        **通知失败仅 warning 绝不影响 job 终态**。

        读态经 ``derive_agent_run_state`` 单源判定（P6）：``completed`` → kind=completed；``failed``
        → kind=error；``paused_pending`` → **只落通知中心的「待审批」待办**（岛/审批卡链路已
        announce 过瞬时卡，再推一张就是双卡）；其余 ``paused_*`` / ``skipped`` → 两条都不发
        （``succeeded + outcome='paused_handoff'`` 不是「成功完成」，绝不得落成 completed 通知）。
        岛卡走 POST loopback serve-api
        ``/api/island/agent/announce``（本地 token）；端点自身双 flag（island_agent_enabled +
        ping_island_enabled）no-op 语义在服务端保持不变（此处不重复门控，off 时端点静默 no-op）。
        """
        now = self.now_fn()
        try:
            state = derive_agent_run_state(
                {"status": status, "result": result, "finished_at": now, "updated_at": now},
                now_fn=self.now_fn,
            )
        except Exception:  # noqa: BLE001 — 读态推导失败 → 保守不发
            return
        agent_id = self._job_agent_id(job)
        if state == "paused_pending":
            await self._publish_paused_notification(job, agent_id, result)
            return
        if state == "completed":
            kind = "completed"
        elif state == "failed":
            kind = "error"
        else:
            return  # paused_approved/rejected/expired / skipped → 两条都不发
        title, summary = self._announce_text(job, agent_id, kind, result, last_error)
        session_id = self._session_id_of(result)
        await self._publish_notification(job, kind, agent_id, title, summary, session_id)

    async def _publish_notification(
        self, job: "AsyncJob", kind: str, agent_id: str, title: str, summary: str, session_id: int
    ) -> None:
        """通知中心双写（task 08-20-notification-center M1 信源之一, design §7 行 1）。

        与岛卡并存而非替代：岛是瞬时的（错过即丢），通知中心先落库、重启后仍可见。
        文案 / session 与岛卡**同源**（上游 `_announce_text` / `_session_id_of` 的产物直接复用）。
        契约：category=results（`contact_governance` → reviews，那是「待审阅的建议」不是运行结果）；
        severity completed=info / failed=warn；dedupe_key 成功按 job（每次运行各一条）、失败按 agent
        （同 agent 连败合并计次，08-02 F4「重复失败」纪律同旨）。

        🔴 通知失败仅 warning，绝不影响 job 终态（`_execute` :157-160 同款纪律）——
        ``NotifyCenter.publish`` 自身正常 raise（单测友好），吞在挂点侧。
        """
        link = self._notification_link(job, session_id, agent_id)
        # 终态到达 = 这条 run 的「待审批」待办不再待办 → 先归档再发终态通知（顺序要紧：
        # 反过来会让面板上先多一条、下一次 refetch 才少一条）。无活跃行时 resolve 返 0，
        # 不抛；单独 try 是为了让 resolve 失败也不吃掉终态那一条。
        try:
            await asyncio.to_thread(
                self._notify_center.resolve_by_dedupe,
                f"{_PAUSED_DEDUPE_PREFIX}{job.job_id}",
            )
        except Exception as exc:  # noqa: BLE001 — 归档失败只留 warning
            logger.warning(
                f"[agent-run-worker] notify resolve paused failed job_id={job.job_id}: {exc}"
            )

        category = "reviews" if job.job_type == "contact_governance" else "results"
        prefs: dict[str, Any] = {}
        try:
            prefs = await asyncio.to_thread(load_notification_prefs, self.repo.db_path)
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"[agent-run-worker] load notification prefs skipped: {exc}")

        if agent_id == MEETING_PREP_PRESET_AGENT_ID and kind == "completed":
            params = job.params or {}
            uid = params.get("calendar_event_uid")
            occ_iso = params.get("occurrence_start_iso")
            if isinstance(uid, str) and isinstance(occ_iso, str) and session_id > 0:
                try:
                    await asyncio.to_thread(
                        record_meeting_prep_session,
                        self.repo.db_path,
                        uid,
                        occ_iso,
                        session_id,
                        agent_id,
                    )
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        f"[agent-run-worker] record meeting prep session skipped: {exc}"
                    )
            if (
                prefs.get("meetingPrepMode") == "auto_before"
                and prefs.get("meetingDelivery", "both") != "off"
            ):
                # 自动会前准备完成后，不额外弹一条任务完成通知，统一由会前提醒挂载「查看会前准备」
                return

        payload: dict[str, Any] = {"link": link}
        publish_kwargs: dict[str, Any] = {}
        if category == "results":
            delivery = str(prefs.get("agentResultsDelivery") or "center_only")
            if delivery == "off":
                return
            payload["delivery"] = delivery
            if delivery == "system_only":
                publish_kwargs["system_only"] = True

        try:
            await asyncio.to_thread(
                self._notify_center.publish,
                category=category,
                source="agent_run",
                title=title,
                body=summary,
                severity="info" if kind == "completed" else "warn",
                dedupe_key=(
                    f"agent_run:{job.job_id}" if kind == "completed"
                    else f"agent_run_failed:{agent_id}"
                ),
                payload=payload,
                **publish_kwargs,
            )
        except Exception as exc:  # noqa: BLE001 — 通知失败绝不影响 job 终态（已在 _mark 落库）
            logger.warning(
                f"[agent-run-worker] notify publish failed job_id={job.job_id}: {exc}"
            )

    async def _publish_paused_notification(
        self, job: "AsyncJob", agent_id: str, result: Optional[dict]
    ) -> None:
        """paused_pending → 「待审批」待办通知（design §7 行 2）。

        岛卡/审批卡是瞬时的（错过即丢），这里只落库不推岛 —— 两者并存不是重复，
        重推岛才是双卡。category=action_required（这是要人处理的待办，不是运行结果）；
        dedupe_key 按 **job** 而不是按 agent：每条待审批都要逐条能点，合并计次会把
        「三条 run 等着批」压成一条。同 job 走到终态时由 `_publish_notification`
        的 `resolve_by_dedupe` 归档。

        🔴 通知失败仅 warning，绝不影响 job 终态（`_publish_notification` 同款纪律）。
        """
        title = self._run_title(job, agent_id)
        session_id = self._session_id_of(result)
        try:
            await asyncio.to_thread(
                self._notify_center.publish,
                category="action_required",
                source="agent_run",
                title=title,
                body=self._paused_body(result),
                severity="warn",
                dedupe_key=f"{_PAUSED_DEDUPE_PREFIX}{job.job_id}",
                payload={"link": self._notification_link(job, session_id, agent_id)},
            )
        except Exception as exc:  # noqa: BLE001 — 通知失败绝不影响 job 终态（已在 _mark 落库）
            logger.warning(
                f"[agent-run-worker] notify publish paused failed job_id={job.job_id}: {exc}"
            )

    # ── 审批 TTL 过期 → 归档待办通知（M3-C2）────────────────────────────────────

    async def _sweep_expired_paused_notifications(self) -> None:
        """把审批已过期的「待审批」待办条目归档（只 resolve，不 publish 不未读化）。

        归档的另外两处（run 走到终态 / 审批结算端点）都挂在**写路径**上，唯独
        「审批 TTL 过期」没有写路径可挂：`paused_expired` 是纯读侧派生，有意不写库
        也没有跃迁点（run_state.py 模块头：stash GC 是 gateway 进程内的惰性内存操作，
        不可靠作回写触发器）。⇒ 只能按龄重算。

        寄生本 worker 现有 poll 节拍（**不新增常驻 tick / 线程**）：只在空闲轮跑，
        且最多每 `_PAUSED_SWEEP_INTERVAL_SEC` 一次；扫描有界 —— 只看 action_required
        的活跃行前 `_PAUSED_SWEEP_SCAN_LIMIT` 条（待审批条目恒 ≤ TTL 龄，落在按
        last_event_at desc 的头部窗口内）。
        """
        now = self.now_fn()
        if now - self._paused_sweep_at < _PAUSED_SWEEP_INTERVAL_SEC:
            return
        self._paused_sweep_at = now
        try:
            listed = await asyncio.to_thread(
                self._notify_center.list,
                category="action_required",
                state="open",
                limit=_PAUSED_SWEEP_SCAN_LIMIT,
            )
        except Exception as exc:  # noqa: BLE001 — 通知路径绝不影响 worker 主循环
            logger.warning(f"[agent-run-worker] paused sweep list failed: {exc}")
            return
        for item in listed.items:
            dedupe_key = str(item.get("dedupe_key") or "")
            if not dedupe_key.startswith(_PAUSED_DEDUPE_PREFIX):
                continue
            try:
                job_id = int(dedupe_key[len(_PAUSED_DEDUPE_PREFIX):])
            except ValueError:
                continue
            if not self._approval_expired(job_id):
                continue
            try:
                await asyncio.to_thread(
                    self._notify_center.resolve_by_dedupe, dedupe_key
                )
            except Exception as exc:  # noqa: BLE001 — 同上
                logger.warning(
                    f"[agent-run-worker] paused sweep resolve failed job_id={job_id}: {exc}"
                )

    def _approval_expired(self, job_id: int) -> bool:
        """这条 run 的审批是否已过期作废（读态单源 `derive_agent_run_state`）。

        job 行已不在（历史清理）→ 同样按过期处理：读态单源自己对「无据可证仍可批」
        就是 fail-closed 判 `paused_expired`（run_state.py:100），条目留着也点不动。
        """
        try:
            job = self.repo.get(job_id)
        except Exception as exc:  # noqa: BLE001 — 读不到就这轮不动它, 下轮再说
            logger.warning(f"[agent-run-worker] paused sweep read failed job_id={job_id}: {exc}")
            return False
        if job is None:
            return True
        try:
            state = derive_agent_run_state(
                {
                    "status": job.status,
                    "result": job.result,
                    "finished_at": job.finished_at,
                    "updated_at": job.updated_at,
                },
                now_fn=self.now_fn,
            )
        except Exception:  # noqa: BLE001 — 推导不了 → 保守不动（与终态挂点同姿态）
            return False
        return state == "paused_expired"

    @staticmethod
    def _paused_body(result: Optional[dict]) -> str:
        """待审批摘要：有 TTL 才写有效期 —— 取不到就不写，不硬造一个期限。"""
        try:
            ttl_sec = int(float((result or {}).get("approvalTtlSec")))
        except (TypeError, ValueError):
            ttl_sec = 0
        if ttl_sec >= 60:
            return f"等待审批（{ttl_sec // 60} 分钟内有效）"
        return "等待审批"

    @staticmethod
    def _notification_link(job: "AsyncJob", session_id: int, agent_id: str) -> dict:
        """通知条目 deep-link：有会话进会话，没有则退化到团队页。

        `/agents` 自 08-27 P3（报告与对话拆成一级域）起不再有 `?tab=` 搜索参数。

        带 `agentId` 的 session 链接落在团队页该成员的记录档：headless run 的会话
        （origin='agent'）不在对话域 AI 分段的列表口径里，只给 sessionId 会打开一个
        左侧历史列不出的详情。matter 系 job 的归宿是事项页（它们另有 `type='matter'`
        的链接），所以这里按 job_type 白名单追加而不是「有 agent_id 就带」。
        """
        if session_id <= 0:
            return {"type": "route", "to": "/agents"}
        link: dict = {"type": "session", "sessionId": session_id}
        if agent_id and job.job_type in ("agent_run", "contact_governance"):
            link["agentId"] = agent_id
        return link

    @staticmethod
    def _job_agent_id(job: "AsyncJob") -> str:
        """job → 团队页成员 id（标题解析与 deep-link 共用一处推导）。

        `contact_governance` 的 target_key 恒 `'global'`（治理是全局的一件事，不是
        per-agent），直接当 agent_id 用会让标题回落成「global」、深链也指不到成员 ——
        换算到 seed 行 id 就是 `run_sources.BUILTIN_RUN_SOURCES` 那张表的反向。
        """
        if job.job_type == "contact_governance":
            from src.contacts.governance_config import CONTACT_GOVERNANCE_AGENT_ID

            return CONTACT_GOVERNANCE_AGENT_ID
        return str((job.params or {}).get("agent_id") or job.target_key or "")

    def _run_title(self, job: "AsyncJob", agent_id: str) -> str:
        """通知/岛卡标题「{agent 名} · {触发源}」—— 终态卡与待审批卡同源。"""
        name = self._title_resolver(job) or agent_id or "Agent"
        trigger_kind = str((job.params or {}).get("trigger_kind") or "")
        trigger_label = {
            "cron": "定时",
            # 内建成员的每日入队写的 kind 是 `schedule`（治理走 new_watcher）。
            "schedule": "定时",
            "email_filter": "邮件",
            "calendar_event_change": "日历变化",
            "calendar_before_start": "会前",
            "manual": "手动",
        }.get(
            trigger_kind, trigger_kind or "触发"
        )
        return f"{name} · {trigger_label}"

    def _announce_text(
        self, job: "AsyncJob", agent_id: str, kind: str, result: Optional[dict], last_error: Optional[str]
    ) -> tuple[str, str]:
        """岛卡 title/summary：title=「{agent 名} · {触发源}」；summary=结果摘要 / 错误码。"""
        title = self._run_title(job, agent_id)
        if kind == "completed":
            summary = str((result or {}).get("summary") or "").strip() or "运行已完成"
        else:
            summary = describe_error_code(last_error) or "运行失败"
        return title, summary

    def _default_title_resolver(self, job: "AsyncJob") -> Optional[str]:
        """缺省 title resolver：report_agent 行 title（自定义 agent 行为不变）。"""
        return self._agent_title(self._job_agent_id(job))

    def _agent_title(self, agent_id: str) -> Optional[str]:
        """从 report_agent 行取 title（岛卡展示用）。读失败/无 title → None（回退 agent_id）。"""
        if not agent_id or self.store is None:
            return None
        try:
            row = self.store.get_agent(agent_id)
            return ((row.get("title") or "").strip() or None) if row else None
        except Exception:  # noqa: BLE001 — title 读失败不阻断通知
            return None

    @staticmethod
    def _session_id_of(result: Optional[dict]) -> int:
        try:
            return int((result or {}).get("sessionId") or 0)
        except (TypeError, ValueError):
            return 0

    # ── poke gateway ──────────────────────────────────────────────────────────────

    async def _poke_gateway(self, job_id: int, claim_token: str, timeout_s: float) -> dict:
        """POST gateway /api/ai/agent-run（poke）→ 返回其 JSON 响应。失败抛 ``_GatewayPokeError``。"""
        url = f"{self._gateway_base()}/api/ai/agent-run"
        payload = {"jobId": job_id, "claimToken": claim_token}
        timeout = httpx.Timeout(timeout_s, connect=_CONNECT_TIMEOUT_SEC)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(url, json=payload)
        except httpx.TimeoutException as exc:
            raise _GatewayPokeError("E_RUN_TIMEOUT") from exc
        except httpx.HTTPError as exc:  # connect refused / DNS / 传输错误 → gateway 未起
            raise _GatewayPokeError("E_GATEWAY_DOWN") from exc
        if resp.status_code != 200:
            code = self._error_code_from(resp, f"E_GATEWAY_HTTP_{resp.status_code}")
            raise _GatewayPokeError(code, self._error_detail_from(resp, code))
        try:
            body = resp.json()
        except (ValueError, json.JSONDecodeError) as exc:
            raise _GatewayPokeError("E_GATEWAY_BAD_RESPONSE") from exc
        if not isinstance(body, dict):
            raise _GatewayPokeError("E_GATEWAY_BAD_RESPONSE")
        return body

    def _map_response(self, resp: dict) -> tuple[str, dict, Optional[str]]:
        """gateway {ok, outcome, sessionId, steps, summary?, usage?, error?} → 终态映射（ADR D4）。

        - completed        → succeeded
        - paused_handoff   → succeeded + result.approval_state='pending'（「等审批」≠「成功完成」，
                             读侧凭 approval_state 区分；UI/API 纪律见 ADR D4）
        - error / ok=false → failed + last_error（透传 gateway error 码）
        """
        outcome = resp.get("outcome")
        result = self._result_json(resp)
        if bool(resp.get("ok")) and outcome == "completed":
            return "succeeded", result, None
        if bool(resp.get("ok")) and outcome == "paused_handoff":
            result["approval_state"] = "pending"
            return "succeeded", result, None
        err = resp.get("error") or "E_RUN_ERROR"
        err_msg = resp.get("errorMessage")
        if isinstance(err_msg, str) and err_msg.strip():
            result["errorMessage"] = err_msg.strip()[:_ERROR_DETAIL_MAX_CHARS]
        return "failed", result, str(err)

    @staticmethod
    def _result_json(resp: dict) -> dict:
        """从 gateway 响应挑 sessionId/steps/outcome/summary/usage 透传进 result_json。

        🔴 读侧纪律（ADR D4, codex P1-4）：这里透传的 ``outcome='paused_handoff'``（配合
        _map_response 补写的 ``approval_state='pending'``）意味着 ``status=succeeded`` 的行
        **永不得渲染为「成功完成」** —— 任何展示面只允许经 ``src/agents/run_state.py``
        ``derive_agent_run_state`` 读态（expired 亦在彼处按龄推导, 不写库）。
        """
        out: dict[str, Any] = {}
        for key in ("sessionId", "steps", "outcome", "summary", "usage", "approvalTtlSec"):
            val = resp.get(key)
            if val is not None:
                out[key] = val
        return out

    @staticmethod
    def _error_detail_from(resp: httpx.Response, code: str) -> Optional[str]:
        """从 gateway 非 2xx 响应体抽可读错误详情（errorMessage / hint / error.message）。"""
        try:
            body = resp.json()
        except (ValueError, json.JSONDecodeError):
            return None
        if not isinstance(body, dict):
            return None
        err_obj = body.get("error")
        nested_msg = err_obj.get("message") if isinstance(err_obj, dict) else None
        for candidate in (body.get("errorMessage"), body.get("hint"), nested_msg):
            if isinstance(candidate, str):
                text = candidate.strip()
                if text and text != code:
                    return text[:_ERROR_DETAIL_MAX_CHARS]
        return None

    @staticmethod
    def _error_code_from(resp: httpx.Response, fallback: str) -> str:
        """从 gateway 非 2xx 响应体抽 error 码（{error:'E_...'} 或 envelope {error:{code}}）→ 透传。"""
        try:
            body = resp.json()
        except (ValueError, json.JSONDecodeError):
            return fallback
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, str) and err:
                return err
            if isinstance(err, dict) and err.get("code"):
                return str(err["code"])
        return fallback

    def _resolve_timeout(self, job: "AsyncJob") -> float:
        """httpx 总超时 = resolver 给的 run 预算秒数 + 余量（drain 有界，超时兜底防卡死）。"""
        return float(self._timeout_resolver(job)) + _HTTP_MARGIN_SEC

    def _default_timeout_resolver(self, job: "AsyncJob") -> float:
        """缺省 timeout resolver：matter_followup → 1800s 常量（profile budget 不咨询，
        D7）；agent_run → report_agent budget（既有行为字节级不变，缺失/坏 budget → 默认）。"""
        if job.job_type in ("matter_followup", "matter_item_run"):
            # 批次 3 的行动项 run 复用同一个常量（spec 组装侧投的也是它）—— 两个场地都是
            # 无人值守的 matter venue，没有理由给它们两套预算。
            from src.matters.run_spec import MATTER_FOLLOWUP_MAX_RUN_SECONDS

            return float(MATTER_FOLLOWUP_MAX_RUN_SECONDS)
        if job.job_type == "contact_governance":
            from src.contacts.governance import CONTACT_GOVERNANCE_MAX_RUN_SECONDS

            return float(CONTACT_GOVERNANCE_MAX_RUN_SECONDS)
        budget = Budget()
        agent_id = (job.params or {}).get("agent_id")
        if agent_id and self.store is not None:
            try:
                row = self.store.get_agent(agent_id)
                if row:
                    budget = parse_budget(row.get("budget_json"))
            except Exception as exc:  # noqa: BLE001 — budget 读失败退默认, 不阻断
                logger.debug(f"[agent-run-worker] budget read failed agent={agent_id}: {exc}")
        return budget.max_run_seconds

    def _gateway_base(self) -> str:
        return f"http://127.0.0.1:{self._gateway_port()}"

    @staticmethod
    def _gateway_port() -> int:
        """gateway loopback 端口（env MAILAGENT_AI_GATEWAY_PORT，缺省/非法 → 8300）。

        🔴 同源 ``src/api/routers/ai_gateway_proxy._resolve_gateway_port`` —— 同形抄写（避免
        worker 依赖 FastAPI router 模块）；两处必须解析出同一端口（= backend_lifecycle 注入的 env）。
        """
        raw = os.environ.get("MAILAGENT_AI_GATEWAY_PORT")
        if raw is None:
            return _DEFAULT_AI_GATEWAY_PORT
        try:
            n = int(raw)
        except (TypeError, ValueError):
            return _DEFAULT_AI_GATEWAY_PORT
        return n if n > 0 else _DEFAULT_AI_GATEWAY_PORT
