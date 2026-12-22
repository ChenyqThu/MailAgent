/**
 * 「正在做」和「已替你做的」里运行、派发的行模型与分组 —— **纯模块**：不 import react / react-query / i18next，
 * 只吃运行记录和行动项派发两条读端点的响应形状，吐一份统一的行列表。
 *
 * 四类待办（待审提案、提醒、等回答的派发、等批准的运行）由「需要我」的牌堆显示，已失效的
 * 审批由牌堆下的「已失效」分组显示，都不在这里（阶段 1B 契约 4.4、4.5）。
 *
 * 为什么是「固定表驱动组序」而不是排序算法：组的顺序是产品语义，不是数据算出来的。
 * 分桶只按「源实体读态」查表，组内才排序。
 *
 * 🔴 两条红线钉在这一层：
 *  ① run 的组只认后端 `state`（`derive_agent_run_state` 的 9 值读态）。前端**永不**从
 *    outcome / approvalState 自己推导 —— `succeeded + paused_handoff` 渲染成「成功完成」
 *    正是这么来的。switch 无 default，漏一个值 tsc 当场红。
 *  ② 时间戳单位分裂：`async_jobs` 是**秒 float**，`matter_*` 是**毫秒 int**。行模型的
 *    `at` 恒毫秒，跨源比较前先折算（`epochToMs`）。
 */

import type { TFunction } from 'i18next'

import type { AgentRunHistoryItem, AgentRunState } from '@shared/api/types'
import type { MatterItemDispatch, MatterItemDispatchState } from '@shared/api/types/matter'
import { BUILTIN_EXECUTOR } from '@shared/components/matters/detail/executors'
import { matterTitle } from '@shared/lib/matterTitle'
import { runErrorDetails, runErrorText } from '@shared/lib/runErrorText'

/** 纯函数只要 key + 插值；不引 i18next 的 TFunction 类型（同 `matterDayGroups`）。 */
export type Translate = (key: string, options?: Record<string, unknown>) => string

/** 组序 = 屏幕上自上而下。改这一行就是改产品语义。 */
export const TODAY_GROUP_IDS = ['inProgress', 'attention', 'recent'] as const
export type TodayGroupId = (typeof TODAY_GROUP_IDS)[number]

export type TodayItemSource = 'run' | 'dispatch'

interface TodayItemBase {
  /** 跨源唯一（`{source}:{源实体主键}`）—— 条目身份 = 源实体，不是事件。 */
  id: string
  title: string
  /** 一等字段：**为什么进队列**。空串 = 组装不出（调用方按缺席渲染，不编一句话填上）。 */
  triageLogic: string
  /** 原始触发方式或错误码 / 原文。正文已换成人话，这里留给悬停查看。 */
  triageDetail?: string
  /** 🔴 恒毫秒。run 来自秒 float，这里已折算。 */
  at: number
}

export interface TodayRunItem extends TodayItemBase {
  source: 'run'
  /** 后端 9 值读态，原样透传。 */
  state: AgentRunState
  agentId: string
  link: { jobId: number; sessionId: number | null }
}

/**
 * 一次行动项派发（L4 批次 3）。`state` 是**服务端 CAS 推进**的执行态，前端与 run 那条
 * 同一条纪律：只透传、永不自行推导。分组表在 `dispatchGroupOf`。
 */
export interface TodayDispatchItem extends TodayItemBase {
  source: 'dispatch'
  state: MatterItemDispatchState
  /** 交给哪个自定义智能体做的；主助手自己做的是 null。 */
  agentId: string | null
  link: { matterPublicId: string; itemId: number; dispatchId: number }
  /** 所属事项的标题 —— `title` 已经被行动项占了，而「哪件事」是这一行必须说清的另一半。 */
  matterTitle: string
}

export type TodayItem = TodayRunItem | TodayDispatchItem

export interface TodayGroup {
  id: TodayGroupId
  items: TodayItem[]
}

/** epoch → 毫秒。async_jobs 投影是秒 float，但同一个字段在别处（matter / notification）
 *  是毫秒整数 —— 用量级判别而不是「相信调用方传对了」。 */
