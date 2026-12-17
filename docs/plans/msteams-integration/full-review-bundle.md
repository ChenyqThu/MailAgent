# Microsoft Teams Integration — Full Implementation & Review Bundle (M0–M6)

> **Status**: Post-P1 Stage A Verified & Installed (`/Applications/MailAgent.app` Developer ID Signed); Fable 5.2 Round-1 P1 Findings Resolved & Verified
> **Authority Baseline**: [architecture-review-v1.md](./architecture-review-v1.md) · [m0-spike-results.md](./m0-spike-results.md) · [m1-frozen-contracts.md](./m1-frozen-contracts.md) · [m6-ecosystem-linkage-plan.md](./m6-ecosystem-linkage-plan.md)
> **Commits Reviewed**: `150b5096` (M1 bridge & Electron supervisor) -> `5d278221` (M1–M5 Python engine) -> `883a3ae6` (API & OpenAPI) -> `df4314af` (AI Gateway) -> `6cc4d7af` (Renderer UI) + uncommitted M6 working-tree changes.

---

## 1. Executive Architecture & Process Topology (M0–M6)

MailAgent integrates Microsoft Teams as an **opt-in first-class local-first data source** rather than an MCP stdio connector.

```mermaid
flowchart TB
  subgraph Electron["Electron Main Process"]
    TBM["TeamsBridgeManager<br/>(frontend/src/electron/main/teams_bridge_manager.ts)"]
    TAB["TeamsAuthBrowser<br/>(persist:teams-auth isolated Chromium)"]
    GW["AI Gateway<br/>(frontend/src/ai-gateway/)"]
  end
  Bridge["Node Teams Bridge<br/>(utilityProcess, 127.0.0.1:18790)<br/>Single credential holder & rate limiter"]
  subgraph Py["Python Backend"]
    Serve["serve: TeamsSyncWorker<br/>(incremental sync, 48h transcript pull, file auto-archiver, contact projection)"]
    Api["serve-api: /api/teams/* + TeamsOutboundWorker + /mcp (teams skill)"]
  end
  TeamsDB[("teams_store.db<br/>(sibling to sync_store.db)")]
  SyncDB[("sync_store.db<br/>(frozen DDL/DB_VERSION)")]
  LibDB[("library.db<br/>(transcripts + my-docs/teams-files/)")]
  UI["Renderer (/teams, /search, Cmd+K, /matters, /contacts, /calendar, /library, /reports)"]

  TBM -- "utilityProcess.fork + postMessage(masterKeyHex, localToken)" --> Bridge
  TAB <-- "IPC browser-auth-result" --> Bridge
  Serve -- "loopback HTTP + X-MailAgent-Local-Token" --> Bridge
  Api -- "loopback HTTP + X-MailAgent-Local-Token" --> Bridge
  Bridge -- "allowlisted HTTPS (redirect:manual on SharePoint CDN)" --> MS["Microsoft Teams / Graph / Substrate / AMS"]
  Serve --> TeamsDB
  Api --> TeamsDB
  Serve -. "?mode=ro / idempotent projections" .-> SyncDB
  Serve --> LibDB
  GW -- "domainClient -> /api/teams/*" --> Api
  UI -- "/api/teams/*" --> Api
```

### Cross-Cutting Hard Invariants
1. **Single Credential Holder**: Only the Node Teams Bridge (`frontend/src/teams-bridge/`) reads/writes `<userData>/teams/session-state.enc` and attaches Microsoft credentials (`Authorization`, `Authentication: skypetoken=...`, cookies) to outbound HTTPS requests. Python (`serve`, `serve-api`), renderer, AI Gateway, and `/mcp` never hold raw Teams tokens.
2. **Raw Payload Passthrough**: The bridge returns raw `chatsvc` JSON payloads without lossy `stripHtml`; Python's normalizer (`src/teams/normalizer.py`, `NORMALIZER_VERSION = 3`) produces structured columns and persists raw HTML/properties in `teams_message_raw`.
3. **Sibling Database Isolation**: `teams_store.db` sits alongside `sync_store.db` (`<data>/teams_store.db` via `teams_db_for`), tracked by `teams_meta.schema_version = 1`. `sync_store.db` DDL and `DB_VERSION` are never modified for Teams.
4. **No Derived Foreign Keys in Fact Layer**: `teams_message` carries zero derived `episode_id` keys. Cross-DB `matter_resource` anchors (`provider='msteams'`) use immutable native IDs only (`conv:<cid>`, `thread:<cid>/<root_id>`, `msg:<cid>/<msg_id>`).
5. **Opt-in Gate & Zero-Network Guarantee (D2)**: When `teams.enabled` is `false` (or `AUTH_REQUIRED` / `syncPaused=true`), `TeamsBridgeManager` does not spawn the bridge, `useTeamsEnabled()` evaluates to `false`, `/teams` and cross-domain Teams UI tabs/cards are hidden, and zero outbound Microsoft network requests occur.
6. **Zero Token / Raw Microsoft URL / Raw MRI Leakage**: Renderer, `/search`, `/mcp`, and Report/Contact agents never expose `skypetoken`, `graphToken`, cookies, `*.sharepoint.com` / `*.asyncgw.teams.microsoft.com` / `*.asm.skype.com` URLs, or raw `8:orgid:` / `19:` strings as human display names.
7. **Prompt Injection Fencing**: Any Teams message content, attachment text, digest, or transcript exposed to AI Gateway (`teams.ts`), `/mcp` (`src/skills/builtin/teams.py`), Report Agent (`src/reports/`), or Contact Agents (`src/contacts/`) is wrapped in explicit untrusted delimiters (`<UNTRUSTED_TEAMS_MESSAGE ...>` / `fenceUntrusted`).

