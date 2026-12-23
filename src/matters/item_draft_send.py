"""回信的发送、撤回、作废，以及发送之后的收尾。

🔴 只有用户在界面上按下才会走到 `send_draft`：模型工具、MCP、后台循环都没有入口。发送走的是
写信窗口和 Teams 输入框同一套延迟队列，这里不自己发。

先把草稿从 `ready` 占成 `sending`，占到的那一次才排队，所以连点两次、两个窗口同时点只发一次。
邮件的占用和排队在同一个事务里；Teams 是另一个库，先占再排，排不上就退回。

真正发出后任务标完成，写法和理由与 `proactive/auto_done.py` 一致。没发成的退回 `ready`，带上
原因；结果不确定的不退回，免得再按一次就发了两遍。
"""

from __future__ import annotations

import sqlite3
import time
from typing import TYPE_CHECKING, Any, Mapping

from loguru import logger

from src.events.publisher import safe_publish

from .item_draft import attachment_refs, check_body, end_drafts, get_draft
from .models import MatterItemDraftChannel, MatterItemDraftState
from .reply_source import newer_inbound, replied_since, split_message_ref, teams_repository
from .resource_identity import MatterError
from .service_common import Actor

if TYPE_CHECKING:
    from .service import MatterService

#: 撤回窗口，和写信窗口、Teams 输入框一样。
SEND_UNDO_SECONDS = 10
#: 占到之后这么久还没有队列编号，就是排队途中进程没了。
STRANDED_AFTER_MS = 60 * 1000

#: 标完成时写进事件的理由，界面按它显示原因。
REPLIED_REASONS = {
    MatterItemDraftChannel.EMAIL.value: "replied_email",
    MatterItemDraftChannel.TEAMS.value: "replied_teams",
}

RESULT_UNKNOWN = "E_SEND_RESULT_UNKNOWN"

_READY = MatterItemDraftState.READY.value
_SENDING = MatterItemDraftState.SENDING.value

_REFUSALS = {
    "closed": "the item is already closed",
    "replied": "you already replied in this conversation",
    "newer_message": "a newer message arrived in this conversation",
    "sending": "this reply is already being sent",
    "sent": "this reply has already been sent",
    "gone": "this reply is no longer waiting to be sent",
}


def _refuse(reason: str) -> MatterError:
    return MatterError("E_INVALID_STATE", _REFUSALS[reason], data={"reason": reason})


def _publish() -> None:
    safe_publish("assistant.changed", data={"scope": "suggestions"})


def _require(conn: sqlite3.Connection, draft_id: int) -> dict[str, Any]:
    draft = get_draft(conn, draft_id)
    if draft is None:
        raise MatterError("E_NOT_FOUND", f"reply draft {draft_id} not found")
    return draft


def _outdated(conn: sqlite3.Connection, db_path: Any, draft: Mapping[str, Any]) -> str | None:
    """这份回信还能不能用：任务关了、用户自己回过了、对方又来了新消息，取第一个。"""
    if not draft["item_open"]:
        return "closed"
    if replied_since(conn, db_path, draft["source_ref"]):
        return "replied"
    if newer_inbound(conn, db_path, draft["source_ref"]):
        return "newer_message"
    return None


def _end_outdated(conn: sqlite3.Connection, draft_id: int, reason: str, now: int) -> int:
    stale = reason == "newer_message"
    return end_drafts(
        conn,
        "id=?",
        (draft_id,),
        MatterItemDraftState.STALE if stale else MatterItemDraftState.DROPPED,
        now,
    )


def _view(draft: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "id": int(draft["id"]),
        "state": draft["state"],
        "error_code": draft["error_code"],
        "error_message": draft["error_message"],
    }


def _read(service: MatterService, draft_id: int) -> dict[str, Any]:
    with service.repository.connect() as conn:
        return _require(conn, draft_id)


# ── 发送 ──────────────────────────────────────────────────────────────────────


def _claim(conn: sqlite3.Connection, draft_id: int, body: str, now: int) -> bool:
    return (
        conn.execute(
            "UPDATE matter_item_draft SET state=?, body=?, sending_at=?, updated_at=?, "
            "send_ref=NULL, error_code=NULL, error_message=NULL WHERE id=? AND state=?",
            (_SENDING, body, now, now, draft_id, _READY),
        ).rowcount
        == 1
    )


