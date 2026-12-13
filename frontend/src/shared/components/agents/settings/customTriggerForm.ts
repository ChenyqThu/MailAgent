// 自定义 Agent「什么时候动」的表单逻辑（零 React 依赖，单测直取）。
//
// 内部一律按多条触发条件处理；单条的旧格式读进来当成一条已启用的条目，写出去时再还原
// （`triggerPayload`）。正在编辑的内容先留在 `editing.draft`，换条目或保存时才写回列表。
import { hashKey } from '@tanstack/react-query'

import type {
  CustomAgentTrigger,
  CustomAgentTriggerV2Entry,
  ReportAgentConfig,
  TriggerSetV2
} from '@shared/api/types'

import { leadParts, type CalendarLeadUnit } from '../custom-agent/shared'
import {
  DEFAULT_RULE,
  newScheduleValue,
  readTriggerSchedule,
  writeTriggerSchedule,
  type ScheduleValue
} from '../schedule'

export type TriggerKind =
  | 'cron'
  | 'email_filter'
  | 'calendar_event_change'
  | 'calendar_before_start'
export type WhenMode = 'manual' | 'timed' | 'event'

/** 一条触发条件的编辑态。切换类型时各类型填过的内容都留着，切回来还在。 */
export interface TriggerDraft {
  kind: TriggerKind
  /** 旧的 `kind:'cron'` 条目停在 legacy 原样编辑，不自动换成排程。 */
  cronMode: 'schedule' | 'legacy'
  cron: string
  cronTimezone: string
  schedule: ScheduleValue
  senderPattern: string
  subjectPattern: string
  folders: string
  threadIds: string
  titlePattern: string
  organizerPattern: string
  attendeePattern: string
  calendarIds: string
  leadAmount: number
  leadUnit: CalendarLeadUnit
}

export interface TriggerForm {
  entries: CustomAgentTriggerV2Entry[]
  /** `fresh` = 刚添加、还没填完的条目。 */
  editing: { index: number; fresh: boolean; draft: TriggerDraft } | null
  /** 点「不定时」之前的样子，供「撤销」。之后再改任何条件就不能撤销了。 */
  beforeTurnOff: Pick<TriggerForm, 'entries' | 'editing'> | null
}

/** 按正则匹配的输入框（后端用 Python re 编译，写错整条保存失败）。 */
export type PatternField =
  | 'senderPattern'
  | 'subjectPattern'
  | 'titlePattern'
  | 'organizerPattern'
  | 'attendeePattern'

export type TriggerField = 'cron' | 'emailPredicate' | 'calendarLead' | PatternField

const DEFAULT_LEAD_SECONDS = 86400
const MAX_LEAD_SECONDS = 2592000
/** 新条件默认启用。 */
const BLANK_ENTRY: CustomAgentTriggerV2Entry = { kind: 'email_filter', enabled: true }

export function defaultSchedule(): ScheduleValue {
  return newScheduleValue({ ...DEFAULT_RULE, freq: 'weekly', weekdays: [1, 2, 3, 4, 5] })
}

function modeOfKind(kind: CustomAgentTriggerV2Entry['kind']): Exclude<WhenMode, 'manual'> {
  return kind === 'cron' || kind === 'schedule' ? 'timed' : 'event'
}

function draftOf(entry: CustomAgentTriggerV2Entry): TriggerDraft {
  const email = entry.kind === 'email_filter' ? entry : null
  const calendar =
    entry.kind === 'calendar_event_change' || entry.kind === 'calendar_before_start' ? entry : null
  const lead = leadParts(
    entry.kind === 'calendar_before_start' ? entry.lead_seconds : DEFAULT_LEAD_SECONDS
  )
  return {
    kind: entry.kind === 'schedule' ? 'cron' : entry.kind,
    cronMode: entry.kind === 'cron' ? 'legacy' : 'schedule',
    cron: entry.kind === 'cron' ? entry.cron : '0 9 * * 1-5',
    cronTimezone: (entry.kind === 'cron' && entry.timezone) || 'UTC',
    schedule:
      (entry.kind === 'schedule' && readTriggerSchedule({ ...entry, v: 1 })) || defaultSchedule(),
    senderPattern: email?.sender_pattern ?? '',
    subjectPattern: email?.subject_pattern ?? '',
    folders: (email?.folders ?? []).join(', '),
    threadIds: (email?.thread_ids ?? []).join(', '),
    titlePattern: calendar?.title_pattern ?? '',
    organizerPattern: calendar?.organizer_pattern ?? '',
    attendeePattern: calendar?.attendee_pattern ?? '',
    calendarIds: (calendar?.calendar_ids ?? []).join(', '),
    leadAmount: lead.amount,
    leadUnit: lead.unit
  }
}