---

## 2. M0 Empirical Findings Summary (S1–S5)

| Probe | Outcome | Architectural Binding |
|---|---|---|
| **S1** | Electron `persist:teams-auth` passed silent SSO (`teams.microsoft.com` -> `teams.cloud.microsoft`, 0 `AADSTS53003` blocks, `amr=["pwd","mfa"]`, `deviceid` absent); macOS `safeStorage` roundtrip passed; `DISCOVER-REGION-GTM` splits regions (`chatServiceAfd`=`amer` vs `middleTier`=`apac`). | Scheme A (`persist:teams-auth`, isolated from `persist:mailagent-browser`) is primary; every API module reads its exact endpoint URL from `DISCOVER-REGION-GTM`. |
| **S2** | Per-conversation `syncState` emits both edits (`version` bumped to `edittime`) and soft-delete tombstones (`version` bumped to `deletetime`, `content=""`); `48:notifications` uses `properties.activity.sourceThreadId` (not `clumpId`). | Incremental sync uses per-conversation `syncState` with host rewritten to active `teamsBaseUrl` and `view=msnp24Equivalent\|supportsMessageProperties`. |
| **S3** | `chatsvc` does **not** deduplicate `POST` on `clientmessageid` (2 identical POSTs 2s apart created 2 messages). | Zero automatic `POST`/`PUT`/`PATCH`/`DELETE` retries; `unknown` outbound reconciliation checks conversation tail by `client_message_id` before allowing explicit user retry. |
| **S4** | `calendarView.iCalUid` was `null` on `416/416` events; `cleanGlobalObjectId` (lowercase hex) matched `calendar_event.ical_uid` (UPPERCASE hex) on `41/42` pairs (`97.6%`) via case-insensitive comparison. `TranscriptJson` offsets use 7-digit `.fffffff` .NET `TimeSpan`. | Meeting auto-link uses `LOWER(cleanGlobalObjectId) == LOWER(ical_uid)` (`link_source='teams_goid'`); Python parses 7-digit fractional ticks to ms; credential/media host allowlist locked to observed hosts. |
| **S5** | Native Teams Web 30m traffic: Startup `91/min`, Idle `0.17/min`, Active switch `2.30/min` (peak `14/min`), Steady mean `0.93/min`. | Global token bucket `0.5 req/s` (`burst=5`, `maxConcurrent=2` with `1` reserved for `P0_INTERACTIVE`), `P2_BACKFILL` `0.2 req/s`. |

---

## 3. M1–M5 Core Implementation Architecture

### 3.1 Electron Main Supervisor & Auth Browser (`frontend/src/electron/main/`)
- **`teams_bridge_manager.ts`** (`TeamsBridgeManager`): Forks `teams-bridge/index` via `utilityProcess.fork` on `127.0.0.1:18790`; performs stale listener sweep; wraps 32-byte AES-256-GCM master key via `safeStorage` into `<userData>/teams/master.key.enc` (`0o600`, failing closed if unavailable); sends `masterKeyHex` + `localApiToken` + sanitized `userAgent` via `utilityProcess.postMessage`; logs with `redactSecrets`; exponential crash backoff (`[2000, 5000, 10_000, 30_000]`, max 5 restarts, `60_000` slow retry).
- **`teams_auth_browser.ts`** (`ElectronPartitionAuthBrowser`): Isolated `session.fromPartition('persist:teams-auth')`, reuses `sanitizeBrowserUserAgent` / `shouldOpenAsAuthPopup` from `embedded_browser.ts`, never shares `persist:mailagent-browser`.

### 3.2 Node Teams Bridge (`frontend/src/teams-bridge/`)
- Forked from `msteams-mcp@0.33.2` per `frontend/src/teams-bridge/UPSTREAM.md` (MCP server, CLI, SEP-3415 events, 43 MCP tools, EDU assignments removed).
- Loopback HTTP (`127.0.0.1:18790`) requiring `Host` in `{127.0.0.1, localhost}` and `X-MailAgent-Local-Token` via `crypto.timingSafeEqual`.
- `session-state.enc` encrypted with AES-256-GCM (`aad='mailagent-teams-session-v2'`), atomic tmp+fsync+rename `0o600`, zero auto-access to `~/.teams-mcp-server/`.
- `OutboundScheduler` (`utils/http.ts`): `P0_INTERACTIVE`/`P1_DELTA`/`P2_BACKFILL` lanes, `0.5 req/s` bucket (`burst=5`, `maxConcurrent=2` with 1 P0 slot), `P2` `0.2 req/s`, circuit breaker (3 consecutive `429/503` -> 15m `OPEN`), zero `POST`/`PUT`/`PATCH`/`DELETE` auto-retries, `403 -> FORBIDDEN` without auth refresh, `assertAllowedCredentialHost` (`https:` only, no IP literals or userinfo, `redirect: 'manual'`), 20h proactive token refresh timer.

