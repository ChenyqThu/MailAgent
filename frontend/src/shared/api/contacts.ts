// 通讯录 REST client（task 08-13 WP2）。照 api/matters.ts 的工厂形状：
// `createContactsApi(baseUrl)`，请求走 shared/api/http_client 的 envelope 解包。
// 🔴 刻意比 matters 薄：contacts 写面无 version CAS / mutation 幂等信封（主 session
// 裁决），body 就是各端点的字面形状。

import { request } from './http_client'
import type {
  ContactAgentHistoryResponse,
  ContactAgentRunResult,
  ContactAgentStatus,
  ContactBackfillProgress,
  ContactProfileDailySummary,
  ContactDetailDto,
  ContactFunction,
  ContactHideResult,
  ContactKind,
  ContactKindResult,
  ContactListResponse,
  ContactMailDirection,
  ContactMailsResponse,
  ContactMattersResponse,
  ContactLockableField,
  ContactManagerResult,
  ContactMergeBody,
  ContactMergeResult,
  ContactMergeUndoResult,
  ContactPatchBody,
  ContactPatchResponse,
  ContactProfileSuggestionField,
  ContactResolveResponse,
  ContactSelfResult,
  ContactSeniority,
  ContactSort,
  ContactSuggestionAdoptResult,
  ContactSuggestionBulkAction,
  ContactSuggestionBulkReopenResult,
  ContactSuggestionBulkResult,
  ContactSuggestionIgnoreResult,
  ContactSuggestionReopenResult,
  ContactSuggestionListResponse,
  ContactSuggestionStatus,
  ContactView
} from './types/contact'

function segment(value: string | number): string {
  return encodeURIComponent(String(value))
}

/** `POST /contacts/{id}/profile/refresh` 的 202 载荷。`started=false` = 已有一轮在跑
 *  （幂等，不重复排任务）。 */
export interface ContactProfileRefreshResult {
  contact_id: number
  status: 'running'
  started: boolean
}

