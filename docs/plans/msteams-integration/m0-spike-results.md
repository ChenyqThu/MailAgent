# M0 Empirical Spike Results (S1–S5)

- **Date**: 2026-12-15 (UTC)
- **Target Tenant**: `tid=82e2caa8-bfdb-4e72-bb1b-2aded5d3c408`, SPA Client ID `5e3ce6c0-2b1f-4285-8d4b-75ee78787346`
- **Isolation & Hygiene**: Read-only copy of `~/.teams-mcp-server/session-state.json` processed inside `0700` temp workdir (`m0-workdir`), `sync_store.db` opened with `?mode=ro`, write tests restricted to `48:notes` and cleaned up via `softDelete`, `>= 1.5s` spacing between API calls, zero secrets logged, and `m0-workdir` deleted upon completion.

---

## Executive Summary & Frozen Architectural Decisions

| Probe | Question Answered | Empirical Outcome | Decision for M1 Contracts |
|---|---|---|---|
| **S1** | Electron `persist:teams-auth` silent SSO + HTTP refresh + `safeStorage` | **PASS** — Zero Conditional Access / `AADSTS53003` blocks (`deviceid` absent, `amr=["pwd","mfa"]`); silent SSO succeeded on `teams.microsoft.com` → `teams.cloud.microsoft`; all 4 OAuth2 HTTP refreshes + `authsvc` returned HTTP 200; macOS `safeStorage` roundtrip passed. | **Adopt Scheme A** (Electron `persist:teams-auth` isolated from `persist:mailagent-browser` + `sanitizeBrowserUserAgent` + `safeStorage`-wrapped 32-byte AES-GCM master key). Note `teamsBaseUrl` is `https://teams.cloud.microsoft` and `middleTier` (`apac`) differs in region from `chatsvc`/`csa` (`amer`). |
| **S2** | Does per-conversation `syncState` return edited messages and soft-deleted tombstones? How do channel replies & `48:notifications` behave? | **PASS** — `syncState` returns edited messages (`version` bumped to `edittime`, `properties.edittime` set) and soft-deleted tombstones (`version` bumped to `deletetime`, `properties.deletetime` set, `content=""`, `skypeeditedid` set). Channel `messages` returns flat roots + replies (`rootMessageId`). `48:notifications` has `content=""` and `properties.activity.sourceThreadId`. | **Use per-conversation `syncState` directly** for incremental sync (no periodic tail re-fetch fallback needed). Rewrite `_metadata.syncState` host to active `teamsBaseUrl` and enforce `view=msnp24Equivalent\|supportsMessageProperties`. In `48:notifications`, read `properties.activity.sourceThreadId` (not `clumpId`). |
| **S3** | Does `chatsvc` deduplicate repeated `POST` with identical `clientmessageid`? | **NO DEDUP** — Two `POST`s with identical `clientmessageid` 2s apart both returned `201 Created` with distinct `OriginalArrivalTime` values and created **2 separate messages** in `48:notes`. | **Zero automatic POST/PUT retries** (including on 401/timeout). `unknown` reconciliation MUST `GET` conversation tail to check `client_message_id`: if found → `sent`; if absent → transition to `failed` (require explicit user retry, never auto-resend). |
| **S4** | Does Teams `calendarView.iCalUid` equal `calendar_event.ical_uid`? What are transcript schemas & real AMS/SharePoint hostnames? | **CRITICAL CORRECTION** — `iCalUid` was `null` on **416/416 (100%)** of `calendarView` events! Instead, `cleanGlobalObjectId` was present on **416/416 (100%)** in **lowercase hex**, while `calendar_event.ical_uid` is **UPPERCASE hex**. Case-insensitive `cleanGlobalObjectId.lower() == ical_uid.lower()` matched **41/42 (97.6%)** of `cid`-matched pairs (vs 0% case-sensitive) and **4/6** non-Teams DB events. | **Replace `iCalUid` join with case-insensitive `LOWER(cleanGlobalObjectId) == LOWER(ical_uid)`** in `teams_meeting_link`. Parse `TranscriptJson.entries[].startOffset` / `endOffset` as full .NET `HH:MM:SS.fffffff` (7 fractional digits, non-zero sub-ms ticks). Lock credential/media allowlist to exact observed hosts. |
| **S5** | What is native Teams Web's 30-min API traffic baseline? | **Measured**: Startup `0–2m` = `182` reqs (`91.0/min`, 10s burst `156`); Idle `2–20m` = `3` reqs (`0.17/min`); Active switching `20–30m` = `23` reqs (`2.30/min`, peak `14/min`, 10s burst `11`). Post-startup steady mean = `0.93 req/min` (`0.015 req/s`). | **Token bucket**: Global steady `0.5 req/s` (`30/min`), burst `5`, concurrency `2` (1 reserved for interactive); backfill channel `0.2 req/s` (`1 req / 5s`), well below native active peak (`14/min`) and startup (`182/min`). |