### 3.3 Python Storage, Normalizer, Sync & Outbound Security (`src/teams/`)
- **`db.py` & `constants.py`**: `teams_store.db` (WAL, `foreign_keys=ON`, `busy_timeout=30000`, `BEGIN IMMEDIATE`, `schema_version=1`), 18 tables + 3-way FTS5 (`teams_message_fts`, `teams_message_fts_trigram`, Python-maintained `teams_message_fts_cjk2`), excluding `system`/`call` and tombstoned messages.
- **`normalizer.py`** (`NORMALIZER_VERSION = 3`): URL-form MRI normalization, recomputed `is_from_me`, `deletetime`/`systemdelete` tombstones, `Event/Call` (`call`) & `ThreadActivity/*` (`system`), `<blockquote>` extraction, `@mentions`, SharePoint files, Adaptive Cards, AMS inline images, Emoji `alt`, `48:notifications` `properties.activity` pointer resolution, 7-digit `.fffffff` transcript offsets.
- **`outbound.py` & `send_guard.py`**: `teams_outbound` state machine (`draft -> proposed -> queued -> sending -> sent | unknown | failed | cancelled | discarded`), `teams-v1` canonicalizer matching TS `hashTeamsOutbound`, and 10 Structural Security Floors + `teams_send_ledger` one-shot atomic reservation.
- **`triggers.py`**: `TeamsTriggerEvaluator` hard-pins `context_mode='untrusted_trigger'`, permitting only local reads + `teams_reply_propose` and forbidding `teams_prepare_send` and attachments.

### 3.4 AI Gateway (`frontend/src/ai-gateway/`)
- `tools/policy.ts`: `teams_search`/`teams_thread_read`/`teams_digest_read` (`'read'`), `teams_reply_propose` (`'artifact'`), `teams_prepare_send` (`'outbound'`, `manual_chat`-ONLY, no `bypassMode` or `sendAutoFree`).
- `tools/teams.ts` & `python/clientTeams.ts`: calls `serve-api` `/api/teams/*` (`include_remote: false`, `fetch_older: false`), fences content with `fenceUntrusted`, tracks `readSources`, validates member mentions, enforces audience confirm (`>10` or external), signs `teams-v1` HMAC approval tokens.

---

## 4. M6 Ecosystem Linkage, External MCP & Tabbed Search Architecture

### 4.1 Bridge Graph File Download & Library Auto-Archiver (`bridge-library-worker`)
- **Bridge (`frontend/src/teams-bridge/api/graph-files-api.ts`, `server.ts`, `utils/http.ts`)**:
  - Added `POST /internal/v1/files/download` (`P2_BACKFILL` default, optional `P0_INTERACTIVE` override when triggered manually).
  - Resolves Graph Shares URI (`/v1.0/shares/u!<base64url>/driveItem`) or `/drives/{driveId}/items/{itemId}` using Graph token; handles 3xx redirects (`redirect: 'manual'`, max 2 hops) via `assertSafeDownloadRedirectUrl` (HTTPS only, no userinfo, rejects all IP literals and loopback/local hostnames) and **strips `Authorization`, `Authentication`, `Cookie`, and `skypetoken` headers** before fetching the pre-signed SharePoint CDN `@microsoft.graph.downloadUrl`.
  - Enforces `GRAPH_DOWNLOAD_MAX_BYTES` (`15 MB`) via `Content-Length` pre-check and streaming byte counter (aborting cleanly with HTTP 413).
- **Python Client & Archiver (`src/teams/bridge_client.py`, `src/teams/attachments_library.py`, `src/teams/transcripts.py`)**:
  - `TeamsBridgeClient.download_sharepoint_file(...)` calls `/internal/v1/files/download`.
  - `TeamsAttachmentLibraryService`:
    - `archive_pending_files(account_id, limit=5)` scans `teams_attachment` (`kind='file'`, `deleted_at_ms IS NULL`), skips already archived (`library_file.source_ref='msteams:attachment:<id>'`) and terminally skipped rows (`teams_sync_state` key `library.att_skip.<id>` on 403/404/unsupported/oversize), saves bytes into `my-docs/teams-files/{YYYY-MM}/` (`source='chat'`, `created_by='teams_sync'`) and triggers Library indexing.
    - `save_attachment_to_library(attachment_id, created_by='user')` supports on-demand archiving of files or AMS inline images (`kind='image'`).
    - `resolve_library_provenance(repo, source_ref)` resolves `msteams:attachment:<id>` / `msteams:transcript:<id>` to sanitized conversation title, chat type, `conversationId`, `messageId`, `transcriptId`.
  - `src/teams/transcripts.py`: sanitizes URLs/labels in rendered transcript markdown and matter proposals.
- **Library UI (`frontend/src/shared/components/library/TeamsProvenanceBar.tsx`, `FilePreview.tsx`, `library.json`)**:
  - Displays provenance bar on `msteams:attachment:*` and `msteams:transcript:*` files with direct navigation to `/teams` conversation/transcript.

### 4.2 External MCP Integration & Conditional Agent Prompts (`mcp-and-prompts-worker`)
- **Scopes (`src/security/api_keys.py`, `src/api/routers/mcp_service.py`)**:
  - Added `teams:read`, `teams:draft`, `teams:write` to `KNOWN_SCOPES` (exact-set equal to `ToolDef.auth_scopes` union).
  - `teams:read` in `READ_ONLY_SCOPES` / `HANDOFF_SCOPES`; `teams:draft` in `DRAFTER_SCOPES` / `WRITER_SCOPES` / `EXTRA_WRITE_SCOPES`; `teams:write` **only** in `WRITER_SCOPES`, `EXTRA_WRITE_SCOPES`, and `_HIGH_RISK_EXTRAS` (never in `readonly`/`handoff`/`drafter`).
