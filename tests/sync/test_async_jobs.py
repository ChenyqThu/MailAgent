"""AsyncJobRepository + job_runners 状态映射单测 (C1 async_jobs 子系统)。

覆盖: enqueue 幂等 / claim 原子 + ASC / progress / mark_terminal / recover_orphaned /
get / job_type 校验 / JOB_TYPES 与 VALID_JOB_TYPES 一致 / summary_to_status 映射。
"""
from __future__ import annotations

import pytest

from src.mail.sync_store import SyncStore
from src.sync.async_jobs import AsyncJobRepository


@pytest.fixture
def repo(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))  # v21 schema (含 async_jobs)
    return AsyncJobRepository(str(db))


# ============================================================
# enqueue — 幂等
# ============================================================

def test_enqueue_creates_new_job(repo):
    job_id, was_created = repo.enqueue(
        job_type="resync", target_kind="ids", target_key="ids:1,2",
        params={"internal_ids": [1, 2]},
    )
    assert job_id > 0 and was_created is True
    job = repo.get(job_id)
    assert job.status == "queued"
    assert job.job_type == "resync"
    assert job.params == {"internal_ids": [1, 2]}


def test_enqueue_idempotent_same_key_returns_existing(repo):
    j1, c1 = repo.enqueue(
        job_type="resync", target_kind="ids", target_key="ids:1",
        params={"internal_ids": [1]}, idempotency_key="dedup-1",
    )
    j2, c2 = repo.enqueue(
        job_type="resync", target_kind="ids", target_key="ids:1",
        params={"internal_ids": [1]}, idempotency_key="dedup-1",
    )
    assert j1 == j2
    assert c1 is True and c2 is False  # 第二次是 idempotent 去重


def test_enqueue_null_key_always_new(repo):
    j1, _ = repo.enqueue(job_type="backfill_body", target_kind="all", target_key="all")
    j2, _ = repo.enqueue(job_type="backfill_body", target_kind="all", target_key="all")
    assert j1 != j2


def test_enqueue_rejects_unknown_job_type(repo):
    with pytest.raises(ValueError, match="invalid job_type"):
        repo.enqueue(job_type="nope", target_kind="all", target_key="all")


# ============================================================
# claim — 原子 + ASC 顺序
# ============================================================

def test_claim_next_picks_oldest_queued(repo):
    j1, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="a")
    j2, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="b")
    claimed = repo.claim_next()
    assert claimed.job_id == j1
    assert claimed.status == "running"
    assert claimed.started_at is not None
    # 第二次 claim → j2 (j1 已 running)
    assert repo.claim_next().job_id == j2
    # 无更多 queued → None
    assert repo.claim_next() is None


def test_claim_next_none_when_empty(repo):
    assert repo.claim_next() is None


# ============================================================
# progress / terminal
# ============================================================

def test_update_progress_partial_fields(repo):
    job_id, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="a")
    repo.update_progress(job_id, done=3, total=10, checkpoint_internal_id=53674)
    job = repo.get(job_id)
    assert (job.progress_done, job.progress_total, job.checkpoint_internal_id) == (3, 10, 53674)
    # total / checkpoint 为 None 时保留旧值 (COALESCE)
    repo.update_progress(job_id, done=5)
    job = repo.get(job_id)
    assert (job.progress_done, job.progress_total, job.checkpoint_internal_id) == (5, 10, 53674)


def test_mark_terminal_writes_status_result(repo):
    job_id, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="a")
    repo.mark_terminal(job_id, status="succeeded", result={"succeeded": 2, "failed": 0})
    job = repo.get(job_id)
    assert job.status == "succeeded"
    assert job.result == {"succeeded": 2, "failed": 0}
    assert job.finished_at is not None


def test_mark_terminal_rejects_non_terminal_status(repo):
    job_id, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="a")
    with pytest.raises(ValueError, match="invalid terminal status"):
        repo.mark_terminal(job_id, status="running")


# ============================================================
# recover_orphaned — crash resume 前置
# ============================================================

