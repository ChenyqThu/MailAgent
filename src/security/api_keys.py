"""Scoped Bearer API keys for headless external-agent access (Phase 1).

第三方 agent（OpenClaw / Claude Code / 其他 MCP client）无浏览器、拿不到 CF Access
OAuth cookie，需要一条 ``Authorization: Bearer <key>`` 通道。本模块是该通道的存储 +
策略真源：

  - **Scoped principal**：key 不是「全能密码」，绑定一组 scopes，默认只读
    (``READ_ONLY_SCOPES``)；写/执行 scope 必须显式授予。
  - **只存 hash**：DB 不存明文，明文只在 ``create_key`` 返回时显示一次。
  - **可撤销 / 轮换**：``revoke`` / ``rotate``，撤销立即 fail-closed。
  - **可审计**：``write_audit`` 记录 key / route / skill / tool / scope / 状态 / 耗时。

**存储位置铁律**：backend-owned SQLite（默认 ``<sync_store 同目录>/api_auth.db``，
可经 ``MAILAGENT_API_AUTH_DB_PATH`` 覆盖）。**绝不**写 ``ai_chat.db`` —— 其 schema
owner 是前端 ``chat_db.ts``（Phase 0 BASE-4 不变式）。表自带 ``CREATE TABLE IF NOT
EXISTS`` 幂等初始化，不参与 ``sync_store.db`` 的 ``DB_VERSION`` 体系，故无需同步前端
``EXPECTED_DB_VERSION``。
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Iterable, Iterator, Optional

# 明文 key 前缀（便于人/日志一眼识别 + grep 泄漏）。token 主体走 secrets.token_urlsafe。
KEY_PREFIX = "mak_"  # MailAgent (agent) Key

# ---------------------------------------------------------------------------
# Scope catalog —— 与 Skill manifest 的 tool.auth_scopes 对齐（src/skills）。
# write / execute / external-call scope **不**进 READ_ONLY 默认，必须显式授予。
#
# 🔴 **可发放 ⟺ 有消费者**（2026-07-28 审计；闸 = tests/skills/test_tooldef_contract.py）：
# 本集合与 builtin ToolDef 的 ``auth_scopes`` 并集必须**逐字相等**。悬空 scope（在册、零
# 消费者）不是无害的占位 —— ``mailagent api-key create --scopes <它>`` 立刻可发放并存进
# ``agent_api_keys``，而 ``verify()`` 读回时**不**校验 scope 值域，于是未来第一个消费它的
# ToolDef 一上线就**静默武装所有历史 key**，没有任何一次显式授权动作。
# ``calendar:write`` 曾经就是这样一个（2026-07-28 删，当时生产 ``api_auth.db`` 零 key 持有它）；
# 2026-10 与消费它的三个日历写工具在同一个提交里加回。以后新增 scope 同样：ToolDef 与本行同一
# 个提交，不为「先占个名字」单独加。
#
# 写 scope（``email:draft`` / ``email:organize`` / ``matters:write`` / ``calendar:write`` /
# ``email:write``）都**不**进任何既有预设，必须显式授予。
# ---------------------------------------------------------------------------
KNOWN_SCOPES: frozenset[str] = frozenset(
    {
        "email:read",
        "attachment:read",
        "report:read",
        "report:run",
        "calendar:read",
        "email:draft",
        "email:write",
        "email:organize",
        "calendar:write",
        "matters:write",
        "notion_agent:invoke",
        "contacts:read",
        "library:read",
        "matters:read",
        "agents:read",
        "agents:run",
        "teams:read",
        "teams:draft",
        "teams:write",
    }
)

# create_key 不传 scopes 时的默认 = 纯只读（最小权限）。
READ_ONLY_SCOPES: tuple[str, ...] = (
    "email:read",
    "attachment:read",
    "report:read",
    "calendar:read",
    "contacts:read",
    "library:read",
    "matters:read",
    "agents:read",
    "teams:read",
)

# 交接 key（全部只读 + 两个触发型执行能力：报告生成 / 手动跑一次自定义 agent）。
# CLI ``api-key create --preset handoff`` 用。**不含** email:draft / email:write /
# notion_agent:invoke（起草 / 发信 / notion-agent 默认不授外部 key）。
HANDOFF_SCOPES: tuple[str, ...] = READ_ONLY_SCOPES + (
    "report:run",
    "agents:run",
)

# 起草专用 key（issue #50）：能读 + 能建草稿，**不能发信**（无 email:write → email_send 在
# manifest / MCP 投影里都看不见，直调 403）。
DRAFTER_SCOPES: tuple[str, ...] = (
    "email:read",
    "attachment:read",
    "email:draft",
    "teams:draft",
)

# 完整写 key：发信 + 起草。``email:write`` **不隐含** ``email:draft``（has_scopes 是精确
# AND 判定，不做层级/OR），所以「能发信也该能起草」这件事在 preset 这一层显式兜住 —— 用
# ``--scopes email:write`` 手工授权则按字面来，不做隐式扩权。
WRITER_SCOPES: tuple[str, ...] = (
    "email:read",
    "attachment:read",
    "email:draft",
    "email:write",
    "teams:draft",
    "teams:write",
)

# 预设名 → scope 组（CLI ``api-key create --preset`` 与设置页「MCP 服务」共用这一份）。
KEY_PRESETS: dict[str, tuple[str, ...]] = {
    "readonly": READ_ONLY_SCOPES,
    "handoff": HANDOFF_SCOPES,
    "drafter": DRAFTER_SCOPES,  # 读 + 起草，**不能发信**（issue #50）
    "writer": WRITER_SCOPES,  # 发信 + 起草（write 预设显式带上 email:draft）
}


# 设置页「MCP 服务」的密钥权限 = 基础档（二选一）+ 额外写权限（多选）。
KEY_BASES: dict[str, tuple[str, ...]] = {
    "readonly": READ_ONLY_SCOPES,
    "handoff": HANDOFF_SCOPES,
}

# 额外写权限白名单。顺序固定（设置页按此顺序展示，``decompose_scopes`` 的 extra 也按此排序）。
EXTRA_WRITE_SCOPES: tuple[str, ...] = (
    "email:draft",
    "email:organize",
    "matters:write",
    "teams:draft",
    "calendar:write",
    "email:write",
    "teams:write",
)

# 触发型执行能力（非单纯 read，用于设置页细粒度勾选项分类）。
TRIGGER_RUN_SCOPES: tuple[str, ...] = (
    "report:run",
    "agents:run",
    "notion_agent:invoke",
)

ALL_WRITE_AND_RUN_SCOPES: tuple[str, ...] = EXTRA_WRITE_SCOPES + TRIGGER_RUN_SCOPES

_UNSET = object()


def compose_scopes(base: str, extra: Iterable[str]) -> tuple[str, ...]:
    """基础档 + 额外写权限 → scope 集合。base 不在两档里 / extra 有白名单外的值或重复 → ValueError。"""
    if base not in KEY_BASES:
        raise ValueError(f"base must be one of {' | '.join(KEY_BASES)}")
    extra_list = list(extra)
    unknown = [s for s in extra_list if s not in EXTRA_WRITE_SCOPES]
    if unknown:
        raise ValueError(f"extra scope(s) not allowed: {unknown}; allowed: {list(EXTRA_WRITE_SCOPES)}")
    if len(set(extra_list)) != len(extra_list):
        raise ValueError("extra contains duplicate scopes")
    return validate_scopes([*KEY_BASES[base], *extra_list])


def decompose_scopes(scopes: Iterable[str]) -> tuple[Optional[str], list[str], bool]:
    """scope 集合 → ``(base, extra, custom)``。

    base 取 ``KEY_BASES`` 里**最大的、是 scopes 子集的**那一档；剩余部分必须全在
    ``EXTRA_WRITE_SCOPES`` 里，否则视为自定义组合（CLI ``--scopes`` / drafter 等），返回
    ``(None, [], True)``。
    """
    have = set(scopes)
    for name in sorted(KEY_BASES, key=lambda n: len(KEY_BASES[n]), reverse=True):
        base_scopes = set(KEY_BASES[name])
        if base_scopes <= have:
            rest = have - base_scopes
            if rest <= set(EXTRA_WRITE_SCOPES):
                return name, [s for s in EXTRA_WRITE_SCOPES if s in rest], False
            return None, [], True
    return None, [], True


def preset_for_scopes(scopes: Iterable[str]) -> Optional[str]:
    """scope 集合与某个预设逐字相等 → 预设名，否则 None（手工 ``--scopes`` 建的 key）。"""
    wanted = set(scopes)
    for name, preset_scopes in KEY_PRESETS.items():
        if set(preset_scopes) == wanted:
            return name
    return None


_DDL = """
CREATE TABLE IF NOT EXISTS agent_api_keys (
    id                  TEXT PRIMARY KEY,
    label               TEXT NOT NULL,
    key_prefix          TEXT NOT NULL,
    key_hash            TEXT NOT NULL UNIQUE,
    scopes_json         TEXT NOT NULL,
    created_at          INTEGER NOT NULL,
    last_used_at        INTEGER,
    expires_at          INTEGER,
    revoked_at          INTEGER,
    disabled_tools_json TEXT NOT NULL DEFAULT '[]',
    write_rpm_limit     INTEGER
);