- **Builtin Skill (`src/skills/builtin/teams.py`, `src/skills/docs/teams/SKILL.md`, `src/skills/context.py`, `src/skills/registry.py`)**:
  - Dynamic `SkillAvailability` computed via `is_teams_runtime_enabled()` (checks `teams_store.db::teams_sync_state['teams.enabled']` without creating `teams_store.db` when missing; raises `SkillError("E_DISABLED")` fail-closed).
  - 8 `mcp_exposed=True` tools:
    - Read (`teams:read`): `teams_conversations_list`, `teams_messages_read`, `teams_search`, `teams_attention_list`, `teams_digests_list`, `teams_meeting_transcript_get` — local `teams_store.db` only, `<UNTRUSTED_TEAMS_MESSAGE>` fencing, SharePoint/AMS/token URL stripping, raw MRI display-name sanitization.
    - Draft (`teams:draft`, `20/3600s`): `teams_draft_reply` — creates reversible `teams_outbound(status='proposed')`, forbids `@everyone`/`@team`/`@channel` and non-member mentions.
    - Write (`teams:write`, `10/3600s`, `side_effect='send'`): `teams_send_message` — requires `confirm: true` AND `audience_confirmed: true` when `member_count >= 20` or `has_external_members`, validates structural floors, reserves one-shot `teams_send_ledger` key, enqueues `teams_outbound(status='queued')` with `10s` `send_at_ms` undo window.
- **Conditional Prompts (`src/agents/agent_templates.py`, `src/contacts/profile.py`, `src/contacts/profile_prompts.py`, `src/contacts/governance.py`)**:
  - `meeting_prep`, `followup_tracker`, `meeting_scribe` include `"teams"` skill with explicit fallback instructions when `teams` tools are unavailable.
  - Contact profile & governance prompts inject `teams_context_text` / `_TEAMS_REFERENCE_DISCIPLINE` / `_GOVERNANCE_TEAMS_GUIDANCE` **only** when runtime Teams is enabled and history exists (byte-identical when disabled/empty, `[id:N]` citations restricted to email evidence).

### 4.3 Draggable Tabbed Global Search & `⌘K` Palette (`search-tabs-worker`)
- **`frontend/src/shared/state/search-tab.ts`**: `SearchCategoryId = 'email' | 'teams' | 'library' | 'matters' | 'contacts'`, default `['email', 'teams', 'library', 'matters', 'contacts']` with `email` #1 and default active; drag order persisted in `localStorage` (`mailagent.search.tabOrder.v1`).
- **`SearchCategoryTabs.tsx`**, **`TeamsHitRow.tsx`**, **`SearchTabPage.tsx`**, **`SearchResultGroups.tsx`**:
  - Horizontal `@dnd-kit/sortable` category pills (`PointerSensor` distance 6 + `KeyboardSensor`), gated by `useTeamsEnabled()` / `useMattersEnabled()` / `useContactsEnabled()`, live per-tab spinner (`search-tab-loading-<id>`) + `tabular-nums` hit count, parallel provider queries, active-tab-only panel rendering & keyboard navigation (`↑`/`↓`/`Enter`).
  - Zero Teams API requests when `useTeamsEnabled()` is `false`.
- **`CommandPalette.tsx` / `useCommandPaletteSearch.ts` / `paletteMatters.ts`**: Gated `teams` lane (`limit: 5`) rendering `TeamsHitRow` + `'在搜索页查看 Teams 结果'` action + `teams` scope visibility.

### 4.4 Sync Worker Linkage & Reports Integration (`sync-and-reports-worker`)
- **`src/teams/repository.py`, `src/teams/digest.py`, `src/teams/sync_worker.py`**:
  - `list_recent_transcript_candidates(account_id, since_ms, now_ms, limit=2)` pulls transcripts for `meeting` threads (`access_status='ok'`, ended via `Event/Call`, `RichText/Media_CallTranscript`, or `calendar_event.dtend_utc` within 48h, zero existing `teams_transcript`, outside cooldown).
  - `TeamsDigestEngine.propose_matter_updates_for_digest` emits deduplicated Matter `Pending Update` proposals (`dedupe_key=msteams:digest_proposal:<matter_id>:<digest_id>`) for open matters linked via `matter_resource (provider='msteams', external_key='conv:<id>')`.
  - `TeamsSyncWorker.run_once()` orchestrates: 48h post-meeting transcript sync (`limit=2`) -> Library projection -> Matter proposal; pending file archiving (`limit=5`); throttled 6h/new-profile contact suggestions; and linked digest -> Matter proposals.
- **`src/reports/{data,assembler,prompts,agent_tools,summarizer,worker}.py` & `ReportsPage.tsx`**:
  - `is_teams_runtime_enabled` checks `teams_store.db::teams_sync_state['teams.enabled']` first (falling back to `app_config.teams_enabled` only if unset).
  - Enriches `TeamsReportContext` (`meetings_attended_count`, `transcripts_archived_count`, `recent_meetings`, clickable `conversation_id`/`trigger_message_id` metadata, sanitized labels).
  - Conditionally injects `## Teams 协作动态` (wrapped in `<UNTRUSTED_TEAMS_MESSAGE>`) and `search_teams_messages`/`get_teams_thread` tools ONLY when runtime Teams is enabled and non-empty.
  - `ReportsPage.tsx` navigates to `/teams` at the clicked `conversationId`/`focusMessageId`.

### 4.5 Cross-Domain Backend Routes, UI & i18n (`cross-domain-ui-worker`)
- **Backend & API (`src/teams/contacts_projection.py`, `src/teams/meetings.py`, `src/api/schemas/teams.py`, `src/api/routers/teams.py`, `frontend/src/shared/api/teams.ts`)**:
  - `GET /api/teams/contacts/{contact_id}/activity` (reads `sync_store.db?mode=ro` `contact_email` -> joins `teams_person_cache` + `teams_conversation_member` + `teams_message`).
  - `POST /api/teams/attachments/{attachment_id}/save-to-library` (lazy-imports `TeamsAttachmentLibraryService`).
  - `GET /api/teams/library-ref?sourceRef=...` (resolves Library provenance).
  - `GET /api/teams/conversations/{conversation_id}/meeting-context` (joins `teams_meeting_link` + `teams_transcript` + `sync_store.db?mode=ro` `calendar_event`).
  - `POST /api/teams/conversations/ensure-one-on-one` (resolves/creates 1:1 thread for Contact detail `Teams 私聊`).