---

## S1: Auth Decryption, HTTP Token Refresh & Electron Silent SSO

### S1(a): Copied `session-state.json` Inspection
- Decrypted `session-state.json` via `msteams-mcp/dist/auth/crypto.js` + `msal-cache-crypto.js` (`findEncryptionKeys` found **2** `msal.cache.encryption` key cookies; `decryptStorageState` reported `encrypted: 0, decrypted: 0` as entries were already plaintext JSON).
- **Origins**: `https://teams.cloud.microsoft` (`45` localStorage keys), `https://teams.microsoft.com` (`49` localStorage keys).
- **Cookies**: `43` total; `20` on `login.microsoftonline.com` / `.login.microsoftonline.com` including `ESTSAUTHPERSISTENT` (expires `2027-03-15T19:38:19.533Z`), `ESTSAUTH` (session), `ESTSAUTHLIGHT` (session), `CCState` (expires `2026-12-25T19:38:19.533Z`), `buid` & `fpc` (expire `2027-01-14T19:38:19.533Z`), `AADSSO`, `SSOCOOKIEPULLED`, and `esctx-*`.
- **MSAL Refresh Token**: `1` RefreshToken (`clientId: 5e3ce6c0-2b1f-4285-8d4b-75ee78787346`, `environment: login.windows.net`, `expiresOn: 2026-12-16T19:38:15.000Z` → **24h SPA refresh lifetime**).
- **JWT Metadata Claims** (on `api.spaces.skype.com`, `substrate.office.com`, `chatsvcagg.teams.microsoft.com`, `graph.microsoft.com`):
  - `tid`: `82e2caa8-bfdb-4e72-bb1b-2aded5d3c408`, `appid`: `5e3ce6c0-2b1f-4285-8d4b-75ee78787346`
  - `amr`: `["pwd", "mfa"]`, `acr`: `"1"`
  - `deviceid`: **absent** (`hasDeviceId: false` across all inspected tokens)
  - `skypetoken_asm` JWT claims: `["aad_appid","aad_iat","aad_pft","aad_uti","acct","altsecid","csi","exp","iat","rgn","scp","skypeid","tid"]` (no `aud`/`iss`/`deviceid`, `rgn` present).
- **`DISCOVER-REGION-GTM` Region Split**:
  - `teamsBaseUrl`: `https://teams.cloud.microsoft`
  - `chatServiceAfd`: `https://teams.cloud.microsoft/api/chatsvc/amer` (`region: "amer"`)
  - `chatSvcAggAfd`: `https://teams.cloud.microsoft/api/csa/amer`
  - `middleTier`: `https://teams.cloud.microsoft/api/mt/apac` (`hasPartition: false`, `regionPartition: "apac"`)
  - **Contract note**: `chatServiceAfd` (`amer`) and `middleTier` (`apac`) have **different** region segments on this tenant! Endpoints MUST take their exact URL/region from `DISCOVER-REGION-GTM` (`middleTier` vs `chatServiceAfd` vs `chatSvcAggAfd`), never assuming a single region string for all APIs.

### S1(b): Direct HTTP OAuth2 `refresh_token` + `authsvc` Exchange
All requests sent with `Origin: https://teams.microsoft.com` and `>= 1.6s` spacing:

| Target Resource | Endpoint | HTTP Status | `expires_in` | RT Rotated? | Key Observation |
|---|---|---|---|---|---|
| `substrate.office.com` | `/oauth2/v2.0/token` | **200** | `3744s` (~62m) | `true` | `SubstrateSearch-Internal.ReadWrite` + Substrate file scopes |
| `api.spaces.skype.com` | `/oauth2/v2.0/token` | **200** | `4144s` (~69m) | `true` | `Authorization.ReadWrite Region.ReadWrite user_impersonation` |
| `chatsvcagg.teams.microsoft.com` | `/oauth2/v2.0/token` | **200** | `3843s` (~64m) | `true` | `user_impersonation` |
| `graph.microsoft.com` | `/oauth2/v2.0/token` | **200** | `4984s` (~83m) | `true` | `Mail.Read`, `Calendars.ReadWrite`, `Files.ReadWrite.All`, `ChatMessage.Send`, etc. |
| `authsvc.teams.microsoft.com` | `POST /v1.0/authz` | **200** | `4138s` (~69m) | — | Returns `tokens.skypeToken`, `region: "apac"`, `regionGtms`, `regionSettings`, `isMultiGeo` |

