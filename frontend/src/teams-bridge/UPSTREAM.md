# Upstream Mapping Table (`msteams-mcp@0.33.2` -> `frontend/src/teams-bridge/`)

Baseline upstream package: `msteams-mcp@0.33.2` (`data/_probe_tmp/msteams-poc/node_modules/msteams-mcp/dist/`).

## Summary by P0 / P1 Operation

| Ref | Requirement | Upstream Target(s) | Action |
|---|---|---|---|
| **P0 #1** | Injectable `<userData>/teams/` dir, `safeStorage` master key, atomic tmp+fsync+rename `0600`, in-memory cache | `auth/session-store.js`, `auth/crypto.js`, `auth/token-refresh-http.js` | `REWRITE` (`session-store.ts`, `crypto.ts`), `KEEP+PATCH` (`token-refresh-http.ts`) |
| **P0 #2** | `403 -> FORBIDDEN` (no auth refresh); `401` refresh once on GET; `invalid_grant` -> `REAUTH_REQUIRED`; add `THROTTLED`/`CIRCUIT_OPEN` | `types/errors.js`, `server.js` | `REWRITE` (`types/errors.ts`), `DELETE` (`server.js`) |
| **P0 #3** | Zero auto-retry on `POST`/`PUT`/`PATCH`/`DELETE`; `Retry-After` enforcement; 3-priority queue + token bucket (`0.5 req/s`, burst `5`, concurrency `2`) + circuit breaker | `utils/http.js` | `REWRITE` (`utils/http.ts`) |
| **P0 #4** | Fixed credential host allowlist (`redirect: 'manual'`, no IP/userinfo) on all credentialed requests & media/transcript fallback | `api/transcript-api.js`, `utils/http.js` | `KEEP+PATCH` (`api/transcript-api.ts`) + `REWRITE` (`utils/http.ts`) |
| **P0 #5** | URL-form MRI normalization & case-insensitive comparison | `api/chatsvc-messaging.js`, `api/chatsvc-activity.js`, `utils/parsers-virtual.js` | `KEEP+PATCH` (`api/chatsvc-messaging.ts`, `api/chatsvc-activity.ts`, `utils/parsers-identifiers.ts`); `DELETE` (`parsers-virtual.ts`) |
| **P0 #6** | Raw payload passthrough (`content`, `properties`, `messagetype`, `version`, `clientmessageid`, `rootMessageId`, `skypeeditedid`, deleted tombstones, system/call msgs); rewrite `_metadata.syncState` host + enforce `view=msnp24Equivalent\|supportsMessageProperties` | `api/chatsvc-messaging.js`, `api/chatsvc-conversations.js`, `api/chatsvc-activity.js` | `KEEP+PATCH` |
| **P0 #7** | 20h proactive refresh timer; Graph `invalid_grant` -> core refresh -> retry once | `auth/token-refresh.js`, `utils/auth-guards.js` | `KEEP+PATCH` |
| **P0 #8** | Caller-supplied numeric `clientMessageId` on send; remove outer auth-retry tool re-invocation; explicit `ensure-one-on-one` endpoint | `api/chatsvc-messaging.js`, `server.js` | `KEEP+PATCH` (`api/chatsvc-messaging.ts`), `DELETE` (`server.js`) |
| **P0 #9** | Preserve `cleanGlobalObjectId`, `iCalUid`, `eventType`, `isCancelled`, `skypeTeamsData`; drop `isCancelled eq false` filter | `api/calendar-api.js` | `KEEP+PATCH` |
| **P0 #10** | Strip MCP server, CLI, SEP-3415 events, tools, EDU assignments, research, broken `auth/index.js` | `server.js`, `cli.js`, `cli/*`, `events/*`, `tools/*`, `api/assignments-api.js`, `research/*`, `test/*`, `auth/index.js` | `DELETE` |
| **P1 #17** | Quoted reply (`<blockquote itemtype=".../Reply">`) outbound HTML builder | `api/chatsvc-messaging.js`, `utils/parsers-markdown.js` | `KEEP+PATCH` |
| **P1 #18** | Dedicated `<DATA_ROOT>/data/compose_staging/` upload root; `realpathSync` check | `api/chat-attachments.js`, `api/graph-upload-api.js`, `utils/local-files.js` | `KEEP` / `KEEP+PATCH` |

## Complete File-by-File Mapping (All 79 Non-Test Runtime Modules)