def test_recover_orphaned_resets_running_to_queued(repo):
    j1, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="a")
    claimed = repo.claim_next()  # j1 → running
    assert claimed.status == "running"
    n = repo.recover_orphaned()
    assert n == 1
    job = repo.get(j1)
    assert job.status == "queued"
    # recover 后可再次 claim (从 checkpoint 续跑场景)
    assert repo.claim_next().job_id == j1


def test_recover_orphaned_noop_when_none_running(repo):
    repo.enqueue(job_type="resync", target_kind="ids", target_key="a")  # queued only
    assert repo.recover_orphaned() == 0


# ============================================================
# get
# ============================================================

def test_get_missing_returns_none(repo):
    assert repo.get(99999) is None


# ============================================================
# 跨模块一致性 + 状态映射
# ============================================================

def test_job_types_match_runner_registry():
    """S4 D1 分区后: job_runners.JOB_TYPES(=runner registry) 必须与 MAINTENANCE_JOB_TYPES
    逐一致 (run_job 只处理维护族); agent_run 在 AGENT_JOB_TYPES, 无 runner 分支。"""
    from src.sync.job_runners import JOB_TYPES
    assert AsyncJobRepository.MAINTENANCE_JOB_TYPES == JOB_TYPES
    # 并集 = 维护 ∪ agent, 且两族不相交 (分区不变式)。
    assert AsyncJobRepository.VALID_JOB_TYPES == (
        AsyncJobRepository.MAINTENANCE_JOB_TYPES | AsyncJobRepository.AGENT_JOB_TYPES
    )
    assert not (
        AsyncJobRepository.MAINTENANCE_JOB_TYPES & AsyncJobRepository.AGENT_JOB_TYPES
    )
    # agent_run 不在 runner registry (run_job 无分支, 公共 REST 自动拒)。
    assert "agent_run" not in JOB_TYPES


@pytest.mark.parametrize(
    "succeeded,failed,aborted,max_failures_hit,expected",
    [
        (5, 0, False, False, "succeeded"),
        (3, 2, False, False, "partial_failure"),
        (0, 5, False, False, "failed"),
        (3, 1, True, False, "aborted"),       # 协作式/SIGINT 中止优先于 partial
        (3, 5, False, True, "failed"),         # max_failures 熔断 → failed
        (0, 0, False, False, "succeeded"),     # 空 job
    ],
)
def test_summary_to_status(succeeded, failed, aborted, max_failures_hit, expected):
    from src.cli.long_task import LongTaskSummary
    from src.sync.job_runners import summary_to_status

    summary = LongTaskSummary(
        total=succeeded + failed, succeeded=succeeded, failed=failed,
        aborted=aborted, max_failures_hit=max_failures_hit,
    )
    assert summary_to_status(summary) == expected


# ============================================================
# S4 D1 job_type 两族分区 (claim 过滤 / 孤儿分家 / count)
# ============================================================

def test_claim_next_families_are_invisible_to_each_other(repo):
    """维护 worker claim 看不到 agent_run, agent worker claim 看不到维护 job。"""
    m, _ = repo.enqueue(job_type="resync", target_kind="ids", target_key="m")
    a, _ = repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a1")
    # 默认 (维护族) claim → 只拿到维护 job, 不碰 agent_run。
    claimed = repo.claim_next()
    assert claimed.job_id == m
    assert repo.claim_next() is None  # 维护族已空 (agent_run 不可见)
    # agent 族 claim → 拿到 agent_run。
    a_claim = repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert a_claim.job_id == a
    assert a_claim.job_type == "agent_run"


def test_claim_next_empty_family_returns_none(repo):
    repo.enqueue(job_type="resync", target_kind="ids", target_key="m")
    # 空族过滤 → None (不误 claim, 不 IN () 语法错)。
    assert repo.claim_next(types=frozenset()) is None


def test_recover_orphaned_maintenance_requeues(repo):
    repo.enqueue(job_type="resync", target_kind="ids", target_key="m")
    claimed = repo.claim_next()  # → running
    assert claimed.status == "running"
    n = repo.recover_orphaned()
    assert n == 1  # 返回维护族重置数
    assert repo.get(claimed.job_id).status == "queued"  # 维护孤儿 → 重新排队


