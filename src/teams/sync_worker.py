"""TeamsSyncWorker — adaptive polling, delta sync, 48:notifications pointers, and resumable backfill.

Replaces upstream ``chatsvc-new-messages.js`` completely. Runs inside ``serve`` gated on
``config.teams_enabled``. ZERO ``StdioSessionPool``, ZERO ``episode_id``.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import re
import time
from pathlib import Path
from typing import Any, Callable, Optional

from loguru import logger

from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.constants import (
    ACTIVITY_REPORT_TTL_MS,
    ACTIVITY_STATE_BACKGROUND,
    ACTIVITY_STATE_FOREGROUND_OTHER,
    ACTIVITY_STATE_FOREGROUND_TEAMS,
    ACTIVITY_STATE_IDLE_OR_BATTERY,
    ACTIVITY_STATE_SLEEP,
    ACTIVITY_SYNC_STATE_KEY,
    BACKFILL_1ON1_DAYS,
    BACKFILL_1ON1_MAX_MESSAGES,
    BACKFILL_CHANNEL_DAYS,
    BACKFILL_CONVERSATIONS_LIMIT,
    BACKFILL_MAX_REQUESTS,
    BACKFILL_MIN_SPACING_SEC,
    BACKFILL_SMALL_GROUP_DAYS,
    BACKFILL_SMALL_GROUP_MAX_MESSAGES,
    DEFAULT_TEAMS_DIGEST_MODEL,
    LARGE_GROUP_MEMBER_LIMIT,
    MS_PER_DAY,
    PERSON_RESOLVE_BATCH_SIZE,
    POLL_INTERVAL_BACKGROUND_SEC,
    POLL_INTERVAL_FOREGROUND_OTHER_SEC,
    POLL_INTERVAL_FOREGROUND_TEAMS_SEC,
    POLL_INTERVAL_IDLE_OR_BATTERY_SEC,
    PUSH_SYNC_MIN_GAP_SEC,
    SMALL_GROUP_MEMBER_LIMIT,
)
from src.teams.db import teams_db_for
from src.teams.meetings import TeamsMeetingLinker
from src.teams.normalizer import (
    canonical_conversation_id,
    is_teams_virtual_stream,
    normalize_message,
    normalize_mri,
    parse_timestamp_ms,
)
from src.teams.people_resolver import TeamsPeopleResolver
from src.teams.repository import TeamsRepository

_ACTIVITY_CHECK_SEC = 2.0
_RETENTION_PRUNE_INTERVAL_MS = 3600 * 1000
_MEETING_LINK_INTERVAL_MS = 15 * 60 * 1000
_CSA_SYNC_INTERVAL_MS = 30 * 60 * 1000
_ROSTER_RETRY_INTERVAL_MS = 24 * 3600 * 1000
_QUIET_RECONCILE_MIN_AGE_MS = 60 * 1000
_QUIET_RECONCILE_BATCH_LIMIT = 3
# Independent of the poll interval, so faster polling does not multiply these requests.
_QUIET_RECONCILE_SPACING_MS = 55 * 1000
_TRANSCRIPT_WINDOW_MS = 48 * 3600 * 1000
_TRANSCRIPT_COOLDOWN_MS = 6 * 3600 * 1000
_CONTACT_PROJECTION_INTERVAL_MS = 6 * 3600 * 1000
_BACKFILL_DONE_SENTINEL = "__DONE__"
_ONE_ON_ONE_GUIDS_RE = re.compile(
    r"^19:([0-9a-fA-F-]+)_([0-9a-fA-F-]+)@unq\.gbl\.spaces$"
)


def _now_ms() -> int:
    return int(time.time() * 1000)


def compute_poll_interval(activity_state: str) -> Optional[float]:
    """Map client activity/power state to adaptive polling interval in seconds.

    Returns ``None`` during ``sleep`` (polling stops until woken).
    """
    state = (activity_state or ACTIVITY_STATE_BACKGROUND).strip().lower()
    if state == ACTIVITY_STATE_SLEEP:
        return None
    if state == ACTIVITY_STATE_FOREGROUND_TEAMS:
        return POLL_INTERVAL_FOREGROUND_TEAMS_SEC
    if state == ACTIVITY_STATE_FOREGROUND_OTHER:
        return POLL_INTERVAL_FOREGROUND_OTHER_SEC
    if state == ACTIVITY_STATE_IDLE_OR_BATTERY:
        return POLL_INTERVAL_IDLE_OR_BATTERY_SEC
    return POLL_INTERVAL_BACKGROUND_SEC


def compute_default_sync_policy(
    *,
    chat_type: str,
    member_count: int = 0,
    is_muted: bool = False,
    is_hidden: bool = False,
    is_pinned: bool = False,
    is_favorite: bool = False,
    is_followed: bool = False,
    spoke_within_30d: bool = False,
    active_within_30d: bool = False,
) -> str:
    """Compute default sync policy per architecture-review-v1 §2 Q7 (groups <= 50 sync full)."""
    if is_muted or is_hidden:
        return "metadata_only"
    if chat_type in ("oneOnOne", "notes"):
        return "full"
    if is_pinned or is_favorite:
        return "full"
    if chat_type == "group":
        if member_count <= LARGE_GROUP_MEMBER_LIMIT:
            return "full"
        return "full" if spoke_within_30d else "mentions_only"
    if chat_type == "meeting":
        if member_count <= SMALL_GROUP_MEMBER_LIMIT and (spoke_within_30d or active_within_30d):
            return "full"
        return "mentions_only"
    if chat_type == "channel":
        return "full" if is_followed else "mentions_only"
    return "mentions_only"


def _infer_chat_type(raw_conv: dict[str, Any], conv_id: str) -> str:
    tp = raw_conv.get("threadProperties") if isinstance(raw_conv.get("threadProperties"), dict) else {}
    product_type = str(
        raw_conv.get("chatType")
        or raw_conv.get("chat_type")
        or tp.get("productThreadType")
        or tp.get("threadType")
        or ""
    ).strip().lower()

    if conv_id == "48:notes" or product_type == "notes":
        return "notes"
    if "meeting_" in conv_id.lower() or "meeting" in product_type:
        return "meeting"
    if conv_id.endswith("@thread.tacv2") or product_type in ("space", "channel", "topic"):
        return "channel"
    if conv_id.endswith("@unq.gbl.spaces") or product_type == "oneonone":
        return "oneOnOne"
    return "group"


def _parse_consumption_horizon(raw_horizon: Any) -> Optional[int]:
    if not raw_horizon:
        return None
    s = str(raw_horizon).strip()
    head = s.split(";", 1)[0].strip()
    return int(head) if head.isdigit() else None


def _parse_bool_flag(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        return val.strip().lower() in ("true", "1", "yes")
    return False


def _parse_raw_conversation(
    raw_conv: dict[str, Any],
    *,
    account_id: str,
    self_mri: str,
    existing: Optional[dict[str, Any]] = None,
    favorite_ids: Optional[set[str]] = None,
    now_ms: int,
) -> dict[str, Any]:
    conv_id = canonical_conversation_id(raw_conv.get("id") or raw_conv.get("conversationId"))
    tp = raw_conv.get("threadProperties") if isinstance(raw_conv.get("threadProperties"), dict) else {}
    props = raw_conv.get("properties") if isinstance(raw_conv.get("properties"), dict) else {}
    last_msg = raw_conv.get("lastMessage") if isinstance(raw_conv.get("lastMessage"), dict) else {}

    chat_type = _infer_chat_type(raw_conv, conv_id)
    topic = tp.get("topic") or raw_conv.get("topic")
    display_name = str(
        raw_conv.get("displayName")
        or raw_conv.get("display_name")
        or topic
        or tp.get("spaceName")
        or ""
    ).strip()
    tenant_id = tp.get("tenantId") or raw_conv.get("tenantId")
    team_id = tp.get("teamId") or tp.get("groupId") or raw_conv.get("teamId")
    team_name = tp.get("spaceName") or raw_conv.get("teamName")
    raw_pic = str(
        tp.get("picture")
        or tp.get("pictureUrl")
        or props.get("picture")
        or raw_conv.get("picture")
        or raw_conv.get("pictureUrl")
        or ""
    ).strip()
    if raw_pic.upper().startswith("URL@"):
        raw_pic = raw_pic[4:].strip()
    avatar_source_url = raw_pic if raw_pic.lower().startswith("https://") else None

    raw_members = raw_conv.get("members")
    has_external_members = _parse_bool_flag(
        raw_conv.get("hasExternalMembers")
        or raw_conv.get("has_external_members")
        or tp.get("hasExternalMembers")
        or props.get("hasExternalMembers")
    )
    if isinstance(raw_members, list):
        member_count = len(raw_members)
        if not has_external_members:
            for m in raw_members:
                if not isinstance(m, dict):
                    continue
                m_mri = normalize_mri(m.get("mri") or m.get("id")) or ""
                if (
                    _parse_bool_flag(m.get("isExternal") or m.get("is_external"))
                    or str(m.get("userType") or "").strip().lower() == "guest"
                    or m_mri.startswith(("8:teamsvisitor:", "8:live:"))
                ):
                    has_external_members = True
                    break
    else:
        mc_raw = tp.get("memberCount") or raw_conv.get("memberCount") or 0
        member_count = int(mc_raw) if str(mc_raw).isdigit() else 0
    roster_known = bool(
        chat_type == "notes"
        or _parse_bool_flag(raw_conv.get("roster_known") or raw_conv.get("rosterKnown"))
    )

    is_muted = _parse_bool_flag(props.get("muted") or tp.get("muted") or raw_conv.get("isMuted"))
    is_hidden = _parse_bool_flag(props.get("hidden") or raw_conv.get("isHidden"))
    is_pinned = _parse_bool_flag(props.get("pinned") or tp.get("isSticky") or raw_conv.get("isPinned"))
    is_favorite = _parse_bool_flag(props.get("isfavorite") or raw_conv.get("isFavorite")) or (
        favorite_ids is not None and conv_id in favorite_ids
    )
    is_followed = _parse_bool_flag(props.get("isfollowed") or tp.get("isFollowed") or is_favorite)

    last_msg_id_raw = last_msg.get("id") or raw_conv.get("lastMessageId")
    last_message_id = int(last_msg_id_raw) if str(last_msg_id_raw or "").strip().isdigit() else None
    last_message_at_ms = (
        parse_timestamp_ms(last_msg.get("originalarrivaltime"))
        or parse_timestamp_ms(last_msg.get("composetime"))
        or parse_timestamp_ms(props.get("lastimreceivedtime"))
        or last_message_id
    )
    server_read_horizon_id = _parse_consumption_horizon(props.get("consumptionhorizon"))

    last_from = normalize_mri(last_msg.get("from"))
    norm_self = normalize_mri(self_mri)

    if not display_name and chat_type == "oneOnOne":
        if isinstance(raw_members, list):
            for m in raw_members:
                if not isinstance(m, dict):
                    continue
                m_mri = normalize_mri(m.get("mri") or m.get("id"))
                if norm_self and m_mri == norm_self:
                    continue
                candidate = str(
                    m.get("friendlyName") or m.get("displayName") or m.get("name") or ""
                ).strip()
                if candidate:
                    display_name = candidate
                    break
        if not display_name and last_from and (not norm_self or last_from != norm_self):
            candidate = str(
                last_msg.get("imdisplayname") or last_msg.get("displayName") or ""
            ).strip()
            if candidate:
                display_name = candidate

    spoke_recently = bool(
        last_from
        and norm_self
        and last_from == norm_self
        and last_message_at_ms is not None
        and (now_ms - last_message_at_ms) <= 30 * MS_PER_DAY
    )
    active_recently = bool(
        last_message_at_ms is not None and (now_ms - last_message_at_ms) <= 30 * MS_PER_DAY
    )
    if not spoke_recently and existing and existing.get("sync_policy_effective") == "full" and chat_type in ("group", "meeting"):
        spoke_recently = True

    default_policy = compute_default_sync_policy(
        chat_type=chat_type,
        member_count=member_count,
        is_muted=is_muted,
        is_hidden=is_hidden,
        is_pinned=is_pinned,
        is_favorite=is_favorite,
        is_followed=is_followed,
        spoke_within_30d=spoke_recently,
        active_within_30d=active_recently,
    )
    user_policy = existing.get("sync_policy_user") if existing else None
    effective_policy = user_policy if user_policy is not None else default_policy

    return {
        "account_id": account_id,
        "conversation_id": conv_id,
        "chat_type": chat_type,
        "topic": str(topic).strip() if topic else None,
        "display_name": display_name,
        "tenant_id": str(tenant_id) if tenant_id else None,
        "team_id": str(team_id) if team_id else None,
        "team_name": str(team_name) if team_name else None,
        "avatar_source_url": avatar_source_url,
        "has_external_members": has_external_members,
        "member_count": member_count,
        "roster_known": roster_known,
        "server_read_horizon_id": server_read_horizon_id,
        "sync_policy_user": user_policy,
        "sync_policy_effective": effective_policy,
        "is_muted": is_muted,
        "is_pinned": is_pinned,
        "is_favorite": is_favorite,
        "last_message_id": last_message_id,
        "last_message_at_ms": last_message_at_ms,
    }


class TeamsSyncWorker:
    """Background sync worker for Microsoft Teams (runs inside ``serve``)."""

    def __init__(
        self,
        *,
        cfg: Any,
        repo: Optional[TeamsRepository] = None,
        db_path: Optional[str] = None,
        bridge: TeamsBridgeClient,
        people_resolver: Optional[TeamsPeopleResolver] = None,
        lazy_people_resolver: bool = False,
        meeting_linker: Optional[TeamsMeetingLinker] = None,
        library_service: Optional[Any] = None,
        matter_repository: Optional[Any] = None,
        transcript_service: Optional[Any] = None,
        digest_engine: Optional[Any] = None,
        activity_state_provider: Optional[Callable[[], str]] = None,
        backfill_min_spacing_sec: float = BACKFILL_MIN_SPACING_SEC,
        backfill_max_requests: int = BACKFILL_MAX_REQUESTS,
    ) -> None:
        self.cfg = cfg
        if db_path is not None:
            self._db_path = str(db_path)
        elif repo is not None:
            self._db_path = str(repo.db.db_path)
        else:
            sync_db = getattr(cfg, "sync_store_db_path", "")
            self._db_path = teams_db_for(sync_db) if sync_db else ""
        self._repo = repo
        self.bridge = bridge
        self._people_resolver = people_resolver
        self._lazy_people_resolver = bool(lazy_people_resolver)
        self._meeting_linker = meeting_linker
        self._library_service = library_service
        self._matter_repository = matter_repository
        self._transcript_service = transcript_service
        self._digest_engine = digest_engine
        self.sync_store_db_path: Optional[str] = (
            getattr(cfg, "sync_store_db_path", None)
            or (repo.sync_store_db_path if repo is not None else None)
        )
        self.activity_state_provider = activity_state_provider or self._reported_activity_state
        self.backfill_min_spacing_sec = float(backfill_min_spacing_sec)
        self.backfill_max_requests = int(backfill_max_requests)
        self._stop = asyncio.Event()
        self._was_sleeping = False
        self._last_quiet_reconcile_ms: Optional[int] = None
        self._handled_push_seq: Optional[int] = None
        self._last_push_sync: Optional[float] = None

    @property
    def repo(self) -> TeamsRepository:
        if self._repo is None:
            self._repo = TeamsRepository(self._db_path)
        return self._repo

    @property
    def people_resolver(self) -> Optional[TeamsPeopleResolver]:
        if self._people_resolver is None and self._lazy_people_resolver:
            self._people_resolver = TeamsPeopleResolver(
                self.repo,
                self.bridge,
                sync_store_db_path=getattr(self.cfg, "sync_store_db_path", None),
            )
        return self._people_resolver

    @people_resolver.setter
    def people_resolver(self, value: Optional[TeamsPeopleResolver]) -> None:
        self._people_resolver = value

    @property
    def meeting_linker(self) -> TeamsMeetingLinker:
        if self._meeting_linker is None:
            self._meeting_linker = TeamsMeetingLinker(
                self.repo,
                sync_store_db_path=getattr(self.cfg, "sync_store_db_path", None),
            )
        return self._meeting_linker

    @meeting_linker.setter
    def meeting_linker(self, value: Optional[TeamsMeetingLinker]) -> None:
        self._meeting_linker = value

    def _resolve_sync_store_db_path(self) -> Optional[str]:
        return self.sync_store_db_path or getattr(self.cfg, "sync_store_db_path", None) or self.repo.sync_store_db_path

    def _resolve_library_service(self) -> Optional[Any]:
        if self._library_service is not None:
            return self._library_service
        sync_db = self._resolve_sync_store_db_path()
        if not sync_db:
            return None
        try:
            from src.library.db import resolve_library_db_path, resolve_library_root
            from src.library.service import LibraryService

            lib_db = resolve_library_db_path(sync_db)
            if not Path(lib_db).is_file():
                return None
            self._library_service = LibraryService(
                lib_db, resolve_library_root(sync_db), sync_db
            )
            return self._library_service
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"[teams-sync] optional library service unavailable: {exc}")
            return None

    def _resolve_matter_repository(self) -> Optional[Any]:
        if self._matter_repository is not None:
            return self._matter_repository
        sync_db = self._resolve_sync_store_db_path()
        if not sync_db or not Path(sync_db).is_file():
            return None
        try:
            from src.matters.repository import MatterRepository

            self._matter_repository = MatterRepository(sync_db)
            return self._matter_repository
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"[teams-sync] optional matter repository unavailable: {exc}")
            return None

    def _resolve_transcript_service(self) -> Any:
        if self._transcript_service is not None:
            return self._transcript_service
        from src.teams.transcripts import TeamsTranscriptService

        return TeamsTranscriptService(
            self.repo,
            library_service=self._resolve_library_service(),
            matter_repository=self._resolve_matter_repository(),
            bridge=self.bridge,
            sync_store_db_path=self._resolve_sync_store_db_path(),
        )

    def _resolve_digest_engine(self) -> Any:
        if self._digest_engine is not None:
            return self._digest_engine
        from src.teams.digest import TeamsDigestEngine

        return TeamsDigestEngine(
            self.repo,
            matter_repository=self._resolve_matter_repository(),
            sync_store_db_path=self._resolve_sync_store_db_path(),
            cfg=self.cfg,
        )

    def stop(self) -> None:
        """Signal the worker loop to stop gracefully."""
        self._stop.set()

    def _is_enabled(self) -> bool:
        if self._repo is not None or (self._db_path and Path(self._db_path).is_file()):
            try:
                raw = self.repo.get_sync_state("teams.enabled")
                if raw is not None:
                    lowered = str(raw).strip().lower()
                    if lowered in ("1", "true", "yes", "on"):
                        return True
                    if lowered in ("0", "false", "no", "off"):
                        return False
            except Exception as exc:  # noqa: BLE001
                logger.debug(f"[teams-sync] failed reading teams.enabled state: {exc}")
        return bool(getattr(self.cfg, "teams_enabled", False))

    def _reported_activity_state(self) -> str:
        """What the app last said the user is looking at; background once the report is stale."""
        try:
            raw = self.repo.get_sync_state(ACTIVITY_SYNC_STATE_KEY)
            report = json.loads(raw) if raw else {}
            if _now_ms() - int(report["atMs"]) <= ACTIVITY_REPORT_TTL_MS:
                return str(report["state"])
        except (KeyError, TypeError, ValueError):
            pass
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"[teams-sync] failed reading activity state: {exc}")
        return ACTIVITY_STATE_BACKGROUND

    async def _take_push_signal(self) -> bool:
        """True once for each batch of pushes the bridge received since the last one taken."""
        now = time.monotonic()
        if self._last_push_sync is not None and now - self._last_push_sync < PUSH_SYNC_MIN_GAP_SEC:
            return False
        try:
            seq = (await self.bridge.get_push_status()).get("seq")
        except TeamsBridgeError:
            return False
        if seq == self._handled_push_seq:
            return False
        self._handled_push_seq = seq
        self._last_push_sync = now
        return True

    async def _wait_for_next_cycle(self) -> None:
        """Wait out the poll interval, cut short by a push or by the user opening Teams."""
        started = time.monotonic()
        while not self._stop.is_set():
            interval = compute_poll_interval(self.activity_state_provider())
            if interval is None:
                return
            remaining = interval - (time.monotonic() - started)
            if remaining <= 0 or await self._take_push_signal():
                return
            try:
                await asyncio.wait_for(
                    self._stop.wait(), timeout=min(remaining, _ACTIVITY_CHECK_SEC)
                )
            except asyncio.TimeoutError:
                pass

    def _retention_days(self) -> Optional[int]:
        if self._repo is not None or (self._db_path and Path(self._db_path).is_file()):
            try:
                raw_state = self.repo.get_sync_state("teams.retention_days")
                if raw_state is not None:
                    s = str(raw_state).strip().lower()
                    if s in ("", "none", "null"):
                        return None
                    val = int(s)
                    return val if val > 0 else None
            except (TypeError, ValueError):
                pass
        raw = getattr(self.cfg, "teams_retention_days", None)
        if raw is None:
            return None
        try:
            val = int(raw)
            return val if val > 0 else None
        except (TypeError, ValueError):
            return None

    def _set_progress(
        self,
        phase: str,
        *,
        started_at_ms: Optional[int],
        conversations_total: int = 0,
        conversations_synced: int = 0,
        messages_synced: int = 0,
        current_conversation: Optional[str] = None,
        error: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        try:
            payload = {
                "phase": phase,
                "startedAtMs": started_at_ms,
                "updatedAtMs": _now_ms() if now_ms is None else int(now_ms),
                "conversationsTotal": int(conversations_total),
                "conversationsSynced": int(conversations_synced),
                "messagesSynced": int(messages_synced),
                "currentConversation": current_conversation,
                "error": error,
            }
            self.repo.set_sync_state(
                "teams.sync_progress_json",
                json.dumps(payload, ensure_ascii=False),
                now_ms=payload["updatedAtMs"],
            )
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"[teams-sync] failed writing progress state: {exc}")

    async def run(self) -> None:
        """Supervised main polling loop (waits silently with zero network when disabled)."""
        logger.info("[teams-sync] supervisor loop ready")
        was_enabled = False
        logged_waiting = False
        try:
            while not self._stop.is_set():
                if not self._is_enabled():
                    if was_enabled:
                        logger.info("[teams-sync] teams.enabled flipped false; pausing loop (zero outbound network)")
                        was_enabled = False
                    elif not logged_waiting:
                        logger.info("[teams-sync] disabled (waiting for opt-in; zero outbound network)")
                        logged_waiting = True
                    try:
                        await asyncio.wait_for(self._stop.wait(), timeout=3.0)
                        break
                    except asyncio.TimeoutError:
                        continue

                if not was_enabled:
                    logger.info("[teams-sync] worker enabled; starting sync loop")
                    was_enabled = True
                    logged_waiting = False

                if compute_poll_interval(self.activity_state_provider()) is None:
                    self._was_sleeping = True
                    try:
                        await asyncio.wait_for(self._stop.wait(), timeout=30.0)
                        break
                    except asyncio.TimeoutError:
                        continue

                if self._was_sleeping:
                    self._was_sleeping = False
                    logger.info("[teams-sync] waking from sleep; running immediate probe")

                try:
                    await self.run_once()
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    logger.error(f"[teams-sync] cycle error: {exc}")

                await self._wait_for_next_cycle()
        finally:
            await self.bridge.aclose()
            logger.info("[teams-sync] worker stopped")

    async def run_once(
        self,
        *,
        now_ms: Optional[int] = None,
        show_discovering: bool = False,
    ) -> dict[str, Any]:
        """Execute one bounded sync cycle (1 conversations probe + deltas + activity + 0..1 backfill)."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        if not self._is_enabled():
            return {"status": "disabled", "network_calls": 0}

        # 1. Local-only bridge health check (no upstream Microsoft traffic)
        try:
            health = await self.bridge.get_health()
        except TeamsBridgeError as exc:
            logger.debug(f"[teams-sync] bridge health check failed [{exc.code}]: {exc.message}")
            return {"status": "bridge_unavailable", "error_code": exc.code, "network_calls": 0}

        auth_state_raw = str(health.get("authState") or "AUTH_REQUIRED").upper()
        sync_paused = bool(health.get("syncPaused", False))
        circuit_state = str(health.get("circuitState") or "CLOSED").upper()
        acct_info = health.get("account") if isinstance(health.get("account"), dict) else {}

        tenant_id = str(acct_info.get("tenantId") or "").strip()
        user_mri = normalize_mri(acct_info.get("userMri")) or ""
        account_id = f"{tenant_id}:{user_mri}" if (tenant_id and user_mri) else None

        if account_id:
            mapped_auth = "ok"
            if sync_paused:
                mapped_auth = "paused"
            elif auth_state_raw in ("AUTH_REQUIRED", "REAUTH_REQUIRED"):
                mapped_auth = "reauth_required" if auth_state_raw == "REAUTH_REQUIRED" else "disconnected"
            self.repo.upsert_account(
                account_id=account_id,
                tenant_id=tenant_id,
                user_mri=user_mri,
                email=acct_info.get("email"),
                display_name=acct_info.get("displayName"),
                region=acct_info.get("region"),
                teams_base_url=acct_info.get("teamsBaseUrl"),
                auth_state=mapped_auth,
                last_refresh_at_ms=health.get("lastRefreshAtMs"),
                now_ms=ts,
            )

        if not account_id:
            self.repo.disconnect_all_accounts(now_ms=ts)
            return {"status": "no_account", "network_calls": 0}
        if auth_state_raw in ("AUTH_REQUIRED", "REAUTH_REQUIRED"):
            if auth_state_raw == "AUTH_REQUIRED":
                self.repo.disconnect_all_accounts(now_ms=ts)
            return {"status": "auth_blocked", "authState": auth_state_raw, "network_calls": 0}
        if sync_paused:
            return {"status": "paused", "network_calls": 0}
        if circuit_state == "OPEN":
            return {"status": "circuit_open", "network_calls": 0}

        purged_virtual = self.repo.purge_virtual_streams(account_id)
        if purged_virtual > 0:
            logger.info(f"[teams-sync] purged {purged_virtual} virtual 48:* stream conversation(s)")

        # Mark initial onboarding in progress so pre-baseline backlog never spawns open attentions
        baseline_ms = self.repo.get_onboarding_baseline_ms(account_id)
        if baseline_ms is None:
            self.repo.set_sync_state(f"onboarding.in_progress.{account_id}", "1", now_ms=ts)

        # 2. Retention pruning (periodic, local SQLite only)
        ret_days = self._retention_days()
        if ret_days is not None:
            last_pruned = self.repo.get_sync_state("retention.last_pruned_ms")
            if last_pruned is None or (ts - int(last_pruned)) >= _RETENTION_PRUNE_INTERVAL_MS:
                self.repo.prune_retention(account_id, ret_days, now_ms=ts)
                self.repo.set_sync_state("retention.last_pruned_ms", str(ts), now_ms=ts)

        is_initial = self.repo.get_sync_state("teams.last_sync_at_ms") is None
        if show_discovering or is_initial:
            self._set_progress("discovering", started_at_ms=ts, now_ms=ts)

        # 3. Single conversations-list probe per cycle (Review Q7)
        try:
            conv_resp = await self.bridge.list_conversations(
                limit=BACKFILL_CONVERSATIONS_LIMIT, priority="p1"
            )
        except TeamsBridgeError as exc:
            logger.warning(f"[teams-sync] list_conversations failed [{exc.code}]: {exc.message}")
            self._set_progress("error", started_at_ms=ts, error=exc.code)
            return {"status": "probe_error", "error_code": exc.code, "network_calls": 1}

        raw_convs = conv_resp.get("conversations") if isinstance(conv_resp, dict) else None
        if not isinstance(raw_convs, list):
            raw_convs = []

        changed_full_convs: list[dict[str, Any]] = []
        observed_mris: set[str] = set()
        messages_ingested = 0
        delta_fetches = 0

        try:
            for raw_conv in raw_convs:
                if not isinstance(raw_conv, dict):
                    continue
                cid = canonical_conversation_id(raw_conv.get("id") or raw_conv.get("conversationId"))
                if not cid or is_teams_virtual_stream(cid):
                    continue

                existing = self.repo.get_conversation(cid, account_id)
                parsed = _parse_raw_conversation(
                    raw_conv,
                    account_id=account_id,
                    self_mri=user_mri,
                    existing=existing,
                    now_ms=ts,
                )
                self.repo.upsert_conversation(parsed, now_ms=ts)
                saved = self.repo.get_conversation(cid, account_id) or parsed

                if parsed.get("chat_type") == "oneOnOne":
                    m_guids = _ONE_ON_ONE_GUIDS_RE.match(cid)
                    if m_guids:
                        for g in (m_guids.group(1), m_guids.group(2)):
                            cand = f"8:orgid:{g.lower()}"
                            if not user_mri or cand != user_mri.lower():
                                observed_mris.add(cand)

                if saved.get("sync_policy_effective") != "full":
                    continue
                if saved.get("access_status") != "ok":
                    continue

                prev_ingested_id = (
                    int(existing.get("ingested_last_message_id") or 0) if existing else 0
                )
                prev_ingested_at = (
                    int(existing.get("ingested_last_message_at_ms") or 0) if existing else 0
                )
                prev_delta = existing.get("delta_token") if existing else None
                new_last_id = parsed.get("last_message_id")
                new_last_at = parsed.get("last_message_at_ms")

                has_change = (
                    bool(saved.get("sync_dirty"))
                    or prev_delta is None
                    or (
                        new_last_id is not None
                        and int(new_last_id) > prev_ingested_id
                    )
                    or (
                        (new_last_id is None or prev_ingested_id == 0)
                        and new_last_at is not None
                        and int(new_last_at) > prev_ingested_at
                    )
                )
                if has_change:
                    changed_full_convs.append(saved)

            seen_changed_cids = {c["conversation_id"] for c in changed_full_convs}
            for dirty_conv in self.repo.list_dirty_full_conversations(account_id):
                if dirty_conv["conversation_id"] not in seen_changed_cids:
                    changed_full_convs.append(dirty_conv)
                    seen_changed_cids.add(dirty_conv["conversation_id"])

            if changed_full_convs:
                self._set_progress(
                    "syncing_messages",
                    started_at_ms=ts,
                    conversations_total=len(changed_full_convs),
                    conversations_synced=0,
                    messages_synced=0,
                )

            # 3b. CSA teams & channels metadata sync (resolves 19:...@thread.tacv2 channel names)
            if hasattr(self.bridge, "get_csa_teams") and self.repo.has_channels(account_id):
                last_csa = self.repo.get_sync_state("csa.teams.last_synced_ms")
                csa_due = (
                    self.repo.has_unnamed_channels(account_id)
                    or last_csa is None
                    or (ts - int(last_csa)) >= _CSA_SYNC_INTERVAL_MS
                )
                if csa_due:
                    try:
                        csa_payload = await self.bridge.get_csa_teams()
                        if isinstance(csa_payload, dict):
                            self.repo.upsert_csa_channels(account_id, csa_payload, now_ms=ts)
                        self.repo.set_sync_state("csa.teams.last_synced_ms", str(ts), now_ms=ts)
                    except TeamsBridgeError as exc:
                        logger.debug(f"[teams-sync] csa teams sync skipped [{exc.code}]: {exc.message}")

            # 4. Delta sync ONLY for changed full-policy chats
            aborted_early = False
            for idx, conv in enumerate(changed_full_convs):
                cid = conv["conversation_id"]
                delta_token = conv.get("delta_token")
                try:
                    msg_resp = await self.bridge.get_messages(
                        cid,
                        limit=50,
                        sync_state=delta_token,
                        priority="p1",
                    )
                    delta_fetches += 1
                except TeamsBridgeError as exc:
                    if exc.code == "FORBIDDEN":
                        self.repo.update_conversation_sync_progress(
                            account_id, cid, access_status="forbidden", now_ms=ts
                        )
                        self.repo.update_meeting_link_access(cid, "external_forbidden")
                        continue
                    if exc.code == "NOT_FOUND":
                        self.repo.update_conversation_sync_progress(
                            account_id, cid, access_status="not_found", now_ms=ts
                        )
                        continue
                    if exc.code in ("AUTH_REQUIRED", "REAUTH_REQUIRED", "SYNC_PAUSED", "CIRCUIT_OPEN"):
                        aborted_early = True
                        break
                    logger.warning(f"[teams-sync] delta fetch {cid} failed [{exc.code}]: {exc.message}")
                    continue

                raw_msgs = msg_resp.get("messages") if isinstance(msg_resp, dict) else None
                if not isinstance(raw_msgs, list):
                    logger.warning(f"[teams-sync] delta fetch {cid} returned malformed messages payload; keeping sync_dirty")
                    continue

                max_msg_id = (
                    int(conv["ingested_last_message_id"])
                    if conv.get("ingested_last_message_id") is not None
                    else None
                )
                max_msg_at = (
                    int(conv["ingested_last_message_at_ms"])
                    if conv.get("ingested_last_message_at_ms") is not None
                    else None
                )
                if raw_msgs:
                    ingest_stats = self.repo.ingest_raw_messages(
                        cid,
                        account_id,
                        user_mri,
                        raw_msgs,
                        now_ms=ts,
                    )
                    messages_ingested += (
                        ingest_stats["inserted"]
                        + ingest_stats["updated"]
                        + ingest_stats["tombstoned"]
                    )
                    observed_mris.update(ingest_stats.get("observed_mris", []))
                    stat_msg_id = ingest_stats.get("max_ingested_message_id")
                    if isinstance(stat_msg_id, int):
                        max_msg_id = (
                            stat_msg_id
                            if max_msg_id is None
                            else max(max_msg_id, stat_msg_id)
                        )
                    stat_msg_at = ingest_stats.get("max_ingested_at_ms")
                    if isinstance(stat_msg_at, int):
                        max_msg_at = (
                            stat_msg_at
                            if max_msg_at is None
                            else max(max_msg_at, stat_msg_at)
                        )

                probed_last_id = (
                    int(conv["last_message_id"])
                    if conv.get("last_message_id") is not None
                    else None
                )
                if probed_last_id is not None:
                    max_msg_id = (
                        probed_last_id
                        if max_msg_id is None
                        else max(max_msg_id, probed_last_id)
                    )
                probed_last_at = (
                    int(conv["last_message_at_ms"])
                    if conv.get("last_message_at_ms") is not None
                    else None
                )
                if probed_last_at is not None:
                    max_msg_at = (
                        probed_last_at
                        if max_msg_at is None
                        else max(max_msg_at, probed_last_at)
                    )

                meta = msg_resp.get("_metadata") if isinstance(msg_resp, dict) else None
                next_sync_state = meta.get("syncState") if isinstance(meta, dict) else None
                self.repo.update_conversation_sync_progress(
                    account_id,
                    cid,
                    delta_token=next_sync_state if next_sync_state else delta_token,
                    last_synced_at_ms=ts,
                    ingested_last_message_id=max_msg_id,
                    ingested_last_message_at_ms=max_msg_at,
                    sync_dirty=0,
                    now_ms=ts,
                )
                self._set_progress(
                    "syncing_messages",
                    started_at_ms=ts,
                    conversations_total=len(changed_full_convs),
                    conversations_synced=idx + 1,
                    messages_synced=messages_ingested,
                    current_conversation=conv.get("display_name") or conv.get("topic") or None,
                )

            # 4a. Rotating quiet-chat syncState reconciliation (edits & recalls without newer last_message_id)
            quiet_due = (
                self._last_quiet_reconcile_ms is None
                or ts - self._last_quiet_reconcile_ms >= _QUIET_RECONCILE_SPACING_MS
            )
            if not aborted_early and quiet_due:
                self._last_quiet_reconcile_ms = ts
                quiet_cands = self.repo.list_quiet_reconcile_candidates(
                    account_id,
                    exclude_ids=sorted(seen_changed_cids),
                    max_synced_at_ms=ts - _QUIET_RECONCILE_MIN_AGE_MS,
                    limit=_QUIET_RECONCILE_BATCH_LIMIT,
                )
                for qconv in quiet_cands:
                    qcid = qconv["conversation_id"]
                    q_delta = qconv.get("delta_token")
                    try:
                        q_resp = await self.bridge.get_messages(
                            qcid,
                            limit=50,
                            sync_state=q_delta,
                            priority="p2",
                        )
                        delta_fetches += 1
                    except TeamsBridgeError as exc:
                        if exc.code == "FORBIDDEN":
                            self.repo.update_conversation_sync_progress(
                                account_id, qcid, access_status="forbidden", now_ms=ts
                            )
                            self.repo.update_meeting_link_access(qcid, "external_forbidden")
                            continue
                        if exc.code == "NOT_FOUND":
                            self.repo.update_conversation_sync_progress(
                                account_id, qcid, access_status="not_found", now_ms=ts
                            )
                            continue
                        if exc.code in ("AUTH_REQUIRED", "REAUTH_REQUIRED", "SYNC_PAUSED", "CIRCUIT_OPEN"):
                            aborted_early = True
                            break
                        logger.debug(f"[teams-sync] quiet reconcile {qcid} failed [{exc.code}]: {exc.message}")
                        continue

                    q_msgs = q_resp.get("messages") if isinstance(q_resp, dict) else None
                    if not isinstance(q_msgs, list):
                        logger.warning(f"[teams-sync] quiet reconcile {qcid} returned malformed messages payload")
                        continue

                    q_max_id = (
                        int(qconv["ingested_last_message_id"])
                        if qconv.get("ingested_last_message_id") is not None
                        else None
                    )
                    q_max_at = (
                        int(qconv["ingested_last_message_at_ms"])
                        if qconv.get("ingested_last_message_at_ms") is not None
                        else None
                    )
                    if q_msgs:
                        q_stats = self.repo.ingest_raw_messages(
                            qcid,
                            account_id,
                            user_mri,
                            q_msgs,
                            now_ms=ts,
                        )
                        messages_ingested += (
                            q_stats["inserted"]
                            + q_stats["updated"]
                            + q_stats["tombstoned"]
                        )
                        observed_mris.update(q_stats.get("observed_mris", []))
                        for rm in q_msgs:
                            if not isinstance(rm, dict):
                                continue
                            raw_id = str(rm.get("id") or "").strip()
                            if raw_id.isdigit():
                                mid_val = int(raw_id)
                                q_max_id = mid_val if q_max_id is None else max(q_max_id, mid_val)
                            mat_val = (
                                parse_timestamp_ms(rm.get("originalarrivaltime"))
                                or parse_timestamp_ms(rm.get("composetime"))
                            )
                            if mat_val is not None:
                                q_max_at = mat_val if q_max_at is None else max(q_max_at, mat_val)

                    q_probed_id = (
                        int(qconv["last_message_id"])
                        if qconv.get("last_message_id") is not None
                        else None
                    )
                    if q_probed_id is not None:
                        q_max_id = q_probed_id if q_max_id is None else max(q_max_id, q_probed_id)
                    q_probed_at = (
                        int(qconv["last_message_at_ms"])
                        if qconv.get("last_message_at_ms") is not None
                        else None
                    )
                    if q_probed_at is not None:
                        q_max_at = q_probed_at if q_max_at is None else max(q_max_at, q_probed_at)

                    q_meta = q_resp.get("_metadata") if isinstance(q_resp, dict) else None
                    q_next_sync = q_meta.get("syncState") if isinstance(q_meta, dict) else None
                    self.repo.update_conversation_sync_progress(
                        account_id,
                        qcid,
                        delta_token=q_next_sync if q_next_sync else q_delta,
                        last_synced_at_ms=ts,
                        ingested_last_message_id=q_max_id,
                        ingested_last_message_at_ms=q_max_at,
                        sync_dirty=0,
                        now_ms=ts,
                    )

            # 4b. Proactive full group/meeting roster enrichment (populates roster_known & has_external_members)
            roster_fn = getattr(self.bridge, "get_roster", None) or getattr(
                self.bridge, "get_conversation_roster", None
            )
            if not aborted_early and callable(roster_fn):
                for rcid in self.repo.list_unknown_roster_candidates(
                    account_id,
                    stale_before_ms=ts - 6 * 3600 * 1000,
                    limit=10,
                ):
                    rkey = f"roster.checked.{account_id}.{rcid}"
                    last_checked = self.repo.get_sync_state(rkey)
                    if last_checked is not None and (ts - int(last_checked)) < _ROSTER_RETRY_INTERVAL_MS:
                        continue
                    self.repo.set_sync_state(rkey, str(ts), now_ms=ts)
                    try:
                        roster_resp = await roster_fn(rcid, priority="p2")
                    except TeamsBridgeError as exc:
                        if exc.code == "FORBIDDEN":
                            self.repo.update_conversation_sync_progress(
                                account_id, rcid, access_status="forbidden", now_ms=ts
                            )
                        elif exc.code == "NOT_FOUND":
                            self.repo.update_conversation_sync_progress(
                                account_id, rcid, access_status="not_found", now_ms=ts
                            )
                        elif exc.code in ("AUTH_REQUIRED", "REAUTH_REQUIRED", "SYNC_PAUSED", "CIRCUIT_OPEN"):
                            aborted_early = True
                            break
                        continue
                    raw_members = roster_resp.get("members") if isinstance(roster_resp, dict) else None
                    if isinstance(raw_members, list) and raw_members:
                        from src.teams.people_resolver import TeamsPeopleResolver

                        norm_members: list[dict[str, Any]] = []
                        member_mris: list[str] = []
                        for rm in raw_members:
                            if not isinstance(rm, dict):
                                continue
                            m_id = normalize_mri(rm.get("id") or rm.get("rawId") or rm.get("mri"))
                            if m_id:
                                member_mris.append(m_id)
                        cached_profiles = self.repo.get_cached_persons(member_mris) if member_mris else {}
                        missing_mris = [
                            m for m in dict.fromkeys(member_mris)
                            if m not in cached_profiles and not m.startswith("28:")
                        ]
                        checked_mris: set[str] = set()
                        resolve_fn = getattr(self.bridge, "resolve_profiles", None)
                        if missing_mris and callable(resolve_fn):
                            to_cache: list[dict[str, Any]] = []
                            for b_idx in range(0, len(missing_mris), PERSON_RESOLVE_BATCH_SIZE):
                                batch = missing_mris[b_idx : b_idx + PERSON_RESOLVE_BATCH_SIZE]
                                try:
                                    prof_resp = await resolve_fn(batch, priority="p2")
                                except TeamsBridgeError as exc:
                                    if exc.code in (
                                        "AUTH_REQUIRED",
                                        "REAUTH_REQUIRED",
                                        "SYNC_PAUSED",
                                        "CIRCUIT_OPEN",
                                    ):
                                        aborted_early = True
                                    break
                                except Exception:  # noqa: BLE001
                                    break
                                raw_profiles = (
                                    prof_resp.get("profiles")
                                    if isinstance(prof_resp, dict)
                                    else None
                                )
                                if isinstance(raw_profiles, dict):
                                    for pmri, pinfo in raw_profiles.items():
                                        if not isinstance(pinfo, dict):
                                            continue
                                        entry = TeamsPeopleResolver._normalize_profile_entry(
                                            {"mri": pmri or pinfo.get("mri"), **pinfo},
                                            ts,
                                        )
                                        if entry is not None:
                                            to_cache.append(entry)
                                else:
                                    for raw_p in TeamsPeopleResolver._extract_profile_list(prof_resp):
                                        entry = TeamsPeopleResolver._normalize_profile_entry(raw_p, ts)
                                        if entry is not None:
                                            to_cache.append(entry)
                                checked_mris.update(batch)
                            if to_cache:
                                self.repo.upsert_person_cache(to_cache, now_ms=ts)
                                cached_profiles = self.repo.get_cached_persons(member_mris)
                        all_resolved = True
                        for rm in raw_members:
                            if not isinstance(rm, dict):
                                continue
                            m_id = normalize_mri(rm.get("id") or rm.get("rawId") or rm.get("mri"))
                            if not m_id:
                                continue
                            is_bot = m_id.startswith("28:")
                            explicit_ext = rm.get("isExternal") if "isExternal" in rm else rm.get("is_external")
                            explicit_guest = rm.get("isGuest") if "isGuest" in rm else rm.get("is_guest")
                            member_tenant = str(rm.get("tenantId") or rm.get("tenant_id") or "").strip()
                            cached_entry = cached_profiles.get(m_id)
                            member_email = str(
                                rm.get("email") or (cached_entry or {}).get("email") or ""
                            ).strip()
                            user_type = str(rm.get("userType") or rm.get("user_type") or "").strip().lower()
                            tenant_mismatch = bool(member_tenant and tenant_id and member_tenant != tenant_id)
                            tenant_match = bool(member_tenant and tenant_id and member_tenant == tenant_id)
                            prefix_external = m_id.startswith(("8:teamsvisitor:", "8:live:", "8:skypeid:"))
                            email_external = "#ext#" in member_email.lower()
                            is_ext = bool(
                                _parse_bool_flag(explicit_ext)
                                or _parse_bool_flag(explicit_guest)
                                or user_type == "guest"
                                or tenant_mismatch
                                or prefix_external
                                or email_external
                                or (cached_entry and bool(cached_entry.get("is_external")))
                            )
                            is_resolved = bool(
                                is_ext
                                or is_bot
                                or m_id == user_mri
                                or (explicit_ext is not None and isinstance(explicit_ext, bool))
                                or (tenant_match and user_type != "guest")
                                or cached_entry is not None
                                or (m_id in checked_mris and m_id.startswith("8:orgid:"))
                            )
                            if not is_resolved:
                                all_resolved = False
                            norm_members.append(
                                {
                                    "mri": m_id,
                                    "display_name": (cached_entry or {}).get("display_name") or rm.get("friendlyName") or rm.get("displayName") or None,
                                    "email": member_email or None,
                                    "role": rm.get("role"),
                                    "tenant_id": member_tenant or None,
                                    "user_type": user_type or None,
                                    "is_guest": _parse_bool_flag(explicit_guest),
                                    "is_external": is_ext if is_resolved else None,
                                    "external_resolved": is_resolved,
                                    "is_bot": is_bot,
                                    "resolved_at_ms": ts,
                                }
                            )
                            observed_mris.add(m_id)
                        if norm_members:
                            self.repo.upsert_conversation_members(
                                account_id,
                                rcid,
                                norm_members,
                                all_external_resolved=all_resolved,
                                now_ms=ts,
                            )

            # 5. Activity feed (48:notifications) pointer resolution (M0 S2)
            activity_resolved = await self._sync_activity_feed(
                account_id=account_id,
                self_mri=user_mri,
                observed_mris=observed_mris,
                now_ms=ts,
            )
            messages_ingested += activity_resolved

            # 6. Lazy backfill (at most 1 page per cycle, <=600 reqs spaced >=2h)
            backfill_did_run = await self._maybe_run_backfill_step(
                account_id=account_id,
                self_mri=user_mri,
                retention_days=ret_days,
                observed_mris=observed_mris,
                now_ms=ts,
            )

            # 6b. Re-normalize legacy/unresolved system event messages
            unresolved_sys_mris = self.repo.renormalize_system_events(account_id)
            observed_mris.update(unresolved_sys_mris)

            # 7. Lazy people resolution for observed MRIs
            resolver = self.people_resolver
            new_profiles_resolved = False
            if resolver is not None and observed_mris:
                sorted_mris = sorted(observed_mris)
                prev_cached = self.repo.get_cached_persons(
                    sorted_mris,
                    min_resolved_at_ms=ts - getattr(resolver, "cache_ttl_ms", 30 * MS_PER_DAY),
                )
                resolved_map = await resolver.resolve_mris(sorted_mris, now_ms=ts)
                new_profiles_resolved = any(m not in prev_cached for m in resolved_map)
                self.repo.backfill_member_names_from_cache(account_id)
                self.repo.renormalize_system_events(account_id)

            # 8. Periodic dual-source calendar meeting linking (read-only sync_store.db)
            meetings_linked = 0
            if self.meeting_linker is not None and self.meeting_linker.has_calendar_store():
                last_linked = self.repo.get_sync_state("meetings.last_linked_ms")
                if last_linked is None or (ts - int(last_linked)) >= _MEETING_LINK_INTERVAL_MS:
                    link_res = await self.meeting_linker.sync_all_links(self.bridge, now_ms=ts)
                    meetings_linked = int(link_res["ics"]["linked"]) + int(
                        link_res["calendar_view"]["matched"]
                    )
                    self.repo.set_sync_state("meetings.last_linked_ms", str(ts), now_ms=ts)

            # 8b. 48h post-meeting auto transcript pull (D-M6-3, capped at 2/cycle)
            transcripts_synced = 0
            if not aborted_early:
                candidates = self.repo.list_recent_transcript_candidates(
                    account_id,
                    since_ms=ts - _TRANSCRIPT_WINDOW_MS,
                    now_ms=ts,
                    limit=2,
                    cooldown_ms=_TRANSCRIPT_COOLDOWN_MS,
                )
                if candidates:
                    transcript_svc = self._resolve_transcript_service()
                    for cand in candidates:
                        cid = cand["conversation_id"] if isinstance(cand, dict) else str(cand)
                        try:
                            if hasattr(transcript_svc, "sync_for_thread"):
                                sync_res = await transcript_svc.sync_for_thread(
                                    cid,
                                    account_id=account_id,
                                    bridge=self.bridge,
                                    priority="p2",
                                    now_ms=ts,
                                )
                            else:
                                sync_res = await transcript_svc.sync_thread_transcripts(
                                    cid,
                                    account_id=account_id,
                                    bridge=self.bridge,
                                    priority="p2",
                                    project_library=True,
                                    propose_matter_update=True,
                                    skip_if_forbidden=True,
                                    now_ms=ts,
                                )
                            transcript_obj = (
                                sync_res.get("transcript") if isinstance(sync_res, dict) else None
                            )
                            if isinstance(transcript_obj, dict) and transcript_obj.get("id") is not None:
                                tid = int(transcript_obj["id"])
                                lib_id = transcript_obj.get("library_file_id")
                                if lib_id is None and getattr(transcript_svc, "library_service", None) is not None:
                                    lib_res = transcript_svc.project_to_library(tid)
                                    if isinstance(lib_res, dict) and lib_res.get("id") is not None:
                                        lib_id = int(lib_res["id"])
                                if (
                                    "matter_proposals" not in transcript_obj
                                    and getattr(transcript_svc, "matter_repository", None) is not None
                                ):
                                    transcript_svc.propose_matter_updates_for_transcript(
                                        tid,
                                        library_file_id=lib_id,
                                        now_ms=ts,
                                    )
                                transcripts_synced += 1
                            self.repo.set_sync_state(
                                f"transcript.checked.{account_id}.{cid}", str(ts), now_ms=ts
                            )
                        except TeamsBridgeError as exc:
                            if exc.code in (
                                "AUTH_REQUIRED",
                                "REAUTH_REQUIRED",
                                "SYNC_PAUSED",
                                "CIRCUIT_OPEN",
                            ):
                                aborted_early = True
                                break
                            self.repo.set_sync_state(
                                f"transcript.checked.{account_id}.{cid}", str(ts), now_ms=ts
                            )
                            logger.debug(
                                f"[teams-sync] transcript pull {cid} skipped [{exc.code}]: {exc.message}"
                            )
                        except Exception as exc:  # noqa: BLE001
                            self.repo.set_sync_state(
                                f"transcript.checked.{account_id}.{cid}", str(ts), now_ms=ts
                            )
                            logger.warning(f"[teams-sync] transcript pull {cid} failed: {exc}")

            # 8c. Auto Teams file archiving (D-M6-2, max 5 files/cycle when library_service available)
            files_archived = 0
            if not aborted_early:
                lib_svc = self._resolve_library_service()
                if lib_svc is not None:
                    try:
                        from src.teams.attachments_library import TeamsAttachmentLibraryService
                    except ImportError:
                        TeamsAttachmentLibraryService = None  # type: ignore[assignment]
                    if TeamsAttachmentLibraryService is not None:
                        try:
                            att_svc = TeamsAttachmentLibraryService(self.repo, self.bridge, lib_svc)
                            arch_res = att_svc.archive_pending_files(
                                account_id=account_id, limit=5
                            )
                            if inspect.isawaitable(arch_res):
                                arch_res = await arch_res
                            if isinstance(arch_res, dict):
                                files_archived = int(
                                    arch_res.get("archived")
                                    or arch_res.get("archived_count")
                                    or 0
                                )
                        except Exception as exc:  # noqa: BLE001
                            logger.warning(f"[teams-sync] file auto-archiving failed: {exc}")

            # 8d. Throttled contact identity suggestions (every 6h or when new profiles resolved)
            contacts_projected = 0
            sync_db_for_contacts = self._resolve_sync_store_db_path()
            if sync_db_for_contacts and Path(sync_db_for_contacts).is_file():
                last_proj = self.repo.get_sync_state("contacts.last_projected_ms")
                proj_due = (
                    new_profiles_resolved
                    or last_proj is None
                    or (ts - int(last_proj)) >= _CONTACT_PROJECTION_INTERVAL_MS
                )
                if proj_due:
                    try:
                        from src.teams.contacts_projection import TeamsContactProjection

                        proj_res = TeamsContactProjection(
                            self.repo, sync_db_for_contacts
                        ).sync_contact_suggestions(now_ms=ts)
                        self.repo.set_sync_state(
                            "contacts.last_projected_ms", str(ts), now_ms=ts
                        )
                        if isinstance(proj_res, dict):
                            contacts_projected = int(proj_res.get("suggestions_created") or 0)
                    except Exception as exc:  # noqa: BLE001
                        logger.warning(f"[teams-sync] contact projection failed: {exc}")

            # 8e. Ongoing digest -> linked matter pending updates + optional LLM unread digests
            digest_proposals = 0
            try:
                digest_engine = self._resolve_digest_engine()
                digest_enabled_raw = self.repo.get_sync_state("teams.digest_enabled")
                digest_enabled = str(digest_enabled_raw or "").strip().lower() in (
                    "1",
                    "true",
                    "yes",
                    "on",
                )
                if digest_enabled:
                    digest_model = (
                        str(self.repo.get_sync_state("teams.digest_model") or "").strip()
                        or DEFAULT_TEAMS_DIGEST_MODEL
                    )
                    for cid in digest_engine.list_digest_candidate_conversation_ids(
                        account_id, now_ms=ts
                    ):
                        try:
                            digests = await digest_engine.recompute_conversation_digests_with_llm(
                                account_id,
                                cid,
                                model=digest_model,
                                now_ms=ts,
                            )
                            digest_proposals += sum(
                                len(d.get("matter_proposals") or []) for d in digests
                            )
                        except Exception as exc:  # noqa: BLE001
                            self.repo.set_sync_state(
                                f"digest.last_run_ms.{account_id}.{cid}",
                                str(ts),
                                now_ms=ts,
                            )
                            logger.warning(
                                f"[teams-sync] llm digest failed conv={cid}: {exc}"
                            )
                else:
                    for lcid in digest_engine.list_linked_conversation_ids():
                        if digest_engine.should_run_digest(account_id, lcid, now_ms=ts):
                            digests = digest_engine.recompute_conversation_digests(
                                account_id, lcid, now_ms=ts
                            )
                            digest_proposals += sum(
                                len(d.get("matter_proposals") or []) for d in digests
                            )
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"[teams-sync] linked digest proposal failed: {exc}")

            done_ms = _now_ms()
            self.repo.set_sync_state("teams.last_sync_at_ms", str(done_ms), now_ms=done_ms)

            # 9. Seal onboarding baseline once initial full-policy hydration has settled
            if baseline_ms is None and not aborted_early:
                rconn = self.repo.db.connect()
                try:
                    unhydrated = rconn.execute(
                        """
                        SELECT 1 FROM teams_conversation
                         WHERE account_id = ?
                           AND sync_policy_effective = 'full'
                           AND access_status = 'ok'
                           AND delta_token IS NULL
                           AND last_synced_at_ms IS NULL
                         LIMIT 1
                        """,
                        (account_id,),
                    ).fetchone()
                finally:
                    rconn.close()
                if unhydrated is None:
                    sealed = self.repo.seal_onboarding_baseline(account_id, baseline_ms=done_ms)
                    logger.info(
                        f"[teams-sync] sealed onboarding baseline at {done_ms} "
                        f"(cleared_attentions={sealed['dismissed_attentions']}, seen_convs={sealed['marked_conversations']})"
                    )
            self._set_progress(
                "idle",
                started_at_ms=ts,
                conversations_total=len(changed_full_convs),
                conversations_synced=len(changed_full_convs),
                messages_synced=messages_ingested,
                now_ms=done_ms,
            )

            return {
                "status": "ok",
                "conversations_seen": len(raw_convs),
                "delta_fetches": delta_fetches,
                "messages_ingested": messages_ingested,
                "backfill_ran": backfill_did_run,
                "meetings_linked": meetings_linked,
                "transcripts_synced": transcripts_synced,
                "files_archived": files_archived,
                "contacts_projected": contacts_projected,
                "digest_proposals": digest_proposals,
            }
        except Exception as exc:  # noqa: BLE001
            self._set_progress(
                "error",
                started_at_ms=ts,
                conversations_total=len(changed_full_convs),
                messages_synced=messages_ingested,
                error=exc.__class__.__name__,
            )
            raise

    async def _resolve_activity_pointer(
        self,
        *,
        account_id: str,
        self_mri: str,
        source_thread_id: str,
        source_message_id: int,
        source_reply_chain_id: Optional[int],
        observed_mris: set[str],
        now_ms: int,
    ) -> tuple[str, int]:
        """Resolve one activity pointer; returns ``('ok'|'drop'|'retry', ingested_count)``."""
        conv = self.repo.get_conversation(source_thread_id, account_id)
        if conv and conv.get("sync_policy_effective") in ("ignored", "metadata_only"):
            return "drop", 0
        if conv is None:
            self.repo.upsert_conversation(
                {
                    "account_id": account_id,
                    "conversation_id": source_thread_id,
                    "chat_type": _infer_chat_type({}, source_thread_id),
                    "display_name": "",
                    "sync_policy_effective": "mentions_only",
                },
                now_ms=now_ms,
            )

        fetch_conv_id = source_thread_id
        if source_reply_chain_id is not None and ";messageid=" not in fetch_conv_id:
            fetch_conv_id = f"{source_thread_id};messageid={source_reply_chain_id}"

        try:
            src_msg = await self.bridge.get_message(
                fetch_conv_id, source_message_id, priority="p1"
            )
        except TeamsBridgeError as exc:
            logger.debug(
                f"[teams-sync] activity pointer resolve {source_thread_id}/{source_message_id} failed [{exc.code}]"
            )
            if exc.code in ("FORBIDDEN", "NOT_FOUND"):
                return "drop", 0
            return "retry", 0

        if isinstance(src_msg, dict) and src_msg.get("id") is not None:
            try:
                stats = self.repo.ingest_raw_messages(
                    source_thread_id,
                    account_id,
                    self_mri,
                    [src_msg],
                    now_ms=now_ms,
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    f"[teams-sync] activity pointer ingest failed {source_thread_id}/{source_message_id}: {exc}"
                )
                return "retry", 0
            ing = stats["inserted"] + stats["updated"] + stats["tombstoned"]
            observed_mris.update(stats.get("observed_mris", []))
            return "ok", ing
        return "retry", 0

    async def _sync_activity_feed(
        self,
        *,
        account_id: str,
        self_mri: str,
        observed_mris: set[str],
        now_ms: int,
    ) -> int:
        state_key = f"activity_feed.sync_state.{account_id}"
        retry_key = f"activity.retry_queue.{account_id}"
        sync_state = self.repo.get_sync_state(state_key)

        raw_retry = self.repo.get_sync_state(retry_key)
        retry_queue: list[dict[str, Any]] = []
        if raw_retry:
            try:
                parsed_retry = json.loads(raw_retry)
                if isinstance(parsed_retry, list):
                    retry_queue = [p for p in parsed_retry if isinstance(p, dict)]
            except (ValueError, TypeError):
                retry_queue = []

        ingested = 0
        remaining_retry: list[dict[str, Any]] = []
        seen_retry_keys: set[tuple[str, int]] = set()
        had_transient_failure = False

        def _enqueue_retry(tid: str, mid: int, rcid: Optional[int]) -> None:
            k = (tid, int(mid))
            if k in seen_retry_keys:
                return
            seen_retry_keys.add(k)
            remaining_retry.append(
                {
                    "source_thread_id": tid,
                    "source_message_id": int(mid),
                    "source_reply_chain_id": int(rcid) if rcid is not None else None,
                }
            )

        for ptr_item in retry_queue:
            tid = canonical_conversation_id(ptr_item.get("source_thread_id") or "")
            raw_mid = ptr_item.get("source_message_id")
            if not tid or raw_mid is None:
                continue
            mid = int(raw_mid)
            raw_rcid = ptr_item.get("source_reply_chain_id")
            rcid = int(raw_rcid) if raw_rcid is not None else None
            outcome, cnt = await self._resolve_activity_pointer(
                account_id=account_id,
                self_mri=self_mri,
                source_thread_id=tid,
                source_message_id=mid,
                source_reply_chain_id=rcid,
                observed_mris=observed_mris,
                now_ms=now_ms,
            )
            ingested += cnt
            if outcome == "retry":
                had_transient_failure = True
                _enqueue_retry(tid, mid, rcid)

        try:
            resp = await self.bridge.get_activity_feed(limit=50, sync_state=sync_state)
        except TeamsBridgeError as exc:
            logger.debug(f"[teams-sync] activity-feed failed [{exc.code}]: {exc.message}")
            self.repo.set_sync_state(
                retry_key, json.dumps(remaining_retry, separators=(",", ":")), now_ms=now_ms
            )
            return ingested

        has_valid_list = isinstance(resp, dict) and (
            isinstance(resp.get("messages"), list) or isinstance(resp.get("items"), list)
        )
        items: list[Any] = []
        if isinstance(resp, dict):
            if isinstance(resp.get("messages"), list):
                items = list(resp["messages"])
            elif isinstance(resp.get("items"), list):
                items = list(resp["items"])

        for raw_item in items:
            if not isinstance(raw_item, dict):
                continue
            res = normalize_message(
                raw_item,
                conversation_id="48:notifications",
                account_id=account_id,
                self_mri=self_mri,
            )
            if res.action != "activity_pointer" or res.pointer is None:
                continue
            ptr = res.pointer
            if not ptr.source_conversation_id or not ptr.source_message_id:
                continue

            outcome, cnt = await self._resolve_activity_pointer(
                account_id=account_id,
                self_mri=self_mri,
                source_thread_id=ptr.source_conversation_id,
                source_message_id=ptr.source_message_id,
                source_reply_chain_id=ptr.source_reply_chain_id,
                observed_mris=observed_mris,
                now_ms=now_ms,
            )
            ingested += cnt
            if outcome == "retry":
                had_transient_failure = True
                _enqueue_retry(
                    ptr.source_conversation_id,
                    ptr.source_message_id,
                    ptr.source_reply_chain_id,
                )

        self.repo.set_sync_state(
            retry_key, json.dumps(remaining_retry, separators=(",", ":")), now_ms=now_ms
        )

        meta = resp.get("_metadata") if isinstance(resp, dict) else None
        next_sync = meta.get("syncState") if isinstance(meta, dict) else None
        if has_valid_list and next_sync and not had_transient_failure and not remaining_retry:
            self.repo.set_sync_state(state_key, str(next_sync), now_ms=now_ms)
        return ingested

    async def _maybe_run_backfill_step(
        self,
        *,
        account_id: str,
        self_mri: str,
        retention_days: Optional[int],
        observed_mris: set[str],
        now_ms: int,
    ) -> bool:
        used_key = f"backfill.requests_used.{account_id}"
        last_at_key = f"backfill.last_request_at_ms.{account_id}"

        used = int(self.repo.get_sync_state(used_key) or "0")
        if used >= self.backfill_max_requests:
            return False

        last_req_ms = int(self.repo.get_sync_state(last_at_key) or "0")
        if last_req_ms and (now_ms - last_req_ms) < int(self.backfill_min_spacing_sec * 1000):
            return False

        convs = self.repo.list_conversations(account_id, filter_kind="all", limit=BACKFILL_CONVERSATIONS_LIMIT)
        target: Optional[dict[str, Any]] = None
        for c in convs:
            if c.get("sync_policy_effective") != "full" or c.get("access_status") != "ok":
                continue
            cursor = c.get("backfill_cursor")
            if cursor == _BACKFILL_DONE_SENTINEL:
                continue
            target = c
            break

        if target is None:
            return False

        cid = target["conversation_id"]
        chat_type = target.get("chat_type", "group")
        if chat_type in ("oneOnOne", "notes"):
            age_days = BACKFILL_1ON1_DAYS
            max_msgs = BACKFILL_1ON1_MAX_MESSAGES
        elif chat_type == "channel":
            age_days = BACKFILL_CHANNEL_DAYS
            max_msgs = BACKFILL_SMALL_GROUP_MAX_MESSAGES
        else:
            age_days = BACKFILL_SMALL_GROUP_DAYS
            max_msgs = BACKFILL_SMALL_GROUP_MAX_MESSAGES

        if retention_days is not None:
            age_days = min(age_days, retention_days)
        floor_ms = max(
            int(target.get("backfill_floor_ms") or 0),
            now_ms - age_days * MS_PER_DAY,
        )

        existing_count_rows = self.repo.list_messages(cid, account_id, limit=max_msgs)
        if len(existing_count_rows["items"]) >= max_msgs:
            self.repo.update_conversation_sync_progress(
                account_id, cid, backfill_cursor=_BACKFILL_DONE_SENTINEL, backfill_floor_ms=floor_ms, now_ms=now_ms
            )
            return False

        cursor_param = target.get("backfill_cursor")
        self.repo.set_sync_state(used_key, str(used + 1), now_ms=now_ms)
        self.repo.set_sync_state(last_at_key, str(now_ms), now_ms=now_ms)

        try:
            resp = await self.bridge.get_messages(
                cid,
                limit=50,
                cursor=cursor_param,
                priority="p2",
            )
        except TeamsBridgeError as exc:
            if exc.code in ("FORBIDDEN", "NOT_FOUND"):
                self.repo.update_conversation_sync_progress(
                    account_id,
                    cid,
                    access_status="forbidden" if exc.code == "FORBIDDEN" else "not_found",
                    now_ms=now_ms,
                )
                if exc.code == "FORBIDDEN":
                    self.repo.update_meeting_link_access(cid, "external_forbidden")
            return False

        raw_msgs = resp.get("messages") if isinstance(resp, dict) else None
        reached_floor = False
        if isinstance(raw_msgs, list) and raw_msgs:
            eligible: list[dict[str, Any]] = []
            for rm in raw_msgs:
                if not isinstance(rm, dict):
                    continue
                msg_ts = (
                    parse_timestamp_ms(rm.get("originalarrivaltime"))
                    or parse_timestamp_ms(rm.get("composetime"))
                    or (int(rm["id"]) if str(rm.get("id") or "").isdigit() else None)
                )
                if msg_ts is not None and msg_ts < floor_ms:
                    reached_floor = True
                    continue
                eligible.append(rm)
            if eligible:
                stats = self.repo.ingest_raw_messages(
                    cid, account_id, self_mri, eligible, now_ms=now_ms
                )
                observed_mris.update(stats.get("observed_mris", []))

        meta = resp.get("_metadata") if isinstance(resp, dict) else None
        next_cursor = meta.get("backwardLink") if isinstance(meta, dict) else None
        final_cursor = _BACKFILL_DONE_SENTINEL if (not next_cursor or reached_floor) else str(next_cursor)
        self.repo.update_conversation_sync_progress(
            account_id,
            cid,
            backfill_cursor=final_cursor,
            backfill_floor_ms=floor_ms,
            now_ms=now_ms,
        )
        return True