CREATE TABLE IF NOT EXISTS agent_api_key_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key_id      TEXT,
    route       TEXT NOT NULL,
    skill       TEXT,
    tool        TEXT,
    scopes_json TEXT,
    status      TEXT NOT NULL,
    error_code  TEXT,
    duration_ms INTEGER,
    created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_key_audit_key ON agent_api_key_audit(key_id, created_at DESC);
"""


def _now() -> int:
    return int(time.time())


def _hash_key(plaintext: str) -> str:
    """明文 key → sha256 hex。DB 只存这个，永不存明文。"""
    return hashlib.sha256(plaintext.encode("utf-8")).hexdigest()


def validate_scopes(scopes: Iterable[str]) -> tuple[str, ...]:
    """校验 scopes ⊆ KNOWN_SCOPES，去重排序返回；非法 scope → ValueError。"""
    cleaned = sorted({str(s).strip() for s in scopes if str(s).strip()})
    unknown = [s for s in cleaned if s not in KNOWN_SCOPES]
    if unknown:
        raise ValueError(
            f"unknown scope(s): {unknown}; valid scopes: {sorted(KNOWN_SCOPES)}"
        )
    return tuple(cleaned)


def normalize_disabled_tools(tools: Iterable[str]) -> tuple[str, ...]:
    """规范化 per-key 禁用工具名（剥离可选 ``mailagent_`` 前缀，去重排序）。"""
    out: set[str] = set()
    for raw in tools:
        if not isinstance(raw, str):
            raise ValueError("disabled_tools entries must be strings")
        name = raw.strip()
        if not name:
            continue
        if name.startswith("mailagent_"):
            name = name[len("mailagent_") :]
        if name:
            out.add(name)
    return tuple(sorted(out))


@dataclass(frozen=True)
class ApiKeyRecord:
    """agent_api_keys 行投影（**不含** key_hash —— 永不出库）。"""

    id: str
    label: str
    key_prefix: str
    scopes: tuple[str, ...]
    created_at: int
    last_used_at: Optional[int]
    expires_at: Optional[int]
    revoked_at: Optional[int]
    disabled_tools: tuple[str, ...] = ()
    write_rpm_limit: Optional[int] = None

    @property
    def is_active(self) -> bool:
        if self.revoked_at is not None:
            return False
        if self.expires_at is not None and self.expires_at <= _now():
            return False
        return True


def _row_to_record(row: sqlite3.Row) -> ApiKeyRecord:
    try:
        scopes = tuple(json.loads(row["scopes_json"]) or [])
    except (json.JSONDecodeError, TypeError):
        scopes = ()
    disabled_tools: tuple[str, ...] = ()
    row_keys = row.keys()
    if "disabled_tools_json" in row_keys and row["disabled_tools_json"]:
        try:
            raw_dt = json.loads(row["disabled_tools_json"])
            if isinstance(raw_dt, list):
                disabled_tools = normalize_disabled_tools(
                    [t for t in raw_dt if isinstance(t, str)]
                )
        except (json.JSONDecodeError, TypeError, ValueError):
            disabled_tools = ()
    raw_rpm = row["write_rpm_limit"] if "write_rpm_limit" in row_keys else None
    write_rpm_limit = int(raw_rpm) if isinstance(raw_rpm, int) and raw_rpm > 0 else None
    return ApiKeyRecord(
        id=row["id"],
        label=row["label"],
        key_prefix=row["key_prefix"],
        scopes=scopes,
        created_at=row["created_at"],
        last_used_at=row["last_used_at"],
        expires_at=row["expires_at"],
        revoked_at=row["revoked_at"],
        disabled_tools=disabled_tools,
        write_rpm_limit=write_rpm_limit,
    )


class ApiKeyStore:
    """SQLite-backed scoped API key store（per-call 短命连接，WAL 友好）。

    与 ``ReportStore`` 同款：只持 db_path，连接 per-op open/close，进程内共享单例零风险。
    """

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self._ensure_schema()

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        # parent dir 可能不存在（首次部署 / 裸 worktree）→ 建好再连。
        parent = os.path.dirname(os.path.abspath(self.db_path))
        if parent and not os.path.isdir(parent):
            os.makedirs(parent, exist_ok=True)
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def _ensure_schema(self) -> None:
        with self._connection() as conn:
            conn.executescript(_DDL)
            cols = {
                r["name"]
                for r in conn.execute("PRAGMA table_info(agent_api_keys)").fetchall()
            }
            if cols and "disabled_tools_json" not in cols:
                conn.execute(
                    "ALTER TABLE agent_api_keys ADD COLUMN disabled_tools_json TEXT NOT NULL DEFAULT '[]'"
                )
            if cols and "write_rpm_limit" not in cols:
                conn.execute(
                    "ALTER TABLE agent_api_keys ADD COLUMN write_rpm_limit INTEGER"
                )
            conn.commit()

    # -- create / verify ---------------------------------------------------
    def create_key(
        self,
        label: str,
        *,
        scopes: Optional[Iterable[str]] = None,
        expires_at: Optional[int] = None,
        disabled_tools: Optional[Iterable[str]] = None,
        write_rpm_limit: Optional[int] = None,
    ) -> tuple[ApiKeyRecord, str]:
        """新建一个 scoped key。返回 (record, plaintext)。明文仅此一次可见。

        scopes=None → READ_ONLY_SCOPES（最小权限默认）。非法 scope → ValueError。
        """
        label = (label or "").strip()
        if not label:
            raise ValueError("label is required")
        resolved_scopes = validate_scopes(
            scopes if scopes is not None else READ_ONLY_SCOPES
        )
        resolved_disabled = (
            normalize_disabled_tools(disabled_tools)
            if disabled_tools is not None
            else ()
        )
        if write_rpm_limit is not None and (
            isinstance(write_rpm_limit, bool)
            or not isinstance(write_rpm_limit, int)
            or write_rpm_limit <= 0
        ):
            raise ValueError("write_rpm_limit must be a positive integer or None")
        plaintext = KEY_PREFIX + secrets.token_urlsafe(32)
        key_id = uuid.uuid4().hex
        key_prefix = plaintext[: len(KEY_PREFIX) + 8]  # mak_ + 8 chars（非密，仅展示）
        now = _now()
        with self._connection() as conn:
            conn.execute(
                "INSERT INTO agent_api_keys "
                "(id, label, key_prefix, key_hash, scopes_json, created_at, "
                " last_used_at, expires_at, revoked_at, disabled_tools_json, write_rpm_limit) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    key_id,
                    label,
                    key_prefix,
                    _hash_key(plaintext),
                    json.dumps(list(resolved_scopes), ensure_ascii=False),
                    now,
                    None,
                    expires_at,
                    None,
                    json.dumps(list(resolved_disabled), ensure_ascii=False),
                    write_rpm_limit,
                ),
            )
            conn.commit()
        record = ApiKeyRecord(
            id=key_id,
            label=label,
            key_prefix=key_prefix,
            scopes=resolved_scopes,
            created_at=now,
            last_used_at=None,
            expires_at=expires_at,
            revoked_at=None,
            disabled_tools=resolved_disabled,
            write_rpm_limit=write_rpm_limit,
        )
        return record, plaintext

    def verify(self, plaintext: str) -> Optional[ApiKeyRecord]:
        """明文 key → active record，或 None（无此 key / 已撤销 / 已过期）。

        按 sha256(plaintext) 查 UNIQUE key_hash 列（哈希查找，明文不入比较）。
        撤销 / 过期一律返回 None → 调用方 fail-closed。
        """
        if not plaintext:
            return None
        with self._connection() as conn:
            row = conn.execute(
                "SELECT * FROM agent_api_keys WHERE key_hash = ?",
                (_hash_key(plaintext),),
            ).fetchone()
        if row is None:
            return None
        record = _row_to_record(row)
        return record if record.is_active else None

    # -- list / get / revoke / rotate -------------------------------------
    def list_keys(self, *, include_revoked: bool = True) -> list[ApiKeyRecord]:
        sql = "SELECT * FROM agent_api_keys"
        if not include_revoked:
            sql += " WHERE revoked_at IS NULL"
        sql += " ORDER BY created_at DESC"
        with self._connection() as conn:
            rows = conn.execute(sql).fetchall()
        return [_row_to_record(r) for r in rows]

    def get_key(self, key_id: str) -> Optional[ApiKeyRecord]:
        with self._connection() as conn:
            row = conn.execute(
                "SELECT * FROM agent_api_keys WHERE id = ?", (key_id,)
            ).fetchone()
        return _row_to_record(row) if row else None

    def revoke(self, key_id: str) -> bool:
        """撤销 key（幂等：已撤销再撤返回 False）。撤销后 verify 立即返回 None。"""
        with self._connection() as conn:
            cur = conn.execute(
                "UPDATE agent_api_keys SET revoked_at = ? "
                "WHERE id = ? AND revoked_at IS NULL",
                (_now(), key_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def rotate(self, key_id: str) -> Optional[str]:
        """轮换：同 id/label/scopes 换新明文（旧明文立即失效），清 last_used。

        返回新明文（仅此一次可见）；key 不存在 **或已撤销** → None（撤销是终态，rotate 不复活
        revoked key —— 要重新启用须显式 create 新 key，避免「rotate 复活」误操作）。
        """
        plaintext = KEY_PREFIX + secrets.token_urlsafe(32)
        key_prefix = plaintext[: len(KEY_PREFIX) + 8]
        with self._connection() as conn:
            cur = conn.execute(
                "UPDATE agent_api_keys SET key_hash = ?, key_prefix = ?, "
                "last_used_at = NULL WHERE id = ? AND revoked_at IS NULL",
                (_hash_key(plaintext), key_prefix, key_id),
            )
            conn.commit()
            if cur.rowcount == 0:
                return None
        return plaintext

    def update_key_policy(
        self,
        key_id: str,
        *,
        scopes: Optional[Iterable[str]] = None,
        disabled_tools: Optional[Iterable[str]] = None,
        write_rpm_limit: Any = _UNSET,
        expires_at: Any = _UNSET,
        route: Optional[str] = None,
    ) -> Optional[ApiKeyRecord]:
        """更新未撤销 key 的权限 / 工具禁用名单 / 写限流 / 过期时间（明文不变）。"""
        sets: list[str] = []
        params: list[Any] = []
        resolved_scopes: Optional[tuple[str, ...]] = None
        if scopes is not None:
            resolved_scopes = validate_scopes(scopes)
            sets.append("scopes_json = ?")
            params.append(json.dumps(list(resolved_scopes), ensure_ascii=False))
        if disabled_tools is not None:
            resolved_disabled = normalize_disabled_tools(disabled_tools)
            sets.append("disabled_tools_json = ?")
            params.append(json.dumps(list(resolved_disabled), ensure_ascii=False))
        if write_rpm_limit is not _UNSET:
            if write_rpm_limit is not None and (
                isinstance(write_rpm_limit, bool)
                or not isinstance(write_rpm_limit, int)
                or write_rpm_limit <= 0
            ):
                raise ValueError("write_rpm_limit must be a positive integer or None")
            sets.append("write_rpm_limit = ?")
            params.append(write_rpm_limit)
        if expires_at is not _UNSET:
            if expires_at is not None and (
                isinstance(expires_at, bool) or not isinstance(expires_at, int)
            ):
                raise ValueError("expires_at must be an integer epoch timestamp or None")
            sets.append("expires_at = ?")
            params.append(expires_at)
        if not sets:
            rec = self.get_key(key_id)
            return rec if rec is not None and rec.revoked_at is None else None
        params.append(key_id)
        with self._connection() as conn:
            cur = conn.execute(
                f"UPDATE agent_api_keys SET {', '.join(sets)} WHERE id = ? AND revoked_at IS NULL",
                params,
            )
            conn.commit()
            if cur.rowcount == 0:
                return None
        self.write_audit(
            route=route or f"/api/mcp-service/keys/{key_id}",
            status="ok",
            key_id=key_id,
            scopes=resolved_scopes,
        )
        return self.get_key(key_id)

    def update_scopes(
        self, key_id: str, scopes: Iterable[str], *, route: Optional[str] = None
    ) -> Optional[ApiKeyRecord]:
        """改一把未撤销 key 的权限（明文不变，下一次请求即按新权限鉴权）。写一行审计。

        key 不存在或已撤销 → None。非法 scope → ValueError。
        """
        return self.update_key_policy(
            key_id,
            scopes=scopes,
            route=route or f"/api/mcp-service/keys/{key_id}/scopes",
        )

    # -- usage + audit -----------------------------------------------------
    def record_use(self, key_id: str) -> None:
        with self._connection() as conn:
            conn.execute(
                "UPDATE agent_api_keys SET last_used_at = ? WHERE id = ?",
                (_now(), key_id),
            )
            conn.commit()

    def write_audit(
        self,
        *,
        route: str,
        status: str,
        key_id: Optional[str] = None,
        skill: Optional[str] = None,
        tool: Optional[str] = None,
        scopes: Optional[Iterable[str]] = None,
        error_code: Optional[str] = None,
        duration_ms: Optional[int] = None,
    ) -> None:
        scopes_json = (
            json.dumps(sorted(set(scopes)), ensure_ascii=False)
            if scopes is not None
            else None
        )
        with self._connection() as conn:
            conn.execute(
                "INSERT INTO agent_api_key_audit "
                "(key_id, route, skill, tool, scopes_json, status, error_code, "
                " duration_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    key_id,
                    route,
                    skill,
                    tool,
                    scopes_json,
                    status,
                    error_code,
                    duration_ms,
                    _now(),
                ),
            )
            conn.commit()

    def list_audit(self, *, key_id: Optional[str] = None, limit: int = 50) -> list[dict[str, Any]]:
        """读审计行（测试 / 运维诊断用）。"""
        sql = "SELECT * FROM agent_api_key_audit"
        params: list[Any] = []
        if key_id is not None:
            sql += " WHERE key_id = ?"
            params.append(key_id)
        sql += " ORDER BY id DESC LIMIT ?"
        params.append(limit)
        with self._connection() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


# ---------------------------------------------------------------------------
# 路径解析 + 进程内单例（lazy，镜像 deps.py 的 lazy-config 纪律）
# ---------------------------------------------------------------------------


def api_auth_db_for(sync_store_db_path: str) -> str:
    """从 sync_store.db 路径推 api_auth.db（同目录并列）。CLI 用（带 --db-path 覆盖时也对）。"""
    return os.path.join(os.path.dirname(os.path.abspath(sync_store_db_path)), "api_auth.db")


def resolve_api_auth_db_path(sync_store_db_path: Optional[str] = None) -> str:
    """api_auth.db 绝对路径 —— **serve-api 与 CLI 的统一解析真源**（必须一致，否则 CLI 建的 key
    serve-api 看不见）。

    优先级：env ``MAILAGENT_API_AUTH_DB_PATH``（serve-api / CLI 都认，最高优先 → 设了就一致）→
    显式 ``sync_store_db_path`` 同目录（CLI 传 cli_config 路径，尊重 --db-path/--config）→
    config.sync_store_db_path 同目录（serve-api 不传参时）→ config 构造失败回退
    ``<DATA_ROOT>/data/api_auth.db``。
    """
    override = os.environ.get("MAILAGENT_API_AUTH_DB_PATH")
    if override:
        return os.path.abspath(os.path.expanduser(override))
    if sync_store_db_path:
        return api_auth_db_for(sync_store_db_path)
    try:
        from src.config import config as _config_singleton

        return api_auth_db_for(_config_singleton.sync_store_db_path)
    except Exception:  # noqa: BLE001 — 裸 worktree / 缺 .env：回退 DATA_ROOT
        data_root = os.environ.get("MAILAGENT_DATA_ROOT") or "."
        return os.path.join(os.path.abspath(data_root), "data", "api_auth.db")


@lru_cache(maxsize=1)
def get_api_key_store() -> ApiKeyStore:
    """进程内 ApiKeyStore 单例（lazy）。store 无状态（只持 db_path），WAL 下并发安全。"""
    return ApiKeyStore(db_path=resolve_api_auth_db_path())


def reset_api_key_store_cache() -> None:
    """test-only：清单例缓存，让测试切换 ``MAILAGENT_API_AUTH_DB_PATH`` 后重建。"""
    get_api_key_store.cache_clear()
