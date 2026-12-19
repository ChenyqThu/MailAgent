// REVIEW-LOG C-03 — thin DAO + 4 IPC handler. Reads land directly on
// better-sqlite3 (~4ms) per BACKEND-INTERFACES.md §4.3; writes (resync /
// update-flag) live in Sprint 5 behind cli_runner.
//
// Every returned object is shaped to the cli-schema contract that lives in
// docs/cli-schema/*.schema.json + shared/types/cli.gen.ts. Unit tests
// (Sprint 1.8) validate the shapes with ajv against the same schema files —
// so if the backend bumps a schema the test fails loudly, and the renderer
// types update on `pnpm gen:types`.

import type { Database, Statement } from 'better-sqlite3'

import { getDb } from '../db'
import { typedIpcHandle } from '../ipc/typedHandle'
import {
  mapLanguage,
  mapPriority,
  mapReviewStatus,
  mapSentiment,
  parseLabels
} from '@shared/lib/ai_mapping'
import type { AIFields, EmailMeta, EnrichedEmailMeta, MailboxSummary } from '@shared/api/types'
import { DRAFTS_EXCLUDE_SQL, mailboxFilterLabels } from '@shared/lib/mailboxSemantics'
import { buildEnrichedOrderBy, type EmailSortDir, type EmailSortKey } from '@shared/lib/emailSort'
import type { EmailGet_EmailRecord, MailagentEmailBody } from '@shared/types/cli.gen'
import {
  EMAIL_BODY_HTML_SOURCE_CHARS,
  EMAIL_BODY_PREVIEW_CHARS,
  EMAIL_BODY_PREVIEW_THRESHOLD_BYTES,
  previewHtml
} from '../lib/email-body-preview'

/** email get 内嵌附件项 —— 直接从 schema 生成型取, 随 email-get.schema.json 自动跟随
 *  (手抄一份字段列表就是漂移源)。**不是** attachment:list 的 12 字段形。 */
type NestedAttachment = NonNullable<EmailGet_EmailRecord['attachments']>[number]

// ---- request shapes (renderer-side mirrors shared/api/types.ts) -------------

export interface ListOpts {
  mailbox?: string
  status?: string
  sinceDate?: string
  untilDate?: string
  fromAddr?: string
  subject?: string
  isRead?: boolean
  isFlagged?: boolean
  hasNotion?: boolean
  /** Restrict to a specific set of internal_id values. 配合其他 filter
   *  叠加 (AND), 主要给 pinned-supplement / 已知 id 批量取 enriched 用. */
  internalIds?: number[]
  limit?: number
  offset?: number
  /** 列表排序键 (白名单, 见 ENRICHED_ORDER_BY)。省略 = 'date' (历史行为)。
   *  🔴 仅 `listEmailsEnriched` 消费 —— 收件箱列表面是唯一有排序 UI 的调用方;
   *  `listEmails` / `listEmailsByThread(s)` 的固定序是它们各自的契约 (见函数注释)。 */
  orderBy?: EmailSortKey
  /** 排序方向。省略 = 'desc' (date=由新到旧 / importance=由高到低 / 文本=Z→A)。 */
  sortDir?: EmailSortDir
}

export interface BodyOpts {
  /** 无 raw：SSoT 只存 raw MIME 的哈希（issue #72），哈希走 email:get 的 body.raw_mime_sha256。 */
  format?: 'markdown' | 'html'
  mode?: 'preview' | 'full'
}

// Frontend-only enriched view shapes (NOT in cli.gen.ts) live in
// `@shared/api/types` so the renderer's <EmailRow>/<AIFieldsBlock> can read
// the same TypeScript declarations without crossing the main/renderer
// boundary. See the module doc in shared/api/types.ts for the rationale.

// ---- raw row shapes (private — never leak to renderer) ----------------------

interface EmailMetadataRow {
  internal_id: number
  message_id: string | null
  thread_id: string | null
  subject: string | null
  sender: string | null
  /** v58 派生列 — `sender` 的归一裸小写地址（`email_metadata.sender_email`）。
   *  `sender` 本身**不保证是裸地址**：AppleScript 路径写的是整个 From 头
   *  `Gary W <gary.w@…>`（活库 68% 的行）。判发件人地址一律读这个列。 */
  sender_email: string | null
  sender_name: string | null
  to_addr: string | null
  cc_addr: string | null
  date_received: string | null
  mailbox: string | null
  is_read: number
  is_flagged: number
  // v9 — 邮件原生重要性（Importance / X-Priority 头部归一化）。
  is_important: number | null
  sync_status: string | null
  notion_page_id: string | null
  notion_thread_id: string | null
  sync_error: string | null
  retry_count: number | null
  snippet: string | null
}