function csv(raw: string): string[] {
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

function leadSecondsOf({ leadAmount, leadUnit }: TriggerDraft): number {
  return leadAmount * (leadUnit === 'days' ? 86400 : leadUnit === 'hours' ? 3600 : 60)
}

function buildTrigger(draft: TriggerDraft): CustomAgentTrigger {
  if (draft.kind === 'cron') {
    return draft.cronMode === 'legacy'
      ? { v: 1, kind: 'cron', cron: draft.cron.trim(), timezone: draft.cronTimezone }
      : writeTriggerSchedule(draft.schedule)
  }
  if (draft.kind === 'email_filter') {
    const trigger: CustomAgentTrigger = { v: 1, kind: 'email_filter' }
    if (draft.senderPattern.trim()) trigger.sender_pattern = draft.senderPattern.trim()
    if (draft.subjectPattern.trim()) trigger.subject_pattern = draft.subjectPattern.trim()
    const folders = csv(draft.folders)
    if (folders.length) trigger.folders = folders
    const threadIds = csv(draft.threadIds)
    if (threadIds.length) trigger.thread_ids = threadIds
    return trigger
  }
  const trigger: CustomAgentTrigger =
    draft.kind === 'calendar_before_start'
      ? { v: 1, kind: 'calendar_before_start', lead_seconds: leadSecondsOf(draft) }
      : { v: 1, kind: 'calendar_event_change' }
  if (draft.titlePattern.trim()) trigger.title_pattern = draft.titlePattern.trim()
  if (draft.organizerPattern.trim()) trigger.organizer_pattern = draft.organizerPattern.trim()
  if (draft.attendeePattern.trim()) trigger.attendee_pattern = draft.attendeePattern.trim()
  const calendarIds = csv(draft.calendarIds)
  if (calendarIds.length) trigger.calendar_ids = calendarIds
  return trigger
}

/** 与后端 MAX_PATTERN_LEN 一致。 */
const MAX_PATTERN_LEN = 256

/** 正则能不能用。后端是 Python re：开头的全局标志 `(?i)`、命名组 `(?P<x>…)` / `(?P=x)` 是合法写法，
 *  先换成 JS 的等价写法再编译，免得把能保存的写法拦下来。 */
function patternProblem(raw: string): string | null {
  const value = raw.trim()
  if (value === '') return null
  if (value.length > MAX_PATTERN_LEN) return 'agents.custom.trigger.errPatternTooLong'
  const js = value
    .replace(/^\(\?[aiLmsux]+\)/, '')
    .replace(/\(\?P</g, '(?<')
    .replace(/\(\?P=(\w+)\)/g, '\\k<$1>')
  try {
    new RegExp(js)
    return null
  } catch {
    return 'agents.custom.trigger.errInvalidRegex'
  }
}

const EMAIL_PATTERNS = ['senderPattern', 'subjectPattern'] as const
const CALENDAR_PATTERNS = ['titlePattern', 'organizerPattern', 'attendeePattern'] as const

/** 浅校验，深校验交后端。返回出错的字段和文案 key。 */
export function triggerError(form: TriggerForm): { field: TriggerField; key: string } | null {
  if (!form.editing) return null
  const { draft } = form.editing
  if (
    draft.kind === 'cron' &&
    draft.cronMode === 'legacy' &&
    draft.cron.trim().split(/\s+/).length !== 5
  ) {
    return { field: 'cron', key: 'agents.custom.errCron5' }
  }
  if (
    draft.kind === 'email_filter' &&
    !draft.senderPattern.trim() &&
    !draft.subjectPattern.trim() &&
    csv(draft.folders).length === 0 &&
    csv(draft.threadIds).length === 0
  ) {
    return { field: 'emailPredicate', key: 'agents.custom.errEmailPredicate' }
  }
  const patterns =
    draft.kind === 'email_filter'
      ? EMAIL_PATTERNS
      : draft.kind === 'calendar_event_change' || draft.kind === 'calendar_before_start'
        ? CALENDAR_PATTERNS
        : []
  for (const field of patterns) {
    const key = patternProblem(draft[field])
    if (key) return { field, key }
  }
  if (draft.kind === 'calendar_before_start') {
    const seconds = leadSecondsOf(draft)
    if (!Number.isInteger(seconds) || seconds < 60 || seconds > MAX_LEAD_SECONDS) {
      return { field: 'calendarLead', key: 'agents.custom.errCalendarLead' }
    }
  }
  return null
}

/** 把正在编辑的内容并进列表后的全部条目。没改过的条目原样返回，不重新规整。 */
export function triggerEntries(form: TriggerForm): CustomAgentTriggerV2Entry[] {
  const { entries, editing } = form
  if (!editing) return entries
  const current = entries[editing.index]
  const built = buildTrigger(editing.draft)
  if (!editing.fresh && hashKey([built]) === hashKey([buildTrigger(draftOf(current))])) {
    return entries
  }
  const { v: _v, ...fields } = built
  const next = [...entries]
  next[editing.index] = {
    ...(current.id ? { id: current.id } : {}),
    enabled: current.enabled,
    ...fields
  }
  return next
}

function edit(entries: CustomAgentTriggerV2Entry[], index: number): TriggerForm {
  return {
    entries,
    editing: { index, fresh: false, draft: draftOf(entries[index]) },
    beforeTurnOff: null
  }
}

export function readTriggerForm(trigger: ReportAgentConfig['trigger']): TriggerForm {
  const entries: CustomAgentTriggerV2Entry[] = !trigger
    ? []
    : trigger.v === 2
      ? trigger.triggers
      : [{ ...trigger, enabled: true }]
  const index = entries.findIndex((entry) => entry.enabled)
  return index === -1 ? { entries, editing: null, beforeTurnOff: null } : edit(entries, index)
}

/** 保存后服务器给条目补了 id：跟随新值，但仍停在刚才编辑的那一条。 */
export function followTriggerForm(server: TriggerForm, current: TriggerForm): TriggerForm {
  if (!current.editing) return { ...server, editing: null }
  const { index } = current.editing
  return index < server.entries.length ? edit(server.entries, index) : server
}

export function sameTriggers(a: TriggerForm, b: TriggerForm): boolean {
  return hashKey([triggerEntries(a)]) === hashKey([triggerEntries(b)])
}

/** 当前档位：编辑中的条目是哪一类；没在编辑时看第一条已启用的。 */
export function whenMode(form: TriggerForm): WhenMode {
  if (form.editing) return modeOfKind(form.editing.draft.kind)
  const enabled = form.entries.find((entry) => entry.enabled)
  return enabled ? modeOfKind(enabled.kind) : 'manual'
}

// 下面几个会换掉编辑目标，调用前先用 `triggerError` 确认正在编辑的内容能写回列表。

export function editTrigger(form: TriggerForm, index: number): TriggerForm {
  return edit(triggerEntries(form), index)
}

export function addTrigger(form: TriggerForm, kind: TriggerKind = 'email_filter'): TriggerForm {
  const entries = triggerEntries(form)
  return {
    entries: [...entries, BLANK_ENTRY],
    editing: { index: entries.length, fresh: true, draft: { ...draftOf(BLANK_ENTRY), kind } },
    beforeTurnOff: null
  }
}

export function updateDraft(form: TriggerForm, patch: Partial<TriggerDraft>): TriggerForm {
  if (!form.editing) return form
  return {
    ...form,
    editing: { ...form.editing, draft: { ...form.editing.draft, ...patch } },
    beforeTurnOff: null
  }
}

export function setTriggerEnabled(form: TriggerForm, index: number, enabled: boolean): TriggerForm {
  return {
    ...form,
    entries: form.entries.map((entry, i) => (i === index ? { ...entry, enabled } : entry)),
    beforeTurnOff: null
  }
}

/** 删的是编辑中的条目就收起编辑器；删别的条目，编辑中的改动原样保留。 */
export function removeTrigger(form: TriggerForm, index: number): TriggerForm {
  const { editing } = form
  return {
    entries: form.entries.filter((_, i) => i !== index),
    editing:
      !editing || editing.index === index
        ? null
        : { ...editing, index: editing.index - (index < editing.index ? 1 : 0) },
    beforeTurnOff: null
  }
}

/** 撤销删除：把那一条放回原来的位置。 */
export function restoreTrigger(
  form: TriggerForm,
  index: number,
  entry: CustomAgentTriggerV2Entry
): TriggerForm {
  const at = Math.min(index, form.entries.length)
  const { editing } = form
  return {
    entries: [...form.entries.slice(0, at), entry, ...form.entries.slice(at)],
    editing: editing && editing.index >= at ? { ...editing, index: editing.index + 1 } : editing,
    beforeTurnOff: null
  }
}

/** 新加的条目还没填完，或者一个字都没改过。 */
function isBlankEditing(form: TriggerForm): boolean {
  if (!form.editing?.fresh) return false
  const { draft } = form.editing
  const untouched = buildTrigger({ ...draftOf(BLANK_ENTRY), kind: draft.kind })
  return triggerError(form) !== null || hashKey([buildTrigger(draft)]) === hashKey([untouched])
}

/** 选「不定时」：停用全部条目，配置保留。编辑中的改动填完整了就一起留下，空白的新条目不留。 */
export function turnOffTriggers(form: TriggerForm): TriggerForm {
  const kept = isBlankEditing(form)
    ? form.entries.filter((_, i) => i !== form.editing?.index)
    : triggerError(form)
      ? form.entries
      : triggerEntries(form)
  return {
    entries: kept.map((entry) => ({ ...entry, enabled: false })),
    editing: null,
    beforeTurnOff: { entries: form.entries, editing: form.editing }
  }
}

/** 点「不定时」停掉了几条原本启用的条件。 */
export function turnedOffCount(form: TriggerForm): number {
  if (!form.beforeTurnOff) return 0
  const { entries, editing } = form.beforeTurnOff
  return entries.filter((entry, i) => entry.enabled && !(editing?.fresh && editing.index === i))
    .length
}

export function undoTurnOff(form: TriggerForm): TriggerForm {
  return form.beforeTurnOff ? { ...form.beforeTurnOff, beforeTurnOff: null } : form
}

/** 选「按时间」/「按事件」。编辑中的条目就地换类型；从「不定时」切回来时，优先启用已有的
 *  同类条目，没有才新建。 */
export function chooseMode(form: TriggerForm, mode: Exclude<WhenMode, 'manual'>): TriggerForm {
  if (whenMode(form) === mode && form.editing) return form
  const kind: TriggerKind = mode === 'timed' ? 'cron' : 'email_filter'
  if (form.editing) return updateDraft(form, { kind })
  const sameMode = (entry: CustomAgentTriggerV2Entry): boolean => modeOfKind(entry.kind) === mode
  const existing =
    form.entries.find((entry) => sameMode(entry) && entry.enabled) ?? form.entries.find(sameMode)
  if (!existing) return addTrigger(form, kind)
  const index = form.entries.indexOf(existing)
  return edit(setTriggerEnabled(form, index, true).entries, index)
}

/** 写给后端的 `trigger`。🔴 已存的是多条格式、或手上不止一条时一定按多条写：单条格式会整列
 *  覆盖，把其余条目抹掉。 */
export function triggerPayload(
  form: TriggerForm,
  multi: boolean
): CustomAgentTrigger | TriggerSetV2 | null {
  const entries = triggerEntries(form)
  if (multi || entries.length > 1) return { v: 2, triggers: entries }
  const [only] = entries
  if (!only?.enabled) return null
  const { id: _id, enabled: _enabled, ...fields } = only
  return { v: 1, ...fields } as CustomAgentTrigger
}