- **UI & i18n**:
  - `TeamsConversationList.tsx`: surface aligned to `bg-ink-1/55 border-r border-ink-border`, search box `bg-ink-2 border-ink-border`.
  - `TeamsMessageMatterActions.tsx`, `TeamsMessageItem.tsx`, `TeamsAiSidebar.tsx`: `存入资料库`, `新建事项` (`MatterCreateDialog` + post-create `msg:<convId>/<msgId>` link), `关联到已有事项`.
  - `TeamsConversationView.tsx`: `teams-meeting-reverse-bar` for `chatType === 'meeting'` (`在日历中查看` -> `/admin/calendar?view=today`, `查看逐字稿` -> `TeamsTranscriptViewer`).
  - `MatterLinkResourceModal.tsx`: `useTeamsEnabled()`-gated 5th `teams` tab (`conv:` / `msg:` under `provider='msteams'`).
  - `ContactDetail.tsx`, `ContactActivityLists.tsx`: `useTeamsEnabled()`-gated `Teams 往来` list + `Teams 私聊` button.
  - Symmetric `zh-CN`/`en-US` locales (`teams.json`, `contacts.json`, `matters.json`, `settings.json` including `settings.mcp.scopes.teams_{read,draft,write}`).

---

## 5. Stage A Verification Results (Post-Round-3 Final Pass — 2026-12-17 UTC)

| Check | Command | Result |
|---|---|---|
| **Redline Hash** | `git status -s src/events/handlers.py src/mail tests/mail` + `git diff 7379880c~1 7379880c -- src/events/handlers.py src/mail tests/mail \| shasum -a 256` | Clean working diff; baseline SHA256 `593a983ae8d654f8abb8acad39de62d7d35800d7882f3bd30410fb5607f03111` (EXACT MATCH) |
| **`sync_store.db` DDL** | `git diff --stat src/repository/` + live DB `db_version` & `PRAGMA quick_check` | Untouched (`DB_VERSION = 78`, live `sync_store.db` `quick_check=ok`, `db_version='78'`, 19,131 emails) |
| **OpenAPI Parity** | `pnpm --dir frontend check:openapi` | **PASS** — 345 `SuccessEnvelope_*` models (9029 lines, `tsc` OK) |
| **Backend Pytest** | `./venv/bin/python -m pytest tests/teams tests/reports tests/skills tests/mcp tests/contacts tests/config tests/api/test_skill_manifest.py tests/api/test_mcp_service.py tests/api/test_chat.py tests/api/test_context_mode_consistency.py tests/api/test_phase5_mcp_server.py -q` | **1627 passed in 495.33s** (plus targeted re-runs after test-only fixture updates: `test_send_guard.py` 5/5 passed, `test_attachments_library.py` 5/5 passed) |
| **Backend Ruff** | `./venv/bin/ruff check src tests/teams tests/reports tests/skills/test_teams_skill.py tests/mcp/test_mailagent_mcp.py tests/contacts/test_teams_conditional_prompts.py` | **0 errors** (`All checks passed!`) |
| **Frontend Build/TC/Lint** | `pnpm --dir frontend typecheck && pnpm --dir frontend lint` + `pnpm --dir frontend build` | **0 errors** (`typecheck:node`, `typecheck:web`, `typecheck:tests`, `eslint`) |
| **Bridge & Electron Manager Vitest** | `(cd frontend && ./node_modules/.bin/vitest run --maxWorkers=2 --config src/teams-bridge/__tests__/vitest.config.ts)` | **9/9 files, 62/62 passed** |
| **Targeted Frontend Vitest** | 17 Teams/Search/AI-Gateway Vitest files under `--maxWorkers=2` | **15/17 initial pass (135 tests)** + fixed `tests/ai-gateway/tools/teams.test.ts` & `tests/components/SearchTabPage.test.tsx` (**2/2 files, 30/30 passed**); subsequent 2-line mock type adjustment in `tests/components/teams/teamsM6.test.tsx` verified by `typecheck:tests` in `pnpm --dir frontend build` |
| **Full Frontend Vitest (Earlier Pre-P1 Baseline)** | `(cd frontend && ./node_modules/.bin/vitest run)` | **993/997 files passed (12,492 passed, 1 skipped)**; 0 M6/Teams failures (4 pre-existing HEAD failures: `CommandPalette.test.tsx` `'群聊'`, `KeyboardHelpModal.test.tsx` `'⌘G'`, `tabRouteSync.test.ts` `'groups'`, `approval_edit_resend.test.tsx` `DraftComposeCard`) |
| **macOS Packaging (Post-Round-3)** | `build-python-venv.sh arm64` + `build:web` + `rebuild:electron` + `preflight:mac` + `build` + `electron-builder --dir --arm64` | **PASS** — `Developer ID Application: YUANQUAN CHEN (J5MQMJJ4TF)` (`27AB6625BB9103D4E2A5EB244BCB9D98F5B88C8B`) |
| **Codesign & `ditto` Install** | `codesign --verify --deep --strict --verbose=2 frontend/dist/mac-arm64/MailAgent.app` + `ditto ... /Applications/MailAgent.app` + pre/post-launch `codesign --verify --deep --strict /Applications/MailAgent.app` | **PASS** (`valid on disk`, `satisfies its Designated Requirement`, post-launch codesign valid) |
| **Live App & DB Health** | `./scripts/health-check.sh` + `/health` + unauth `/api/teams/status` & `/api/skills` + `lsof :18790` + Python `?mode=ro` DB checks | `MailAgent` (`40815`), `teams-bridge` (`40898`, `127.0.0.1:18790`), `serve` (`40942`), `serve-api` (`40943`, `127.0.0.1:8200`) all running; `/health` 200 OK; unauth `/api/teams/status` & `/api/skills` 401; `teams_store.db` `quick_check=ok`, `schema_version='2'`, `teams.enabled='true'`, `convs=199`, `msgs=6254`, `links=269`, `outbound=13` |