def test_recover_orphaned_agent_run_fails_never_requeue(repo):
    """agent_run 孤儿 → failed('E_ORPHANED') 由 ``recover_orphaned_agents()`` 处理, 绝不 requeue
    (LLM run 非幂等, D4 fail-closed); full ``recover_orphaned()`` **不碰** agent 族 (W2-check P1
    对称化——防误杀 AgentRunWorker 已 claim、正在正常跑的 running agent_run)。"""
    a, _ = repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a1")
    claimed = repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)  # → running
    assert claimed.status == "running"
    # full recover (JobWorker 启动路径) 只碰维护族 → running agent **原样不动**。
    assert repo.recover_orphaned() == 0
    assert repo.get(a).status == "running"
    # agent 孤儿唯一归 recover_orphaned_agents (AgentRunWorker 启动路径)。
    n = repo.recover_orphaned_agents()
    assert n == 1
    job = repo.get(a)
    assert job.status == "failed"
    assert job.last_error == "E_ORPHANED"
    assert job.finished_at is not None
    # 不会被 agent 族 claim 重新捡起 (已终态)。
    assert repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES) is None


def test_recover_orphaned_mixed_families(repo):
    """两 worker 严格各管各族 (W2-check P1 对称化): full recover 只重置维护族、running agent
    原样保留; ``recover_orphaned_agents()`` 才失败 agent 孤儿 —— 无论调度顺序都不互相误杀。"""
    repo.enqueue(job_type="resync", target_kind="ids", target_key="m")
    repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a1")
    repo.claim_next()                                             # 维护 → running
    repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)     # agent → running
    # full recover: 维护 → queued, agent **原样 running**（关键: 不误杀正在正常跑的 agent run）。
    n = repo.recover_orphaned()
    assert n == 1
    statuses = {j.job_type: j.status for j in (repo.get(1), repo.get(2))}
    assert statuses["resync"] == "queued"
    assert statuses["agent_run"] == "running"
    # agent 族回收唯一归 recover_orphaned_agents。
    assert repo.recover_orphaned_agents() == 1
    assert repo.get(2).status == "failed"


def test_agent_run_enqueue_accepted(repo):
    # agent_run 现在是 VALID (AGENT 族), repo.enqueue 直接接受 (公共 REST 另有闸拒)。
    job_id, created = repo.enqueue(
        job_type="agent_run", target_kind="agent", target_key="a1",
        params={"agent_id": "a1"},
    )
    assert created is True
    assert repo.get(job_id).job_type == "agent_run"


def test_count_agent_runs_since(repo):
    import time as _t
    t0 = _t.time()
    repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a1", idempotency_key="k1")
    repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a1", idempotency_key="k2")
    repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a2", idempotency_key="k3")
    assert repo.count_agent_runs_since("a1", t0) == 2  # 按 target_key 隔离
    assert repo.count_agent_runs_since("a2", t0) == 1
    assert repo.count_agent_runs_since("a1", _t.time() + 10) == 0  # 未来窗口 → 0


# ============================================================
# list_agent_runs(offset) + count_agent_runs — task 07-21 分页
# ============================================================

def test_count_agent_runs_empty_table(repo):
    assert repo.count_agent_runs() == 0
    assert repo.list_agent_runs() == []


def test_count_agent_runs_matches_agent_id_filter(repo):
    for i in range(3):
        repo.enqueue(
            job_type="agent_run", target_kind="agent", target_key="a1",
            idempotency_key=f"a1-{i}",
        )
    for i in range(2):
        repo.enqueue(
            job_type="agent_run", target_kind="agent", target_key="a2",
            idempotency_key=f"a2-{i}",
        )
    assert repo.count_agent_runs() == 5
    assert repo.count_agent_runs(agent_id="a1") == 3
    assert repo.count_agent_runs(agent_id="a2") == 2
    assert repo.count_agent_runs(agent_id="ghost") == 0