interface EmailBodyContentRow {
  internal_id: number
  content: string | null
  body_size_bytes: number | null
  fetched_at: number | null
  fetched_source: string | null
}

interface AttachmentRow {
  id: number
  internal_id: number
  filename: string
  size_bytes: number | null
  content_type: string | null
  is_inline: number | null
  content_id: string | null
  sha256: string | null
  derived_from: number | null
  derived_format: string | null
  notion_file_id: string | null
  notion_block_id: string | null
  local_path: string | null
}

// ---- shaping helpers --------------------------------------------------------

const SYNC_STATUSES = new Set([
  'pending',
  'fetch_failed',
  'synced',
  'failed',
  'skipped',
  'dead_letter',
  'deleted'
])

// EmailGet_EmailRecord declares sync_status as required (string | null), while
// EmailMeta leaves it optional. Pick the stricter shape so the
// DAO never returns `undefined` — the list shape is a superset and remains
// assignable.
type SyncStatus = EmailGet_EmailRecord['sync_status']

function asBool(n: number | null | undefined): boolean {
  return n === 1
}

function asSyncStatus(s: string | null): SyncStatus {
  if (s === null) return null
  return SYNC_STATUSES.has(s) ? (s as SyncStatus) : null
}

function notionUrl(pageId: string | null): string | null {
  // The full workspace URL prefix is private; the bare /<pageid_no_dashes>
  // form Notion resolves into the user's correct workspace post-login is
  // good enough for "open in browser" UX. Sprint 6 SettingsPage can pin a
  // workspace-scoped prefix when the user supplies one.
  if (!pageId) return null
  return `https://www.notion.so/${pageId.replace(/-/g, '')}`
}

function shapeListItem(row: EmailMetadataRow): EmailMeta {
  return {
    internal_id: row.internal_id,
    message_id: row.message_id,
    thread_id: row.thread_id,
    subject: row.subject ?? '',
    sender: row.sender ?? '',
    // v58 派生列 (task 08-14 WP-5) —— 前端唯一该拿来「判发件人地址」的字段。
    // `sender` 保留原样是因为 parseSender / EmailHitRow 靠它取显示名。
    sender_email: row.sender_email ?? null,
    sender_name: row.sender_name,
    // to_addr 早就在 LIST_COLS 里 SELECT 了，只是从没投影出来 —— 列表面的
    // 「收件人是我」筛选轴要它 (email_views.py::_shape_list_item 同步镜像)。
    to_addr: row.to_addr,
    date_received: row.date_received,
    mailbox: row.mailbox,
    is_read: asBool(row.is_read),
    is_flagged: asBool(row.is_flagged),
    sync_status: asSyncStatus(row.sync_status),
    notion_page_id: row.notion_page_id,
    notion_url: notionUrl(row.notion_page_id),
    snippet: row.snippet
  }
}

// email get 内嵌附件 = 11 字段, **不含** internal_id —— 对齐 email-get.schema.json 的
// attachments.items 与 Python wire.attachment_to_dict 的默认形 (后者在 wire.py 注释
// gotcha #1 里是有意决定, 且被 tests/cli/test_wire_parity.py 钉死)。内嵌位置上
// internal_id 是纯冗余 (恒 == 记录自身的 internal_id); 真正需要它的是独立的
// attachment:list 面, 那条路径有自己的 shaper (handlers/attachment.ts:34)。
function shapeNestedAttachment(row: AttachmentRow): NestedAttachment {
  return {
    id: row.id,
    filename: row.filename,
    size_bytes: row.size_bytes,
    content_type: row.content_type,
    is_inline: asBool(row.is_inline),
    content_id: row.content_id,
    sha256: row.sha256,
    derived_from: row.derived_from,
    derived_format: row.derived_format,
    notion_file_id: row.notion_file_id,
    notion_block_id: row.notion_block_id
  }
}

