"""在场状态、离开空档、补课和送达表（阶段 5 契约 3.1、3.4、3.7）。

在场只有主进程上报的两个枚举值（``at_desk``、``away``），后端另有「不知道」（``unknown``）：
超过 ``STALE_MS`` 没收到上报、或设置里关掉时都是它，此时送达和现在完全一样。

🔴 送达表只降级：离开时给主动通知加 ``center_only``（只进通知中心、不弹横幅），从不强制横幅。
🔴 补课只读读模型，不写 ``proactive_run``、不调模型、不补跑简报和日间查看。
记录存在 ``sync_state['assistant.presence.v1']``，不建表。
"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any, Literal, Mapping, Optional, Union

from src.decisions.read_model import build_decisions
from src.matters.repository import MatterRepository
from src.matters.service import MatterService
from src.proactive.settings import PRESENCE_STATE_KEY, load_proactive_settings

DbPath = Union[str, Path]
Urgency = Literal["now", "today"]
Presence = Literal["at_desk", "away", "unknown"]
Route = Literal["normal", "quiet"]

#: 超过这么久没收到上报就当「不知道」（正好等于时不算过期）。
STALE_MS = 180_000
REPORTED_STATES = ("at_desk", "away")
#: 读模型和派发列表一次最多取多少条。补课要数全部等待中的卡，不能只看第一页。
_READ_LIMIT = 10_000
_WORKING_STATES = ["queued", "running"]


def route_delivery(urgency: Urgency, presence: Presence) -> Route:
    """离开时降成只进通知中心；在桌前和不知道时照用户的类别档位（契约 3.7 的表）。
    两种紧急程度在本阶段走同一列，``urgency`` 留着是为了表的形状和调用方的语义。"""
    return "quiet" if presence == "away" else "normal"


# ── 记录的读写 ───────────────────────────────────────────────────────────────


def _is_ms(v: Any) -> bool:
    return type(v) is int and v >= 0


def parse_record(raw: Any) -> Optional[dict[str, Any]]:
    """格式不对一律当没有记录。"""
    if not isinstance(raw, dict):
        return None
    if raw.get("state") not in REPORTED_STATES:
        return None
    if not (_is_ms(raw.get("since_ms")) and _is_ms(raw.get("reported_at_ms"))):
        return None
    away = raw.get("away")
    if away is not None:
        if not (
            isinstance(away, dict)
            and _is_ms(away.get("from_ms"))
            and _is_ms(away.get("to_ms"))
            and isinstance(away.get("seen"), bool)
        ):
            return None
        away = {"from_ms": away["from_ms"], "to_ms": away["to_ms"], "seen": away["seen"]}
    return {
        "state": raw["state"],
        "since_ms": raw["since_ms"],
        "reported_at_ms": raw["reported_at_ms"],
        "away": away,
    }


def _read(conn: sqlite3.Connection) -> Optional[dict[str, Any]]:
    row = conn.execute(
        "SELECT value FROM sync_state WHERE key = ?", (PRESENCE_STATE_KEY,)
    ).fetchone()
    if row is None or not row[0]:
        return None
    try:
        return parse_record(json.loads(row[0]))
    except (ValueError, TypeError):
        return None


def load_record(db_path: DbPath) -> Optional[dict[str, Any]]:
    """读失败、键缺失、值损坏都返回 None，不抛。"""
    try:
        conn = sqlite3.connect(str(db_path), timeout=5.0)
        try:
            return _read(conn)
        finally:
            conn.close()
    except sqlite3.Error:
        return None


def _write(conn: sqlite3.Connection, record: Mapping[str, Any]) -> None:
    conn.execute(
        "INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        (PRESENCE_STATE_KEY, json.dumps(record), time.time()),
    )


def _update(db_path: DbPath, fn) -> tuple[Optional[dict[str, Any]], Optional[dict[str, Any]]]:
    """在一个写事务里读旧值、算新值、写回；``fn`` 返回 None 时不写。返回 (旧值, 新值)。"""
    conn = sqlite3.connect(str(db_path), timeout=30.0, isolation_level=None)
    try:
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute("BEGIN IMMEDIATE")
        try:
            prev = _read(conn)
            nxt = fn(prev)
            if nxt is not None:
                _write(conn, nxt)
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        return prev, nxt
    finally:
        conn.close()


def _clear(db_path: DbPath) -> None:
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    try:
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute("DELETE FROM sync_state WHERE key = ?", (PRESENCE_STATE_KEY,))
        conn.commit()
    finally:
        conn.close()


# ── 纯函数 ───────────────────────────────────────────────────────────────────


def apply_report(
    prev: Optional[Mapping[str, Any]], state: str, now_ms: int, catch_up_after_ms: int
) -> dict[str, Any]:
    """一次上报之后的记录（契约 3.4）。

    上次上报到这次超过 ``STALE_MS`` 时，中间这段当作离开：应用没开、主进程挂了、休眠都走这条，
    所以关着应用的一整晚在第一次上报时合并成一段离开、只出一行补课。
    """
    if prev is None:
        return {"state": state, "since_ms": now_ms, "reported_at_ms": now_ms, "away": None}
    prev_state, since = prev["state"], prev["since_ms"]
    if now_ms - prev["reported_at_ms"] > STALE_MS:
        if prev_state != "away":
            since = prev["reported_at_ms"]
        prev_state = "away"
    away = prev["away"]
    if state == prev_state:
        return {"state": state, "since_ms": since, "reported_at_ms": now_ms, "away": away}
    if prev_state == "away" and now_ms - since >= catch_up_after_ms:
        away = {"from_ms": since, "to_ms": now_ms, "seen": False}
    return {"state": state, "since_ms": now_ms, "reported_at_ms": now_ms, "away": away}


def presence_now(record: Optional[Mapping[str, Any]], now_ms: int, enabled: bool) -> Presence:
    if not enabled or record is None or now_ms - record["reported_at_ms"] > STALE_MS:
        return "unknown"
    return record["state"]


def catch_up(
    record: Optional[Mapping[str, Any]], waiting_items: list[Mapping[str, Any]]
) -> Optional[dict[str, int]]:
    """离开期间新进入等待、此刻仍在等的卡数；已看过、没有离开或数为 0 时为 None。"""
    away = record["away"] if record else None
    if away is None or away["seen"]:
        return None
    count = sum(1 for item in waiting_items if item["waiting_since_ms"] >= away["from_ms"])
    if count == 0:
        return None
    return {"from_ms": away["from_ms"], "to_ms": away["to_ms"], "new_count": count}


# ── 接口用的读写 ─────────────────────────────────────────────────────────────


def _waiting_decisions(
    sync_db_path: str, chat_db_path: str, custom_agents_enabled: bool, now_ms: int
) -> dict[str, Any]:
    # 某个来源读失败时读模型自己把它记成 failed、照样返回其余来源（读模型契约第 10 节）。
    return build_decisions(
        sync_db_path=sync_db_path,
        chat_db_path=chat_db_path,
        custom_agents_enabled=custom_agents_enabled,
        now_ms=now_ms,
        bucket="waiting",
        limit=_READ_LIMIT,
    )


def read_catch_up(
    sync_db_path: str,
    chat_db_path: str,
    custom_agents_enabled: bool,
    now_ms: int,
    record: Optional[Mapping[str, Any]],
) -> Optional[dict[str, int]]:
    """没有未看的离开时不读读模型。"""
    if record is None or record["away"] is None or record["away"]["seen"]:
        return None
    decisions = _waiting_decisions(sync_db_path, chat_db_path, custom_agents_enabled, now_ms)
    return catch_up(record, decisions["items"])


def build_ambient(
    *, sync_db_path: str, chat_db_path: str, custom_agents_enabled: bool, now_ms: int
) -> dict[str, Any]:
    """``GET /api/assistant/ambient`` 的 ``data``（契约 3.1）。只读。"""
    settings = load_proactive_settings(sync_db_path)
    record = load_record(sync_db_path)
    enabled = bool(settings["presence_enabled"])
    decisions = _waiting_decisions(sync_db_path, chat_db_path, custom_agents_enabled, now_ms)
    working = MatterService(MatterRepository(sync_db_path)).list_live_item_dispatches(
        states=_WORKING_STATES, limit=_READ_LIMIT
    )
    return {
        "needs_me": int(decisions["total"]),
        "working": len(working["items"]),
        "presence": presence_now(record, now_ms, enabled),
        "catch_up": catch_up(record, decisions["items"]) if enabled else None,
        "generated_at_ms": now_ms,
    }


def report_presence(db_path: DbPath, state: str, now_ms: int) -> tuple[Optional[dict[str, Any]], bool]:
    """记下一次上报，返回 (新记录, 是否写出了新的离开)。

    在场感知关着时不记录，并清掉已有记录（主进程关掉设置后可能还有一次在途上报晚到）；
    此时返回 (None, False)。
    """
    settings = load_proactive_settings(db_path)
    if not settings["presence_enabled"]:
        _clear(db_path)
        return None, False
    after_ms = int(settings["catch_up_after_min"]) * 60_000
    prev, nxt = _update(db_path, lambda prev: apply_report(prev, state, now_ms, after_ms))
    return nxt, nxt["away"] != (prev["away"] if prev else None)


def mark_catch_up_seen(db_path: DbPath) -> bool:
    """把离开标成已看，返回这次是否改了记录。没有离开时什么都不写。"""

    def seen(prev: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        if prev is None or prev["away"] is None or prev["away"]["seen"]:
            return None
        return {**prev, "away": {**prev["away"], "seen": True}}

    _, nxt = _update(db_path, seen)
    return nxt is not None


def presence_for_deliver(db_path: DbPath, settings: Mapping[str, Any], now_ms: int) -> Presence:
    """主动通知发出前的在场。读不到一律「不知道」，送达照现在的样子。"""
    return presence_now(load_record(db_path), now_ms, bool(settings["presence_enabled"]))
