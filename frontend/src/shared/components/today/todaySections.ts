/**
 * 「待回复」和「接下来」两节的行模型 —— **纯模块**：只吃各源的响应形状，吐每一节的行。
 * 「正在做」和「已替你做的」在 `todayGroups.ts`、`todayDoneRows.ts`，「需要我」是牌堆（`workbench/`）。
 *
 * 🔴 时间单位：`atMs` 恒毫秒，跨源折算一律走 `epochToMs`。
 */

import type { TFunction } from 'i18next'

import type { AgendaEntry } from '@shared/api/types'
import type { TeamsAttentionItemDto } from '@shared/api/teams'
import type { MatterAttentionKind } from '@shared/api/types/matter'
import type { TodayReplyItem } from '@shared/api/types/today'
import { eventStartMs } from '@shared/components/calendar/lib/eventDays'
import type { DecisionCardModel } from '@shared/decisions/types'
import { ageLabel } from '@shared/lib/ageLabel'
import { actionTypeLabel } from '@shared/lib/ai_labels'
import { enumLabel } from '@shared/lib/enumLabel'

import type { Translate } from './todayGroups'

// ── 待回复 ────────────────────────────────────────────────────────────────

export type TodaySectionLink =
  | { kind: 'mail'; internalId: number }
  | {
      kind: 'teams'
      conversationId: string
      messageId: number
      threadRootId: number | null
      attentionId: number
    }

export interface TodaySectionItem {
  /** 跨源唯一（`{source}:{源实体主键}`）—— 同 `TodayItemBase` 的身份纪律。 */
  id: string
  source: 'mail' | 'teams'
  title: string
  /** 一等字段：**为什么是今天**。空串 = 组装不出，渲染面按缺席处理，不编一句话填上。 */
  why: string
  /** 右侧次要串（发件人）。空串 = 不渲染。 */
  meta: string
  /** 🔴 恒毫秒。 */
  atMs: number
  /** true → 有「去回复」。 */
  actionable: boolean
  reply?: TodayReplyItem
  link: TodaySectionLink
}

/** 「待回邮件」。哪些算待回由后端判（跨线程全历史判「已回」）；原因句子按界面语言用
 *  replyWhyText 从 action + waitedMs 组。 */
export function buildReplyItems(
  reply: readonly TodayReplyItem[],
  t: TFunction
): TodaySectionItem[] {
  const items: TodaySectionItem[] = []
  for (const row of reply) {
    const atMs = Date.parse(row.oldestAtIso ?? row.atIso)
    if (!Number.isFinite(atMs)) continue
    items.push({
      id: row.id,
      reply: row,
      source: 'mail',
      title: row.title,
      why: replyWhyText(row, t),
      meta: row.meta,
      atMs,
      actionable: row.actionable,
      link: { kind: 'mail', internalId: row.link.internalId }
    })
  }
  return items
}

export function buildTeamsAttentionReplyItems(
  items: readonly TeamsAttentionItemDto[],
  nowMs: number,
  t: TFunction
): TodaySectionItem[] {
  const out: TodaySectionItem[] = []
  for (const item of items) {
    if (!Number.isFinite(item.triggerSentAtMs)) continue
    const reasonText = enumLabel(t, 'teams.attention.reason', item.reason, {
      onUnknown: 'generic'
    }).text
    const age = ageLabel(t, Math.max(0, nowMs - item.triggerSentAtMs))
    const why = item.triggerPreview
      ? `${item.triggerSenderName ? `${item.triggerSenderName}: ` : ''}${item.triggerPreview}`
      : t('today.why.teamsAttention', { reason: reasonText, age })
    out.push({
      id: `teams:${item.id}`,
      source: 'teams',
      title: item.conversationDisplayName || item.triggerSenderName || item.conversationId,
      why,
      meta: item.triggerSenderName ?? '',
      atMs: item.triggerSentAtMs,
      actionable: true,
      link: {
        kind: 'teams',
        conversationId: item.conversationId,
        messageId: item.triggerMessageId,
        threadRootId: item.triggerThreadRootId,
        attentionId: item.id
      }
    })
  }
  return out
}

/** 「待回邮件」一行的原因：处理方式 + 收到多久。后端只给 action 与 waitedMs，句子按界面语言在这里组。
 *  action 为空时返回空串（按缺席渲染，不兜底）。 */
export function replyWhyText(item: { action: string; waitedMs: number }, t: TFunction): string {
  const action = actionTypeLabel(item.action, t)
  return action === null ? '' : t('today.why.reply', { action, age: ageLabel(t, item.waitedMs) })
}

// ── 接下来 ────────────────────────────────────────────────────────────────

/**
 * 「接下来」认哪几种提醒（读模型契约 R-33）。
 *
 * 判据来自后端 `src/matters/attention.py::_collect_facts` —— 这三种 kind 的产生条件
 * 就是「快到期 / 已逾期 / 等太久」，而且**每种都自带一句后端写好的 reason**
 * （「事项今天到期」/「行动项『X』已逾期 3 天」）。其余四种要的是你拿主意，不是提醒你时间快到了。
 *
 * switch 无 default —— 新增 kind 时 tsc 当场红，逼人显式定它要不要列在这里。
 */
export function isDueSignalKind(kind: MatterAttentionKind): boolean {
  switch (kind) {
    case 'deadline_near':
    case 'action_overdue':
    case 'wait_overdue':
      return true
    case 'needs_review':
    case 'run_failed':
    case 'context_gap':
    case 'health_down':
      return false
  }
  return false
}

export type TodayNextLink =
  | {
      kind: 'calendar'
      /** 那一场的起始时刻，日历据此翻到对应的一天。 */
      dateIso: string
      /** 缺 icalUid 的日程（不是邮箱日历源）定位不到具体一场，只能进日历首页。 */
      icalUid?: string
      recurrenceId: string | null
    }
  | { kind: 'matter'; publicId: string }