def test_list_agent_runs_offset_pagination(repo):
    job_ids = []
    for i in range(5):
        jid, _ = repo.enqueue(
            job_type="agent_run", target_kind="agent", target_key="a1",
            idempotency_key=f"page-{i}",
        )
        job_ids.append(jid)

    total = repo.count_agent_runs(agent_id="a1")
    assert total == 5

    page1 = repo.list_agent_runs(agent_id="a1", limit=2, offset=0)
    page2 = repo.list_agent_runs(agent_id="a1", limit=2, offset=2)
    page3 = repo.list_agent_runs(agent_id="a1", limit=2, offset=4)
    assert len(page1) == 2 and len(page2) == 2 and len(page3) == 1
    ids1 = {j.job_id for j in page1}
    ids2 = {j.job_id for j in page2}
    ids3 = {j.job_id for j in page3}
    assert not (ids1 & ids2) and not (ids2 & ids3) and not (ids1 & ids3)  # 无重叠
    assert ids1 | ids2 | ids3 == set(job_ids)  # 拼起来覆盖全部, 无遗漏


def test_list_agent_runs_offset_out_of_range_returns_empty(repo):
    repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a1", idempotency_key="k1")
    assert repo.list_agent_runs(agent_id="a1", limit=10, offset=100) == []


# ============================================================
# list_runs_awaiting_approval — 停在审批、还没有结果的运行
# ============================================================

def _run_with_result_json(repo, raw, *, status="succeeded", job_type="agent_run", target_key="a1"):
    """入队一条运行，把 status 和 result_json 原文直接写进去（可以写坏的 JSON）。"""
    jid, _ = repo.enqueue(job_type=job_type, target_kind="agent", target_key=target_key)
    conn = repo._connect()
    try:
        conn.execute(
            "UPDATE async_jobs SET status=?, result_json=?, finished_at=updated_at WHERE job_id=?",
            (status, raw, jid),
        )
        conn.commit()
    finally:
        conn.close()
    return jid


def test_list_runs_awaiting_approval_has_no_row_cap(repo):
    """最早的那条前面有 101 条别的运行、又有 101 条同样停在审批的运行，照样取得到。"""
    paused = '{"outcome": "paused_handoff", "approval_state": "pending"}'
    oldest = _run_with_result_json(repo, paused)
    for _ in range(101):
        _run_with_result_json(repo, '{"outcome": "completed"}')
    newer = [_run_with_result_json(repo, paused) for _ in range(101)]

    listed = [j.job_id for j in repo.list_runs_awaiting_approval()]
    assert listed == newer[::-1] + [oldest]


def test_list_runs_awaiting_approval_filters_by_job_type_and_target_key(repo):
    paused = '{"outcome": "paused_handoff", "approval_state": "pending"}'
    a1 = _run_with_result_json(repo, paused, target_key="a1")
    a2 = _run_with_result_json(repo, paused, target_key="a2")
    governance = _run_with_result_json(
        repo, paused, job_type="contact_governance", target_key="global"
    )

    assert {j.job_id for j in repo.list_runs_awaiting_approval()} == {a1, a2}
    assert [j.job_id for j in repo.list_runs_awaiting_approval(target_key="a2")] == [a2]
    assert [
        j.job_id
        for j in repo.list_runs_awaiting_approval(
            job_type="contact_governance", target_key="global"
        )
    ] == [governance]