function shapeFullRecord(
  meta: EmailMetadataRow,
  attachments: AttachmentRow[],
  meetingInvite: boolean
): EmailGet_EmailRecord {
  return {
    internal_id: meta.internal_id,
    message_id: meta.message_id,
    thread_id: meta.thread_id,
    subject: meta.subject ?? '',
    sender: meta.sender ?? '',
    sender_name: meta.sender_name,
    to_addr: meta.to_addr ?? '',
    cc_addr: meta.cc_addr ?? '',
    date_received: meta.date_received,
    mailbox: meta.mailbox ?? '',
    is_read: asBool(meta.is_read),
    is_flagged: asBool(meta.is_flagged),
    // Python wire.meta_to_dict(include_important=True) 同款 —— 两侧都是「非空 bool，
    // NULL/0 → false」(Python bool(row[...]) / 这里 asBool)。漏投影时 EmailDetail 的
    // ❗ 徽标永不渲染、draft-edit 静默丢高重要性 (2026-07-27 审计)。
    is_important: asBool(meta.is_important),
    sync_status: asSyncStatus(meta.sync_status),
    notion_page_id: meta.notion_page_id,
    notion_thread_id: meta.notion_thread_id,
    notion_url: notionUrl(meta.notion_page_id),
    sync_error: meta.sync_error,
    retry_count: meta.retry_count ?? 0,
    body: null,
    attachments: attachments.map(shapeNestedAttachment),
    has_meeting_invite: meetingInvite
  }
}

// ---- DAO --------------------------------------------------------------------

// 草稿排除谓词 —— issue #42 起单源 @shared/lib/mailboxSemantics（IS NULL 豁免
// 语义注释随迁）。线程兄弟查询 + 未指定 mailbox 的列表都用它。

interface WhereBuild {
  sql: string
  params: unknown[]
}

function buildListWhere(opts: ListOpts): WhereBuild {
  const clauses: string[] = []
  const params: unknown[] = []
  if (opts.mailbox) {
    // 内建视图 canonical → 变体全集 IN(...); 自定义文件夹名 → 单元素 = 精确匹配
    // (展开语义单源 mailboxSemantics.mailboxFilterLabels, 含已知取舍说明)。
    // serve-api email_views.py::_build_enriched_where 同款镜像。
    const labels = mailboxFilterLabels(opts.mailbox)
    clauses.push(`mailbox IN (${labels.map(() => '?').join(', ')})`)
    params.push(...labels)
  } else {
    // 未指定 mailbox (= 「所有邮件」/ 跨邮箱视图) 排除草稿：未发出的内容
    // 不混入邮件流（用户验收）。要草稿就显式 mailbox='草稿箱'（草稿箱视图）。
    // serve-api email_views.py 同语义镜像。
    clauses.push(DRAFTS_EXCLUDE_SQL)
  }
  if (opts.status) {
    clauses.push('sync_status = ?')
    params.push(opts.status)
  }
  if (opts.sinceDate) {
    clauses.push('date_received >= ?')
    params.push(opts.sinceDate)
  }
  if (opts.untilDate) {
    clauses.push('date_received <= ?')
    params.push(opts.untilDate)
  }
  if (opts.fromAddr) {
    clauses.push('sender LIKE ?')
    params.push(`%${opts.fromAddr}%`)
  }
  if (opts.subject) {
    clauses.push('subject LIKE ?')
    params.push(`%${opts.subject}%`)
  }
  if (opts.isRead !== undefined) {
    clauses.push('is_read = ?')
    params.push(opts.isRead ? 1 : 0)
  }
  if (opts.isFlagged !== undefined) {
    clauses.push('is_flagged = ?')
    params.push(opts.isFlagged ? 1 : 0)
  }
  if (opts.hasNotion !== undefined) {
    clauses.push(opts.hasNotion ? 'notion_page_id IS NOT NULL' : 'notion_page_id IS NULL')
  }
  if (opts.internalIds && opts.internalIds.length > 0) {
    // 实测 pinned 数量 < 100, 远低于 SQLite 默认 999 param cap. 真的超了
    // better-sqlite3 会抛, 调用方截断.
    const placeholders = opts.internalIds.map(() => '?').join(',')
    clauses.push(`internal_id IN (${placeholders})`)
    params.push(...opts.internalIds)
  }
  const sql = clauses.length === 0 ? '' : 'WHERE ' + clauses.join(' AND ')
  return { sql, params }
}

const LIST_COLS = `
    internal_id, message_id, thread_id, subject, sender, sender_email, sender_name,
    to_addr, cc_addr, date_received, mailbox, is_read, is_flagged,
    is_important,
    sync_status, notion_page_id, notion_thread_id, sync_error, retry_count,
    snippet
`

