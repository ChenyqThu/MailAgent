"""Frozen M1 constants and vocabulary tables for Microsoft Teams integration.

Zero-dependency leaf module (stdlib typing only, no import side effects).
All CHECK constraints in ``src/teams/db.py`` reference these tuples directly.
"""

from __future__ import annotations

from typing import FrozenSet, Tuple

TEAMS_DB_FILENAME: str = "teams_store.db"
TEAMS_SCHEMA_VERSION: int = 2
NORMALIZER_VERSION: int = 3

TEAMS_MEDIA_DIRNAME: str = "teams_media"
TEAMS_STAGING_DIRNAME: str = "teams_staging"

DEFAULT_BRIDGE_HOST: str = "127.0.0.1"
DEFAULT_TEAMS_BRIDGE_PORT: int = 18790
LOCAL_TOKEN_HEADER: str = "X-MailAgent-Local-Token"
DEV_TOKEN_FILENAME: str = "bridge.dev.token"

AUTH_STATES: Tuple[str, ...] = (
    "ok",
    "reauth_required",
    "paused",
    "disconnected",
    "unknown",
)

CHAT_TYPES: Tuple[str, ...] = (
    "oneOnOne",
    "group",
    "meeting",
    "channel",
    "notes",
)

SYNC_POLICIES: Tuple[str, ...] = (
    "full",
    "mentions_only",
    "metadata_only",
    "ignored",
)

AI_POLICIES: Tuple[str, ...] = ("enabled", "disabled")

ACCESS_STATUSES: Tuple[str, ...] = ("ok", "forbidden", "not_found")

MESSAGE_KINDS: Tuple[str, ...] = ("user", "system", "call", "card", "bot")
NON_FTS_KINDS: FrozenSet[str] = frozenset(("system", "call"))

MENTION_TYPES: Tuple[str, ...] = (
    "person",
    "everyone",
    "team",
    "channel",
    "tag",
    "bot",
)

ATTACHMENT_KINDS: Tuple[str, ...] = (
    "image",
    "file",
    "card",
    "sticker",
    "recording",
    "link",
)

CACHE_STATES: Tuple[str, ...] = ("remote", "cached", "gone")

OUTBOUND_ORIGINS: Tuple[str, ...] = ("user", "agent")

OUTBOUND_STATUSES: Tuple[str, ...] = (
    "draft",
    "proposed",
    "queued",
    "sending",
    "sent",
    "unknown",
    "failed",
    "cancelled",
    "discarded",
)

DIGEST_STATUSES: Tuple[str, ...] = ("open", "closed")

ATTENTION_REASONS: Tuple[str, ...] = ("mention", "direct_question", "ai_request")
ATTENTION_STATES: Tuple[str, ...] = ("open", "answered", "dismissed", "snoozed")

MEETING_LINK_SOURCES: Tuple[str, ...] = ("ics_xprop", "teams_goid", "manual")
MEETING_ACCESS_STATUSES: Tuple[str, ...] = ("ok", "external_forbidden", "unknown")
TRANSCRIPT_SOURCES: Tuple[str, ...] = ("working_set_files", "ams_vtt")

TEAMS_OUTBOUND_CANONICAL_VERSION: str = "teams-v1"
MSTEAMS_PROVIDER: str = "msteams"

BRIDGE_ERROR_CODES: Tuple[str, ...] = (
    "AUTH_REQUIRED",
    "AUTH_EXPIRED",
    "REAUTH_REQUIRED",
    "FORBIDDEN",
    "THROTTLED",
    "CIRCUIT_OPEN",
    "SYNC_PAUSED",
    "NOT_FOUND",
    "INVALID_INPUT",
    "HOST_NOT_ALLOWED",
    "TIMEOUT",
    "NETWORK_ERROR",
    "UPSTREAM_ERROR",
    "BROWSER_ERROR",
    "KEY_UNAVAILABLE",
)

# Adaptive polling intervals (Review Q7 & Contract 1 §1.5)
POLL_INTERVAL_FOREGROUND_TEAMS_SEC: float = 15.0
POLL_INTERVAL_FOREGROUND_OTHER_SEC: float = 30.0
POLL_INTERVAL_BACKGROUND_SEC: float = 60.0
POLL_INTERVAL_IDLE_OR_BATTERY_SEC: float = 300.0

# Pushes closer together than this share one sync. A cycle costs about 3 requests, so a busy chat
# uses at most 18 of the bridge's 30 requests per minute.
PUSH_SYNC_MIN_GAP_SEC: float = 10.0

ACTIVITY_STATE_FOREGROUND_TEAMS: str = "foreground_teams"
ACTIVITY_STATE_FOREGROUND_OTHER: str = "foreground_other"
ACTIVITY_STATE_BACKGROUND: str = "background"
ACTIVITY_STATE_IDLE_OR_BATTERY: str = "idle_or_battery"
ACTIVITY_STATE_SLEEP: str = "sleep"

# Written by PUT /api/teams/activity; the app repeats it every 60 s while a window is visible,
# so an older report means the window is gone and the worker falls back to background.
ACTIVITY_SYNC_STATE_KEY: str = "teams.activity_json"
ACTIVITY_REPORT_TTL_MS: int = 150_000

# Resumable initial backfill budget & limits (Review Q7 & M0 S5)
BACKFILL_MAX_REQUESTS: int = 600
BACKFILL_MIN_WINDOW_SEC: int = 7200  # >= 2h total spread
BACKFILL_MIN_SPACING_SEC: float = BACKFILL_MIN_WINDOW_SEC / BACKFILL_MAX_REQUESTS  # 12.0s
BACKFILL_CONVERSATIONS_LIMIT: int = 200
BACKFILL_1ON1_DAYS: int = 90
BACKFILL_1ON1_MAX_MESSAGES: int = 500
BACKFILL_SMALL_GROUP_DAYS: int = 30
BACKFILL_SMALL_GROUP_MAX_MESSAGES: int = 300
SMALL_GROUP_MEMBER_LIMIT: int = 20
LARGE_GROUP_MEMBER_LIMIT: int = 50
BACKFILL_CHANNEL_DAYS: int = 14
BACKFILL_MEETING_WINDOW_DAYS: int = 30

# People resolution (lazy MRI -> profile cache)
PERSON_RESOLVE_BATCH_SIZE: int = 100
PERSON_CACHE_TTL_DAYS: int = 30
MS_PER_DAY: int = 86_400_000
PERSON_CACHE_TTL_MS: int = PERSON_CACHE_TTL_DAYS * MS_PER_DAY

# Media cache LRU default cap (256 MB)
DEFAULT_MEDIA_CACHE_MAX_BYTES: int = 256 * 1024 * 1024

# Default lightweight model for Teams unread/segment digests
DEFAULT_TEAMS_DIGEST_MODEL: str = "claude-haiku-5-5"
