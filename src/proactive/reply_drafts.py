"""主动档替用户先写好回信：任务回一句就能办完，助手开一轮把回信写出来，等用户按发送。

每个 tick 三件事，前两件暂停和谨慎档时也做：
1. 收尾已经交给发送队列的（发出了标完成，没发成退回）；
2. 了结用不上的：用户自己回过了、任务或事项关了，作废；对方又来了新消息，标过时；
3. 挑要写的任务派发，过时的重写一次。归属不变，仍是用户的任务。

🔴 这里只写不发，发送只有用户在界面上按下那一条路（`src/matters/item_draft_send.py`）。
日志只写编号和代码。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Mapping
from typing import Any

from loguru import logger

from src.matters.item_draft import REPLY_DRAFT_KEY_PREFIX
from src.matters.item_draft_send import end_outdated_drafts, settle_sending
from src.matters.reply_source import replied_since
from src.matters.service import Actor, MatterError
from src.matters.suggestions import MatterSuggestionService
from src.proactive.auto_start import auto_start_since, committed_today_usd
from src.proactive.clock import local_day, settings_zone
from src.proactive.deliver import day_bounds_ms

#: 一个本地日最多写几份，含重写和重试；和自动派发的上限分开计。
REPLY_DRAFT_DAILY_LIMIT = 20
#: 没写成的隔这么久再试一次，只试一次。
RETRY_AFTER_MS = 15 * 60 * 1000

# 只看主动档开始之后进清单的，升级或切换档位不会把以前攒下的一次全写了。
_ITEMS_SQL = """
    SELECT i.id, m.public_id, r.external_key,
           (SELECT d.state FROM matter_item_draft d WHERE d.item_id = i.id
            ORDER BY d.id DESC LIMIT 1) AS draft_state
    FROM matter_item i
    JOIN matter m ON m.id = i.matter_id
    JOIN resource r ON r.id = i.source_resource_id
    WHERE i.owner_kind = 'user' AND i.kind = 'action' AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'open') NOT IN ('done', 'canceled')
      AND m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done', 'canceled')
      AND (r.external_key LIKE 'email:%' OR r.external_key LIKE 'msg:%')
      AND EXISTS (SELECT 1 FROM matter_suggestion s
                  WHERE s.started_item_id = i.id AND s.closes_on_reply = 1 AND s.resolved_at >= ?)
      AND NOT EXISTS (SELECT 1 FROM matter_item_dispatch d
                      WHERE d.item_id = i.id AND d.ended_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM matter_event e
                      WHERE e.dedupe_key = 'item_replied:' || i.id)
    ORDER BY i.id
"""


def _next_key(conn: sqlite3.Connection, item: sqlite3.Row, now_ms: int) -> str | None:
    """这个任务现在该开的那一轮的幂等键；不该开时为空。"""
    base = f"{REPLY_DRAFT_KEY_PREFIX}{item['id']}:"
    rounds = {
        row["idempotency_key"].removeprefix(base): row
        for row in conn.execute(
            "SELECT idempotency_key, state, ended_at FROM matter_item_dispatch "
            "WHERE item_id=? AND idempotency_key LIKE ?",
            (item["id"], f"{base}%"),
        )
    }
    if item["draft_state"] == "stale":
        return None if "rewrite" in rounds else f"{base}rewrite"
    if item["draft_state"] is not None:
        return None
    if not rounds:
        return f"{base}1"
    first = rounds.get("1")
    if (
        len(rounds) == 1
        and first is not None
        and first["state"] == "failed"
        and now_ms - int(first["ended_at"]) >= RETRY_AFTER_MS
    ):
        return f"{base}2"
    return None


def _due(service: MatterSuggestionService, since: int, now_ms: int) -> list[tuple[Any, int, str]]:
    db_path = service.repository.db_path
    with service.repository.connect() as conn:
        out = []
        for item in conn.execute(_ITEMS_SQL, (since,)).fetchall():
            key = _next_key(conn, item, now_ms)
            if key is not None and not replied_since(conn, db_path, item["external_key"]):
                out.append((item["public_id"], int(item["id"]), key))
        return out


def _written_today(
    service: MatterSuggestionService, settings: Mapping[str, Any], now_ms: int
) -> int:
    start, end = day_bounds_ms(local_day(now_ms, settings_zone(settings)), settings)
    with service.repository.connect() as conn:
        return int(
            conn.execute(
                "SELECT COUNT(*) FROM matter_item_dispatch WHERE idempotency_key LIKE ? "
                "AND dispatched_at >= ? AND dispatched_at < ?",
                (f"{REPLY_DRAFT_KEY_PREFIX}%", start, end),
            ).fetchone()[0]
        )


def _cancel_replied(service: MatterSuggestionService) -> None:
    """正在写的时候用户自己回过了：停下这一轮，任务由自动完成接着处理。"""
    db_path = service.repository.db_path
    with service.repository.connect() as conn:
        rows = conn.execute(
            "SELECT d.id, m.public_id, r.external_key FROM matter_item_dispatch d "
            "JOIN matter_item i ON i.id = d.item_id JOIN matter m ON m.id = d.matter_id "
            "JOIN resource r ON r.id = i.source_resource_id "
            "WHERE d.ended_at IS NULL AND d.state <> 'proposed' AND d.idempotency_key LIKE ?",
            (f"{REPLY_DRAFT_KEY_PREFIX}%",),
        ).fetchall()
        replied = [row for row in rows if replied_since(conn, db_path, row["external_key"])]
    for row in replied:
        try:
            service.cancel_dispatch(
                str(row["public_id"]),
                int(row["id"]),
                idempotency_key=f"reply_draft_replied:{row['id']}",
                source="assistant_auto",
                actor=Actor(kind="system"),
                reason="replied_by_user",
            )
        except MatterError as exc:
            logger.warning(f"[proactive] reply-draft cancel failed dispatch={row['id']} code={exc.code}")


def tidy_reply_drafts(service: MatterSuggestionService) -> None:
    settle_sending(service)
    end_outdated_drafts(service)
    _cancel_replied(service)


def write_reply_drafts(
    service: MatterSuggestionService, settings: Mapping[str, Any], now_ms: int
) -> int:
    """给该写的任务各开一轮，返回开了几轮。谨慎档什么都不做。"""
    since = auto_start_since(service.repository.db_path, now_ms)
    if since is None:
        return 0
    started = 0
    for public_id, item_id, key in _due(service, since, now_ms):
        if _written_today(service, settings, now_ms) >= REPLY_DRAFT_DAILY_LIMIT:
            break
        if committed_today_usd(service, settings, now_ms) >= float(
            settings["task_daily_budget_usd"]
        ):
            break
        try:
            service.dispatch_item(
                public_id,
                item_id,
                idempotency_key=key,
                source="assistant_auto",
                actor=Actor(kind="system"),
                reason="reply_draft",
            )
        except MatterError as exc:
            logger.warning(f"[proactive] reply-draft failed item={item_id} code={exc.code}")
            continue
        started += 1
        logger.info(f"[proactive] reply-draft item={item_id} round={key.rsplit(':', 1)[1]}")
    return started