const ATTACHMENT_COLS = `
    id, internal_id, filename, size_bytes, content_type, is_inline,
    content_id, sha256, derived_from, derived_format,
    notion_file_id, notion_block_id, local_path
`

// Statement cache — better-sqlite3 prepared statements amortize parse cost
// across calls. We index by SQL text rather than fingerprinting opts, so the
// `WHERE … AND …` permutations from list() each get their own cache slot.
const stmtCache = new Map<string, Statement>()

function prep(db: Database, sql: string): Statement {
  const hit = stmtCache.get(sql)
  if (hit) return hit
  const stmt = db.prepare(sql)
  stmtCache.set(sql, stmt)
  return stmt
}

/**
 * Sprint 3 §2.3 — sibling list for the Thread sidebar. Cheap SQL on the
 * existing `thread_id` index; we deliberately don't join `email_body` /
 * `llm_processing` because the sidebar only renders the metadata stripe.
 * Ascending date order so the conversation reads top-to-bottom (mockup
 * §sidebar).
 */
export function listEmailsByThread(threadId: string | null | undefined): EmailMeta[] {
  if (typeof threadId !== 'string' || threadId.length === 0) return []
  const db = getDb()
  const rows = prep(
    db,
    `SELECT ${LIST_COLS}
       FROM email_metadata
      WHERE thread_id = ?
        AND ${DRAFTS_EXCLUDE_SQL}
      ORDER BY date_received ASC NULLS LAST, internal_id ASC`
  ).all(threadId) as EmailMetadataRow[]
  return rows.map(shapeListItem)
}

/**
 * Batch sibling fetch — ONE SQL for many thread_ids, replacing the
 * per-thread fan-out the renderer used to fire (EmailList kicked one IPC +
 * one query per visible thread; 800 rows → hundreds of round-trips
 * serialised on the main process, the dominant source of list-scroll jank).
 * Returns a map keyed by thread_id with the SAME ascending date order /
 * shape as listEmailsByThread, so the renderer's supplement-merge logic is
 * unchanged. Unknown / empty ids are dropped; threads with no rows are
 * simply absent from the map.
 */
export function listEmailsByThreads(
  threadIds: ReadonlyArray<string> | null | undefined
): Record<string, EmailMeta[]> {
  if (!Array.isArray(threadIds)) return {}
  // De-dupe + drop empties — don't trust the caller to pre-clean; keeps the
  // IN(...) placeholder count tight and the statement-cache slots bounded.
  const ids = Array.from(
    new Set(threadIds.filter((t): t is string => typeof t === 'string' && t.length > 0))
  )
  if (ids.length === 0) return {}
  const db = getDb()
  const placeholders = ids.map(() => '?').join(',')
  const rows = prep(
    db,
    `SELECT ${LIST_COLS}
       FROM email_metadata
      WHERE thread_id IN (${placeholders})
        AND ${DRAFTS_EXCLUDE_SQL}
      ORDER BY thread_id ASC, date_received ASC NULLS LAST, internal_id ASC`
  ).all(...ids) as EmailMetadataRow[]
  const out: Record<string, EmailMeta[]> = {}
  for (const row of rows) {
    const item = shapeListItem(row)
    const tid = item.thread_id
    if (tid === null || tid === undefined || tid === '') continue
    ;(out[tid] ??= []).push(item)
  }
  return out
}

export function listEmails(opts: ListOpts): EmailMeta[] {
  const db = getDb()
  const where = buildListWhere(opts)
  // 前端 EmailList.MAX_PAGES * PAGE_SIZE = 3000, backend cap 必须 ≥ 它,
  // 否则 fetchLimit > 500 后 backend 截到 500 → all.length < fetchLimit
  // → reachedEnd 误判 true → 滚到底不再触发分页. SQLite 拿 3000 行 ~50ms,
  // IPC 序列化 ~100-200ms, 仍可接受.
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 3000)
  const offset = Math.max(opts.offset ?? 0, 0)
  const sql = `SELECT ${LIST_COLS}
               FROM email_metadata
               ${where.sql}
               ORDER BY date_received DESC NULLS LAST, internal_id DESC
               LIMIT ? OFFSET ?`
  const rows = prep(db, sql).all(...where.params, limit, offset) as EmailMetadataRow[]
  return rows.map(shapeListItem)
}

