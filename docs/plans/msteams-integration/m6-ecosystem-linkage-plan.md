# Microsoft Teams Integration — M6 Ecosystem Linkage, External MCP & Tabbed Search Plan

> **Status**: Design Frozen for `/swarm` Execution (2026-12-15)
> **Authority Baseline**: Complements [architecture-review-v1.md](./architecture-review-v1.md) & [m1-frozen-contracts.md](./m1-frozen-contracts.md) (M0–M5 complete and installed).
> **Scope**: UI Surface Alignment + External MCP (`mailagent-mcp` / `/mcp`) + Draggable Tabbed Global Search + Five-Domain Integrations (`事项` / `通讯录` / `日历` / `资料库` / `报告`) + Conditional Agent Prompts + Post-Dev Dual-Model Independent Review (**GPT 6.3 Astra** & **Fable 5.2**).

---

## 1. Locked Owner Decisions (M6)

| ID | Topic | Frozen Decision |
|---|---|---|
| **D-M6-1** | 对外 MCP 发送边界 | **Option B（全功能三层分权）**：暴露 `teams:read` + `teams:draft` + 高危 `teams:write`。其中 `teams:write` **默认关闭**、绝不进 `readonly` / `handoff` / `drafter` 预设、设置页显式标注为高危（同 `email:write` / `calendar:write`）、强制 JSON 布尔 `confirm: true` + 每密钥每小时 `10` 次限流 + `10s` `teams_outbound(status='queued')` 可撤销窗口。 |
| **D-M6-2** | 资料库入库策略 | **Option A+（会议逐字稿 + 普通工作文件附件均自动入库）**：会议逐字稿自动归档至 `my-docs/teams-transcripts/`；Teams 消息中的**普通文件附件（`teams_attachment.kind = 'file'`）同步自动经 Graph API 下载入库**至 `my-docs/teams-files/{YYYY-MM}/`（`source='chat'`，`source_ref='msteams:attachment:<id>'`）并抽取全文进 FTS5 + 向量索引；`image` / `sticker` / `card` 等内联图不自动入库，保留手动「存入资料库」入口。 |
| **D-M6-3** | 会后逐字稿自动拉取窗 | **仅自动探测并拉取近 48 小时内结束的会议**（通过 `Event/Call` ended、`RichText/Media_CallTranscript` 或已关联日程结束时间判定），低频后台预算（每周期最多 2 场）；更早历史会议保持按需手动拉取。 |
| **D-M6-4** | 搜索多源呈现 | `/search` 改用 **横向可拖拽排序分类 Tab**，默认 **`邮件` 排第 1 位且默认激活**；Tab 顺序持久化在 `localStorage`；每个 Tab 展示**实时搜索结果计数**与**独立的加载中 Spinner 态**。 |
| **D-M6-5** | Agent / Custom Agent 提示词 | Report Agent、Contact Profile / Governance Agent 与 Builtin Custom Agent Templates 的提示词升级需纳入 Teams 上下文与待办联动，但必须严格**兼容未开启 Teams 的用户**（未开启时零提示词噪音、零空段落、零工具幻觉）。 |

---

## 2. Hard Invariants (All Workers Must Respect)

1. **Unrelated Dirty Files Untouched**: Never touch, edit, or revert `src/events/handlers.py`, `src/mail/*`, or `tests/mail/*` (`git diff src/events/handlers.py src/mail tests/mail | shasum -a 256` must stay `593a983ae8d654f8abb8acad39de62d7d35800d7882f3bd30410fb5607f03111`).
2. **`sync_store.db` Schema & `DB_VERSION` Frozen**: NEVER alter `sync_store.db` DDL or bump `DB_VERSION`. Cross-store links live in `teams_store.db`, `library.db`, or existing `matter_resource` / `contact_suggestion` / `notification` rows.
3. **Zero Token / Raw Microsoft URL Leakage**:
   - Renderer, `SearchTabPage`, `/mcp`, and Skill outputs must NEVER return `skypetoken`, `graphToken`, cookies, `*.sharepoint.com` download URLs, `*.asyncgw.teams.microsoft.com`, or raw `8:orgid:`/`19:` strings as human names.
   - Bridge Graph file download (`POST /internal/v1/files/download`) MUST strip all `Authorization` / `skypetoken` headers if Graph redirects to a pre-authenticated CDN `@microsoft.graph.downloadUrl`.
