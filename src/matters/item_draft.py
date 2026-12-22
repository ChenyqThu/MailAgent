"""助手写好、等用户按发送的回信（`matter_item_draft`）。

模型交正文和要带的邮件附件编号（`matter_item_report` 的 `reply_draft`）：回哪一条、发给谁、主题
是什么都在这里按原消息推算，正文里点名要加的人不生效。附件只能是邮件里已有的。

🔴 这里不发信。发送、撤回在 `item_draft_send.py`，只有用户在界面上按下才会走到。
🔴 正文、收件人、原消息都是信件内容，不进日志，也不进错误说明和事件。
"""

from __future__ import annotations

import json
import re
import sqlite3
from typing import TYPE_CHECKING, Any, Mapping, Sequence

from .models import (
    MATTER_ITEM_DRAFT_BODY_MAX_CHARS,
    MatterItemDraftChannel,
    MatterItemDraftState,
)
from .reply_source import ReplySource, item_reply_ref, newest_reply_source
from .resource_identity import MatterError

if TYPE_CHECKING:
    from .service import MatterService

#: 专为写回信开的派发用这个幂等键前缀。
REPLY_DRAFT_KEY_PREFIX = "reply_draft:"

# 只认几种不会出现在正常回信里的写法，宁可漏过：用户发之前会看全文。
_PLACEHOLDER_RES = (
    # [请填写日期]、【待补充】、{{your name}}；圆括号里只认「待填」「待补」，那里常有正常的说明。
    re.compile(
        r"[\[【［{｛]\s*(?:请?填写|待[填补]|此处|insert\b|your\b|fill\b|placeholder)|[（(]\s*待[填补]",
        re.I,
    ),
    # [日期]、[Name]。后面跟着 ( 的是链接；全角的【时间】是常见的小标题，不算。
    re.compile(
        r"\[(?:日期|时间|金额|数量|姓名|名字|公司|地址|链接|电话|date|time|amount|name|company)\](?!\()",
        re.I,
    ),
    re.compile(r"(?<![A-Za-z0-9])X{2,}(?![A-Za-z0-9])"),
    re.compile(r"[^\s_][ \t]*_{3,}|_{3,}[ \t]*[^\s_]"),
    re.compile(r"^[ \t]*(?:[-*][ \t]*)?(?:待确认|待补充|待填|TODO|TBD)[ \t]*[:：]", re.M | re.I),
)
_HEADER_RE = re.compile(r"\s*(?:主题|收件人|抄送|发件人|subject|to|cc)\s*[:：]", re.I)


def check_body(raw: Any) -> str:
    """用户改过的正文只看空不空、长不长。"""
    body = str(raw or "").strip()
    if not body:
        raise MatterError("E_INVALID_ARG", "reply body cannot be empty")
    if len(body) > MATTER_ITEM_DRAFT_BODY_MAX_CHARS:
        raise MatterError(
            "E_INVALID_ARG",
            f"reply body is {len(body)} characters, over the "
            f"{MATTER_ITEM_DRAFT_BODY_MAX_CHARS} limit",
        )
    return body


def _check_written_body(raw: Any) -> str:
    """模型写的正文再查两样：留着没填的空，和只该由服务端定的信头。"""
    body = check_body(raw)
    if any(pattern.search(body) for pattern in _PLACEHOLDER_RES):
        raise MatterError(
            "E_INVALID_ARG",
            "reply_draft.body still has a placeholder or an unfinished blank",
            hint="Rewrite it so it can be sent as is; if only the owner knows the missing fact, "
            "use needs_input instead.",
        )
    if _HEADER_RE.match(body):
        raise MatterError(
            "E_INVALID_ARG",
            "reply_draft.body must be the message text only, without subject or recipient lines",
        )
    return body