### S1(c): Electron Hidden Window & `safeStorage` Verification
- **macOS `safeStorage`**: `isEncryptionAvailable() === true`; `encryptString`/`decryptString` roundtrip succeeded (`cipherLen: 51`).
- **`sanitizeBrowserUserAgent`**: Removed `Electron/...` cleanly → `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.265 Safari/537.36`.
- **Silent SSO & Persistence (`persist:teams-auth`, isolated `userData`)**:
  - Injected `43/43` cookies (`0` failures).
  - `https://teams.microsoft.com/` redirected `/v2` → `/v2/` → `https://teams.cloud.microsoft/` with **0 `AADSTS` errors** and **0 login forms**.
  - Across a second cold Electron boot reusing `persist:teams-auth` (without re-injecting cookies), Teams Web booted cleanly to the authenticated chat shell (`domTextLen: 3097`), populating `100` localStorage keys, `1` RefreshToken, **16** MSAL AccessTokens (including `teams`, `ic3.teams.office.com`, `presence.teams.microsoft.com`, `substrate.office.com`, `graph.microsoft.com`, `outlook.office.com`, `tplinkglobal.sharepoint.com`, `tplinkglobal-my.sharepoint.com`), `skypetoken_asm` (`.asm.skype.com`), `authtoken` (`teams.microsoft.com`), `msal.cache.encryption`, and `tmp.auth.v1.<oid>.Discover.DISCOVER-REGION-GTM` (`item` holds `ams`, `amsV2`, `mtImageService`, `chatService`, `chatServiceAfd`, `middleTier`, `chatSvcAggAfd`, `search`, `calling_trouterUrl`, `urlp`, `urlpV2`, etc.).
- **Decision**: **Scheme A (Electron `persist:teams-auth`) is primary and verified.** Keep Scheme B (`playwright-core`) only as an abstract fallback interface.

---

## S2: Incremental `syncState` (Edits/Deletes) & Channel/Notifications Schema

### S2(a): Self-Chat (`48:notes`) Edit & Soft-Delete via `syncState`
Note: Before `48:notes` received its first message, `GET .../conversations/48%3Anotes/messages` returned `404` (`POST` created the thread with `201`, after which `GET` returned `200`).

Observed sequence on existing `48:notes`:
1. **Initial `GET`** (`?view=msnp24Equivalent|supportsMessageProperties&pageSize=10`): `200 OK`, returned `_metadata.syncState` URL:
   - **Critical quirk**: Server returns `_metadata.syncState` with `host = teams.microsoft.com` and `view = msnp24Equivalent` (dropping `|supportsMessageProperties`). Rewriting host to `teamsBaseUrl` (`teams.cloud.microsoft`) and setting `view=msnp24Equivalent|supportsMessageProperties` succeeded with `200 OK`.
2. **`POST` probe `M_s2`**: `201 Created`, body `{"OriginalArrivalTime": 1797370499964}`.
3. **`GET syncState_1`**: `200 OK`, `msgCount: 1`:
   - `id: "1797370499964"`, `version: "1797370499964"`, `sequenceId: 2`, `clientmessageid: "1797370497883430593"`, `content: "<p>M0-S2-probe-v1</p>"`, `properties: { languageStamp }`.
4. **`PUT` edit `M_s2`**: `200 OK` (empty body).
5. **`GET syncState_2`**: `200 OK`, `msgCount: 1`:
   - `id: "1797370499964"` (unchanged), **`version: "1797370504225"`** (incremented to edit timestamp), `content: "<p>M0-S2-probe-v2-edited</p>"`, **`properties.edittime: 1797370504225`**.