4. **Prompt Injection Fencing**: Any Teams message content, attachment extracted text, or transcript snippet exposed to `/mcp`, Report Agent, Contact Agent, or Custom Agents MUST remain inside explicit untrusted delimiters (`<UNTRUSTED_TEAMS_MESSAGE ...>...</UNTRUSTED_TEAMS_MESSAGE>` or `fenceUntrusted`).
5. **Known Scope Parity Invariant**: Updating `KNOWN_SCOPES` in `src/security/api_keys.py` MUST stay exact-set equal to the union of `ToolDef.auth_scopes` across `src/skills/builtin/*.py` (`tests/skills/test_tooldef_contract.py`), and `frontend/src/shared/i18n/locales/{zh-CN,en-US}/settings.json` must define `settings.mcp.scopes.<scope_key>.{label,desc}`.
6. **Zero-Noise When Teams Is Disabled**:
   - When `teams.enabled` is false (or `teams_store.db` is missing), `/search` hides the `teams` tab and makes 0 requests, Report Agent omits the Teams block & prompt instructions, Contact Profile/Governance keeps byte-identical non-Teams prompts, and Custom Agents operate normally using email/calendar/matters.

---

## 3. UI Polish: Teams Secondary Column Surface Alignment

- **Problem**: `TeamsConversationList.tsx` (`<aside>`) currently uses `border-r border-ink-border-soft bg-ink-2` (opaque darker background) and `bg-ink-3/70` on the search box, mismatched against other primary workspace second columns (`ContactListPane.tsx` & `MatterList.tsx` use `bg-ink-1/55` + `border-r border-ink-border` + `bg-ink-2` input).
- **Exact Fix**:
  - File: `frontend/src/shared/components/teams/TeamsConversationList.tsx`
  - Change root `<aside>` classes from `border-r border-ink-border-soft bg-ink-2` → `border-r border-ink-border bg-ink-1/55`.
  - Change top header / filter container borders from `border-ink-border-soft` → `border-ink-border`.
  - Change search input box background/border to `border-ink-border bg-ink-2` and active list row / hover states to stay crisp on `bg-ink-1/55`.

---

## 4. Draggable Tabbed Global Search (`/search` & `⌘K`)

### 4.1 `/search` (`SearchTabPage.tsx`) Architecture
Replace the single vertical multi-section dump (`matter → contact → library → ai → email`) with a **horizontal sortable category tab bar + active category result panel**:

