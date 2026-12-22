"""助手写好、等用户按发送的回信：交付（`item_draft.py`）和发送（`item_draft_send.py`）。

钉这些行为：
1. 报告里的回信只有正文和附件编号，收件人和主题由服务端按原邮件定；不合格的整次退回，能当轮重写；
2. 按发送只排一次队，10 秒内能撤回；过时的不发并说明原因；
3. 发出后任务标完成，没发成退回带原因，结果不确定的不退回；
4. 日志里没有正文和收件人。
只排队，不跑发送循环；测试数据全部虚构（example.test 域）。
"""

from __future__ import annotations

import json
import sqlite3

import pytest
from loguru import logger

from src.config import config
from src.matters.closure import closure_candidates
from src.matters.intake import intake_resource
from src.matters.item_draft_send import (
    drop_draft,
    end_outdated_drafts,
    send_draft,
    settle_draft,
    undo_send,
)
from src.matters.repository import MatterRepository
from src.matters.resource_identity import MatterError
from src.matters.run_service import MatterRunService
from src.matters.run_spec import assemble_item_spec
from src.matters.suggestions import MatterSuggestionService
from src.services.scheduled_send import ScheduledSendStore
from src.sync.async_jobs import AsyncJobRepository
from src.teams.outbound import TeamsOutboundStore
from tests.proactive.test_proactive_lookback import (  # noqa: F401 — env、teams 是夹具
    ACCOUNT,
    CHANNEL,
    DM,
    GROUP,
    HOUR_MS,
    ME,
    _mail,
    _say,
    env,
    teams,
)

BODY = "Amy，周三下午可以，报价单我会一起带过去。"


@pytest.fixture
def world(env, monkeypatch):  # noqa: F811
    monkeypatch.setattr(config, "user_email", ME)
    suggestions = MatterSuggestionService(
        MatterRepository(env.path), clock_ms=lambda: env.clock.now
    )
    suggestions.create_matter(
        {"title": "虚构事项", "status": "active"}, idempotency_key="m", source="desktop_ui"
    )
    env.suggestions = suggestions
    env.runs = MatterRunService(MatterRepository(env.path), clock_ms=lambda: env.clock.now)
    env.jobs = AsyncJobRepository(str(env.path))
    return env


def _item(world, source_kind="email", ref="1") -> int:
    created = world.suggestions.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind=source_kind, dedupe_key=f"triage:{ref}",
        title=f"回复 {ref}", matter_public_id="MAT-0001", proposed_owner="me", confidence=0.9,
        closes_on_reply=True, source_resource=intake_resource(source_kind, ref),
    )
    sid = int(created["suggestion"]["id"])
    return int(world.suggestions.auto_start_suggestion(sid, owner="me")["item"]["id"])


def _start(world, item_id: int, key="reply_draft:x:1") -> tuple[int, object]:
    dispatch = world.runs.dispatch_item(
        "MAT-0001", item_id, idempotency_key=key, source="assistant_auto"
    )["dispatch"]
    job = world.jobs.claim_next(types=world.jobs.AGENT_JOB_TYPES)
    world.runs.mark_dispatch_started(int(dispatch["id"]), async_job_id=job.job_id)
    return int(dispatch["id"]), job


def _report(world, dispatch_id: int, body=BODY, attachment_ids=None, **extra) -> dict:
    reply = {"body": body}
    if attachment_ids is not None:
        reply["attachment_ids"] = attachment_ids
    return world.runs.report_item_dispatch(
        "MAT-0001",
        dispatch_id,
        {"summary": "查过往来，回信写好了。", "reply_draft": reply, **extra},
    )


def _attachment(world, email_id: int, filename: str, content=b"file", *, inline=False) -> int:
    folder = world.path.parent / "files"
    folder.mkdir(exist_ok=True)
    stored = folder / filename
    if content is not None:
        stored.write_bytes(content)
    with sqlite3.connect(world.path) as conn:
        return int(
            conn.execute(
                "INSERT INTO email_attachment (internal_id, filename, content_type, size_bytes, "
                "is_inline, content_id, local_path, created_at) VALUES (?,?,?,?,?,?,?,0)",
                (email_id, filename, "application/pdf", len(content or b""), int(inline),
                 "cid1" if inline else None, str(stored)),
            ).lastrowid
        )