6. **`DELETE .../messages/{id}?behavior=softDelete`**: `200 OK` (body `"null"`).
7. **`GET syncState_3`**: `200 OK`, `msgCount: 1`:
   - `id: "1797370499964"`, **`version: "1797370508586"`** (incremented to delete timestamp), **`content: ""`**, `skypeeditedid: "1797370497883430593"`, **`properties: { deletetime: 1797370508586 }`** (`edittime` replaced by `deletetime`).

**Decision**: `syncState` **reliably emits both edits (bumped `version` + `properties.edittime`) and soft-deleted tombstones (bumped `version` + `properties.deletetime` + `content=""`)**. Incremental sync MUST store and advance per-conversation `syncState` tokens, enforce `view=msnp24Equivalent|supportsMessageProperties`, and upsert strictly by `version > existing.version`.

### S2(b): Channel Replies & `48:notifications` (Read-Only)
- **Channel `messages` (`19:...@thread.tacv2`, `pageSize=30`)**: `200 OK`, returned `30` messages (`11` roots where `rootMessageId === id`, `19` replies where `rootMessageId !== id`), `sequenceId`, `l1SequenceId` (on roots), `version`, `amsreferences`, `properties` (`cards`, `files`, `formatVariant`, `languageStamp`, `links`, `mentions`), plus `_metadata.syncState`. Channel `syncState` also returned `200 OK`.
- **Thread-scoped `;messageid={rootId}/messages`**: `200 OK`, returned all `5` messages in that chain **including the root post itself** (`includesRootPost: true`, all sharing `rootMessageId === rootId`), plus its own `_metadata.syncState`.
- **`48:notifications` (`pageSize=20`)**: `200 OK`, `20/20` messages had **`content: ""`** (`contentLength: 0`, `messagetype: "Text"`) and `properties.activity` with keys: `activityContext`, `activityId`, `activitySubtype`, `activityTimestamp`, `activityType` (e.g. `mentionInChat`, `reactionInChat`, `msGraph`), `messagePreview`, `messagePreviewTemplateOption`, `sourceMessageId`, `sourceMessageVersion`, `sourceReplyChainId`, `sourceThreadId`, `sourceThreadIsPrivateChannel`, `sourceThreadRosterNonBotMemberCount`, `sourceThreadTopic`, `sourceThreadType`, `sourceUserId`, `sourceUserImDisplayName`, `targetThreadId`, `targetUserId`.
  - **Critical quirk**: `clumpId` in `48:notifications` is often `"nr:system:clump:Reactions"` or a GUID — **NOT** the source thread ID. Always use `properties.activity.sourceThreadId` + `sourceMessageId` (+ `sourceReplyChainId` for channels).

---

## S3: `clientmessageid` Server Idempotency (`48:notes` Only)

- Generated numeric `clientmessageid` `C1 = "1797370536014218458"`.
- **POST #1**: `201 Created`, `{"OriginalArrivalTime": 1797370538189}`.
- **POST #2** (identical payload & `C1`, 2s later): `201 Created`, `{"OriginalArrivalTime": 1797370540401}`.
- **GET last 10 in `48:notes`**: Found **2 separate messages** (`id: "1797370538189"` and `id: "1797370540401"`), both with `clientmessageid: "1797370536014218458"`. `OriginalArrivalTime` was **not** consistent (`false`).
- Cleanup: Soft-deleted both probe messages (`200 OK` × 2).

**Decision**:
1. **`chatsvc` does NOT deduplicate on `clientmessageid`.**
2. HTTP layer MUST **never** auto-retry `POST` or `PUT` (not even on 401/5xx/timeout).
3. `teams_outbound` `unknown` reconciliation MUST `GET` the conversation tail and match `client_message_id`:
   - Found → transition `unknown → sent` with `server_message_id`.
   - Absent → transition `unknown → failed` (and require explicit user retry; never auto-resend).

---

## S4: Calendar Join Key (`iCalUid` vs `cleanGlobalObjectId`), `TranscriptJson` & Host Allowlist

### S4(a): Teams `calendarView` vs `sync_store.db::calendar_event`
- **`sync_store.db::calendar_event`** (`deleted_at IS NULL`): `63` active rows (`dtstart_utc` range `2024-09-06` to `2026-06-03`):
  - `57 / 63` (**90.5%**) have Teams `cid` in `ics_raw` (`X-MICROSOFT-SKYPETEAMSMEETINGURL` / `X-MICROSOFT-SKYPETEAMSPROPERTIES`).
  - `6 / 63` (**9.5%**) have no `cid` in `ics_raw`.
  - All `ical_uid` values are **UPPERCASE hex** (`112` chars, `040000008200E00074C5...`).
