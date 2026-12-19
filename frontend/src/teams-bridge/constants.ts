/**
 * Shared constants for the Node Teams Bridge (forked from msteams-mcp@0.33.2).
 * MCP, CLI, SEP-3415 events, wait_for_reply, and EDU Assignments constants removed (P0 #10).
 */

export const MIN_CONTENT_LENGTH = 5

export const DEFAULT_PAGE_SIZE = 25
export const MAX_PAGE_SIZE = 100
export const DEFAULT_THREAD_LIMIT = 50
export const MAX_THREAD_LIMIT = 200

export const DOWNLOAD_INACTIVITY_TIMEOUT_MS = 30_000
export const LOGIN_TIMEOUT_MS = 5 * 60 * 1000
export const SILENT_REFRESH_TIMEOUT_MS = 25_000

// Chat file attachments (P1 #18)
export const MAX_MESSAGE_ATTACHMENTS = 10
export const MAX_ATTACHMENT_SIZE_BYTES = 250 * 1024 * 1024
export const GRAPH_SIMPLE_UPLOAD_MAX_BYTES = 4 * 1024 * 1024
export const GRAPH_UPLOAD_CHUNK_UNIT_BYTES = 320 * 1024
export const GRAPH_UPLOAD_CHUNK_BYTES = 16 * GRAPH_UPLOAD_CHUNK_UNIT_BYTES
export const GRAPH_UPLOAD_REQUEST_TIMEOUT_MS = 120_000
export const GRAPH_INVITE_BATCH_SIZE = 50
export const TEAMS_CHAT_FILES_FOLDER = 'Microsoft Teams Chat Files'
export const UPLOAD_ROOTS_ENV = 'TEAMS_UPLOAD_ROOTS'

// Virtual Conversation IDs
export const VIRTUAL_CONVERSATION_PREFIX = '48:'
export const SELF_CHAT_ID = '48:notes'
export const NOTIFICATIONS_ID = '48:notifications'
export const SAVED_MESSAGES_ID = '48:saved'
export const FOLLOWED_THREADS_ID = '48:threads'

export const DEFAULT_ACTIVITY_LIMIT = 50
export const CHATSVC_FETCH_CONCURRENCY = 5

// Calendar/Meetings
export const DEFAULT_MEETING_DAYS_AHEAD = 7
export const DEFAULT_MEETING_LIMIT = 50
export const MAX_MEETING_LIMIT = 200

// Files
export const DEFAULT_FILES_PAGE_SIZE = 25
export const MAX_FILES_PAGE_SIZE = 100

// Token Refresh (P0 #7)
export const TOKEN_REFRESH_THRESHOLD_MS = 10 * 60 * 1000
export const PROACTIVE_REFRESH_AGE_MS = 20 * 3600 * 1000
export const PROACTIVE_TIMER_INTERVAL_MS = 15 * 60 * 1000
export const GRAPH_UNAVAILABLE_TTL_MS = 30 * 60 * 1000

// Outbound Scheduler & Circuit Breaker (P0 #3, M0 S5)
export const SCHEDULER_REFILL_RATE_PER_SEC = 0.5 // 30 req/min
export const SCHEDULER_BURST_CAPACITY = 5
export const SCHEDULER_MAX_CONCURRENT = 2 // 1 reserved for P0_INTERACTIVE
export const SCHEDULER_P2_REFILL_RATE_PER_SEC = 0.2 // 1 req / 5s
export const SCHEDULER_P2_BURST_CAPACITY = 1
export const CIRCUIT_BREAKER_THRESHOLD = 3
export const CIRCUIT_BREAKER_OPEN_MS = 15 * 60 * 1000 // 15 minutes
export const MAX_BACKOFF_CAP_MS = 15 * 60 * 1000

// Push channel (Trouter)
export const PUSH_PING_INTERVAL_MS = 30_000
export const PUSH_SILENCE_LIMIT_MS = 100_000
export const PUSH_CONNECT_TIMEOUT_MS = 20_000
export const PUSH_ROTATE_MS = 40 * 60 * 1000
export const PUSH_STABLE_MS = 60_000
export const PUSH_REGISTRATION_TTL_SEC = 3600
export const PUSH_BASE_BACKOFF_MS = 2_000
export const PUSH_MAX_BACKOFF_MS = 5 * 60 * 1000
export const PUSH_TOKEN_REJECTED_RETRY_MS = 15 * 60 * 1000

// User Identity
export const MRI_TYPE_PREFIX = '8:'
export const ORGID_PREFIX = 'orgid:'
export const MRI_ORGID_PREFIX = `${MRI_TYPE_PREFIX}${ORGID_PREFIX}`
export const MRI_BOT_PREFIX = '28:'

export const GRAPH_AUDIENCES = [
  'https://graph.microsoft.com',
  '00000003-0000-0000-c000-000000000000'
] as const

export const TEAMS_HOSTS = [
  'teams.cloud.microsoft',
  'teams.chat.microsoft.com',
  'teams.microsoft.com',
  'teams.live.com',
  'teams.microsoft.us',
  'dod.teams.microsoft.us'
] as const

/** Exact allowlisted credential hosts (M0 S1, S4; P0 #4). */
export const ALLOWED_CREDENTIAL_EXACT_HOSTS = new Set<string>([
  'teams.microsoft.com',
  'teams.cloud.microsoft',
  'teams.chat.microsoft.com',
  'teams.live.com',
  'teams.microsoft.us',
  'dod.teams.microsoft.us',
  'substrate.office.com',
  'graph.microsoft.com',
  'login.microsoftonline.com',
  'login.microsoftonline.us',
  'authsvc.teams.microsoft.com',
  'api.spaces.skype.com',
  'chatsvcagg.teams.microsoft.com',
  'presence.teams.microsoft.com',
  'ic3.teams.office.com',
  'go.trouter.teams.microsoft.com'
])

/** Suffix-anchored wildcard allowlisted credential hosts (M0 S1, S4; P0 #4). */
export const ALLOWED_CREDENTIAL_HOST_SUFFIXES = [
  '.ng.msg.teams.microsoft.com',
  '.asyncgw.teams.microsoft.com',
  '.asm.skype.com',
  '.sharepoint.com',
  '.sharepoint-df.com'
] as const
