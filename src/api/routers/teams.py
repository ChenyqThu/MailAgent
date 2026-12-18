"""Microsoft Teams API routes — `/api/teams/*` (M1 read-only + settings + seen + media proxy).

Design invariants:
  - All endpoints require ``Depends(verify_cf_access)`` (CF Access JWT or local ephemeral token).
  - All JSON endpoints declare ``response_model=SuccessEnvelope[...]`` and return ``success_payload(...)``.
  - Zero raw SQL in this router (all queries delegated to ``src.teams.repository.TeamsRepository``).
  - Zero outbound network when ``enabled=False`` (Owner Decision D2).
  - Default ``POST /conversations/{id}/seen`` updates ``local_seen_through_id`` ONLY (Owner Decision D3);
    bridge ``PUT .../read-horizon`` is invoked ONLY when ``syncToTeams=True`` or ``autoMarkReadOnView=True``.
  - Message HTML is sanitized and all remote AMS image ``src`` URLs are rewritten to
    ``/api/teams/media/{attachment_id}`` so the renderer never sees raw AMS URLs or tokens.
  - ``GET /api/teams/media/{attachment_id}`` is an authenticated ID-only media proxy (never arbitrary URLs),
    caches in ``<DATA_ROOT>/teams_media/`` with ``AttachmentStore.sanitize_filename`` + LRU cap,
    and returns HTTP 410 Gone for deleted/tombstoned attachments (``cache_state == 'gone'``).
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import inspect
import json
import logging
import mimetypes
import os
import re
import secrets
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional, Sequence
from urllib.parse import quote, urlparse

from bs4 import BeautifulSoup, NavigableString, Tag
from fastapi import APIRouter, Body, Depends, Query, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import ValidationError

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.deps import get_repository, get_settings
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.teams import (
    TeamsAccountSummaryDto,
    TeamsActivityBody,
    TeamsActivityData,
    TeamsAddMembersBody,
    TeamsAttachmentDto,
    TeamsAttachmentReadBody,
    TeamsAttachmentReadData,
    TeamsAttachmentStageBody,
    TeamsAttachmentStageData,
    TeamsAttachmentStageExistingBody,
    TeamsAttentionItemDto,
    TeamsAttentionListData,
    TeamsAttentionSnoozeBody,
    TeamsAvatarMemberDto,
    TeamsChannelDto,
    TeamsChannelFollowBody,
    TeamsChannelFollowData,
    TeamsChannelListData,
    TeamsContactActivityConversationDto,
    TeamsContactActivityData,
    TeamsContactDensityItemDto,
    TeamsContactDensityListData,
    TeamsContactSuggestionCreatedDto,
    TeamsContactSuggestionsSyncBody,
    TeamsContactSuggestionsSyncData,
    TeamsConversationDetailData,
    TeamsConversationFilter,
    TeamsConversationListData,
    TeamsConversationMemberDto,
    TeamsConversationMembersData,
    TeamsConversationPolicyBody,
    TeamsConversationPolicyData,
    TeamsConversationSummaryDto,
    TeamsDeleteMessageData,
    TeamsDigestGenerateBody,
    TeamsDigestItemDto,
    TeamsDigestListData,
    TeamsDraftBody,
    TeamsDraftData,
    TeamsEnsureOneOnOneBody,
    TeamsEnsureOneOnOneData,
    TeamsLibraryProvenanceDto,
    TeamsLibraryRefData,
    TeamsMarkSeenBody,
    TeamsMarkSeenData,
    TeamsMeetingByEventData,
    TeamsMeetingContextData,
    TeamsMeetingContextEventDto,
    TeamsMeetingLinkCreateBody,
    TeamsMeetingLinkDto,
    TeamsMeetingSyncBody,
    TeamsMeetingSyncData,
    TeamsMeetingUnlinkBody,
    TeamsMeetingUnlinkData,
    TeamsMessageDto,
    TeamsMessageMentionDto,
    TeamsMessagesListData,
    TeamsOutboundAttachmentDto,
    TeamsOutboundItemDto,
    TeamsOutboundListData,
    TeamsOutboundMentionDto,
    TeamsOutboundPreflightBody,
    TeamsOutboundPreflightData,
    TeamsOutboundRetryBody,
    TeamsPeopleSearchData,
    TeamsPersonSuggestionDto,
    TeamsProposalApproveBody,
    TeamsProposalApproveData,
    TeamsProposalCreateBody,
    TeamsQueueDepthDto,
    TeamsSaveToLibraryData,
    TeamsSearchData,
    TeamsSearchHitDto,
    TeamsSendApprovedBody,
    TeamsSendApprovedData,
    TeamsSendBody,
    TeamsSettingsBody,
    TeamsSettingsData,
    TeamsStatusData,
    TeamsSyncNowData,
    TeamsSyncProgressDto,
    TeamsTranscriptDetailData,
    TeamsTranscriptEntryDto,
    TeamsTranscriptSummaryDto,
    TeamsTranscriptSyncBody,
    TeamsTranscriptSyncData,
    TeamsWatchBody,
    TeamsWatchData,
)
from src.repository.attachment_store import AttachmentStore
from src.teams.constants import DEFAULT_TEAMS_DIGEST_MODEL, PERSON_RESOLVE_BATCH_SIZE
from src.teams.outbound_files import (
    MAX_TEAMS_ATTACHMENT_BYTES,
    ensure_conversation_accepts,
    retain_proposal_files,
)
from src.teams.public_sanitize import (
    clean_teams_public_label,
    is_sensitive_teams_url,
    redact_teams_sensitive_urls,
)

if TYPE_CHECKING:
    from src.config import Config
    from src.repository import EmailRepository
    from src.teams.bridge_client import TeamsBridgeClient
    from src.teams.contacts_projection import TeamsContactProjection
    from src.teams.meetings import TeamsMeetingLinker
    from src.teams.outbound import TeamsOutboundStore
    from src.teams.repository import TeamsRepository
    from src.teams.transcripts import TeamsTranscriptService

logger = logging.getLogger("mailagent.api.teams")

router = APIRouter(
    prefix="/api/teams",
    tags=["teams"],
    dependencies=[Depends(verify_cf_access)],
)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

DEFAULT_MEDIA_CACHE_MAX_BYTES = 512 * 1024 * 1024  # 512 MiB LRU cap
MAX_MEDIA_FILE_BYTES = 25 * 1024 * 1024  # 25 MiB single file cap
DEFAULT_SEND_UNDO_SECONDS = 10
_STREAM_CHUNK = 64 * 1024
_DEFAULT_MIME = "application/octet-stream"

_SAFE_MEDIA_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "private, max-age=86400",
}

_DANGEROUS_HTML_TAGS = frozenset(
    {
        "script",
        "style",
        "iframe",
        "object",
        "embed",
        "applet",
        "form",
        "input",
        "button",
        "textarea",
        "select",
        "svg",
        "math",
        "meta",
        "link",
        "base",
        "noscript",
    }
)

_ALLOWED_HTML_TAGS = frozenset(
    {
        "p",
        "br",
        "b",
        "strong",
        "i",
        "em",
        "u",
        "s",
        "del",
        "mark",
        "strike",
        "code",
        "pre",
        "blockquote",
        "ul",
        "ol",
        "li",
        "a",
        "img",
        "span",
        "div",
        "table",
        "thead",
        "tbody",
        "tr",
        "th",
        "td",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "hr",
        "readonly",
    }
)

_GLOBAL_SAFE_ATTRS = frozenset(
    {"class", "title", "alt", "itemtype", "itemscope", "itemid", "itemprop"}
)

_AMS_OBJECT_ID_RE = re.compile(r"/v1/objects/([^/?#]+)")

_media_fetch_locks: dict[int, asyncio.Lock] = {}


def _get_media_lock(attachment_id: int) -> asyncio.Lock:
    lock = _media_fetch_locks.get(attachment_id)
    if lock is None:
        lock = asyncio.Lock()
        _media_fetch_locks[attachment_id] = lock
    return lock


# ---------------------------------------------------------------------------
# FastAPI Dependencies (lazy imports + cleanly overridable in tests)
# ---------------------------------------------------------------------------


def get_teams_repo(cfg: "Config" = Depends(get_settings)) -> "TeamsRepository":
    """Return a TeamsRepository backed by `<dirname(sync_store.db)>/teams_store.db`."""
    from src.teams.db import teams_db_for
    from src.teams.repository import TeamsRepository

    db_path = teams_db_for(cfg.sync_store_db_path)
    return TeamsRepository(db_path, sync_store_db_path=cfg.sync_store_db_path)


async def get_teams_bridge_client(cfg: "Config" = Depends(get_settings)):
    """Yield a TeamsBridgeClient targeting loopback bridge port and close on teardown."""
    from src.teams.bridge_client import TeamsBridgeClient

    port = int(getattr(cfg, "teams_bridge_port", 18790) or 18790)
    client = TeamsBridgeClient(port=port)
    try:
        yield client
    finally:
        await client.aclose()


def get_teams_bridge_factory(cfg: "Config" = Depends(get_settings)):
    """Return a factory creating an independent TeamsBridgeClient for background sync tasks."""
    from src.teams.bridge_client import TeamsBridgeClient

    port = int(getattr(cfg, "teams_bridge_port", 18790) or 18790)
    return lambda: TeamsBridgeClient(port=port)


def get_teams_media_dir(cfg: "Config" = Depends(get_settings)) -> Path:
    """Resolve `<DATA_ROOT>/teams_media/` (never leaks outside DATA_ROOT)."""
    sync_path = getattr(cfg, "sync_store_db_path", None)
    if sync_path:
        parent = Path(sync_path).resolve().parent
        # In prod `sync_store_db_path` is `<DATA_ROOT>/data/sync_store.db` -> `<DATA_ROOT>/teams_media/`.
        # In tests with `tmp_path/sync_store.db`, keep media under `tmp_path/teams_media/`.
        base_root = parent.parent if parent.name == "data" else parent
        media_dir = base_root / "teams_media"
    else:
        from src.config import _resolve_data_root

        media_dir = Path(_resolve_data_root()).resolve() / "teams_media"
    media_dir.mkdir(parents=True, exist_ok=True)
    return media_dir


def get_teams_media_cache_cap() -> int:
    """Return LRU cache size cap in bytes (overridable in tests)."""
    return DEFAULT_MEDIA_CACHE_MAX_BYTES


def get_teams_outbound_store(cfg: "Config" = Depends(get_settings)) -> "TeamsOutboundStore":
    """Return a TeamsOutboundStore backed by `<dirname(sync_store.db)>/teams_store.db`."""
    from src.teams.db import teams_db_for
    from src.teams.outbound import TeamsOutboundStore

    db_path = teams_db_for(cfg.sync_store_db_path)
    return TeamsOutboundStore(db_path)


def get_teams_meeting_linker(
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> "TeamsMeetingLinker":
    """Return a TeamsMeetingLinker reading `sync_store.db` read-only for `calendar_event`."""
    from src.teams.meetings import TeamsMeetingLinker

    return TeamsMeetingLinker(repo, sync_store_db_path=cfg.sync_store_db_path)


def get_teams_digest_engine(
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Return a TeamsDigestEngine backed by `teams_store.db` + optional `sync_store.db`."""
    from src.teams.digest import TeamsDigestEngine

    return TeamsDigestEngine(repo, sync_store_db_path=str(cfg.sync_store_db_path), cfg=cfg)


def _optional_library_service(sync_store_db_path: str, *, create_if_missing: bool = False) -> Any:
    try:
        from src.library.db import resolve_library_db_path, resolve_library_root
        from src.library.service import LibraryService

        lib_db = resolve_library_db_path(sync_store_db_path)
        if not create_if_missing and not Path(lib_db).is_file():
            return None
        return LibraryService(lib_db, resolve_library_root(sync_store_db_path), sync_store_db_path)
    except Exception:  # noqa: BLE001 — optional projection
        return None