def _written(world, **kwargs) -> tuple[int, int]:
    """一份写好的回信：任务编号、草稿编号。"""
    item_id = _item(world, **kwargs)
    dispatch_id, _ = _start(world, item_id, key=f"reply_draft:{item_id}:1")
    _report(world, dispatch_id)
    return item_id, int(_drafts(world)[-1]["id"])


def _query(world, sql, *args) -> list[dict]:
    with sqlite3.connect(world.path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(sql, args)]


def _drafts(world) -> list[dict]:
    return _query(world, "SELECT * FROM matter_item_draft ORDER BY id")


def _queue(world) -> list[dict]:
    return _query(world, "SELECT * FROM email_scheduled_send ORDER BY rowid")


def _set_queue(world, status: str, code=None) -> None:
    with sqlite3.connect(world.path) as conn:
        conn.execute(
            "UPDATE email_scheduled_send SET status=?, error_code=?, error_message=?",
            (status, code, "虚构错误" if code else None),
        )


def _status(world, item_id: int) -> str:
    return _query(world, "SELECT status FROM matter_item WHERE id=?", item_id)[0]["status"]


def _reason(excinfo) -> str:
    assert excinfo.value.code == "E_INVALID_STATE"
    return excinfo.value.data["reason"]


# ── 1. 交付 ─────────────────────────────────────────────────────────────────


def test_recipients_and_subject_come_from_the_original_email(world):
    _mail(world, 1, to=f"{ME}, zoe@example.test", cc="cc@example.test")
    _written(world)
    draft = _drafts(world)[0]
    assert draft["state"] == "ready" and draft["body"] == BODY
    assert draft["source_ref"] == "email:1"
    assert "amy@example.test" in draft["to_json"]
    everyone = draft["to_json"] + draft["cc_json"]
    assert "zoe@example.test" in everyone and "cc@example.test" in everyone
    assert ME not in everyone
    assert "请确认报价" in draft["subject"]


def test_the_delivery_keeps_the_task_open_and_hides_the_body_from_the_proposal(world):
    _mail(world, 1)
    item_id = _item(world)
    dispatch_id, _ = _start(world, item_id)
    target = {"entity": "item", "id": item_id}
    result = _report(
        world,
        dispatch_id,
        changes=[
            {"id": "c1", "kind": "action", "target": target,
             "after": {"status": "done", "description": "周三下午碰面"}},
        ],
    )
    assert [d["reason"] for d in result["dropped"]] == ["reply_not_sent_yet"]
    item = _query(world, "SELECT status, description, owner_kind FROM matter_item WHERE id=?", item_id)
    assert item == [{"status": "open", "description": "周三下午碰面", "owner_kind": "user"}]
    stored = _query(world, "SELECT original_proposal_json AS p FROM matter_update")[0]["p"]
    assert BODY not in stored
    update = world.runs.get_update_detail("MAT-0001", result["update_id"])["update"]
    assert update["outcome"]["reply_drafted"] is True
    assert [d["reason"] for d in update["outcome"]["dropped"]] == ["reply_not_sent_yet"]
    title = _query(world, "SELECT title FROM notification ORDER BY rowid DESC LIMIT 1")[0]["title"]
    assert "回信写好了" in title


@pytest.mark.parametrize(
    "body",
    [
        "", "   ", "字" * 8001,
        "Amy，[请填写日期] 见。", "Amy，[日期] 见。", "Hi [Name](), thanks" .replace("()", ""),
        "报价是 XX 万元。", "时间定在 ____ 吧。", "可以。\n待确认：金额", "可以。\nTODO: price",
        "主题：回复报价\nAmy，可以。", "To: amy@example.test\nHi",
    ],
)
def test_unfinished_bodies_are_sent_back_and_can_be_rewritten(world, body):
    _mail(world, 1)
    dispatch_id, _ = _start(world, _item(world))
    with pytest.raises(MatterError) as excinfo:
        _report(world, dispatch_id, body=body)
    assert excinfo.value.code == "E_INVALID_ARG"
    assert _drafts(world) == []
    _report(world, dispatch_id)
    assert len(_drafts(world)) == 1


