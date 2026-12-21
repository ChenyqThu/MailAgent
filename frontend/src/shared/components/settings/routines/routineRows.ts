// 「设置 → 事项 → 例行任务」的行推导（阶段 6 契约第 4 节）。
//
// 一个助手或一件事项一行。进列表和「生效中」的条件照两个调度器各自扫描的条件：
//   自定义助手  src/agents/trigger_worker.py 的 tick_loop：助手 enabled，逐条跳过停用的触发条件
//   事项跟进    src/matters/worker.py 的 _schedule_tick：进行中、agent_enabled=1，manual 不会自己跑
// 摘要只用现有文案键，不在前端算下一次运行的时刻。

import type { ReportAgentConfig } from '@shared/api/types'
import {
  MATTER_CONDITION_TRIGGER_TYPES,
  MATTER_EVENT_TRIGGER_TYPES,
  type Matter
} from '@shared/api/types/matter'
import { formatCalendarLead } from '@shared/components/agents/custom-agent/shared'
import { coerceRule, isScheduleValue } from '@shared/components/agents/schedule'
import { sentenceText, type Translate } from '@shared/components/agents/schedule/sentence'
import { parseTriggerEntries } from '@shared/components/matters/matterSchedule'
import type { MatterTriggerEntry } from '@shared/components/matters/matterSchedule'

export type RoutineKind = 'agent' | 'matter'

export interface RoutineRow {
  kind: RoutineKind
  /** 助手编号或事项公开编号 */
  id: string
  /** 助手标题或事项名。不可信文本，只能放进文本节点 */
  name: string
  active: boolean
  /** 启用的触发条件，最多写两条；没有启用的为空串 */
  summary: string
}

/** 事项行超过这个数时其余收起 */
export const MATTER_ROWS_COLLAPSED = 10

const SUMMARY_LIMIT = 2

function joinSummary(t: Translate, lines: readonly string[]): string {
  const shown = lines.slice(0, SUMMARY_LIMIT).join(' · ')
  return lines.length > SUMMARY_LIMIT
    ? `${shown} ${t('settings.routines.more', { count: lines.length })}`
    : shown
}

type AgentTriggerEntry =
  NonNullable<ReportAgentConfig['trigger']> extends infer T
    ? T extends { v: 2; triggers: (infer E)[] }
      ? E
      : T
    : never

function agentTriggerText(t: Translate, locale: string, entry: AgentTriggerEntry): string {
  switch (entry.kind) {
    case 'cron':
      return t('agents.custom.card.triggerCron', { cron: entry.cron, tz: entry.timezone || 'UTC' })
    case 'schedule':
      return t('agents.custom.card.triggerSchedule', {
        text: sentenceText(t, locale, coerceRule(entry.rule)),
        tz: entry.timezone
      })
    case 'email_filter':
      return t('agents.custom.card.triggerEmail')
    case 'calendar_event_change':
      return t('agents.custom.card.triggerCalendarChange')
    case 'calendar_before_start':
      return t('agents.custom.card.triggerCalendarBefore', {
        lead: formatCalendarLead(t, entry.lead_seconds)
      })
  }
}

/** 只认 type='custom' 的行；没有触发条件的不进列表 */
export function agentRoutineRow(
  agent: ReportAgentConfig,
  t: Translate,
  locale: string
): RoutineRow | null {
  if (agent.type !== 'custom') return null
  const trigger = agent.trigger
  const entries: AgentTriggerEntry[] = trigger
    ? trigger.v === 2
      ? trigger.triggers
      : [trigger]
    : []
  if (entries.length === 0) return null
  // v1 单条没有 enabled 字段，视为启用；v2 缺省开
  const enabled = entries.filter((entry) => !('enabled' in entry) || entry.enabled !== false)
  return {
    kind: 'agent',
    id: agent.id,
    name: agent.title,
    active: agent.enabled && enabled.length > 0,
    summary: joinSummary(
      t,
      enabled.map((entry) => agentTriggerText(t, locale, entry))
    )
  }
}

function matterTriggerText(t: Translate, locale: string, entry: MatterTriggerEntry): string {
  if (entry.kind === 'schedule') {
    return isScheduleValue(entry)
      ? sentenceText(t, locale, entry.rule)
      : t('matters.trigger.hint.schedule')
  }
  if (entry.kind === 'event') {
    return t('matters.trigger.whenEvent', {
      event: t(`matters.trigger.event.${entry.event_type ?? MATTER_EVENT_TRIGGER_TYPES[0]}`)
    })
  }
  return t(`matters.trigger.condition.${entry.condition ?? MATTER_CONDITION_TRIGGER_TYPES[0]}`)
}

/** 已结束、已取消的事项，以及只有手动触发的事项不进列表 */
export function matterRoutineRow(matter: Matter, t: Translate, locale: string): RoutineRow | null {
  if (matter.status === 'done' || matter.status === 'canceled') return null
  const automatic = parseTriggerEntries(matter.schedule_json).filter(
    (entry) => entry.kind !== 'manual'
  )
  if (automatic.length === 0) return null
  const enabled = automatic.filter((entry) => entry.enabled !== false)
  return {
    kind: 'matter',
    id: matter.public_id,
    name: matter.title,
    active: Boolean(matter.agent_enabled) && enabled.length > 0,
    summary: joinSummary(
      t,
      enabled.map((entry) => matterTriggerText(t, locale, entry))
    )
  }
}

/** 生效中在前；同状态内助手在前、事项在后；再按名称 */
export function sortRoutineRows(rows: readonly RoutineRow[], locale: string): RoutineRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      Number(a.kind === 'matter') - Number(b.kind === 'matter') ||
      a.name.localeCompare(b.name, locale) ||
      a.id.localeCompare(b.id)
  )
}

/** 收起时只留前 MATTER_ROWS_COLLAPSED 个事项行，助手行全留 */
export function collapseMatterRows(rows: readonly RoutineRow[]): {
  visible: RoutineRow[]
  hidden: number
} {
  let matters = 0
  const visible = rows.filter((row) => row.kind !== 'matter' || ++matters <= MATTER_ROWS_COLLAPSED)
  return { visible, hidden: rows.length - visible.length }
}