def test_list_runs_awaiting_approval_never_drops_a_run_the_read_state_calls_paused(repo):
    """筛选只能比读态的「等审批或已过期」宽，不能窄：读态认的每一条都必须被取到。"""
    from src.agents.run_state import derive_agent_run_state

    results = [
        None,
        "{}",
        '{"outcome": "completed"}',
        '{"outcome": "skipped"}',
        '{"outcome": "paused_handoff"}',
        '{"outcome": "paused_handoff", "approval_state": "pending"}',
        '{"outcome": "paused_handoff", "approval_state": null}',
        '{"outcome": "paused_handoff", "approval_state": 1}',
        '{"outcome": "paused_handoff", "approval_state": "expired"}',
        '{"outcome": "paused_handoff", "approval_state": "approved"}',
        '{"outcome": "paused_handoff", "approval_state": "rejected"}',
        '["paused_handoff"]',
        '"paused_handoff"',
    ]
    # Python 能解析、SQLite 的严格校验不认的写法，和两边都解析不了的写法。
    unparsed_by_sqlite = [
        '{"outcome": "paused_handoff", "approval_state": "pending", "cost": NaN}',
        '{"outcome": "paused_handoff"',
    ]
    for status in ("queued", "running", "succeeded", "failed", "aborted", "partial_failure"):
        for raw in results:
            _run_with_result_json(repo, raw, status=status)
    passed_through = {_run_with_result_json(repo, raw) for raw in unparsed_by_sqlite}

    def read_state(job):
        return derive_agent_run_state(
            {
                "status": job.status,
                "result": job.result,
                "finished_at": job.finished_at,
                "updated_at": job.updated_at,
            }
        )

    everything = [repo.get(i) for i in range(1, max(passed_through) + 1)]
    paused = {
        j.job_id for j in everything if read_state(j) in ("paused_pending", "paused_expired")
    }
    listed = {j.job_id for j in repo.list_runs_awaiting_approval()}

    assert len(paused) == 6  # 五种没有结果的暂停写法，加上带 NaN 的那一条
    assert paused <= listed
    # 多取到的只能是 SQLite 解析不了、留给调用方判断的行。
    assert listed - paused <= passed_through


# ============================================================
# claim_spec_cas — CAS one-shot 真线程并发 (W2 复核补测)
# ============================================================

def test_claim_spec_cas_concurrent_exactly_one(repo):
    """N 线程**真并发**同时 CAS 同一 running job → 恰 1 个 'ok'，其余 already_claimed。

    区别于 test_spec_endpoint 的顺序两次 pull：threading.Barrier 让 N 线程同一瞬间冲，
    验证 ``UPDATE ... WHERE spec_claimed_at IS NULL`` 条件 CAS 在真并发下也只有一个赢
    (SQLite 写锁 + 条件 UPDATE 兜底 SELECT-then-UPDATE 的 TOCTOU 缝 —— 即便两线程都通过
    前置 SELECT, 第二条 UPDATE 的 WHERE 已不命中 → rowcount 0 → already_claimed)。
    """
    import threading

    a, _ = repo.enqueue(
        job_type="agent_run", target_kind="agent", target_key="a1",
        params={"agent_id": "a1"}, idempotency_key="cas-concurrent",
    )
    repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)  # → running
    repo.set_claim_token(a, "tok")

    n_threads = 32
    codes: list[str] = []
    lock = threading.Lock()
    barrier = threading.Barrier(n_threads)

    def _spin() -> None:
        barrier.wait()  # 所有线程同一瞬间冲 CAS
        code, _job = repo.claim_spec_cas(a, "tok")
        with lock:
            codes.append(code)

    threads = [threading.Thread(target=_spin) for _ in range(n_threads)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert codes.count("ok") == 1, f"exactly one CAS winner, got {codes.count('ok')}"
    assert codes.count("already_claimed") == n_threads - 1
    assert set(codes) <= {"ok", "already_claimed"}  # 无 forbidden/not_found 噪声


def test_claim_spec_cas_wrong_token_does_not_consume(repo):
    """错 token → 'forbidden' 且**不写** spec_claimed_at → 之后正确 token 仍 'ok'。

    读 SQL 直接确认 forbidden 分支在 UPDATE 之前 return (WHERE 不命中天然不写 marker)。
    """
    a, _ = repo.enqueue(
        job_type="agent_run", target_kind="agent", target_key="a1",
        params={"agent_id": "a1"}, idempotency_key="cas-wrongtok",
    )
    repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    repo.set_claim_token(a, "real")

    bad_code, _ = repo.claim_spec_cas(a, "WRONG")
    assert bad_code == "forbidden"
    good_code, job = repo.claim_spec_cas(a, "real")
    assert good_code == "ok" and job is not None and job.job_id == a