@pytest.mark.parametrize(
    "body",
    [
        "【时间】周三下午\n【地点】三楼",
        "见 [日期](https://example.test/a) 这一页。",
        "Phase XXL 和 XXII 都可以。",
        "金额我待确认后再回你。",
        "两段之间\n______\n是分隔线。",
        "费用（补充协议里那笔）没问题。",
        "Subject to approval, yes.",
        "To be clear: yes.",
    ],
)
def test_ordinary_wording_is_not_mistaken_for_a_blank(world, body):
    _mail(world, 1)
    dispatch_id, _ = _start(world, _item(world))
    _report(world, dispatch_id, body=body)
    assert _drafts(world)[0]["body"] == body


def test_attachments_from_existing_mail_go_out_with_the_reply(world):
    """附件可以来自别的邮件；草稿记下文件名和大小，排队时带上同一份文件。"""
    _mail(world, 1)
    _mail(world, 2, thread="t-other")
    quote = _attachment(world, 2, "报价单.pdf", b"quote")
    dispatch_id, job = _start(world, _item(world))
    assert "attachment_ids" in assemble_item_spec(job, settings=_settings(world))["prompt"]["taskPrompt"]
    _report(world, dispatch_id, attachment_ids=[quote, quote])
    draft = _drafts(world)[0]
    assert json.loads(draft["attachments_json"]) == [
        {"attachment_id": quote, "filename": "报价单.pdf", "size_bytes": 5}
    ]
    send_draft(world.suggestions, int(draft["id"]))
    request = ScheduledSendStore(str(world.path)).get(_queue(world)[0]["schedule_id"]).request()
    assert request.attachments == [{"attachment_id": quote}]


@pytest.mark.parametrize("broken", ["unknown", "inline", "file_gone", "too_large"])
def test_attachments_that_cannot_be_sent_are_sent_back(world, monkeypatch, broken):
    _mail(world, 1)
    if broken == "unknown":
        attachment = 999
    elif broken == "too_large":
        monkeypatch.setattr("src.services.mail_write.MAX_COMPOSE_ATTACH_BYTES", 3)
        attachment = _attachment(world, 1, "报价单.pdf", b"quote")
    else:
        attachment = _attachment(
            world, 1, "报价单.pdf", None if broken == "file_gone" else b"x", inline=broken == "inline"
        )
    dispatch_id, _ = _start(world, _item(world))
    with pytest.raises(MatterError) as excinfo:
        _report(world, dispatch_id, attachment_ids=[attachment])
    assert excinfo.value.code == "E_INVALID_ARG"
    assert _drafts(world) == []
    _report(world, dispatch_id)
    assert json.loads(_drafts(world)[0]["attachments_json"]) == []


def test_a_reply_needs_a_message_to_reply_to(world):
    item = world.suggestions.create_item(
        "MAT-0001", {"kind": "action", "title": "整理资料"}, expected_version=1,
        idempotency_key="i", source="desktop_ui",
    )["item"]
    dispatch_id, job = _start(world, int(item["id"]))
    with pytest.raises(MatterError) as excinfo:
        _report(world, dispatch_id)
    assert excinfo.value.code == "E_INVALID_ARG"
    assert "【回信】" not in assemble_item_spec(job, settings=_settings(world))["prompt"]["taskPrompt"]


def test_reply_needs_a_summary_and_excludes_a_question(world):
    _mail(world, 1)
    dispatch_id, _ = _start(world, _item(world))
    for payload in (
        {"reply_draft": {"body": BODY}},
        {"reply_draft": {"body": BODY}, "needs_input": {"question": "去吗？"}},
    ):
        with pytest.raises(MatterError):
            world.runs.report_item_dispatch("MAT-0001", dispatch_id, payload)
    assert _drafts(world) == []


def _settings(world):
    from types import SimpleNamespace

    return SimpleNamespace(sync_store_db_path=str(world.path))


def test_the_run_answers_the_newest_message_it_could_see(world, monkeypatch):
    """同一会话又来过一封：写的和回的都是最新那封，写的时候才到的不算。"""
    _mail(world, 1, thread="t-1")
    _mail(world, 2, thread="t-1", ago_ms=2 * HOUR_MS)
    _mail(world, 3, thread="t-1", ago_ms=HOUR_MS)
    dispatch_id, job = _start(world, _item(world))
    started = _query(world, "SELECT started_at FROM async_jobs WHERE job_id=?", job.job_id)[0]
    with sqlite3.connect(world.path) as conn:
        conn.execute("UPDATE email_metadata SET created_at=?", (started["started_at"] - 60,))
        conn.execute(
            "UPDATE email_metadata SET created_at=? WHERE internal_id=3",
            (started["started_at"] + 60,),
        )
    prompt = assemble_item_spec(job, settings=_settings(world))["prompt"]["taskPrompt"]
    assert "【回信】" in prompt and "internal_id=2" in prompt
    _report(world, dispatch_id)
    assert _drafts(world)[0]["source_ref"] == "email:2"