- **New / Updated Files**:
  - `frontend/src/shared/state/search-tab.ts`:
    - Add `SearchCategoryId = 'email' | 'teams' | 'library' | 'matters' | 'contacts'`.
    - Default order: `['email', 'teams', 'library', 'matters', 'contacts']` (`email` is always #1 by default, and is the default active tab on fresh session unless the user clicks another tab or deep-links with `?tab=teams`).
    - Persist custom drag-reordered array in `localStorage` (`mailagent.search.tabOrder.v1`), reconciling missing/new IDs cleanly.
  - `frontend/src/shared/components/search/SearchCategoryTabs.tsx` (new):
    - Uses already-installed `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` (`DndContext`, `SortableContext` with `horizontalListSortingStrategy`, `PointerSensor` with `activationConstraint: { distance: 6 }`, `KeyboardSensor` — matching `TabStrip.tsx`, zero new dependencies).
    - Renders only currently enabled categories (e.g. `teams` only when `useTeamsEnabled()`, `matters` when `useMattersEnabled()`, `contacts` when `useContactsEnabled()`).
    - Each tab pill displays:
      - Category icon + localized label
      - **Live search state**: inline spinning `Loader2` (`data-testid="search-tab-loading-<id>"`) whenever that category's query is `busy` / `isFetching`
      - **Hit count badge** (`tabular-nums`, e.g., `0`, `14`, `50+`; updated as progressive results arrive)
      - Subtle grip / cursor affordance for dragging (`data-testid="search-tab-<id>"`).
  - `frontend/src/shared/components/search/TeamsHitRow.tsx` (new, shared with `⌘K` palette):
    - Renders conversation title, chat type badge, sender name (via `cleanTeamsHumanLabel`), relative timestamp, highlighted snippet (`<mark>`), and click activation: opens `/teams` object tab via `useTeamsWorkspace.getState().selectConversation(hit.conversationId, { title, focusMessageId: hit.messageId })` + `navigate({ to: '/teams' })`.
  - `frontend/src/shared/components/search/SearchTabPage.tsx` & `SearchResultGroups.tsx`:
    - Fire all enabled provider queries in parallel (`email` progressive + AI, `teams` via `qk.teams.search(normalised, null, false)` / `teamsApi.search({ q: normalised, limit: 50 })`, `library`, `matters`, `contacts`) so every tab shows accurate live counts + loading spinners without needing to switch tabs first.
    - Render ONLY the active tab's results (preserving `aiHits` + `dedupedHits` inside the `email` tab, plus AI search banner & empty/error states).
    - Keyboard navigation (`↑` / `↓` / `Enter`) operates strictly over the active tab's hit array (`flat` list aligned to active tab).

### 4.2 `⌘K` Command Palette (`CommandPalette.tsx` / `useCommandPaletteSearch.ts`)
- Add `teams` lane to `useCommandPaletteSearch.ts` (gated by `useTeamsEnabled()`, `limit: 5`, sharing `qk.teams.search(normalised, null, false)` or sliced `limit: 5`).
- Render `TeamsHitRow` entries in `CommandPalette.tsx` when `teamsHits.length > 0`, clicking navigates straight to `/teams` at `focusMessageId`; include "在搜索页查看 Teams 结果" linking to `/search` with active tab `'teams'`.

---

## 5. External MCP Full Integration (`mailagent-mcp` & `/mcp`)

### 5.1 Scopes (`src/security/api_keys.py` & `src/api/routers/mcp_service.py`)
- Update `KNOWN_SCOPES` to add `"teams:read"`, `"teams:draft"`, `"teams:write"`.
- Add `"teams:read"` to `READ_ONLY_SCOPES` (automatically included in `HANDOFF_SCOPES`).
- Add `"teams:draft"` to `DRAFTER_SCOPES`, `WRITER_SCOPES`, and `EXTRA_WRITE_SCOPES`.
- Add `"teams:write"` to `WRITER_SCOPES`, `EXTRA_WRITE_SCOPES`, and `_HIGH_RISK_EXTRAS` (`src/api/routers/mcp_service.py:55`, highlighted in red/warn in Settings → `McpKeyScopesDialog.tsx`).
- Add i18n copy in `frontend/src/shared/i18n/locales/{zh-CN,en-US}/settings.json`:
  - `settings.mcp.scopes.teams_read.{label,desc}`
  - `settings.mcp.scopes.teams_draft.{label,desc}`
  - `settings.mcp.scopes.teams_write.{label,desc}`

### 5.2 Builtin Skill `src/skills/builtin/teams.py` & Docs `src/skills/docs/teams/SKILL.md`
Register in `src/skills/registry.py` (`code_builtin_skills()`) and `pyproject.toml` (`package-data` includes `docs/teams/SKILL.md`). Skill computes dynamic `SkillAvailability` based on runtime `teams.enabled` + `teams_store.db` existence, and exposes 8 `mcp_exposed=True` tools:

| Tool Name (`mailagent_<name>`) | Scope | `side_effect` / Tier | Rate Limit | Behavior & Safety Guard |
|---|---|---|---|---|
| `teams_conversations_list` | `teams:read` | `read` / `none` | — | List synced conversations (`filter`: `all`/`attention`/`mentions`/`unread`/`oneOnOne`/`group`/`channel`/`meeting`, `limit <= 100`). Never returns raw `8:orgid:` as display name. |
| `teams_messages_read` | `teams:read` | `read` / `none` | — | Read chronological messages + inline channel replies (`conversation_id`, `before_id`, `around_id`, `limit <= 50`). Message body wrapped in `<UNTRUSTED_TEAMS_MESSAGE>`. |
| `teams_search` | `teams:read` | `read` / `none` | — | Local 3-way FTS5 search (`q`, optional `conversation_id`, `limit <= 50`). Zero remote Teams calls. |
| `teams_attention_list` | `teams:read` | `read` / `none` | — | List `open` / `snoozed` Teams attention items with conversation & trigger context. |
| `teams_digests_list` | `teams:read` | `read` / `none` | — | List stored `teams_digest` summaries & structured citation IDs. |
| `teams_meeting_transcript_get` | `teams:read` | `read` / `none` | — | Read meeting transcripts by `conversation_id`, `ical_uid`, or `transcript_id`, with optional `speaker` filter & timestamp offsets. |
| `teams_draft_reply` | `teams:draft` | `write` / `edit` | `20 / 3600s` | Create a reversible proposal in `teams_outbound(status='proposed')` (or save `composer_draft`) without sending to Teams. Supports `conversation_id`, `body_markdown`, optional `quoted_message_id`, `reply_root_id`, `mentions`. |
| `teams_send_message` | `teams:write` | `send` / `edit` | `10 / 3600s` | Requires `confirm: true` (enforced by MCP layer) AND explicit `audience_confirmed: true` when conversation `member_count >= 20` or `has_external_members`. Validates `@mentions`, mints single-use `teams_send_ledger` token, and enqueues into `teams_outbound(status='queued')` with `10s` `undo_until_ms` (`SEND_UNDO_SECONDS`) for UI/API cancellation before bridge dispatch. |

- Add `src/api/app.py` / `SkillContext` helper (`ctx.teams_repo()`, `ctx.teams_outbound_service()`) resolving `teams_store.db` lazily and raising clean `SkillError("E_DISABLED", ...)` if Teams is not enabled.

---

## 6. Five-Domain Deep Integrations

### 6.1 Library (`/library` ↔ `/teams`) & File Auto-Ingestion (D-M6-2)
1. **Bridge Graph Download Route (`frontend/src/teams-bridge/`)**:
   - Add `POST /internal/v1/files/download` (localhost + bridge token guarded, `P2` background queue priority):
     - Accepts `{ shareUrl?: string, siteId?: string, driveId?: string, itemId?: string, maxBytes?: number }`.
     - Computes Graph Shares URI `https://graph.microsoft.com/v1.0/shares/u!<base64url(shareUrl)>/driveItem/content` (or `/drives/{driveId}/items/{itemId}/content`) using `token-extractor` Graph token (`https://graph.microsoft.com`).
     - Handles 302 redirect to pre-signed SharePoint `@microsoft.graph.downloadUrl` using a raw redirect fetch **without** forwarding `Authorization`, `Cookie`, or `skypetoken` headers; validates `Content-Length` and streams at most `UPLOAD_MAX_BYTES` (`15 MB`), returning binary bytes + `Content-Type`.
   - Expose `TeamsBridgeClient.download_sharepoint_file(...)` in `src/teams/bridge_client.py`.
2. **Automatic Teams File Archiver (`src/teams/attachments_library.py`, new)**:
   - Service `TeamsAttachmentLibraryService(repo, bridge, library_service)`:
     - Scans `teams_attachment` rows where `kind = 'file'`, message `deleted_at_ms IS NULL`, not already archived (`library_file.source_ref = f"msteams:attachment:{att_id}"`), and not marked skipped (`teams_sync_state` key `library.att_skip.<att_id>`).
     - Downloads bytes via bridge (budgeted e.g. max 5 files / cycle in `TeamsSyncWorker`, plus instant on-demand download for manual 「存入资料库」 clicks on any file/image).
     - Saves into `library.db` under virtual folder `my-docs/teams-files/{YYYY-MM}/` via `LibraryService` with `source="chat"`, `source_ref=f"msteams:attachment:{att_id}"`, `created_by="teams_sync"` (preserving extension so PDF/Office/CSV/MD/TXT extractors automatically extract text into `library_text` and trigger `_kick_index()`).
     - Maps 403/404/unsupported/oversize (>15MB) cleanly to terminal skip state (`library.att_skip.<att_id>`) without failing the sync loop.
   - Add manual endpoint `POST /api/teams/attachments/{attachment_id}/save-to-library` (returns `{ fileId, virtualPath, alreadyArchived }`) for on-demand archiving of images or any attachment, and button on file/image chips in `TeamsMessageItem.tsx`.
   - Wire into `TeamsSyncWorker.run_once()` (when `library_service` is available).
3. **Library Provenance Header (`/library` UI)**:
   - In `LibraryWorkspace.tsx` / `FilePreview`: when `file.source_ref` starts with `msteams:transcript:` or `msteams:attachment:`, add endpoint `GET /api/teams/library-ref?sourceRef=...` resolving conversation title, message ID, or transcript ID, and display a subtle provenance bar with「打开原 Teams 会话」/「查看结构化逐字稿」actions.

### 6.2 Calendar (`/calendar` ↔ `/teams`) (D-M6-3)
1. **48-Hour Post-Meeting Auto Transcript Pull (`src/teams/sync_worker.py`)**:
   - Add repository query `list_recent_transcript_candidates(account_id, since_ms=now - 48h, limit=2)`: finds `meeting` conversations with activity (`Event/Call` ended or `RichText/Media_CallTranscript` or linked `calendar_event.dtend` within `[now - 48h, now]`) and `access_status == 'ok'` that do not yet have any `teams_transcript` row (and were not recently checked within cooldown).
   - `TeamsSyncWorker.run_once()` calls `TranscriptService.sync_for_thread(conv_id)` -> `project_to_library(tid)` -> `propose_matter_updates_for_transcript(tid)`.
2. **Reverse Navigation in `/teams`**:
   - Enhance `GET /api/teams/conversations/{id}` (or dedicated `GET /api/teams/conversations/{id}/meeting-context`) to return linked `calendar_event` metadata (`icalUid`, `summary`, `dtstart`, `dtend`, `organizer`) + synced `transcripts` count.
   - When `conv.chatType === 'meeting'` in `TeamsConversationView.tsx` / `TeamsAiSidebar.tsx`: show calendar event pill with「在日历中查看」(`/calendar` navigation focusing that event) and「查看逐字稿」opening `TeamsTranscriptViewer` directly inside `/teams`.

### 6.3 Matters (`/matters` ↔ `/teams`)
1. **5th `Teams` Tab in `MatterLinkResourceModal.tsx`**:
   - Extend `MatterLinkResourceTab` to `'mail' | 'teams' | 'link' | 'file' | 'library'` (show `'teams'` tab when `useTeamsEnabled()`).
   - Suggest relevant Teams conversations matching the matter's title keywords & stakeholder emails, plus local FTS search input to select and link `conv:<convId>` or `msg:<convId>/<msgId>` (`provider='msteams'`, `kind='thread'`/`'doc'`).
2. **One-Click Matter Actions from `/teams`**:
   - In `TeamsMessageItem.tsx` message actions menu & `TeamsAiSidebar.tsx` attention items: add「新建事项」(`MatterCreateDialog` pre-filled with message summary + matched sender contact + auto-linked `msg:<convId>/<msgId>`) and「关联到已有事项」(`MatterPickerDialog` linking `msg:<convId>/<msgId>`).
3. **Ongoing Digest → Matter Progress Proposal**:
   - When `digest` creates/updates a `teams_digest` for a conversation linked in `matter_resource` (`provider='msteams'`, `external_key LIKE 'conv:%'`), emit a deduplicated reviewable Matter `Pending Update` (`dedupe_key = msteams:digest_proposal:<matter_id>:<digest_id>`).

### 6.4 Contacts (`/contacts` ↔ `/teams`)
1. **Automatic Throttled Identity Suggestions in `TeamsSyncWorker`**:
   - In `TeamsSyncWorker.run_once()`, run `TeamsContactProjection(repo, sync_store_db_path).sync_contact_suggestions()` throttled every 6h (`contacts.last_projected_ms` in `teams_sync_state`) or whenever new directory profiles arrive.
2. **Contact Detail Teams Section (`ContactDetail.tsx` & API)**:
   - Add `GET /api/teams/contacts/{contact_id}/activity` (in `src/api/routers/teams.py` + `TeamsContactProjection`): resolves the contact's emails (`contact_email`), matches `teams_person_cache` / `teams_conversation_member`, and returns total Teams message count, last message timestamp, direct `oneOnOneConversationId`, and shared group/meeting conversations.
   - In `ContactActivityLists.tsx` / `ContactDetail.tsx` (gated by `useTeamsEnabled()`): show **「Teams 往来」** list (click jumps to `/teams` at that conversation) and header **「Teams 私聊」** button (opens existing 1:1 or triggers `ensureOneOnOne` and navigates to `/teams`).

### 6.5 Reports (`/reports` ↔ `/teams`)
1. **Fix Runtime Gate Bug in `src/reports/data.py` & `src/reports/assembler.py`**:
   - Update `fetch_teams_report_context(...)` & `_resolve_teams_context(...)` to resolve runtime `teams.enabled` from `teams_store.db::teams_sync_state` (`'teams.enabled' == 'true'`), falling back to `getattr(app_config, "teams_enabled", False)` only when the override key is unset. Still returns `None` cleanly with zero error when Teams is disabled or `teams_store.db` does not exist.
2. **Enrich Deterministic Report Cards & UI Deep-Links**:
   - Extend `TeamsReportContext` in `src/reports/data.py` with `meetings_attended_count`, `transcripts_archived_count`, and clickable `conversation_id` / `trigger_message_id` metadata on blocks.
   - In `frontend/src/shared/components/agents/ReportsPage.tsx`, clicking a Teams attention item / digest / active chat block navigates to `/teams` with that conversation/message selected.

---

## 7. Conditional Agent Prompt & Tool Adaptation

All prompt upgrades follow **Zero-Noise When Disabled**:

1. **Report Agent (`src/reports/prompts.py`, `src/reports/summarizer.py`, `src/reports/agent_tools.py`)**:
   - In `summarizer.py`: only when `resolved_teams` is present & non-empty, inject `## Teams 协作动态（代码取自本地 teams_store.db 的已知事实，勿改）` (pending `teams_attention`, group digests, recent meetings/transcripts — wrapped in untrusted data boundaries); conditionally expose `search_teams_messages(query)` and `get_teams_thread(conversation_id)` in `build_report_tools` + `_build_system_agentic` (`if teams_enabled`).
   - In `prompts.py` (`_DAILY`, `_WEEKLY`, `_MONTHLY`): add conditional section:
     `"**Teams 协作（若给了「Teams 协作动态」段）**：结合邮件与 Teams 动态交叉判断——若某封待回复邮件在 Teams 同事对话中已确认闭环，在总览/分组中点明即可、不必重复催办；若 Teams 有未处理的 `@提及` 阻塞或刚结束的关键会议结论，纳入 `overview` / `key_points` / `highlights`。若上下文未提供该段，完全忽略，严禁编造。"`

2. **Contact Profile & Governance Agents (`src/contacts/profile.py`, `src/contacts/profile_prompts.py`, `src/contacts/governance.py`)**:
   - Add parameter `teams_context_text: str = ""` (populated ONLY when runtime `teams_enabled` is true and the contact has Teams history).
   - Keep `_BASE_PROMPT`, `_INCREMENTAL_PROMPT`, and `_GOVERNANCE_PROMPT` **byte-identical when `teams_context_text == ""` / `use_teams=False`**.
   - When enabled & present: append `TEAMS REFERENCE DISCIPLINE` in `profile_prompts.py` (background state-of-play & interaction density context only; `[id:N]` citations must STILL reference `NEW EMAIL EVIDENCE` only) and `_GOVERNANCE_TEAMS_GUIDANCE` in `governance.py` (Teams profile fields are already synced via `TeamsContactProjection`; treat Teams interaction snippets strictly as corroborating context, keeping email `message_id` evidence invariant intact).

3. **Builtin & Custom Agent Templates (`src/agents/agent_templates.py`, `src/skills/builtin/teams.py`)**:
   - `meeting_prep`: add `"teams"` to `tool_policy["skills"]`; prompt conditionally notes: 若 `teams` 工具可用（用户已接入 Teams），同时检索与该会议主题及参会人相关的近期 Teams 群聊与历史会议逐字稿；若 `teams` 工具不可用，仅依据日历与邮件直接完成总结，不得报错或编造。
   - `followup_tracker`: add `"teams"` to `tool_policy["skills"]`; prompt conditionally notes: 若 `teams` 工具可用，同时检查 Teams「待我处理」队列及近期群聊中的承诺与等待回复事项，并与邮件线程交叉去重；未接入 Teams 时仅扫描邮件。
   - `meeting_scribe`: add `"teams"` to `tool_policy["skills"]`; prompt conditionally notes: 有工具时可拉取日历信息及（若 Teams 可用）`teams_meeting_transcript_get` / 会议聊天记录，以原文为准输出纪要。

---

## 8. 6-Worker `/swarm` Execution Partition (Orthogonal File Ownership)

1. **`bridge-and-library-worker`**:
   - Owns: `frontend/src/teams-bridge/**`, `src/teams/bridge_client.py`, `src/teams/attachments_library.py`, `src/teams/transcripts.py`, `frontend/src/shared/components/library/**`, `tests/teams/test_attachments_library.py` (and bridge Vitest).
2. **`mcp-and-prompts-worker`**:
   - Owns: `src/skills/builtin/teams.py`, `src/skills/docs/teams/SKILL.md`, `src/skills/registry.py`, `src/security/api_keys.py`, `src/api/routers/mcp_service.py`, `pyproject.toml`, `src/agents/agent_templates.py`, `src/contacts/profile.py`, `src/contacts/profile_prompts.py`, `src/contacts/governance.py`, `tests/mcp/`, `tests/skills/`, `tests/contacts/`.
3. **`sync-and-reports-worker`**:
   - Owns: `src/teams/sync_worker.py`, `src/teams/repository.py` (48h candidate query & digest proposal helpers only — coordinate cleanly), `src/reports/**`, `frontend/src/shared/components/agents/ReportsPage.tsx`, `tests/reports/`, `tests/teams/test_sync_worker.py`.
4. **`search-tabs-worker`**:
   - Owns: `frontend/src/shared/state/search-tab.ts`, `frontend/src/shared/components/search/**`, `frontend/src/shared/components/command/**`, `frontend/tests/components/search*` / command palette tests.
5. **`cross-domain-ui-worker`**:
   - Owns: `src/api/routers/teams.py`, `src/api/schemas/teams.py`, `frontend/src/shared/api/teams.ts`, `frontend/src/shared/components/teams/**` (`TeamsConversationList.tsx` `bg-ink-1/55 border-ink-border`, message → Matter / save-to-library actions, meeting calendar/transcript bar), `frontend/src/shared/components/matters/MatterLinkResourceModal.tsx`, `frontend/src/shared/components/contacts/**`, `frontend/src/shared/i18n/locales/{zh-CN,en-US}/`, `frontend/tests/components/teams/**`.
6. **`verifier-and-review-packager`**:
   - Runs OpenAPI regen/check, backend pytest + ruff, frontend typecheck/lint/Vitest, embedded Python + Electron ABI rebuild + `electron-builder` + Developer ID signing + `/Applications/MailAgent.app` `ditto` install + live DB check.
   - Assembles the full M0–M6 Microsoft Teams implementation review dossier (`docs/plans/msteams-integration/full-review-bundle.md` covering architecture, process topology, security floors, bridge, sync store, API, MCP/skills, AI Gateway, and UI/ecosystem linkage) and runs **independent blind reviews on GPT 6.3 Astra and Fable 5.2**, consolidating and resolving any P0/P1 findings before final sign-off.
