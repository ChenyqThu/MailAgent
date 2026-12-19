# Microsoft Teams Integration — M1 Frozen Engineering Contracts

**Status:** Frozen v1 `[M0 Verified]` — Reconciled against [m0-spike-results.md](./m0-spike-results.md) (S1–S5)  
**Baseline:** [architecture-review-v1.md](./architecture-review-v1.md) (2026-12-15)  
**Upstream Reference:** `msteams-mcp@0.33.2` (`data/_probe_tmp/msteams-poc/node_modules/msteams-mcp/dist/`)  
**Target Milestones:** M1 (Bridge + `teams_store.db` + Sync Worker + Read-only UI), M2 (Manual Outbound), M3 (Agent Loop & Matter Binding), M4 (Meetings & Transcripts), M5 (Rollout & Attachments)

---

## 0. Binding Owner Decisions & Architectural Invariants

All 4 contracts below enforce the 5 Owner Decisions and the non-negotiable baseline invariants:

| # | Owner Decision | Contract Enforcement |
|---|---|---|
| **D1** | **Auth Browser:** Scheme A (Electron `persist:teams-auth` isolated from `browser_use` `persist:mailagent-browser`) primary; Scheme B (`playwright-core` + system Chrome/Edge) fallback slot. | Contract 1 §1.4 (`TeamsAuthBrowser` interface; zero shared profile/partition with `persist:mailagent-browser`). |
| **D2** | **Opt-in First-Class Source + One-Click Pause:** `NavGate` hides `/teams` & zero outbound network when disabled/disconnected; one-click pause sync switch. | Contract 1 §1.6 (`/internal/v1/sync/pause`, `/resume`), Contract 1 §1.7 (NavGate + zero-network guarantee). |
| **D3** | **Read-Status Writeback:** Default `local_seen_through_id` only (no server writeback); explicit `'Mark as read (sync to Teams)'` action + opt-in setting `teams.autoMarkReadOnView` (default `false`). | Contract 1 §1.6 (`PUT .../read-horizon` only on explicit user action or opt-in setting), Contract 2 §2.2 (`server_read_horizon_id` vs `local_seen_through_id`). |
| **D4** | **Retention:** Default follow server delete/recall (`deleted_at_ms` tombstone retained, `content_text` cleared to `''`, `teams_message_raw` deleted, local media cache deleted & `cache_state='gone'`, all 3 FTS5 tables purged) + configurable local retention days limit (`teams.retentionDays`). | Contract 2 §2.3–2.5, Contract 3 §3.2 (P1 #16 & retention pruning). |
| **D5** | **FTS5:** 3-way parallel FTS5 (`porter unicode61 remove_diacritics 2` + `trigram` + `cjk_bigram` via `src/repository/cjk_bigram.py`) from day 1. | Contract 2 §2.4 (3 FTS5 virtual tables + triggers + `teams_message_fts_cjk2` maintenance). |

**Cross-Cutting Hard Invariants:**
1. **Single Credential Holder:** Only the Node Teams Bridge process reads/writes `<userData>/teams/` and attaches Microsoft credentials (`Authorization`, `Authentication: skypetoken=...`, cookies) to outbound HTTPS requests. Python (`serve`, `serve-api`), Electron renderer, and AI Gateway never touch raw Teams tokens.
2. **Bridge Returns Raw Payloads:** The bridge does not run lossy HTML-to-text conversion (`stripHtml`) on read paths. It returns raw `chatsvc` JSON payloads; Python's normalizer produces structured columns and persists raw payloads in `teams_message_raw` for deterministic local replay.
3. **Sibling Database Isolation:** `teams_store.db` sits alongside `sync_store.db` (`<data>/teams_store.db`, mirroring `library.db` and `semantic_index.db`) with its own `teams_meta.schema_version`. It never enters `sync_store.db`'s `DB_VERSION`.
4. **No `episode_id` in Fact Layer:** `teams_message` carries zero derived foreign keys. Cross-DB `matter_resource` anchors (`provider='msteams'`) use immutable native IDs only (`conv:...`, `msg:...`, `thread:...`).

---

## Contract 1: Node Teams Bridge (`teams-bridge`)

### 1.1 Process Topology & Supervision (`TeamsBridgeManager`)

Modeled after `DavmailManager` (`frontend/src/electron/main/davmail_manager.ts`) and `BackendLifecycleManager` (`frontend/src/electron/main/backend_lifecycle.ts`):

- **Runtime:** Electron `utilityProcess.fork(entryPath, args, { serviceName: 'teams-bridge', stdio: 'pipe', env })` using Electron's built-in Node runtime (zero external system `node`/`npm` dependency; zero `child_process` system-Node drift).
  - For non-Electron unit tests only, an injectable factory allows `child_process.fork` against the compiled JS bundle.
- **Supervisor:** `TeamsBridgeManager` in Electron main (`frontend/src/electron/main/teams_bridge_manager.ts`).
- **Bind Address & Port:**
  - Host: `127.0.0.1` strictly (`allowRemote = false`; reject non-loopback `Host` headers).
  - Port: fixed default `18790` (configurable via `TEAMS_BRIDGE_PORT` for isolated tests). Fixed port ensures `serve` and `serve-api` reconnect seamlessly after a bridge crash-restart without service rediscovery.
- **Lifecycle & Crash Recovery:**
  - **Opt-in Gate (D2):** When `teams.enabled === false` (default for fresh installs until explicitly enabled in Settings/Onboarding), `TeamsBridgeManager` does **not** spawn the bridge, and zero outbound network requests occur.
  - **Stale Listener Sweep:** Mirrors `killStaleBackendListeners` (`backend_lifecycle.ts:580-617`), inspecting `18790` and terminating only orphaned `teams-bridge` processes carrying the MailAgent marker before spawning.
  - **Log Drain & Rotation:** Pipe `stdout`/`stderr` immediately into `<DATA_ROOT>/logs/teams-bridge.log` via `rotateLogChain` (`LOG_ROTATION_KEEP = 4`, `backend_lifecycle.ts:639-671`) to prevent pipe backpressure deadlock.
  - **Restart Backoff & Circuit Breaker:** Mirrors `davmail_manager.ts:89-91, 1186-1206`: backoff `[2000, 5000, 10_000, 30_000]` ms, `MAX_CRASH_RESTARTS = 5`, slow retry `60_000` ms thereafter, reset counter after `CRASH_STABLE_RUN_MS = 5 * 60_000`. Never auto-restarts after intentional `stop()`.
  - **Readiness Probe:** TCP + `GET /internal/v1/health` with `X-MailAgent-Local-Token` (timeout `15_000` ms).

### 1.2 Storage Layout, Master Key Wrapping & Legacy Cleanup

#### Directory Layout (`<userData>/teams/`)
Passed to the bridge via `TEAMS_DATA_DIR` (resolved from `app.getPath('userData') + '/teams'`, never `~/.teams-mcp-server/`):

```text
<userData>/teams/
├── master.key.enc        # 32-byte random AES-256-GCM key wrapped by Electron safeStorage (0600)
├── session-state.enc     # AES-256-GCM encrypted session JSON {version: 2, iv, tag, content} (0600)
├── bridge.dev.token      # Dev-only ephemeral local API token (0600); absent in packaged builds
└── browser-profile/      # Scheme B fallback only (playwright-core persistent userDataDir, 0700)
```
*(Scheme A Electron partition `persist:teams-auth` lives in Electron's Chromium `Partitions/teams-auth/` under `userData`, physically separate from `persist:mailagent-browser`.)*

#### Key Management (`safeStorage` + `postMessage`)
Fixes upstream `#95` (`auth/crypto.js:15-18`, which derived keys from `os.hostname():username` via `scryptSync` on every read):
1. **Master Key Creation:** On first enable, Electron main checks `safeStorage.isEncryptionAvailable()`. If unavailable in packaged builds, **fail closed** (`KEY_UNAVAILABLE`) rather than silently downgrading to plaintext or hostname-derived keys.
2. **Wrapping:** Electron main generates `crypto.randomBytes(32)`, encrypts the hex/base64 key with `safeStorage.encryptString(...)`, and writes `master.key.enc` atomically (`0600`).
3. **In-Memory Transfer (`postMessage`):** On `utilityProcess` startup (and before accepting authenticated requests), Electron main unwraps the 32-byte key in main memory and sends it to the bridge via `child.postMessage({ type: 'init-secrets', masterKeyHex, localApiToken })`.
   - The raw 32-byte key **never** appears on disk unencrypted, in CLI arguments (`ps`), or in environment variables.
   - `session-state.enc` uses AES-256-GCM (`iv`: 12 bytes random per write, `tag`: 16 bytes, `aad`: `'mailagent-teams-session-v2'`).
4. **In-Memory Session Cache:** Bridge decrypts `session-state.enc` once on load (or after login/refresh) and holds the parsed state and extracted tokens in `MemorySessionCache` (`session-store.js` rewrite), eliminating repeated disk I/O and `scryptSync`.

#### Atomic File Write Protocol (Fixes `#95`)
All writes to `master.key.enc`, `session-state.enc`, and `bridge.dev.token` MUST execute:
1. Ensure parent dir exists with mode `0o700`.
2. Write payload to `<target>.tmp.<pid>.<randomHex>` with `{ mode: 0o600, flag: 'wx' }`.
3. `await handle.sync()` (`fsync` file descriptor) then `await handle.close()`.
4. `await fs.rename(tmpPath, targetPath)`.
5. `fsync` parent directory fd (best-effort on macOS APFS/HFS+).

#### Legacy `~/.teams-mcp-server/` Cleanup Contract
- The bridge **MUST NEVER** automatically read from or write to `~/.teams-mcp-server/` (`CONFIG_DIR` in upstream `session-store.js:25-27`). Standalone `msteams-mcp` clients and MailAgent must never share or corrupt each other's session files.
- **Explicit User Cleanup Only:** Expose `POST /internal/v1/auth/cleanup-legacy` (invoked only from a manual button in MailAgent Settings after confirming MailAgent is isolated). When invoked, it checks if `~/.teams-mcp-server/` exists and removes it (`rm -rf`), returning `{ removed: boolean, path: string }`. Never runs automatically on startup or logout.

### 1.3 Loopback Authentication (`X-MailAgent-Local-Token`)

Mirrors `frontend/src/electron/main/local_token.ts` and `src/api/auth.py:62-70`:
- **Header:** `X-MailAgent-Local-Token` (constant-time `crypto.timingSafeEqual` check on every `/internal/v1/*` request).
- **Packaged Mode:** Electron main generates the per-session 256-bit hex token via `getLocalApiToken()`, injects `MAILAGENT_LOCAL_API_TOKEN` into `serve` and `serve-api` (`backend_lifecycle.ts:823`), and sends the exact same token to the bridge via `utilityProcess.postMessage`.
- **Dev Mode (`pm2` / unmanaged backend):** When `serve` / `serve-api` are not spawned by Electron (`MAILAGENT_LOCAL_API_TOKEN` unset in Python env), the bridge writes the active session token to `<userData>/teams/bridge.dev.token` (`mode 0o600`) on startup and unlinks it on clean shutdown. Python `TeamsBridgeClient` reads `MAILAGENT_LOCAL_API_TOKEN` first and falls back to `bridge.dev.token` **only** when `MAILAGENT_API_DEV=true` (or non-packaged dev mode).
- **No Unauthenticated Loopback:** Any request missing or mismatching `X-MailAgent-Local-Token` receives `401` (`AUTH_REQUIRED` local).

### 1.4 Auth Browser Abstraction (Owner Decision D1)

Define `TeamsAuthBrowser` interface in the Electron/Bridge auth boundary:

```typescript
export interface TeamsAuthBrowserResult {
  cookies: SerializedCookie[]
  origins: Array<{
    origin: string // validated against TEAMS_HOSTS
    localStorage: Array<{ name: string; value: string }>
  }>
  userAgent: string
}

export interface TeamsAuthBrowser {
  readonly scheme: 'electron-partition' | 'playwright-core'
  interactiveLogin(opts: { timeoutMs: number }): Promise<TeamsAuthBrowserResult>
  silentRefresh(opts: {
    currentState: TeamsSessionState
    timeoutMs: number
  }): Promise<TeamsAuthBrowserResult>
  clearProfile(): Promise<void>
}
```

1. **Primary — Scheme A (`ElectronPartitionAuthBrowser`, partition `persist:teams-auth`):**
   - Strictly isolated `session.fromPartition('persist:teams-auth')` — **MUST NEVER** touch `EMBEDDED_BROWSER_PARTITION` (`persist:mailagent-browser` in `embedded_browser.ts:20`).
   - Reuses `sanitizeBrowserUserAgent` (`embedded_browser.ts:50-56`) to strip `Electron/...` and `MailAgent/...` tokens so Microsoft login sees standard Chromium UA.
   - `interactiveLogin`: opens a visible modal `BrowserWindow` (`contextIsolation: true, nodeIntegration: false, sandbox: true`), navigates to `https://teams.microsoft.com/`, handles AAD/SSO popups (`shouldOpenAsAuthPopup`), detects completion when MSAL v4 `SubstrateSearch` + `api.spaces.skype.com` tokens + `DISCOVER-REGION-GTM` appear in `localStorage` and `skypetoken_asm` / auth cookies exist, extracts cookies + `localStorage`, decrypts MSAL v4 envelopes in Node (`msal-cache-crypto.js`), and passes the serialized state to the bridge over Electron IPC -> `utilityProcess.postMessage` (never passing raw tokens to renderer).
   - `silentRefresh`: opens a hidden `BrowserWindow` (`show: false`) on `persist:teams-auth`, loads `https://teams.microsoft.com/`, waits up to `timeoutMs` (default 25s) for MSAL v4 silent token renewal; fails fast (`REAUTH_REQUIRED`) if redirected to `login.microsoftonline.com` with interactive prompt (`AADSTS53003` / `AADSTS50076` / password form).
   - `[M0 Verified — S1]` **Scheme A is primary and verified:** Cold boot on `persist:teams-auth` (isolated `userData`) passed silent SSO (`teams.microsoft.com` -> `teams.cloud.microsoft`) with **0** `AADSTS53003` / Conditional Access device-compliance blocks (`deviceid` absent, `amr=["pwd","mfa"]`), macOS `safeStorage` roundtrip passed, and `sanitizeBrowserUserAgent` passed. Note `DISCOVER-REGION-GTM` exhibits per-service region split (`chatServiceAfd`/`chatSvcAggAfd` = `amer` vs `middleTier` = `apac`) — every API module MUST read its exact service URL from `DISCOVER-REGION-GTM` rather than sharing one global region string.
2. **Fallback Slot — Scheme B (`PlaywrightAuthBrowser`):**
   - Uses `playwright-core` (not full `playwright`) + reused system Chrome/Edge binary discovery logic from `managed_browser.py` ONLY (never sharing `managed_browser.py`'s user-data profile!).
   - Profile path isolated to `<userData>/teams/browser-profile/`.
   - Retained as an abstract fallback interface slot (`TEAMS_AUTH_SCHEME=playwright`) if a future enterprise tenant enforces device-compliance policies that block Electron Chromium.

### 1.5 Outbound Scheduler, Rate Limit, Circuit Breaker, Retry & Allowlist

#### Three-Priority Queue & Global Token Bucket
All outbound Microsoft API requests in the bridge traverse a single `OutboundScheduler`:
- **Priority Lanes:**
  1. `P0_INTERACTIVE`: manual send, explicit mark-as-read, user-triggered history scroll-back, on-demand attachment/media view, explicit search, auth refresh.
  2. `P1_DELTA`: foreground/background conversation list (`GET /conversations`) and per-chat `syncState`/delta fetch.
  3. `P2_BACKFILL`: cold-start / historical pagination (`backfill_cursor`), plus background lazy profile enrichment (`fetchShortProfile`).
- **Global Token Bucket (`[M0 Verified — S5]`):**
  - Refill rate: **`0.5 req/s`** (`30 req/min`, `refillIntervalMs = 2000`), burst capacity: **`5` tokens**. (Calibrated below native Teams Web post-startup steady mean `0.93 req/min` / active switching peak `14 req/min` and ~18x below startup `91 req/min`.)
  - Concurrency cap: **`maxConcurrent = 2`** globally, with **`1` slot strictly reserved for `P0_INTERACTIVE`** (`P1 + P2` may hold at most `1` active in-flight request).
  - `P2_BACKFILL` secondary limiter: **`0.2 req/s`** (`1 req / 5000 ms`, `burst = 1`), yielding whenever `P0` or `P1` queue is non-empty. Initial backfill budget: `600` requests spread over `>= 2h`.
  - `P1_DELTA` polling intervals: `15s` foreground-Teams / `30s` foreground-other / `60s` background / `300s` idle-or-battery / `0` sleep; only fetch `syncState` for conversations whose `lastMessageTime` or `version` changed.
  - A push (see "Push Channel" below) starts the next cycle early, at most once per `10s`. The polling intervals do not change while push is connected.
  - Per-host minimum spacing: configurable per API family (`chatsvc`, `csa`, `mt`, `substrate`, `asm`, `graph`).

#### Retry & Error Classification Policy (Fixes `#93`, `#105`, duplicate-send bug)
1. **Non-Idempotent Write Methods (`POST`, `PUT`, `PATCH`, `DELETE`) — `[M0 Verified — S3]`:**
   - **S3 confirmed `chatsvc` does NOT deduplicate on `clientmessageid`** (two identical `POST`s 2s apart created 2 separate messages with distinct `OriginalArrivalTime` values).
   - Therefore: **ZERO automatic retry** on `POST`/`PUT`/`DELETE` for timeout, network error (`ECONNRESET`/`ETIMEDOUT`), `5xx`, `401`, or `403`.
   - Caller (`teams_outbound` reconciliation) handles `unknown` / timeout outcomes by `GET`ting the conversation tail (`pageSize=20`) and checking `client_message_id`: found -> `sent`; absent -> `failed` (require explicit user retry; never auto-resend).
   - Exception: `POST /ensure-one-on-one` is a separate explicit endpoint, never an implicit retry inside `POST /messages`.
2. **Idempotent `GET` Requests:**
   - `401` (`AUTH_EXPIRED`): serialize **at most 1** token refresh, then retry **at most 1** time. If second attempt is `401`, fail with `AUTH_EXPIRED` (and transition toward `REAUTH_REQUIRED` if refresh failed).
   - `403` (`FORBIDDEN`): **never** triggers token refresh or re-login; returned immediately as `FORBIDDEN` (fixes `#93`).
   - `429` / `503` (`THROTTLED`): extract `Retry-After` (seconds or HTTP-date); if missing, compute exponential backoff with jitter capped at `15 * 60 * 1000` ms (`base=2000ms * 2^attempt * [0.5..1.0]`). Pause scheduler for that wait window.
   - `500/502/504` / transient network timeout on `GET`: max 2 retries with exponential backoff; never retries on `400/404/422`.
3. **Circuit Breaker:**
   - Trigger: `3` consecutive `429` or `503` responses (across any host) trip global breaker to `OPEN` for `15 minutes` (`900_000 ms`, or `max(900_000, Retry-After)`).
   - While `OPEN`: `P1_DELTA` and `P2_BACKFILL` fail immediately with `CIRCUIT_OPEN` (zero network traffic). `P0_INTERACTIVE` user-initiated sends/reads are either held behind `Retry-After` or surfaced clearly as `THROTTLED` with `retryAfterMs`.
   - After `15m`: transitions to `HALF_OPEN` (permits 1 `P1` probe; `2xx` -> `CLOSED`, `429/503` -> `OPEN` for another `15m`).

#### Fixed Credential Host Allowlist (Fixes P0 #4)
Every outbound `fetch` carrying Teams credentials (`Authorization`, `Authentication: skypetoken=...`, or session cookies) MUST pass `assertAllowedCredentialHost(rawUrl)`:
- Scheme MUST be `https:`. IPv4/IPv6 literals and userinfo (`user:pass@host`) are rejected.
- HTTP redirects (`redirect: 'manual'`): never automatically forward credentials across a `3xx` redirect to a non-allowlisted host.
- **Frozen Allowlist (`[M0 Verified — S1, S4]`):**
  - Exact hosts:
    - `teams.microsoft.com`, `teams.cloud.microsoft`, `teams.chat.microsoft.com`, `teams.live.com`, `teams.microsoft.us`, `dod.teams.microsoft.us`
    - `substrate.office.com`
    - `graph.microsoft.com`
    - `login.microsoftonline.com`, `login.microsoftonline.us`
    - `authsvc.teams.microsoft.com`
    - `api.spaces.skype.com`
    - `chatsvcagg.teams.microsoft.com`, `presence.teams.microsoft.com`, `ic3.teams.office.com`
    - `go.trouter.teams.microsoft.com` (push channel; the WebSocket URL is validated in its `https:` form)
  - Suffix-anchored wildcard hosts (must have non-empty subdomain label):
    - `*.ng.msg.teams.microsoft.com` (e.g., `amer.ng.msg.teams.microsoft.com`)
    - `*.asyncgw.teams.microsoft.com` (e.g., `as-prod.asyncgw.teams.microsoft.com`, `us-prod.asyncgw.teams.microsoft.com` — AMS inline images / transcripts)
    - `*.asm.skype.com` (e.g., `as-api.asm.skype.com`, `us-api.asm.skype.com`, `urlp.asm.skype.com`)
    - `*.sharepoint.com`, `*.sharepoint-df.com` (tenant SharePoint/OneDrive downloads, e.g., `tplinkglobal.sharepoint.com`, `tplinkglobal-my.sharepoint.com`)
  - **Public / Non-Credentialed Hosts:** `statics.teams.cdn.office.net` (public emoji/static assets) and any external links in messages MUST NEVER receive Teams credentials.
- Any URL failing allowlist validation throws `HOST_NOT_ALLOWED` without leaving the machine.

#### Push Channel (Trouter)
Source: `teams-bridge/push/`. Protocol and evidence: `trouter-probe-results.md`.
- Receive-only WebSocket. It only tells `TeamsSyncWorker` that a new message exists; messages still enter the database through the normal delta sync. Message edits, typing and read receipts are ignored.
- Open only while `authState = OK` and sync is not paused. Closing (pause, sign-out, shutdown) sends one `DELETE` to remove the endpoint; an endpoint that could not be removed expires within 1 h.
- Registers for chat only, never for calls, and always reports itself `inactive`.
- Access token for `https://ic3.teams.office.com/.default`, requested without `offline_access`, kept in memory only. The stored refresh token is not rotated, and a rejected token does not change `authState`. Exception: when Microsoft reports the refresh token as expired (`AADSTS700082` / `AADSTS700084`, 24 h after sign-in), the push channel runs one core refresh through the silent browser, at most once per retry, instead of waiting for polling to do it.
- Reconnects every `40 min` with the same endpoint ID, which renews the registration (1 h) and the token (about 90 min). Reconnects after `100s` without data. Backoff `2s` to `5 min`; a rejected token is retried every `15 min`, or at once when the session is renewed.
- Bypasses `OutboundScheduler`, so that throttling of the push service cannot pause polling or trip the circuit breaker. Same host allowlist and `redirect: 'manual'`.

#### 20-Hour Proactive Token Refresh (#101)
- Store `refreshTokenIssuedAtMs` and `lastCoreRefreshAtMs` in `session-state.enc`.
- Background timer runs every `15 minutes` (only when `enabled && !paused && !reauthRequired`):
  1. If `now - lastCoreRefreshAtMs >= 20 * 3600 * 1000` (proactive threshold before Microsoft's 24h refresh-token expiry):
     - Run serialized HTTP refresh (`token-refresh-http`) for core resources (`substrate.office.com`, `api.spaces.skype.com`, `chatsvcagg.teams.microsoft.com`) + `authsvc` skypetoken exchange.
     - If `refreshTokenIssuedAtMs` is `>= 20h` old (or HTTP refresh fails with `invalid_grant`/`interaction_required`), invoke `TeamsAuthBrowser.silentRefresh()` to obtain a fresh 24h browser-backed refresh token.
  2. **Graph on-demand recovery:** When `refreshGraphToken()` receives `invalid_grant`, run 1 serialized core refresh first, then retry Graph HTTP token exchange once before classifying `AUTH_INTERACTION_REQUIRED` / `REAUTH_REQUIRED`.
  3. On terminal refresh failure (`invalid_grant` / `interaction_required` / `AADSTS53003` / `AADSTS50076`), set bridge auth state to `REAUTH_REQUIRED` and notify Electron main (`NotifyCenter`) immediately.

### 1.6 Complete Internal HTTP API Contract (`http://127.0.0.1:18790`)

Every request MUST include `X-MailAgent-Local-Token`. Every response returns JSON (except `/media/fetch` binary stream) using:
- Success: `{ "ok": true, "data": { ... } }`
- Error: `{ "ok": false, "error": { "code": "<BridgeErrorCode>", "message": "...", "retryable": boolean, "retryAfterMs"?: number } }`

#### Error Code Enum (`BridgeErrorCode`)

| Code | HTTP Status | Trigger | Retryable | Auth Action |
|---|---|---|---|---|
| `AUTH_REQUIRED` | 401 | Missing session state or missing local API token | No | Prompt login |
| `AUTH_EXPIRED` | 401 | Upstream 401 after 1 refresh attempt (GET) or 401 on POST/PUT | GET: after refresh; Write: No | Reconcile write; check refresh |
| `REAUTH_REQUIRED` | 401 | AAD `invalid_grant` / `interaction_required` / `AADSTS53003` / silent SSO failed | No | Notify user to re-login |
| `FORBIDDEN` | 403 | Upstream 403 (external meeting / unentitled resource / policy) | No | **None** (never refresh/logout) |
| `THROTTLED` | 429 | Upstream 429 or 503 with/without `Retry-After` | Yes (after `retryAfterMs`) | None |
| `CIRCUIT_OPEN` | 503 | Circuit breaker open after 3 consecutive 429/503s | Yes (after `retryAfterMs`) | None |
| `SYNC_PAUSED` | 503 | User enabled "Pause Teams Sync" (`paused=true`) | No | None (zero outbound network) |
| `NOT_FOUND` | 404 | Resource/message/thread not found | No | None |
| `INVALID_INPUT` | 400 | Schema/param validation failed, or missing `clientMessageId` | No | None |
| `HOST_NOT_ALLOWED` | 403 | Target URL failed `assertAllowedCredentialHost` | No | None |
| `TIMEOUT` | 504 | Upstream request exceeded `timeoutMs` | GET: Yes; POST/PUT: No | Reconcile write |
| `NETWORK_ERROR` | 502 | DNS/TLS/socket reset (`ECONNRESET`/`ETIMEDOUT`) | GET: Yes; POST/PUT: No | Reconcile write |
| `UPSTREAM_ERROR` | 502 | Upstream 5xx or malformed payload | GET: Yes; POST/PUT: No | None |
| `BROWSER_ERROR` | 500 | Scheme A/B login/silent refresh crash | No | Prompt retry |
| `KEY_UNAVAILABLE` | 500 | `safeStorage` master key not initialized or unavailable | No | Check Keychain |

#### Internal Route Table

| Method & Path | Priority | Caller | Purpose & Payload / Query Contract |
|---|---|---|---|
| `GET /internal/v1/health` | Local | Electron, `serve`, `serve-api` | No outbound network. Returns `{ status: 'ok', authState, syncPaused, circuitState, circuitResetAtMs, account: { tenantId, userMri, email, displayName, region }, lastRefreshAtMs, nextProactiveRefreshAtMs, scheme, queueDepth: { p0, p1, p2 } }`. |
| `POST /internal/v1/sync/pause` | Local | Electron, `serve-api` | Sets `syncPaused=true`; immediately aborts/rejects queued `P1`/`P2` (and blocks new outbound sync calls with `SYNC_PAUSED`). Closes the push channel (one unregister request). Persisted across restarts. |
| `POST /internal/v1/sync/resume` | Local | Electron, `serve-api` | Sets `syncPaused=false`; resumes scheduler and reopens the push channel. |
| `GET /internal/v1/push/status` | Local | `serve` | No outbound network. Returns `{ connected: boolean, seq: number }`. `seq` changes when a message arrived or may have been missed; it carries no other meaning and never repeats after a bridge restart. |
| `GET /internal/v1/auth/status` | Local | Electron, `serve-api` | Returns token expiry metadata (never raw tokens!), `hasSession`, `authState`, `capabilities: { messaging, calendar, substrate, graph }`, `legacyDirExists`. |
| `POST /internal/v1/auth/login` | `P0` | Electron | Triggers `TeamsAuthBrowser.interactiveLogin()`, encrypts & saves `session-state.enc`, returns sanitized account profile. |
| `POST /internal/v1/auth/refresh` | `P0` | Electron, `serve` | Body `{ forceBrowser?: boolean, resource?: 'core' \| 'graph' }`. Serializes refresh; returns updated expiry metadata. |
| `POST /internal/v1/auth/logout` | Local | Electron | Clears `MemorySessionCache`, deletes `session-state.enc`, clears `persist:teams-auth` / `browser-profile/`. Never touches `~/.teams-mcp-server/`. |
| `POST /internal/v1/auth/cleanup-legacy` | Local | Electron | Explicit user action to remove `~/.teams-mcp-server/`. |
| `GET /internal/v1/conversations` | `P1`/`P2` | `serve`, `serve-api` | Query `limit` (default 200), `page` (opaque cursor), `priority` (`p0`\|`p1`\|`p2`). Returns raw `conversations[]` + `_metadata.backwardLink` + `nextPage`. |
| `GET /internal/v1/conversations/:id` | `P0`/`P1` | `serve`, `serve-api` | Returns raw chatsvc thread/conversation metadata (`threadProperties`, `members`). |
| `GET /internal/v1/conversations/:id/roster` | `P1`/`P2` | `serve`, `serve-api` | Returns `{ members: [{ id, role, friendlyName? }], isChannel, threadType, productThreadType }`. |
| `GET /internal/v1/conversations/:id/messages` | `P0`/`P1`/`P2` | `serve`, `serve-api` | Query `limit` (1..200), `startTime`, `cursor` (`backwardLink` params), `syncState`, `replyToMessageId`, `priority`. **RAW PASSTHROUGH:** returns `messages[]` verbatim including `content`, `properties`, `messagetype`, `version`, `originalarrivaltime`, `composetime`, `clientmessageid`, `rootMessageId`, `skypeeditedid`, plus deleted tombstones (`properties.deletetime`) and system/call messages, plus `_metadata: { backwardLink, syncState }`. **`[M0 Verified — S2]`:** Bridge MUST rewrite `_metadata.syncState` host to active `teamsBaseUrl` (`teams.cloud.microsoft`) and enforce `view=msnp24Equivalent\|supportsMessageProperties` (upstream drops `\|supportsMessageProperties` and returns `teams.microsoft.com`). Normalizes `from` URL-form to `fromNormalized` without mutating raw `from`. |
| `GET /internal/v1/conversations/:id/messages/:messageId` | `P0`/`P1` | `serve`, `serve-api` | Single raw message fetch (used for activity feed pointer resolution & older message lookup). |
| `GET /internal/v1/activity-feed` | `P1` | `serve` | Query `limit`, `syncState`. Fetches `48:notifications` raw messages + `syncState` token. **`[M0 Verified — S2]`:** items have `content=""` and carry `properties.activity.{sourceThreadId, sourceMessageId, sourceReplyChainId, activityType}` (`clumpId` is NOT the source thread ID). |
| `GET /internal/v1/csa/teams` | `P1`/`P2` | `serve` | Fetches CSA v3 teams & channels list. |
| `GET /internal/v1/csa/favorites` | `P1`/`P2` | `serve` | Fetches CSA v1 `conversationFolders` (pinned/favorite chats). |
| `POST /internal/v1/conversations/:id/messages` | `P0` | `serve-api` | **No auto-retry.** Body: `{ clientMessageId: string (required, numeric), content: string, contentType: 'markdown'\|'text'\|'html', replyToMessageId?: string, quotedMessageId?: string, subject?: string, mentions?: Array<{ mri, displayName, mentionType }>, files?: Array<object> }`. Sends with caller-supplied `clientMessageId`. Returns `{ clientMessageId, serverMessageId?, originalArrivalTime }`. |
| `PUT /internal/v1/conversations/:id/messages/:messageId` | `P0` | `serve-api` | **No auto-retry.** Edits own message (`content`, `contentType`, `mentions`). |
| `DELETE /internal/v1/conversations/:id/messages/:messageId` | `P0` | `serve-api` | **No auto-retry.** Soft-deletes own message (`?behavior=softDelete`). |
| `POST /internal/v1/conversations/:id/ensure-one-on-one` | `P0` | `serve-api` | Explicit 1:1 thread creation when `POST /messages` returns 404 on a never-used `@unq.gbl.spaces` chat. |
| `PUT /internal/v1/conversations/:id/read-horizon` | `P0` | `serve-api` | **No auto-retry. Explicit action or opt-in setting only (D3).** Body `{ messageId: string }`. Calls `PUT .../properties?name=consumptionhorizon`. |
| `POST /internal/v1/profiles/resolve` | `P2`/`P0` | `serve`, `serve-api` | Body `{ mris: string[] }` (max 100 per batch). Calls MT `fetchShortProfile`. |
| `POST /internal/v1/search/messages` | `P0` | `serve-api` | User/Agent-triggered server-side Substrate v2 search fallback only (`POST substrate.office.com/searchservice/api/v2/query`). |
| `GET /internal/v1/calendar/meetings` | `P1`/`P2` | `serve` | Query `startDate`, `endDate`, `limit`. Requests `calendarView` **without** `isCancelled eq false` filter; returns `objectId`, `cleanGlobalObjectId` (100% present lowercase hex per S4), `iCalUid` (nullable; null in S4), `eventType`, `isCancelled`, `skypeTeamsData`, `skypeTeamsMeetingUrl`, `startTime`, `endTime`, `myResponseType`. |
| `GET /internal/v1/transcripts/:threadId` | `P0`/`P2` | `serve`, `serve-api` | Query `meetingDate?`. Queries Substrate `WorkingSetFiles` (`TranscriptJson`, `DriveId`, `MeetingCallId`, `RecordingStartDateTime`, `RecordingEndDateTime`, `DocumentLink`) with fallback to meeting chat `amsTranscript` VTT via allowlisted AMS host. **`[M0 Verified — S4]`:** preserves full .NET `TimeSpan` `startOffset`/`endOffset` (`HH:MM:SS.fffffff` 7-digit fractional ticks) for exact ms conversion in Python. |
| `GET /internal/v1/media/fetch` | `P0` | `serve-api` | Query `url`, `authMode: 'skypetoken' \| 'bearer_teams' \| 'bearer_graph'`. Validates `url` via `assertAllowedCredentialHost`, streams bytes back to `serve-api` for local caching. Never exposed to renderer. |
| `POST /internal/v1/files/upload-chat` | `P0` | `serve-api` | Body `{ conversationId, filePath, fileName }`. Enforces `TEAMS_UPLOAD_ROOTS` = dedicated `<DATA_ROOT>/teams_staging/` ONLY (resolved via `realpath`). Uploads to OneDrive & grants member access. |

### 1.7 Opt-In Gate & Sync Pause Guarantees (Owner Decision D2)

- **Frontend Navigation (`registry.ts` & `useNavGates.ts`):**
  - Add `NavDomain = ... | 'teams'`, `NavPath = ... | '/teams'`, `NAV_OBJECT_DOMAINS = ['mail', 'matters', 'chats', 'teams']`, and `NavGate = ... | 'teams'`.
  - `NAV_DOMAINS.teams`: `{ label: { i18nKey: 'nav.domain.teams' }, icon: ..., second: 'page' }`.
  - Rail badge: `{ kind: 'teamsAttention', rail: true }` (displays "Needs my reply" count, **never** unread count).
  - `useNavGates().teams` evaluates to `true` **only when** `teamsEnabled === true && bridgeConnectedOrConfigured === true`. When `false`, `/teams`, rail icon, `⌘K` jump entry, and notifications are hidden.
- **Zero Outbound Network Guarantee:**
  - When `teams.enabled === false` OR `authState === 'AUTH_REQUIRED'`: `TeamsBridgeManager` is stopped and Python `TeamsSyncWorker` sleeps without polling.
  - When `syncPaused === true` (user clicked "Pause Teams Sync"): bridge rejects any sync call with `SYNC_PAUSED`, timers do not fire, and MailAgent continues offline reading & local 3-way FTS5 search uninterrupted.

---

## Contract 2: `teams_store.db` v1 Complete DDL & Cross-DB Anchors

### 2.1 File Location & Connection Posture

Mirrors `src/library/db.py` and `src/semantic/db.py`:
- **Path:** `<DATA_ROOT>/data/teams_store.db`, resolved via `teams_db_for(sync_store_db_path)` (same directory as `sync_store.db`).
- **Schema Versioning:** Tracked in `teams_meta(key='schema_version', value='1')`. Never touches `sync_store.db::DB_VERSION`.
- **SQLite Pragmas (every connection):**
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 30000;
  ```
- **Concurrency:** Per-operation short connections; writes wrapped in `BEGIN IMMEDIATE` transactions.

### 2.2 Complete v1 DDL

```sql
-- ============================================================================
-- 1. Metadata & Sync State
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teams_sync_state (
    key           TEXT PRIMARY KEY,
    value         TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

-- ============================================================================
-- 2. Account & Identity Cache
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_account (
    account_id         TEXT PRIMARY KEY,      -- canonical "<tenant_id>:<bare_user_mri>"
    tenant_id          TEXT NOT NULL,
    user_mri           TEXT NOT NULL,         -- normalized bare MRI, e.g. "8:orgid:<guid>"
    email              TEXT,
    display_name       TEXT,
    region             TEXT,
    teams_base_url     TEXT,
    auth_state         TEXT NOT NULL DEFAULT 'unknown'
                       CHECK (auth_state IN ('ok','reauth_required','paused','disconnected','unknown')),
    last_refresh_at_ms INTEGER,
    updated_at_ms      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS teams_person_cache (
    mri            TEXT PRIMARY KEY,          -- normalized bare MRI (lowercased)
    object_id      TEXT,
    display_name   TEXT,
    email          TEXT,
    job_title      TEXT,
    department     TEXT,
    company_name   TEXT,
    is_external    INTEGER NOT NULL DEFAULT 0 CHECK (is_external IN (0, 1)),
    resolved_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_teams_person_email ON teams_person_cache(email);

-- ============================================================================
-- 3. Conversations & Membership
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_conversation (
    account_id              TEXT NOT NULL,
    conversation_id         TEXT NOT NULL,
    chat_type               TEXT NOT NULL
                            CHECK (chat_type IN ('oneOnOne','group','meeting','channel','notes')),
    topic                   TEXT,
    display_name            TEXT NOT NULL DEFAULT '',
    tenant_id               TEXT,
    team_id                 TEXT,             -- for channel threads
    team_name               TEXT,
    has_external_members    INTEGER NOT NULL DEFAULT 0 CHECK (has_external_members IN (0, 1)),
    member_count            INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
    server_read_horizon_id  INTEGER,          -- Teams native server read horizon message_id
    local_seen_through_id   INTEGER,          -- MailAgent local-only read watermark (D3)
    sync_policy_user        TEXT
                            CHECK (sync_policy_user IS NULL OR sync_policy_user IN ('full','mentions_only','metadata_only','ignored')),
    sync_policy_effective   TEXT NOT NULL DEFAULT 'mentions_only'
                            CHECK (sync_policy_effective IN ('full','mentions_only','metadata_only','ignored')),
    ai_policy               TEXT NOT NULL DEFAULT 'enabled'
                            CHECK (ai_policy IN ('enabled','disabled')),
    delta_token             TEXT,             -- opaque chatsvc syncState token ([M0 Verified S2]: emits edits + tombstones)
    backfill_cursor         TEXT,             -- opaque backwardLink query params
    backfill_floor_ms       INTEGER,          -- oldest timestamp allowed/reached (respects D4 retention)
    is_muted                INTEGER NOT NULL DEFAULT 0 CHECK (is_muted IN (0, 1)),
    is_pinned               INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
    is_favorite             INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
    composer_draft          TEXT,
    last_message_id         INTEGER,
    last_message_at_ms      INTEGER,
    last_synced_at_ms       INTEGER,
    access_status           TEXT NOT NULL DEFAULT 'ok'
                            CHECK (access_status IN ('ok','forbidden','not_found')),
    updated_at_ms           INTEGER NOT NULL,
    PRIMARY KEY (account_id, conversation_id),
    FOREIGN KEY (account_id) REFERENCES teams_account(account_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_teams_conv_activity
    ON teams_conversation(account_id, last_message_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_teams_conv_policy
    ON teams_conversation(account_id, sync_policy_effective, access_status);

CREATE TABLE IF NOT EXISTS teams_conversation_member (
    account_id      TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    mri             TEXT NOT NULL,            -- normalized bare MRI
    display_name    TEXT,
    email           TEXT,
    role            TEXT,
    is_external     INTEGER NOT NULL DEFAULT 0 CHECK (is_external IN (0, 1)),
    is_bot          INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
    resolved_at_ms  INTEGER NOT NULL,
    PRIMARY KEY (account_id, conversation_id, mri),
    FOREIGN KEY (account_id, conversation_id)
        REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
);

-- ============================================================================
-- 4. Messages (Fact Layer — NO episode_id, NO derived foreign keys)
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_message (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id         TEXT NOT NULL,
    conversation_id    TEXT NOT NULL,
    message_id         INTEGER NOT NULL,      -- monotonic within conversation; sort key
    version            INTEGER NOT NULL,      -- server version; upsert accepts ONLY strictly larger
    client_message_id  TEXT,                  -- outbound reconciliation key
    thread_root_id     INTEGER,               -- channel post root message_id (NULL for top-level/chats)
    kind               TEXT NOT NULL CHECK (kind IN ('user','system','call','card','bot')),
    message_type       TEXT NOT NULL,         -- verbatim chatsvc messagetype
    sender_mri         TEXT,                  -- normalized bare MRI
    sender_name        TEXT,
    is_from_me         INTEGER NOT NULL CHECK (is_from_me IN (0, 1)),
    sent_at_ms         INTEGER NOT NULL,
    edited_at_ms       INTEGER,
    deleted_at_ms      INTEGER,               -- non-NULL = tombstone (D4)
    subject            TEXT,
    importance         TEXT,
    content_text       TEXT NOT NULL DEFAULT '', -- FTS & LLM text (excludes blockquote & cleared on delete)
    quoted_message_id  INTEGER,
    quoted_preview     TEXT,
    mentions_me        INTEGER NOT NULL DEFAULT 0 CHECK (mentions_me IN (0, 1)),
    has_attachments    INTEGER NOT NULL DEFAULT 0 CHECK (has_attachments IN (0, 1)),
    reactions_json     TEXT,
    normalizer_version INTEGER NOT NULL,
    ingested_at_ms     INTEGER NOT NULL,
    UNIQUE (account_id, conversation_id, message_id),
    FOREIGN KEY (account_id, conversation_id)
        REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_teams_msg_conv_timeline
    ON teams_message(account_id, conversation_id, message_id DESC);
CREATE INDEX IF NOT EXISTS idx_teams_msg_thread_root
    ON teams_message(account_id, conversation_id, thread_root_id, message_id ASC)
    WHERE thread_root_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_teams_msg_client_id
    ON teams_message(account_id, conversation_id, client_message_id)
    WHERE client_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_teams_msg_sent_at
    ON teams_message(account_id, sent_at_ms);

-- Cold raw HTML & properties (deleted on tombstone/retention per D4)
CREATE TABLE IF NOT EXISTS teams_message_raw (
    message_rowid   INTEGER PRIMARY KEY
                    REFERENCES teams_message(id) ON DELETE CASCADE,
    content_html    TEXT,
    properties_json TEXT
);

CREATE TABLE IF NOT EXISTS teams_message_mention (
    message_rowid INTEGER NOT NULL
                  REFERENCES teams_message(id) ON DELETE CASCADE,
    ordinal       INTEGER NOT NULL,
    mention_type  TEXT NOT NULL CHECK (mention_type IN ('person','everyone','team','channel','tag','bot')),
    target_mri    TEXT,
    display_text  TEXT NOT NULL,
    PRIMARY KEY (message_rowid, ordinal)
);

CREATE INDEX IF NOT EXISTS idx_teams_mention_target
    ON teams_message_mention(target_mri);

CREATE TABLE IF NOT EXISTS teams_attachment (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    message_rowid       INTEGER NOT NULL
                        REFERENCES teams_message(id) ON DELETE CASCADE,
    ordinal             INTEGER NOT NULL,
    kind                TEXT NOT NULL CHECK (kind IN ('image','file','card','sticker','recording','link')),
    name                TEXT,
    mime                TEXT,
    size_bytes          INTEGER,
    remote_ref_json     TEXT NOT NULL,
    cache_state         TEXT NOT NULL DEFAULT 'remote'
                        CHECK (cache_state IN ('remote','cached','gone')),
    cache_path          TEXT,
    sha256              TEXT,
    last_accessed_at_ms INTEGER,
    UNIQUE (message_rowid, ordinal)
);

CREATE INDEX IF NOT EXISTS idx_teams_att_cache_lru
    ON teams_attachment(cache_state, last_accessed_at_ms ASC)
    WHERE cache_state = 'cached';

-- ============================================================================
-- 5. 3-Way Parallel FTS5 (Owner Decision D5)
--    Non-FTS invariant: kind IN ('system','call') and deleted_at_ms IS NOT NULL
--    are NEVER present in any of the 3 FTS5 tables.
-- ============================================================================
CREATE VIRTUAL TABLE IF NOT EXISTS teams_message_fts USING fts5(
    content_text, subject, sender_name,
    content='teams_message', content_rowid='id',
    tokenize='porter unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS teams_message_fts_trigram USING fts5(
    content_text, subject, sender_name,
    content='teams_message', content_rowid='id',
    tokenize='trigram'
);

-- Populated in Python via src/repository/cjk_bigram.py::extract_cjk_bigrams
CREATE VIRTUAL TABLE IF NOT EXISTS teams_message_fts_cjk2 USING fts5(
    content_bg, subject_bg, sender_bg,
    tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS teams_msg_fts_ai AFTER INSERT ON teams_message
WHEN NEW.kind NOT IN ('system', 'call') AND NEW.deleted_at_ms IS NULL
BEGIN
    INSERT INTO teams_message_fts(rowid, content_text, subject, sender_name)
    VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
    INSERT INTO teams_message_fts_trigram(rowid, content_text, subject, sender_name)
    VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
END;

CREATE TRIGGER IF NOT EXISTS teams_msg_fts_au_del
AFTER UPDATE OF content_text, subject, sender_name, kind, deleted_at_ms ON teams_message
WHEN OLD.kind NOT IN ('system', 'call') AND OLD.deleted_at_ms IS NULL
BEGIN
    INSERT INTO teams_message_fts(teams_message_fts, rowid, content_text, subject, sender_name)
    VALUES ('delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, ''));
    INSERT INTO teams_message_fts_trigram(teams_message_fts_trigram, rowid, content_text, subject, sender_name)
    VALUES ('delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, ''));
END;

CREATE TRIGGER IF NOT EXISTS teams_msg_fts_au_ins
AFTER UPDATE OF content_text, subject, sender_name, kind, deleted_at_ms ON teams_message
WHEN NEW.kind NOT IN ('system', 'call') AND NEW.deleted_at_ms IS NULL
BEGIN
    INSERT INTO teams_message_fts(rowid, content_text, subject, sender_name)
    VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
    INSERT INTO teams_message_fts_trigram(rowid, content_text, subject, sender_name)
    VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
END;

CREATE TRIGGER IF NOT EXISTS teams_msg_fts_ad AFTER DELETE ON teams_message
BEGIN
    INSERT INTO teams_message_fts(teams_message_fts, rowid, content_text, subject, sender_name)
    SELECT 'delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, '')
    WHERE OLD.kind NOT IN ('system', 'call') AND OLD.deleted_at_ms IS NULL;
    INSERT INTO teams_message_fts_trigram(teams_message_fts_trigram, rowid, content_text, subject, sender_name)
    SELECT 'delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, '')
    WHERE OLD.kind NOT IN ('system', 'call') AND OLD.deleted_at_ms IS NULL;
    DELETE FROM teams_message_fts_cjk2 WHERE rowid = OLD.id;
END;

-- Safety trigger: if a row becomes tombstone/system/call via direct SQL UPDATE, purge cjk2 immediately
CREATE TRIGGER IF NOT EXISTS teams_msg_cjk2_purge_on_tombstone
AFTER UPDATE OF kind, deleted_at_ms ON teams_message
WHEN NEW.kind IN ('system', 'call') OR NEW.deleted_at_ms IS NOT NULL
BEGIN
    DELETE FROM teams_message_fts_cjk2 WHERE rowid = OLD.id;
END;

-- ============================================================================
-- 6. Outbound State Machine & Double-Guard Send Ledger
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_outbound (
    outbound_id        TEXT PRIMARY KEY,
    account_id         TEXT NOT NULL,
    client_message_id  TEXT NOT NULL UNIQUE,  -- server-generated numeric string; carried across retries
    conversation_id    TEXT NOT NULL,         -- pinned at propose/draft creation; immutable
    reply_root_id      INTEGER,
    quoted_message_id  INTEGER,
    body_markdown      TEXT NOT NULL,
    mentions_json      TEXT NOT NULL DEFAULT '[]',
    attachments_json   TEXT NOT NULL DEFAULT '[]',
    origin             TEXT NOT NULL CHECK (origin IN ('user','agent')),
    origin_run_id      TEXT,
    read_sources_json  TEXT,                  -- conversation_ids read during origin_run_id
    content_hash       TEXT,
    approved_at_ms     INTEGER,
    send_at_ms         INTEGER,
    status             TEXT NOT NULL CHECK (status IN (
                           'draft','proposed','queued','sending',
                           'sent','unknown','failed','cancelled','discarded'
                       )),
    server_message_id  INTEGER,
    error_code         TEXT,
    error_message      TEXT,
    created_at_ms      INTEGER NOT NULL,
    updated_at_ms      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_teams_outbound_due
    ON teams_outbound(status, send_at_ms ASC)
    WHERE status IN ('queued', 'sending', 'unknown');
CREATE INDEX IF NOT EXISTS idx_teams_outbound_conv
    ON teams_outbound(account_id, conversation_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS teams_send_ledger (
    idempotency_key   TEXT PRIMARY KEY,
    content_hash      TEXT NOT NULL,
    reserved_at_ms    INTEGER NOT NULL,
    sent_at_ms        INTEGER,
    server_message_id INTEGER,
    client_message_id TEXT
);

-- ============================================================================
-- 7. Derived AI Layer (Recomputable; never referenced outside teams_store.db)
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_digest (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id              TEXT NOT NULL,
    conversation_id         TEXT NOT NULL,
    first_message_id        INTEGER NOT NULL,
    last_message_id         INTEGER NOT NULL,
    member_message_ids_json TEXT NOT NULL,
    segmenter_version       INTEGER NOT NULL,
    status                  TEXT NOT NULL CHECK (status IN ('open','closed')),
    ai_summary              TEXT,
    ai_topics_json          TEXT,
    citations_json          TEXT,
    created_at_ms           INTEGER NOT NULL,
    updated_at_ms           INTEGER NOT NULL,
    UNIQUE (account_id, conversation_id, last_message_id, segmenter_version),
    FOREIGN KEY (account_id, conversation_id)
        REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_teams_digest_conv
    ON teams_digest(account_id, conversation_id, last_message_id DESC);

CREATE TABLE IF NOT EXISTS teams_attention (
    id                     INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id             TEXT NOT NULL,
    conversation_id        TEXT NOT NULL,
    trigger_message_id     INTEGER NOT NULL,
    reason                 TEXT NOT NULL CHECK (reason IN ('mention','direct_question','ai_request')),
    state                  TEXT NOT NULL CHECK (state IN ('open','answered','dismissed','snoozed')),
    answered_by_message_id INTEGER,
    snoozed_until_ms       INTEGER,
    updated_at_ms          INTEGER NOT NULL,
    UNIQUE (account_id, conversation_id, trigger_message_id, reason),
    FOREIGN KEY (account_id, conversation_id)
        REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_teams_attention_open
    ON teams_attention(account_id, state, updated_at_ms DESC)
    WHERE state = 'open';

-- ============================================================================
-- 8. Meeting Links & Structured Transcripts ([M0 Verified — S4])
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams_meeting_link (
    ical_uid        TEXT NOT NULL,            -- series-level, matches sync_store.db calendar_event.ical_uid (case-insensitive)
    thread_id       TEXT NOT NULL,            -- 19:meeting_...@thread.v2 or channel thread
    root_message_id INTEGER,                  -- non-NULL only for channel meetings
    join_url        TEXT,
    link_source     TEXT NOT NULL CHECK (link_source IN ('ics_xprop','teams_goid','manual')),
    access_status   TEXT NOT NULL DEFAULT 'ok' CHECK (access_status IN ('ok','external_forbidden','unknown')),
    linked_at_ms    INTEGER NOT NULL,
    PRIMARY KEY (ical_uid, thread_id)
);
-- Note [M0 Verified S4]: Teams calendarView returned iCalUid=null on 416/416 events, while
-- cleanGlobalObjectId (lowercase hex) matched UPPERCASE calendar_event.ical_uid on 41/42 (97.6%)
-- pairs via LOWER(cleanGlobalObjectId) == LOWER(ical_uid). Tier-2 auto-link uses 'teams_goid'.

CREATE INDEX IF NOT EXISTS idx_teams_meeting_thread ON teams_meeting_link(thread_id);

CREATE TABLE IF NOT EXISTS teams_transcript (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id         TEXT NOT NULL,
    thread_id          TEXT NOT NULL,
    recording_start_ms INTEGER NOT NULL,
    recording_end_ms   INTEGER,
    meeting_title      TEXT,
    source             TEXT NOT NULL CHECK (source IN ('working_set_files','ams_vtt')),
    drive_id           TEXT,
    meeting_call_id    TEXT,
    document_link      TEXT,
    speakers_json      TEXT NOT NULL DEFAULT '[]',
    entry_count        INTEGER NOT NULL DEFAULT 0,
    ingested_at_ms     INTEGER NOT NULL,
    UNIQUE (account_id, thread_id, recording_start_ms)
);

CREATE TABLE IF NOT EXISTS teams_transcript_entry (
    transcript_id   INTEGER NOT NULL
                    REFERENCES teams_transcript(id) ON DELETE CASCADE,
    ordinal         INTEGER NOT NULL,
    start_offset_ms INTEGER NOT NULL,
    end_offset_ms   INTEGER NOT NULL,
    speaker_name    TEXT NOT NULL DEFAULT '',
    text            TEXT NOT NULL,
    PRIMARY KEY (transcript_id, ordinal)
);
```

### 2.3 FTS5 Query Routing Contract (Owner Decision D5)

Mirrors `src/repository/email_search_trigram.py` and `src/repository/cjk_bigram.py`:
1. **Pure ASCII / Latin queries:**
   - Single token `< 3` chars: `teams_message_fts` (`porter unicode61`).
   - Token `>= 3` chars: dual lane union of `teams_message_fts` + `teams_message_fts_trigram` (catches unspaced CJK+Latin like `Omada固件升级`).
2. **CJK queries:**
   - Exact 2-char pure CJK (`is_pure_cjk_bigram(term)`): query `teams_message_fts_cjk2 MATCH '"<2char>"'` (`< 10 ms` inverted index lookup, zero full-table `LIKE` scan).
   - `>= 3` char CJK or mixed CJK term: query `teams_message_fts_trigram MATCH '"<term>"'`.
   - Single-char CJK (`len == 1`): blocked with `cjk_too_short` warning (never full-table scan).
3. **Sync Write Contract:** Every `INSERT`/`UPDATE` to `teams_message` executes `extract_cjk_bigrams(...)` on `(content_text, subject, sender_name)` and replaces `teams_message_fts_cjk2` row `rowid = message.id` inside the **same** `BEGIN IMMEDIATE` transaction if and only if `kind NOT IN ('system', 'call') AND deleted_at_ms IS NULL`; otherwise deletes `rowid = message.id` from `teams_message_fts_cjk2`.

### 2.4 Retention & Tombstone Execution Contract (Owner Decision D4)

1. **Server Delete / Recall (`deletetime` / `systemdelete`):**
   - Retain `teams_message` row with `deleted_at_ms = <epoch_ms>`, `content_text = ''`, `subject = NULL`, `quoted_preview = NULL`, `mentions_me = 0`, `has_attachments = 0`, `reactions_json = NULL`.
   - `DELETE FROM teams_message_raw WHERE message_rowid = ?`.
   - `DELETE FROM teams_message_mention WHERE message_rowid = ?`.
   - For each `teams_attachment` row of `message_rowid`: unlink local file at `cache_path` if present, then update `cache_state = 'gone', cache_path = NULL, sha256 = NULL`.
   - Triggers + Python repo purge `teams_message_fts`, `teams_message_fts_trigram`, and `teams_message_fts_cjk2`.
2. **Configurable Local Retention Days (`teams.retentionDays`):**
   - Default `null` (follow server deletes only).
   - When set to integer `N > 0` (e.g. `90`): periodic maintenance deletes messages where `sent_at_ms < now_ms - N * 86_400_000` (plus their raw rows, mentions, local media files, and all 3 FTS5 entries) and updates `teams_conversation.backfill_floor_ms = max(backfill_floor_ms, cutoff_ms)` so background backfill does not re-fetch pruned messages.

### 2.5 Cross-DB Matter Resource Anchors (`provider = 'msteams'`)

Consistent with `src/matters/models.py` (`MatterResourceKind`), `src/matters/resource_identity.py`, and `src/matters/resource_proposal.py` — **without altering `sync_store.db` tables**:

- **Provider Literal:** `MSTEAMS_PROVIDER = "msteams"` (added to `PROPOSAL_BUILTIN_PROVIDERS` in `resource_proposal.py`).
- **Allowed Anchor Shapes (`external_key`):**
  1. `conv:<conversation_id>` — binds an entire chat/group/meeting conversation (`kind = 'thread'`).
  2. `thread:<conversation_id>/<root_message_id>` — binds a channel root thread (`kind = 'thread'`).
  3. `msg:<conversation_id>/<message_id>` — binds a single evidence message (`kind = 'doc'`).
- **Forbidden Anchor:** `episode:<id>` or any derived `teams_digest.id` is strictly forbidden.
- **Local Existence Validator (`resource_available`):** Mirrors `library_file_available` (`resource_identity.py:118-160`) via a registered process-level resolver callback `resolve_msteams_resource(kind, external_key) -> bool` (fail-closed `False` if resolver not registered or `teams_store.db` unavailable):
  - `conv:<cid>`: `SELECT 1 FROM teams_conversation WHERE conversation_id = ? LIMIT 1`
  - `thread:<cid>/<root_id>`: `SELECT 1 FROM teams_message WHERE conversation_id = ? AND (message_id = ? OR thread_root_id = ?) AND deleted_at_ms IS NULL LIMIT 1`
  - `msg:<cid>/<msg_id>`: `SELECT 1 FROM teams_message WHERE conversation_id = ? AND message_id = ? AND deleted_at_ms IS NULL LIMIT 1`

### 2.6 Cross-Language `canonicalize_teams_outbound` (`teams-v1`) Specification

Mirrors `frontend/src/shared/assistant/tools/security/hashOutboundPayload.ts` (`v1`), `frontend/src/ai-gateway/security/sendToken.ts`, and `src/services/send_guard.py` so Electron AI Gateway (TS) and Python `serve-api` produce byte-identical SHA-256 content hashes and HMAC-SHA256 approval tokens.

- **Version Tag:** `TEAMS_OUTBOUND_CANONICAL_VERSION = "teams-v1"` (must be bumped on both TS & Python sides on any format change).
- **Canonical Input Fields:**
  ```typescript
  export interface TeamsOutboundPayload {
    conversationId: string               // pinned at propose; immutable
    replyRootId?: number | null          // integer channel root message id, or null
    quotedMessageId?: number | null      // integer quoted message id, or null
    bodyMarkdown: string                 // verbatim markdown body
    mentions: Array<{
      mentionType: 'person' | 'tag'      // agent drafts forbid everyone/team/channel
      mri: string                        // normalized bare MRI (trimmed, lowercased)
      displayName: string
    }>
    attachments: Array<{
      stageId: string                    // compose_staging id
      sha256: string                     // lowercase hex sha256 of staged file
    }>
  }
  ```
- **Hex-Encoding Helper (Zero Ambiguity Across JS/Python):**
  - `utf8Hex(s)` = lowercase hexadecimal of UTF-8 bytes (`Buffer.from(s, 'utf8').toString('hex')` in TS; `s.encode('utf-8').hex()` in Python). Using UTF-8 hex prevents delimiter injection (`\n`, `:`, `,`) and avoids JSON unicode-escaping drift (`\uXXXX`).
- **Canonical String Construction (newline-joined `\n`):**
  1. Line 0: `"teams-v1"`
  2. Line 1: `conversationId.strip()`
  3. Line 2: `str(int(replyRootId))` if `replyRootId is not None` else `""`
  4. Line 3: `str(int(quotedMessageId))` if `quotedMessageId is not None` else `""`
  5. Line 4: `utf8Hex(bodyMarkdown or "")`
  6. Line 5: Mentions serialized in order (preserving mention order) joined by `","`:
     each item = `f"{m.mentionType.strip().lower()}:{m.mri.strip().lower()}:{utf8Hex(m.displayName)}"` (empty string `""` if `mentions` is empty).
  7. Line 6: Attachments serialized in order joined by `","`:
     each item = `f"{a.stageId.strip()}:{a.sha256.strip().lower()}"` (empty string `""` if `attachments` is empty).
- **Hashing & HMAC Signing Message:**
  - `contentHash = sha256_hex(canonical_string.encode('utf-8'))`
  - `signingMessage = f"{contentHash}.{idempotencyKey}.{int(expiresAt)}"` (exact same format as `sendApprovalSigningMessage` / `send_guard._signing_message`)
  - `approvalToken = hmac_sha256_hex(key=MAILAGENT_LOCAL_API_TOKEN, msg=signingMessage)`

---

## Contract 3: Python Normalizer (P1 #11–#16) & Golden Fixtures

### 3.1 Normalizer Rules (`NORMALIZER_VERSION = 1`)

Input: `(raw_msg: dict, conversation_id: str, account_id: str, self_mri: str)`

1. **MRI Normalization (P0 #5) & `is_from_me`:**
   - `normalize_mri(raw)`:
     1. Return `None` if empty/whitespace.
     2. If starts with `http://` or `https://`: parse URL path, URL-decode (`urllib.parse.unquote`), take the segment after `/contacts/` if present, else last non-empty path segment.
     3. Strip whitespace and `.lower()` the bare MRI (e.g., `8:orgid:ab76f827-...` or `28:...`).
   - `sender_mri = normalize_mri(raw.get("from"))`
   - `normalized_self = normalize_mri(self_mri)`
   - `is_from_me = 1 if (sender_mri and normalized_self and sender_mri == normalized_self) else 0` (always recomputed in Python; ignore any upstream `isFromMe`).

2. **IDs, Timestamps & Version:**
   - `message_id`: parse `int(raw["id"])` (required numeric epoch-ms ID).
   - `version`: `int(raw.get("version") or message_id)`.
   - `sent_at_ms`: parse ISO 8601 `originalarrivaltime` -> fallback `composetime` -> fallback `message_id`.
   - `edited_at_ms`: parse `properties.edittime` (epoch ms string/int or ISO 8601), else `None`.
   - `deleted_at_ms`: parse `properties.deletetime` (epoch ms string/int or ISO 8601), or `sent_at_ms` if `properties.systemdelete in (True, "true", "1")`.
   - `thread_root_id`: if `raw.get("rootMessageId")` is numeric and `int(rootMessageId) != message_id`, set `int(rootMessageId)`; else `None`.

3. **Tombstone Short-Circuit (P1 #16, Owner Decision D4, `[M0 Verified — S2]`):**
   - S2 confirmed `syncState` emits soft-deleted tombstones with `id` unchanged, `version` bumped to `deletetime`, `content=""`, `skypeeditedid` set, and `properties.deletetime` replacing `edittime`.
   - If `deleted_at_ms is not None`:
     - Output `kind='user'` (or preserve existing `kind` if updating, default `'user'`), `content_text=""`, `subject=None`, `quoted_message_id=None`, `quoted_preview=None`, `mentions_me=0`, `has_attachments=0`, `reactions_json=None`, `mentions=[]`, `attachments=[]`, `raw_record=None` (triggers `DELETE FROM teams_message_raw`), `index_in_fts=False`.
   - Upsert rule: `ON CONFLICT(account_id, conversation_id, message_id) DO UPDATE ... WHERE excluded.version > teams_message.version`. Any incoming payload with `version <= existing.version` is ignored (no-op).

8. **Activity Feed Pointer Extraction (`48:notifications`, `[M0 Verified — S2]`):**
   - `48:notifications` messages carry `content=""` and `messagetype="Text"`. Never rely on `clumpId` (observed as `"nr:system:clump:Reactions"` or GUIDs).
   - Extract pointer fields from `properties.activity`: `sourceThreadId`, `sourceMessageId`, `sourceReplyChainId` (non-null for channel replies), `activityType`, `activitySubtype`, `sourceUserId`, `messagePreview`, then fetch the full source message via `GET /conversations/{sourceThreadId}/messages/{sourceMessageId}` (or `;messageid={sourceReplyChainId}`).

9. **Transcript Offset Parsing (`TranscriptJson`, `[M0 Verified — S4]`):**
   - `entries[].startOffset` / `endOffset` use .NET `TimeSpan` `HH:MM:SS.fffffff` (7 fractional digits, non-zero sub-ms ticks such as `"00:02:03.6712974"`). Parse `HH * 3600000 + MM * 60000 + SS * 1000 + round(float("0." + fffffff) * 1000)` to integer ms; never use `.replace(/0{4}$/, '')`.

4. **Message Kind Classification & Non-FTS Rule (P1 #14):**
   - `Event/Call` -> `kind='call'`, `index_in_fts=False`, extract call event summary (duration/state) for UI display only.
   - `ThreadActivity/*`, `Control/*`, `RichText/Contacts`, `Event/*` (except `Event/Call`) -> `kind='system'`, `index_in_fts=False`.
   - `RichText/Media_Card` or (`properties.cards` non-empty and no user HTML text) -> `kind='card'`, `index_in_fts=True`.
   - `Text`, `RichText/Html`, `RichText/Media_GenericFile`, `RichText/Media_CallRecording` -> `kind='bot'` if `sender_mri` starts with `'28:'` else `'user'`, `index_in_fts=True`.

5. **Quoted Blockquote Extraction (P1 #13):**
   - Before stripping HTML into `content_text`, match `<blockquote[^>]*itemtype="http://schema.skype.com/Reply"[^>]*>...</blockquote>` (or any leading `<blockquote ... itemid="(\d+)">...</blockquote>`):
     - `quoted_message_id = int(itemid)` if numeric.
     - `quoted_preview` = inner text collapsed to single spaces, truncated to 200 chars (`...` if longer).
     - Remove the entire `<blockquote>...</blockquote>` element from the working HTML before building `content_text`.

6. **Mentions Extraction (P1 #11):**
   - Parse `properties.mentions` (JSON string or list).
   - Map `mentionType` / MRI prefix:
     - `mri` starts with `28:` -> `'bot'`
     - `mentionType == 'tag'` -> `'tag'`
     - `mentionType == 'everyone'` or `mri == 'everyone'` -> `'everyone'`
     - `mentionType == 'team'` -> `'team'`
     - `mentionType == 'channel'` -> `'channel'`
     - otherwise -> `'person'`
   - Normalize `target_mri = normalize_mri(entry["mri"])` (or raw tag id for `'tag'`).
   - `mentions_me = 1` if any mention has `(target_mri == normalized_self)` OR `mention_type in ('everyone', 'team', 'channel')`.

7. **Inline AMS Images, Emoji `alt`, SharePoint Files & Cards (P1 #12):**
   - **Emojis:** `<img ... itemtype="http://schema.skype.com/Emoji" alt="👍" ...>` or `<emoji ... alt="...">` or `<span ... itemtype="http://schema.skype.com/Emoji" ...>`: replace inline with `alt` attribute (e.g. `👍`), do **not** create an attachment row.
   - **Inline AMS Images:** `<img ... src="https://...asyncgw.../v1/objects/..." ...>` (not an emoji): emit `TeamsAttachmentRecord(kind='image', remote_ref_json={"url": src, "objectId": ..., "authMode": "skypetoken"})` and replace tag with placeholder `"[图片]"`.
   - **SharePoint/OneDrive Files (`properties.files`):** parse JSON string/array into `TeamsAttachmentRecord(kind='file', name=AttachmentStore.sanitize_filename(fileName), mime=fileType, size_bytes=..., remote_ref_json=...)`.
   - **Adaptive Cards (`properties.cards`):** parse JSON string/array, emit `TeamsAttachmentRecord(kind='card', name=title, remote_ref_json=...)`, extract summary text if `content_text` is empty.
   - **Recording/Transcript (`<item type="amsTranscript" uri="...">`):** emit `TeamsAttachmentRecord(kind='recording', ...)`.
   - **Final `content_text`:** HTML-to-text decode (`html.unescape`), collapse whitespace, strip edges. If `content_text == ""` and image attachments exist -> set `content_text = "[图片]"`. If `content_text == ""` and only file attachments exist -> set `content_text = f"[文件: {first_file_name}]"`.

### 3.2 Golden Test Fixtures (10 Input -> Output Pairs)

All M1 Python normalizer tests MUST pass these 10 exact fixtures (context for all fixtures unless overridden: `account_id = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"`, `self_mri = "8:orgid:11111111-1111-1111-1111-111111111111"`):

#### Fixture 1: `@mention` + `properties.mentions` + `mentions_me = 1`
**Input:**
```json
{
  "id": "1768919400000",
  "version": "1768919400000",
  "conversationid": "19:group123@thread.v2",
  "from": "https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:30:00.000Z",
  "content": "<p>Hi <readonly class=\"skipProofing\" itemtype=\"http://schema.skype.com/Mention\" contenteditable=\"false\"><span itemtype=\"http://schema.skype.com/Mention\" itemscope itemid=\"0\">Bob</span></readonly>, please review the PR.</p>",
  "properties": {
    "mentions": "[{\"@type\":\"http://schema.skype.com/Mention\",\"itemid\":\"0\",\"mri\":\"8:orgid:11111111-1111-1111-1111-111111111111\",\"mentionType\":\"person\",\"displayName\":\"Bob\"}]"
  }
}
```
**Expected Output:**
```json
{
  "action": "upsert",
  "index_in_fts": true,
  "message": {
    "message_id": 1768919400000,
    "version": 1768919400000,
    "kind": "user",
    "sender_mri": "8:orgid:22222222-2222-2222-2222-222222222222",
    "sender_name": "Alice Chen",
    "is_from_me": 0,
    "sent_at_ms": 1768919400000,
    "content_text": "Hi Bob, please review the PR.",
    "mentions_me": 1,
    "has_attachments": 0
  },
  "mentions": [
    {
      "ordinal": 0,
      "mention_type": "person",
      "target_mri": "8:orgid:11111111-1111-1111-1111-111111111111",
      "display_text": "Bob"
    }
  ],
  "attachments": []
}
```

#### Fixture 2: Inline AMS Image + Emoji `alt` -> `"[图片]"`
**Input:**
```json
{
  "id": "1768919500000",
  "version": "1768919500000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:31:40.000Z",
  "content": "<p><img src=\"https://us-api.asm.skype.com/v1/objects/0-eus-d1-abc123/views/imgpsh_fullsize_anim\" itemscope itemtype=\"http://schema.skype.com/AMSImage\" width=\"800\" height=\"600\"><img src=\"https://statics.teams.cdn.office.net/evergreen-assets/personal-expressions/v2/assets/emoticons/like/default/20_f.png\" itemtype=\"http://schema.skype.com/Emoji\" alt=\"👍\" title=\"Yes\"></p>",
  "properties": {}
}
```
*(Wait: note that when a message has an AMS image plus ONLY an emoji, `content_text` keeps `[图片] 👍`, whereas a pure AMS image message with zero text/emoji produces exactly `"[图片]"`. Let's include BOTH clearly — here Fixture 2a pure image -> `"[图片]"` and Fixture 2b text+emoji `alt` preserved!)*
Let's make **Fixture 2** specifically test pure inline AMS image -> `"[图片]"` and emoji `alt` extraction:
**Input (2a — pure AMS image):**
```json
{
  "id": "1768919500000",
  "version": "1768919500000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:31:40.000Z",
  "content": "<p><img src=\"https://us-api.asm.skype.com/v1/objects/0-eus-d1-abc123/views/imgpsh_fullsize_anim\" itemtype=\"http://schema.skype.com/AMSImage\"></p>",
  "properties": {}
}
```
**Expected Output (2a):**
```json
{
  "action": "upsert",
  "index_in_fts": true,
  "message": {
    "message_id": 1768919500000,
    "kind": "user",
    "content_text": "[图片]",
    "has_attachments": 1
  },
  "attachments": [
    {
      "ordinal": 0,
      "kind": "image",
      "remote_ref_json": "{\"authMode\":\"skypetoken\",\"objectId\":\"0-eus-d1-abc123\",\"url\":\"https://us-api.asm.skype.com/v1/objects/0-eus-d1-abc123/views/imgpsh_fullsize_anim\"}",
      "cache_state": "remote"
    }
  ]
}
```
**Input (2b — text + emoji `alt`):**
```json
{
  "id": "1768919510000",
  "version": "1768919510000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:31:50.000Z",
  "content": "<p>Looks good <img src=\"https://statics.teams.cdn.office.net/evergreen-assets/emoticons/like.png\" itemtype=\"http://schema.skype.com/Emoji\" alt=\"👍\"></p>",
  "properties": {}
}
```
**Expected Output (2b):** `content_text = "Looks good 👍"`, `has_attachments = 0`, `attachments = []`.

#### Fixture 3: SharePoint `properties.files`
**Input:**
```json
{
  "id": "1768919600000",
  "version": "1768919600000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:33:20.000Z",
  "content": "<p></p>",
  "properties": {
    "files": "[{\"@type\":\"http://schema.skype.com/File\",\"id\":\"guid-file-1\",\"fileName\":\"../../Q4 Budget.xlsx\",\"fileType\":\"xlsx\",\"objectUrl\":\"https://contoso.sharepoint.com/sites/eng/Shared%20Documents/Q4%20Budget.xlsx\",\"sharepointIds\":{\"siteUrl\":\"https://contoso.sharepoint.com/sites/eng\",\"listItemUniqueId\":\"guid-file-1\"}}]"
  }
}
```
**Expected Output:**
```json
{
  "action": "upsert",
  "index_in_fts": true,
  "message": {
    "message_id": 1768919600000,
    "kind": "user",
    "content_text": "[文件: .._.._Q4 Budget.xlsx]",
    "has_attachments": 1
  },
  "attachments": [
    {
      "ordinal": 0,
      "kind": "file",
      "name": ".._.._Q4 Budget.xlsx",
      "mime": "xlsx",
      "cache_state": "remote"
    }
  ]
}
```
*(Note: `name` MUST be passed through `AttachmentStore.sanitize_filename` — exact sanitized value matches `AttachmentStore.sanitize_filename("../../Q4 Budget.xlsx")` -> `".._.._Q4 Budget.xlsx"`.)*

#### Fixture 4: Quoted Blockquote Extraction & Removal from `content_text`
**Input:**
```json
{
  "id": "1768919700000",
  "version": "1768919700000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:35:00.000Z",
  "content": "<blockquote itemtype=\"http://schema.skype.com/Reply\" itemscope itemid=\"1768919400000\"><strong itemprop=\"mri\" itemid=\"8:orgid:11111111-1111-1111-1111-111111111111\">Bob</strong><span itemprop=\"time\" itemid=\"1768919400000\">14:30</span><p itemprop=\"preview\">Can you ship the hotfix today?</p></blockquote><p>Yes, deploying at 5pm.</p>",
  "properties": {}
}
```
**Expected Output:**
```json
{
  "action": "upsert",
  "index_in_fts": true,
  "message": {
    "message_id": 1768919700000,
    "kind": "user",
    "content_text": "Yes, deploying at 5pm.",
    "quoted_message_id": 1768919400000,
    "quoted_preview": "Bob 14:30 Can you ship the hotfix today?"
  }
}
```

#### Fixture 5: System / Call Messages (`kind IN ('system','call')`, Non-FTS)
**Input (5a — `Event/Call`):**
```json
{
  "id": "1768919800000",
  "version": "1768919800000",
  "conversationid": "19:meeting_abc@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "messagetype": "Event/Call",
  "originalarrivaltime": "2026-01-20T14:36:40.000Z",
  "content": "<partlist type=\"ended\" callId=\"call-1\"><part><duration>1800</duration></part></partlist>",
  "properties": {}
}
```
**Expected Output (5a):**
```json
{
  "action": "upsert",
  "index_in_fts": false,
  "message": {
    "message_id": 1768919800000,
    "kind": "call",
    "message_type": "Event/Call",
    "content_text": "通话已结束 (30分钟)"
  }
}
```
*(Zero rows written to `teams_message_fts`, `teams_message_fts_trigram`, or `teams_message_fts_cjk2`.)*

**Input (5b — `ThreadActivity/AddMember`):**
```json
{
  "id": "1768919810000",
  "version": "1768919810000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "messagetype": "ThreadActivity/AddMember",
  "originalarrivaltime": "2026-01-20T14:36:50.000Z",
  "content": "<addmember><initiator>8:orgid:22222222-2222-2222-2222-222222222222</initiator><target>8:orgid:33333333-3333-3333-3333-333333333333</target></addmember>",
  "properties": {}
}
```
**Expected Output (5b):** `kind = "system"`, `index_in_fts = false`, zero rows in all 3 FTS5 tables.

#### Fixture 6: Version Upsert & Out-of-Order Ignore
Given existing row in `teams_message`: `(message_id = 1768919900000, version = 1768919920000, content_text = "Revised draft v2", edited_at_ms = 1768919920000)`.
- **Input (6a — stale out-of-order `version = 1768919900000`):**
```json
{
  "id": "1768919900000",
  "version": "1768919900000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:38:20.000Z",
  "content": "<p>Initial draft v1</p>",
  "properties": {}
}
```
**Expected Output (6a):** `action = "ignored_stale_version"` — DB row remains `"Revised draft v2"` (`version = 1768919920000`).
- **Input (6b — newer `version = 1768919950000`):**
```json
{
  "id": "1768919900000",
  "version": "1768919950000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:38:20.000Z",
  "content": "<p>Final draft v3</p>",
  "properties": { "edittime": "1768919950000" }
}
```
**Expected Output (6b):** `action = "upsert"`, `version = 1768919950000`, `edited_at_ms = 1768919950000`, `content_text = "Final draft v3"`, all 3 FTS5 tables updated.

#### Fixture 7: `deletetime` Tombstone Cleanup (Owner Decision D4)
Given existing row `(id = 42, message_id = 1768920000000, version = 1768920000000)` with a row in `teams_message_raw`, a cached image `/cache/img1.png` (`cache_state = 'cached'`), and entries in all 3 FTS5 tables.
**Input:**
```json
{
  "id": "1768920000000",
  "version": "1768920060000",
  "conversationid": "19:group123@thread.v2",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:40:00.000Z",
  "content": "",
  "properties": { "deletetime": "1768920060000" }
}
```
**Expected Output:**
```json
{
  "action": "tombstone",
  "index_in_fts": false,
  "message": {
    "message_id": 1768920000000,
    "version": 1768920060000,
    "deleted_at_ms": 1768920060000,
    "content_text": "",
    "subject": null,
    "quoted_preview": null,
    "mentions_me": 0,
    "has_attachments": 0,
    "reactions_json": null
  },
  "side_effects": {
    "delete_raw_row": true,
    "delete_mentions": true,
    "unlink_cached_media": ["/cache/img1.png"],
    "mark_attachments_gone": true,
    "purge_fts_tables": ["teams_message_fts", "teams_message_fts_trigram", "teams_message_fts_cjk2"]
  }
}
```

#### Fixture 8: URL-Form Percent-Encoded Uppercase MRI Normalization & `is_from_me` Recomputation
**Input:**
```json
{
  "id": "1768920100000",
  "version": "1768920100000",
  "conversationid": "19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces",
  "from": "https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3A11111111-1111-1111-1111-111111111111?client=web",
  "imdisplayname": "Bob",
  "messagetype": "Text",
  "originalarrivaltime": "2026-01-20T14:41:40.000Z",
  "clientmessageid": "1768920100000123456",
  "isFromMe": false,
  "content": "Sent from my phone",
  "properties": {}
}
```
*(Notice upstream `isFromMe: false` is wrong/untrusted and `from` is a percent-encoded URL with query string.)*
**Expected Output:**
```json
{
  "action": "upsert",
  "index_in_fts": true,
  "message": {
    "message_id": 1768920100000,
    "sender_mri": "8:orgid:11111111-1111-1111-1111-111111111111",
    "is_from_me": 1,
    "client_message_id": "1768920100000123456",
    "content_text": "Sent from my phone"
  }
}
```

#### Fixture 9: Channel Threaded Reply (`rootMessageId`)
**Input:**
```json
{
  "id": "1768920200000",
  "version": "1768920200000",
  "conversationid": "19:chan999@thread.tacv2;messageid=1768919000000",
  "rootMessageId": "1768919000000",
  "from": "8:orgid:22222222-2222-2222-2222-222222222222",
  "imdisplayname": "Alice Chen",
  "messagetype": "RichText/Html",
  "originalarrivaltime": "2026-01-20T14:43:20.000Z",
  "content": "<p>Confirmed in staging.</p>",
  "properties": {}
}
```
**Expected Output:**
```json
{
  "action": "upsert",
  "index_in_fts": true,
  "message": {
    "conversation_id": "19:chan999@thread.tacv2",
    "message_id": 1768920200000,
    "thread_root_id": 1768919000000,
    "kind": "user",
    "content_text": "Confirmed in staging."
  }
}
```
*(Note: `;messageid=...` suffix is stripped from canonical `conversation_id` and `rootMessageId` populates `thread_root_id`.)*

#### Fixture 10: `48:notifications` Activity Pointer Resolution (`[M0 Verified — S2]`)
**Input:**
```json
{
  "id": "1768920300000",
  "version": "1768920300000",
  "conversationid": "48:notifications",
  "clumpId": "nr:system:clump:Reactions",
  "messagetype": "Text",
  "originalarrivaltime": "2026-01-20T14:45:00.000Z",
  "content": "",
  "properties": {
    "activity": {
      "activityType": "mentionInChat",
      "activitySubtype": "mention",
      "sourceThreadId": "19:chan999@thread.tacv2",
      "sourceMessageId": "1768920200000",
      "sourceReplyChainId": "1768919000000",
      "sourceUserId": "8:orgid:22222222-2222-2222-2222-222222222222",
      "messagePreview": "Confirmed in staging."
    }
  }
}
```
**Expected Output:**
```json
{
  "action": "activity_pointer",
  "index_in_fts": false,
  "pointer": {
    "activity_type": "mentionInChat",
    "source_conversation_id": "19:chan999@thread.tacv2",
    "source_message_id": 1768920200000,
    "source_reply_chain_id": 1768919000000,
    "source_user_mri": "8:orgid:22222222-2222-2222-2222-222222222222"
  }
}
```
*(Note: `clumpId` `"nr:system:clump:Reactions"` is explicitly ignored; pointer resolves strictly from `properties.activity.sourceThreadId`.)*

---

## Contract 4: `UPSTREAM.md` Patch Mapping Table (`msteams-mcp@0.33.2`)

Maps all 79 non-test runtime modules in `msteams-mcp@0.33.2` (`dist/`) to MailAgent's forked Node Teams Bridge (`bridge/`), categorized as `KEEP` (track upstream closely), `KEEP+PATCH` (surgical P0/P1 edits), `REWRITE` (replaced by bridge architecture), or `DELETE` (dropped completely).

### 4.1 Summary by P0 / P1 Operation

| Ref | Requirement | Upstream Target(s) | Action |
|---|---|---|---|
| **P0 #1** | Injectable `<userData>/teams/` dir, `safeStorage` master key, atomic tmp+fsync+rename `0600`, in-memory cache | `auth/session-store.js`, `auth/crypto.js`, `auth/token-refresh-http.js` | `REWRITE` (`session-store`, `crypto`), `KEEP+PATCH` (`token-refresh-http`) |
| **P0 #2** | `403 -> FORBIDDEN` (no auth refresh); `401` refresh once; `invalid_grant` -> `REAUTH_REQUIRED`; add `THROTTLED`/`CIRCUIT_OPEN` | `types/errors.js`, `server.js` | `REWRITE` (`errors.js`), `DELETE` (`server.js`) |
| **P0 #3** | No retry on `POST`/`PUT`/`DELETE`; `Retry-After` enforcement; 3-priority queue + token bucket + circuit breaker | `utils/http.js` | `REWRITE` |
| **P0 #4** | Fixed credential host allowlist on all credentialed requests & media/transcript fallback | `api/transcript-api.js`, `utils/http.js` | `KEEP+PATCH` (`transcript-api.js`) + `REWRITE` (`http.js`) |
| **P0 #5** | URL-form MRI normalization & case-insensitive comparison | `api/chatsvc-messaging.js`, `api/chatsvc-activity.js`, `utils/parsers-virtual.js` | `KEEP+PATCH` (`chatsvc-messaging`, `chatsvc-activity`); `DELETE` (`parsers-virtual`) |
| **P0 #6** | Raw payload passthrough (keep `content`, `properties`, `messagetype`, `version`, `clientmessageid`, deleted tombstones, system/call msgs) | `api/chatsvc-messaging.js`, `api/chatsvc-conversations.js`, `api/chatsvc-activity.js` | `KEEP+PATCH` |
| **P0 #7** | 20h proactive refresh timer; Graph `invalid_grant` -> core refresh -> retry once | `auth/token-refresh.js`, `utils/auth-guards.js` | `KEEP+PATCH` |
| **P0 #8** | Caller-supplied `clientmessageid` on send; remove outer auth-retry tool re-invocation | `api/chatsvc-messaging.js`, `server.js` | `KEEP+PATCH` (`chatsvc-messaging`), `DELETE` (`server.js`) |
| **P0 #9** | Preserve `cleanGlobalObjectId` (primary join key per S4), `iCalUid`, `eventType`, series master ID; drop `isCancelled eq false` filter | `api/calendar-api.js` | `KEEP+PATCH` |
| **P0 #10** | Strip MCP server, CLI, SEP-3415 events, tools, EDU assignments, research, broken `auth/index.js` | `server.js`, `cli.js`, `cli/*`, `events/*`, `tools/*`, `api/assignments-api.js`, `research/*`, `test/*`, `auth/index.js` | `DELETE` |
| **P1 #17** | Quoted reply (`<blockquote itemtype=".../Reply">`) outbound HTML builder | `api/chatsvc-messaging.js`, `utils/parsers-markdown.js` | `KEEP+PATCH` (M2) |
| **P1 #18** | Dedicated `<DATA_ROOT>/teams_staging/` upload root; `realpath` check | `api/chat-attachments.js`, `api/graph-upload-api.js`, `utils/local-files.js` | `KEEP` / `KEEP+PATCH` (M5) |

### 4.2 Complete File-by-File Mapping (`msteams-mcp@0.33.2` — All 79 Runtime Modules)

| Upstream File (`dist/...`) | Disposition | P0/P1 Ref | Rationale & Required Changes |
|---|---|---|---|
| `auth/msal-cache-crypto.js` | `KEEP` | — | Pure HKDF+AES-GCM MSAL v4 decryptor; zero changes needed. |
| `auth/token-extractor.js` | `KEEP+PATCH` | P0 #1 | Keep MSAL/JWT/DISCOVER-REGION-GTM parsing; swap disk reads to `MemorySessionCache`. |
| `auth/token-refresh-http.js` | `KEEP+PATCH` | P0 #1, #7 | Keep OAuth2 & authsvc endpoints/scopes; record `refreshTokenIssuedAtMs`; use atomic `session-store` & `http`. |
| `auth/token-refresh.js` | `KEEP+PATCH` | P0 #7 | Add 20h proactive scheduler; replace Playwright call with `TeamsAuthBrowser.silentRefresh()`. |
| `auth/session-store.js` | `REWRITE` | P0 #1 | Injectable `<userData>/teams/`, in-memory cache, atomic tmp+fsync+rename `0600`, remove `~/.teams-mcp-server/`. |
| `auth/crypto.js` | `REWRITE` | P0 #1 | Replace hostname+scrypt key with `safeStorage`-wrapped 32-byte key received via `postMessage`. |
| `auth/index.js` | `DELETE` | P0 #10 | Broken barrel file exporting missing `isEncrypted` symbol. |
| `browser/auth.js` | `REWRITE` | D1 | Replaced by `TeamsAuthBrowser` Scheme A (`persist:teams-auth`), keeping login-completion detection rules. |
| `browser/context.js` | `REWRITE` | D1 | Replaced by `TeamsAuthBrowser` Scheme B (`playwright-core` fallback) with isolated `<userData>/teams/browser-profile/`. |
| `api/chatsvc-api.js` | `KEEP` | — | Re-export barrel. |
| `api/chatsvc-common.js` | `KEEP` | — | Concurrency & date helpers. |
| `api/chatsvc-messaging.js` | `KEEP+PATCH` | P0 #5, #6, #8, P1 #17 | Add raw passthrough reader (no `stripHtml`, keep tombstones/system/properties/version/`skypeeditedid`); rewrite `syncState` host to `teamsBaseUrl` & enforce `\|supportsMessageProperties` (S2); caller-supplied `clientMessageId`; normalize `from` MRI; add quoted reply builder (M2). |
| `api/chatsvc-conversations.js` | `KEEP+PATCH` | P0 #6 | Return raw conversation objects + `_metadata.backwardLink` alongside summary fields. |
| `api/chatsvc-new-messages.js` | `DELETE` | — | Replaced by Python `TeamsSyncWorker` + per-conversation `syncState` engine (S2). |
| `api/chatsvc-activity.js` | `KEEP+PATCH` | P0 #5, #6 | Return raw `48:notifications` items including `properties.activity` (NOT `clumpId`, per S2) & normalized `from`. |
| `api/chatsvc-readstatus.js` | `KEEP+PATCH` | D3 | Keep `getConsumptionHorizon` & `markAsRead` (called only on explicit action or opt-in setting). |
| `api/chatsvc-reactions.js` | `KEEP` | — | Keep `PUT .../emotions` reaction endpoints if needed later. |
| `api/chatsvc-virtual.js` | `DELETE` | — | Virtual folder MCP helpers replaced by direct raw fetches. |
| `api/calendar-api.js` | `KEEP+PATCH` | P0 #9 | Return `cleanGlobalObjectId` (primary GOID join key per S4), `iCalUid`, `eventType`, `isCancelled`, `skypeTeamsData`; remove `isCancelled eq false` filter. |
| `api/transcript-api.js` | `KEEP+PATCH` | P0 #4 | Return raw `TranscriptJson` entries preserving `.fffffff` 7-digit fractional offsets (S4); route AMS fallback through allowlisted `http`. |
| `api/substrate-api.js` | `KEEP+PATCH` | — | Keep v2 search & suggestions for explicit server-search fallback; drop MCP formatting. |
| `api/csa-api.js` | `KEEP` | — | Keep `conversationFolders` (favorites) and `teamsList` v3 endpoints. |
| `api/profile-api.js` | `KEEP` | — | Keep MT `fetchShortProfile` batch resolver (with normalized MRI keys). |
| `api/tags-api.js` | `KEEP` | — | Keep team tags lookup for `@tag` mention autocomplete. |
| `api/sections-api.js` | `DELETE` | — | Superseded by `csa-api.js` + local DB filtering. |
| `api/files-api.js` | `KEEP` | — | SharePoint/OneDrive metadata helpers. |
| `api/graph-files-api.js` | `KEEP` | — | Graph file download helpers (routed via allowlisted `http`). |
| `api/graph-upload-api.js` | `KEEP` | P1 #18 | OneDrive upload session & `invite` sharing (M5). |
| `api/chat-attachments.js` | `KEEP+PATCH` | P1 #18 | Enforce dedicated `<DATA_ROOT>/teams_staging/` root only (M5). |
| `api/graph-mail-api.js` | `DELETE` | — | Out of scope (DavMail handles mail; token layer stays resource-generic). |
| `api/assignments-api.js` | `DELETE` | P0 #10 | EDU Assignments out of scope. |
| `api/index.js` | `KEEP+PATCH` | P0 #10 | Remove deleted modules (`assignments`, `graph-mail`, `sections`). |
| `utils/api-config.js` | `KEEP+PATCH` | — | Keep endpoint builders & headers; inject sanitized browser `User-Agent`. |
| `utils/auth-guards.js` | `KEEP+PATCH` | P0 #7 | Keep `onDemandTokenGuard`; preserve per-service `DISCOVER-REGION-GTM` region split (`chatServiceAfd`/`csa` vs `middleTier`, per S1); add core-refresh-before-retry on Graph `invalid_grant`. |
| `utils/http.js` | `REWRITE` | P0 #3, #4 | Priority queue (`P0`/`P1`/`P2`), global token bucket (`0.5 req/s`, burst `5`, concurrency `2` per S5), circuit breaker, **zero `POST`/`PUT` auto-retry** (S3), `Retry-After`, fixed credential host allowlist (S1/S4). |
| `utils/local-files.js` | `KEEP+PATCH` | P1 #18 | Require explicit `TEAMS_UPLOAD_ROOTS` (`<DATA_ROOT>/teams_staging/`); fail closed if unset. |
| `utils/logger.js` | `REWRITE` | — | Structured JSON/line logger with automatic secret redaction (`skypetoken`, `Bearer`, cookies). |
| `utils/numbers.js` | `KEEP` | — | Numeric helpers. |
| `utils/parsers-markdown.js` | `KEEP+PATCH` | P1 #17 | Keep GFM -> Teams HTML renderer; add quote `<blockquote>` wrapper for replies (M2). |
| `utils/parsers-html.js` | `KEEP` | — | Keep `sanitizeLinkUrl`, `escapeHtmlChars`, `decodeHtmlEntities` for outbound; never use `stripHtml` on read path. |
| `utils/parsers-identifiers.js` | `KEEP+PATCH` | P0 #5 | Keep `buildMessageLink` / `extractObjectId`; add `normalizeMri`. |
| `utils/parsers-people.js` | `KEEP` | — | Keep `decodeJwtPayload`, `parseJwtProfile`. |
| `utils/parsers-reactions.js` | `KEEP` | — | Keep `parseReactions` (reference for Python normalizer). |
| `utils/parsers-channels.js`, `parsers-search.js`, `parsers-virtual.js`, `parsers.js` | `DELETE` | P0 #6 | Lossy MCP text formatting removed from bridge (handled in Python normalizer). |
| `types/errors.js` | `REWRITE` | P0 #2 | `403 -> FORBIDDEN`, `429/503 -> THROTTLED`, `CIRCUIT_OPEN`, `REAUTH_REQUIRED`, `HOST_NOT_ALLOWED`, `SYNC_PAUSED`. |
| `types/result.js` | `KEEP` | — | Keep `ok`/`err` Result type. |
| `types/api-responses.js`, `types/teams.js` | `KEEP+PATCH` | P0 #6, #9 | Add raw message & extended calendar fields (`iCalUid`, `cleanGlobalObjectId`). |
| `types/server.js` | `DELETE` | P0 #10 | MCP server types deleted. |
| `constants.js` | `KEEP+PATCH` | — | Keep `TEAMS_HOSTS`, `MRI_*`, `STANDARD_EMOJIS`, `GRAPH_AUDIENCES`; drop MCP/wait/events constants. |
| `server.js`, `index.js` | `REWRITE` | P0 #10 | Replaced by Fastify/Node `http` loopback server on `127.0.0.1:18790` with `X-MailAgent-Local-Token`. |
| `cli.js`, `cli/help.js`, `cli/render.js`, `cli/resolve.js` | `DELETE` | P0 #10 | Standalone CLI dropped. |
| `events/config.js`, `cursor.js`, `event-types.js`, `register.js`, `service.js` | `DELETE` | P0 #10 | MCP SEP-3415 event polling dropped. |
| `tools/*` (all 11 files: `assignment-tools`, `auth-tools`, `file-tools`, `index`, `meeting-tools`, `message-tools`, `people-tools`, `registry`, `search-tools`, `section-tools`, `tag-tools`) | `DELETE` | P0 #10 | All 43 MCP tools dropped; MailAgent AI Gateway defines domain tools against `serve-api`. |
| `research/*` (3 files), `test/*` (2 files), `__fixtures__/api-responses.js` | `DELETE` (move fixtures to bridge unit tests) | P0 #10 | Research scripts dropped; `api-responses.js` adapted into Vitest contract suite. |

---

## Appendix A: M0 Empirical Reconciliation Summary `[M0 Verified]`

All 5 M0 spikes (`docs/plans/msteams-integration/m0-spike-results.md`) completed without blockers and are reconciled into this contract:
- **[S1 Verified] Auth Browser & Region Split:** Electron `persist:teams-auth` passed silent SSO (`teams.microsoft.com` -> `teams.cloud.microsoft`, zero `AADSTS53003` blocks), macOS `safeStorage` roundtrip passed, and all 4 OAuth2 HTTP refreshes + `authsvc` returned HTTP 200. Scheme A is primary; Scheme B remains fallback. `DISCOVER-REGION-GTM` carries per-service regions (`chatsvc`/`csa` = `amer`, `middleTier` = `apac`) — every client uses its service-specific URL.
- **[S2 Verified] Incremental `syncState` & `48:notifications`:** Per-conversation `syncState` emits both edited messages (`version` bumped to `edittime`, `properties.edittime`) and soft-deleted tombstones (`version` bumped to `deletetime`, `properties.deletetime`, `content=""`, `skypeeditedid`). Bridge MUST rewrite `_metadata.syncState` host to active `teamsBaseUrl` and enforce `view=msnp24Equivalent|supportsMessageProperties`. `48:notifications` pointer extraction MUST read `properties.activity.sourceThreadId` (never `clumpId`).
- **[S3 Verified] `clientmessageid` Non-Dedup:** `chatsvc` created 2 separate messages for 2 identical `POST`s with the same `clientmessageid`. Bridge enforces **zero automatic `POST`/`PUT` retries**; `unknown` reconciliation queries the conversation tail by `client_message_id` (`sent` if found, `failed` if absent).
- **[S4 Verified] Calendar GOID Join & `TranscriptJson` & Host Allowlist:** Teams `calendarView` returned `iCalUid=null` on 416/416 events; `LOWER(cleanGlobalObjectId) == LOWER(calendar_event.ical_uid)` matched 41/42 (97.6%) `cid`-matched pairs -> `teams_meeting_link.link_source` updated to `'teams_goid'`. `TranscriptJson` offsets use 7-digit `.fffffff` .NET ticks. Credential/media host allowlist locked to observed hosts (`*.ng.msg.teams.microsoft.com`, `*.asyncgw.teams.microsoft.com`, `*.asm.skype.com`, `*.sharepoint.com`, `*.sharepoint-df.com`, etc.; `statics.teams.cdn.office.net` & external links excluded).
- **[S5 Verified] 30-Min Traffic Budget:** Native Teams Web averaged `0.93 req/min` post-startup (`0.17/min` idle, `2.30/min` active switching, `14/min` 1-min peak). Bridge token bucket locked to `0.5 req/s` (`30/min`), `burst=5`, `maxConcurrency=2` (`1` reserved for `P0`), `P2` backfill `0.2 req/s` (`1 req / 5s`).