# ── 2. 发送和撤回 ───────────────────────────────────────────────────────────


def test_sending_queues_once_with_the_edited_text(world):
    _mail(world, 1)
    _, draft_id = _written(world)
    out = send_draft(world.suggestions, draft_id, body="改过的正文")
    assert out["state"] == "sending" and out["undo_ms"] == 10_000
    queued = _queue(world)
    assert len(queued) == 1
    request = ScheduledSendStore(str(world.path)).get(queued[0]["schedule_id"]).request()
    assert (request.internal_id, request.mode, request.body_text) == (1, "reply-all", "改过的正文")
    assert "amy@example.test" in request.to and request.quote_original
    with pytest.raises(MatterError) as excinfo:
        send_draft(world.suggestions, draft_id)
    assert _reason(excinfo) == "sending"
    assert len(_queue(world)) == 1


def test_undo_returns_the_draft_with_the_edited_text(world):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    send_draft(world.suggestions, draft_id, body="改过的正文")
    assert undo_send(world.suggestions, draft_id)["state"] == "ready"
    assert _queue(world)[0]["status"] == "cancelled"
    assert _drafts(world)[0]["body"] == "改过的正文" and _status(world, item_id) == "open"
    assert send_draft(world.suggestions, draft_id)["state"] == "sending"


def test_undo_is_refused_once_it_left(world):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    send_draft(world.suggestions, draft_id)
    _set_queue(world, "sending")
    with pytest.raises(MatterError) as excinfo:
        undo_send(world.suggestions, draft_id)
    assert _reason(excinfo) == "sending"
    _set_queue(world, "sent")
    with pytest.raises(MatterError) as excinfo:
        undo_send(world.suggestions, draft_id)
    assert _reason(excinfo) == "sent" and _status(world, item_id) == "done"


def _close(world, item_id):
    version = _query(world, "SELECT version FROM matter WHERE public_id='MAT-0001'")[0]["version"]
    world.suggestions.update_item(
        "MAT-0001", item_id, {"status": "done"}, expected_version=version,
        idempotency_key="close", source="desktop_ui",
    )


def _reply(world, _item_id):
    _mail(world, 50, thread="t-1", ago_ms=HOUR_MS, mailbox="发件箱", sender=ME)


def _follow_up(world, _item_id):
    _mail(world, 51, thread="t-1", ago_ms=HOUR_MS)


@pytest.mark.parametrize(
    ("happen", "reason", "state"),
    [
        (_close, "closed", "dropped"),
        (_reply, "replied", "dropped"),
        (_follow_up, "newer_message", "stale"),
    ],
)
def test_an_outdated_reply_is_not_sent(world, happen, reason, state):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    happen(world, item_id)
    with pytest.raises(MatterError) as excinfo:
        send_draft(world.suggestions, draft_id)
    assert _reason(excinfo) == reason
    assert _queue(world) == [] and _drafts(world)[0]["state"] == state
    with pytest.raises(MatterError) as excinfo:
        send_draft(world.suggestions, draft_id)
    assert _reason(excinfo) == "gone"


def test_the_background_pass_ends_the_same_ones(world):
    _mail(world, 1)
    _written(world)
    assert end_outdated_drafts(world.suggestions) == 0
    _follow_up(world, None)
    assert end_outdated_drafts(world.suggestions) == 1
    assert _drafts(world)[0]["state"] == "stale"


def test_dropping_keeps_the_task(world):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    for _ in range(2):
        assert drop_draft(world.suggestions, draft_id)["state"] == "dropped"
    assert _status(world, item_id) == "open"
    with pytest.raises(MatterError) as excinfo:
        send_draft(world.suggestions, draft_id)
    assert _reason(excinfo) == "gone"