export function getEmail(internalId: number): EmailGet_EmailRecord | null {
  const db = getDb()
  const meta = prep(db, `SELECT ${LIST_COLS} FROM email_metadata WHERE internal_id = ?`).get(
    internalId
  ) as EmailMetadataRow | undefined
  if (!meta) return null
  const attachments = prep(
    db,
    `SELECT ${ATTACHMENT_COLS} FROM email_attachment WHERE internal_id = ? ORDER BY id ASC`
  ).all(internalId) as AttachmentRow[]
  return shapeFullRecord(meta, attachments, hasMeetingInvite(db, internalId))
}

/** 与 Python EmailRepository.has_meeting_invite 同口径：email_meeting 有映射行；没有这张表按 false。 */
function hasMeetingInvite(db: Database, internalId: number): boolean {
  try {
    return (
      prep(db, 'SELECT 1 FROM email_meeting WHERE internal_id = ?').get(internalId) !== undefined
    )
  } catch {
    return false
  }
}

export function getEmailBody(
  internalId: number,
  format: BodyOpts['format'] = 'markdown',
  mode: BodyOpts['mode'] = 'full'
): MailagentEmailBody['data'] | null {
  const db = getDb()
  // IPC args are not type-checked at runtime: anything but 'html' (incl. a legacy 'raw') reads
  // markdown and is reported as markdown — never the raw_mime_sha256 column (issue #72).
  const fmt: 'markdown' | 'html' = format === 'html' ? 'html' : 'markdown'
  const column = fmt === 'html' ? 'body_html' : 'body_markdown'
  const previewChars = fmt === 'html' ? EMAIL_BODY_HTML_SOURCE_CHARS : EMAIL_BODY_PREVIEW_CHARS
  const contentSql =
    mode === 'preview'
      ? `CASE WHEN body_size_bytes > ? THEN substr(${column}, 1, ?) ELSE ${column} END`
      : column
  const params =
    mode === 'preview'
      ? [EMAIL_BODY_PREVIEW_THRESHOLD_BYTES, previewChars, internalId]
      : [internalId]
  const row = prep(
    db,
    `SELECT internal_id, ${contentSql} AS content, body_size_bytes, fetched_at, fetched_source
       FROM email_body WHERE internal_id = ?`
  ).get(...params) as EmailBodyContentRow | undefined
  if (!row) return null
  const truncated =
    mode === 'preview' && (row.body_size_bytes ?? 0) > EMAIL_BODY_PREVIEW_THRESHOLD_BYTES
  const content =
    truncated && fmt === 'html' && row.content ? previewHtml(row.content) : row.content
  return {
    internal_id: internalId,
    format: fmt,
    content,
    size_bytes: row.body_size_bytes ?? 0,
    truncated,
    fetched_at: row.fetched_at,
    fetched_source: row.fetched_source
  }
}

// ---- Enriched list + mailbox + AI fields (renderer-only views) -------------

interface EnrichedRow extends EmailMetadataRow {
  snippet: string | null
  lang_raw: string | null
  priority_raw: string | null
  action_raw: string | null
  category_raw: string | null
  attach_count: number | null
  // Sprint 15 D 块: Notion Processing Status 镜像 (CLI email flag 写, 反向
  // handler 也维护). EmailRow 用它判断 'done' 三态显示, 不再依赖 sync_status.
  processing_status: string | null
  llm_status: string | null
}

interface MailboxRow {
  mailbox: string | null
  total: number
  unread: number
  flagged: number
  failed: number
}

interface AIFieldsRow extends EmailMetadataRow {
  processing_status: string | null
  labels_json: string | null
  llm_status: string | null
  llm_model: string | null
  // 08-31 — 团队页预处理执行详情（与 serve-api `_shape_ai_fields` 同一组列）。
  llm_latency_ms: number | null
  llm_input_tokens: number | null
  llm_output_tokens: number | null
  llm_retry_count: number | null
  llm_last_error: string | null
}

// Selecting the same metadata columns as LIST_COLS but qualified to the
// `m.` alias (the LEFT JOINs make bare names ambiguous). Plus the join-
// derived extras. `is_inline = 0` keeps the user-visible attachment count
// honest — cid: inline images shouldn't bump the paperclip counter;
// derived docx→pdf siblings are user-visible so they stay in.
const ENRICHED_LIST_COLS = `
    m.internal_id, m.message_id, m.thread_id, m.subject, m.sender, m.sender_email,
    m.sender_name,
    m.to_addr, m.cc_addr, m.date_received, m.mailbox, m.is_read, m.is_flagged,
    m.is_important,
    m.sync_status, m.notion_page_id, m.notion_thread_id, m.sync_error, m.retry_count,
    m.processing_status
`