def _release(
    service: MatterService, draft_id: int, code: str | None = None, message: str | None = None
) -> None:
    now = service.clock_ms()
    with service._transaction() as conn:
        conn.execute(
            "UPDATE matter_item_draft SET state=?, send_ref=NULL, sending_at=NULL, "
            "error_code=?, error_message=?, updated_at=? WHERE id=? AND state=?",
            (_READY, code, message, now, draft_id, _SENDING),
        )


def _mail_service(db_path: Any) -> Any:
    from src.config import config
    from src.services.context import ServiceContext
    from src.services.mail_write import MailWriteService

    ctx = ServiceContext(config.model_copy(update={"sync_store_db_path": str(db_path)}))
    # 建这两个会写库，要赶在下面拿写锁之前。
    ctx.sync_store, ctx.email_repo  # noqa: B018
    return MailWriteService(ctx)


def _queue_email(svc: Any, conn: sqlite3.Connection, draft: Mapping[str, Any], body: str) -> str:
    from src.services.guards import Actor as HttpActor
    from src.services.mail_write import ComposeRequest

    scheduled = svc.schedule_send(
        ComposeRequest(
            internal_id=int(draft["source_ref"].removeprefix("email:")),
            mode="reply-all",
            to=",".join(draft["to"]),
            cc=",".join(draft["cc"]) or None,
            subject=draft["subject"],
            body_text=body,
            quote_original=True,
            attachments=attachment_refs(draft["attachments"]),
        ),
        actor=HttpActor(kind="http", authenticated=True, label="cf-access"),
        delay_seconds=SEND_UNDO_SECONDS,
        conn=conn,
    )
    return str(scheduled.schedule_id)