def test_a_written_reply_is_not_followed_by_a_question_about_closing(world):
    _mail(world, 1)
    _mail(world, 2)
    _, draft_id = _written(world)
    drop_draft(world.suggestions, draft_id)
    other = _item(world, ref="2")
    dispatch_id, _ = _start(world, other, key="plain")
    world.runs.report_item_dispatch("MAT-0001", dispatch_id, {"summary": "查过了，不用回。"})
    with sqlite3.connect(world.path) as conn:
        conn.row_factory = sqlite3.Row
        assert [c["item_id"] for c in closure_candidates(conn)] == [other]


# ── 3. 收尾 ─────────────────────────────────────────────────────────────────


def test_a_sent_reply_finishes_the_task_and_can_be_undone(world):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    send_draft(world.suggestions, draft_id)
    assert settle_draft(world.suggestions, draft_id)["state"] == "sending"
    assert _status(world, item_id) == "open"
    _set_queue(world, "sent")
    assert settle_draft(world.suggestions, draft_id)["state"] == "sent"
    assert _status(world, item_id) == "done"
    event = _query(
        world,
        "SELECT id, source, actor_kind, json_extract(payload_json,'$.reason') AS reason "
        "FROM matter_event WHERE kind='item_updated' ORDER BY id DESC LIMIT 1",
    )[0]
    assert (event["source"], event["actor_kind"], event["reason"]) == (
        "assistant_auto", "system", "replied_email",
    )


def test_a_failed_send_comes_back_with_the_error(world):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    send_draft(world.suggestions, draft_id)
    _set_queue(world, "failed", "E_SMTP")
    out = settle_draft(world.suggestions, draft_id)
    assert (out["state"], out["error_code"], out["error_message"]) == ("ready", "E_SMTP", "虚构错误")
    assert _status(world, item_id) == "open"


def test_an_uncertain_result_does_not_offer_to_send_again(world):
    _mail(world, 1)
    item_id, draft_id = _written(world)
    send_draft(world.suggestions, draft_id)
    _set_queue(world, "failed", "E_SEND_RESULT_UNKNOWN")
    out = settle_draft(world.suggestions, draft_id)
    assert (out["state"], out["error_code"]) == ("dropped", "E_SEND_RESULT_UNKNOWN")
    assert _status(world, item_id) == "open"


def test_a_failure_while_queueing_leaves_nothing_behind(world, monkeypatch):
    from src.services.errors import ServiceInvalidArgError
    from src.services.mail_write import MailWriteService

    _mail(world, 1)
    _, draft_id = _written(world)

    def boom(*_args, **_kwargs):
        raise ServiceInvalidArgError("fictional")

    monkeypatch.setattr(MailWriteService, "schedule_send", boom)
    with pytest.raises(MatterError):
        send_draft(world.suggestions, draft_id)
    assert _drafts(world)[0]["state"] == "ready" and _queue(world) == []


# ── 4. Teams ────────────────────────────────────────────────────────────────


@pytest.fixture
def channel_thread(world, teams):  # noqa: F811
    _say(world, teams, CHANNEL, 200, ago_ms=3 * HOUR_MS, mention=True)
    return teams


def test_teams_replies_go_to_the_original_thread(world, channel_thread):
    item_id, draft_id = _written(world, source_kind="teams", ref=f"{ACCOUNT}|{CHANNEL}|200")
    draft = _drafts(world)[0]
    assert (draft["channel"], draft["source_ref"]) == ("teams", f"msg:{CHANNEL}/200")
    assert (draft["to_json"], draft["subject"]) == ("[]", None)
    send_draft(world.suggestions, draft_id)
    outbound = TeamsOutboundStore(str(world.tmp / "teams_store.db"))
    queued = outbound.get_outbound(_drafts(world)[0]["send_ref"])
    assert (queued["status"], queued["conversation_id"]) == ("queued", CHANNEL)
    assert str(queued["reply_root_id"]) == "200" and queued["body_markdown"] == BODY
    assert undo_send(world.suggestions, draft_id)["state"] == "ready"

    send_draft(world.suggestions, draft_id)
    with sqlite3.connect(world.tmp / "teams_store.db") as conn:
        conn.execute("UPDATE teams_outbound SET status='sent' WHERE status='queued'")
    assert settle_draft(world.suggestions, draft_id)["state"] == "sent"
    assert _status(world, item_id) == "done"