def _run_started_ms(conn: sqlite3.Connection, job_id: Any, now: int) -> int:
    row = conn.execute("SELECT started_at FROM async_jobs WHERE job_id=?", (job_id,)).fetchone()
    return int(row[0] * 1000) if row is not None and row[0] else now


def run_reply_source(
    service: MatterService, conn: sqlite3.Connection, item: Mapping[str, Any], job_id: Any
) -> ReplySource | None:
    """这一轮运行要回的那一条：它开始时会话里最新的来信。来源不是邮件或 Teams 消息时为空。

    给模型的说明和交付时各算一次，结果一样，所以存下来的就是模型看见的那一条。
    """
    ref = item_reply_ref(conn, item)
    if ref is None:
        return None
    before = _run_started_ms(conn, job_id, service.clock_ms())
    return newest_reply_source(conn, service.repository.db_path, ref, before_ms=before)


def _attachments(repo: Any, ids: Sequence[int]) -> list[dict[str, Any]]:
    """附件编号 → 卡片要显示的文件名和大小。读不到文件、总大小超限由 `compose_plan` 查。"""
    out = []
    for attachment_id in dict.fromkeys(ids):
        record = repo.get_attachment_record(attachment_id)
        if record is None:
            raise MatterError(
                "E_INVALID_ARG",
                f"reply_draft.attachment_ids: {attachment_id} is not an email attachment",
                hint="Use the ids returned by email_get or email_thread_attachments.",
            )
        if record.is_inline:
            raise MatterError(
                "E_INVALID_ARG",
                f"reply_draft.attachment_ids: {attachment_id} is an image inside a mail body, "
                "not a file that can be attached",
            )
        out.append(
            {
                "attachment_id": record.id,
                "filename": record.filename,
                "size_bytes": record.size_bytes,
            }
        )
    return out