- **Teams `calendarView`** (`WITHOUT isCancelled eq false`, 3 windows covering 2025-11-01..2027-01-15): `416` events fetched (`Single: 337`, `Occurrence: 72`, `Exception: 7`, `isCancelled=true: 24`):
  - **`iCalUid` non-null count**: **`0 / 416` (0.0%)** — the API returned `null`/omitted `iCalUid` on every event despite `$select=iCalUid,...`!
  - **`cleanGlobalObjectId` non-null count**: **`416 / 416` (100.0%)** — always **lowercase hex** (`112` chars, `040000008200e00074c5b710...`).
  - `skypeTeamsData` non-null `cid`: `346 / 416` (`271` distinct `cid`s); `skypeTeamsData` keys: `["cid","mid","private","rid","type","uid"]`.
  - `skypeTeamsMeetingUrl` host: `teams.microsoft.com` (`/l/meetup-join/...`).
- **Join Comparison (`threadId == cid` pairs = `42` DB rows)**:
  - `iCalUid == calendar_event.ical_uid`: **0 / 42 (0.0%)** (`iCalUid` missing).
  - Case-sensitive `cleanGlobalObjectId == calendar_event.ical_uid`: **0 / 42 (0.0%)** (case mismatch: lowercase vs UPPERCASE hex).
  - **Case-insensitive `cleanGlobalObjectId.lower() == calendar_event.ical_uid.lower()`**: **41 / 42 (97.6%)** matched! (The remaining 1 row was a recurring series sharing a `cid` with a second series whose GOID differed.)
  - **Non-`cid` DB rows (`6` rows)**: `4 / 6` matched Teams `calendarView` via `cleanGlobalObjectId.lower() == ical_uid.lower()` (and all 4 had no `cid` in Teams either, confirming they are non-Teams meetings). Overall `45 / 63` active DB rows matched `calendarView` events in the fetched windows via `cleanGlobalObjectId.lower()`.

**Decision**:
- Replace `iCalUid` fallback with **`LOWER(cleanGlobalObjectId) == LOWER(calendar_event.ical_uid)`** (retain `iCalUid` check only if non-null, normalized `.lower()`).
- In `calendar-api.js`, request `cleanGlobalObjectId` and `isCancelled` (omit `isCancelled eq false` filter so cancelled events stay reconcilable).

### S4(b): `WorkingSetFiles`, `TranscriptJson` & Real Hostnames
- **`WorkingSetFiles`** (`$top=30` last 60d + `$filter=ItemProperties/Default/MeetingThreadId ne null`): `200 OK`, returned `10` recording items with `ItemProperties.Default` keys: `DocumentLink`, `DriveId`, `MeetingCallId`, `MeetingThreadId`, `RecordingStartDateTime`, `RecordingEndDateTime`, `TranscriptJson`.
- **`TranscriptJson` exact schema**:
  - Top keys: `["$schema", "entries", "events", "type", "version"]`
  - `entries[]` keys: `["confidence", "endOffset", "hasBeenEdited", "id", "rawText", "roomId", "speakerDisplayName", "speakerId", "speechServiceResultId", "spokenLanguageTag", "startOffset", "text"]`
  - **Timestamp precision**: `startOffset` / `endOffset` use .NET `TimeSpan` format `HH:MM:SS.fffffff` with **non-zero 7-digit fractional seconds** (e.g. `"00:02:03.6712974"`, `"00:00:38.8261541"`). Upstream's `.replace(/0{4}$/, '')` fails on non-zero last 4 digits; Python normalizer MUST parse `HH:MM:SS(.fffffff)` to integer milliseconds.
- **Meeting chat `RichText/Media_CallRecording`**:
  - Observed `amsreferences: ["0-ea-d3-..."]` and `contentUrls` on `as-prod.asyncgw.teams.microsoft.com/v1/objects/...` + `aks-prod-jpwe-p11-api.callrecorder.teams.cloud.microsoft/v1/trigger-failed-export-retry`.
