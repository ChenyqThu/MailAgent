"""助手主动层的设置（契约 8.1、8.2；任务预算两项见阶段 3 契约 3.7；放行窗口见阶段 4 契约 3.5；
在场、补课门槛、全局快捷键见阶段 5 契约 3.5）。

存在 ``sync_store.db`` 的 ``sync_state['assistant.proactive.v1']``，写法照
``src/notify/prefs.py``：不建表、不加环境变量，每次读一次连接，改设置不用重启。
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Union
from zoneinfo import ZoneInfo

PROACTIVE_SETTINGS_STATE_KEY = "assistant.proactive.v1"
#: 在场记录的键；关掉在场感知时随设置保存一并删除，见 ``save_proactive_settings``。
PRESENCE_STATE_KEY = "assistant.presence.v1"

CHECK_IN_INTERVAL_VALUES = (60, 90, 120, 150, 180, 240)
CATCH_UP_AFTER_VALUES = (15, 30, 60, 120, 240)

DEFAULT_PROACTIVE_SETTINGS: Dict[str, Any] = {
    "paused": False,
    "triage_model": "claude-sonnet-5-5",
    "daily_budget_usd": 20.0,
    "daily_notification_limit": 6,
    "timezone": None,
    "work_days": [1, 2, 3, 4, 5],
    "work_start": "09:00",
    "work_end": "18:00",
    "quiet_enabled": True,
    "quiet_start": "22:00",
    "quiet_end": "08:00",
    "brief_time": "08:30",
    "check_in_interval_min": 150,
    # 阶段 3：行动项运行的每任务上限和任务每日总额，和上面的主动预算分开算。
    "task_budget_usd": 3.0,
    "task_daily_budget_usd": 30.0,
    # 阶段 4：被规则放行的邮件在队列里等多少秒，窗口内能撤回。「全部暂停」不影响规则。
    "rule_send_window_seconds": 60,
    # 阶段 5：关掉在场感知后主进程不算不报，后端视为「不知道」；离开多少分钟回来才给补课。
    "presence_enabled": True,
    "catch_up_after_min": 30,
    "global_shortcuts_enabled": True,
    # 能撤回的事（存回信草稿、任务结果写进自己的行动项、归档和标记邮件）做不做先问。
    # 发送、改期、执行命令这类撤不回的事，两档都照样要批准。
    "autonomy": "proactive",
    # 单独设过放手程度的智能体：编号 → 档位。不在里面的跟随上面的总设置。
    "agent_autonomy": {},
}

AUTONOMY_CAREFUL = "careful"
AUTONOMY_PROACTIVE = "proactive"
AUTONOMY_VALUES = (AUTONOMY_CAREFUL, AUTONOMY_PROACTIVE)
_AGENT_AUTONOMY_MAX_ENTRIES = 200
_AGENT_ID_MAX_CHARS = 128

_BOOL_KEYS = ("paused", "quiet_enabled", "presence_enabled", "global_shortcuts_enabled")
_HHMM_KEYS = ("work_start", "work_end", "quiet_start", "quiet_end", "brief_time")
#: 金额类设置的取值范围（美元），步长都是 0.5。
_USD_RANGES = {
    "daily_budget_usd": (0.5, 500),
    "task_budget_usd": (0.5, 100),
    "task_daily_budget_usd": (1, 500),
}

# 中转会把档位写进型号（如 claude-opus-5[1m]，见 modelCatalog/lookup.ts），只挡空白、控制字符和非 ASCII。
_MODEL_RE = re.compile(r"[\x21-\x7e]{1,128}")
_HHMM_RE = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")


def _is_int(v: Any) -> bool:
    return type(v) is int


def _is_number(v: Any) -> bool:
    return (type(v) is int or type(v) is float) and math.isfinite(v)


def _valid_timezone(v: Any) -> bool:
    if not isinstance(v, str) or not v:
        return False
    try:
        ZoneInfo(v)
    except Exception:  # noqa: BLE001 — ZoneInfoNotFoundError/ValueError/KeyError 都算非法
        return False
    return True


def _clean_work_days(v: Any) -> Optional[list]:
    if not isinstance(v, list):
        return None
    if not all(_is_int(d) and 1 <= d <= 7 for d in v):
        return None
    return sorted(set(v))


def _valid_agent_id(v: Any) -> bool:
    return isinstance(v, str) and 0 < len(v.strip()) and len(v) <= _AGENT_ID_MAX_CHARS


def sanitize_proactive_settings(
    raw: Optional[Mapping[str, Any]],
    base: Optional[Mapping[str, Any]] = None,
    *,
    strict: bool = False,
) -> Dict[str, Any]:
    """把部分设置校验后合并到 ``base``（缺省为默认值）上。

    ``strict`` 为真时遇到未知键或非法值抛 ``ValueError``，消息以键名开头；
    否则丢弃非法值、保留 ``base`` 里的值（读库时用，坏数据不让 worker 停摆）。
    """
    out: Dict[str, Any] = {k: _copy(v) for k, v in DEFAULT_PROACTIVE_SETTINGS.items()}
    if base:
        for k in DEFAULT_PROACTIVE_SETTINGS:
            if k in base:
                out[k] = _copy(base[k])
    if not raw or not isinstance(raw, Mapping):
        return out

    unknown = [k for k in raw if k not in DEFAULT_PROACTIVE_SETTINGS]
    if strict and unknown:
        raise ValueError(f"{unknown[0]}: unknown proactive setting key")

    prior = dict(out)

    def take(key: str, ok: bool, value: Any, rule: str) -> None:
        if ok:
            out[key] = value
        elif strict:
            raise ValueError(f"{key}: {rule}")

    for k in _BOOL_KEYS:
        if k in raw:
            take(k, isinstance(raw[k], bool), raw[k], "must be a boolean")

    if "triage_model" in raw:
        v = raw["triage_model"]
        take(
            "triage_model",
            isinstance(v, str) and bool(_MODEL_RE.fullmatch(v)),
            v,
            "must be 1-128 visible ASCII chars (0x21-0x7E)",
        )

    for k, (low, high) in _USD_RANGES.items():
        if k in raw:
            v = raw[k]
            ok = _is_number(v) and low <= v <= high and float(v * 2).is_integer()
            take(k, ok, float(v) if ok else v, f"must be {low:g}-{high:g} in steps of 0.5")

    if "daily_notification_limit" in raw:
        v = raw["daily_notification_limit"]
        take(
            "daily_notification_limit",
            _is_int(v) and 0 <= v <= 20,
            v,
            "must be an integer 0-20",
        )

    if "timezone" in raw:
        v = raw["timezone"]
        if v is None or v == "":
            out["timezone"] = None
        else:
            take("timezone", _valid_timezone(v), v, "must be empty or a valid IANA timezone")

    if "work_days" in raw:
        days = _clean_work_days(raw["work_days"])
        take("work_days", days is not None, days, "must be a list of ISO weekdays 1-7")

    for k in _HHMM_KEYS:
        if k in raw:
            v = raw[k]
            take(k, isinstance(v, str) and bool(_HHMM_RE.fullmatch(v)), v, "must be HH:MM (00:00-23:59)")

    if "check_in_interval_min" in raw:
        v = raw["check_in_interval_min"]
        take(
            "check_in_interval_min",
            _is_int(v) and v in CHECK_IN_INTERVAL_VALUES,
            v,
            f"must be one of {CHECK_IN_INTERVAL_VALUES}",
        )

    if "rule_send_window_seconds" in raw:
        v = raw["rule_send_window_seconds"]
        take(
            "rule_send_window_seconds",
            _is_int(v) and 30 <= v <= 300 and v % 10 == 0,
            v,
            "must be an integer 30-300 in steps of 10",
        )

    if "catch_up_after_min" in raw:
        v = raw["catch_up_after_min"]
        take(
            "catch_up_after_min",
            _is_int(v) and v in CATCH_UP_AFTER_VALUES,
            v,
            f"must be one of {CATCH_UP_AFTER_VALUES}",
        )

    if "autonomy" in raw:
        v = raw["autonomy"]
        take(
            "autonomy",
            isinstance(v, str) and v in AUTONOMY_VALUES,
            v,
            f"must be one of {AUTONOMY_VALUES}",
        )

    if "agent_autonomy" in raw:
        v = raw["agent_autonomy"]
        if strict:
            take(
                "agent_autonomy",
                isinstance(v, dict)
                and len(v) <= _AGENT_AUTONOMY_MAX_ENTRIES
                and all(_valid_agent_id(k) and val in AUTONOMY_VALUES for k, val in v.items()),
                v,
                f"must map up to {_AGENT_AUTONOMY_MAX_ENTRIES} agent ids to {AUTONOMY_VALUES}",
            )
        elif isinstance(v, dict):
            # 档位读不懂的记成谨慎而不是丢掉：丢掉后下次保存任意一项，这个智能体就退回总设置了。
            out["agent_autonomy"] = {
                k: val if val in AUTONOMY_VALUES else AUTONOMY_CAREFUL
                for k, val in v.items()
                if _valid_agent_id(k)
            }

    # 跨键约束按合并后的结果判：只改一端也可能和库里的另一端冲突。
    # 非严格模式下整对回到合并前的值，避免留下半对改动。
    if out["work_end"] <= out["work_start"]:
        if strict:
            raise ValueError("work_end: must be later than work_start")
        out["work_start"], out["work_end"] = prior["work_start"], prior["work_end"]
    if out["quiet_start"] == out["quiet_end"]:
        if strict:
            raise ValueError("quiet_start: must differ from quiet_end")
        out["quiet_start"], out["quiet_end"] = prior["quiet_start"], prior["quiet_end"]

    return out


def _copy(v: Any) -> Any:
    if isinstance(v, list):
        return list(v)
    return dict(v) if isinstance(v, dict) else v


def _read_stored(db_path: Union[str, Path]) -> Dict[str, Any]:
    """库里存的那份原始设置；没存过返回空字典。库读不了或内容损坏时抛错，由调用方决定退到哪。"""
    conn = sqlite3.connect(str(db_path), timeout=5.0)
    try:
        row = conn.execute(
            "SELECT value FROM sync_state WHERE key = ?",
            (PROACTIVE_SETTINGS_STATE_KEY,),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return {}
    parsed = json.loads(row[0])
    if not isinstance(parsed, dict):
        raise ValueError("stored proactive settings is not an object")
    return parsed


def load_proactive_settings(db_path: Union[str, Path]) -> Dict[str, Any]:
    """从 ``sync_state`` 读设置；读失败、键缺失、值损坏一律回缺省，不抛。"""
    defaults = sanitize_proactive_settings(None)
    if not db_path:
        return defaults
    try:
        return sanitize_proactive_settings(_read_stored(db_path), strict=False)
    except (sqlite3.Error, ValueError, TypeError):
        return defaults


def load_autonomy(db_path: Union[str, Path], agent_id: Optional[str] = None) -> str:
    """放宽权限前读的自主档位。没设过是 ``proactive``；读不到或值不认识一律 ``careful``。

    给了 ``agent_id`` 且它单独设过就用单独的，否则用总设置。

    不用 ``load_proactive_settings`` 的值：它读失败时回缺省，而缺省就是放宽的那一档。
    """
    if not db_path:
        return AUTONOMY_CAREFUL
    try:
        stored = _read_stored(db_path)
        value = stored.get("autonomy", DEFAULT_PROACTIVE_SETTINGS["autonomy"])
        if agent_id is not None:
            overrides = stored.get("agent_autonomy", {})
            if not isinstance(overrides, dict):
                return AUTONOMY_CAREFUL
            value = overrides.get(agent_id, value)
    except (sqlite3.Error, ValueError, TypeError):
        return AUTONOMY_CAREFUL
    return AUTONOMY_PROACTIVE if value == AUTONOMY_PROACTIVE else AUTONOMY_CAREFUL


def save_proactive_settings(
    db_path: Union[str, Path],
    patch: Mapping[str, Any],
) -> Dict[str, Any]:
    """严格校验补丁，合并到当前设置后写回；返回合并后的全量。"""
    current = load_proactive_settings(db_path)
    merged = sanitize_proactive_settings(patch, base=current, strict=True)
    payload = json.dumps(merged, ensure_ascii=False)
    now = time.time()
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    try:
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sync_state (
                key TEXT PRIMARY KEY,
                value TEXT,
                updated_at REAL
            )
            """
        )
        conn.execute(
            """
            INSERT INTO sync_state (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            """,
            (PROACTIVE_SETTINGS_STATE_KEY, payload, now),
        )
        if not merged["presence_enabled"]:
            # 关着的时候没有在场信息，不能留下重新打开时被当成空档起点的记录。
            conn.execute("DELETE FROM sync_state WHERE key = ?", (PRESENCE_STATE_KEY,))
        conn.commit()
    finally:
        conn.close()
    return merged