// CASE WHEN json_valid(...) 守卫: labels_json 在罕见场景下会是 malformed JSON
// (LLM 输出超长被截断 / 写入路径异常), SQLite json_extract 遇到非法值会抛
// "malformed JSON" 整个 query 失败 → listEnriched 整页崩, 前端永远拉不到数据.
// 加 json_valid 包一层, 非法 row 返回 NULL (该行 AI 字段空着, 但不影响其他行).
const ENRICHED_EXTRA_COLS = `
    -- v33: snippet 去规范化在 email_metadata，列表不再 JOIN / 读取 email_body blob。
    m.snippet,
    CASE WHEN json_valid(l.labels_json) THEN json_extract(l.labels_json, '$.language')   END AS lang_raw,
    -- v14: priority / action_type 走主表列 (走索引) + COALESCE fallback labels_json
    -- 兼容存量未 backfill 邮件. 全量 backfill 后 json_extract 路径可退役.
    COALESCE(m.ai_priority,
      CASE WHEN json_valid(l.labels_json) THEN json_extract(l.labels_json, '$.priority') END
    ) AS priority_raw,
    COALESCE(m.ai_action,
      CASE WHEN json_valid(l.labels_json) THEN json_extract(l.labels_json, '$.action_type') END
    ) AS action_raw,
    CASE WHEN json_valid(l.labels_json) THEN json_extract(l.labels_json, '$.category')   END AS category_raw,
    -- Sprint 16 perf: attach_count 改 LEFT JOIN 聚合 (之前用相关子查询, 每行
    -- 一次全表扫描; 500 行 → 500 次扫). 配合 v11 的 (internal_id, is_inline)
    -- 索引, listEnriched 整体延迟从 ~200-500ms 降到 ~10-30ms.
    COALESCE(a.attach_count, 0) AS attach_count,
    -- 08-31: llm_processing.status 原始值透传。列表面此前只出 labels 派生字段 ⇒
    -- status='failed' 的行（没有 labels）与「从没跑过」分不出来，失败的预处理在
    -- 团队页记录列里根本看不见。与 serve-api list_enriched 的 llm_status 同源。
    l.status AS llm_status
`

function buildEnrichedWhere(opts: ListOpts): WhereBuild {
  const { sql, params } = buildListWhere(opts)
  if (sql.length === 0) return { sql, params }
  // Re-qualify every bare column reference to the `m.` alias so the JOIN
  // doesn't trip on ambiguous columns. Cheap regex — no SQL injection
  // surface because every clause comes from buildListWhere().
  const qualified = sql.replace(
    /\b(mailbox|sync_status|date_received|sender|subject|is_read|is_flagged|notion_page_id|internal_id)\b/g,
    'm.$1'
  )
  return { sql: qualified, params }
}

function shapeEnrichedItem(row: EnrichedRow): EnrichedEmailMeta {
  return {
    ...shapeListItem(row),
    // v9 — 邮件原生 Importance/X-Priority 头部归一化（reader._parse_importance），
    // 给 EmailRow 的 ❗ 角标用，不再从 ai_priority 推断。
    is_important: asBool(row.is_important),
    snippet: row.snippet,
    lang: mapLanguage(row.lang_raw),
    ai_priority: mapPriority(row.priority_raw),
    ai_action: row.action_raw ?? null,
    // LLM CATEGORY_ENUM literal (e.g. "💼 产品管理"); pass through verbatim so
    // the filter popover can match against the same string the LLM emitted.
    ai_category: row.category_raw ?? null,
    attach_count: row.attach_count ?? 0,
    // Sprint 15 D 块: Notion Processing Status 镜像. EmailRow 用它判 done 三态.
    processing_status: row.processing_status ?? null,
    llm_status: row.llm_status ?? null
  }
}

