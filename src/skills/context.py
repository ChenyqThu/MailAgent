"""SkillContext —— handler 拿领域依赖的注入点（lazy，与 deps.py 同纪律）。

skills 层 transport-neutral：模块顶层不 import fastapi / cli（个别依赖只能从路由模块拿，
如资料库单例，就在方法内 lazy import）。依赖（EmailRepository / ReportStore / ServiceContext /
Config / CalendarService / LibraryService）经本 context 懒构造，REST 路由与
MCP in-process client 共用一份。lazy import config → 裸 worktree（无 .env）import skills
不崩，只在真实调用时构造。
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, Any, AsyncIterator, Optional

if TYPE_CHECKING:
    from src.config import Config
    from src.reports.store import ReportStore
    from src.repository import EmailRepository
    from src.services.context import ServiceContext
    from src.teams.bridge_client import TeamsBridgeClient
    from src.teams.outbound import TeamsOutboundStore
    from src.teams.repository import TeamsRepository


def is_teams_runtime_enabled_for_sync_db(
    sync_store_db_path: Optional[str],
    cfg: Optional["Config"] = None,
) -> tuple[bool, Optional[str]]:
    """Resolve ``(enabled, teams_db_path)`` for a specific ``sync_store.db`` path."""
    import os
    import sqlite3
    import urllib.parse

    from src.teams.db import resolve_teams_db_path

    if cfg is None:
        try:
            from src.config import config as _cfg_singleton

            cfg = _cfg_singleton
        except Exception:  # noqa: BLE001 — 裸 worktree 无 .env
            cfg = None

    resolved_sync = sync_store_db_path or (
        getattr(cfg, "sync_store_db_path", None) if cfg is not None else None
    )
    teams_db_path = resolve_teams_db_path(resolved_sync)
    if not teams_db_path or not os.path.isfile(teams_db_path):
        return False, teams_db_path

    raw: Optional[str] = None
    try:
        quoted = urllib.parse.quote(os.path.abspath(teams_db_path))
        conn = sqlite3.connect(f"file:{quoted}?mode=ro", uri=True, timeout=5.0)
        try:
            has_table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='teams_sync_state'"
            ).fetchone()
            if has_table is not None:
                row = conn.execute(
                    "SELECT value FROM teams_sync_state WHERE key = 'teams.enabled'"
                ).fetchone()
                if row is not None:
                    raw = str(row[0])
        finally:
            conn.close()
    except (sqlite3.Error, OSError) as exc:
        from loguru import logger

        logger.warning(f"[teams-runtime] failed to read teams_sync_state: {type(exc).__name__}")
        return False, teams_db_path

    if raw is not None:
        lowered = raw.strip().lower()
        if lowered in ("1", "true", "yes", "on"):
            return True, teams_db_path
        if lowered in ("0", "false", "no", "off"):
            return False, teams_db_path

    return (
        bool(getattr(cfg, "teams_enabled", False)) if cfg is not None else False,
        teams_db_path,
    )


def is_teams_runtime_enabled(cfg: Optional["Config"] = None) -> tuple[bool, Optional[str]]:
    """Return ``(enabled, teams_db_path)`` checking ``teams_sync_state('teams.enabled')``
    with fallback to ``cfg.teams_enabled``, without creating ``teams_store.db``."""
    return is_teams_runtime_enabled_for_sync_db(None, cfg=cfg)


class SkillContext:
    """handler(ctx, params) 的 ctx。各依赖懒构造 + 进程内缓存（只持 db_path，WAL 安全）。"""

    def __init__(
        self,
        *,
        repository: Optional["EmailRepository"] = None,
        report_store: Optional["ReportStore"] = None,
        config: Optional["Config"] = None,
        teams_repo: Optional["TeamsRepository"] = None,
        teams_outbound_store: Optional["TeamsOutboundStore"] = None,
        teams_bridge: Optional["TeamsBridgeClient"] = None,
    ) -> None:
        self._repo = repository
        self._report_store = report_store
        self._config = config
        self._teams_repo = teams_repo
        self._teams_repo_injected = teams_repo is not None
        self._teams_outbound_store = teams_outbound_store
        self._teams_outbound_injected = teams_outbound_store is not None
        self._teams_bridge = teams_bridge
        self._service_ctx: Optional["ServiceContext"] = None
        # invoke_skill 在 dispatch 前写入本次调用的 confirm 标志（发信/草稿 handler 据此把
        # 真实 confirm 透传给 service 二次校验，而非硬编码 True —— 防御纵深，见 invoke.py）。
        self.confirm: bool = False
        # invoke_skill 同时写入本次调用的 principal（写 handler 据此给服务层的 actor 记
        # 「mcp:<密钥名>」，见 builtin/_common.mcp_actor_label）。
        self.principal: Any = None

    def config(self) -> "Config":
        if self._config is None:
            from src.config import config as _config_singleton

            self._config = _config_singleton
        return self._config

    def repo(self) -> "EmailRepository":
        if self._repo is None:
            from src.repository import EmailRepository

            self._repo = EmailRepository(db_path=self.config().sync_store_db_path)
        return self._repo

    def report_store(self) -> "ReportStore":
        if self._report_store is None:
            from src.reports.store import ReportStore

            self._report_store = ReportStore(db_path=self.config().sync_store_db_path)
        return self._report_store

    def service_ctx(self) -> "ServiceContext":
        # 每次新建（NotionSync httpx client 绑 event loop，per-call 隔离，见 deps.get_service_ctx）。
        from src.services.context import ServiceContext

        return ServiceContext(self.config())

    def calendar_service(self) -> Any:
        from src.calendar_sync.service import CalendarService

        cfg = self.config()
        return CalendarService(db_path=cfg.sync_store_db_path, cfg=cfg)

    def library_service(self) -> Any:
        # 🔴 复用路由模块的进程级单例，不新建 LibraryService：它持进程内状态（语义模型懒加载、
        # 向量缓存、单实例后台作业锁），同进程两份 = 两次加载约 614 MB 权重、可能两个索引作业并跑。
        from src.skills.builtin._common import api_router

        return api_router("library").get_library_service()

    def _ensure_teams_enabled(self) -> str:
        from src.skills.errors import SkillError

        enabled, teams_db_path = is_teams_runtime_enabled(self.config())
        if not enabled or not teams_db_path:
            raise SkillError(
                "E_DISABLED",
                "Teams integration is disabled or not initialized",
                http_status=409,
                hint="enable Microsoft Teams integration in Settings before using Teams tools",
            )
        return teams_db_path

    def teams_repo(self) -> "TeamsRepository":
        if self._teams_repo_injected and self._teams_repo is not None:
            return self._teams_repo
        teams_db_path = self._ensure_teams_enabled()
        if self._teams_repo is None or self._teams_repo.db.db_path != teams_db_path:
            from src.teams.repository import TeamsRepository

            cfg = self.config()
            self._teams_repo = TeamsRepository(
                teams_db_path,
                sync_store_db_path=getattr(cfg, "sync_store_db_path", None),
            )
        return self._teams_repo

    def teams_outbound_store(self) -> "TeamsOutboundStore":
        if self._teams_outbound_injected and self._teams_outbound_store is not None:
            return self._teams_outbound_store
        teams_db_path = self._ensure_teams_enabled()
        if (
            self._teams_outbound_store is None
            or self._teams_outbound_store.db_path != teams_db_path
        ):
            from src.teams.outbound import TeamsOutboundStore

            self._teams_outbound_store = TeamsOutboundStore(teams_db_path)
        return self._teams_outbound_store

    @asynccontextmanager
    async def teams_bridge(self) -> AsyncIterator["TeamsBridgeClient"]:
        """每次调用新建并关闭（httpx client 绑 event loop，同 ``service_ctx``）。"""
        if self._teams_bridge is not None:
            yield self._teams_bridge
            return
        from src.teams.bridge_client import TeamsBridgeClient

        client = TeamsBridgeClient(port=self.config().teams_bridge_port)
        try:
            yield client
        finally:
            await client.aclose()
