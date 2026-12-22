"""收集箱：没有归属的任务先放在这里。

它就是一行 `builtin='inbox'` 的事项，所以派发、步骤、计划、审批、费用都和普通事项里的任务
一样。但它不算「一个事项」：清单、统计、需关注、跟进、搜索都不列它，它自己的属性也不能改。
任务一级的地方（需要我、在做、到期提醒）照常包含它的任务。

标题固定存 `Inbox`，界面按 `builtin` 显示本地化的名字。
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any, Mapping

from .events import MATTER_CREATED
from .models import MatterBuiltin, MatterStatus, format_public_id
from .resource_identity import MatterError
from .service_common import Actor

if TYPE_CHECKING:
    from .service import MatterService

INBOX_TITLE = "Inbox"
#: 后端直接写成中文的通知标题里用的名字，界面上的名字由前端按 `builtin` 出。
INBOX_NOTICE_TITLE = "收集箱"


def is_inbox(matter: Mapping[str, Any]) -> bool:
    return matter.get("builtin") == MatterBuiltin.INBOX.value


def notice_title(matter: Mapping[str, Any]) -> str:
    return INBOX_NOTICE_TITLE if is_inbox(matter) else str(matter["title"])


def refuse_inbox(matter: Mapping[str, Any], action: str) -> None:
    """事项一级的改动对收集箱一律不成立。"""
    if is_inbox(matter):
        raise MatterError(
            "E_INVALID_STATE",
            f"the inbox cannot be {action}",
            hint="The inbox only holds tasks. Move the task to a matter first.",
        )


def ensure_inbox(
    service: MatterService,
    conn: sqlite3.Connection,
    *,
    source: str,
    actor: Actor = Actor(),
) -> dict[str, Any]:
    """在调用方的写事务里取收集箱，没有就建。写事务是 `BEGIN IMMEDIATE`，并发下只会建一行。"""
    existing = service.repository.get_inbox(conn)
    if existing:
        return existing
    now = service.clock_ms()
    public_id = format_public_id(service.repository.allocate_sequence(conn, now))
    matter_id = service.repository.insert_matter(
        conn,
        {
            "public_id": public_id,
            "title": INBOX_TITLE,
            "builtin": MatterBuiltin.INBOX.value,
            "status": MatterStatus.ACTIVE.value,
            "source": source,
            "agent_enabled": 0,
            "last_activity_at": now,
            "created_at": now,
            "updated_at": now,
        },
    )
    service._append_event(
        conn,
        matter_id=matter_id,
        kind=MATTER_CREATED,
        actor=actor,
        source=source,
        dedupe_key=service._dedupe(f"builtin:{MatterBuiltin.INBOX.value}"),
        reason=None,
        payload={"public_id": public_id},
        happened_at=now,
    )
    matter = service.repository.get_matter_by_id(conn, matter_id)
    assert matter is not None
    return matter