---

## 6. Stage B Dual Independent Blind Reviews

### 6.1 Fable 5.2 (`claude -p --model claude-fable-5-2 --permission-mode plan --tools "Read,Grep,Glob"`)
- **Round-1 Status**: Completed (**0 P0, 8 P1, 15 P2**).
- **Round-2 Status**: Automated re-invocation hit `claude` CLI 5-hour quota (`You've hit your 5-hour limit · resets 2:30am (America/Los_Angeles)`). All 8 P1 remediations were directly verified line-by-line against the modified source files plus automated unit/integration tests (`pytest` 1573/1573, bridge Vitest 49/49, targeted frontend Vitest 120/120).

#### Fable 5.2 P1 Findings & Resolution Table

| ID | Finding | Exact Location | Resolution & Direct Verification |
|---|---|---|---|
| **P1-1** | `fetchMediaBytes` checked global `assertAllowedCredentialHost` instead of binding `authMode` to host families (`skypetoken` could hit `*.sharepoint.com`), and `normalizer.py` matched URL substrings instead of parsed hostnames. | `frontend/src/teams-bridge/api/media-proxy.ts:13-86`, `src/teams/normalizer.py:226-289,312` | **Resolved & Verified**: `assertMediaHostForAuthMode` binds `skypetoken` strictly to `*.asyncgw.teams.microsoft.com` / `*.asm.skype.com`, `bearer_graph` to `graph.microsoft.com`, and `bearer_teams` to Teams exact/suffix hosts; `normalizer.py` uses `urllib.parse.urlparse` (`_is_allowed_ams_url`, `_is_allowed_teams_static_cdn_url`). Verified by bridge + `test_media_proxy.py` + `test_normalizer.py`. |
| **P1-2** | `unknown` outbound reconciliation checked only `limit=20` tail immediately after timeout with zero grace period and marked `failed`, risking duplicate sends on user retry. | `src/teams/outbound.py:1020-1150` | **Resolved & Verified**: `reconcile_unknown_once` checks local `teams_message.client_message_id` first, queries tail with `limit=50` + `start_time=created_at_ms-60_000`, and requires BOTH `now_ms - updated_at_ms >= 30_000` AND `>= 2` misses (`teams_sync_state`) before `unknown -> failed`. Verified by `test_outbound.py` + `test_api_outbound.py`. |
| **P1-3** | Floor #4 (`cross_conversation_warning`) dropped: `a2ui.ts` coerced boolean via `asStr()` -> `null`, `approve_teams_proposal` discarded evaluation, MCP lacked `read_sources`. | `frontend/src/shared/assistant/tools/a2ui.ts:768-810`, `TeamsSendApprovalCard.tsx`, `src/api/routers/teams.py:3135-3175`, `src/api/schemas/teams.py`, `src/skills/builtin/teams.py:724-756` | **Resolved & Verified**: `a2ui.ts` parses boolean/string `cross_conversation_warning` and evaluates `args.read_sources` pre-`run`; `TeamsProposalApproveData` returns `crossConversationWarning` + `readSources` + `warnings`; MCP accepts `read_sources` and enforces `cross_conversation_confirmed=true`. Verified by `test_teams_api_m6.py`, `test_teams_skill.py`, `teamsM3.test.tsx`. |
| **P1-4** | `fence_untrusted_teams_text` used case-sensitive `.replace("</UNTRUSTED_TEAMS_MESSAGE", ...)`. | `src/reports/agent_tools.py:131-147`, `src/reports/summarizer.py` | **Resolved & Verified**: Switched to `src/agents/fence.py::sanitize_untrusted` (case-insensitive `\u200b` neutralization) on message text and metadata. Verified by `tests/reports/test_teams_reports.py`. |
| **P1-5** | AI Gateway `teams_digest_read` passed `citations` unfenced; MCP `teams_digests_list` only fenced `quote`. | `frontend/src/ai-gateway/tools/teams.ts:329-362`, `src/skills/builtin/teams.py:583-631` | **Resolved & Verified**: Both whitelist metadata (`message_id`, `sender_name`, `sent_at_ms`), strip sensitive URLs, and wrap quote/text snippets in `fenceUntrusted` / `_fence_teams_message`. Verified by `tests/ai-gateway/tools/teams.test.ts` & `test_teams_skill.py`. |
| **P1-6** | `ai_policy='disabled'` only enforced in `triggers.py`, `attention.py`, `digest.py`; bypassed in MCP, AI Gateway, Contacts profile, and Reports. | `src/skills/builtin/teams.py:202-225,334,554`, `frontend/src/ai-gateway/tools/teams.ts:171-210,253,301`, `src/contacts/profile.py:206`, `src/reports/data.py:939,991,1008`, `src/reports/agent_tools.py:281,296,331` | **Resolved & Verified**: Excluded `ai_policy='disabled'` across MCP reads/search/attention/digests, AI Gateway tools (`E_FORBIDDEN`), Contacts profile context, and all 5 Report data/tool paths. |
| **P1-7** | Message tombstones/retention pruning left `msteams:attachment:<id>` copies & FTS5/vector rows in `library.db`; auto-archiver ignored `sync_policy_effective`, `ai_policy`, and external members. | `src/teams/attachments_library.py:375-384`, `src/teams/repository.py:429,1173,1320,1673,2458,2570` | **Resolved & Verified**: `archive_pending_files` restricts auto-archiving to `sync_policy_effective='full' AND ai_policy='enabled' AND has_external_members=0`; `TeamsRepository._purge_library_attachments` removes archived `library_file`/`library_text`/`library_chunk`/disk files on tombstone, delete, `mark_attachment_gone`, `purge_virtual_streams`, and `prune_retention`. Verified by `test_attachments_library.py` & `test_sync_worker.py`. |
| **P1-8** | `send_guard.py:306,535` comments claimed Floors `#1, #3-#10`, while Floor #3 is UI card display (`TeamsSendApprovalCard.tsx`), and Floor #1 needed stricter `proposed` state & `origin` checks. | `src/teams/send_guard.py:306-310,355-390` | **Resolved & Verified**: Updated docstrings accurately (Floor #2 in `verify_teams_send_approval`, Floor #3 in UI card, Floors #1/#4–#10 in `validate_security_floors`) and hardened Floor #1 (`status=='proposed'`, `origin` immutability, canonical `conversation_id`, `read_sources_json` inheritance). Verified by `test_send_guard.py`. |