export interface ContactsApi {
  list(options?: {
    view?: ContactView
    q?: string
    sort?: ContactSort
    /** WP4 (⌘K「人」组): 排序后截断 items; total 仍为全量命中数（「+n more」）。 */
    limit?: number
    /** keyset 游标（上一页的 `next_cursor` 原样回传）。不传 `limit` 时服务端一次给全，
     *  没有游标可翻 —— 契约 additive，老调用方一字不改。 */
    cursor?: string
  }): Promise<ContactListResponse>
  get(contactId: number): Promise<ContactDetailDto>
  /** WP4 互链: 批量精确解析（键 = 原输入串, null = 不在库）。上限 100。 */
  resolve(emails: string[]): Promise<ContactResolveResponse>
  listMails(
    contactId: number,
    options?: { direction?: ContactMailDirection; cursor?: string; limit?: number }
  ): Promise<ContactMailsResponse>
  listMatters(contactId: number): Promise<ContactMattersResponse>
  patch(contactId: number, body: ContactPatchBody): Promise<ContactPatchResponse>
  setLock(
    contactId: number,
    field: ContactLockableField,
    locked: boolean
  ): Promise<{ locks: Partial<Record<ContactLockableField, number>> }>
  /** `hiddenAt` 只在撤销「取消隐藏」时传：写回当初的隐藏时间。 */
  hide(contactId: number, hidden: boolean, hiddenAt?: number): Promise<ContactHideResult>
  /** 改判会锁定类型。`lockedAt` 只在撤销时传，写回原来的锁定状态（null = 没锁）。 */
  setKind(
    contactId: number,
    kind: ContactKind,
    lockedAt?: number | null
  ): Promise<ContactKindResult>
  setSelf(contactId: number, isSelf: boolean): Promise<ContactSelfResult>
  /** WP5 组织关系: 指定/解除上级 (null = 解除)。🔒 只存一侧 —— 「添加下级」=
   *  对下级那行调本方法。`src` 默认 'manual'，只在撤销时传旧值。成功返回本人详情。 */
  setManager(
    contactId: number,
    managerContactId: number | null,
    src?: 'manual' | 'auto'
  ): Promise<ContactManagerResult>
  setPrimaryEmail(contactId: number, email: string): Promise<{ primary_email: string }>
  setEmailFormer(
    contactId: number,
    email: string,
    former: boolean
  ): Promise<{ email: string; former: boolean }>
  /** 人级合并 (WP3)：contactId = winner (保留方)。成功返回 winner 详情 + 合并记录 id。 */
  merge(contactId: number, body: ContactMergeBody): Promise<ContactMergeResult>
  /** 撤销一次合并。合并后相关记录又改过 → 409，错误的 `data.reasons` 写明是哪几类。 */
  undoMerge(mergeId: number): Promise<ContactMergeUndoResult>
  /** WP6 手动生成画像 → 202。重复点击幂等 (已 running 返回 started:false)；
   *  画像 flag off → E_DISABLED；墓碑 → E_CONTACT_MERGED (403)。 */
  refreshProfile(contactId: number): Promise<ContactProfileRefreshResult>
  /** WP6 采纳建议值：写入身份字段 **并落锁**。成功返回完整详情。 */
  adoptProfileSuggestion(
    contactId: number,
    field: ContactProfileSuggestionField,
    value: string
  ): Promise<ContactDetailDto>
  /** WP6 忽略建议值：只写进 `ignored_suggestions`（本轮消失，下轮画像可能再提）。 */
  ignoreProfileSuggestion(
    contactId: number,
    field: ContactProfileSuggestionField
  ): Promise<ContactDetailDto>
  /** 撤销「忽略」：这个字段的建议回到画像卡上。 */
  reopenProfileSuggestion(
    contactId: number,
    field: ContactProfileSuggestionField
  ): Promise<ContactDetailDto>
  backfillProgress(): Promise<ContactBackfillProgress>
  /** WP7 治理队列。默认 `pending` 倒序 keyset；`blocked` 要单独取一次（服务端只收
   *  单个 status，pending 与 blocked 拿不到一起）。 */
  listSuggestions(options?: {
    status?: ContactSuggestionStatus
    limit?: number
    cursor?: string
  }): Promise<ContactSuggestionListResponse>
  /** WP7 采纳。🔴 被不变量守卫拦下 = **错误信封**（那一行已提交成 `blocked`，见
   *  `governance.adopt_suggestion` 的 except 分支 + router 的 `raise APIError`）——
   *  调用方 catch 后失效队列，那条会从 `blocked` 列表里读回来。 */
  adoptSuggestion(suggestionId: number): Promise<ContactSuggestionAdoptResult>
  ignoreSuggestion(suggestionId: number): Promise<ContactSuggestionIgnoreResult>
  /** 「忽略」和撤销合并的反向操作：建议回到待审队列。只收已忽略的建议和已采纳的合并建议；
   *  同一条建议已经又在队列里时 409 E_CONFLICT。 */
  reopenSuggestion(suggestionId: number): Promise<ContactSuggestionReopenResult>
  /** WP7 整批处置。🔴 **不传 id** —— 范围是服务端全量 pending（队列是分页的，按已加载页
   *  做只会清一半积压）。HTTP 恒 200：merge 类进 `skipped`、被守卫拦下的进 `blocked`，
   *  没做完的条数看 `remaining`。 */
  bulkResolveSuggestions(
    action: ContactSuggestionBulkAction,
    options?: { includeMerge?: boolean }
  ): Promise<ContactSuggestionBulkResult>
  /** 撤销整批忽略：把整批忽略返回的 `ignored_ids` 原样传回。逐条放回，放不回的进 `failed`。 */
  bulkReopenSuggestions(ids: number[]): Promise<ContactSuggestionBulkReopenResult>
  /** WP7「现在跑一次」。只入队（幂等：当天同一个 Idempotency-Key + 已有 queued/running
   *  则 `coalesced:true`），不等扫描结束。 */
  runAgentScan(): Promise<ContactAgentRunResult>
  agentStatus(): Promise<ContactAgentStatus>
  /** v2 工作台「运行」tab 的治理扫描历史（最近 N 轮，默认 10）。 */
  agentHistory(options?: { limit?: number }): Promise<ContactAgentHistoryResponse>
  /** v2 工作台「运行」tab 的画像批处理只读镜子（另一个 agent 行的今日汇总）。 */
  profileDailySummary(): Promise<ContactProfileDailySummary>
}

// re-export 常用类型给消费方（列表/详情组件不必逐个去 types/contact 拿）。
export type {
  ContactFunction,
  ContactKind,
  ContactSeniority,
  ContactSort,
  ContactView,
  ContactMailDirection,
  ContactLockableField
}