def get_teams_transcript_service(
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> "TeamsTranscriptService":
    """Return a TeamsTranscriptService (lazy read-only Library lookup unless syncing)."""
    from src.teams.transcripts import TeamsTranscriptService

    lib_svc = _optional_library_service(str(cfg.sync_store_db_path), create_if_missing=False)
    return TeamsTranscriptService(
        repo,
        library_service=lib_svc,
        sync_store_db_path=str(cfg.sync_store_db_path),
    )


def get_teams_contact_projection(
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> "TeamsContactProjection":
    """Return a TeamsContactProjection over `teams_store.db` + `sync_store.db`."""
    from src.teams.contacts_projection import TeamsContactProjection

    return TeamsContactProjection(repo, sync_store_db_path=str(cfg.sync_store_db_path))


def get_teams_attachment_library_service(
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Lazy-import and construct `TeamsAttachmentLibraryService` (M6)."""
    try:
        from src.teams.attachments_library import TeamsAttachmentLibraryService
    except ImportError as exc:
        raise APIError(
            "E_NOT_IMPLEMENTED",
            "Teams attachment library service is not available",
            http_status=501,
            source="sqlite",
        ) from exc

    lib_svc = _optional_library_service(str(cfg.sync_store_db_path), create_if_missing=True)
    if lib_svc is None:
        raise APIError(
            "E_INVALID_STATE",
            "Library service is unavailable",
            http_status=503,
            source="sqlite",
        )
    return TeamsAttachmentLibraryService(repo, bridge, lib_svc)


# ---------------------------------------------------------------------------
# Internal Helpers (settings, deep links, HTML sanitizer, media streaming)
# ---------------------------------------------------------------------------


def _parse_bool_str(val: Optional[str], default: bool) -> bool:
    if val is None:
        return default
    lowered = str(val).strip().lower()
    if lowered in ("1", "true", "yes", "on"):
        return True
    if lowered in ("0", "false", "no", "off"):
        return False
    return default


def _parse_int_str(val: Optional[str], default: Optional[int]) -> Optional[int]:
    if val is None or str(val).strip() == "" or str(val).strip().lower() == "null":
        return default
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _read_runtime_settings(repo: "TeamsRepository", cfg: "Config") -> dict[str, Any]:
    """Merge persisted runtime overrides in `teams_sync_state` over static `Config` defaults."""
    cfg_enabled = bool(getattr(cfg, "teams_enabled", False))
    cfg_writeback = bool(getattr(cfg, "teams_read_writeback", False))
    cfg_retention = getattr(cfg, "teams_retention_days", None)

    enabled_raw = repo.get_sync_state("teams.enabled")
    paused_raw = repo.get_sync_state("teams.sync_paused")
    auto_read_raw = repo.get_sync_state("teams.auto_mark_read_on_view")
    layout_raw = repo.get_sync_state("teams.message_layout")
    retention_raw = repo.get_sync_state("teams.retention_days")
    digest_enabled_raw = repo.get_sync_state("teams.digest_enabled")
    digest_model_raw = repo.get_sync_state("teams.digest_model")

    enabled = _parse_bool_str(enabled_raw, cfg_enabled)
    sync_paused = _parse_bool_str(paused_raw, False)
    auto_mark_read_on_view = _parse_bool_str(auto_read_raw, cfg_writeback)
    layout_str = str(layout_raw or "split").strip().lower()
    message_layout = "left" if layout_str == "left" else "split"
    digest_enabled = _parse_bool_str(digest_enabled_raw, False)
    digest_model = str(digest_model_raw or "").strip() or DEFAULT_TEAMS_DIGEST_MODEL
    if retention_raw is not None:
        retention_days = (
            None
            if str(retention_raw).strip().lower() in ("", "none", "null")
            else _parse_int_str(retention_raw, cfg_retention)
        )
    else:
        retention_days = cfg_retention

    return {
        "enabled": enabled,
        "sync_paused": sync_paused,
        "auto_mark_read_on_view": auto_mark_read_on_view,
        "message_layout": message_layout,
        "retention_days": retention_days,
        "digest_enabled": digest_enabled,
        "digest_model": digest_model,
        "bridge_port": int(getattr(cfg, "teams_bridge_port", 18790) or 18790),
    }


def _check_legacy_dir_exists() -> bool:
    """Check whether legacy `~/.teams-mcp-server/` exists on disk (never reads/writes it)."""
    try:
        return Path("~/.teams-mcp-server").expanduser().is_dir()
    except OSError:
        return False


def _build_teams_web_url(
    conversation_id: str,
    *,
    chat_type: Optional[str] = None,
    message_id: Optional[int] = None,
    thread_root_id: Optional[int] = None,
    tenant_id: Optional[str] = None,
    team_id: Optional[str] = None,
    display_name: Optional[str] = None,
) -> Optional[str]:
    if not conversation_id:
        return None
    enc_conv = quote(conversation_id, safe="")
    if chat_type == "channel" or "@thread.tacv2" in conversation_id:
        root_or_msg = thread_root_id or message_id
        if root_or_msg is not None:
            url = f"https://teams.microsoft.com/l/message/{enc_conv}/{root_or_msg}"
            params: list[str] = []
            if tenant_id:
                params.append(f"tenantId={quote(tenant_id, safe='')}")
            if team_id:
                params.append(f"groupId={quote(team_id, safe='')}")
            if message_id is not None and thread_root_id is not None:
                params.append(f"parentMessageId={thread_root_id}")
            return f"{url}?{'&'.join(params)}" if params else url
        enc_name = quote(display_name or "channel", safe="")
        url = f"https://teams.microsoft.com/l/channel/{enc_conv}/{enc_name}"
        if team_id:
            url = f"{url}?groupId={quote(team_id, safe='')}"
        return url

    base = f"https://teams.microsoft.com/l/chat/{enc_conv}/0"
    if message_id is not None:
        return f"{base}?messageId={message_id}"
    return base


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _parse_json_field(raw: Any, fallback: Any) -> Any:
    if raw is None:
        return fallback
    if isinstance(raw, (list, dict)):
        return raw
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return fallback
        try:
            return json.loads(stripped)
        except ValueError:
            return fallback
    return fallback


def _extract_ams_object_id(url: str) -> Optional[str]:
    m = _AMS_OBJECT_ID_RE.search(url)
    return m.group(1) if m else None


def sanitize_teams_html(
    content_html: Optional[str],
    attachments: list[dict[str, Any]] | list[Any],
    *,
    deleted_at_ms: Optional[int] = None,
    mentions: Sequence[Any] = (),
    self_mri: Optional[str] = None,
    mentions_me: bool = False,
) -> Optional[str]:
    """Sanitize raw Teams HTML and rewrite remote AMS image URLs to `/api/teams/media/{id}`."""
    if deleted_at_ms is not None or not content_html:
        return None

    from src.teams.normalizer import normalize_mri as _norm_mri

    norm_self_mri = _norm_mri(self_mri) if self_mri else None
    mention_by_ordinal: dict[int, dict[str, Any]] = {}
    for m in mentions or ():
        ord_raw = _get(m, "ordinal")
        if ord_raw is not None:
            try:
                mention_by_ordinal[int(ord_raw)] = {
                    "mention_type": str(_get(m, "mention_type") or _get(m, "mentionType") or "person"),
                    "target_mri": _norm_mri(_get(m, "target_mri") or _get(m, "targetMri")),
                    "display_text": str(_get(m, "display_text") or _get(m, "displayText") or ""),
                }
            except (TypeError, ValueError):
                pass

    url_to_att_id: dict[str, int] = {}
    object_id_to_att_id: dict[str, int] = {}
    for att in attachments:
        att_id = _get(att, "id")
        if att_id is None:
            continue
        ref = _parse_json_field(_get(att, "remote_ref_json") or _get(att, "remote_ref"), {})
        if isinstance(ref, dict):
            raw_url = ref.get("url")
            if isinstance(raw_url, str) and raw_url:
                url_to_att_id[raw_url] = int(att_id)
                url_to_att_id[raw_url.split("?", 1)[0]] = int(att_id)
                obj_from_url = _extract_ams_object_id(raw_url)
                if obj_from_url:
                    object_id_to_att_id[obj_from_url] = int(att_id)
            obj_id = ref.get("objectId")
            if isinstance(obj_id, str) and obj_id:
                object_id_to_att_id[obj_id] = int(att_id)

    soup = BeautifulSoup(content_html, "html.parser")

    # 1. Remove dangerous tags completely
    for tag in list(soup.find_all(True)):
        if not isinstance(tag, Tag):
            continue
        name = (tag.name or "").lower()
        if name in _DANGEROUS_HTML_TAGS:
            tag.decompose()

    # 1b. Convert Teams schema.skype.com/Mention spans and <at> elements into styled mention pills
    for tag in list(soup.find_all(True)):
        if not isinstance(tag, Tag) or tag.parent is None:
            continue
        name = (tag.name or "").lower()
        itemtype = str(tag.get("itemtype") or "").lower()
        if tag.name == "readonly" and "schema.skype.com/mention" in itemtype:
            continue
        is_mention_tag = (
            (name == "span" and "schema.skype.com/mention" in itemtype)
            or name == "at"
        )
        if not is_mention_tag:
            continue
        txt = tag.get_text(" ", strip=True)
        if not txt:
            continue
        is_me = False
        raw_itemid = tag.get("itemid")
        matched_m: Optional[dict[str, Any]] = None
        if raw_itemid is not None:
            try:
                matched_m = mention_by_ordinal.get(int(str(raw_itemid).strip()))
            except (TypeError, ValueError):
                matched_m = None
        if matched_m is not None:
            mtype = str(matched_m.get("mention_type") or "person")
            tmri = matched_m.get("target_mri")
            if mtype in ("everyone", "team", "channel"):
                is_me = True
            elif norm_self_mri and tmri and norm_self_mri == tmri:
                is_me = True
        elif mentions_me and len(mention_by_ordinal) <= 1:
            is_me = True

        mention_span = soup.new_tag("span")
        mention_span.attrs = {
            "class": "teams-mention",
            "data-teams-mention": "1",
            "data-teams-mention-me": "1" if is_me else "0",
        }
        display_label = txt if txt.startswith("@") else f"@{txt}"
        mention_span.string = redact_teams_sensitive_urls(display_label)
        tag.replace_with(mention_span)

    # 2. Process remaining tags: unwrap disallowed, sanitize attrs, rewrite <img>
    for tag in list(soup.find_all(True)):
        if not isinstance(tag, Tag) or tag.parent is None:
            continue
        name = (tag.name or "").lower()

        if name not in _ALLOWED_HTML_TAGS:
            tag.unwrap()
            continue

        if name == "span" and tag.get("data-teams-mention") == "1":
            tag.attrs = {
                "class": "teams-mention",
                "data-teams-mention": "1",
                "data-teams-mention-me": "1" if tag.get("data-teams-mention-me") == "1" else "0",
            }
            continue

        if name == "blockquote":
            itemtype = str(tag.get("itemtype") or "").lower()
            if "schema.skype.com/reply" in itemtype or tag.get("itemid") is not None:
                tag.decompose()
                continue
            cleaned_bq_attrs: dict[str, Any] = {}
            if "schema.skype.com/forward" in itemtype:
                cleaned_bq_attrs["data-teams-forward"] = "1"
            tag.attrs = cleaned_bq_attrs
            continue

        if name == "img":
            src = str(tag.get("src") or "").strip()
            alt = str(tag.get("alt") or "")
            itemtype = str(tag.get("itemtype") or "")

            if (
                itemtype == "http://schema.skype.com/Emoji"
                or "statics.teams.cdn.office.net" in src.lower()
            ):
                if alt:
                    tag.replace_with(NavigableString(alt))
                else:
                    tag.decompose()
                continue

            matched_id: Optional[int] = None
            if src:
                matched_id = url_to_att_id.get(src) or url_to_att_id.get(src.split("?", 1)[0])
                if matched_id is None:
                    obj_id = _extract_ams_object_id(src)
                    if obj_id:
                        matched_id = object_id_to_att_id.get(obj_id)

            if matched_id is None:
                # Never leak remote AMS URL or unproxied external URL to renderer
                if alt:
                    tag.replace_with(NavigableString(alt))
                else:
                    tag.replace_with(NavigableString("[图片]"))
                continue

            new_attrs: dict[str, Any] = {
                "src": f"/api/teams/media/{matched_id}",
                "loading": "lazy",
            }
            for safe_k in ("alt", "title", "width", "height"):
                val = tag.get(safe_k)
                if val is not None:
                    if safe_k in ("alt", "title") and isinstance(val, str):
                        cleaned_attr = redact_teams_sensitive_urls(val)
                        new_attrs[safe_k] = clean_teams_public_label(cleaned_attr, fallback="[图片]" if safe_k == "alt" else "")
                    else:
                        new_attrs[safe_k] = val
            tag.attrs = new_attrs
            continue

        # Generic allowed tag: keep only safe attributes
        cleaned_attrs: dict[str, Any] = {}
        drop_sensitive_link = False
        for attr_k, attr_v in list(tag.attrs.items()):
            k_lower = attr_k.lower()
            if k_lower.startswith("on") or k_lower == "style":
                continue
            if k_lower in _GLOBAL_SAFE_ATTRS:
                if k_lower in ("alt", "title") and isinstance(attr_v, str):
                    cleaned_attrs[attr_k] = redact_teams_sensitive_urls(attr_v)
                else:
                    cleaned_attrs[attr_k] = attr_v
            elif name == "a" and k_lower == "href":
                href = str(attr_v or "").strip()
                if is_sensitive_teams_url(href):
                    drop_sensitive_link = True
                    break
                scheme = urlparse(href).scheme.lower()
                if scheme in ("http", "https", "mailto"):
                    cleaned_attrs["href"] = href
                    cleaned_attrs["rel"] = "noopener noreferrer"
                    cleaned_attrs["target"] = "_blank"

        if drop_sensitive_link:
            inner_text = tag.get_text(" ", strip=True)
            safe_label = (
                "[Teams 链接]"
                if (not inner_text or is_sensitive_teams_url(inner_text))
                else redact_teams_sensitive_urls(inner_text)
            )
            tag.replace_with(NavigableString(safe_label))
            continue

        tag.attrs = cleaned_attrs

    for text_node in list(soup.find_all(string=True)):
        if isinstance(text_node, NavigableString):
            raw_txt = str(text_node)
            redacted_txt = redact_teams_sensitive_urls(raw_txt)
            if redacted_txt != raw_txt:
                text_node.replace_with(NavigableString(redacted_txt))

    return str(soup)


def _fallback_chat_title(chat_type: str) -> str:
    if chat_type == "notes":
        return "个人备忘"
    if chat_type == "meeting":
        return "未命名会议"
    if chat_type == "channel":
        return "未命名频道"
    if chat_type == "oneOnOne":
        return "私聊会话"
    return "未命名群聊"


def _conversation_to_dto(row: Any) -> TeamsConversationSummaryDto:
    account_id = str(_get(row, "account_id", ""))
    conv_id = str(_get(row, "conversation_id", ""))
    chat_type = str(_get(row, "chat_type", "group"))
    tenant_id = _get(row, "tenant_id")
    team_id = _get(row, "team_id")
    raw_name = (
        _get(row, "resolved_display_name")
        or _get(row, "display_name")
        or _get(row, "topic")
        or ""
    )
    display_name = clean_teams_public_label(
        str(raw_name),
        fallback=_fallback_chat_title(chat_type),
    )
    raw_topic = _get(row, "topic")
    topic = (
        clean_teams_public_label(str(raw_topic), fallback="") or None
        if raw_topic is not None
        else None
    )
    raw_team_name = _get(row, "team_name")
    team_name = (
        clean_teams_public_label(str(raw_team_name), fallback="") or None
        if raw_team_name is not None
        else None
    )
    raw_preview = _get(row, "last_message_preview")
    last_message_preview = (
        redact_teams_sensitive_urls(str(raw_preview)) if raw_preview is not None else None
    )
    member_count = int(_get(row, "member_count", 0) or 0)
    roster_known_raw = _get(row, "roster_known")
    has_verified_field = (
        ("roster_verified_at_ms" in row.keys())
        if hasattr(row, "keys")
        else hasattr(row, "roster_verified_at_ms")
    )
    if has_verified_field:
        from src.teams.send_guard import is_effective_roster_known  # noqa: PLC0415

        roster_known = is_effective_roster_known(row)
    else:
        roster_known = (
            bool(roster_known_raw)
            if roster_known_raw is not None
            else (chat_type == "notes" or member_count > 0)
        )

    peer_mri = _get(row, "peer_mri")
    avatar_source_url = _get(row, "avatar_source_url")
    avatar_url: Optional[str] = None
    if chat_type == "oneOnOne" and peer_mri:
        avatar_url = f"/api/teams/avatars/user?mri={quote(str(peer_mri), safe='')}"
    elif avatar_source_url:
        avatar_url = f"/api/teams/avatars/conversation/{quote(conv_id, safe='')}"

    raw_avatar_members = _get(row, "avatar_members") or []
    avatar_members = [
        TeamsAvatarMemberDto(
            mri=str(_get(m, "mri", "")),
            displayName=clean_teams_public_label(_get(m, "display_name"), fallback="") or None,
            avatarUrl=f"/api/teams/avatars/user?mri={quote(str(_get(m, 'mri', '')), safe='')}"
            if _get(m, "mri")
            else None,
        )
        for m in raw_avatar_members
        if _get(m, "mri")
    ]

    local_seen = _get(row, "local_seen_through_id")
    server_horizon = _get(row, "server_read_horizon_id")
    last_msg_id = _get(row, "last_message_id")
    watermark = max(int(local_seen or 0), int(server_horizon or 0))
    is_unread = bool(last_msg_id is not None and int(last_msg_id) > watermark)
    raw_draft = _get(row, "composer_draft")
    draft_str = str(raw_draft).strip() if raw_draft is not None else ""
    has_draft = bool(draft_str)
    draft_preview = re.sub(r"\s+", " ", draft_str)[:80] if has_draft else None

    return TeamsConversationSummaryDto(
        accountId=account_id,
        conversationId=conv_id,
        chatType=chat_type,  # type: ignore[arg-type]
        topic=topic,
        displayName=display_name,
        tenantId=tenant_id,
        teamId=team_id,
        teamName=team_name,
        hasExternalMembers=bool(_get(row, "has_external_members", 0)),
        memberCount=member_count,
        rosterKnown=roster_known,
        serverReadHorizonId=server_horizon,
        localSeenThroughId=local_seen,
        syncPolicyUser=_get(row, "sync_policy_user"),
        syncPolicyEffective=str(_get(row, "sync_policy_effective") or "mentions_only"),  # type: ignore[arg-type]
        aiPolicy=str(_get(row, "ai_policy") or "enabled"),  # type: ignore[arg-type]
        isMuted=bool(_get(row, "is_muted", 0)),
        isPinned=bool(_get(row, "is_pinned", 0)),
        isFavorite=bool(_get(row, "is_favorite", 0)),
        isUnread=is_unread,
        openAttentionCount=int(_get(row, "open_attention_count", 0) or 0),
        unreadMentionCount=int(_get(row, "unread_mention_count", 0) or 0),
        lastMessageId=last_msg_id,
        lastMessageAtMs=_get(row, "last_message_at_ms"),
        lastMessagePreview=last_message_preview,
        lastSyncedAtMs=_get(row, "last_synced_at_ms"),
        accessStatus=str(_get(row, "access_status") or "ok"),
        updatedAtMs=int(_get(row, "updated_at_ms", 0) or 0),
        teamsWebUrl=_build_teams_web_url(
            conv_id,
            chat_type=chat_type,
            tenant_id=tenant_id,
            team_id=team_id,
            display_name=display_name,
        ),
        avatarUrl=avatar_url,
        avatarMembers=avatar_members,
        hasDraft=has_draft,
        draftPreview=draft_preview,
    )


def _attachment_to_dto(
    att: Any,
    *,
    archived_info: Optional[dict[str, Any]] = None,
) -> TeamsAttachmentDto:
    att_id = int(_get(att, "id"))
    kind = str(_get(att, "kind", "file"))
    cache_state = str(_get(att, "cache_state") or "remote")
    media_url: Optional[str] = None
    if kind in ("image", "sticker", "recording") and cache_state != "gone":
        media_url = f"/api/teams/media/{att_id}"
    lib_file_id: Optional[int] = None
    lib_path: Optional[str] = None
    if isinstance(archived_info, dict) and archived_info.get("file_id") is not None:
        lib_file_id = int(archived_info["file_id"])
        raw_path = archived_info.get("virtual_path")
        lib_path = str(raw_path) if raw_path is not None else None
    raw_name = _get(att, "name")
    att_name = (
        clean_teams_public_label(str(raw_name), fallback="附件" if kind == "file" else "媒体")
        if raw_name is not None
        else None
    )
    return TeamsAttachmentDto(
        id=att_id,
        ordinal=int(_get(att, "ordinal", 0) or 0),
        kind=kind,  # type: ignore[arg-type]
        name=att_name,
        mime=_get(att, "mime"),
        sizeBytes=_get(att, "size_bytes"),
        cacheState=cache_state,  # type: ignore[arg-type]
        mediaUrl=media_url,
        libraryFileId=lib_file_id,
        libraryPath=lib_path,
    )


def _collect_message_attachment_ids(raw_items: list[Any]) -> list[int]:
    ids: list[int] = []
    for msg in raw_items:
        for att in _get(msg, "attachments") or []:
            att_id = _get(att, "id")
            if att_id is not None:
                ids.append(int(att_id))
        replies = _get(msg, "replies") or []
        if replies:
            ids.extend(_collect_message_attachment_ids(list(replies)))
    return ids


def _message_to_dto(
    msg: Any,
    *,
    chat_type: str,
    tenant_id: Optional[str] = None,
    team_id: Optional[str] = None,
    archived_map: Optional[dict[int, dict[str, Any]]] = None,
) -> TeamsMessageDto:
    raw_atts = _get(msg, "attachments") or []
    raw_mentions = _get(msg, "mentions") or []
    raw_replies = _get(msg, "replies") or []
    deleted_at_ms = _get(msg, "deleted_at_ms")
    acct_id_str = str(_get(msg, "account_id") or "")
    self_mri_derived = acct_id_str.split(":", 1)[1].strip() if ":" in acct_id_str else None
    mentions_me_val = bool(_get(msg, "mentions_me", 0))

    content_html = sanitize_teams_html(
        _get(msg, "content_html"),
        raw_atts,
        deleted_at_ms=deleted_at_ms,
        mentions=raw_mentions,
        self_mri=self_mri_derived,
        mentions_me=mentions_me_val,
    )

    mentions = [
        TeamsMessageMentionDto(
            ordinal=int(_get(m, "ordinal", 0) or 0),
            mentionType=str(_get(m, "mention_type", "person")),  # type: ignore[arg-type]
            targetMri=_get(m, "target_mri"),
            displayText=clean_teams_public_label(_get(m, "display_text"), fallback=""),
        )
        for m in raw_mentions
    ]
    attachments = [
        _attachment_to_dto(
            a,
            archived_info=(archived_map or {}).get(int(_get(a, "id")))
            if _get(a, "id") is not None
            else None,
        )
        for a in raw_atts
    ]

    reactions_parsed = _parse_json_field(_get(msg, "reactions_json"), [])
    if not isinstance(reactions_parsed, list):
        reactions_parsed = []

    replies_dto = [
        _message_to_dto(
            r,
            chat_type=chat_type,
            tenant_id=tenant_id,
            team_id=team_id,
            archived_map=archived_map,
        )
        for r in raw_replies
    ]

    conv_id = str(_get(msg, "conversation_id", ""))
    msg_id = int(_get(msg, "message_id"))
    thread_root_id = _get(msg, "thread_root_id")

    return TeamsMessageDto(
        id=int(_get(msg, "id")),
        accountId=str(_get(msg, "account_id", "")),
        conversationId=conv_id,
        messageId=msg_id,
        version=int(_get(msg, "version")),
        clientMessageId=_get(msg, "client_message_id"),
        threadRootId=thread_root_id,
        kind=str(_get(msg, "kind", "user")),  # type: ignore[arg-type]
        messageType=str(_get(msg, "message_type", "Text")),
        senderMri=_get(msg, "sender_mri"),
        senderName=clean_teams_public_label(_get(msg, "sender_name"), fallback="") or None,
        isFromMe=bool(_get(msg, "is_from_me", 0)),
        sentAtMs=int(_get(msg, "sent_at_ms")),
        editedAtMs=_get(msg, "edited_at_ms"),
        deletedAtMs=deleted_at_ms,
        subject=clean_teams_public_label(_get(msg, "subject"), fallback="") or None,
        importance=_get(msg, "importance"),
        contentText=redact_teams_sensitive_urls(str(_get(msg, "content_text") or "")),
        contentHtml=content_html,
        quotedMessageId=_get(msg, "quoted_message_id"),
        quotedPreview=(
            redact_teams_sensitive_urls(str(_get(msg, "quoted_preview")))
            if _get(msg, "quoted_preview") is not None
            else None
        ),
        mentionsMe=bool(_get(msg, "mentions_me", 0)),
        hasAttachments=bool(_get(msg, "has_attachments", 0)),
        mentions=mentions,
        attachments=attachments,
        reactions=reactions_parsed,
        replies=replies_dto,
        replyCount=len(replies_dto),
        teamsWebUrl=_build_teams_web_url(
            conv_id,
            chat_type=chat_type,
            message_id=msg_id,
            thread_root_id=thread_root_id,
            tenant_id=tenant_id,
            team_id=team_id,
        ),
    )


def _map_bridge_error(exc: Exception, *, default_msg: str = "Teams bridge error") -> APIError:
    """Convert TeamsBridgeError to clean APIError without leaking tokens or internal URLs."""
    code = str(getattr(exc, "code", "") or "").upper()
    status = int(getattr(exc, "http_status", 502) or 502)
    if code == "NOT_FOUND":
        return APIError("E_NOT_FOUND", "Teams resource not found", http_status=404, source="bridge")
    if code in ("FORBIDDEN", "HOST_NOT_ALLOWED"):
        return APIError("E_AUTH_FAILED", "Teams access forbidden", http_status=403, source="bridge")
    if code in ("AUTH_REQUIRED", "AUTH_EXPIRED", "REAUTH_REQUIRED"):
        return APIError(
            "E_AUTH_FAILED",
            "Teams authentication required",
            http_status=401,
            source="bridge",
        )
    if code == "SYNC_PAUSED":
        return APIError(
            "E_INVALID_STATE",
            "Teams sync is paused",
            http_status=503,
            source="bridge",
        )
    if code == "CIRCUIT_OPEN":
        return APIError(
            "E_DEPENDENCY",
            "Teams bridge circuit breaker is open",
            http_status=503,
            source="bridge",
        )
    if code == "THROTTLED":
        return APIError(
            "E_RATE_LIMITED",
            "Teams API rate limited",
            http_status=429,
            source="bridge",
        )
    if code == "TIMEOUT":
        return APIError("E_UPSTREAM", "Teams bridge request timed out", http_status=504, source="bridge")
    return APIError("E_UPSTREAM", default_msg, http_status=status if 400 <= status < 600 else 502, source="bridge")


def _map_attachment_read_error(exc: Exception) -> APIError:
    """Say why an attachment could not be read, so the model knows whether a retry helps."""
    code = str(getattr(exc, "code", "") or "").upper()
    status = int(getattr(exc, "http_status", 502) or 502)
    if status == 413:
        return _attachment_too_large_error()
    if code == "FORBIDDEN":
        return APIError(
            "E_AUTH_FAILED",
            "No permission to download this file: it was not shared with this account, or sharing ended",
            hint="Do not retry. Ask the user to request access from the sender.",
            http_status=403,
            source="bridge",
        )
    if code in ("NETWORK_ERROR", "TIMEOUT"):
        return APIError(
            "E_UPSTREAM",
            "Temporary connection problem while downloading the Teams attachment",
            hint="Retry the same call once.",
            http_status=504 if code == "TIMEOUT" else 502,
            source="bridge",
        )
    return _map_bridge_error(exc, default_msg="failed to read Teams attachment")


def _attachment_too_large_error() -> APIError:
    from src.library.constants import UPLOAD_MAX_BYTES

    return APIError(
        "E_INVALID_ARG",
        f"Teams attachment is larger than the {UPLOAD_MAX_BYTES // (1024 * 1024)} MB read limit",
        hint="Do not retry. Ask the user to open it in Teams or share a smaller file.",
        http_status=413,
        source="bridge",
    )


_DATA_URI_RE = re.compile(r"data:[\w.+/-]*(?:;[\w=.+-]+)*;base64,[A-Za-z0-9+/=]{200,}")
_HTML_STYLE_RE = re.compile(r"<style\b[^>]*>.*?</style\s*>", re.IGNORECASE | re.DOTALL)


def _compact_markup_source(text: str, kind: str) -> tuple[str, bool]:
    """Drop CSS and base64 payloads, which can be 95% of an exported HTML page and carry no content.

    Scripts stay: single-page exports keep their actual text in them.
    """
    compact = _HTML_STYLE_RE.sub("", text) if kind == "html" else text
    compact = _DATA_URI_RE.sub("data:[embedded data omitted]", compact)
    return compact, len(compact) != len(text)


# ---------------------------------------------------------------------------
# Media Proxy Helpers (path-traversal guard, atomic write, streaming, LRU)
# ---------------------------------------------------------------------------


def _resolve_guarded_media_path(media_root: Path, cache_path: str) -> Path:
    """Ensure `cache_path` stays strictly inside `media_root` (path-traversal guard)."""
    base = media_root.resolve()
    p = Path(cache_path)
    resolved = (p if p.is_absolute() else base / p).resolve()
    if resolved == base or not resolved.is_relative_to(base):
        raise APIError(
            "E_AUTH_FAILED",
            "media cache path escapes allowed storage root",
            http_status=403,
            source="sqlite",
        )
    return resolved


def _iter_file_range(path: Path, start: int, length: int):
    if length <= 0:
        return
    with open(path, "rb") as fh:
        if start:
            fh.seek(start)
        remaining = length
        while remaining > 0:
            chunk = fh.read(min(_STREAM_CHUNK, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def _content_disposition(filename: Optional[str]) -> str:
    name = AttachmentStore.sanitize_filename(filename or "media")
    ascii_name = re.sub(
        r'[\x00-\x1f\x7f"\\/]', "_", name.encode("ascii", "ignore").decode("ascii")
    )
    if not ascii_name:
        ascii_name = "media"
    utf8_name = quote(name, safe="")
    return f"inline; filename=\"{ascii_name}\"; filename*=UTF-8''{utf8_name}"


def _write_media_atomic(media_root: Path, attachment_id: int, filename: str, payload: bytes) -> tuple[str, Path, str]:
    """Write fetched media bytes atomically under `<DATA_ROOT>/teams_media/<attachment_id>/<safe_name>`."""
    safe_name = AttachmentStore.sanitize_filename(filename)
    att_dir = (media_root / str(attachment_id)).resolve()
    base = media_root.resolve()
    if not att_dir.is_relative_to(base):
        raise APIError("E_AUTH_FAILED", "invalid media directory", http_status=403, source="sqlite")
    att_dir.mkdir(parents=True, exist_ok=True)

    target = (att_dir / safe_name).resolve()
    if not target.is_relative_to(base):
        raise APIError("E_AUTH_FAILED", "invalid media target path", http_status=403, source="sqlite")
    tmp_path = att_dir / f".tmp.{os.getpid()}.{secrets.token_hex(6)}"
    with open(tmp_path, "wb") as fh:
        fh.write(payload)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp_path, target)

    sha256 = hashlib.sha256(payload).hexdigest()
    return str(target), target, sha256


# ---------------------------------------------------------------------------
# Routes: Status & Settings
# ---------------------------------------------------------------------------


_STALE_PROGRESS_MS = 120_000
_ACTIVE_SYNC_COALESCE_MS = 45_000
_manual_sync_lock = asyncio.Lock()
_active_sync_tasks: set[asyncio.Task[Any]] = set()


def _parse_sync_progress(repo: "TeamsRepository", now_ms: Optional[int] = None) -> Optional[TeamsSyncProgressDto]:
    raw = repo.get_sync_state("teams.sync_progress_json")
    if not raw:
        return None
    parsed = _parse_json_field(raw, None)
    if not isinstance(parsed, dict):
        return None
    try:
        dto = TeamsSyncProgressDto(**parsed)
    except ValidationError:
        return None
    ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
    if (
        dto.phase in ("discovering", "syncing_messages", "backfilling")
        and dto.updatedAtMs is not None
        and (ts - dto.updatedAtMs) > _STALE_PROGRESS_MS
    ):
        dto = dto.model_copy(update={"phase": "idle"})
    return dto


@router.get(
    "/status",
    response_model=SuccessEnvelope[TeamsStatusData],
    response_model_exclude_unset=True,
)
async def get_teams_status(
    request: Request,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Return Teams integration status. Zero outbound network when ``enabled=False`` (D2)."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    account_row = await asyncio.to_thread(repo.get_primary_account)
    account_id = _get(account_row, "account_id") if account_row else None
    attention_count = await asyncio.to_thread(repo.count_open_attention, account_id)
    conversation_count = (
        await asyncio.to_thread(repo.count_conversations, account_id) if account_id else 0
    )
    legacy_exists = await asyncio.to_thread(_check_legacy_dir_exists)
    sync_progress = await asyncio.to_thread(_parse_sync_progress, repo)

    connected = False
    auth_state = str(_get(account_row, "auth_state") or "disconnected") if account_row else "disconnected"
    circuit_state = "CLOSED"
    circuit_reset_at_ms: Optional[int] = None
    queue_depth: Optional[TeamsQueueDepthDto] = None
    interactive_auth_at_ms: Optional[int] = None
    auth_expires_at_ms: Optional[int] = None
    auth_days_left: Optional[float] = None
    last_sync_at_ms = _parse_int_str(
        await asyncio.to_thread(repo.get_sync_state, "teams.last_sync_at_ms"),
        None,
    )

    account_dto: Optional[TeamsAccountSummaryDto] = None
    if account_row is not None:
        account_dto = TeamsAccountSummaryDto(
            accountId=str(_get(account_row, "account_id")),
            tenantId=str(_get(account_row, "tenant_id")),
            userMri=str(_get(account_row, "user_mri")),
            email=_get(account_row, "email"),
            displayName=_get(account_row, "display_name"),
            region=_get(account_row, "region"),
            teamsBaseUrl=_get(account_row, "teams_base_url"),
            authState=str(_get(account_row, "auth_state") or "unknown"),
            lastRefreshAtMs=_get(account_row, "last_refresh_at_ms"),
        )

    sync_paused = bool(runtime["sync_paused"])

    # D2 invariant: ZERO bridge/network calls when disabled
    if runtime["enabled"]:
        try:
            health = await bridge.get_health()
            if isinstance(health, dict):
                connected = health.get("status") == "ok"
                if health.get("authState"):
                    auth_state = str(health["authState"])
                if "syncPaused" in health:
                    sync_paused = bool(health["syncPaused"])
                if health.get("circuitState"):
                    circuit_state = str(health["circuitState"])
                circuit_reset_at_ms = health.get("circuitResetAtMs")
                if isinstance(health.get("interactiveAuthAtMs"), (int, float)):
                    interactive_auth_at_ms = int(health["interactiveAuthAtMs"])
                if isinstance(health.get("authExpiresAtMs"), (int, float)):
                    auth_expires_at_ms = int(health["authExpiresAtMs"])
                if isinstance(health.get("authDaysLeft"), (int, float)):
                    auth_days_left = float(health["authDaysLeft"])
                qd = health.get("queueDepth")
                if isinstance(qd, dict):
                    queue_depth = TeamsQueueDepthDto(
                        p0=int(qd.get("p0", 0) or 0),
                        p1=int(qd.get("p1", 0) or 0),
                        p2=int(qd.get("p2", 0) or 0),
                    )
                b_acc = health.get("account")
                if str(health.get("authState") or "").upper() == "AUTH_REQUIRED":
                    await asyncio.to_thread(repo.disconnect_all_accounts)
                    account_dto = None
                    attention_count = 0
                    conversation_count = 0
                elif account_dto is None and isinstance(b_acc, dict) and b_acc.get("userMri"):
                    tenant_id = str(b_acc.get("tenantId") or "")
                    user_mri = str(b_acc.get("userMri") or "")
                    account_dto = TeamsAccountSummaryDto(
                        accountId=f"{tenant_id}:{user_mri}" if tenant_id else user_mri,
                        tenantId=tenant_id,
                        userMri=user_mri,
                        email=b_acc.get("email"),
                        displayName=b_acc.get("displayName"),
                        region=b_acc.get("region"),
                        teamsBaseUrl=None,
                        authState=auth_state,
                        lastRefreshAtMs=health.get("lastRefreshAtMs"),
                    )
        except Exception as exc:  # noqa: BLE001 — bridge unreachable -> offline connected=False
            logger.debug(f"[teams] bridge health check failed (offline): {exc.__class__.__name__}")
            connected = False

        if connected:
            try:
                auth_status = await bridge.get_auth_status()
                if isinstance(auth_status, dict):
                    if "legacyDirExists" in auth_status:
                        legacy_exists = bool(auth_status["legacyDirExists"])
                    if interactive_auth_at_ms is None and isinstance(auth_status.get("interactiveAuthAtMs"), (int, float)):
                        interactive_auth_at_ms = int(auth_status["interactiveAuthAtMs"])
                    if auth_expires_at_ms is None and isinstance(auth_status.get("authExpiresAtMs"), (int, float)):
                        auth_expires_at_ms = int(auth_status["authExpiresAtMs"])
                    if auth_days_left is None and isinstance(auth_status.get("authDaysLeft"), (int, float)):
                        auth_days_left = float(auth_status["authDaysLeft"])
            except Exception:  # noqa: BLE001 — optional enrichment
                pass

    data = TeamsStatusData(
        enabled=bool(runtime["enabled"]),
        connected=connected,
        authState=auth_state,
        syncPaused=sync_paused,
        circuitState=circuit_state,
        circuitResetAtMs=circuit_reset_at_ms,
        autoMarkReadOnView=bool(runtime["auto_mark_read_on_view"]),
        messageLayout=runtime["message_layout"],
        retentionDays=runtime["retention_days"],
        digestEnabled=bool(runtime["digest_enabled"]),
        digestModel=str(runtime["digest_model"]),
        account=account_dto,
        attentionCount=int(attention_count or 0),
        conversationCount=int(conversation_count or 0),
        legacyDirExists=legacy_exists,
        lastSyncAtMs=last_sync_at_ms,
        syncProgress=sync_progress,
        interactiveAuthAtMs=interactive_auth_at_ms,
        authExpiresAtMs=auth_expires_at_ms,
        authDaysLeft=auth_days_left,
        bridgePort=runtime["bridge_port"],
        queueDepth=queue_depth,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/sync",
    response_model=SuccessEnvelope[TeamsSyncNowData],
    response_model_exclude_unset=True,
)
async def trigger_teams_sync(
    request: Request,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge_factory: Any = Depends(get_teams_bridge_factory),
) -> Any:
    """Trigger an immediate background Teams sync cycle (zero outbound when disabled/paused)."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError(
            "E_INVALID_STATE",
            "Teams integration is disabled",
            http_status=409,
            source="sqlite",
        )
    if runtime["sync_paused"]:
        raise APIError(
            "E_INVALID_STATE",
            "Teams sync is paused",
            http_status=409,
            source="sqlite",
        )

    now_ms = int(time.time() * 1000)
    async with _manual_sync_lock:
        current = await asyncio.to_thread(_parse_sync_progress, repo, now_ms)
        if (
            current is not None
            and current.phase in ("discovering", "syncing_messages", "backfilling")
            and current.updatedAtMs is not None
            and (now_ms - current.updatedAtMs) < _ACTIVE_SYNC_COALESCE_MS
        ):
            return success_payload(
                TeamsSyncNowData(
                    triggered=False,
                    alreadyRunning=True,
                    syncProgress=current,
                ).model_dump(),
                request=request,
                source="sqlite",
            )

        initial_progress = TeamsSyncProgressDto(
            phase="discovering",
            startedAtMs=now_ms,
            updatedAtMs=now_ms,
            conversationsTotal=0,
            conversationsSynced=0,
            messagesSynced=0,
        )
        await asyncio.to_thread(
            repo.set_sync_state,
            "teams.sync_progress_json",
            json.dumps(initial_progress.model_dump(), ensure_ascii=False),
            now_ms=now_ms,
        )

        from src.teams.sync_worker import TeamsSyncWorker

        bg_bridge = bridge_factory()
        worker = TeamsSyncWorker(
            cfg=cfg,
            repo=repo,
            bridge=bg_bridge,
            lazy_people_resolver=True,
        )

        async def _run_sync() -> None:
            try:
                await worker.run_once(show_discovering=True)
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"[teams] on-demand sync failed: {exc}")
            finally:
                await bg_bridge.aclose()

        task = asyncio.create_task(_run_sync())
        _active_sync_tasks.add(task)
        task.add_done_callback(_active_sync_tasks.discard)

    return success_payload(
        TeamsSyncNowData(
            triggered=True,
            alreadyRunning=False,
            syncProgress=initial_progress,
        ).model_dump(),
        request=request,
        source="sqlite",
    )


@router.put(
    "/activity",
    response_model=SuccessEnvelope[TeamsActivityData],
)
async def report_teams_activity(
    body: TeamsActivityBody,
    request: Request,
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Record what the user is looking at; the sync worker picks its poll interval from it."""
    from src.teams.constants import ACTIVITY_SYNC_STATE_KEY  # noqa: PLC0415
    from src.teams.sync_worker import compute_poll_interval  # noqa: PLC0415

    await asyncio.to_thread(
        repo.set_sync_state,
        ACTIVITY_SYNC_STATE_KEY,
        json.dumps({"state": body.state, "atMs": int(time.time() * 1000)}),
    )
    data = TeamsActivityData(
        state=body.state, pollIntervalSec=compute_poll_interval(body.state)
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/settings",
    response_model=SuccessEnvelope[TeamsSettingsData],
    response_model_exclude_unset=True,
)
async def update_teams_settings(
    request: Request,
    body: TeamsSettingsBody,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Update Teams opt-in, syncPaused, autoMarkReadOnView (D3), or retentionDays (D4)."""
    fields_set = body.model_fields_set

    def _persist() -> dict[str, Any]:
        if "enabled" in fields_set and body.enabled is not None:
            repo.set_sync_state("teams.enabled", "true" if body.enabled else "false")
            if body.enabled is False:
                repo.set_sync_state("teams.sync_paused", "true")
                repo.cancel_queued_outbound(
                    error_code="E_DISABLED",
                    error_message="Teams integration is disabled",
                )
            if hasattr(cfg, "teams_enabled"):
                try:
                    setattr(cfg, "teams_enabled", bool(body.enabled))
                except Exception:  # noqa: BLE001
                    pass
        if "syncPaused" in fields_set and body.syncPaused is not None:
            repo.set_sync_state("teams.sync_paused", "true" if body.syncPaused else "false")
        if "autoMarkReadOnView" in fields_set and body.autoMarkReadOnView is not None:
            repo.set_sync_state(
                "teams.auto_mark_read_on_view",
                "true" if body.autoMarkReadOnView else "false",
            )
            if hasattr(cfg, "teams_read_writeback"):
                try:
                    setattr(cfg, "teams_read_writeback", bool(body.autoMarkReadOnView))
                except Exception:  # noqa: BLE001
                    pass
        if "messageLayout" in fields_set and body.messageLayout is not None:
            repo.set_sync_state(
                "teams.message_layout",
                "left" if body.messageLayout == "left" else "split",
            )
        if "retentionDays" in fields_set:
            if body.retentionDays is None:
                repo.set_sync_state("teams.retention_days", "null")
            else:
                repo.set_sync_state("teams.retention_days", str(int(body.retentionDays)))
            if hasattr(cfg, "teams_retention_days"):
                try:
                    setattr(cfg, "teams_retention_days", body.retentionDays)
                except Exception:  # noqa: BLE001
                    pass
        if "digestEnabled" in fields_set and body.digestEnabled is not None:
            repo.set_sync_state(
                "teams.digest_enabled",
                "true" if body.digestEnabled else "false",
            )
        if "digestModel" in fields_set and body.digestModel is not None:
            cleaned_model = body.digestModel.strip()
            if cleaned_model:
                repo.set_sync_state("teams.digest_model", cleaned_model)
        if "uiLanguage" in fields_set and body.uiLanguage is not None:
            repo.set_sync_state(
                "teams.ui_language",
                "en-US" if body.uiLanguage == "en-US" else "zh-CN",
            )
        return _read_runtime_settings(repo, cfg)

    runtime = await asyncio.to_thread(_persist)

    from src.teams.bridge_client import TeamsBridgeError  # noqa: PLC0415

    def _is_bridge_offline(exc: TeamsBridgeError) -> bool:
        return exc.code == "NETWORK_ERROR" or (
            exc.code == "AUTH_REQUIRED" and "unavailable" in str(exc.message).lower()
        )

    bridge_synced = False
    if "enabled" in fields_set and body.enabled is False:
        try:
            await bridge.pause_sync()
            bridge_synced = True
        except TeamsBridgeError as exc:
            if not _is_bridge_offline(exc):
                raise _map_bridge_error(exc) from exc
            logger.debug(f"[teams] bridge pause sync on disable skipped (offline): {exc.code}")
    elif "syncPaused" in fields_set and body.syncPaused is not None and runtime["enabled"]:
        try:
            if body.syncPaused:
                await bridge.pause_sync()
            else:
                await bridge.resume_sync()
            bridge_synced = True
        except TeamsBridgeError as exc:
            if not _is_bridge_offline(exc):
                raise _map_bridge_error(exc) from exc
            logger.debug(f"[teams] bridge pause/resume sync skipped (offline): {exc.code}")
            bridge_synced = False

    data = TeamsSettingsData(
        enabled=bool(runtime["enabled"]),
        syncPaused=bool(runtime["sync_paused"]),
        autoMarkReadOnView=bool(runtime["auto_mark_read_on_view"]),
        messageLayout=runtime["message_layout"],
        retentionDays=runtime["retention_days"],
        digestEnabled=bool(runtime["digest_enabled"]),
        digestModel=str(runtime["digest_model"]),
        bridgeSynced=bridge_synced,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# Routes: Conversations & Policies
# ---------------------------------------------------------------------------


@router.get(
    "/conversations",
    response_model=SuccessEnvelope[TeamsConversationListData],
    response_model_exclude_unset=True,
)
async def list_teams_conversations(
    request: Request,
    filter: TeamsConversationFilter = Query("all"),
    q: Optional[str] = Query(None, max_length=200),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    cursor: Optional[str] = Query(None),
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """List cached Teams conversations with filter, search, and cursor/offset pagination."""
    effective_offset = offset
    if cursor is not None and cursor != "":
        try:
            effective_offset = int(cursor)
        except ValueError as exc:
            raise APIError("E_INVALID_ARG", f"invalid cursor={cursor!r}", source="sqlite") from exc
        if effective_offset < 0:
            raise APIError("E_INVALID_ARG", "cursor must be >= 0", source="sqlite")

    def _fetch_convs() -> tuple[list[dict[str, Any]], int]:
        rows = repo.list_conversations(
            account_id=account_id,
            filter_kind=filter,
            query=q,
            limit=limit,
            offset=effective_offset,
        )
        cnt = repo.count_conversations(
            account_id=account_id,
            filter_kind=filter,
            query=q,
        )
        return rows, cnt

    rows, total = await asyncio.to_thread(_fetch_convs)
    items = [_conversation_to_dto(r).model_dump() for r in rows]
    next_offset = effective_offset + len(items)
    has_more = next_offset < total
    next_cursor = str(next_offset) if has_more else None

    data = TeamsConversationListData(
        items=items,  # type: ignore[arg-type]
        total=int(total),
        has_more=has_more,
        next_cursor=next_cursor,
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "total": int(total), "has_more": has_more},
    )


def _member_rows_to_dtos(rows: Sequence[Any]) -> list[TeamsConversationMemberDto]:
    return [
        TeamsConversationMemberDto(
            mri=str(_get(m, "mri")),
            displayName=clean_teams_public_label(_get(m, "display_name"), fallback="") or None,
            email=_get(m, "email"),
            role=_get(m, "role"),
            isExternal=bool(_get(m, "is_external", 0)),
            isBot=bool(_get(m, "is_bot", 0)),
            resolvedAtMs=int(_get(m, "resolved_at_ms", 0) or 0),
        )
        for m in rows
    ]


def _parse_flag(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    return str(val or "").strip().lower() in ("1", "true", "yes")


_INFLIGHT_ROSTER_TASKS: dict[tuple[str, str], asyncio.Task[bool]] = {}


async def _run_roster_hydration_singleflight(
    repo: "TeamsRepository",
    bridge: "TeamsBridgeClient",
    acct_row: Optional[Any],
    conv_row: Any,
    *,
    priority: str = "p0",
) -> bool:
    """Coalesce concurrent roster fetches per (account_id, conversation_id) and shield DB write."""
    key = (
        str(_get(conv_row, "account_id") or ""),
        str(_get(conv_row, "conversation_id") or ""),
    )
    loop = asyncio.get_running_loop()
    existing = _INFLIGHT_ROSTER_TASKS.get(key)
    if existing is not None and not existing.done() and existing.get_loop() is loop:
        return await asyncio.shield(existing)

    task = asyncio.create_task(
        _hydrate_conversation_roster_from_bridge(
            repo, bridge, acct_row, conv_row, priority=priority
        )
    )
    _INFLIGHT_ROSTER_TASKS[key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if _INFLIGHT_ROSTER_TASKS.get(key) is task:
            _INFLIGHT_ROSTER_TASKS.pop(key, None)


async def _hydrate_conversation_roster_from_bridge(
    repo: "TeamsRepository",
    bridge: "TeamsBridgeClient",
    acct_row: Optional[Any],
    conv_row: Any,
    *,
    priority: str = "p0",
) -> bool:
    """Hydrate conversation members from local synthesis (1:1) or Teams Bridge roster + profiles."""
    from src.teams.normalizer import normalize_mri

    conv_id = str(_get(conv_row, "conversation_id") or "")
    acct_id = str(_get(conv_row, "account_id") or "")
    chat_type = str(_get(conv_row, "chat_type") or "group")
    if not conv_id or not acct_id:
        return False

    if chat_type == "oneOnOne":
        synthesized = await asyncio.to_thread(repo.ensure_one_on_one_members, conv_id, acct_id)
        return len(synthesized) > 0

    if chat_type not in ("group", "meeting", "channel"):
        return False

    roster_resp = await bridge.get_roster(conv_id, priority=priority)
    raw_members = roster_resp.get("members") if isinstance(roster_resp, dict) else None
    if not isinstance(raw_members, list) or not raw_members:
        return False

    member_mris: list[str] = []
    for rm in raw_members:
        if not isinstance(rm, dict):
            continue
        mri = normalize_mri(rm.get("id") or rm.get("rawId") or rm.get("mri"))
        if mri:
            member_mris.append(mri)

    cached_profiles = await asyncio.to_thread(repo.get_cached_persons, member_mris) if member_mris else {}
    missing_mris = [
        mri
        for mri in dict.fromkeys(member_mris)
        if mri not in cached_profiles and not mri.startswith("28:")
    ]
    checked_mris: set[str] = set()
    if missing_mris and hasattr(bridge, "resolve_profiles"):
        from src.teams.people_resolver import TeamsPeopleResolver  # noqa: PLC0415

        ts_now = int(time.time() * 1000)
        to_cache: list[dict[str, Any]] = []
        for idx in range(0, len(missing_mris), PERSON_RESOLVE_BATCH_SIZE):
            batch = missing_mris[idx : idx + PERSON_RESOLVE_BATCH_SIZE]
            try:
                prof_resp = await bridge.resolve_profiles(batch, priority=priority)
            except Exception as exc:  # noqa: BLE001 — optional profile enrichment
                logger.debug(f"[teams] roster profile resolve skipped: {exc}")
                break
            raw_profiles = prof_resp.get("profiles") if isinstance(prof_resp, dict) else None
            if isinstance(raw_profiles, dict):
                for pmri, pinfo in raw_profiles.items():
                    if not isinstance(pinfo, dict):
                        continue
                    entry = TeamsPeopleResolver._normalize_profile_entry(
                        {"mri": pmri or pinfo.get("mri"), **pinfo},
                        ts_now,
                    )
                    if entry is not None:
                        to_cache.append(entry)
            else:
                for raw_p in TeamsPeopleResolver._extract_profile_list(prof_resp):
                    entry = TeamsPeopleResolver._normalize_profile_entry(raw_p, ts_now)
                    if entry is not None:
                        to_cache.append(entry)
            checked_mris.update(batch)
        if to_cache:
            await asyncio.to_thread(repo.upsert_person_cache, to_cache)
            cached_profiles = await asyncio.to_thread(repo.get_cached_persons, member_mris)

    ts_now = int(time.time() * 1000)
    self_mri = normalize_mri(_get(acct_row, "user_mri")) if acct_row else ""
    tenant_id = str(_get(acct_row, "tenant_id") or "").strip().lower() if acct_row else ""
    norm_members: list[dict[str, Any]] = []
    all_resolved = True
    for rm in raw_members:
        if not isinstance(rm, dict):
            continue
        mri = normalize_mri(rm.get("id") or rm.get("rawId") or rm.get("mri"))
        if not mri:
            continue
        is_bot = mri.startswith("28:")
        cached = cached_profiles.get(mri) or {}
        explicit_ext = rm.get("isExternal") if "isExternal" in rm else rm.get("is_external")
        explicit_guest = rm.get("isGuest") if "isGuest" in rm else rm.get("is_guest")
        member_tenant = str(rm.get("tenantId") or rm.get("tenant_id") or "").strip().lower()
        member_email = str(rm.get("email") or cached.get("email") or "").strip()
        user_type = str(rm.get("userType") or rm.get("user_type") or "").strip().lower()
        tenant_mismatch = bool(member_tenant and tenant_id and member_tenant != tenant_id)
        tenant_match = bool(member_tenant and tenant_id and member_tenant == tenant_id)
        is_ext = bool(
            _parse_flag(explicit_ext)
            or _parse_flag(explicit_guest)
            or user_type == "guest"
            or tenant_mismatch
            or mri.startswith(("8:teamsvisitor:", "8:live:", "8:skypeid:"))
            or "#ext#" in member_email.lower()
            or bool(cached.get("is_external"))
        )
        # Note: an absent 8:orgid: profile after live resolve_profiles means a departed/deleted
        # org directory member; resolve as internal so groups don't stay stuck at roster_known=0.
        is_resolved = bool(
            is_ext
            or is_bot
            or (self_mri and mri == self_mri)
            or isinstance(explicit_ext, bool)
            or (tenant_match and user_type != "guest")
            or bool(cached)
            or (mri in checked_mris and mri.startswith("8:orgid:"))
        )
        if not is_resolved:
            all_resolved = False
        norm_members.append(
            {
                "mri": mri,
                "display_name": cached.get("display_name") or rm.get("friendlyName") or rm.get("displayName") or None,
                "email": member_email or None,
                "role": rm.get("role"),
                "tenant_id": member_tenant or None,
                "user_type": user_type or None,
                "is_guest": _parse_flag(explicit_guest),
                "is_external": is_ext if is_resolved else None,
                "external_resolved": is_resolved,
                "is_bot": is_bot,
                "resolved_at_ms": ts_now,
            }
        )
    if not norm_members:
        return False
    await asyncio.to_thread(
        repo.upsert_conversation_members,
        acct_id,
        conv_id,
        norm_members,
        all_external_resolved=all_resolved,
        now_ms=ts_now,
    )
    return True


@router.get(
    "/conversations/{conversation_id}",
    response_model=SuccessEnvelope[TeamsConversationDetailData],
    response_model_exclude_unset=True,
)
async def get_teams_conversation_detail(
    conversation_id: str,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Get conversation metadata, sync/AI policy, and member roster."""
    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    resolved_account_id = str(_get(conv, "account_id"))
    chat_type = str(_get(conv, "chat_type") or "group")
    members_rows = await asyncio.to_thread(
        repo.get_conversation_members,
        conversation_id,
        account_id=resolved_account_id,
    )
    if not members_rows and chat_type == "oneOnOne":
        members_rows = await asyncio.to_thread(
            repo.ensure_one_on_one_members,
            conversation_id,
            resolved_account_id,
        )
        conv = await asyncio.to_thread(
            repo.get_conversation,
            conversation_id,
            account_id=resolved_account_id,
        ) or conv

    summary = _conversation_to_dto(conv)
    members = _member_rows_to_dtos(members_rows)
    is_watched = await asyncio.to_thread(
        repo.get_conversation_watch,
        conversation_id,
        account_id=resolved_account_id,
    )
    data = TeamsConversationDetailData(
        **summary.model_dump(),
        composerDraft=_get(conv, "composer_draft"),
        backfillFloorMs=_get(conv, "backfill_floor_ms"),
        isWatched=bool(is_watched),
        members=members,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/conversations/{conversation_id}/policy",
    response_model=SuccessEnvelope[TeamsConversationPolicyData],
    response_model_exclude_unset=True,
)
async def update_teams_conversation_policy(
    conversation_id: str,
    body: TeamsConversationPolicyBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Override per-conversation user sync policy and/or AI preprocessing policy."""
    fields_set = body.model_fields_set
    if not fields_set:
        raise APIError("E_INVALID_ARG", "at least one of syncPolicyUser or aiPolicy must be provided")

    kwargs: dict[str, Any] = {}
    if "syncPolicyUser" in fields_set:
        kwargs["sync_policy_user"] = body.syncPolicyUser
    if "aiPolicy" in fields_set:
        if body.aiPolicy is None:
            raise APIError("E_INVALID_ARG", "aiPolicy cannot be null")
        kwargs["ai_policy"] = body.aiPolicy

    updated = await asyncio.to_thread(
        repo.update_conversation_policy,
        conversation_id,
        account_id=account_id,
        **kwargs,
    )
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    data = TeamsConversationPolicyData(
        conversationId=str(_get(updated, "conversation_id")),
        syncPolicyUser=_get(updated, "sync_policy_user"),
        syncPolicyEffective=str(_get(updated, "sync_policy_effective")),  # type: ignore[arg-type]
        aiPolicy=str(_get(updated, "ai_policy")),  # type: ignore[arg-type]
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# Routes: Messages (offline-first + bi-directional cursor + sanitized HTML)
# ---------------------------------------------------------------------------


@router.get(
    "/conversations/{conversation_id}/messages",
    response_model=SuccessEnvelope[TeamsMessagesListData],
    response_model_exclude_unset=True,
)
async def list_teams_messages(
    conversation_id: str,
    request: Request,
    before: Optional[int] = Query(None, ge=1),
    after: Optional[int] = Query(None, ge=1),
    around: Optional[int] = Query(None, ge=1),
    limit: int = Query(50, ge=1, le=200),
    fetch_older: bool = Query(False),
    local_only: bool = Query(False, alias="localOnly"),
    local_only_snake: Optional[bool] = Query(None, alias="local_only", include_in_schema=False),
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Offline-first conversation messages with bi-directional cursors and channel thread replies."""
    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )

    resolved_account_id = str(_get(conv, "account_id"))
    chat_type = str(_get(conv, "chat_type") or "group")
    tenant_id = _get(conv, "tenant_id")
    team_id = _get(conv, "team_id")

    fetched_from_bridge = False
    bridge_status: Optional[str] = None
    effective_local_only = bool(local_only or local_only_snake)

    should_hydrate_initial = (
        not effective_local_only
        and not fetch_older
        and before is None
        and after is None
        and around is None
        and _get(conv, "delta_token") is None
        and _get(conv, "access_status") == "ok"
    )

    if not effective_local_only and (fetch_older or should_hydrate_initial):
        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"]:
            bridge_status = "disabled"
        elif runtime["sync_paused"]:
            bridge_status = "paused"
        else:
            account_row = await asyncio.to_thread(repo.get_primary_account)
            self_mri = str(_get(account_row, "user_mri") or "") if account_row else ""
            cursor_param = _get(conv, "backfill_cursor") if fetch_older else None
            try:
                raw_resp = await bridge.get_messages(
                    conversation_id,
                    limit=max(limit, 50),
                    cursor=cursor_param,
                    priority="p0",
                )
                raw_msgs = raw_resp.get("messages") if isinstance(raw_resp, dict) else None
                meta = raw_resp.get("_metadata") if isinstance(raw_resp, dict) else None
                next_cursor_val = meta.get("backwardLink") if isinstance(meta, dict) else None
                next_sync_state = meta.get("syncState") if isinstance(meta, dict) else None
                ingest_stats: dict[str, Any] = {}
                if isinstance(raw_msgs, list) and raw_msgs:
                    ingest_stats = await asyncio.to_thread(
                        repo.ingest_raw_messages,
                        conversation_id,
                        resolved_account_id,
                        self_mri,
                        raw_msgs,
                        backfill_cursor=next_cursor_val if fetch_older else _get(conv, "backfill_cursor") or next_cursor_val,
                    )
                    fetched_from_bridge = True
                if should_hydrate_initial and next_sync_state:
                    max_id_candidates = [
                        v
                        for v in (
                            _get(conv, "ingested_last_message_id"),
                            _get(conv, "last_message_id"),
                            ingest_stats.get("max_ingested_message_id"),
                        )
                        if isinstance(v, int)
                    ]
                    max_at_candidates = [
                        v
                        for v in (
                            _get(conv, "ingested_last_message_at_ms"),
                            _get(conv, "last_message_at_ms"),
                            ingest_stats.get("max_ingested_at_ms"),
                        )
                        if isinstance(v, int)
                    ]
                    await asyncio.to_thread(
                        repo.update_conversation_sync_progress,
                        resolved_account_id,
                        conversation_id,
                        delta_token=next_sync_state,
                        backfill_cursor=_get(conv, "backfill_cursor") or next_cursor_val,
                        last_synced_at_ms=int(time.time() * 1000),
                        ingested_last_message_id=max(max_id_candidates) if max_id_candidates else None,
                        ingested_last_message_at_ms=max(max_at_candidates) if max_at_candidates else None,
                        sync_dirty=0,
                    )
                bridge_status = "ok"
            except Exception as exc:  # noqa: BLE001 — offline-first: return local DB messages gracefully
                code = str(getattr(exc, "code", "") or "").lower()
                bridge_status = code or "offline"

    result = await asyncio.to_thread(
        repo.list_messages,
        conversation_id,
        account_id=resolved_account_id,
        before_id=before,
        after_id=after,
        around_id=around,
        limit=limit,
    )
    raw_items = result.get("items") or [] if isinstance(result, dict) else []
    has_older = bool(result.get("has_older", False)) if isinstance(result, dict) else False
    has_newer = bool(result.get("has_newer", False)) if isinstance(result, dict) else False

    att_ids = _collect_message_attachment_ids(raw_items)
    archived_map: dict[int, dict[str, Any]] = {}
    if att_ids:
        def _lookup_archived() -> dict[int, dict[str, Any]]:
            from src.teams.attachments_library import TeamsAttachmentLibraryService

            lib_svc = _optional_library_service(str(cfg.sync_store_db_path), create_if_missing=False)
            if lib_svc is None:
                return {}
            return TeamsAttachmentLibraryService(repo, None, lib_svc).lookup_archived_map(att_ids)

        archived_map = await asyncio.to_thread(_lookup_archived)

    items_dto = [
        _message_to_dto(
            m,
            chat_type=chat_type,
            tenant_id=tenant_id,
            team_id=team_id,
            archived_map=archived_map,
        )
        for m in raw_items
    ]
    oldest_cursor = items_dto[0].messageId if items_dto else None
    newest_cursor = items_dto[-1].messageId if items_dto else None

    has_more_msgs = has_newer if after is not None else has_older
    next_cursor_msgs = newest_cursor if after is not None else oldest_cursor
    data = TeamsMessagesListData(
        conversationId=conversation_id,
        chatType=chat_type,  # type: ignore[arg-type]
        items=items_dto,
        has_more=has_more_msgs,
        next_cursor=next_cursor_msgs,
        hasOlder=has_older,
        hasNewer=has_newer,
        oldestCursor=oldest_cursor,
        newestCursor=newest_cursor,
        fetchedFromBridge=fetched_from_bridge,
        bridgeStatus=bridge_status,
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items_dto), "has_older": has_older, "has_newer": has_newer},
    )


# ---------------------------------------------------------------------------
# Routes: Seen / Read-Horizon (Owner Decision D3)
# ---------------------------------------------------------------------------


@router.post(
    "/conversations/{conversation_id}/seen",
    response_model=SuccessEnvelope[TeamsMarkSeenData],
    response_model_exclude_unset=True,
)
async def mark_teams_conversation_seen(
    conversation_id: str,
    body: TeamsMarkSeenBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Update `local_seen_through_id`; write back to Teams ONLY if `syncToTeams=True` or opt-in enabled (D3)."""
    updated = await asyncio.to_thread(
        repo.mark_local_seen,
        conversation_id,
        int(body.messageId),
        account_id=account_id,
    )
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )

    resolved_account_id = str(_get(updated, "account_id"))
    local_seen = int(_get(updated, "local_seen_through_id") or body.messageId)
    server_horizon = _get(updated, "server_read_horizon_id")

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    explicit_sync = body.syncToTeams is True
    should_sync = explicit_sync or (
        body.syncToTeams is None and bool(runtime["auto_mark_read_on_view"])
    )

    synced_to_teams = False
    if should_sync:
        if not runtime["enabled"]:
            if explicit_sync:
                raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
        elif runtime["sync_paused"]:
            if explicit_sync:
                raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")
        else:
            try:
                await bridge.put_read_horizon(
                    conversation_id,
                    str(body.messageId),
                )
                await asyncio.to_thread(
                    repo.update_server_read_horizon,
                    conversation_id,
                    int(body.messageId),
                    account_id=resolved_account_id,
                )
                server_horizon = max(int(server_horizon or 0), int(body.messageId))
                synced_to_teams = True
            except Exception as exc:
                if explicit_sync:
                    raise _map_bridge_error(
                        exc, default_msg="failed to sync read horizon to Teams"
                    ) from exc
                logger.debug(
                    f"[teams] optional auto-mark-read bridge sync failed: {exc.__class__.__name__}"
                )

    data = TeamsMarkSeenData(
        conversationId=conversation_id,
        localSeenThroughId=local_seen,
        serverReadHorizonId=server_horizon,
        syncedToTeams=synced_to_teams,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# Routes: Search (3-way FTS5 local + explicit include_remote)
# ---------------------------------------------------------------------------


@router.get(
    "/search",
    response_model=SuccessEnvelope[TeamsSearchData],
    response_model_exclude_unset=True,
)
async def search_teams_messages(
    request: Request,
    q: str = Query(..., min_length=1, max_length=500),
    conversation_id: Optional[str] = Query(None),
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    include_remote: bool = Query(False),
    ai_only: bool = Query(False, alias="aiOnly"),
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Search Teams messages via 3-way local FTS5 (porter + trigram + 2-char CJK); optional explicit remote search."""
    local_res = await asyncio.to_thread(
        repo.search_messages,
        q,
        account_id=account_id,
        conversation_id=conversation_id,
        ai_only=ai_only,
        limit=limit,
        offset=offset,
    )
    local_hits = _get(local_res, "hits") or []
    total_indexed = int(_get(local_res, "total_indexed", 0) or 0)
    has_more = bool(_get(local_res, "has_more", False))
    warnings = list(_get(local_res, "warnings") or [])

    hits: list[TeamsSearchHitDto] = []
    seen_keys: set[tuple[str, Optional[int]]] = set()
    for h in local_hits:
        cid = str(_get(h, "conversation_id", ""))
        mid = _get(h, "message_id")
        chat_type = _get(h, "chat_type")
        root_id = _get(h, "thread_root_id")
        seen_keys.add((cid, mid))
        hits.append(
            TeamsSearchHitDto(
                conversationId=cid,
                conversationDisplayName=clean_teams_public_label(
                    _get(h, "conversation_display_name"),
                    fallback=_fallback_chat_title(str(chat_type or "group")),
                ),
                chatType=chat_type,
                messageId=mid,
                threadRootId=root_id,
                senderMri=_get(h, "sender_mri"),
                senderName=clean_teams_public_label(_get(h, "sender_name"), fallback="") or None,
                sentAtMs=_get(h, "sent_at_ms"),
                subject=clean_teams_public_label(_get(h, "subject"), fallback="") or None,
                contentText=redact_teams_sensitive_urls(str(_get(h, "content_text") or "")),
                snippet=redact_teams_sensitive_urls(str(_get(h, "snippet") or "")),
                source="local",
                aiPolicy=str(_get(h, "ai_policy") or "enabled"),
                teamsWebUrl=_build_teams_web_url(
                    cid,
                    chat_type=chat_type,
                    message_id=mid,
                    thread_root_id=root_id,
                ),
            )
        )

    remote_included = False
    remote_status: Optional[str] = None
    if include_remote:
        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"]:
            remote_status = "disabled"
        elif runtime["sync_paused"]:
            remote_status = "paused"
        else:
            try:
                remote_resp = await bridge.search_messages(
                    q,
                    conversation_id=conversation_id,
                    limit=limit,
                )
                remote_items = (
                    remote_resp.get("items") or remote_resp.get("results") or []
                    if isinstance(remote_resp, dict)
                    else []
                )
                for r in remote_items:
                    if not isinstance(r, dict):
                        continue
                    cid = str(r.get("conversationId") or r.get("conversation_id") or "")
                    mid_raw = r.get("messageId") or r.get("message_id")
                    mid = int(mid_raw) if mid_raw is not None and str(mid_raw).isdigit() else None
                    if (cid, mid) in seen_keys:
                        continue
                    hit_ai_policy = "enabled"
                    if ai_only:
                        rconv = await asyncio.to_thread(repo.get_conversation, cid, account_id=account_id)
                        if rconv is None or str(_get(rconv, "ai_policy") or "") != "enabled":
                            continue
                        hit_ai_policy = str(_get(rconv, "ai_policy") or "enabled")
                    seen_keys.add((cid, mid))
                    hits.append(
                        TeamsSearchHitDto(
                            conversationId=cid,
                            conversationDisplayName=clean_teams_public_label(
                                r.get("conversationDisplayName"),
                                fallback=_fallback_chat_title(str(r.get("chatType") or "group")),
                            ),
                            chatType=r.get("chatType"),
                            messageId=mid,
                            threadRootId=r.get("threadRootId"),
                            senderMri=r.get("senderMri"),
                            senderName=clean_teams_public_label(r.get("senderName"), fallback="") or None,
                            sentAtMs=r.get("sentAtMs"),
                            subject=clean_teams_public_label(r.get("subject"), fallback="") or None,
                            contentText=redact_teams_sensitive_urls(
                                str(r.get("contentText") or r.get("content") or "")
                            ),
                            snippet=redact_teams_sensitive_urls(
                                str(r.get("snippet") or r.get("contentText") or "")
                            ),
                            source="remote",
                            aiPolicy=hit_ai_policy,
                            teamsWebUrl=_build_teams_web_url(
                                cid,
                                chat_type=r.get("chatType"),
                                message_id=mid,
                            ),
                        )
                    )
                remote_included = True
                remote_status = "ok"
            except Exception as exc:  # noqa: BLE001 — degrade gracefully with local hits
                code = str(getattr(exc, "code", "") or "").lower()
                remote_status = code or "unavailable"

    data = TeamsSearchData(
        query=q,
        items=hits,
        totalIndexed=total_indexed,
        has_more=has_more,
        next_cursor=str(offset + len(local_hits)) if has_more else None,
        warnings=warnings,
        remoteIncluded=remote_included,
        remoteStatus=remote_status,
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(hits), "total_indexed": total_indexed, "has_more": has_more},
    )


# ---------------------------------------------------------------------------
# Routes: Authenticated AMS / Media Proxy
# ---------------------------------------------------------------------------


@router.get("/media/{attachment_id}")
async def get_teams_media(
    attachment_id: int,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
    media_root: Path = Depends(get_teams_media_dir),
    cache_max_bytes: int = Depends(get_teams_media_cache_cap),
) -> StreamingResponse:
    """Authenticated AMS/media proxy by `teams_attachment.id` (never accepts arbitrary URLs)."""
    att = await asyncio.to_thread(repo.get_attachment, attachment_id)
    if att is None:
        raise APIError("E_NOT_FOUND", f"Teams attachment {attachment_id} not found", source="sqlite")

    cache_state = str(_get(att, "cache_state") or "remote")
    if cache_state == "gone" or _get(att, "deleted_at_ms") is not None:
        raise APIError(
            "E_NOT_FOUND",
            "Teams media attachment is no longer available",
            http_status=410,
            source="sqlite",
        )

    att_name = _get(att, "name") or f"media_{attachment_id}"
    att_mime = _get(att, "mime")

    # Fast path: already cached on disk
    if cache_state == "cached" and _get(att, "cache_path"):
        guarded = _resolve_guarded_media_path(media_root, str(_get(att, "cache_path")))
        try:
            size_bytes = guarded.stat().st_size
        except OSError:
            size_bytes = -1
        if size_bytes >= 0:
            await asyncio.to_thread(
                repo.touch_attachment_accessed,
                attachment_id,
                int(time.time() * 1000),
            )
            guessed = mimetypes.guess_type(guarded.name)[0]
            media_type = att_mime or guessed or _DEFAULT_MIME
            headers = {
                **_SAFE_MEDIA_HEADERS,
                "Content-Disposition": _content_disposition(att_name),
                "Content-Length": str(size_bytes),
            }
            return StreamingResponse(
                _iter_file_range(guarded, 0, size_bytes),
                status_code=200,
                media_type=media_type,
                headers=headers,
            )

    # Cache miss / remote: serialize concurrent fetches for same attachment_id
    async with _get_media_lock(attachment_id):
        # Re-check DB under lock in case another request just populated cache
        att = await asyncio.to_thread(repo.get_attachment, attachment_id)
        if att is None:
            raise APIError("E_NOT_FOUND", f"Teams attachment {attachment_id} not found", source="sqlite")
        cache_state = str(_get(att, "cache_state") or "remote")
        if cache_state == "gone" or _get(att, "deleted_at_ms") is not None:
            raise APIError(
                "E_NOT_FOUND",
                "Teams media attachment is no longer available",
                http_status=410,
                source="sqlite",
            )
        snapshot_msg_version = _get(att, "message_version")
        snapshot_source_version = _get(att, "source_version")
        if cache_state == "cached" and _get(att, "cache_path"):
            guarded = _resolve_guarded_media_path(media_root, str(_get(att, "cache_path")))
            if guarded.is_file():
                size_bytes = guarded.stat().st_size
                media_type = _get(att, "mime") or mimetypes.guess_type(guarded.name)[0] or _DEFAULT_MIME
                headers = {
                    **_SAFE_MEDIA_HEADERS,
                    "Content-Disposition": _content_disposition(_get(att, "name") or guarded.name),
                    "Content-Length": str(size_bytes),
                }
                return StreamingResponse(
                    _iter_file_range(guarded, 0, size_bytes),
                    status_code=200,
                    media_type=media_type,
                    headers=headers,
                )

        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"]:
            raise APIError(
                "E_DISABLED",
                "Teams integration is disabled",
                http_status=503,
                source="bridge",
            )
        if runtime["sync_paused"]:
            raise APIError(
                "E_INVALID_STATE",
                "Teams sync is paused",
                http_status=503,
                source="bridge",
            )

        ref = _parse_json_field(_get(att, "remote_ref_json"), {})
        remote_url = ref.get("url") if isinstance(ref, dict) else None
        auth_mode = str(ref.get("authMode") or "skypetoken") if isinstance(ref, dict) else "skypetoken"
        if not isinstance(remote_url, str) or not remote_url.strip():
            raise APIError(
                "E_NOT_FOUND",
                f"Teams attachment {attachment_id} has no remote media URL",
                source="sqlite",
            )

        try:
            payload, fetched_mime = await bridge.fetch_media(
                remote_url,
                auth_mode=auth_mode,
            )
        except Exception as exc:
            code = str(getattr(exc, "code", "") or "").upper()
            http_st = int(getattr(exc, "http_status", 0) or 0)
            if code == "NOT_FOUND" or http_st in (404, 410):
                await asyncio.to_thread(
                    repo.mark_attachment_gone,
                    attachment_id,
                    expected_message_version=(
                        int(snapshot_msg_version) if snapshot_msg_version is not None else None
                    ),
                    expected_source_version=(
                        int(snapshot_source_version)
                        if snapshot_source_version is not None
                        else None
                    ),
                )
                raise APIError(
                    "E_NOT_FOUND",
                    "Teams media attachment is no longer available",
                    http_status=410,
                    source="bridge",
                ) from exc
            raise _map_bridge_error(exc, default_msg="failed to fetch Teams media") from exc

        if not isinstance(payload, (bytes, bytearray)) or len(payload) > MAX_MEDIA_FILE_BYTES:
            raise APIError(
                "E_UPSTREAM",
                "Teams media payload exceeds size limit",
                http_status=413,
                source="bridge",
            )
        raw_bytes = bytes(payload)

        detected_mime = (fetched_mime or att_mime or _DEFAULT_MIME).split(";", 1)[0].strip().lower()
        ext = mimetypes.guess_extension(detected_mime) or ""
        fallback_name = f"media_{attachment_id}{ext}"
        raw_name = str(_get(att, "name") or fallback_name)
        if "." not in raw_name and ext:
            raw_name = f"{raw_name}{ext}"

        stored_path, target_path, sha256 = await asyncio.to_thread(
            _write_media_atomic,
            media_root,
            attachment_id,
            raw_name,
            raw_bytes,
        )
        now_ms = int(time.time() * 1000)
        committed = await asyncio.to_thread(
            repo.mark_attachment_cached_if_live,
            attachment_id,
            stored_path,
            sha256,
            expected_message_version=(
                int(snapshot_msg_version) if snapshot_msg_version is not None else None
            ),
            expected_source_version=(
                int(snapshot_source_version) if snapshot_source_version is not None else None
            ),
            size_bytes=len(raw_bytes),
            now_ms=now_ms,
        )
        if not committed:
            def _cleanup_stale_file() -> None:
                try:
                    target_path.unlink(missing_ok=True)
                except OSError:
                    pass

            await asyncio.to_thread(_cleanup_stale_file)
            raise APIError(
                "E_NOT_FOUND",
                "Teams media attachment was recalled or replaced during download",
                http_status=410,
                source="sqlite",
            )

        # Enforce LRU size cap across teams_media cache
        await asyncio.to_thread(
            repo.evict_media_cache_lru,
            cache_max_bytes,
            exclude_attachment_id=attachment_id,
        )

        headers = {
            **_SAFE_MEDIA_HEADERS,
            "Content-Disposition": _content_disposition(raw_name),
            "Content-Length": str(len(raw_bytes)),
        }
        return StreamingResponse(
            _iter_file_range(target_path, 0, len(raw_bytes)),
            status_code=200,
            media_type=detected_mime,
            headers=headers,
        )


# ---------------------------------------------------------------------------
# Routes: Local Avatar Cache Proxy (User & Conversation Avatars)
# ---------------------------------------------------------------------------

_AVATAR_POSITIVE_TTL_MS = 7 * 24 * 3600 * 1000
_AVATAR_NEGATIVE_TTL_MS = 24 * 3600 * 1000
_MAX_AVATAR_BYTES = 2 * 1024 * 1024
_avatar_fetch_locks: dict[str, asyncio.Lock] = {}


def _get_avatar_lock(key_hash: str) -> asyncio.Lock:
    lock = _avatar_fetch_locks.get(key_hash)
    if lock is None:
        lock = asyncio.Lock()
        _avatar_fetch_locks[key_hash] = lock
    return lock


def _avatar_cache_paths(media_root: Path, cache_key: str) -> tuple[str, Path, Path]:
    base = media_root.resolve()
    avatars_dir = (base / "avatars").resolve()
    if not avatars_dir.is_relative_to(base):
        raise APIError("E_AUTH_FAILED", "invalid avatar cache directory", http_status=403, source="sqlite")
    avatars_dir.mkdir(parents=True, exist_ok=True)
    key_hash = hashlib.sha256(cache_key.encode("utf-8")).hexdigest()[:32]
    img_path = (avatars_dir / f"{key_hash}.img").resolve()
    meta_path = (avatars_dir / f"{key_hash}.json").resolve()
    if not img_path.is_relative_to(base) or not meta_path.is_relative_to(base):
        raise APIError("E_AUTH_FAILED", "invalid avatar cache path", http_status=403, source="sqlite")
    return key_hash, img_path, meta_path


def _read_avatar_cache(
    img_path: Path, meta_path: Path, *, now_ms: int
) -> tuple[str, Optional[bytes], str]:
    """Return ('hit', bytes, mime) | ('negative', None, '') | ('miss', None, '')."""
    if not meta_path.is_file():
        return "miss", None, ""
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "miss", None, ""
    fetched_at = int(meta.get("fetched_at_ms") or 0)
    status = str(meta.get("status") or "")
    if status == "none":
        if (now_ms - fetched_at) < _AVATAR_NEGATIVE_TTL_MS:
            return "negative", None, ""
        return "miss", None, ""
    if status == "ok" and img_path.is_file():
        if (now_ms - fetched_at) < _AVATAR_POSITIVE_TTL_MS:
            try:
                return "hit", img_path.read_bytes(), str(meta.get("mime") or "image/jpeg")
            except OSError:
                return "miss", None, ""
    return "miss", None, ""


def _write_avatar_cache(
    img_path: Path,
    meta_path: Path,
    *,
    status: str,
    now_ms: int,
    payload: Optional[bytes] = None,
    mime: str = "image/jpeg",
) -> None:
    parent = meta_path.parent
    parent.mkdir(parents=True, exist_ok=True)
    if status == "ok" and payload is not None:
        tmp_img = parent / f".tmp.{os.getpid()}.{secrets.token_hex(6)}.img"
        with open(tmp_img, "wb") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_img, img_path)
    meta_payload = json.dumps(
        {"status": status, "mime": mime, "fetched_at_ms": now_ms},
        separators=(",", ":"),
    ).encode("utf-8")
    tmp_meta = parent / f".tmp.{os.getpid()}.{secrets.token_hex(6)}.json"
    with open(tmp_meta, "wb") as fh:
        fh.write(meta_payload)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp_meta, meta_path)


async def _serve_user_avatar(
    mri: str,
    *,
    refresh: bool,
    cfg: "Config",
    repo: "TeamsRepository",
    bridge: "TeamsBridgeClient",
    media_root: Path,
) -> Response:
    from src.teams.normalizer import normalize_mri

    norm_mri = normalize_mri(mri)
    if not norm_mri or norm_mri.startswith(("19:", "48:")):
        raise APIError("E_NOT_FOUND", "Invalid avatar MRI", http_status=404, source="sqlite")

    key_hash, img_path, meta_path = _avatar_cache_paths(media_root, f"user:{norm_mri}")
    now_ms = int(time.time() * 1000)

    if not refresh:
        state, data, mime = await asyncio.to_thread(_read_avatar_cache, img_path, meta_path, now_ms=now_ms)
        if state == "hit" and data is not None:
            return Response(content=data, media_type=mime, headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(data))})
        if state == "negative":
            raise APIError("E_NOT_FOUND", "User avatar not set", http_status=404, source="sqlite")

    async with _get_avatar_lock(key_hash):
        now_ms = int(time.time() * 1000)
        if not refresh:
            state, data, mime = await asyncio.to_thread(_read_avatar_cache, img_path, meta_path, now_ms=now_ms)
            if state == "hit" and data is not None:
                return Response(content=data, media_type=mime, headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(data))})
            if state == "negative":
                raise APIError("E_NOT_FOUND", "User avatar not set", http_status=404, source="sqlite")

        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"] or runtime["sync_paused"]:
            if img_path.is_file():
                data = await asyncio.to_thread(img_path.read_bytes)
                return Response(content=data, media_type="image/jpeg", headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(data))})
            raise APIError("E_NOT_FOUND", "Avatar unavailable offline", http_status=404, source="sqlite")

        persons = await asyncio.to_thread(repo.get_cached_persons, [norm_mri])
        prof = persons.get(norm_mri, {})
        try:
            payload, fetched_mime = await bridge.fetch_user_avatar(
                norm_mri,
                email=prof.get("email"),
                display_name=prof.get("display_name"),
                priority="p2",
            )
        except Exception as exc:  # noqa: BLE001
            code = str(getattr(exc, "code", "") or "").upper()
            http_st = int(getattr(exc, "http_status", 0) or 0)
            if code in ("NOT_FOUND", "FORBIDDEN") or http_st in (404, 403, 410):
                await asyncio.to_thread(_write_avatar_cache, img_path, meta_path, status="none", now_ms=now_ms)
            if img_path.is_file() and not refresh:
                data = await asyncio.to_thread(img_path.read_bytes)
                return Response(content=data, media_type="image/jpeg", headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(data))})
            raise APIError("E_NOT_FOUND", "User avatar not found", http_status=404, source="bridge") from exc

        raw_bytes = bytes(payload)
        if not raw_bytes or len(raw_bytes) > _MAX_AVATAR_BYTES:
            raise APIError("E_NOT_FOUND", "Invalid user avatar payload", http_status=404, source="bridge")
        mime = (fetched_mime or "image/jpeg").split(";", 1)[0].strip().lower()
        if not mime.startswith("image/"):
            mime = "image/jpeg"
        await asyncio.to_thread(
            _write_avatar_cache,
            img_path,
            meta_path,
            status="ok",
            now_ms=now_ms,
            payload=raw_bytes,
            mime=mime,
        )
        return Response(content=raw_bytes, media_type=mime, headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(raw_bytes))})


@router.get("/avatars/user")
async def get_teams_user_avatar(
    mri: str = Query(..., min_length=3),
    refresh: bool = Query(False),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
    media_root: Path = Depends(get_teams_media_dir),
) -> Response:
    """Serve cached Teams user profile photo (with on-demand `?refresh=true`)."""
    return await _serve_user_avatar(
        mri,
        refresh=refresh,
        cfg=cfg,
        repo=repo,
        bridge=bridge,
        media_root=media_root,
    )


@router.get("/avatars/conversation/{conversation_id}")
async def get_teams_conversation_avatar(
    conversation_id: str,
    refresh: bool = Query(False),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
    media_root: Path = Depends(get_teams_media_dir),
) -> Response:
    """Serve cached Teams conversation/group custom avatar (delegates 1:1 chats to peer user)."""
    conv = await asyncio.to_thread(repo.get_conversation, conversation_id)
    if conv is None:
        raise APIError("E_NOT_FOUND", "Conversation not found", http_status=404, source="sqlite")
    if conv.get("chat_type") == "oneOnOne" and conv.get("peer_mri"):
        return await _serve_user_avatar(
            str(conv["peer_mri"]),
            refresh=refresh,
            cfg=cfg,
            repo=repo,
            bridge=bridge,
            media_root=media_root,
        )
    source_url = str(conv.get("avatar_source_url") or "").strip()
    if not source_url.lower().startswith("https://"):
        raise APIError("E_NOT_FOUND", "Conversation has no custom avatar", http_status=404, source="sqlite")

    key_hash, img_path, meta_path = _avatar_cache_paths(media_root, f"conv:{conv['conversation_id']}:{source_url}")
    now_ms = int(time.time() * 1000)

    if not refresh:
        state, data, mime = await asyncio.to_thread(_read_avatar_cache, img_path, meta_path, now_ms=now_ms)
        if state == "hit" and data is not None:
            return Response(content=data, media_type=mime, headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(data))})
        if state == "negative":
            raise APIError("E_NOT_FOUND", "Conversation avatar unavailable", http_status=404, source="sqlite")

    async with _get_avatar_lock(key_hash):
        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"] or runtime["sync_paused"]:
            if img_path.is_file():
                data = await asyncio.to_thread(img_path.read_bytes)
                return Response(content=data, media_type="image/jpeg", headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(data))})
            raise APIError("E_NOT_FOUND", "Avatar unavailable offline", http_status=404, source="sqlite")

        try:
            payload, fetched_mime = await bridge.fetch_media(source_url, auth_mode="skypetoken")
        except Exception as exc:  # noqa: BLE001
            code = str(getattr(exc, "code", "") or "").upper()
            http_st = int(getattr(exc, "http_status", 0) or 0)
            if code in ("NOT_FOUND", "FORBIDDEN") or http_st in (404, 403, 410):
                await asyncio.to_thread(_write_avatar_cache, img_path, meta_path, status="none", now_ms=now_ms)
            raise APIError("E_NOT_FOUND", "Conversation avatar fetch failed", http_status=404, source="bridge") from exc

        raw_bytes = bytes(payload)
        if not raw_bytes or len(raw_bytes) > _MAX_AVATAR_BYTES:
            raise APIError("E_NOT_FOUND", "Invalid conversation avatar", http_status=404, source="bridge")
        mime = (fetched_mime or "image/jpeg").split(";", 1)[0].strip().lower()
        if not mime.startswith("image/"):
            mime = "image/jpeg"
        await asyncio.to_thread(
            _write_avatar_cache,
            img_path,
            meta_path,
            status="ok",
            now_ms=now_ms,
            payload=raw_bytes,
            mime=mime,
        )
        return Response(content=raw_bytes, media_type=mime, headers={**_SAFE_MEDIA_HEADERS, "Content-Length": str(len(raw_bytes))})


# ---------------------------------------------------------------------------
# M2 Outbound Helpers & Routes (Draft, Manual Send, Cancel, Retry, Recall)
# ---------------------------------------------------------------------------


def _resolve_read_source_labels(
    repo: Optional["TeamsRepository"],
    account_id: Optional[str],
    read_sources: list[str],
) -> list[str]:
    if not read_sources:
        return []
    labels: list[str] = []
    for src in read_sources:
        label: Optional[str] = None
        if repo is not None:
            try:
                c = repo.get_conversation(src, account_id=account_id)
            except Exception:  # noqa: BLE001
                c = None
            if c is not None:
                raw_title = (
                    _get(c, "resolved_display_name")
                    or _get(c, "display_name")
                    or _get(c, "topic")
                    or ""
                )
                label = clean_teams_public_label(
                    str(raw_title),
                    fallback=_fallback_chat_title(str(_get(c, "chat_type") or "group")),
                )
        labels.append(label or clean_teams_public_label(src, fallback="Teams 会话"))
    return labels


def _outbound_to_dto(
    row: Any,
    *,
    conv: Any = None,
    repo: Optional["TeamsRepository"] = None,
) -> TeamsOutboundItemDto:
    from src.teams.normalizer import canonical_conversation_id
    from src.teams.send_guard import extract_urls

    raw_mentions = _get(row, "mentions")
    if raw_mentions is None:
        raw_mentions = _parse_json_field(_get(row, "mentions_json"), [])
    mentions: list[TeamsOutboundMentionDto] = []
    if isinstance(raw_mentions, list):
        for m in raw_mentions:
            if not isinstance(m, dict):
                continue
            mri = str(m.get("mri") or "").strip()
            display_name = str(m.get("displayName") or "").strip()
            if mri and display_name:
                mentions.append(
                    TeamsOutboundMentionDto(
                        mentionType=str(m.get("mentionType") or "person"),  # type: ignore[arg-type]
                        mri=mri,
                        displayName=display_name,
                    )
                )

    raw_attachments = _get(row, "attachments")
    if raw_attachments is None:
        raw_attachments = _parse_json_field(_get(row, "attachments_json"), [])
    attachments: list[TeamsOutboundAttachmentDto] = []
    if isinstance(raw_attachments, list):
        for a in raw_attachments:
            if not isinstance(a, dict):
                continue
            stage_id = str(a.get("stageId") or a.get("stage_id") or "").strip()
            if not stage_id:
                continue
            raw_size = a.get("size")
            attachments.append(
                TeamsOutboundAttachmentDto(
                    stageId=stage_id,
                    sha256=a.get("sha256"),
                    filename=a.get("filename"),
                    size=int(raw_size) if isinstance(raw_size, int) else None,
                    mime=a.get("mime"),
                )
            )

    status = str(_get(row, "status"))
    body_markdown = str(_get(row, "body_markdown") or "")
    conv_id = str(_get(row, "conversation_id"))
    raw_sources = _get(row, "read_sources")
    if raw_sources is None:
        raw_sources = _parse_json_field(_get(row, "read_sources_json"), [])
    read_sources = (
        [
            canonical_conversation_id(str(s).strip())
            for s in raw_sources
            if isinstance(s, str) and s.strip()
        ]
        if isinstance(raw_sources, list)
        else []
    )
    read_sources = [s for s in read_sources if s]

    cross_warning: Optional[bool] = None
    read_source_labels: list[str] = []
    detected_urls: list[str] = []
    requires_audience_confirm: Optional[bool] = None
    roster_known: Optional[bool] = None
    member_count: Optional[int] = None
    has_external_members: Optional[bool] = None
    if read_sources:
        read_source_labels = _resolve_read_source_labels(repo, _get(row, "account_id"), read_sources)
    if status == "proposed":
        detected_urls = extract_urls(body_markdown)
        norm_target = canonical_conversation_id(conv_id)
        cross_warning = bool(read_sources and any(s != norm_target for s in read_sources))
        if conv is not None:
            from src.teams.send_guard import is_effective_roster_known  # noqa: PLC0415

            member_count = int(_get(conv, "member_count", 0) or 0)
            has_external_members = bool(_get(conv, "has_external_members", 0))
            roster_known = is_effective_roster_known(conv)
            requires_audience_confirm = False

    return TeamsOutboundItemDto(
        outboundId=str(_get(row, "outbound_id")),
        clientMessageId=str(_get(row, "client_message_id")),
        conversationId=conv_id,
        replyRootId=_get(row, "reply_root_id"),
        quotedMessageId=_get(row, "quoted_message_id"),
        bodyMarkdown=body_markdown,
        mentions=mentions,
        attachments=attachments,
        origin=str(_get(row, "origin") or "user"),  # type: ignore[arg-type]
        status=status,  # type: ignore[arg-type]
        approvedAtMs=_get(row, "approved_at_ms"),
        sendAtMs=_get(row, "send_at_ms"),
        serverMessageId=_get(row, "server_message_id"),
        errorCode=_get(row, "error_code"),
        errorMessage=_get(row, "error_message"),
        createdAtMs=int(_get(row, "created_at_ms", 0) or 0),
        updatedAtMs=int(_get(row, "updated_at_ms", 0) or 0),
        readSources=read_sources,
        readSourceLabels=read_source_labels,
        crossConversationWarning=cross_warning,
        detectedUrls=detected_urls,
        requiresAudienceConfirm=requires_audience_confirm,
        rosterKnown=roster_known,
        memberCount=member_count,
        hasExternalMembers=has_external_members,
    )


def _map_outbound_error(exc: Exception) -> APIError:
    from src.teams.outbound import TeamsOutboundNotFoundError, TeamsOutboundStateError

    if isinstance(exc, TeamsOutboundNotFoundError):
        return APIError("E_NOT_FOUND", exc.message, http_status=404, source="sqlite")
    if isinstance(exc, TeamsOutboundStateError):
        return APIError(
            "E_INVALID_STATE",
            exc.message,
            http_status=409,
            source="sqlite",
            data=_outbound_to_dto(exc.item).model_dump() if exc.item else None,
        )
    code = str(getattr(exc, "code", "") or "E_INVALID_ARG")
    status = int(getattr(exc, "http_status", 400) or 400)
    return APIError(code, str(exc), http_status=status, source="sqlite")


@router.put(
    "/conversations/{conversation_id}/draft",
    response_model=SuccessEnvelope[TeamsDraftData],
    response_model_exclude_unset=True,
)
async def save_teams_conversation_draft(
    conversation_id: str,
    body: TeamsDraftBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Save or clear the local `composer_draft` for a conversation."""
    updated = await asyncio.to_thread(
        repo.save_composer_draft,
        conversation_id,
        body.draft,
        account_id=account_id,
    )
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    data = TeamsDraftData(
        conversationId=str(_get(updated, "conversation_id")),
        draft=_get(updated, "composer_draft"),
        updatedAtMs=int(_get(updated, "updated_at_ms", 0) or 0),
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


def _resolve_staged_attachments(
    cfg: "Config", items: Any, *, chat_type: str
) -> list[dict[str, Any]]:
    """Resolve and SHA-256 verify stage-only attachment refs via `compose_staging` (Floor #7)."""
    from src.services.compose_staging import _STAGE_ID_RE, read_staged
    from src.teams.outbound import TeamsOutboundError

    resolved: list[dict[str, Any]] = []
    for item in items:
        stage_id = str(getattr(item, "stageId", "") or "").strip()
        expected_sha = getattr(item, "sha256", None)
        if not _STAGE_ID_RE.fullmatch(stage_id):
            raise APIError(
                "E_INVALID_ATTACHMENT_STAGE",
                "attachments must reference a valid compose_staging stageId",
                http_status=400,
                source="sqlite",
            )
        staged = read_staged(cfg, stage_id)
        if staged is None:
            raise APIError(
                "E_INVALID_ATTACHMENT_STAGE",
                f"staged attachment {stage_id!r} not found or expired",
                http_status=400,
                source="sqlite",
            )
        filename, content, mime = staged
        if len(content) > MAX_TEAMS_ATTACHMENT_BYTES:
            raise APIError(
                "E_INVALID_ARG",
                f"staged attachment exceeds {MAX_TEAMS_ATTACHMENT_BYTES // (1024 * 1024)}MB cap",
                http_status=413,
                source="sqlite",
            )
        actual_sha = hashlib.sha256(content).hexdigest()
        if expected_sha and str(expected_sha).strip().lower() != actual_sha:
            raise APIError(
                "E_INVALID_ATTACHMENT_STAGE",
                f"staged attachment {stage_id!r} sha256 mismatch",
                http_status=400,
                source="sqlite",
            )
        resolved.append(
            {
                "stageId": stage_id,
                "sha256": actual_sha,
                "filename": filename,
                "size": len(content),
                "mime": mime,
            }
        )
    try:
        ensure_conversation_accepts(chat_type, resolved)
    except TeamsOutboundError as exc:
        raise _map_outbound_error(exc) from exc
    return resolved


@router.post(
    "/attachments/stage",
    response_model=SuccessEnvelope[TeamsAttachmentStageData],
    response_model_exclude_unset=True,
    openapi_extra={
        "requestBody": {
            "content": {
                "application/json": {"schema": TeamsAttachmentStageBody.model_json_schema()},
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
            }
        }
    },
)
async def stage_teams_attachment(
    request: Request,
    filename: Optional[str] = Query(default=None, max_length=255),
    cfg: "Config" = Depends(get_settings),
) -> Any:
    """Stage a Teams outbound attachment in `compose_staging` (<= 15 MB, Floor #7)."""
    from src.services.compose_staging import stage_attachment, sweep_stale

    raw_body = await request.body()
    content_type = (request.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    max_b64_bytes = (MAX_TEAMS_ATTACHMENT_BYTES * 4) // 3 + 64

    stage_filename: str
    raw_bytes: bytes
    if content_type == "application/json" or (not content_type and not filename):
        if len(raw_body) > max_b64_bytes + 4096:
            raise APIError(
                "E_INVALID_ARG",
                f"attachment exceeds {MAX_TEAMS_ATTACHMENT_BYTES // (1024 * 1024)}MB cap",
                http_status=413,
                source="cli",
            )
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except Exception as exc:
            raise APIError("E_INVALID_ARG", "invalid JSON attachment staging body", source="cli") from exc
        try:
            parsed = TeamsAttachmentStageBody.model_validate(payload)
        except ValidationError as exc:
            raise APIError("E_INVALID_ARG", "invalid attachment staging fields", source="cli") from exc
        stage_filename = parsed.filename.strip()
        if not stage_filename:
            raise APIError("E_INVALID_ARG", "filename must not be empty", source="cli")
        b64_compact = re.sub(r"\s+", "", parsed.contentBase64)
        if len(b64_compact) > max_b64_bytes:
            raise APIError(
                "E_INVALID_ARG",
                f"attachment exceeds {MAX_TEAMS_ATTACHMENT_BYTES // (1024 * 1024)}MB cap",
                http_status=413,
                source="cli",
            )
        try:
            raw_bytes = base64.b64decode(b64_compact, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise APIError("E_INVALID_ARG", "contentBase64 is not valid base64", source="cli") from exc
    else:
        stage_filename = (filename or "").strip()
        if not stage_filename:
            raise APIError("E_INVALID_ARG", "filename query param required", source="cli")
        raw_bytes = raw_body

    if not raw_bytes:
        raise APIError("E_INVALID_ARG", "empty attachment body", source="cli")
    if len(raw_bytes) > MAX_TEAMS_ATTACHMENT_BYTES:
        raise APIError(
            "E_INVALID_ARG",
            f"attachment exceeds {MAX_TEAMS_ATTACHMENT_BYTES // (1024 * 1024)}MB cap",
            http_status=413,
            source="cli",
        )

    await asyncio.to_thread(sweep_stale, cfg)
    staged = await asyncio.to_thread(stage_attachment, cfg, stage_filename, raw_bytes)
    sha256 = hashlib.sha256(raw_bytes).hexdigest()
    data = TeamsAttachmentStageData(
        stageId=str(staged["stage_id"]),
        filename=str(staged["filename"]),
        size=int(staged["size"]),
        mime=str(staged["mime"]),
        sha256=sha256,
    ).model_dump()
    return success_payload(data, request=request, source="cli")


@router.post(
    "/attachments/stage-existing",
    response_model=SuccessEnvelope[TeamsAttachmentStageData],
    response_model_exclude_unset=True,
)
async def stage_existing_teams_attachment(
    body: TeamsAttachmentStageExistingBody,
    request: Request,
    cfg: "Config" = Depends(get_settings),
    email_repo: "EmailRepository" = Depends(get_repository),
) -> Any:
    """Stage a library file or an email attachment for a Teams message without re-uploading it."""
    from src.teams.outbound_files import stage_existing_file

    library = _optional_library_service(str(cfg.sync_store_db_path), create_if_missing=True)
    try:
        data = await asyncio.to_thread(
            stage_existing_file,
            cfg,
            library=library,
            email_repo=email_repo,
            library_file_id=body.libraryFileId,
            email_attachment_id=body.emailAttachmentId,
        )
    except Exception as exc:
        raise _map_outbound_error(exc) from exc
    return success_payload(data, request=request, source="cli")


@router.post(
    "/conversations/{conversation_id}/send",
    response_model=SuccessEnvelope[TeamsOutboundItemDto],
    response_model_exclude_unset=True,
)
async def send_teams_message(
    conversation_id: str,
    body: TeamsSendBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Enqueue a manual user Teams message (optional undo window; delaySeconds=0 sends immediately)."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )

    if not body.bodyMarkdown.strip() and not body.attachments:
        raise APIError("E_INVALID_ARG", "bodyMarkdown or attachments required", source="sqlite")

    staged_attachments = await asyncio.to_thread(
        _resolve_staged_attachments,
        cfg,
        body.attachments,
        chat_type=str(_get(conv, "chat_type") or ""),
    )

    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))

    # Validate mentions against teams_conversation_member
    normalized_mentions: list[dict[str, str]] = []
    if body.mentions:
        from src.teams.normalizer import normalize_mri

        members = await asyncio.to_thread(
            repo.get_conversation_members,
            pinned_conv_id,
            account_id=resolved_account_id,
        )
        member_mris = {
            str(normalize_mri(_get(m, "mri")) or "").lower()
            for m in members
            if _get(m, "mri")
        }
        for mention in body.mentions:
            norm_mri = normalize_mri(mention.mri) or mention.mri.strip().lower()
            if mention.mentionType in ("person", "bot") and norm_mri not in member_mris:
                raise APIError(
                    "E_INVALID_ARG",
                    f"mention target {norm_mri!r} is not a member of conversation {pinned_conv_id!r}",
                    source="sqlite",
                )
            normalized_mentions.append(
                {
                    "mentionType": mention.mentionType,
                    "mri": norm_mri,
                    "displayName": mention.displayName.strip(),
                }
            )

    delay_seconds = DEFAULT_SEND_UNDO_SECONDS if body.delaySeconds is None else int(body.delaySeconds)

    def _enqueue_and_clear_draft() -> dict[str, Any]:
        row = outbound_store.enqueue_manual_send(
            resolved_account_id,
            pinned_conv_id,
            body.bodyMarkdown,
            reply_root_id=body.replyRootId,
            quoted_message_id=body.quotedMessageId,
            mentions=normalized_mentions,
            attachments=staged_attachments,
            delay_seconds=delay_seconds,
            audience_confirmed=bool(body.audienceConfirmed),
            consumed_proposal_id=body.consumedProposalId,
            runtime_enabled=bool(runtime["enabled"]),
        )
        repo.save_composer_draft(pinned_conv_id, None, account_id=resolved_account_id)
        return row

    try:
        item = await asyncio.to_thread(_enqueue_and_clear_draft)
    except Exception as exc:
        raise _map_outbound_error(exc) from exc

    if delay_seconds == 0:
        from src.teams.outbound import dispatch_outbound

        dispatched = await dispatch_outbound(
            item["outbound_id"],
            config=cfg,
            bridge=bridge,
            db_path=outbound_store.db_path,
        )
        if dispatched is not None:
            item = dispatched

    return success_payload(_outbound_to_dto(item, conv=conv, repo=repo).model_dump(), request=request, source="sqlite")


@router.get(
    "/conversations/{conversation_id}/outbound",
    response_model=SuccessEnvelope[TeamsOutboundListData],
    response_model_exclude_unset=True,
)
async def list_teams_conversation_outbound(
    conversation_id: str,
    request: Request,
    limit: int = Query(50, ge=1, le=200),
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """List active/recent outbound rows (`proposed|queued|sending|sent|unknown|failed`) for optimistic UI."""
    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    recent_sent_cutoff_ms = int(time.time() * 1000) - 15 * 60 * 1000
    rows = await asyncio.to_thread(
        repo.list_outbound,
        pinned_conv_id,
        account_id=resolved_account_id,
        statuses=("proposed", "queued", "sending", "sent", "unknown", "failed"),
        sent_since_ms=recent_sent_cutoff_ms,
        limit=limit + 1,
    )
    has_more = len(rows) > limit
    page_rows = rows[-limit:] if has_more else rows
    items = [_outbound_to_dto(r, conv=conv, repo=repo) for r in page_rows]
    data = TeamsOutboundListData(
        conversationId=pinned_conv_id,
        items=items,
        has_more=has_more,
        next_cursor=None,
        total=len(items),
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "has_more": has_more},
    )


@router.post(
    "/outbound/{outbound_id}/cancel",
    response_model=SuccessEnvelope[TeamsOutboundItemDto],
    response_model_exclude_unset=True,
)
async def cancel_teams_outbound(
    outbound_id: str,
    request: Request,
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
) -> Any:
    """Undo a queued Teams send (`queued -> cancelled`)."""
    try:
        item = await asyncio.to_thread(outbound_store.cancel_outbound, outbound_id)
    except Exception as exc:
        raise _map_outbound_error(exc) from exc
    return success_payload(_outbound_to_dto(item).model_dump(), request=request, source="sqlite")


@router.post(
    "/outbound/{outbound_id}/retry",
    response_model=SuccessEnvelope[TeamsOutboundItemDto],
    response_model_exclude_unset=True,
)
async def retry_teams_outbound(
    outbound_id: str,
    request: Request,
    body: Optional[TeamsOutboundRetryBody] = Body(default=None),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Explicit user retry on a `failed` outbound item (only after reconciliation confirmed absent)."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    audience_confirmed = bool(body.audienceConfirmed) if body is not None else False
    try:
        item = await asyncio.to_thread(
            outbound_store.retry_outbound,
            outbound_id,
            delay_seconds=0,
            audience_confirmed=audience_confirmed,
            runtime_enabled=bool(runtime["enabled"]),
        )
    except Exception as exc:
        raise _map_outbound_error(exc) from exc

    from src.teams.outbound import dispatch_outbound

    dispatched = await dispatch_outbound(
        item["outbound_id"],
        config=cfg,
        bridge=bridge,
        db_path=outbound_store.db_path,
    )
    if dispatched is not None:
        item = dispatched
    return success_payload(_outbound_to_dto(item).model_dump(), request=request, source="sqlite")


@router.post(
    "/outbound/{outbound_id}/discard",
    response_model=SuccessEnvelope[TeamsOutboundItemDto],
    response_model_exclude_unset=True,
)
async def discard_teams_outbound(
    outbound_id: str,
    request: Request,
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
) -> Any:
    """Discard a `failed` or `proposed` outbound item."""
    try:
        item = await asyncio.to_thread(outbound_store.discard_outbound, outbound_id)
    except Exception as exc:
        raise _map_outbound_error(exc) from exc
    return success_payload(_outbound_to_dto(item).model_dump(), request=request, source="sqlite")


@router.delete(
    "/conversations/{conversation_id}/messages/{message_id}",
    response_model=SuccessEnvelope[TeamsDeleteMessageData],
    response_model_exclude_unset=True,
)
async def delete_teams_message(
    conversation_id: str,
    message_id: int,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Explicit post-send recall/soft-delete of own message via bridge + D4 local tombstone."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )

    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    msg = await asyncio.to_thread(
        repo.get_message,
        pinned_conv_id,
        message_id,
        account_id=resolved_account_id,
    )
    if msg is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams message {message_id} not found",
            source="sqlite",
        )
    if not bool(_get(msg, "is_from_me", 0)):
        raise APIError(
            "E_AUTH_FAILED",
            "cannot recall or delete another user's Teams message",
            http_status=403,
            source="sqlite",
        )
    existing_deleted = _get(msg, "deleted_at_ms")
    if existing_deleted is not None:
        return success_payload(
            TeamsDeleteMessageData(
                conversationId=pinned_conv_id,
                messageId=message_id,
                deleted=True,
                deletedAtMs=int(existing_deleted),
            ).model_dump(),
            request=request,
            source="sqlite",
        )

    try:
        await bridge.delete_message(pinned_conv_id, message_id)
    except Exception as exc:
        raise _map_bridge_error(exc, default_msg="failed to delete Teams message") from exc

    now_ms = int(time.time() * 1000)
    tombstoned = await asyncio.to_thread(
        repo.mark_message_deleted_local,
        pinned_conv_id,
        message_id,
        account_id=resolved_account_id,
        deleted_at_ms=now_ms,
    )
    del_ts = int(_get(tombstoned, "deleted_at_ms") or now_ms) if tombstoned else now_ms
    return success_payload(
        TeamsDeleteMessageData(
            conversationId=pinned_conv_id,
            messageId=message_id,
            deleted=True,
            deletedAtMs=del_ts,
        ).model_dump(),
        request=request,
        source="sqlite",
    )


# ---------------------------------------------------------------------------
# M3 Derived AI Layer, Proposals, Send-Approved (10 Floors) & Group Watch
# ---------------------------------------------------------------------------


def _normalize_digest_citations(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    normalized: list[dict[str, Any]] = []
    seen: set[int] = set()
    for c in raw:
        if not isinstance(c, dict):
            continue
        raw_mid = c.get("messageId") if c.get("messageId") is not None else c.get("message_id")
        try:
            mid = int(raw_mid)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if mid <= 0 or mid in seen:
            continue
        seen.add(mid)
        sender_raw = c.get("senderName") if c.get("senderName") is not None else c.get("sender")
        sender = (
            clean_teams_public_label(str(sender_raw), fallback="") or None
            if sender_raw is not None
            else None
        )
        sent_raw = c.get("sentAtMs") if c.get("sentAtMs") is not None else c.get("sent_at_ms")
        sent_ms: Optional[int] = None
        if sent_raw is not None:
            try:
                sent_ms = int(sent_raw)
            except (TypeError, ValueError):
                sent_ms = None
        normalized.append(
            {
                "messageId": mid,
                "senderName": sender,
                "sentAtMs": sent_ms,
            }
        )
    return normalized


def _digest_to_dto(row: Any) -> TeamsDigestItemDto:
    member_ids = _get(row, "member_message_ids")
    if member_ids is None:
        member_ids = _parse_json_field(_get(row, "member_message_ids_json"), [])
    ai_topics = _get(row, "ai_topics")
    if ai_topics is None:
        ai_topics = _parse_json_field(_get(row, "ai_topics_json"), [])
    citations = _get(row, "citations")
    if citations is None:
        citations = _parse_json_field(_get(row, "citations_json"), [])

    raw_summary = _get(row, "ai_summary")
    ai_summary = (
        redact_teams_sensitive_urls(str(raw_summary)) if raw_summary is not None else None
    )
    sanitized_topics: list[dict[str, Any]] = []
    if isinstance(ai_topics, list):
        for t in ai_topics:
            if not isinstance(t, dict):
                continue
            item = dict(t)
            if isinstance(item.get("title"), str):
                item["title"] = redact_teams_sensitive_urls(item["title"])
            if isinstance(item.get("summary"), str):
                item["summary"] = redact_teams_sensitive_urls(item["summary"])
            sanitized_topics.append(item)

    return TeamsDigestItemDto(
        id=int(_get(row, "id")),
        accountId=str(_get(row, "account_id", "")),
        conversationId=str(_get(row, "conversation_id", "")),
        firstMessageId=int(_get(row, "first_message_id", 0)),
        lastMessageId=int(_get(row, "last_message_id", 0)),
        memberMessageIds=[int(x) for x in member_ids] if isinstance(member_ids, list) else [],
        segmenterVersion=int(_get(row, "segmenter_version", 1)),
        digestKind=str(_get(row, "digest_kind") or "unread"),  # type: ignore[arg-type]
        status=str(_get(row, "status", "open")),  # type: ignore[arg-type]
        aiSummary=ai_summary,
        aiTopics=sanitized_topics,
        citations=_normalize_digest_citations(citations),
        createdAtMs=int(_get(row, "created_at_ms", 0) or 0),
        updatedAtMs=int(_get(row, "updated_at_ms", 0) or 0),
    )


def attention_row_to_dto(row: Any) -> TeamsAttentionItemDto:
    """Convert a `teams_attention` row dict into `TeamsAttentionItemDto` (shared with `/api/today`)."""
    conv_id = str(_get(row, "conversation_id", ""))
    chat_type = _get(row, "chat_type")
    trig_msg_id = int(_get(row, "trigger_message_id", 0))
    trig_root_id = _get(row, "trigger_thread_root_id")
    raw_preview = _get(row, "trigger_preview")
    return TeamsAttentionItemDto(
        id=int(_get(row, "id")),
        accountId=str(_get(row, "account_id", "")),
        conversationId=conv_id,
        conversationDisplayName=clean_teams_public_label(
            _get(row, "conversation_display_name"),
            fallback=_fallback_chat_title(str(chat_type or "group")),
        ),
        chatType=chat_type,
        triggerMessageId=trig_msg_id,
        triggerThreadRootId=trig_root_id,
        triggerSenderMri=_get(row, "trigger_sender_mri"),
        triggerSenderName=clean_teams_public_label(_get(row, "trigger_sender_name"), fallback="") or None,
        triggerPreview=(
            redact_teams_sensitive_urls(str(raw_preview)) if raw_preview is not None else None
        ),
        triggerSentAtMs=_get(row, "trigger_sent_at_ms"),
        reason=str(_get(row, "reason", "mention")),  # type: ignore[arg-type]
        state=str(_get(row, "state", "open")),  # type: ignore[arg-type]
        answeredByMessageId=_get(row, "answered_by_message_id"),
        snoozedUntilMs=_get(row, "snoozed_until_ms"),
        updatedAtMs=int(_get(row, "updated_at_ms", 0) or 0),
        teamsWebUrl=_build_teams_web_url(
            conv_id,
            chat_type=chat_type,
            message_id=trig_msg_id,
            thread_root_id=trig_root_id,
        ),
    )


@router.get(
    "/conversations/{conversation_id}/digests",
    response_model=SuccessEnvelope[TeamsDigestListData],
    response_model_exclude_unset=True,
)
async def list_teams_conversation_digests(
    conversation_id: str,
    request: Request,
    limit: int = Query(20, ge=1, le=100),
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """List latest `teams_digest` summaries and citations for a conversation."""
    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    rows = await asyncio.to_thread(
        repo.list_digests,
        pinned_conv_id,
        account_id=resolved_account_id,
        limit=limit + 1,
    )
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    items = [_digest_to_dto(r) for r in page_rows]
    data = TeamsDigestListData(
        conversationId=pinned_conv_id,
        items=items,
        has_more=has_more,
        next_cursor=None,
        total=len(items),
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "has_more": has_more},
    )


@router.post(
    "/conversations/{conversation_id}/digests/generate",
    response_model=SuccessEnvelope[TeamsDigestListData],
    response_model_exclude_unset=True,
)
async def generate_teams_conversation_digests(
    conversation_id: str,
    request: Request,
    body: Optional[TeamsDigestGenerateBody] = None,
    limit: int = Query(20, ge=1, le=100),
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    digest_engine: Any = Depends(get_teams_digest_engine),
) -> Any:
    """Generate/refresh LLM segment digests for a conversation on demand."""
    from src.llm_agent.client import LLMCallError

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError(
            "E_DISABLED",
            "Microsoft Teams integration is disabled",
            http_status=403,
            source="sqlite",
        )

    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    if str(_get(conv, "ai_policy") or "enabled") != "enabled":
        raise APIError(
            "E_AI_POLICY_DISABLED",
            "AI processing is disabled for this conversation",
            http_status=409,
            source="sqlite",
        )

    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    model = str(runtime["digest_model"] or DEFAULT_TEAMS_DIGEST_MODEL)
    req_locale = body.locale.strip() if (body and body.locale) else None
    if req_locale:
        await asyncio.to_thread(
            repo.set_sync_state,
            "teams.ui_language",
            "en-US" if req_locale.lower().startswith("en") else "zh-CN",
        )

    try:
        await digest_engine.recompute_conversation_digests_with_llm(
            resolved_account_id,
            pinned_conv_id,
            model=model,
            only_after_message_id=(body.unreadAfterId if body else None),
            kind=(body.kind if body else "unread"),
            today_start_ms=(body.todayStartMs if body else None),
            locale=req_locale,
            force=bool(body.force if body else False),
        )
    except LLMCallError as exc:
        raise APIError(
            "E_LLM_FAILED",
            str(exc),
            http_status=502,
            source="llm",
        ) from exc

    rows = await asyncio.to_thread(
        repo.list_digests,
        pinned_conv_id,
        account_id=resolved_account_id,
        limit=limit + 1,
    )
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    items = [_digest_to_dto(r) for r in page_rows]
    data = TeamsDigestListData(
        conversationId=pinned_conv_id,
        items=items,
        has_more=has_more,
        next_cursor=None,
        total=len(items),
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "has_more": has_more},
    )


@router.get(
    "/attention",
    response_model=SuccessEnvelope[TeamsAttentionListData],
    response_model_exclude_unset=True,
)
async def list_teams_attention(
    request: Request,
    state: str = Query("open", pattern="^(open|snoozed|answered|dismissed|all)$"),
    conversation_id: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """List message-level `teams_attention` items."""
    states = (
        ("open", "snoozed", "answered", "dismissed")
        if state == "all"
        else (state,)
    )
    rows = await asyncio.to_thread(
        repo.list_attention,
        account_id=account_id,
        states=states,
        conversation_id=conversation_id,
        limit=limit + 1,
        offset=offset,
    )
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    items = [attention_row_to_dto(r) for r in page_rows]
    next_cursor = str(offset + len(items)) if has_more else None
    data = TeamsAttentionListData(
        items=items,
        has_more=has_more,
        next_cursor=next_cursor,
        total=len(items),
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "has_more": has_more},
    )


@router.post(
    "/attention/{attention_id}/dismiss",
    response_model=SuccessEnvelope[TeamsAttentionItemDto],
    response_model_exclude_unset=True,
)
async def dismiss_teams_attention(
    attention_id: int,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Dismiss a `teams_attention` item (`state -> 'dismissed'`)."""
    updated = await asyncio.to_thread(
        repo.dismiss_attention,
        attention_id,
        account_id=account_id,
    )
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams attention {attention_id} not found",
            source="sqlite",
        )
    return success_payload(attention_row_to_dto(updated).model_dump(), request=request, source="sqlite")


@router.post(
    "/attention/{attention_id}/resolve",
    response_model=SuccessEnvelope[TeamsAttentionItemDto],
    response_model_exclude_unset=True,
)
async def resolve_teams_attention(
    attention_id: int,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Mark a `teams_attention` item solved (`state -> 'answered'`)."""
    updated = await asyncio.to_thread(
        repo.resolve_attention,
        attention_id,
        account_id=account_id,
    )
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams attention {attention_id} not found",
            source="sqlite",
        )
    return success_payload(attention_row_to_dto(updated).model_dump(), request=request, source="sqlite")


@router.post(
    "/attention/{attention_id}/snooze",
    response_model=SuccessEnvelope[TeamsAttentionItemDto],
    response_model_exclude_unset=True,
)
async def snooze_teams_attention(
    attention_id: int,
    request: Request,
    body: Optional[TeamsAttentionSnoozeBody] = None,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Snooze a `teams_attention` item until `snoozedUntilMs` (or `minutes` from now, default 60)."""
    now_ms = int(time.time() * 1000)
    if body and body.snoozedUntilMs is not None:
        until_ms = int(body.snoozedUntilMs)
    else:
        mins = int(body.minutes) if (body and body.minutes is not None) else 60
        until_ms = now_ms + mins * 60_000

    updated = await asyncio.to_thread(
        repo.snooze_attention,
        attention_id,
        until_ms,
        account_id=account_id,
        now_ms=now_ms,
    )
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams attention {attention_id} not found",
            source="sqlite",
        )
    return success_payload(attention_row_to_dto(updated).model_dump(), request=request, source="sqlite")


@router.post(
    "/outbound/preflight",
    response_model=SuccessEnvelope[TeamsOutboundPreflightData],
    response_model_exclude_unset=True,
)
async def preflight_teams_outbound(
    body: TeamsOutboundPreflightBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
) -> Any:
    """Authoritative pre-approval evaluation for audience, cross-conversation provenance, and URLs."""
    from src.teams.normalizer import canonical_conversation_id
    from src.teams.send_guard import (
        TeamsSendApprovalError,
        extract_urls,
        validate_security_floors,
    )

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError(
            "E_DISABLED",
            "Microsoft Teams integration is disabled",
            http_status=403,
            source="sqlite",
        )

    conv = await asyncio.to_thread(repo.get_conversation, body.conversationId, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {body.conversationId!r} not found",
            source="sqlite",
        )

    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    chat_type = str(_get(conv, "chat_type") or "group")

    merged_sources: list[str] = []
    seen_sources: set[str] = set()
    if body.proposedOutboundId:
        prop = await asyncio.to_thread(outbound_store.get_outbound, body.proposedOutboundId)
        if prop is not None:
            parsed_prop_sources = _parse_json_field(prop.get("read_sources_json"), [])
            if isinstance(parsed_prop_sources, list):
                for s in parsed_prop_sources:
                    norm = canonical_conversation_id(str(s).strip())
                    if norm and norm not in seen_sources:
                        seen_sources.add(norm)
                        merged_sources.append(norm)
    if body.readSources is not None:
        for s in body.readSources:
            norm = canonical_conversation_id(str(s).strip())
            if norm and norm not in seen_sources:
                seen_sources.add(norm)
                merged_sources.append(norm)

    effective_sources: Optional[list[str]] = (
        merged_sources if (body.readSources is not None or body.proposedOutboundId) else None
    )

    from src.teams.send_guard import is_effective_roster_known  # noqa: PLC0415

    member_count = int(_get(conv, "member_count", 0) or 0)
    has_external = bool(_get(conv, "has_external_members", 0))
    roster_known = is_effective_roster_known(conv)

    if body.bodyMarkdown.strip():
        try:
            evaluation = await asyncio.to_thread(
                validate_security_floors,
                outbound_store.db,
                account_id=resolved_account_id,
                conversation_id=pinned_conv_id,
                reply_root_id=body.replyRootId,
                quoted_message_id=body.quotedMessageId,
                body_markdown=body.bodyMarkdown,
                mentions=[m.model_dump() for m in body.mentions],
                attachments=(),
                origin="agent",
                read_sources=effective_sources,
                audience_confirmed=True,
                proposed_outbound_id=body.proposedOutboundId,
                check_rate_floor=False,
            )
            conv_name = clean_teams_public_label(
                evaluation.conversation_name,
                fallback=_fallback_chat_title(chat_type),
            )
            roster_known = bool(evaluation.roster_known)
            requires_audience_confirm = False
            cross_warning = evaluation.cross_conversation_warning
            detected_urls = evaluation.detected_urls
            resolved_mentions_dto = [
                TeamsOutboundMentionDto(
                    mentionType=str(m.get("mentionType") or "person"),  # type: ignore[arg-type]
                    mri=str(m.get("mri") or ""),
                    displayName=clean_teams_public_label(
                        str(m.get("displayName") or m.get("mri") or ""),
                        fallback="",
                    )
                    or str(m.get("mri") or ""),
                )
                for m in evaluation.resolved_mentions
            ]
        except TeamsSendApprovalError as exc:
            raise APIError(exc.code, exc.message, http_status=exc.http_status, source="sqlite") from exc
    else:
        raw_title = (
            _get(conv, "resolved_display_name")
            or _get(conv, "display_name")
            or _get(conv, "topic")
            or ""
        )
        conv_name = clean_teams_public_label(
            str(raw_title),
            fallback=_fallback_chat_title(chat_type),
        )
        requires_audience_confirm = False
        norm_target = canonical_conversation_id(pinned_conv_id)
        cross_warning = bool(merged_sources and any(s != norm_target for s in merged_sources))
        detected_urls = extract_urls(body.bodyMarkdown)
        resolved_mentions_dto = []

    read_source_labels = await asyncio.to_thread(
        _resolve_read_source_labels, repo, resolved_account_id, merged_sources
    )
    warnings = ["cross_conversation_warning"] if cross_warning else []
    data = TeamsOutboundPreflightData(
        accountId=resolved_account_id,
        conversationId=pinned_conv_id,
        conversationName=conv_name,
        chatType=chat_type,
        memberCount=member_count,
        hasExternalMembers=has_external,
        rosterKnown=roster_known,
        requiresAudienceConfirm=requires_audience_confirm,
        crossConversationWarning=cross_warning,
        readSources=merged_sources,
        readSourceLabels=read_source_labels,
        detectedUrls=detected_urls,
        resolvedMentions=resolved_mentions_dto,
        warnings=warnings,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/proposals",
    response_model=SuccessEnvelope[TeamsOutboundItemDto],
    response_model_exclude_unset=True,
)
async def create_teams_proposal(
    body: TeamsProposalCreateBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
) -> Any:
    """Create a `status='proposed'` agent draft (`teams_reply_propose`). Never sends."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError(
            "E_DISABLED",
            "Microsoft Teams integration is disabled",
            http_status=403,
            source="sqlite",
        )
    conv = await asyncio.to_thread(repo.get_conversation, body.conversationId, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {body.conversationId!r} not found",
            source="sqlite",
        )
    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    mentions_payload = [m.model_dump() for m in body.mentions]
    attachments_payload = await asyncio.to_thread(
        _resolve_staged_attachments,
        cfg,
        body.attachments,
        chat_type=str(_get(conv, "chat_type") or ""),
    )

    try:
        item = await asyncio.to_thread(
            outbound_store.enqueue_agent_proposal,
            resolved_account_id,
            pinned_conv_id,
            body.bodyMarkdown,
            reply_root_id=body.replyRootId,
            quoted_message_id=body.quotedMessageId,
            mentions=mentions_payload,
            attachments=attachments_payload,
            origin_run_id=body.originRunId,
            read_sources=body.readSources,
        )
    except Exception as exc:
        raise _map_outbound_error(exc) from exc
    retain_proposal_files(cfg, attachments_payload)

    return success_payload(_outbound_to_dto(item, conv=conv, repo=repo).model_dump(), request=request, source="sqlite")


@router.post(
    "/proposals/{outbound_id}/approve",
    response_model=SuccessEnvelope[TeamsProposalApproveData],
    response_model_exclude_unset=True,
)
async def approve_teams_proposal(
    outbound_id: str,
    request: Request,
    body: Optional[TeamsProposalApproveBody] = None,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Approve a `proposed` draft in the UI -> queues `teams_outbound` (and dispatches if delaySeconds=0)."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    eff_body = (
        body.bodyMarkdown
        if (body is not None and body.bodyMarkdown is not None)
        else None
    )
    if eff_body is not None and not eff_body.strip():
        raise APIError("E_INVALID_ARG", "bodyMarkdown must not be empty", source="sqlite")

    audience_confirmed = bool(body.audienceConfirmed) if body is not None else False
    cross_confirmed = bool(body.crossConversationConfirmed) if body is not None else False
    delay_seconds = (
        DEFAULT_SEND_UNDO_SECONDS
        if (body is None or body.delaySeconds is None)
        else int(body.delaySeconds)
    )
    try:
        item, evaluation = await asyncio.to_thread(
            outbound_store.approve_proposal_with_floors,
            outbound_id,
            body_markdown=eff_body,
            delay_seconds=delay_seconds,
            audience_confirmed=audience_confirmed,
            cross_conversation_confirmed=cross_confirmed,
            require_cross_conversation_confirm=True,
            runtime_enabled=bool(runtime["enabled"]),
        )
    except Exception as exc:
        raise _map_outbound_error(exc) from exc

    parsed_read_sources = _parse_json_field(item.get("read_sources_json"), None)
    read_sources_list = (
        [str(s).strip() for s in parsed_read_sources if isinstance(s, str) and s.strip()]
        if isinstance(parsed_read_sources, list)
        else []
    )

    if delay_seconds == 0:
        from src.teams.outbound import dispatch_outbound

        dispatched = await dispatch_outbound(
            item["outbound_id"],
            config=cfg,
            bridge=bridge,
            db_path=outbound_store.db_path,
        )
        if dispatched is not None:
            item = dispatched

    base_dto = _outbound_to_dto(item, repo=repo)
    resolved_mentions_dto = [
        TeamsOutboundMentionDto(
            mentionType=str(m.get("mentionType") or "person"),  # type: ignore[arg-type]
            mri=str(m.get("mri") or ""),
            displayName=clean_teams_public_label(
                str(m.get("displayName") or m.get("mri") or ""),
                fallback="",
            )
            or str(m.get("mri") or ""),
        )
        for m in evaluation.resolved_mentions
    ]
    warnings: list[str] = ["cross_conversation_warning"] if evaluation.cross_conversation_warning else []
    base_payload = base_dto.model_dump(
        exclude={
            "readSources",
            "readSourceLabels",
            "crossConversationWarning",
            "detectedUrls",
            "requiresAudienceConfirm",
            "rosterKnown",
            "memberCount",
            "hasExternalMembers",
        }
    )
    read_source_labels = await asyncio.to_thread(
        _resolve_read_source_labels, repo, item.get("account_id"), read_sources_list
    )
    data = TeamsProposalApproveData(
        **base_payload,
        conversationName=clean_teams_public_label(
            evaluation.conversation_name,
            fallback=_fallback_chat_title(evaluation.chat_type),
        ),
        chatType=evaluation.chat_type,
        memberCount=evaluation.member_count,
        hasExternalMembers=evaluation.has_external_members,
        rosterKnown=bool(getattr(evaluation, "roster_known", True)),
        requiresAudienceConfirm=evaluation.requires_audience_confirm,
        crossConversationWarning=evaluation.cross_conversation_warning,
        readSources=read_sources_list,
        readSourceLabels=read_source_labels,
        warnings=warnings,
        detectedUrls=evaluation.detected_urls,
        resolvedMentions=resolved_mentions_dto,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/send-approved",
    response_model=SuccessEnvelope[TeamsSendApprovedData],
    response_model_exclude_unset=True,
)
async def send_approved_teams_message(
    body: TeamsSendApprovedBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    outbound_store: "TeamsOutboundStore" = Depends(get_teams_outbound_store),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Gateway `teams_prepare_send` endpoint: atomic double guard (HMAC + teams-v1 + 10 Floors) + ledger + enqueue."""
    from src.teams.send_guard import (
        TeamsSendApprovalError,
        TeamsSendLedger,
        verify_and_enqueue_teams_send,
    )

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    conv = await asyncio.to_thread(repo.get_conversation, body.conversationId, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {body.conversationId!r} not found",
            source="sqlite",
        )

    resolved_account_id = str(_get(conv, "account_id"))
    pinned_conv_id = str(_get(conv, "conversation_id"))
    raw_mentions = [m.model_dump() for m in body.mentions]
    raw_attachments = await asyncio.to_thread(
        _resolve_staged_attachments,
        cfg,
        body.attachments,
        chat_type=str(_get(conv, "chat_type") or ""),
    )

    delay_seconds = (
        DEFAULT_SEND_UNDO_SECONDS if body.delaySeconds is None else int(body.delaySeconds)
    )
    try:
        item, evaluation = await asyncio.to_thread(
            verify_and_enqueue_teams_send,
            outbound_store,
            account_id=resolved_account_id,
            conversation_id=pinned_conv_id,
            reply_root_id=body.replyRootId,
            quoted_message_id=body.quotedMessageId,
            body_markdown=body.bodyMarkdown,
            mentions=raw_mentions,
            attachments=raw_attachments,
            token=body.approvalToken,
            content_hash=body.contentHash,
            idempotency_key=body.idempotencyKey,
            expires_at=int(body.expiresAt),
            origin=body.origin,
            origin_run_id=body.originRunId,
            read_sources=body.readSources,
            audience_confirmed=bool(body.audienceConfirmed),
            cross_conversation_confirmed=bool(body.crossConversationConfirmed),
            require_cross_conversation_confirm=(body.origin == "agent"),
            approval_context_hash=body.approvalContextHash,
            proposed_outbound_id=body.proposedOutboundId,
            delay_seconds=delay_seconds,
            runtime_enabled=bool(runtime["enabled"]),
        )
    except TeamsSendApprovalError as exc:
        raise APIError(exc.code, exc.message, http_status=exc.http_status, source="bridge") from exc

    if delay_seconds == 0:
        from src.teams.outbound import dispatch_outbound

        dispatched = await dispatch_outbound(
            item["outbound_id"],
            config=cfg,
            bridge=bridge,
            db_path=outbound_store.db_path,
        )
        if dispatched is not None:
            item = dispatched
            if item.get("status") == "sent":
                await asyncio.to_thread(
                    TeamsSendLedger(outbound_store.db).mark_sent,
                    body.idempotencyKey,
                    server_message_id=item.get("server_message_id"),
                    client_message_id=item.get("client_message_id"),
                )

    base_dto = _outbound_to_dto(item)
    resolved_mentions_dto = [
        TeamsOutboundMentionDto(
            mentionType=str(m.get("mentionType") or "person"),  # type: ignore[arg-type]
            mri=str(m.get("mri") or ""),
            displayName=clean_teams_public_label(
                str(m.get("displayName") or m.get("mri") or ""),
                fallback="",
            )
            or str(m.get("mri") or ""),
        )
        for m in evaluation.resolved_mentions
    ]
    base_payload = base_dto.model_dump(
        exclude={
            "readSources",
            "crossConversationWarning",
            "detectedUrls",
            "requiresAudienceConfirm",
            "rosterKnown",
            "memberCount",
            "hasExternalMembers",
        }
    )
    data = TeamsSendApprovedData(
        **base_payload,
        conversationName=clean_teams_public_label(
            evaluation.conversation_name,
            fallback=_fallback_chat_title(evaluation.chat_type),
        ),
        chatType=evaluation.chat_type,
        memberCount=evaluation.member_count,
        hasExternalMembers=evaluation.has_external_members,
        rosterKnown=bool(getattr(evaluation, "roster_known", True)),
        requiresAudienceConfirm=evaluation.requires_audience_confirm,
        crossConversationWarning=evaluation.cross_conversation_warning,
        detectedUrls=evaluation.detected_urls,
        resolvedMentions=resolved_mentions_dto,
        audienceConfirmed=bool(body.audienceConfirmed),
        scheduled=item.get("status") == "queued",
        sent=item.get("status") == "sent",
        undoWindowSeconds=delay_seconds if item.get("status") == "queued" else 0,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/conversations/{conversation_id}/watch",
    response_model=SuccessEnvelope[TeamsWatchData],
    response_model_exclude_unset=True,
)
async def set_teams_conversation_watch(
    conversation_id: str,
    body: TeamsWatchBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Toggle AI watch / follow-up subscription metadata for a conversation."""
    res = await asyncio.to_thread(
        repo.set_conversation_watch,
        conversation_id,
        bool(body.watched),
        account_id=account_id,
    )
    if res is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    data = TeamsWatchData(
        conversationId=str(res["conversation_id"]),
        watched=bool(res["watched"]),
        syncPolicyEffective=str(res["sync_policy_effective"]),  # type: ignore[arg-type]
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# M4 Calendar Meeting Links & Structured Transcripts
# ---------------------------------------------------------------------------


def _meeting_link_to_dto(row: Any) -> TeamsMeetingLinkDto:
    return TeamsMeetingLinkDto(
        icalUid=str(_get(row, "ical_uid", "")),
        threadId=str(_get(row, "thread_id", "")),
        rootMessageId=_get(row, "root_message_id"),
        joinUrl=_get(row, "join_url"),
        linkSource=str(_get(row, "link_source", "manual")),  # type: ignore[arg-type]
        accessStatus=str(_get(row, "access_status", "ok")),  # type: ignore[arg-type]
        linkedAtMs=int(_get(row, "linked_at_ms", 0) or 0),
    )


def _transcript_summary_to_dto(row: Any) -> TeamsTranscriptSummaryDto:
    speakers = _get(row, "speakers")
    if speakers is None:
        speakers = _parse_json_field(_get(row, "speakers_json"), [])
    raw_doc_link = _get(row, "document_link")
    if raw_doc_link is not None:
        doc_str = str(raw_doc_link).strip()
        safe_doc_link = (
            None
            if (not doc_str or is_sensitive_teams_url(doc_str))
            else redact_teams_sensitive_urls(doc_str)
        )
    else:
        safe_doc_link = None
    safe_speakers: list[str] = []
    if isinstance(speakers, list):
        for s in speakers:
            cleaned = clean_teams_public_label(str(s), fallback="")
            if cleaned:
                safe_speakers.append(cleaned)
    return TeamsTranscriptSummaryDto(
        id=int(_get(row, "id")),
        accountId=str(_get(row, "account_id", "")),
        threadId=str(_get(row, "thread_id", "")),
        recordingStartMs=int(_get(row, "recording_start_ms", 0) or 0),
        recordingEndMs=_get(row, "recording_end_ms"),
        meetingTitle=clean_teams_public_label(_get(row, "meeting_title"), fallback="") or None,
        source=str(_get(row, "source", "working_set_files")),  # type: ignore[arg-type]
        driveId=_get(row, "drive_id"),
        meetingCallId=_get(row, "meeting_call_id"),
        documentLink=safe_doc_link,
        speakers=safe_speakers,
        entryCount=int(_get(row, "entry_count", 0) or 0),
        ingestedAtMs=int(_get(row, "ingested_at_ms", 0) or 0),
        libraryFileId=_get(row, "library_file_id"),
    )


@router.get(
    "/meetings/by-event/{ical_uid}",
    response_model=SuccessEnvelope[TeamsMeetingByEventData],
    response_model_exclude_unset=True,
)
async def get_teams_meeting_by_event(
    ical_uid: str,
    request: Request,
    repo: "TeamsRepository" = Depends(get_teams_repo),
    linker: "TeamsMeetingLinker" = Depends(get_teams_meeting_linker),
    transcript_svc: "TeamsTranscriptService" = Depends(get_teams_transcript_service),
) -> Any:
    """Return linked Teams meeting thread(s), conversation metadata, and transcripts for an `ical_uid`."""

    def _load() -> dict[str, Any]:
        link_rows = linker.get_links_by_event(ical_uid)
        links_dto = [_meeting_link_to_dto(r) for r in link_rows]
        primary_link = links_dto[0] if links_dto else None

        conv_dto: Optional[TeamsConversationSummaryDto] = None
        seen_tids: set[int] = set()
        transcripts_dto: list[TeamsTranscriptSummaryDto] = []
        for lr in link_rows:
            tid = str(_get(lr, "thread_id", ""))
            if not tid:
                continue
            if conv_dto is None:
                conv = repo.get_conversation(tid)
                if conv is not None:
                    conv_dto = _conversation_to_dto(conv)
            for tr in transcript_svc.list_transcripts_for_thread(tid):
                tr_id = int(_get(tr, "id"))
                if tr_id not in seen_tids:
                    seen_tids.add(tr_id)
                    transcripts_dto.append(_transcript_summary_to_dto(tr))

        return TeamsMeetingByEventData(
            icalUid=ical_uid,
            linked=bool(links_dto),
            link=primary_link,
            links=links_dto,
            conversation=conv_dto,
            transcripts=transcripts_dto,
        ).model_dump()

    data = await asyncio.to_thread(_load)
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/meetings/link",
    response_model=SuccessEnvelope[TeamsMeetingLinkDto],
    response_model_exclude_unset=True,
)
async def link_teams_meeting_manual(
    body: TeamsMeetingLinkCreateBody,
    request: Request,
    linker: "TeamsMeetingLinker" = Depends(get_teams_meeting_linker),
) -> Any:
    """Manually link a calendar event (`icalUid`) to a Teams meeting/channel `threadId`."""
    try:
        row = await asyncio.to_thread(
            linker.link_manual,
            body.icalUid,
            body.threadId,
            root_message_id=body.rootMessageId,
            join_url=body.joinUrl,
        )
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    return success_payload(_meeting_link_to_dto(row).model_dump(), request=request, source="sqlite")


@router.delete(
    "/meetings/link",
    response_model=SuccessEnvelope[TeamsMeetingUnlinkData],
    response_model_exclude_unset=True,
)
async def unlink_teams_meeting(
    request: Request,
    ical_uid: Optional[str] = Query(None, alias="icalUid"),
    thread_id: Optional[str] = Query(None, alias="threadId"),
    body: Optional[TeamsMeetingUnlinkBody] = Body(default=None),
    linker: "TeamsMeetingLinker" = Depends(get_teams_meeting_linker),
) -> Any:
    """Unlink a calendar event (`icalUid`) from a Teams `threadId` (supports query or JSON body)."""
    uid = (ical_uid if ical_uid is not None else (body.icalUid if body else "")).strip()
    tid = (thread_id if thread_id is not None else (body.threadId if body else "")).strip()
    if not uid or not tid:
        raise APIError("E_INVALID_ARG", "icalUid and threadId are required", source="sqlite")
    unlinked = await asyncio.to_thread(linker.unlink, uid, tid)
    data = TeamsMeetingUnlinkData(
        icalUid=uid,
        threadId=tid,
        unlinked=bool(unlinked),
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/meetings/sync",
    response_model=SuccessEnvelope[TeamsMeetingSyncData],
    response_model_exclude_unset=True,
)
async def sync_teams_meetings(
    request: Request,
    body: Optional[TeamsMeetingSyncBody] = Body(default=None),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    linker: "TeamsMeetingLinker" = Depends(get_teams_meeting_linker),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Run Tier-1 ICS X-prop linking and (when online) Tier-2 `calendarView` GOID linking."""
    ics_res = await asyncio.to_thread(linker.sync_ics_links)
    cv_fetched = 0
    cv_matched = 0
    bridge_status: Optional[str] = None

    include_cv = True if body is None else bool(body.includeCalendarView)
    if include_cv:
        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"]:
            bridge_status = "disabled"
        elif runtime["sync_paused"]:
            bridge_status = "paused"
        else:
            try:
                cv_res = await linker.sync_calendar_view_links(
                    bridge,
                    start_date=body.startDate if body else None,
                    end_date=body.endDate if body else None,
                    priority="p0",
                )
                cv_fetched = int(cv_res.get("fetched", 0) or 0)
                cv_matched = int(cv_res.get("matched", 0) or 0)
                bridge_status = "ok"
            except Exception as exc:  # noqa: BLE001 — preserve Tier-1 ICS links when bridge offline
                code = str(getattr(exc, "code", "") or "").lower()
                bridge_status = code or "offline"

    data = TeamsMeetingSyncData(
        icsScanned=int(ics_res.get("scanned", 0) or 0),
        icsLinked=int(ics_res.get("linked", 0) or 0),
        calendarViewFetched=cv_fetched,
        calendarViewMatched=cv_matched,
        bridgeStatus=bridge_status,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.get(
    "/transcripts/{transcript_id}",
    response_model=SuccessEnvelope[TeamsTranscriptDetailData],
    response_model_exclude_unset=True,
)
async def get_teams_transcript_detail(
    transcript_id: int,
    request: Request,
    transcript_svc: "TeamsTranscriptService" = Depends(get_teams_transcript_service),
) -> Any:
    """Return full structured `teams_transcript` + `entries` (integer ms offsets)."""
    detail = await asyncio.to_thread(transcript_svc.get_transcript_detail, transcript_id)
    if detail is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams transcript {transcript_id} not found",
            source="sqlite",
        )
    summary = _transcript_summary_to_dto(detail)
    entries = [
        TeamsTranscriptEntryDto(
            ordinal=int(_get(e, "ordinal", 0)),
            startOffsetMs=int(_get(e, "start_offset_ms", 0)),
            endOffsetMs=int(_get(e, "end_offset_ms", 0)),
            speakerName=clean_teams_public_label(_get(e, "speaker_name"), fallback=""),
            text=redact_teams_sensitive_urls(str(_get(e, "text") or "")),
        )
        for e in (_get(detail, "entries") or [])
    ]
    data = TeamsTranscriptDetailData(
        **summary.model_dump(),
        entries=entries,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/conversations/{conversation_id}/transcripts/sync",
    response_model=SuccessEnvelope[TeamsTranscriptSyncData],
    response_model_exclude_unset=True,
)
async def sync_teams_conversation_transcripts(
    conversation_id: str,
    request: Request,
    body: Optional[TeamsTranscriptSyncBody] = Body(default=None),
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
    transcript_svc: "TeamsTranscriptService" = Depends(get_teams_transcript_service),
) -> Any:
    """Fetch and ingest meeting transcripts on-demand and optionally project into `library.db`."""
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    resolved_acct = account_id
    if not resolved_acct:
        conv = await asyncio.to_thread(repo.get_conversation, conversation_id)
        if conv is not None:
            resolved_acct = str(_get(conv, "account_id"))
        else:
            primary = await asyncio.to_thread(repo.get_primary_account)
            if primary is not None:
                resolved_acct = str(_get(primary, "account_id"))
    if not resolved_acct:
        raise APIError(
            "E_INVALID_STATE",
            "no active Teams account available for transcript sync",
            http_status=409,
            source="sqlite",
        )

    project_library = True if body is None else bool(body.projectLibrary)
    propose_matter_update = True if body is None else bool(body.proposeMatterUpdate)
    meeting_date = body.meetingDate if body else None

    if project_library and transcript_svc.library_service is None:
        lib_svc = _optional_library_service(str(cfg.sync_store_db_path), create_if_missing=True)
        if lib_svc is not None:
            transcript_svc.library_service = lib_svc

    try:
        res = await transcript_svc.sync_thread_transcripts(
            conversation_id,
            account_id=resolved_acct,
            bridge=bridge,
            meeting_date=meeting_date,
            priority="p0",
            project_library=project_library,
            propose_matter_update=propose_matter_update,
            skip_if_forbidden=False,
        )
    except Exception as exc:
        raise _map_bridge_error(exc, default_msg="failed to sync Teams transcripts") from exc

    tr_row = res.get("transcript")
    tr_list = res.get("transcripts") or []
    data = TeamsTranscriptSyncData(
        status=str(res.get("status") or "ok"),
        threadId=str(res.get("thread_id") or conversation_id),
        transcript=_transcript_summary_to_dto(tr_row) if tr_row else None,
        transcripts=[_transcript_summary_to_dto(t) for t in tr_list],
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# M5 Channel Coverage/Follow & Contacts Density/Suggestions
# ---------------------------------------------------------------------------


def _channel_to_dto(row: Any) -> TeamsChannelDto:
    conv_id = str(_get(row, "conversation_id", ""))
    team_id = _get(row, "team_id")
    tenant_id = _get(row, "tenant_id")
    raw_display = _get(row, "display_name") or _get(row, "topic") or ""
    display_name = clean_teams_public_label(
        str(raw_display),
        fallback=_fallback_chat_title("channel"),
    )
    raw_topic = _get(row, "topic")
    topic = (
        clean_teams_public_label(str(raw_topic), fallback="") or None
        if raw_topic is not None
        else None
    )
    raw_team_name = _get(row, "team_name")
    team_name = (
        clean_teams_public_label(str(raw_team_name), fallback="") or None
        if raw_team_name is not None
        else None
    )
    is_fav = bool(_get(row, "is_favorite", False))
    sync_eff = str(_get(row, "sync_policy_effective") or "mentions_only")
    followed = bool(_get(row, "followed")) if "followed" in (row if isinstance(row, dict) else {}) else bool(is_fav or sync_eff == "full")
    return TeamsChannelDto(
        accountId=str(_get(row, "account_id", "")),
        conversationId=conv_id,
        teamId=team_id,
        teamName=team_name,
        topic=topic,
        displayName=display_name,
        isFavorite=is_fav,
        followed=followed,
        syncPolicyUser=_get(row, "sync_policy_user"),
        syncPolicyEffective=sync_eff,  # type: ignore[arg-type]
        accessStatus=str(_get(row, "access_status") or "ok"),
        lastMessageAtMs=_get(row, "last_message_at_ms"),
        updatedAtMs=int(_get(row, "updated_at_ms", 0) or 0),
        teamsWebUrl=_build_teams_web_url(
            conv_id,
            chat_type="channel",
            tenant_id=tenant_id,
            team_id=team_id,
            display_name=display_name,
        ),
    )


@router.get(
    "/channels",
    response_model=SuccessEnvelope[TeamsChannelListData],
    response_model_exclude_unset=True,
)
async def list_teams_channels(
    request: Request,
    sync_remote: bool = Query(False),
    limit: int = Query(200, ge=1, le=500),
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """List Teams channels (`chatType='channel'`) with follow and sync policy metadata."""
    synced_remote = False
    bridge_status: Optional[str] = None
    if sync_remote:
        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if not runtime["enabled"]:
            bridge_status = "disabled"
        elif runtime["sync_paused"]:
            bridge_status = "paused"
        else:
            resolved_acct = account_id
            if not resolved_acct:
                primary = await asyncio.to_thread(repo.get_primary_account)
                if primary is not None:
                    resolved_acct = str(_get(primary, "account_id"))
            if not resolved_acct:
                bridge_status = "no_account"
            else:
                try:
                    csa = await bridge.get_csa_teams()
                    await asyncio.to_thread(repo.upsert_csa_channels, resolved_acct, csa)
                    synced_remote = True
                    bridge_status = "ok"
                except Exception as exc:  # noqa: BLE001 — degrade gracefully to cached channels
                    code = str(getattr(exc, "code", "") or "").lower()
                    bridge_status = code or "offline"

    rows = await asyncio.to_thread(repo.list_channels, account_id=account_id, limit=limit + 1)
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    items = [_channel_to_dto(r) for r in page_rows]
    data = TeamsChannelListData(
        items=items,
        has_more=has_more,
        next_cursor=None,
        total=len(items),
        syncedRemote=synced_remote,
        bridgeStatus=bridge_status,
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "has_more": has_more},
    )


@router.post(
    "/channels/{conversation_id}/follow",
    response_model=SuccessEnvelope[TeamsChannelFollowData],
    response_model_exclude_unset=True,
)
async def follow_teams_channel(
    conversation_id: str,
    body: TeamsChannelFollowBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Toggle channel follow (`syncPolicyUser='full'` when followed, `'mentions_only'` otherwise)."""
    try:
        updated = await asyncio.to_thread(
            repo.set_channel_follow,
            conversation_id,
            bool(body.followed),
            account_id=account_id,
        )
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    if updated is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams channel {conversation_id!r} not found",
            source="sqlite",
        )
    data = TeamsChannelFollowData(
        conversationId=str(_get(updated, "conversation_id", conversation_id)),
        followed=bool(_get(updated, "followed", body.followed)),
        isFavorite=bool(_get(updated, "is_favorite", body.followed)),
        syncPolicyUser=_get(updated, "sync_policy_user"),
        syncPolicyEffective=str(_get(updated, "sync_policy_effective") or "mentions_only"),  # type: ignore[arg-type]
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.get(
    "/contacts/density",
    response_model=SuccessEnvelope[TeamsContactDensityListData],
    response_model_exclude_unset=True,
)
async def get_teams_contacts_density(
    request: Request,
    email: Optional[str] = Query(None, max_length=320),
    limit: int = Query(200, ge=1, le=500),
    projection: "TeamsContactProjection" = Depends(get_teams_contact_projection),
) -> Any:
    """Return per-email Teams interaction density computed from `teams_person_cache` + `teams_message`."""
    rows = await asyncio.to_thread(
        projection.get_interaction_density,
        email=email,
        limit=limit + 1,
    )
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    items = [
        TeamsContactDensityItemDto(
            email=str(r["email"]),
            mri=str(r.get("mri") or ""),
            displayName=clean_teams_public_label(r.get("display_name"), fallback="") or None,
            jobTitle=r.get("job_title"),
            department=r.get("department"),
            companyName=r.get("company_name"),
            isExternal=bool(r.get("is_external", False)),
            messageCount=int(r.get("message_count", 0) or 0),
            lastMessageAtMs=r.get("last_message_at_ms"),
            conversationCount=int(r.get("conversation_count", 0) or 0),
        )
        for r in page_rows
    ]
    data = TeamsContactDensityListData(
        items=items,
        has_more=has_more,
        next_cursor=None,
        total=len(items),
    ).model_dump()
    return success_payload(
        data,
        request=request,
        source="sqlite",
        meta_extra={"count": len(items), "has_more": has_more},
    )


@router.post(
    "/contacts/sync-suggestions",
    response_model=SuccessEnvelope[TeamsContactSuggestionsSyncData],
    response_model_exclude_unset=True,
)
async def sync_teams_contact_suggestions(
    request: Request,
    body: Optional[TeamsContactSuggestionsSyncBody] = Body(default=None),
    email: Optional[str] = Query(None, max_length=320),
    projection: "TeamsContactProjection" = Depends(get_teams_contact_projection),
) -> Any:
    """Trigger idempotent `contact_suggestion` (`type='identity'`) sync from Teams profiles."""
    target_email = (body.email if body and body.email is not None else email) or None
    res = await asyncio.to_thread(projection.sync_contact_suggestions, email=target_email)
    suggestions = [
        TeamsContactSuggestionCreatedDto(
            id=int(s["id"]),
            contactId=int(s["contact_id"]),
            email=str(s["email"]),
            type=str(s["type"]),
            field=str(s["field"]),
            value=str(s["value"]),
            status=str(s["status"]),
            evidenceFingerprint=str(s["evidence_fingerprint"]),
        )
        for s in (res.get("suggestions") or [])
    ]
    data = TeamsContactSuggestionsSyncData(
        scannedProfiles=int(res.get("scanned_profiles", 0) or 0),
        matchedContacts=int(res.get("matched_contacts", 0) or 0),
        suggestionsCreated=int(res.get("suggestions_created", 0) or 0),
        suggestionsSkipped=int(res.get("suggestions_skipped", 0) or 0),
        suggestions=suggestions,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


# ---------------------------------------------------------------------------
# M6 Cross-Domain Ecosystem Linkage Endpoints
# ---------------------------------------------------------------------------


def _sanitize_human_title(value: Any, fallback: str = "") -> str:
    return clean_teams_public_label(
        str(value or ""),
        fallback=fallback,
    )


@router.get(
    "/contacts/{contact_id}/activity",
    response_model=SuccessEnvelope[TeamsContactActivityData],
    response_model_exclude_unset=True,
)
async def get_teams_contact_activity(
    contact_id: int,
    request: Request,
    projection: "TeamsContactProjection" = Depends(get_teams_contact_projection),
) -> Any:
    """Return Teams activity summary and shared conversations for a contact."""
    res = await asyncio.to_thread(projection.get_contact_activity, contact_id)
    convs_dto = [
        TeamsContactActivityConversationDto(
            conversationId=str(c["conversationId"]),
            displayName=_sanitize_human_title(
                c.get("displayName"),
                _fallback_chat_title(str(c.get("chatType") or "group")),
            ),
            chatType=str(c.get("chatType") or "group"),  # type: ignore[arg-type]
            messageCount=int(c.get("messageCount", 0) or 0),
            lastMessageAtMs=c.get("lastMessageAtMs"),
            lastMessagePreview=(
                redact_teams_sensitive_urls(str(c.get("lastMessagePreview")))
                if c.get("lastMessagePreview") is not None
                else None
            ),
            memberCount=int(c.get("memberCount", 0) or 0),
            teamsWebUrl=_build_teams_web_url(
                str(c["conversationId"]),
                chat_type=str(c.get("chatType") or "group"),
                tenant_id=c.get("tenantId"),
                team_id=c.get("teamId"),
                display_name=c.get("displayName"),
            ),
        )
        for c in (res.get("conversations") or [])
    ]
    data = TeamsContactActivityData(
        contactId=int(res.get("contactId", contact_id)),
        emails=[str(e) for e in (res.get("emails") or [])],
        primaryMri=res.get("primaryMri"),
        totalMessageCount=int(res.get("totalMessageCount", 0) or 0),
        lastMessageAtMs=res.get("lastMessageAtMs"),
        oneOnOneConversationId=res.get("oneOnOneConversationId"),
        conversations=convs_dto,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/attachments/{attachment_id}/save-to-library",
    response_model=SuccessEnvelope[TeamsSaveToLibraryData],
    response_model_exclude_unset=True,
)
async def save_teams_attachment_to_library(
    attachment_id: int,
    request: Request,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    att_lib_svc: Any = Depends(get_teams_attachment_library_service),
) -> Any:
    """Archive a Teams attachment (file or inline image) into `library.db`."""
    att = await asyncio.to_thread(repo.get_attachment_for_active_account, attachment_id)
    if att is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams attachment {attachment_id} not found",
            source="sqlite",
        )
    if str(att.get("cache_state") or "") == "gone":
        raise APIError(
            "E_MEDIA_GONE",
            f"Teams attachment {attachment_id} is no longer available",
            http_status=410,
            source="sqlite",
        )

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"] and str(att.get("cache_state") or "") != "cached":
        raise APIError(
            "E_DISABLED",
            "Teams integration is disabled",
            http_status=409,
            source="bridge",
        )
    if runtime["sync_paused"] and str(att.get("cache_state") or "") != "cached":
        raise APIError(
            "E_INVALID_STATE",
            "Teams sync is paused",
            http_status=503,
            source="bridge",
        )

    try:
        maybe_coro = att_lib_svc.save_attachment_to_library(attachment_id, created_by="user")
        res = await maybe_coro if inspect.isawaitable(maybe_coro) else maybe_coro
    except LookupError as exc:
        raise APIError("E_NOT_FOUND", str(exc), source="sqlite") from exc
    except FileNotFoundError as exc:
        raise APIError("E_NOT_FOUND", str(exc), source="sqlite") from exc
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    except Exception as exc:
        raise _map_bridge_error(exc, default_msg="failed to archive Teams attachment to library") from exc

    if not isinstance(res, dict):
        raise APIError(
            "E_INTERNAL",
            "Unexpected response from TeamsAttachmentLibraryService",
            http_status=500,
            source="sqlite",
        )
    file_id = res.get("fileId") if res.get("fileId") is not None else res.get("file_id")
    virtual_path = res.get("virtualPath") if res.get("virtualPath") is not None else res.get("virtual_path")
    already_archived = bool(
        res.get("alreadyArchived") if "alreadyArchived" in res else res.get("already_archived", False)
    )
    if file_id is None or virtual_path is None:
        raise APIError(
            "E_INTERNAL",
            "Attachment archival did not return fileId and virtualPath",
            http_status=500,
            source="sqlite",
        )
    data = TeamsSaveToLibraryData(
        fileId=int(file_id),
        virtualPath=str(virtual_path),
        alreadyArchived=already_archived,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/attachments/{attachment_id}/read",
    response_model=SuccessEnvelope[TeamsAttachmentReadData],
    response_model_exclude_unset=True,
)
async def read_teams_attachment_content(
    attachment_id: int,
    request: Request,
    body: Optional[TeamsAttachmentReadBody] = Body(default=None),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    att_lib_svc: Any = Depends(get_teams_attachment_library_service),
) -> Any:
    """Archive (if needed) a Teams attachment to Library, run text/OCR extraction, and optionally return image bytes."""
    from src.library.constants import READ_TOOL_MAX_BYTES
    from src.library.service import TEXT_KINDS, LibraryError

    req_body = body or TeamsAttachmentReadBody()
    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError(
            "E_DISABLED",
            "Teams integration is disabled",
            http_status=409,
            source="bridge",
        )

    active_acct = await asyncio.to_thread(repo.get_active_primary_account)
    if active_acct is None:
        raise APIError(
            "E_AUTH_REQUIRED",
            "No active Teams account",
            http_status=403,
            source="sqlite",
        )

    att = await asyncio.to_thread(repo.get_attachment_for_active_account, attachment_id)
    if att is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams attachment {attachment_id} not found",
            source="sqlite",
        )
    if str(att.get("conversation_ai_policy") or "") != "enabled":
        raise APIError(
            "E_AI_POLICY_DISABLED",
            "AI processing is disabled for this conversation",
            http_status=403,
            source="sqlite",
        )
    if att.get("deleted_at_ms") is not None or str(att.get("cache_state") or "") == "gone":
        raise APIError(
            "E_MEDIA_GONE",
            f"Teams attachment {attachment_id} is no longer available",
            http_status=410,
            source="sqlite",
        )

    conv_id = str(att.get("conversation_id") or "")
    if runtime["sync_paused"] and str(att.get("cache_state") or "") != "cached":
        raise APIError(
            "E_INVALID_STATE",
            "Teams sync is paused",
            http_status=503,
            source="bridge",
        )

    if getattr(att_lib_svc, "library_service", None) is None:
        lib_svc = _optional_library_service(str(cfg.sync_store_db_path), create_if_missing=True)
        if lib_svc is None:
            raise APIError(
                "E_INVALID_STATE",
                "Library service is unavailable",
                http_status=503,
                source="sqlite",
            )
        att_lib_svc.library_service = lib_svc

    try:
        save_kwargs: dict[str, Any] = {
            "created_by": "teams_agent",
            "expected_account_id": str(active_acct["account_id"]),
            "require_ai_enabled": True,
        }
        if req_body.localOnly:
            save_kwargs["local_only"] = True
        maybe_coro = att_lib_svc.save_attachment_to_library(attachment_id, **save_kwargs)
        archive_res = await maybe_coro if inspect.isawaitable(maybe_coro) else maybe_coro
    except PermissionError as exc:
        msg = str(exc)
        if "E_AI_POLICY_DISABLED" in msg:
            raise APIError("E_AI_POLICY_DISABLED", msg, http_status=403, source="sqlite") from exc
        raise APIError("E_REMOTE_FETCH_FORBIDDEN", msg, http_status=403, source="sqlite") from exc
    except LookupError as exc:
        raise APIError("E_NOT_FOUND", str(exc), source="sqlite") from exc
    except FileNotFoundError as exc:
        raise APIError("E_NOT_FOUND", str(exc), source="sqlite") from exc
    except LibraryError as exc:
        if exc.reason == "too_large":
            raise _attachment_too_large_error() from exc
        raise APIError(exc.code, exc.message, hint=exc.hint, source="library") from exc
    except ValueError as exc:
        raise APIError("E_INVALID_ARG", str(exc), source="sqlite") from exc
    except Exception as exc:
        logger.warning(
            f"[teams] attachment {attachment_id} read failed "
            f"[{getattr(exc, 'code', type(exc).__name__)}]: {exc}"
        )
        raise _map_attachment_read_error(exc) from exc

    file_id = archive_res.get("fileId") if archive_res.get("fileId") is not None else archive_res.get("file_id")
    virtual_path = archive_res.get("virtualPath") if archive_res.get("virtualPath") is not None else archive_res.get("virtual_path")
    already_archived = bool(
        archive_res.get("alreadyArchived")
        if "alreadyArchived" in archive_res
        else archive_res.get("already_archived", False)
    )
    if file_id is None:
        raise APIError("E_INTERNAL", "Attachment archival did not return fileId", http_status=500, source="sqlite")

    lib_svc = att_lib_svc.library_service
    resolved_file_id = int(file_id)

    def _read_from_library() -> dict[str, Any]:
        file_meta = lib_svc.file(resolved_file_id, max_bytes=READ_TOOL_MAX_BYTES)
        kind_lib = str(file_meta.get("kind") or "other")
        inline_content = file_meta.get("content")
        if kind_lib in TEXT_KINDS and isinstance(inline_content, str):
            full_text: Optional[str]
            full_text, compacted = _compact_markup_source(inline_content, kind_lib)
            status = "extracted"
            extractor: Optional[str] = "native"
            hint: Optional[str] = (
                "Styles and embedded base64 data were left out; all text and scripts are kept."
                if compacted
                else None
            )
        else:
            text_res = lib_svc.file_text(resolved_file_id, max_bytes=READ_TOOL_MAX_BYTES)
            status = str(text_res.get("text_status") or "pending")
            raw_md = text_res.get("markdown")
            full_text = str(raw_md) if (status == "extracted" and raw_md is not None) else None
            extractor = text_res.get("extractor")
            hint = text_res.get("hint")

        offset = int(req_body.offset)
        max_chars = int(req_body.maxChars)
        sliced_text: Optional[str] = None
        returned_chars = 0
        total_chars = 0
        truncated = False
        next_offset: Optional[int] = None
        if full_text is not None:
            safe_full_text = redact_teams_sensitive_urls(full_text)
            total_chars = len(safe_full_text)
            sliced_text = safe_full_text[offset : offset + max_chars]
            returned_chars = len(sliced_text)
            if offset + returned_chars < total_chars:
                truncated = True
                next_offset = offset + returned_chars

        image_base64: Optional[str] = None
        image_mime: Optional[str] = None
        if req_body.includeImage:
            img_res = lib_svc.file_image_base64(resolved_file_id)
            if img_res.get("available") and img_res.get("data"):
                image_base64 = str(img_res["data"])
                image_mime = str(img_res["media_type"] or "")
            elif not hint and img_res.get("hint"):
                hint = str(img_res["hint"])

        return {
            "filename": str(file_meta.get("filename") or att.get("name") or "") or None,
            "mime": str(file_meta.get("mime") or att.get("mime") or "") or None,
            "size_bytes": file_meta.get("size_bytes") if file_meta.get("size_bytes") is not None else att.get("size_bytes"),
            "virtual_path": str(file_meta.get("path") or virtual_path or "") or None,
            "status": status,
            "extractor": extractor,
            "text": sliced_text,
            "offset": offset,
            "returned_chars": returned_chars,
            "total_chars": total_chars,
            "truncated": truncated,
            "next_offset": next_offset,
            "hint": hint,
            "image_base64": image_base64,
            "image_mime": image_mime,
        }

    try:
        read_res = await asyncio.to_thread(_read_from_library)
    except LibraryError as exc:
        raise APIError(exc.code, exc.message, hint=exc.hint, source="library") from exc

    data = TeamsAttachmentReadData(
        attachmentId=int(attachment_id),
        conversationId=conv_id,
        messageId=int(att.get("message_id") or 0),
        kind=str(att.get("kind") or "file"),  # type: ignore[arg-type]
        filename=(
            clean_teams_public_label(str(read_res["filename"]), fallback="附件")
            if read_res["filename"]
            else None
        ),
        mime=read_res["mime"],
        sizeBytes=read_res["size_bytes"],
        libraryFileId=resolved_file_id,
        libraryPath=read_res["virtual_path"],
        alreadyArchived=already_archived,
        status=read_res["status"],
        extractor=read_res["extractor"],
        text=(
            redact_teams_sensitive_urls(str(read_res["text"]))
            if read_res["text"] is not None
            else None
        ),
        offset=read_res["offset"],
        returnedChars=read_res["returned_chars"],
        totalChars=read_res["total_chars"],
        truncated=read_res["truncated"],
        nextOffset=read_res["next_offset"],
        hint=read_res["hint"],
        imageBase64=read_res["image_base64"],
        imageMime=read_res["image_mime"],
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.get(
    "/library-ref",
    response_model=SuccessEnvelope[TeamsLibraryRefData],
    response_model_exclude_unset=True,
)
async def get_teams_library_ref(
    request: Request,
    source_ref: str = Query(..., alias="sourceRef", min_length=1, max_length=512),
    repo: "TeamsRepository" = Depends(get_teams_repo),
) -> Any:
    """Resolve Teams provenance metadata for a `library.db` `source_ref`."""
    try:
        from src.teams.attachments_library import TeamsAttachmentLibraryService
    except ImportError as exc:
        raise APIError(
            "E_NOT_IMPLEMENTED",
            "Teams attachment library service is not available",
            http_status=501,
            source="sqlite",
        ) from exc

    def _resolve() -> Any:
        return TeamsAttachmentLibraryService.resolve_library_provenance(repo, source_ref)

    raw_prov = await asyncio.to_thread(_resolve)
    if inspect.isawaitable(raw_prov):
        raw_prov = await raw_prov

    provenance: Optional[TeamsLibraryProvenanceDto] = None
    if isinstance(raw_prov, dict):
        chat_type = raw_prov.get("chatType") or raw_prov.get("chat_type")
        conv_title = raw_prov.get("conversationTitle") or raw_prov.get("conversation_title")
        provenance = TeamsLibraryProvenanceDto(
            kind=str(raw_prov.get("kind") or ""),
            sourceRef=str(raw_prov.get("sourceRef") or raw_prov.get("source_ref") or source_ref),
            conversationId=raw_prov.get("conversationId") or raw_prov.get("conversation_id"),
            conversationTitle=_sanitize_human_title(
                conv_title,
                _fallback_chat_title(str(chat_type or "group")),
            )
            if conv_title is not None
            else None,
            chatType=str(chat_type) if chat_type is not None else None,
            messageId=raw_prov.get("messageId") if raw_prov.get("messageId") is not None else raw_prov.get("message_id"),
            transcriptId=raw_prov.get("transcriptId") if raw_prov.get("transcriptId") is not None else raw_prov.get("transcript_id"),
            attachmentId=raw_prov.get("attachmentId") if raw_prov.get("attachmentId") is not None else raw_prov.get("attachment_id"),
        )

    data = TeamsLibraryRefData(provenance=provenance).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.get(
    "/conversations/{conversation_id}/meeting-context",
    response_model=SuccessEnvelope[TeamsMeetingContextData],
    response_model_exclude_unset=True,
)
async def get_teams_conversation_meeting_context(
    conversation_id: str,
    request: Request,
    linker: "TeamsMeetingLinker" = Depends(get_teams_meeting_linker),
) -> Any:
    """Return linked calendar event metadata and transcript counts for a Teams conversation."""
    res = await asyncio.to_thread(linker.get_meeting_context_for_conversation, conversation_id)
    raw_ev = res.get("linkedEvent")
    linked_event: Optional[TeamsMeetingContextEventDto] = None
    if isinstance(raw_ev, dict) and raw_ev.get("icalUid"):
        linked_event = TeamsMeetingContextEventDto(
            eventId=raw_ev.get("eventId"),
            icalUid=str(raw_ev["icalUid"]),
            summary=raw_ev.get("summary"),
            dtstart=raw_ev.get("dtstart"),
            dtend=raw_ev.get("dtend"),
            organizer=raw_ev.get("organizer"),
        )
    data = TeamsMeetingContextData(
        linkedEvent=linked_event,
        transcriptsCount=int(res.get("transcriptsCount", 0) or 0),
        latestTranscriptId=res.get("latestTranscriptId"),
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.post(
    "/conversations/ensure-one-on-one",
    response_model=SuccessEnvelope[TeamsEnsureOneOnOneData],
    response_model_exclude_unset=True,
)
async def ensure_teams_one_on_one_conversation(
    body: TeamsEnsureOneOnOneBody,
    request: Request,
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
    projection: "TeamsContactProjection" = Depends(get_teams_contact_projection),
) -> Any:
    """Ensure a 1:1 Teams conversation exists for a contact/MRI/email and return its ID."""
    from src.teams.direct_chat import (
        create_one_on_one,
        one_on_one_conversation_id,
        one_on_one_peer_mri,
    )

    conv_id = str(body.conversationId or "").strip() or None
    target_mri: Optional[str] = None
    resolved_name: Optional[str] = _sanitize_human_title(body.displayName) or None

    primary_acct = await asyncio.to_thread(repo.get_primary_account)
    if conv_id is None:
        target_mri, cache_name = await asyncio.to_thread(
            projection.resolve_one_on_one_target,
            contact_id=body.contactId,
            mri=body.mri,
            email=body.email,
        )
        if not resolved_name and cache_name:
            resolved_name = _sanitize_human_title(cache_name) or None
        if primary_acct is None or not target_mri:
            raise APIError(
                "E_NOT_FOUND",
                "Could not resolve a Teams identity for 1:1 conversation",
                source="sqlite",
            )
        conv_id = one_on_one_conversation_id(primary_acct.get("user_mri"), target_mri)
        if not conv_id:
            raise APIError(
                "E_INVALID_ARG",
                "Target user MRI does not have a valid Azure AD object ID",
                source="sqlite",
            )
    elif not conv_id.endswith("@unq.gbl.spaces"):
        raise APIError(
            "E_INVALID_ARG",
            "conversationId must be a valid 1:1 @unq.gbl.spaces ID",
            source="sqlite",
        )

    existing = await asyncio.to_thread(repo.get_conversation, conv_id)
    if existing is not None:
        data = TeamsEnsureOneOnOneData(
            conversationId=conv_id,
            created=False,
            conversation=_conversation_to_dto(existing),
        ).model_dump()
        return success_payload(data, request=request, source="sqlite")

    if body.conversationId:
        peer_mri = one_on_one_peer_mri(conv_id, primary_acct["user_mri"] if primary_acct else None)
        known_name = (
            await asyncio.to_thread(repo.get_known_person_name, peer_mri) if peer_mri else None
        )
        if not known_name:
            raise APIError(
                "E_NOT_FOUND",
                "conversationId does not belong to a known Teams person",
                source="sqlite",
            )
        resolved_name = resolved_name or _sanitize_human_title(known_name) or None

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    try:
        final_conv_id, created, conv_row = await create_one_on_one(
            repo,
            bridge,
            account_id=str(primary_acct["account_id"]) if primary_acct is not None else None,
            conversation_id=conv_id,
            display_name=resolved_name or _fallback_chat_title("oneOnOne"),
        )
    except Exception as exc:
        raise _map_bridge_error(exc, default_msg="failed to ensure Teams 1:1 conversation") from exc

    data = TeamsEnsureOneOnOneData(
        conversationId=final_conv_id,
        created=created,
        conversation=_conversation_to_dto(conv_row) if conv_row is not None else None,
    ).model_dump()
    return success_payload(data, request=request, source="sqlite")


@router.get(
    "/conversations/{conversation_id}/members",
    response_model=SuccessEnvelope[TeamsConversationMembersData],
    response_model_exclude_unset=True,
)
async def get_teams_conversation_members_endpoint(
    conversation_id: str,
    request: Request,
    refresh: bool = Query(False),
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """List synced conversation members with optional live bridge roster refresh."""
    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    resolved_account_id = str(_get(conv, "account_id"))
    chat_type = str(_get(conv, "chat_type") or "group")
    members_rows = await asyncio.to_thread(
        repo.get_conversation_members,
        conversation_id,
        account_id=resolved_account_id,
    )
    from src.teams.send_guard import is_effective_roster_known  # noqa: PLC0415

    synced_remote = False
    if chat_type == "oneOnOne" and (not members_rows or refresh):
        members_rows = await asyncio.to_thread(
            repo.ensure_one_on_one_members,
            conversation_id,
            resolved_account_id,
        )
        conv = await asyncio.to_thread(
            repo.get_conversation,
            conversation_id,
            account_id=resolved_account_id,
        ) or conv
    elif refresh or not members_rows or not is_effective_roster_known(conv):
        runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
        if runtime["enabled"] and not runtime["sync_paused"]:
            acct_row = await asyncio.to_thread(repo.get_primary_account)
            try:
                synced_remote = await asyncio.wait_for(
                    _run_roster_hydration_singleflight(
                        repo, bridge, acct_row, conv, priority="p0"
                    ),
                    timeout=20.0,
                )
            except Exception as exc:  # noqa: BLE001
                if refresh or not members_rows:
                    raise _map_bridge_error(exc, default_msg="failed to load members") from exc
                logger.debug(f"[teams] member refresh skipped for {conversation_id}: {exc}")
            if synced_remote:
                members_rows = await asyncio.to_thread(
                    repo.get_conversation_members,
                    conversation_id,
                    account_id=resolved_account_id,
                )
                conv = await asyncio.to_thread(
                    repo.get_conversation,
                    conversation_id,
                    account_id=resolved_account_id,
                ) or conv

    items = _member_rows_to_dtos(members_rows)
    data = TeamsConversationMembersData(
        conversationId=str(_get(conv, "conversation_id")),
        chatType=chat_type,  # type: ignore[arg-type]
        rosterKnown=bool(_get(conv, "roster_known", 0)),
        memberCount=int(_get(conv, "member_count", len(items)) or len(items)),
        hasExternalMembers=bool(_get(conv, "has_external_members", 0)),
        syncedRemote=synced_remote,
        items=items,
    ).model_dump()
    return success_payload(data, request=request, source="bridge" if synced_remote else "sqlite")


@router.get(
    "/people/search",
    response_model=SuccessEnvelope[TeamsPeopleSearchData],
    response_model_exclude_unset=True,
)
async def search_teams_people(
    request: Request,
    q: str = Query(..., min_length=1, max_length=128),
    limit: int = Query(15, ge=1, le=30),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Search directory people (local person cache merged with live Substrate suggestions)."""
    from src.teams.direct_chat import search_people

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    people, remote_included = await search_people(
        repo,
        bridge,
        q,
        limit=limit,
        remote=runtime["enabled"] and not runtime["sync_paused"],
    )

    items = [
        TeamsPersonSuggestionDto(
            mri=p["mri"],
            displayName=clean_teams_public_label(p.get("display_name"), fallback=p.get("email") or p["mri"]),
            email=p.get("email"),
            jobTitle=p.get("job_title"),
            department=p.get("department"),
            companyName=p.get("company_name"),
            isExternal=bool(p.get("is_external", False)),
            avatarUrl=f"/api/teams/avatars/user?mri={quote(p['mri'], safe='')}",
            conversationId=p["conversation_id"],
            hasExistingChat=p["has_existing_chat"],
        )
        for p in people
    ]
    data = TeamsPeopleSearchData(
        query=q,
        remoteIncluded=remote_included,
        items=items,
        total=len(items),
        has_more=False,
        next_cursor=None,
    ).model_dump()
    return success_payload(data, request=request, source="bridge" if remote_included else "sqlite")


@router.post(
    "/conversations/{conversation_id}/members",
    response_model=SuccessEnvelope[TeamsConversationMembersData],
    response_model_exclude_unset=True,
)
async def add_teams_group_members(
    conversation_id: str,
    body: TeamsAddMembersBody,
    request: Request,
    account_id: Optional[str] = Query(None, alias="accountId"),
    cfg: "Config" = Depends(get_settings),
    repo: "TeamsRepository" = Depends(get_teams_repo),
    bridge: "TeamsBridgeClient" = Depends(get_teams_bridge_client),
) -> Any:
    """Human-only UI route to add members to a standard Teams group chat (`chatType == 'group'`)."""
    from src.teams.normalizer import normalize_mri

    conv = await asyncio.to_thread(repo.get_conversation, conversation_id, account_id=account_id)
    if conv is None:
        raise APIError(
            "E_NOT_FOUND",
            f"Teams conversation {conversation_id!r} not found",
            source="sqlite",
        )
    chat_type = str(_get(conv, "chat_type") or "group")
    pinned_conv_id = str(_get(conv, "conversation_id"))
    resolved_account_id = str(_get(conv, "account_id"))
    if chat_type != "group" or not re.match(r"^19:(?!meeting_)[^@]+@thread\.v2$", pinned_conv_id, re.I):
        raise APIError(
            "E_INVALID_ARG",
            "Only standard group chats support adding members",
            http_status=400,
            source="sqlite",
        )

    runtime = await asyncio.to_thread(_read_runtime_settings, repo, cfg)
    if not runtime["enabled"]:
        raise APIError("E_DISABLED", "Teams integration is disabled", http_status=409, source="bridge")
    if runtime["sync_paused"]:
        raise APIError("E_INVALID_STATE", "Teams sync is paused", http_status=503, source="bridge")

    acct_row = await asyncio.to_thread(repo.get_primary_account)
    if acct_row is None or str(_get(acct_row, "account_id")) != resolved_account_id:
        raise APIError("E_ACCOUNT_CHANGED", "Active Teams account mismatch", http_status=409, source="sqlite")

    share_time: Optional[int] = None
    if body.shareHistoryMode == "all":
        share_time = 1
    elif body.shareHistoryMode == "days":
        share_time = max(1, int(time.time() * 1000) - int(body.shareHistoryDays) * 86_400_000)

    payload_members: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw_mri in body.mris:
        mri = normalize_mri(raw_mri)
        if not mri or mri in seen:
            continue
        seen.add(mri)
        entry: dict[str, Any] = {"mri": mri, "role": "Admin"}
        if share_time is not None:
            entry["shareHistoryTime"] = share_time
        payload_members.append(entry)

    if not payload_members:
        raise APIError("E_INVALID_ARG", "At least one valid member MRI is required", source="sqlite")

    expected_gen: Optional[int] = None
    try:
        health = await bridge.get_health()
        if isinstance(health, dict) and isinstance(health.get("sessionGeneration"), (int, float)):
            expected_gen = int(health["sessionGeneration"])
    except Exception:  # noqa: BLE001
        pass

    try:
        await bridge.add_conversation_members(
            pinned_conv_id,
            payload_members,
            expected_user_mri=_get(acct_row, "user_mri"),
            expected_tenant_id=_get(acct_row, "tenant_id"),
            expected_session_generation=expected_gen,
        )
    except Exception as exc:
        raise _map_bridge_error(exc, default_msg="failed to add members to Teams group chat") from exc

    await asyncio.to_thread(repo.invalidate_conversation_roster, resolved_account_id, pinned_conv_id)
    synced_remote = False
    try:
        synced_remote = await _hydrate_conversation_roster_from_bridge(
            repo, bridge, acct_row, conv, priority="p0"
        )
    except Exception as exc:  # noqa: BLE001
        logger.debug(f"[teams] post-add roster refresh skipped for {pinned_conv_id}: {exc}")

    members_rows = await asyncio.to_thread(
        repo.get_conversation_members,
        pinned_conv_id,
        account_id=resolved_account_id,
    )
    updated_conv = await asyncio.to_thread(
        repo.get_conversation,
        pinned_conv_id,
        account_id=resolved_account_id,
    ) or conv
    items = _member_rows_to_dtos(members_rows)
    data = TeamsConversationMembersData(
        conversationId=pinned_conv_id,
        chatType=chat_type,  # type: ignore[arg-type]
        rosterKnown=bool(_get(updated_conv, "roster_known", 0)),
        memberCount=int(_get(updated_conv, "member_count", len(items)) or len(items)),
        hasExternalMembers=bool(_get(updated_conv, "has_external_members", 0)),
        syncedRemote=synced_remote,
        items=items,
    ).model_dump()
    return success_payload(data, request=request, source="bridge")