#### Fable 5.2 Round-1 P2 Findings Summary (15 deferred non-blocking items)
1. Remote search ignores `conversationId`/`limit` in `bridge/server.ts:387-392` vs `bridge_client.py:339-345`.
2. TS `teams_prepare_send` hashes raw `input.conversation_id` while Python hashes canonical ID (`tools/teams.ts` vs `routers/teams.py`).
3. Redirect/upstream error bodies may leak into `error_message` (`http.ts:722-727,737`, `outbound.py:899-903,1001-1006`).
4. Response body read lacks post-headers inactivity timeout & media proxy lacks byte cap (`http.ts:718,743-745`, `graph-files-api.ts:368,396`).
5. `graph-files-api.ts:129-179` redirect allowlist accepts arbitrary public HTTPS hosts instead of `isSharePointUrl` (`:11-31`).
6. Fixed port `18790` local listener spoofing risk (`bridge_client.py:134-146`, `teams_bridge_manager.ts:149-178`).
7. Upload root uses `compose_staging` instead of `TEAMS_STAGING_DIRNAME` (`teams_bridge_manager.ts:282-285`, `constants.py:16`).
8. Rate floor counts `created_at_ms` rather than `approved_at_ms`, and check+reserve are in separate transactions (`send_guard.py:414-463,554`).
9. Queued outbound rows stay queued indefinitely when Teams is disabled (`outbound.py:589-621,1118-1121`).
10. `tag` mentions bypass member validation & audience threshold (`send_guard.py:389-394`, `skills/builtin/teams.py:27`).
11. Audience threshold mismatch: MCP precheck uses `>= 20` (`skills/builtin/teams.py:702`) vs `send_guard.py:29` `LARGE_AUDIENCE_THRESHOLD = 10`.
12. Conversation titles, sender names, and attachment filenames are passed outside untrusted fences (`skills/builtin/teams.py:205,216,288,346`, `tools/teams.ts:60,135,188`).
13. `TeamsTriggerEvaluator` (`src/teams/triggers.py:21-26`) has no callers and lists mismatched tool names.
14. `people_resolver.py:158-235` and `contacts_projection.py:163,315` open `sync_store.db` read-write to create/enrich contacts rather than pure `?mode=ro`.
15. `src/agents/agent_templates.py:11-12,70-71,93-94` contains static conditional Teams text even when Teams is disabled.

### 6.2 GPT 6.3 Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort="xhigh" -s read-only`)
- **Round-1 Status**: Blocked by upstream `crs` `429 Too Many Requests` / `500 Internal server error`.
- **Round-2 Status**: Completed (**1 P0, 4 Round-2 P1, 15 P1** reported in `/tmp/msteams-review-gpt-6.3-astra-r2.md` before cleanup).
- **Round-3 Status**: Completed (**0 P0**; 6 of 20 findings `CLOSED`: `P0-01`, `P1-R2-01`, `P1-03`, `P1-08`, `P1-09`, `P1-10`; 14 P1 remained `OPEN` + 3 new regressions `P1-R3-01..03`).
- **Round-3 Remediation & Self-Verification**: All **23 findings** (`P0-01`, `P1-R2-01..04`, `P1-01..15`, `P1-R3-01..03`) are fixed and verified by automated unit/integration tests and static typecheck/lint gates. Round-4 re-run skipped per user request (`不需要再做 round-4了。`).

#### GPT 6.3 Astra 23-Finding Resolution Matrix