export function createContactsApi(baseUrl: string): ContactsApi {
  return {
    list(options = {}) {
      return request(baseUrl, 'GET', '/contacts', {
        query: {
          view: options.view,
          q: options.q,
          sort: options.sort,
          limit: options.limit,
          cursor: options.cursor
        }
      })
    },
    get(contactId) {
      return request(baseUrl, 'GET', `/contacts/${segment(contactId)}`)
    },
    resolve(emails) {
      return request(baseUrl, 'POST', '/contacts/resolve', { body: { emails } })
    },
    listMails(contactId, options = {}) {
      return request(baseUrl, 'GET', `/contacts/${segment(contactId)}/mails`, {
        query: { direction: options.direction, cursor: options.cursor, limit: options.limit }
      })
    },
    listMatters(contactId) {
      return request(baseUrl, 'GET', `/contacts/${segment(contactId)}/matters`)
    },
    patch(contactId, body) {
      return request(baseUrl, 'PATCH', `/contacts/${segment(contactId)}`, { body })
    },
    setLock(contactId, field, locked) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/locks`, {
        body: { field, locked }
      })
    },
    hide(contactId, hidden, hiddenAt) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/hide`, {
        body: { hidden, hidden_at: hiddenAt }
      })
    },
    setKind(contactId, kind, lockedAt) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/kind`, {
        body: { kind, kind_locked_at: lockedAt }
      })
    },
    setSelf(contactId, isSelf) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/self`, {
        body: { is_self: isSelf }
      })
    },
    setManager(contactId, managerContactId, src) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/manager`, {
        body: { manager_contact_id: managerContactId, manager_src: src }
      })
    },
    setPrimaryEmail(contactId, email) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/emails/primary`, {
        body: { email }
      })
    },
    setEmailFormer(contactId, email, former) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/emails/former`, {
        body: { email, former }
      })
    },
    merge(contactId, body) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/merge`, { body })
    },
    undoMerge(mergeId) {
      return request(baseUrl, 'POST', `/contacts/merges/${segment(mergeId)}/undo`)
    },
    refreshProfile(contactId) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/profile/refresh`)
    },
    adoptProfileSuggestion(contactId, field, value) {
      return request(baseUrl, 'POST', `/contacts/${segment(contactId)}/profile/suggestions/adopt`, {
        body: { field, value }
      })
    },
    ignoreProfileSuggestion(contactId, field) {
      return request(
        baseUrl,
        'POST',
        `/contacts/${segment(contactId)}/profile/suggestions/ignore`,
        {
          body: { field }
        }
      )
    },
    reopenProfileSuggestion(contactId, field) {
      return request(
        baseUrl,
        'POST',
        `/contacts/${segment(contactId)}/profile/suggestions/reopen`,
        { body: { field } }
      )
    },
    backfillProgress() {
      return request(baseUrl, 'GET', '/contacts/backfill/progress')
    },
    listSuggestions(options = {}) {
      return request(baseUrl, 'GET', '/contacts/suggestions', {
        query: { status: options.status, limit: options.limit, cursor: options.cursor }
      })
    },
    adoptSuggestion(suggestionId) {
      return request(baseUrl, 'POST', `/contacts/suggestions/${segment(suggestionId)}/adopt`)
    },
    ignoreSuggestion(suggestionId) {
      return request(baseUrl, 'POST', `/contacts/suggestions/${segment(suggestionId)}/ignore`)
    },
    reopenSuggestion(suggestionId) {
      return request(baseUrl, 'POST', `/contacts/suggestions/${segment(suggestionId)}/reopen`)
    },
    bulkResolveSuggestions(action, options) {
      return request(baseUrl, 'POST', '/contacts/suggestions/bulk', {
        body: options?.includeMerge ? { action, include_merge: true } : { action }
      })
    },
    bulkReopenSuggestions(ids) {
      return request(baseUrl, 'POST', '/contacts/suggestions/bulk-reopen', { body: { ids } })
    },
    runAgentScan() {
      return request(baseUrl, 'POST', '/contacts/agent/run')
    },
    agentStatus() {
      return request(baseUrl, 'GET', '/contacts/agent/status')
    },
    agentHistory(options = {}) {
      return request(baseUrl, 'GET', '/contacts/agent/history', {
        query: { limit: options.limit }
      })
    },
    profileDailySummary() {
      return request(baseUrl, 'GET', '/contacts/profile/daily-summary')
    }
  }
}