export function epochToMs(ts: number | null | undefined): number {
  if (ts == null || !Number.isFinite(ts)) return 0
  return ts < 1e12 ? Math.round(ts * 1000) : Math.round(ts)
}

/** 本地日界（`[今天 00:00, 明天 00:00)`）。 */
export function localDayWindow(nowMs: number): { startMs: number; endMs: number } {
  const start = new Date(nowMs)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { startMs: start.getTime(), endMs: end.getTime() }
}

function assertNever(x: never, what: string): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(x)}`)
}

/** run 的 9 值读态 → 组。switch 无 default，漏一个值 tsc 当场红。 */
function runGroupOf(item: TodayRunItem, dayStartMs: number): TodayGroupId | null {
  const state: AgentRunState = item.state
  switch (state) {
    // 等批准的在牌堆里，过期的在「已失效」分组里。
    case 'paused_pending':
    case 'paused_expired':
      return null
    case 'queued':
    case 'running':
      return 'inProgress'
    case 'failed':
      return 'attention'
    case 'completed':
    case 'paused_approved':
      return item.at >= dayStartMs ? 'recent' : null
    // 没有替用户做成什么，执行记录里能查到。
    case 'skipped':
    case 'paused_rejected':
      return null
  }
  return assertNever(state, 'AgentRunState')
}

/**
 * 派发的 7 值执行态 → 组。
 *
 * `awaiting_input` 是牌堆里的一张卡；`proposed` 产出的提案也在牌堆里 —— 再出一行就是同一件事
 * 出现两遍。`done` / `canceled` 是终局，没有下一步动作。
 */
function dispatchGroupOf(state: MatterItemDispatchState): TodayGroupId | null {
  switch (state) {
    case 'queued':
    case 'running':
      return 'inProgress'
    case 'failed':
      return 'attention'
    case 'awaiting_input':
    case 'proposed':
    case 'done':
    case 'canceled':
      return null
  }
  return assertNever(state, 'MatterItemDispatchState')
}

/**
 * 一条行归哪个组。`null` = 不进今日页（例：昨天就跑完的 run、等回答的派发）。
 *
 * 🔴 **按 `source` 穷举**（批次 3 补上的闸）：批次 2 这里是 `if (item.source !== 'run')
 * return 'waiting'`，于是新加一条源会静默落进「等我处理」—— 一个不报错的错误。现在
 * switch 无 default，加 source 而不给它定组，tsc 当场红。
 *
 * 🔴 matter 跟进 run **不在这张表里**：它没有全局 list 端点，而且失败已由 `run_failed`
 * 信号覆盖、产出已由提案覆盖 —— 直接纳入只会让同一件事出现两遍（`warn` 那档还会被误
 * 归失败，0813 dogfood #17）。
 */
export function todayGroupOf(item: TodayItem, dayStartMs: number): TodayGroupId | null {
  switch (item.source) {
    case 'run':
      return runGroupOf(item, dayStartMs)
    case 'dispatch':
      return dispatchGroupOf(item.state)
  }
  return assertNever(item, 'TodayItemSource')
}

/** 排队的在正在跑的后面，其余按发生时刻降序（最新的在前）。 */
function compareInGroup(a: TodayItem, b: TodayItem): number {
  const queued = Number(a.state === 'queued') - Number(b.state === 'queued')
  if (queued !== 0) return queued
  if (a.at !== b.at) return b.at - a.at
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** 分桶 + 组内排序。空组不返回（渲染面因此不需要判空）。 */
export function groupTodayItems(items: readonly TodayItem[], dayStartMs: number): TodayGroup[] {
  const buckets = new Map<TodayGroupId, TodayItem[]>()
  for (const item of items) {
    const groupId = todayGroupOf(item, dayStartMs)
    if (groupId === null) continue
    const bucket = buckets.get(groupId)
    if (bucket) bucket.push(item)
    else buckets.set(groupId, [item])
  }
  const groups: TodayGroup[] = []
  for (const id of TODAY_GROUP_IDS) {
    const bucket = buckets.get(id)
    if (!bucket || bucket.length === 0) continue
    bucket.sort(compareInGroup)
    groups.push({ id, items: bucket })
  }
  return groups
}

// ── 行装配（两条源各一份） ──────────────────────────────────────────────────

/** 已知触发方式 → 文案 key。值域与 `ChatSessionTriggerKind` / `run_worker.py::_run_title`
 *  的映射同源；认不出的 kind **原样显示**（编一个「未知触发」比显示 `foo_bar` 更没用）。 */
const TRIGGER_LABEL_KEY: Readonly<Record<string, string>> = {
  manual: 'today.trigger.manual',
  cron: 'today.trigger.cron',
  schedule: 'today.trigger.schedule',
  email_filter: 'today.trigger.emailFilter',
  calendar_event_change: 'today.trigger.calendarChange',
  calendar_before_start: 'today.trigger.calendarBefore'
}

export interface TodayBuildContext {
  t: TFunction
  /** 现有智能体的 id → 显示名（run 投影本身不带 agent 标题）。null = 智能体列表没读到。 */
  agentTitles: ReadonlyMap<string, string> | null
  /** ISO → 本地时间串。locale 相关，注入进来让本模块保持纯（也让测试可断言）。 */
  formatDateTime: (iso: string) => string
}

/** 没做成的运行还要不要留意：忽略过的、智能体已经删掉的、同一个智能体后来又跑过的都不用。 */
function needsAttention(
  run: AgentRunHistoryItem,
  latestJobId: ReadonlyMap<string, number>,
  ctx: TodayBuildContext
): boolean {
  return (
    run.dismissedAt == null &&
    ctx.agentTitles?.has(run.agentId) !== false &&
    latestJobId.get(run.agentId) === run.jobId
  )
}

/** 每个智能体最近一次运行。跳过的那次没有执行，不算。 */
function latestJobIds(runs: readonly AgentRunHistoryItem[]): Map<string, number> {
  const latest = new Map<string, number>()
  for (const { agentId, jobId, state } of runs) {
    if (state !== 'skipped') latest.set(agentId, Math.max(jobId, latest.get(agentId) ?? 0))
  }
  return latest
}

/** run 的 triage 说明：没做成的写原因，其余写触发方式（+ 触发时刻）。 */
function runTriageLogic(run: AgentRunHistoryItem, ctx: TodayBuildContext): string {
  if (run.state === 'failed') {
    return run.error
      ? ctx.t('today.triage.dispatchFailed', { reason: runErrorText(run.error, ctx.t) })
      : ''
  }
  const kind = run.triggerKind
  if (kind == null || kind.length === 0) return ''
  const labelKey = TRIGGER_LABEL_KEY[kind]
  // 认不出的触发方式不把内部名摆到行上，原名留在 triageDetail 里悬停看。
  const trigger = ctx.t(labelKey ?? 'today.trigger.other')
  const iso = run.triggerFiredAtIso
  // 时刻认不出（缺席 / 畸形 ISO）→ 只报触发方式，不显示 "Invalid Date"。
  const at = iso == null || iso.length === 0 ? '' : ctx.formatDateTime(iso)
  return at.length === 0
    ? ctx.t('today.triage.runTrigger', { trigger })
    : ctx.t('today.triage.runTriggerAt', { trigger, at })
}

/** 悬停看的原文：没做成的是错误码和原因，认不出的触发方式是它的内部名。 */
function runTriageDetail(run: AgentRunHistoryItem): { triageDetail?: string } {
  if (run.state === 'failed') return { triageDetail: runErrorDetails(run) }
  const kind = run.triggerKind
  return kind && TRIGGER_LABEL_KEY[kind] === undefined ? { triageDetail: kind } : {}
}

function buildRunItems(
  runs: readonly AgentRunHistoryItem[],
  ctx: TodayBuildContext
): TodayRunItem[] {
  const latest = latestJobIds(runs)
  const shown = runs.filter((run) => run.state !== 'failed' || needsAttention(run, latest, ctx))
  return shown.map((run) => ({
    id: `run:${run.jobId}`,
    source: 'run' as const,
    state: run.state,
    // 标题读 agent 名；投影里没有 agent 标题（那是单条端点才有的 `agentTitle`）。
    title: ctx.agentTitles?.get(run.agentId) ?? run.agentId,
    triageLogic: runTriageLogic(run, ctx),
    ...runTriageDetail(run),
    at: epochToMs(run.finishedAt ?? run.createdAt),
    agentId: run.agentId,
    link: { jobId: run.jobId, sessionId: run.sessionId ?? null }
  }))
}

/** 派发的 triage 说明：挂了 → 错误码/原因一句话。拿不到时返空串（调用方按缺席渲染，
 *  不编一句话填上）。 */
function dispatchTriageLogic(dispatch: MatterItemDispatch, ctx: TodayBuildContext): string {
  const { code, message } = dispatchError(dispatch)
  const raw = code || message
  // 和事项详情（任务行）同一套说法；原始码和原文进 triageDetail。
  return raw.length > 0
    ? ctx.t('today.triage.dispatchFailed', { reason: runErrorText(raw, ctx.t) })
    : ''
}

/** error 是服务端写的 `{code, message?}`（`fail_dispatch`），可能是网关或异常的原文。 */
function dispatchError(dispatch: MatterItemDispatch): { code: string; message: string } {
  const error = dispatch.error ?? {}
  return {
    code: typeof error.code === 'string' ? error.code : '',
    message: typeof error.message === 'string' ? error.message : ''
  }
}

function dispatchTriageDetail(dispatch: MatterItemDispatch): string {
  const { code, message } = dispatchError(dispatch)
  return [code, message].filter((part) => part.length > 0).join(': ')
}

function buildDispatchItems(
  dispatches: readonly MatterItemDispatch[],
  ctx: TodayBuildContext
): TodayDispatchItem[] {
  const items: TodayDispatchItem[] = []
  for (const dispatch of dispatches) {
    const publicId = dispatch.matter_public_id
    // 跨事项读面才带 `matter_public_id`（逐事项那条不带）。拿不到 = 这一行点开去不了
    // 事项页 —— 渲染一条按了没反应的行比不渲染更糟。
    if (publicId == null || publicId.length === 0) continue
    // 用户忽略过这次没做成的派发；重新派发时服务端会清掉 error。
    if (dispatch.error?.dismissed_at != null) continue
    const matterName = matterTitle(
      dispatch.matter_title ?? publicId,
      dispatch.matter_builtin,
      ctx.t
    )
    // 挂了那条用终止时刻；还没结束的用派出去的时刻，用时从这里算。
    const at = dispatch.ended_at ?? dispatch.dispatched_at
    items.push({
      id: `dispatch:${dispatch.id}`,
      source: 'dispatch',
      state: dispatch.state,
      // 标题 = 那条行动项（这一行要处理的东西）；事项名另占一格（`matterTitle`）。
      title: dispatch.item_title ?? matterName,
      matterTitle: matterName,
      triageLogic: dispatchTriageLogic(dispatch, ctx),
      triageDetail: dispatchTriageDetail(dispatch),
      at: epochToMs(at),
      agentId: dispatch.executor_id === BUILTIN_EXECUTOR ? null : dispatch.executor_id,
      link: { matterPublicId: publicId, itemId: dispatch.item_id, dispatchId: dispatch.id }
    })
  }
  return items
}

export interface TodaySourceData {
  runs: readonly AgentRunHistoryItem[]
  /** 缺席 = 事项总闸关着 / 还没落地。 */
  dispatches?: readonly MatterItemDispatch[]
}

/** 两条源 → 一份统一行列表（未分组）。分组交给 `groupTodayItems`。 */
export function buildTodayItems(data: TodaySourceData, ctx: TodayBuildContext): TodayItem[] {
  return [...buildRunItems(data.runs, ctx), ...buildDispatchItems(data.dispatches ?? [], ctx)]
}