| ID | Round-3 Status | Final Fix & Automated Verification |
|---|---|---|
| **P0-01** | CLOSED (R3) | Removed owner-token fallback (`src/teams/bridge_client.py:57-70`), gated dev token to `MAILAGENT_API_DEV=true`, fail-closed `PORT_IN_USE` + `startupNonce`/`instanceNonce` verification (`teams_bridge_manager.ts`). |
| **P1-R2-01** | CLOSED (R3) | Column migration (`source_version`, `remote_key`, `promoted_from_id`) runs before index creation (`src/teams/db.py:551-565`, `tests/teams/test_db.py`). |
| **P1-R2-02** | Fixed & Verified | `TeamsAttachmentLibraryService` revalidates runtime enabled, active primary `account_id`, `ai_policy == 'enabled'`, live deletion/tombstone state pre-download, post-download, and post-save (`src/teams/attachments_library.py`). |
| **P1-R2-03** | Fixed & Verified | `TeamsAttachmentReadBody.localOnly` defaults to `True` (`src/api/schemas/teams.py:270`); Gateway enforces `localOnly = opts?.contextMode !== 'manual_chat'` (`frontend/src/ai-gateway/tools/teams.ts:341`), excluding `teams_attachment_read` in `untrusted_trigger`. |
| **P1-R2-04** | Fixed & Verified | `teams_search` requires `targetConv?.aiPolicy === 'enabled'` and `conv?.aiPolicy === 'enabled'` fail-closed when missing or errored (`frontend/src/ai-gateway/tools/teams.ts:352-397`). |
| **P1-01** | Fixed & Verified | `backfill_member_names_from_cache` requires `COUNT(members) >= member_count` (`src/teams/repository.py`), `upsert_conversation` persists `roster_verified_at_ms`, and `ROSTER_MAX_AGE_MS = 24h` enforced via `is_effective_roster_known` across `send_guard.py`, `routers/teams.py`, and `skills/builtin/teams.py`. |
| **P1-02** | Fixed & Verified | Enforced inline `@[Display](target)` display-name equality in Python (`send_guard.py`), AI Gateway (`tools/teams.ts`), and Bridge `validateStrictMentions`; removed trailing unconsumed structured-mention append and routed `editMessage` through `injectExplicitMentionsIntoMarkdown` + `validateStrictMentions` (`chatsvc-messaging.ts`). |
| **P1-03** | CLOSED (R3) | Atomic validation, proposal claim, hourly quota check/insert, ledger reservation, and enqueue in one `BEGIN IMMEDIATE` transaction (`src/teams/send_guard.py:807-1072`). |
| **P1-04** | Fixed & Verified | Added atomic `rate_limit.reserve` / `reserve_write_rpm` + rollback on exception (`src/skills/rate_limit.py`, `src/skills/invoke.py`) and post-commit `send_at_ms` undo-window refresh (`send_guard.py`, `outbound.py`). |
| **P1-05** | Fixed & Verified | Required `approvalContextHash` for agent sends (`src/teams/send_guard.py`) and passed `require_cross_conversation_confirm=(body.origin == "agent")` on `/api/teams/send-approved` (`src/api/routers/teams.py`). |
| **P1-06** | Fixed & Verified | `validate_security_floors` validates mention target membership against `teams_conversation_member` for all origins (`user` & `agent`, `src/teams/send_guard.py`). |
| **P1-07** | Fixed & Verified | `OutboundScheduler` rejects mutating (`POST`/`PUT`/`DELETE`) `P0_INTERACTIVE` tasks on `syncPaused`, runs `beforeDispatch` session re-check right before `fetch` (`http.ts`, `chatsvc-messaging.ts`, `graph-upload-api.ts`), and `POST /api/teams/settings` (`enabled=False`) sets `teams.sync_paused='true'`, cancels queued outbound rows (`repository.py::cancel_queued_outbound`), and surfaces live bridge errors (`routers/teams.py`). |
| **P1-08** | CLOSED (R3) | Logout error propagation, `clearProfile()` acknowledgement, and generation-bound auth (`teams_auth_browser.ts`, `teams-bridge/index.ts`). |
| **P1-09** | CLOSED (R3) | `localOnly=true` / `local_only=true` / `fetch_older=false` suppresses remote hydration (`clientTeams.ts`, `routers/teams.py`). |
| **P1-10** | CLOSED (R3) | Digest LLM gating re-checks runtime, pause, account, and `ai_policy` around model calls (`src/teams/digest.py`). |
| **P1-11** | Fixed & Verified | `sync_worker.run_once` checks `if not account_id` and disconnects cached accounts before pause/circuit/reauth early returns (`src/teams/sync_worker.py`); `TeamsBridgeManager.logout()` disconnects `teams_account` & cancels queued `teams_outbound` in `teams_store.db` via `better-sqlite3` (`teams_bridge_manager.ts`). |
| **P1-12** | Fixed & Verified | MCP `skills/builtin/teams.py` wraps `sender_name` (`!= 'Me'`), `trigger_sender_name`, `citations[].sender_name`, `attachments[].name`, `speaker_name`, and `speakers[]` inside `<UNTRUSTED_TEAMS_MESSAGE>` fences. |
| **P1-13** | Fixed & Verified | `redact_teams_sensitive_urls` redacts scheme-less SharePoint/AsyncGW/AMS hosts and token query fragments (`src/teams/public_sanitize.py`), and `search_messages` discards raw FTS snippets whenever redaction modifies `content_text` (`src/teams/repository.py`). |
| **P1-14** | Fixed & Verified | `sync_worker.py` advances message watermarks strictly from `ingest_raw_messages` `max_ingested_message_id` / `max_ingested_at_ms`, and `_sync_activity_feed` advances cursor only on valid `messages`/`items` list payloads. |
| **P1-15** | Fixed & Verified | Versioned terminal archival skip entries (`<source_version>:<reason>`) and final `_is_attachment_still_live` re-check on cache-hit returns (`src/teams/attachments_library.py`). |
| **P1-R3-01** | Fixed & Verified | Gateway `teams_prepare_send` aligns `crossConversationWarning` with Python (`readSources.size > 0 && some(s !== conversation_id)`) in both `needsApproval` and `execute` (`frontend/src/ai-gateway/tools/teams.ts`). |
| **P1-R3-02** | Fixed & Verified | Added sensitive-audience retry confirmation checkbox to `TeamsOutboundItem.tsx` & `TeamsConversationView.tsx` forwarding `{ audienceConfirmed: true }` (`teamsOutbound.test.tsx`). |
| **P1-R3-03** | Fixed & Verified | Added `only_file_ids` scoping to `TeamsRepository._purge_library_attachments` (`src/teams/repository.py`, `src/teams/attachments_library.py`) so stale rollback never deletes newer archives. |