| Upstream File (`dist/...`) | Disposition | Target in `teams-bridge/` | P0/P1 Ref | Rationale & Required Changes |
|---|---|---|---|---|
| `auth/msal-cache-crypto.js` | `KEEP` | `auth/msal-cache-crypto.ts` | — | Pure HKDF+AES-GCM MSAL v4 decryptor; TypeScript types added. |
| `auth/token-extractor.js` | `KEEP+PATCH` | `auth/token-extractor.ts` | P0 #1, #5 | Keep MSAL/JWT/DISCOVER-REGION-GTM parsing; swap disk reads to `MemorySessionCache`; normalize MRIs; expose expiry metadata without raw secrets. |
| `auth/token-refresh-http.js` | `KEEP+PATCH` | `auth/token-refresh-http.ts` | P0 #1, #4, #7 | Keep OAuth2 & authsvc endpoints/scopes; validate hosts against allowlist; record `lastCoreRefreshAtMs`; classify `invalid_grant`/`interaction_required` as `REAUTH_REQUIRED`. |
| `auth/token-refresh.js` | `KEEP+PATCH` | `auth/token-refresh.ts` | P0 #7 | Add 20h proactive scheduler (`15m` tick); Graph `invalid_grant` -> 1 core refresh first; delegate silent browser refresh via `TeamsAuthBrowser` bridge hook. |
| `auth/session-store.js` | `REWRITE` | `auth/session-store.ts` | P0 #1 | Injectable `TEAMS_DATA_DIR`, `MemorySessionCache`, atomic tmp+fsync+rename `0600`, zero auto-access to `~/.teams-mcp-server/`, explicit `cleanupLegacyDir()`. |
| `auth/crypto.js` | `REWRITE` | `auth/crypto.ts` | P0 #1 | Replace hostname+scrypt key with `safeStorage`-wrapped 32-byte AES-256-GCM key (`aad='mailagent-teams-session-v2'`) received via `postMessage`. |
| `auth/index.js` | `DELETE` | — | P0 #10 | Broken barrel file exporting missing `isEncrypted` symbol. |
| `browser/auth.js` | `REWRITE` | `../electron/main/teams_auth_browser.ts` | D1 | Replaced by `ElectronPartitionAuthBrowser` (`persist:teams-auth`), keeping login-completion detection rules. |
| `browser/context.js` | `REWRITE` | `../electron/main/teams_auth_browser.ts` | D1 | Replaced by `TeamsAuthBrowser` Scheme B (`playwright-core` fallback slot) with isolated `<userData>/teams/browser-profile/`. |
| `api/chatsvc-api.js` | `KEEP` | `api/chatsvc-api.ts` | — | Re-export barrel. |
| `api/chatsvc-common.js` | `KEEP` | `api/chatsvc-common.ts` | — | Concurrency & date helpers. |
| `api/chatsvc-messaging.js` | `KEEP+PATCH` | `api/chatsvc-messaging.ts` | P0 #5, #6, #8, P1 #17 | Raw passthrough reader (no `stripHtml`, keep tombstones/system/properties/version/`skypeeditedid`); rewrite `syncState` host to `teamsBaseUrl` & enforce `\|supportsMessageProperties`; caller-supplied numeric `clientMessageId`; normalize `from` MRI to `fromNormalized`; explicit `ensureOneOnOneThread`. |
| `api/chatsvc-conversations.js` | `KEEP+PATCH` | `api/chatsvc-conversations.ts` | P0 #6 | Return raw conversation objects + `_metadata.backwardLink` + `nextPage`. |
| `api/chatsvc-new-messages.js` | `DELETE` | — | — | Replaced by Python `TeamsSyncWorker` + per-conversation `syncState` engine. |
| `api/chatsvc-activity.js` | `KEEP+PATCH` | `api/chatsvc-activity.ts` | P0 #5, #6 | Return raw `48:notifications` messages verbatim (preserving `properties.activity` instead of `clumpId`), normalize `from`, rewrite `syncState` host/view. |
| `api/chatsvc-readstatus.js` | `KEEP+PATCH` | `api/chatsvc-readstatus.ts` | D3 | Keep `getConsumptionHorizon` & `markAsRead` (called only on explicit action or opt-in setting). |
| `api/chatsvc-reactions.js` | `KEEP` | `api/chatsvc-reactions.ts` | — | Keep `PUT`/`DELETE .../emotions` reaction endpoints. |
| `api/chatsvc-virtual.js` | `DELETE` | — | P0 #10 | Virtual folder MCP helpers replaced by direct raw fetches. |
| `api/calendar-api.js` | `KEEP+PATCH` | `api/calendar-api.ts` | P0 #9 | Return `cleanGlobalObjectId`, `iCalUid`, `eventType`, `isCancelled`, `skypeTeamsData`, `skypeTeamsMeetingUrl`, `startTime`, `endTime`, `myResponseType`; drop `isCancelled eq false` filter. |
| `api/transcript-api.js` | `KEEP+PATCH` | `api/transcript-api.ts` | P0 #4 | Return raw `TranscriptJson` entries preserving `.fffffff` 7-digit fractional offsets; route AMS fallback through allowlisted `httpRequest`. |
| `api/substrate-api.js` | `KEEP+PATCH` | `api/substrate-api.ts` | — | Keep v2 message search for explicit server-search fallback (`POST /internal/v1/search/messages`); drop Exchange email search & MCP formatting. |
| `api/csa-api.js` | `KEEP+PATCH` | `api/csa-api.ts` | — | Keep `conversationFolders` (favorites) and `teamsList` v3 endpoints directly without `sections-api.js`. |
| `api/profile-api.js` | `KEEP+PATCH` | `api/profile-api.ts` | P0 #5 | Keep MT `fetchShortProfile` batch resolver (max 100/batch, normalized MRI keys). |
| `api/tags-api.js` | `KEEP` | `api/tags-api.ts` | — | Keep team tags lookup. |
| `api/sections-api.js` | `DELETE` | — | P0 #10 | Superseded by `csa-api.ts` + local DB filtering. |
| `api/files-api.js` | `KEEP` | `api/files-api.ts` | — | SharePoint/OneDrive metadata helpers. |
| `api/graph-files-api.js` | `KEEP+PATCH` | `api/graph-files-api.ts` | P0 #4 | Graph file download helpers routed via allowlisted `httpRequest`. |
| `api/graph-upload-api.js` | `KEEP` | `api/graph-upload-api.ts` | P1 #18 | OneDrive upload session & `invite` sharing. |
| `api/chat-attachments.js` | `KEEP+PATCH` | `api/chat-attachments.ts` | P1 #18 | Enforce explicit `TEAMS_UPLOAD_ROOTS` (`<DATA_ROOT>/data/compose_staging/`) only. |
| `api/graph-mail-api.js` | `DELETE` | — | P0 #10 | Out of scope (DavMail handles mail). |
| `api/assignments-api.js` | `DELETE` | — | P0 #10 | EDU Assignments out of scope. |
| `api/index.js` | `KEEP+PATCH` | `api/index.ts` | P0 #10 | Export retained API modules only. |
| `utils/api-config.js` | `KEEP+PATCH` | `utils/api-config.ts` | — | Keep endpoint builders & headers; inject sanitized browser `User-Agent`; drop EDU Assignments URLs. |
| `utils/auth-guards.js` | `KEEP+PATCH` | `utils/auth-guards.ts` | P0 #7 | Keep `onDemandTokenGuard`; preserve per-service `DISCOVER-REGION-GTM` region split (`chatServiceAfd`/`csa` vs `middleTier`); add core-refresh-before-retry on Graph `invalid_grant`. |
| `utils/http.js` | `REWRITE` | `utils/http.ts` | P0 #3, #4 | `OutboundScheduler` (3 priority lanes, `0.5 req/s` token bucket, burst `5`, concurrency `2` with `1` P0 reserved, `P2` `0.2 req/s`), circuit breaker (3 consecutive `429/503` -> 15m `OPEN`), zero `POST`/`PUT`/`PATCH`/`DELETE` auto-retry, strict `Retry-After`, fixed credential host allowlist (`redirect: 'manual'`). |
| `utils/local-files.js` | `KEEP+PATCH` | `utils/local-files.ts` | P1 #18 | Require explicit `TEAMS_UPLOAD_ROOTS`; fail closed if unset. |
| `utils/logger.js` | `REWRITE` | `utils/logger.ts` | — | Structured logger with automatic secret redaction (`skypetoken`, `Bearer`, `X-MailAgent-Local-Token`, JWTs, cookies). |
| `utils/numbers.js` | `KEEP` | `utils/numbers.ts` | — | Numeric helpers. |
| `utils/parsers-markdown.js` | `KEEP+PATCH` | `utils/parsers-markdown.ts` | P1 #17 | Zero-dependency GFM -> Teams HTML renderer + quoted `<blockquote>` wrapper. |
| `utils/parsers-html.js` | `KEEP` | `utils/parsers-html.ts` | — | Keep `sanitizeLinkUrl`, `escapeHtmlChars`, `decodeHtmlEntities`, `extractLinks` for outbound/helpers; never use `stripHtml` on read message passthrough. |
| `utils/parsers-identifiers.js` | `KEEP+PATCH` | `utils/parsers-identifiers.ts` | P0 #5 | Keep `buildMessageLink` / `extractObjectId`; add `normalizeMri`. |
| `utils/parsers-people.js` | `KEEP` | `utils/parsers-people.ts` | — | Keep `decodeJwtPayload`, `parseJwtProfile`. |
| `utils/parsers-reactions.js` | `KEEP` | `utils/parsers-reactions.ts` | — | Keep `parseReactions`. |
| `utils/parsers-channels.js` | `DELETE` | — | P0 #6 | Lossy MCP text formatting removed from bridge (handled in Python normalizer). |
| `utils/parsers-search.js` | `DELETE` | — | P0 #6 | Lossy MCP search text formatting removed from bridge (handled in Python normalizer). |
| `utils/parsers-virtual.js` | `DELETE` | — | P0 #5, #6 | Lossy virtual conversation parser removed (`48:notifications` handled raw via `properties.activity`). |
| `utils/parsers.js` | `DELETE` | — | P0 #6 | Replaced by direct imports from retained parser modules. |
| `types/errors.js` | `REWRITE` | `types/errors.ts` | P0 #2 | `403 -> FORBIDDEN`, `429/503 -> THROTTLED`, `CIRCUIT_OPEN`, `REAUTH_REQUIRED`, `HOST_NOT_ALLOWED`, `SYNC_PAUSED`, `KEY_UNAVAILABLE`. |
| `types/result.js` | `KEEP` | `types/result.ts` | — | Keep `ok`/`err` Result type. |
| `types/api-responses.js` | `KEEP+PATCH` | `types/api-responses.ts` | P0 #6, #9 | Add raw message & extended calendar types. |
| `types/teams.js` | `KEEP+PATCH` | `types/teams.ts` | P0 #6, #9 | Add bridge types. |
| `types/server.js` | `DELETE` | — | P0 #10 | MCP server types deleted. |
| `constants.js` | `KEEP+PATCH` | `constants.ts` | P0 #10 | Keep `TEAMS_HOSTS`, `MRI_*`, `STANDARD_EMOJIS`, `GRAPH_AUDIENCES`; drop MCP/wait/events/assignments constants. |
| `server.js` | `REWRITE` | `server.ts` | P0 #10 | Replaced by Node `http` loopback server on `127.0.0.1:18790` with `X-MailAgent-Local-Token` timing-safe auth. |
| `index.js` | `REWRITE` | `index.ts` | P0 #10 | Replaced by `utilityProcess` entry point receiving secrets via `postMessage`. |
| `cli.js`, `cli/help.js`, `cli/render.js`, `cli/resolve.js` | `DELETE` | — | P0 #10 | Standalone CLI dropped (4 files). |
| `events/config.js`, `events/cursor.js`, `events/event-types.js`, `events/register.js`, `events/service.js` | `DELETE` | — | P0 #10 | MCP SEP-3415 event polling dropped (5 files). |
| `tools/*` (`assignment-tools.js`, `auth-tools.js`, `file-tools.js`, `index.js`, `meeting-tools.js`, `message-tools.js`, `people-tools.js`, `registry.js`, `search-tools.js`, `section-tools.js`, `tag-tools.js`) | `DELETE` | — | P0 #10 | All 43 MCP tools / 11 files dropped. |
| `research/*` (`auth-research.js`, `explore.js`, `search-research.js`) | `DELETE` | — | P0 #10 | Research scripts dropped (3 files). |
| `test/*` (`debug-search.js`, `mcp-harness.js`) | `DELETE` | — | P0 #10 | MCP test harness dropped (2 files). |
| `__fixtures__/api-responses.js` | `DELETE` (test-only) | `__tests__/fixtures.ts` | P0 #10 | Moved to Vitest test fixtures. |