def test_the_run_is_told_which_teams_message_to_answer(world, channel_thread):
    item_id = _item(world, source_kind="teams", ref=f"{ACCOUNT}|{CHANNEL}|200")
    _, job = _start(world, item_id)
    prompt = assemble_item_spec(job, settings=_settings(world))["prompt"]["taskPrompt"]
    assert f"conversation_id={CHANNEL} message_id=200" in prompt


def test_attachments_are_only_offered_for_email_replies(world, channel_thread):
    _mail(world, 1)
    item_id = _item(world, source_kind="teams", ref=f"{ACCOUNT}|{CHANNEL}|200")
    dispatch_id, job = _start(world, item_id, key="reply_draft:teams:1")
    assert "attachment_ids" not in assemble_item_spec(job, settings=_settings(world))["prompt"]["taskPrompt"]
    with pytest.raises(MatterError) as excinfo:
        _report(world, dispatch_id, attachment_ids=[_attachment(world, 1, "报价单.pdf")])
    assert excinfo.value.code == "E_INVALID_ARG" and _drafts(world) == []


def test_teams_switched_off_leaves_the_draft_ready(world, channel_thread):
    _, draft_id = _written(world, source_kind="teams", ref=f"{ACCOUNT}|{CHANNEL}|200")
    channel_thread.set_sync_state("teams.sync_paused", "true")
    with pytest.raises(MatterError) as excinfo:
        send_draft(world.suggestions, draft_id)
    assert excinfo.value.code == "E_DISABLED"
    draft = _drafts(world)[0]
    assert (draft["state"], draft["error_code"]) == ("ready", "E_DISABLED")


def test_what_counts_as_a_newer_teams_message(world, teams):  # noqa: F811
    _say(world, teams, DM, 100, ago_ms=3 * HOUR_MS)
    _say(world, teams, GROUP, 100, ago_ms=3 * HOUR_MS, mention=True)
    _say(world, teams, CHANNEL, 100, ago_ms=3 * HOUR_MS, mention=True)
    for conv in (DM, GROUP, CHANNEL):
        assert teams.newest_inbound_after(conv, 100) is None
    _say(world, teams, DM, 110, ago_ms=2 * HOUR_MS)
    _say(world, teams, DM, 120, ago_ms=HOUR_MS, me=True)
    _say(world, teams, GROUP, 110, ago_ms=2 * HOUR_MS)
    _say(world, teams, CHANNEL, 110, ago_ms=2 * HOUR_MS, mention=True)
    assert teams.newest_inbound_after(DM, 100) == 110
    assert teams.newest_inbound_after(DM, 100, before_ms=1) is None
    assert teams.newest_inbound_after(GROUP, 100) == 110
    assert teams.newest_inbound_after(CHANNEL, 100) is None
    _say(world, teams, CHANNEL, 120, ago_ms=HOUR_MS, root=100)
    assert teams.newest_inbound_after(CHANNEL, 100) == 120


# ── 5. 日志 ─────────────────────────────────────────────────────────────────


def test_logs_carry_no_text_or_addresses(world):
    lines: list[str] = []
    sink = logger.add(lines.append, level="DEBUG")
    try:
        _mail(world, 1)
        _, draft_id = _written(world)
        send_draft(world.suggestions, draft_id)
        _set_queue(world, "sent")
        settle_draft(world.suggestions, draft_id)
    finally:
        logger.remove(sink)
    text = "".join(lines)
    assert BODY not in text and "amy@example.test" not in text and "请确认报价" not in text


# ── 6. 任务上的建议编号 ─────────────────────────────────────────────────────


def test_only_tasks_the_assistant_added_carry_the_suggestion_to_undo(world):
    from src.matters.service import Actor

    _mail(world, 1)
    _mail(world, 2)
    added = _item(world)
    created = world.suggestions.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind="email", dedupe_key="triage:2", title="回复 2",
        matter_public_id="MAT-0001", confidence=0.9,
    )
    started = world.suggestions.start_suggestion(
        int(created["suggestion"]["id"]), owner="me", actor=Actor(kind="user")
    )["item"]

    def undo_ids():
        return {
            i["id"]: i["undo_suggestion_id"] for i in world.suggestions.list_items("MAT-0001")
        }

    assert undo_ids()[started["id"]] is None
    world.suggestions.undo_suggestion(undo_ids()[added], actor=Actor(kind="user"))
    assert added not in undo_ids()