export interface TodayNextRow {
  /** `calendar:{日程}` 或牌堆里那张提醒卡的编号。 */
  id: string
  /** 行首那一格：「14:00」「全天」「今天」「逾期」。 */
  time: string
  text: string
  /** 空串 = 不渲染。 */
  note: string
  link: TodayNextLink
}

export interface TodayNextContext {
  t: Translate
  /** 毫秒 → 「HH:MM」。locale 相关，注入进来让本模块保持纯（也让测试可断言）。 */
  formatTime: (ms: number) => string
}

function calendarLinkOf(entry: AgendaEntry): TodayNextLink {
  return {
    kind: 'calendar',
    dateIso: entry.allDay
      ? new Date(eventStartMs(entry.startIso, true)).toISOString()
      : entry.startIso,
    ...(entry.icalUid !== undefined ? { icalUid: entry.icalUid } : {}),
    recurrenceId: entry.recurrenceId ?? null
  }
}

/** 没有时刻的行排在有时刻的后面，彼此按这个次序：逾期、等太久、今天、几天后。 */
type Untimed = TodayNextRow & { rank: number }

/** 今天的会里还没结束的。时刻解析不了的排不了序也说不出几点，不算。 */
export function meetingsLeft(entries: readonly AgendaEntry[], nowMs: number): AgendaEntry[] {
  return entries.filter((entry) => {
    const startMs = eventStartMs(entry.startIso, entry.allDay)
    if (!Number.isFinite(startMs)) return false
    if (entry.allDay) return true
    const endMs = entry.endIso === null ? NaN : Date.parse(entry.endIso)
    return Number.isFinite(endMs) ? endMs > nowMs : startMs >= nowMs
  })
}

/**
 * 「接下来」：今天还没结束的会，加上临期和逾期的提醒，按时间排成一列。
 *
 * 🔴 「在那之前有 N 件要拍板」只写在下一场还没开始的会上。
 */
export function buildNextRows(
  input: {
    /** 当天窗口的日历条目，只含邮箱日历源（事项截止由提醒卡给，同一件事不出现两遍）。 */
    meetings: readonly AgendaEntry[]
    cards: readonly DecisionCardModel[]
    /** 牌堆里要拍板的卡数。 */
    pendingDecisions: number
  },
  nowMs: number,
  ctx: TodayNextContext
): TodayNextRow[] {
  const { t } = ctx
  const timed: Array<TodayNextRow & { startMs: number }> = []
  const untimed: Untimed[] = []

  for (const entry of meetingsLeft(input.meetings, nowMs)) {
    const startMs = eventStartMs(entry.startIso, entry.allDay)
    const row = {
      id: `calendar:${entry.id}`,
      text: entry.title || t('today.meet.untitled'),
      link: calendarLinkOf(entry)
    }
    if (entry.allDay) untimed.push({ ...row, time: t('today.meet.allDay'), note: '', rank: 2 })
    else {
      const note = startMs <= nowMs ? t('today.next.started') : ''
      timed.push({ ...row, time: ctx.formatTime(startMs), note, startMs })
    }
  }
  timed.sort((a, b) => a.startMs - b.startMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const upcoming = timed.find((row) => row.startMs > nowMs)
  if (upcoming !== undefined) {
    upcoming.note = [
      remainingLabel(t, upcoming.startMs - nowMs),
      ...(input.pendingDecisions > 0
        ? [t('today.next.pendingBefore', { count: input.pendingDecisions })]
        : [])
    ].join(' · ')
  }

  for (const card of input.cards) {
    const dto = card.dto
    if (dto?.kind !== 'reminder' || dto.reminder === null) continue
    if (!isDueSignalKind(dto.reminder.attention_kind)) continue
    const publicId = dto.answer_via.matter_public_id
    if (publicId === null || publicId.length === 0) continue
    untimed.push({
      id: card.id,
      ...dueTime(dto.reminder, t),
      text: card.title,
      note: card.context.join(' · '),
      link: { kind: 'matter', publicId }
    })
  }
  untimed.sort((a, b) => a.rank - b.rank)

  return [...timed, ...untimed].map(({ id, time, text, note, link }) => ({
    id,
    time,
    text,
    note,
    link
  }))
}

type Reminder = NonNullable<NonNullable<DecisionCardModel['dto']>['reminder']>

function dueTime(
  { attention_kind: kind, reason }: Reminder,
  t: Translate
): Pick<Untimed, 'time' | 'rank'> {
  if (kind === 'action_overdue') return { time: t('today.next.overdue'), rank: 0 }
  if (kind === 'wait_overdue') return { time: t('today.next.waiting'), rank: 1 }
  const days = Number(reason?.params.days ?? 0)
  return days > 0
    ? { time: t('today.next.inDays', { n: days }), rank: 2 + days }
    : { time: t('today.next.today'), rank: 2 }
}

// ── 「还剩多久」 ──────────────────────────────────────────────────────────

/** 剩余毫秒 → 「还有 2 小时 40 分」/「还有 18 分钟」。已经开始了返**空串**。 */
export function remainingLabel(t: Translate, ms: number): string {
  if (ms <= 0) return ''
  const mins = Math.floor(ms / 60_000)
  const hours = Math.floor(mins / 60)
  if (hours <= 0) return t('today.next.inMinutes', { n: Math.max(1, mins) })
  const rest = mins % 60
  // 整点时不写「2 小时 0 分」—— 那个 0 是算出来的，不是要说的。
  return rest === 0
    ? t('today.next.inHoursOnly', { h: hours })
    : t('today.next.inHours', { h: hours, m: rest })
}