export function listEmailsEnriched(opts: ListOpts): EnrichedEmailMeta[] {
  const db = getDb()
  const where = buildEnrichedWhere(opts)
  // 渲染层视图永不显示 skipped 邮件 — 两类: ① 发件箱里 AppleScript 时代
  // sent-box-unreachable 降级的遗留行 (davmail cutover 后发件箱不再同步,
  // 这些是陈旧死数据); ② 收件箱 pre-SYNC_START_DATE 日期过滤行。listMailboxes
  // 计数 SQL 同样 `sync_status != 'skipped'` (见该函数 + line 注释), 这里对齐
  // 避免「sidebar badge 358 但列表显示 1288」的口径错位 (用户反馈发件箱过滤不对)。
  // 仅当调用方没显式查某个 status 时附加, 保留显式 status 查询 (含查 skipped) 原义。
  const skippedGuard =
    opts.status === undefined
      ? where.sql.length === 0
        ? "WHERE m.sync_status != 'skipped'"
        : `${where.sql} AND m.sync_status != 'skipped'`
      : where.sql
  // 前端 EmailList.MAX_PAGES * PAGE_SIZE = 3000, backend cap 必须 ≥ 它,
  // 否则 fetchLimit > 500 后 backend 截到 500 → all.length < fetchLimit
  // → reachedEnd 误判 true → 滚到底不再触发分页. SQLite 拿 3000 行 ~50ms,
  // IPC 序列化 ~100-200ms, 仍可接受.
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 3000)
  const offset = Math.max(opts.offset ?? 0, 0)
  const sql = `SELECT ${ENRICHED_LIST_COLS}, ${ENRICHED_EXTRA_COLS}
               FROM email_metadata m
               LEFT JOIN llm_processing l ON l.internal_id = m.internal_id
               LEFT JOIN (
                 SELECT internal_id, COUNT(*) AS attach_count
                 FROM email_attachment WHERE is_inline = 0
                 GROUP BY internal_id
               ) a ON a.internal_id = m.internal_id
               ${skippedGuard}
               ORDER BY ${buildEnrichedOrderBy(opts.orderBy, opts.sortDir)}
               LIMIT ? OFFSET ?`
  const rows = prep(db, sql).all(...where.params, limit, offset) as EnrichedRow[]
  return rows.map(shapeEnrichedItem)
}

export function listMailboxes(): MailboxSummary[] {
  const db = getDb()
  const rows = prep(
    db,
    // Sprint 10 user-acceptance follow-up — added `flagged` + `failed` counts
    // so the Sidebar virtual entries ("已标旗" / "Failed") can show live
    // numbers instead of hardcoded zero. Excludes `skipped` from total so
    // headcounts match what the EmailList actually displays.
    `SELECT mailbox,
            COUNT(*) AS total,
            SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread,
            SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged,
            SUM(CASE WHEN sync_status IN ('failed', 'dead_letter') THEN 1 ELSE 0 END) AS failed
       FROM email_metadata
      WHERE mailbox IS NOT NULL AND mailbox != ''
        AND sync_status != 'skipped'
      GROUP BY mailbox
      ORDER BY total DESC`
  ).all() as MailboxRow[]
  return rows
    .filter(
      (r): r is MailboxRow & { mailbox: string } => r.mailbox !== null && r.mailbox.length > 0
    )
    .map((r) => ({
      mailbox: r.mailbox,
      total: r.total ?? 0,
      unread: r.unread ?? 0,
      flagged: r.flagged ?? 0,
      failed: r.failed ?? 0
    }))
}

