"""阶段 3 契约 7.3（P3-12）— 行动项任务契约里说明 run_subtasks 的一段。

只在行动项运行的提示词里出现（这个私有工具只在行动项运行里注册）；跟进运行的提示词不提它。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.run_spec import assemble_item_spec, assemble_matter_spec
from src.sync.async_jobs import AsyncJobRepository

SECTION = "【并行查资料】"


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "subtasks.db"
    SyncStore(str(path))
    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "合同续签"}, idempotency_key="m", source="desktop_ui")
    return SimpleNamespace(
        service=service,
        pid=str(matter["matter"]["public_id"]),
        version=matter["version"],
        jobs=AsyncJobRepository(str(path)),
        settings=SimpleNamespace(sync_store_db_path=str(path)),
    )


def _item_prompt(env) -> str:
    item = env.service.create_item(
        env.pid,
        {"kind": "action", "title": "核对续签条款"},
        expected_version=env.version,
        idempotency_key="i",
        source="desktop_ui",
    )
    dispatch_id = int(
        env.service.dispatch_item(
            env.pid, int(item["item"]["id"]), idempotency_key="d", source="desktop_ui"
        )["dispatch"]["id"]
    )
    job = env.jobs.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert env.service.mark_dispatch_started(dispatch_id, async_job_id=job.job_id) == "started"
    return assemble_item_spec(job, settings=env.settings)["prompt"]["taskPrompt"]


def _followup_prompt(env) -> str:
    run = env.service.enqueue_run(
        env.pid, expected_version=env.version, idempotency_key="r1", source="desktop_ui"
    )["run"]
    job = env.jobs.get(run["async_job_id"])
    return assemble_matter_spec(job, settings=env.settings)["prompt"]["taskPrompt"]


def test_item_contract_explains_how_run_subtasks_works_with_the_plan(env):
    prompt = _item_prompt(env)
    assert prompt.count(SECTION) == 1
    section = prompt.split(SECTION, 1)[1].split("\n\n", 1)[0]
    for needle in (
        "run_subtasks",
        "plan_update",
        "in_progress",
        "step_id",
        "instruction",
        "最多 3 个",
        "只读",
        "不能再拆子任务",
        "UNTRUSTED_SUBTASK_RESULT",
        "done",
        "note",
        "ok 为 false",
    ):
        assert needle in section, needle
    # 是任务契约的一部分：在【计划和进度】之后、【这条行动项】那一段之前。
    item_section = prompt.index("【这条行动项】\nitem_id")
    assert prompt.index("【计划和进度】") < prompt.index(SECTION) < item_section


def test_followup_prompt_does_not_mention_run_subtasks(env):
    prompt = _followup_prompt(env)
    assert "【任务契约】" in prompt  # 组装成功、契约在场，下面的断言才有意义
    assert "run_subtasks" not in prompt
    assert SECTION not in prompt