def _queue_teams(db_path: Any, draft: Mapping[str, Any], body: str) -> str:
    from src.teams.outbound import TeamsOutboundStore

    repo = teams_repository(db_path)
    if repo is None:
        raise MatterError("E_DISABLED", "Teams is not enabled")
    if str(repo.get_sync_state("teams.sync_paused") or "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }:
        raise MatterError("E_DISABLED", "Teams sync is paused")
    conversation_id, message_id = split_message_ref(draft["source_ref"])
    conversation = repo.get_conversation(conversation_id)
    message = repo.get_message(conversation_id, message_id)
    if conversation is None or message is None:
        raise MatterError("E_NOT_FOUND", "the original Teams message is no longer available")
    # 频道按线程回，单聊和群聊直接发在会话里。
    root = (
        message.get("thread_root_id") or message_id
        if conversation.get("chat_type") == "channel"
        else None
    )
    queued = TeamsOutboundStore(_teams_db(db_path)).enqueue_manual_send(
        str(conversation["account_id"]),
        str(conversation["conversation_id"]),
        body,
        reply_root_id=root,
        delay_seconds=SEND_UNDO_SECONDS,
        runtime_enabled=True,
    )
    return str(queued["outbound_id"])


def _set_ref(conn: sqlite3.Connection, draft_id: int, ref: str) -> None:
    conn.execute("UPDATE matter_item_draft SET send_ref=? WHERE id=?", (ref, draft_id))


def send_draft(service: MatterService, draft_id: int, *, body: str | None = None) -> dict[str, Any]:
    """用户按了发送。`body` 是当场改过的正文，不带就发写好的那份。

    不能发时抛 `E_INVALID_STATE`，`data.reason` 见 `_REFUSALS`；因为过时而不能发的，草稿同时了结。
    """
    from src.services.errors import ServiceError
    from src.teams.outbound import TeamsOutboundError

    db_path = service.repository.db_path
    text = check_body(body) if body is not None else None
    draft = _read(service, draft_id)
    is_email = draft["channel"] == MatterItemDraftChannel.EMAIL.value
    svc = _mail_service(db_path) if is_email else None
    now = service.clock_ms()
    refusal: str | None = None
    try:
        with service._transaction() as conn:
            draft = _require(conn, draft_id)
            if draft["state"] != _READY:
                refusal = draft["state"] if draft["state"] in ("sending", "sent") else "gone"
            else:
                refusal = _outdated(conn, db_path, draft)
                if refusal is not None:
                    _end_outdated(conn, draft_id, refusal, now)
            if refusal is None:
                text = text or str(draft["body"])
                if not _claim(conn, draft_id, text, now):
                    raise _refuse("sending")
                if is_email:
                    _set_ref(conn, draft_id, _queue_email(svc, conn, draft, text))
        if refusal is not None:
            _publish()
            raise _refuse(refusal)
        if not is_email:
            try:
                ref = _queue_teams(db_path, draft, str(text))
            except (MatterError, TeamsOutboundError) as exc:
                _release(service, draft_id, exc.code, exc.message)
                raise
            with service._transaction() as conn:
                _set_ref(conn, draft_id, ref)
    except ServiceError as exc:
        logger.warning(f"[item-draft] queue failed draft={draft_id} code={exc.code}")
        raise MatterError(exc.code, exc.message) from exc
    except TeamsOutboundError as exc:
        logger.warning(f"[item-draft] queue failed draft={draft_id} code={exc.code}")
        # Teams 那边的错误码不在接口的状态码表里，归到最接近的两种。
        code = "E_RATE_LIMITED" if exc.http_status == 429 else "E_INVALID_ARG"
        raise MatterError(code, exc.message) from exc
    logger.info(f"[item-draft] queued draft={draft_id} channel={draft['channel']}")
    _publish()
    return {**_view(_read(service, draft_id)), "undo_ms": SEND_UNDO_SECONDS * 1000}


def undo_send(service: MatterService, draft_id: int) -> dict[str, Any]:
    """窗口内撤回，草稿回到等发送（改过的正文留着）。已经在发或发出的抛 `E_INVALID_STATE`。"""
    from src.services.errors import ServiceError
    from src.services.scheduled_send import ScheduledSendStore
    from src.teams.outbound import TeamsOutboundError, TeamsOutboundStore

    draft = _read(service, draft_id)
    if draft["state"] == _SENDING:
        db_path = service.repository.db_path
        try:
            if draft["send_ref"] is None:
                raise _refuse("sending")
            if draft["channel"] == MatterItemDraftChannel.EMAIL.value:
                ScheduledSendStore(str(db_path)).cancel(draft["send_ref"], now=time.time())
            else:
                TeamsOutboundStore(_teams_db(db_path)).cancel_outbound(draft["send_ref"])
        except (ServiceError, TeamsOutboundError) as exc:
            settle_draft(service, draft_id)
            state = _read(service, draft_id)["state"]
            if state != _READY:
                raise _refuse("sent" if state != _SENDING else "sending") from exc
        else:
            _release(service, draft_id)
            logger.info(f"[item-draft] undone draft={draft_id}")
        _publish()
    elif draft["state"] != _READY:
        raise _refuse("sent" if draft["state"] == MatterItemDraftState.SENT.value else "gone")
    return _view(_read(service, draft_id))


def drop_draft(service: MatterService, draft_id: int) -> dict[str, Any]:
    """用户不用这份，任务不动。已经作废的再点一次照样成功。"""
    now = service.clock_ms()
    with service._transaction() as conn:
        draft = _require(conn, draft_id)
        if draft["state"] in (_SENDING, MatterItemDraftState.SENT.value):
            raise _refuse(draft["state"])
        end_drafts(conn, "id=?", (draft_id,), MatterItemDraftState.DROPPED, now)
    _publish()
    return _view(_read(service, draft_id))


# ── 发送之后的收尾 ────────────────────────────────────────────────────────────


def _teams_db(db_path: Any) -> str:
    from src.teams.db import resolve_teams_db_path

    return str(resolve_teams_db_path(str(db_path)))


def _queue_result(db_path: Any, draft: Mapping[str, Any]) -> tuple[str, str | None, str | None]:
    """队列里那一行现在怎样：`waiting`、`sent`、`canceled`、`failed`、`unknown`。"""
    ref = draft["send_ref"]
    if draft["channel"] == MatterItemDraftChannel.EMAIL.value:
        from src.services.scheduled_send import ScheduledSendStore

        item = ScheduledSendStore(str(db_path)).get(ref) if ref else None
        row = vars(item) if item is not None else None
    else:
        from src.teams.outbound import TeamsOutboundStore

        row = TeamsOutboundStore(_teams_db(db_path)).get_outbound(ref) if ref else None
    if row is None:
        return "unknown", RESULT_UNKNOWN, None
    status = row["status"]
    code, message = row.get("error_code"), row.get("error_message")
    if status in ("sent", "failed"):
        return ("unknown" if code == RESULT_UNKNOWN else status), code, message
    if status in ("cancelled", "discarded"):
        return "canceled", None, None
    return "waiting", None, None


def settle_draft(service: MatterService, draft_id: int) -> dict[str, Any]:
    """把发送结果记到草稿和任务上，返回草稿现在的样子。还没有结果时什么都不改。"""
    draft = _read(service, draft_id)
    if draft["state"] != _SENDING:
        return _view(draft)
    now = service.clock_ms()
    if draft["send_ref"] is None and now - int(draft["sending_at"]) < STRANDED_AFTER_MS:
        return _view(draft)
    outcome, code, message = _queue_result(service.repository.db_path, draft)
    if outcome == "waiting":
        return _view(draft)
    if outcome in ("canceled", "failed"):
        _release(service, draft_id, code, message)
    else:
        sent = outcome == "sent"
        state = MatterItemDraftState.SENT if sent else MatterItemDraftState.DROPPED
        with service._transaction() as conn:
            conn.execute(
                "UPDATE matter_item_draft SET state=?, error_code=?, ended_at=?, updated_at=? "
                "WHERE id=? AND state=?",
                (state.value, code, now, now, draft_id, _SENDING),
            )
        if sent:
            _finish_item(service, draft, now)
    logger.info(f"[item-draft] settled draft={draft_id} outcome={outcome} code={code}")
    _publish()
    return _view(_read(service, draft_id))


def _finish_item(service: MatterService, draft: Mapping[str, Any], now: int) -> None:
    item_id = int(draft["item_id"])
    with service.repository.connect() as conn:
        current = get_draft(conn, int(draft["id"]))
        # 自动完成过、又被用户撤销过的任务，这个键已经用掉了，同一个键不会再生效。
        used = conn.execute(
            "SELECT 1 FROM matter_event WHERE dedupe_key=?", (f"item_replied:{item_id}",)
        ).fetchone()
    if current is None or not current["item_open"]:
        return
    key = f"item_replied:{item_id}" + (f":{draft['id']}" if used else "")
    try:
        service.update_item(
            str(current["matter_public_id"]),
            item_id,
            {"status": "done", "completed_at": now},
            expected_version=int(current["matter_version"]),
            idempotency_key=key,
            source="assistant_auto",
            actor=Actor(kind="system"),
            reason=REPLIED_REASONS[str(draft["channel"])],
        )
    except MatterError as exc:
        logger.warning(f"[item-draft] finish item={item_id} failed code={exc.code}")


def settle_sending(service: MatterService) -> int:
    """收尾所有在发的，返回份数。界面不在线时靠它。"""
    with service.repository.connect() as conn:
        ids = [
            int(row[0])
            for row in conn.execute(
                "SELECT id FROM matter_item_draft WHERE state=? ORDER BY id", (_SENDING,)
            )
        ]
    return sum(settle_draft(service, draft_id)["state"] != _SENDING for draft_id in ids)


def end_outdated_drafts(service: MatterService) -> int:
    """了结已经用不上的回信，返回份数。"""
    now = service.clock_ms()
    ended = 0
    with service._transaction() as conn:
        ids = [
            int(row[0])
            for row in conn.execute(
                "SELECT id FROM matter_item_draft WHERE state=? ORDER BY id", (_READY,)
            )
        ]
        for draft_id in ids:
            reason = _outdated(conn, service.repository.db_path, _require(conn, draft_id))
            if reason is not None:
                ended += _end_outdated(conn, draft_id, reason, now)
                logger.info(f"[item-draft] ended draft={draft_id} reason={reason}")
    if ended:
        _publish()
    return ended