export function getAIFields(internalId: number): AIFields | null {
  const db = getDb()
  const row = prep(
    db,
    // 08-31 改用具名参数：这里已有 4 个相关子查询，再补 5 列耗时/token/重试/错误
    // （团队页预处理执行详情，与 serve-api `_shape_ai_fields` 同一组）就是 10 个
    // 重复的位置参数，具名绑定一处即可。
    `SELECT ${LIST_COLS},
            processing_status,
            (SELECT labels_json   FROM llm_processing WHERE internal_id = @id) AS labels_json,
            (SELECT status        FROM llm_processing WHERE internal_id = @id) AS llm_status,
            (SELECT model         FROM llm_processing WHERE internal_id = @id) AS llm_model,
            (SELECT latency_ms    FROM llm_processing WHERE internal_id = @id) AS llm_latency_ms,
            (SELECT input_tokens  FROM llm_processing WHERE internal_id = @id) AS llm_input_tokens,
            (SELECT output_tokens FROM llm_processing WHERE internal_id = @id) AS llm_output_tokens,
            (SELECT retry_count   FROM llm_processing WHERE internal_id = @id) AS llm_retry_count,
            (SELECT last_error    FROM llm_processing WHERE internal_id = @id) AS llm_last_error
       FROM email_metadata
      WHERE internal_id = @id`
  ).get({ id: internalId }) as AIFieldsRow | undefined
  if (!row) return null
  const labels = parseLabels(row.labels_json)
  // labels_json fields we promote — see ai_mapping.ts module doc for the
  // schema-vs-reality mismatch on `sentiment`.
  const priorityRaw = labels && typeof labels.priority === 'string' ? labels.priority : null
  const actionRaw = labels && typeof labels.action_type === 'string' ? labels.action_type : null
  const sentimentRaw = labels && typeof labels.sentiment === 'string' ? labels.sentiment : null
  return {
    internal_id: row.internal_id,
    processing_status: row.processing_status ?? null,
    mailbox: row.mailbox ?? null,
    is_read: asBool(row.is_read),
    is_flagged: asBool(row.is_flagged),
    ai_priority: mapPriority(priorityRaw),
    ai_action: actionRaw,
    ai_review_status: mapReviewStatus(row.llm_status),
    sentiment: mapSentiment(sentimentRaw),
    // AI 模型/来源标识来自 llm_processing.model 列 (如 'claude-sonnet-4-6' /
    // 'external:notion'), 不在 labels_json — 头部右侧用它显示来源。
    ai_model: row.llm_model ?? null,
    labels_raw: labels,
    llm_status: row.llm_status ?? null,
    latency_ms: row.llm_latency_ms ?? null,
    input_tokens: row.llm_input_tokens ?? null,
    output_tokens: row.llm_output_tokens ?? null,
    retry_count: row.llm_retry_count ?? null,
    last_error: row.llm_last_error ?? null
  }
}

// ---- Pin (v8) read path — front-end "置顶" persistence -------------------
//
// SQLite is the source of truth (CLI writes via `mailagent email pin/unpin`
// in write_ops.ts; pm2 mail-sync never touches is_pinned, so there is no
// race). The renderer can SELECT directly through better-sqlite3 since
// the connection is readonly — that path is fast and avoids forking a
// `mailagent email list-pinned` subprocess on every 10s refetch.

interface PinRow {
  internal_id: number
}

export function listPinnedEmailIds(): number[] {
  const db = getDb()
  const rows = prep(
    db,
    `SELECT internal_id FROM email_metadata
      WHERE is_pinned = 1
      ORDER BY pinned_at DESC, internal_id DESC`
  ).all() as PinRow[]
  return rows.map((r) => r.internal_id)
}

// ---- IPC wiring -------------------------------------------------------------

export function registerEmailHandlers(): void {
  typedIpcHandle('email:list', (_evt, opts: ListOpts = {}) => listEmails(opts ?? {}))
  typedIpcHandle('email:listEnriched', (_evt, opts: ListOpts = {}) =>
    listEmailsEnriched(opts ?? {})
  )
  typedIpcHandle('email:listMailboxes', () => listMailboxes())
  typedIpcHandle('email:aiFields', (_evt, internalId: number) => {
    if (!Number.isInteger(internalId) || internalId < 0) {
      throw new TypeError(`email:aiFields expected non-negative integer, got ${String(internalId)}`)
    }
    return getAIFields(internalId)
  })
  typedIpcHandle('email:get', (_evt, internalId: number) => {
    if (!Number.isInteger(internalId) || internalId < 0) {
      throw new TypeError(`email:get expected non-negative integer, got ${String(internalId)}`)
    }
    return getEmail(internalId)
  })
  typedIpcHandle('email:body', (_evt, internalId: number, opts: BodyOpts = {}) => {
    if (!Number.isInteger(internalId) || internalId < 0) {
      throw new TypeError(`email:body expected non-negative integer, got ${String(internalId)}`)
    }
    return getEmailBody(internalId, opts?.format ?? 'markdown', opts?.mode ?? 'full')
  })
  typedIpcHandle('email:listByThread', (_evt, threadId: string | null) =>
    listEmailsByThread(threadId)
  )
  typedIpcHandle('email:listByThreads', (_evt, threadIds: string[] | null) =>
    listEmailsByThreads(threadIds)
  )
  // v8 — listPinnedIds is a readonly SQLite SELECT, wired here. The
  // write path (email:pin / email:unpin) lives in write_ops.ts and forks
  // the `mailagent email pin / unpin` CLI per the renderer-readonly rule
  // (db.ts comment / REVIEW-LOG C-05).
  typedIpcHandle('email:listPinnedIds', () => listPinnedEmailIds())
}
