"""每天回看一次还没回的旧消息（契约 6.8）：近 7 天的待回邮件和待回 Teams 会话。

本模块只读：邮件直接用今日页「待回邮件」的判据，Teams 用
`TeamsRepository.list_unanswered_intakes`，写入交给 `queue_backlog_intakes`。
不调模型；排进队列的信号由主动循环分批分诊。
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Union

from src.matters.intake import queue_backlog_intakes
from src.skills.context import is_teams_runtime_enabled_for_sync_db
from src.today.aggregate import REPLY_WINDOW_DAYS, build_reply_section

DbPath = Union[str, Path]

#: 一天最多排进去几条，两个来源合计。要小于分诊的每日建议上限，差额留给当天的新消息。
LOOKBACK_DAILY_LIMIT = 20
_WINDOW_MS = REPLY_WINDOW_DAYS * 24 * 60 * 60 * 1000


def _unanswered_emails(db_path: DbPath, now_ms: int) -> list[tuple[int, int]]:
    """每个会话最新一封待回的 ``(internal_id, 收到时刻)``。"""
    # 缺省条数取的是等得最久的那些；这里要新的在前，所以取全部，由写入函数按上限截。
    items = build_reply_section(
        str(db_path), now=datetime.fromtimestamp(now_ms / 1000, tz=timezone.utc), limit=1_000_000
    )
    return [
        (
            int(item["link"]["internalId"]),
            int(datetime.fromisoformat(item["atIso"]).timestamp() * 1000),
        )
        for item in items
    ]


def _unanswered_teams(db_path: DbPath, now_ms: int) -> list[dict[str, Any]]:
    enabled, teams_db_path = is_teams_runtime_enabled_for_sync_db(str(db_path))
    if not enabled or not teams_db_path:
        return []
    from src.teams.repository import TeamsRepository

    repo = TeamsRepository(teams_db_path, sync_store_db_path=str(db_path))
    return repo.list_unanswered_intakes(since_ms=now_ms - _WINDOW_MS, until_ms=now_ms)


def run_lookback(db_path: DbPath, now_ms: int) -> dict[str, int]:
    """做一次回看，返回 ``{"inserted", "requeued"}``。任一来源读失败就抛，什么都不写。"""
    emails = _unanswered_emails(db_path, now_ms)
    teams = _unanswered_teams(db_path, now_ms)
    return queue_backlog_intakes(
        db_path, emails=emails, teams=teams, now_ms=now_ms, limit=LOOKBACK_DAILY_LIMIT
    )