- **Observed Real Hostnames for Credential / Media Allowlist**:
  - **Auth & Core APIs**: `login.microsoftonline.com`, `authsvc.teams.microsoft.com`, `teams.microsoft.com`, `teams.cloud.microsoft`, `*.ng.msg.teams.microsoft.com` (`amer.ng.msg.teams.microsoft.com`), `chatsvcagg.teams.microsoft.com`, `presence.teams.microsoft.com`, `ic3.teams.office.com`, `substrate.office.com`, `graph.microsoft.com`.
  - **AMS Media & Transcripts** (`skypetoken_asm` / `skype_token` auth): `*.asyncgw.teams.microsoft.com` (`as-prod.asyncgw.teams.microsoft.com`, `us-prod.asyncgw.teams.microsoft.com`), `*.asm.skype.com` (`as-api.asm.skype.com`, `us-api.asm.skype.com`, `urlp.asm.skype.com`).
  - **SharePoint / OneDrive** (tenant-scoped, Graph/SharePoint token): `*.sharepoint.com` (`tplinkglobal-my.sharepoint.com`, `tplinkglobal.sharepoint.com`).
  - **Public static CDN (NO credentials)**: `statics.teams.cdn.office.net`.
  - **External links (NEVER attach credentials)**: third-party domains observed in message links (`www.figma.com`, `tp-link-global.atlassian.net`, `app.notion.com`, etc.).

---

## S5: 30-Minute Teams Web Passive Traffic Baseline

Measured on one headless logged-in Electron `persist:teams-auth` session (`teams.microsoft.com` → `teams.cloud.microsoft`) over 30 continuous minutes via `webRequest.onCompleted`, excluding `461` static asset requests and `33` telemetry requests (zero headers/tokens logged):

| Window | Minutes | Total Reqs | Mean (req/min) | Mean (req/s) | Median/min | p95/min | Peak 1-min | Peak 10-s |
|---|---|---|---|---|---|---|---|---|
| **Startup** (`0–2m`) | 2 | 182 | **91.00** | 1.517 | 182 | 182 | 182 | 156 |
| **Idle** (`2–20m`) | 18 | 3 | **0.17** | 0.003 | 0 | 2 | 2 | — |
| **Active switch** (`20–30m`, 5 switches) | 10 | 23 | **2.30** | 0.038 | 1 | 14 | 14 | 11 |
| **Steady post-startup** (`2–30m`) | 28 | 26 | **0.93** | 0.015 | 0 | 5 | 14 | 11 |
| **Overall** (`0–30m`) | 30 | 208 | **6.93** | 0.116 | 0 | 14 | 182 | 156 |

- **API Family Breakdown (30m)**: `other_api` `60` (`config.teams.microsoft.com` `19`, `outlook.office.com` `14`, `teams.cloud.microsoft`/`teams.microsoft.com` shell/flags, `loki.delve.office.com` `2`, `webshell.suite.office.com` `2`, `editor.svc.cloud.microsoft` `2`), `mt` `59`, `chatsvc` `33`, `asm` `24` (`us-prod.asyncgw.teams.microsoft.com` `21`, `us-api.asm.skype.com` `3`), `sharepoint` `10`, `auth` `9`, `csa` `6`, `presence` `3`, `trouter` `2`, `substrate` `2`.
- **Behavioral Insight**: Idle traffic is near-zero (`0.17 req/min`) because Teams Web uses a persistent Trouter WebSocket (`go.trouter.teams.microsoft.com`) rather than polling `chatsvc` every 15s. Light chat switching averages `2.3 req/min` (1 `csa` PUT per switch + occasional `chatsvc`/`mt` fetch).
- **Recommended Bridge Token-Bucket & Polling Parameters**:
  - **Global Token Bucket**: refill **`0.5 req/s`** (`30 req/min`), **`burst = 5`**, **`maxConcurrency = 2`** (reserve `1` slot for interactive `P0` priority). This keeps normal bridge activity (`~2–4 req/min` during foreground polling) well below native active switching (`14 req/min` peak) and `~18x` below startup burst (`91 req/min`).
  - **Priority Channel Caps**:
    - `P0` Interactive (user send / manual load-older / media on-demand): immediate from bucket, concurrency `1` reserved.
    - `P1` Incremental sync (`conversations` list + changed `syncState` deltas): interval `15s` foreground-Teams / `30s` foreground-other / `60s` background / `300s` idle-or-battery; only fetch `syncState` for conversations whose `lastMessageTime` or `version` changed.
    - `P2` Backfill (`backfill`): sub-bucket **`0.2 req/s`** (`1 req / 5s`, `burst = 1`), yielding whenever `P0` or `P1` has queued items; initial backfill cap `600` requests spread over `>= 2h`.
