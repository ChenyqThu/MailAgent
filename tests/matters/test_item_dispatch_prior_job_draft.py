"""回答、继续时从上一轮任务参数里取电脑操作草稿（`_extract_dispatch_computer_use_draft`）。

上一轮任务参数是草稿的第一来源，派发事件的载荷只是退回的来源。这里把事件载荷里的草稿抹掉，
只留任务参数里的那份：读得到任务参数时，非用户发起的回答在事务里就被拒；读不到时只能靠事务外
的补读带上草稿，那条路不查发起人。全程临时库，测试数据全部虚构。
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from src.mail.sync_store import SyncStore
from src.matters.events import ITEM_DISPATCHED
from src.matters.models import MatterItemDispatchState, MatterItemExecProfile
from src.matters.repository import MatterRepository
from src.matters.resource_identity import MatterError
from src.matters.run_service import MatterRunService
from src.matters.service import Actor, MatterService
from src.sync.async_jobs import AsyncJobRepository

NOW = 1_787_600_000_000
DRAFT = {"allowed_apps": ["Safari"], "allowed_domains": ["portal.example.test"]}


def _mutation(key: str, *, actor: Actor = Actor()) -> dict[str, object]:
    return {"source": "desktop_ui", "idempotency_key": key, "actor": actor}


@pytest.fixture
def env(tmp_path):
    db_path = tmp_path / "prior-job-draft.db"
    SyncStore(str(db_path))
    repo = MatterRepository(db_path)
    jobs = AsyncJobRepository(db_path)
    service = MatterService(repo, job_repo=jobs, clock_ms=lambda: NOW)
    run_service = MatterRunService(repo, job_repo=jobs, clock_ms=lambda: NOW)
    matter = service.create_matter({"title": "供应商门户"}, **_mutation("m"))["matter"]
    item = service.create_item(
        matter["public_id"],
        {
            "kind": "action",
            "title": "填写报销草稿",
            "exec_profile": MatterItemExecProfile.PROPOSE_ONLY.value,
        },
        expected_version=matter["version"],
        **_mutation("i"),
    )["item"]
    dispatch = service.dispatch_item(
        matter["public_id"], item["id"], computer_use_draft=DRAFT, **_mutation("d")
    )["dispatch"]
    assert service.mark_dispatch_started(
        dispatch["id"], async_job_id=dispatch["async_job_id"]
    ) == "started"
    awaiting = run_service.report_item_dispatch(
        matter["public_id"], dispatch["id"], {"needs_input": {"question": "要继续吗？"}}
    )
    assert awaiting["state"] == MatterItemDispatchState.AWAITING_INPUT.value
    # 派发事件的载荷里不再有草稿：只剩上一轮任务参数记着它。
    with repo.transaction() as conn:
        row = conn.execute(
            "SELECT id, payload_json FROM matter_event WHERE kind=? AND item_id=?",
            (ITEM_DISPATCHED, item["id"]),
        ).fetchone()
        payload = json.loads(row["payload_json"])
        payload.pop("computer_use_draft")
        conn.execute(
            "UPDATE matter_event SET payload_json=? WHERE id=?",
            (json.dumps(payload), row["id"]),
        )
    return SimpleNamespace(
        service=service, jobs=jobs, public_id=matter["public_id"], dispatch=dispatch
    )


def test_a_non_user_answer_is_refused_when_only_the_prior_job_has_the_draft(env):
    with pytest.raises(MatterError) as exc:
        env.service.answer_dispatch(
            env.public_id,
            env.dispatch["id"],
            text="继续",
            **_mutation("a", actor=Actor(kind="agent", actor_id="runner-1")),
        )

    assert exc.value.code == "E_AUTH_FAILED"
    current = env.service.list_dispatches(env.public_id)[0]
    assert current["state"] == MatterItemDispatchState.AWAITING_INPUT.value


def test_a_user_answer_carries_the_draft_from_the_prior_job(env):
    answered = env.service.answer_dispatch(
        env.public_id, env.dispatch["id"], text="继续", **_mutation("a")
    )["dispatch"]

    job = env.jobs.get(answered["async_job_id"])
    assert job.params["computer_use_draft"] == {
        "allowed_apps": ["Safari"],
        "allowed_domains": ["portal.example.test"],
        "connectors": ["browser_use", "desktop_use"],
    }