def attachment_refs(attachments: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """存下来的附件 → `ComposeRequest.attachments`。"""
    return [{"attachment_id": int(entry["attachment_id"])} for entry in attachments]


def _email_parts(
    db_path: Any, internal_id: int, body: str, attachment_ids: Sequence[int]
) -> dict[str, Any]:
    """收件人、抄送和主题：和 `email_draft_reply` 不带 `to` 时同一套推算（回复全部），加上附件。"""
    from src.config import config
    from src.services.context import ServiceContext
    from src.services.errors import ServiceError, ServiceInvalidArgError
    from src.services.mail_write import ComposeRequest, MailWriteService

    ctx = ServiceContext(config.model_copy(update={"sync_store_db_path": str(db_path)}))
    attachments = _attachments(ctx.email_repo, attachment_ids)
    try:
        plan = MailWriteService(ctx).compose_plan(
            ComposeRequest(
                internal_id=internal_id, body_text=body, attachments=attachment_refs(attachments)
            )
        )
    except ServiceInvalidArgError as exc:
        raise MatterError(exc.code, exc.message) from exc
    except ServiceError as exc:
        raise MatterError(exc.code, "the original email is no longer available") from exc
    if not plan["to"] and not plan["cc"]:
        raise MatterError("E_INVALID_STATE", "the original email has nobody to reply to")
    return {
        "to": plan["to"],
        "cc": plan["cc"],
        "subject": plan["subject"],
        "attachments": attachments,
    }


def prepare_draft(
    service: MatterService, dispatch: Mapping[str, Any], reply_draft: Any
) -> dict[str, Any]:
    """校验模型交的正文和附件，补齐其余各列。只读，调用方在自己的事务里用 `save_draft` 落库。"""
    given = reply_draft if isinstance(reply_draft, Mapping) else {}
    body = _check_written_body(given.get("body"))
    attachment_ids = given.get("attachment_ids") or []
    with service.repository.connect() as conn:
        item = service.repository.get_item(
            conn, int(dispatch["matter_id"]), int(dispatch["item_id"])
        )
        source = run_reply_source(service, conn, item or {}, dispatch.get("async_job_id"))
        if source is None:
            raise MatterError(
                "E_INVALID_ARG",
                "reply_draft is only accepted for an item that came from an email or a "
                "Teams message that still exists",
                hint="Report the result with summary/changes only.",
            )
    parts: dict[str, Any] = {"to": [], "cc": [], "subject": None, "attachments": []}
    if source.channel == MatterItemDraftChannel.EMAIL.value:
        internal_id = int(source.ref.removeprefix("email:"))
        parts = _email_parts(service.repository.db_path, internal_id, body, attachment_ids)
    elif attachment_ids:
        raise MatterError(
            "E_INVALID_ARG", "reply_draft.attachment_ids is only supported for email replies"
        )
    return {
        "matter_id": int(dispatch["matter_id"]),
        "item_id": int(dispatch["item_id"]),
        "dispatch_id": int(dispatch["id"]),
        "channel": source.channel,
        "source_ref": source.ref,
        "source_sender": source.sender,
        "source_excerpt": source.excerpt,
        "conversation_name": source.conversation_name,
        "to_json": json.dumps(parts["to"], ensure_ascii=False),
        "cc_json": json.dumps(parts["cc"], ensure_ascii=False),
        "subject": parts["subject"],
        "body": body,
        "attachments_json": json.dumps(parts["attachments"], ensure_ascii=False),
    }


def save_draft(conn: sqlite3.Connection, values: Mapping[str, Any], now: int) -> int:
    """落一份等发送的回信。还没发的上一份由它换下，正在发的不能换。"""
    item_id = int(values["item_id"])
    if conn.execute(
        "SELECT 1 FROM matter_item_draft WHERE item_id=? AND state=?",
        (item_id, MatterItemDraftState.SENDING.value),
    ).fetchone():
        raise MatterError("E_INVALID_STATE", f"a reply for item {item_id} is being sent")
    end_drafts(conn, "item_id=?", (item_id,), MatterItemDraftState.STALE, now)
    row = {
        **values,
        "state": MatterItemDraftState.READY.value,
        "created_at": now,
        "updated_at": now,
    }
    return int(
        conn.execute(
            f"INSERT INTO matter_item_draft ({', '.join(row)}) "
            f"VALUES ({', '.join('?' for _ in row)})",
            tuple(row.values()),
        ).lastrowid
    )


def end_drafts(
    conn: sqlite3.Connection,
    where: str,
    params: tuple[Any, ...],
    state: MatterItemDraftState,
    now: int,
) -> int:
    """把还没发的（`ready`）改成 `dropped` 或 `stale`，返回份数。正在发的不动：用户已经按了。"""
    return conn.execute(
        "UPDATE matter_item_draft SET state=?, ended_at=?, updated_at=? "
        f"WHERE state=? AND {where}",
        (state.value, now, now, MatterItemDraftState.READY.value, *params),
    ).rowcount


def get_draft(conn: sqlite3.Connection, draft_id: int) -> dict[str, Any] | None:
    """带上所属事项和任务的状态，发送前核对用。"""
    row = conn.execute(
        """
        SELECT r.*, m.public_id AS matter_public_id, m.version AS matter_version,
               i.title AS item_title,
               (i.deleted_at IS NULL AND COALESCE(i.status, 'open') NOT IN ('done', 'canceled')
                AND m.deleted_at IS NULL AND m.archived_at IS NULL
                AND m.status NOT IN ('done', 'canceled')) AS item_open
        FROM matter_item_draft r
        JOIN matter m ON m.id = r.matter_id
        JOIN matter_item i ON i.id = r.item_id
        WHERE r.id = ?
        """,
        (draft_id,),
    ).fetchone()
    if row is None:
        return None
    out = dict(row)
    out["to"] = json.loads(out.pop("to_json"))
    out["cc"] = json.loads(out.pop("cc_json"))
    out["attachments"] = json.loads(out.pop("attachments_json"))
    return out
