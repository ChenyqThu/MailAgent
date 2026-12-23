// Phase 2.5 §11.1 — EventFormModal 1:1 mockup-event-form.html 复刻.
//
// 变化 vs Phase 2.2/2.3 初版:
// - 验证错误写在字段下面, 不再 toastError 干扰用户
// - Esc 关闭 + Tab focus-trap (a11y), 关闭时 restore focus
//
// 08-27 P4d: 与会者整块搬到 ./AttendeeField (chip 输入 + 通讯录补全); 重复规则改
// 一句话式 + 自然语言回显 (./RRuleEditor); 编辑态日历选择器置灰并写明为什么。
//
// occurrence: null=create 非空=edit.
//
// 有改动时关掉（取消、×、Esc）不丢：内容存成内存里的草稿（./lib/eventFormDrafts），提示里给
// 「继续编辑」；下次打开同一个目标时顶部提示可以恢复。有改动时点遮罩不关。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AttendeeField } from './AttendeeField'
import { FormSelect } from './FormSelect'
import { CALENDAR_EVENTS_KEY, useCalendarEvent, useCalendarNames } from './hooks/useCalendarEvents'
import { RRuleEditor } from './RRuleEditor'
import { RecurrenceScopeDialog } from './RecurrenceScopeDialog'
import { useBlockCalendarKeys } from './hooks/useCalendarShortcuts'
import { RESCHEDULE_PENDING_SCOPE } from './hooks/useEventReschedule'
import { syncQuietly } from './hooks/syncQuietly'
import { calendarErrorText, toastCalendarFailure } from './lib/calendarErrorText'
import { eventDay, eventDays } from './lib/eventDays'
import { isSeriesMember, occurrenceKey, occurrenceOriginIso } from './lib/occurrence-key'
import {
  pendingOverrideFor,
  seriesOverrideKey,
  type RecurrenceScope
} from './lib/pendingWrites'
import { buildRRule, parseRRule, defaultRRuleState, type RRuleState } from './lib/rrule'
import { describeRRule, isRRuleEditable } from './lib/rruleSummary'
import { resolveAttendeesUpdate } from './lib/attendees'
import {
  clearEventDraft,
  eventDraftKey,
  peekEventDraft,
  saveEventDraft,
  type EventFormDraft
} from './lib/eventFormDrafts'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { commitDeferredFor } from '@shared/lib/deferredCommit'
import { asWriteError } from '@shared/lib/ipcErrors'
import { CircleAlert, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Label } from '@shared/components/ui/label'
import { OverlayScrim } from '@shared/components/ui/OverlayScrim'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { Surface } from '@shared/components/ui/Surface'
import { qk } from '@shared/lib/queryKeys'
import { usePendingCalendarCreates } from '@shared/state/calendar-pending-creates'
import { dropOverrideAtStart, useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import { CALENDAR_UNDO_MS, pushCalendarUndo } from '@shared/state/calendar-undo'
import type { NewEventPrefill } from '@shared/state/new-event'
import { toastInfo, toastSuccess, useToastStore } from '@shared/state/toast'
import type {
  CalendarEventOccurrence,
  EventAttendeeInput,
  EventCreateOpts,
  EventUpdateOpts
} from '@shared/api/types'

/** 新建 / 编辑接口返回里用得到的字段。 */
interface SavedEvent {
  calendar_name?: string
  /** 「这一场及以后」拆出来的新系列。 */
  new_ical_uid?: string
}

interface Props {
  open: boolean
  onClose: () => void
  /** 非空 = edit (预填); null = create. */
  occurrence: CalendarEventOccurrence | null
  /** 编辑时表单里先填的值，缺省用 occurrence。刚改过、服务端数据还没追上时两者不同。 */
  shown?: CalendarEventOccurrence
  /** 新建时先填的开始时间，缺省从大约一小时后的整点或半点开始。表单打开期间引用要保持不变，变了会重置
   *  已经填的内容。 */
  defaultStart?: Date
  /** 新建时先勾上「全天」。 */
  defaultAllDay?: boolean
  /** 新建时先填的标题、与会者、描述和地点（如从邮件新建）。打开期间引用要保持不变。 */
  prefill?: Pick<NewEventPrefill, 'summary' | 'attendees' | 'description' | 'location'>
  /** 打开时直接接着写上次收起的草稿。 */
  resumeDraft?: boolean
  /** 收起草稿的提示里「继续编辑」要做的事：重新打开这个表单并传 resumeDraft。不传就没有这个按钮。 */
  onResume?: () => void
  /** 保存之后这一场换了身份（整个系列改了时间，或从这一场起拆成新系列）时调用。 */
  onReplaced?: (occ: CalendarEventOccurrence) => void
}

/** 「默认日历」在表单里是空串，Radix 的选项不收空值。 */
const DEFAULT_CALENDAR = '__default__'

const LABEL = 'mb-1.5 block'
const INVALID = 'data-[invalid]:border-fail data-[invalid]:ring-2 data-[invalid]:ring-fail/40'

function FieldError({ show, children }: { show: boolean; children: string }): React.ReactElement {
  return (
    <div
      className={cn('mt-1.5 items-center gap-1.5 text-aux text-fail', show ? 'flex' : 'hidden')}
      role="alert"
    >
      <CircleAlert size={14} strokeWidth={2} aria-hidden className="shrink-0" />
      <span>{children}</span>
    </div>
  )
}

// datetime-local 接受 'YYYY-MM-DDTHH:MM' (本地时区). 转换 helpers:
// F32 — pad 抽到 ./lib/format
import { pad, ymd } from './lib/format'

/** Date → 'YYYY-MM-DDTHH:MM' (本地时区, datetime-local 友好). */
function toDatetimeLocal(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 'YYYY-MM-DDTHH:MM' (本地) → ISO with local tz offset.
 *  CLI _parse_iso_datetime_strict 要求 tz, 这里附本地 offset 保留语义. */
function localToIsoWithOffset(localStr: string): string {
  const [datePart, timePart] = localStr.split('T')
  const [y, mo, d] = datePart.split('-').map(Number)
  const [h, mi] = timePart.split(':').map(Number)
  const dt = new Date(y, mo - 1, d, h, mi)
  const tzOff = -dt.getTimezoneOffset()
  const sign = tzOff >= 0 ? '+' : '-'
  const tzH = pad(Math.floor(Math.abs(tzOff) / 60))
  const tzM = pad(Math.abs(tzOff) % 60)
  return `${datePart}T${timePart}:00${sign}${tzH}:${tzM}`
}

/** ISO 字符串 → datetime-local 本地字符串. */
function isoToDatetimeLocal(iso: string): string {
  return toDatetimeLocal(new Date(iso))
}

/** 编辑时预填的起止。两组输入框都落在日程自己的日期上，切换「全天」不会换日子；全天日程没有
 *  时刻，切成定时先填 9 点到 10 点。 */
function prefillTimes(occ: CalendarEventOccurrence): {
  startLocal: string
  endLocal: string
  startDate: string
  endDate: string
} {
  const { firstDay, lastDay } = eventDays(
    occ.occurrence_start_iso,
    occ.occurrence_end_iso,
    occ.is_all_day
  )
  const startDate = ymd(firstDay)
  const endDate = ymd(lastDay)
  return {
    startDate,
    endDate,
    startLocal: occ.is_all_day
      ? `${startDate}T09:00`
      : isoToDatetimeLocal(occ.occurrence_start_iso),
    endLocal: occ.is_all_day ? `${endDate}T10:00` : isoToDatetimeLocal(occ.occurrence_end_iso)
  }
}
/** date str ± n 天 (UTC 运算, 避免本地时区偏移导致跨日). */
function addDaysToDateStr(ds: string, n: number): string {
  const [y, mo, d] = ds.split('-').map(Number)
  const dt = new Date(Date.UTC(y, mo - 1, d + n))
  return dt.toISOString().slice(0, 10)
}

/** 「整个系列」且改了时间：把表单上的时刻（全天则是跨几天）套到主事件自己的日期上。
 *  不挪日期：每周哪天开会由 RRULE 决定，把 DTSTART 挪到别的日子会让首场和规则对不上。 */
function seriesTimesOnMasterDate(
  master: { dtstart_iso: string | null; is_all_day: boolean },
  form: {
    isAllDay: boolean
    startLocal: string
    endLocal: string
    startDate: string
    endDate: string
  }
): { startIso: string; endIso: string } {
  const day = ymd(eventDay(Date.parse(master.dtstart_iso ?? ''), master.is_all_day))
  if (form.isAllDay) {
    const spanDays =
      Math.round((Date.parse(form.endDate) - Date.parse(form.startDate)) / 86_400_000) + 1
    return { startIso: `${day}T00:00:00Z`, endIso: `${addDaysToDateStr(day, spanDays)}T00:00:00Z` }
  }
  const startLocal = `${day}T${form.startLocal.slice(11)}`
  const durationMs = new Date(form.endLocal).getTime() - new Date(form.startLocal).getTime()
  const endLocal = toDatetimeLocal(new Date(new Date(startLocal).getTime() + durationMs))
  return { startIso: localToIsoWithOffset(startLocal), endIso: localToIsoWithOffset(endLocal) }
}

export function EventFormModal({
  open,
  onClose,
  occurrence,
  shown,
  defaultStart,
  defaultAllDay = false,
  prefill,
  resumeDraft = false,
  onResume,
  onReplaced
}: Props): React.ReactElement | null {
  const { t } = useTranslation()
  const isEdit = occurrence !== null
  const base = shown ?? occurrence
  const mailApi = useMailApi()
  const qc = useQueryClient()

  const [summary, setSummary] = useState('')
  const [startLocal, setStartLocal] = useState('')
  const [endLocal, setEndLocal] = useState('')
  // Phase 4·#2 — 全天事件: isAllDay toggle 切 date input (startDate/endDate
  // inclusive); 提交转 UTC midnight Z + end exclusive (inclusive +1).
  const [isAllDay, setIsAllDay] = useState(false)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [location, setLocation] = useState('')
  const [description, setDescription] = useState('')
  // Phase 4·#1 — calendar 归属 (create 可选下拉; edit 只读展示, 跨 calendar
  // move 不在 scope). 仅 calendars.length > 1 时显示该字段.
  const [calendarName, setCalendarName] = useState('')
  // query-optional: 读不到日历列表时不显示日历选择，新建落到默认日历。
  const { data: calendarNames } = useCalendarNames()
  const calendars = calendarNames ?? []
  // Phase 4·#3 — 重复规则 (RRuleEditor 受控). edit 时拉 detail 拿 rrule
  // (occurrence 无 rrule 字段); rruleDirty 防有损解析覆盖原复杂 RRULE.
  const [rruleState, setRruleState] = useState<RRuleState>(defaultRRuleState())
  const [rruleDirty, setRruleDirty] = useState(false)
  /** 表单表达不了原规则时，用户明确点了「改成简单规则」才给控件。 */
  const [rruleUnlocked, setRruleUnlocked] = useState(false)
  // Phase 4·#3c — 周期事件 edit 保存时弹 scope 对话 (改这一次/整系列)
  const [scopeDialogOpen, setScopeDialogOpen] = useState(false)
  const closeScopeDialog = useCallback(() => setScopeDialogOpen(false), [])
  const { data: detail } = useCalendarEvent(
    occurrence
      ? {
          icalUid: occurrence.ical_uid,
          recurrenceId: occurrence.recurrence_id,
          source: occurrence.source
        }
      : null
  )
  // 单独改过的那一场（例外行）的 detail 是它自己的 VEVENT，没有 rrule；「整个系列」要按主事件换算时间。
  const { data: masterDetail } = useCalendarEvent(
    occurrence?.recurrence_id
      ? { icalUid: occurrence.ical_uid, recurrenceId: null, source: occurrence.source }
      : null
  )
  const masterCandidate = occurrence?.recurrence_id ? masterDetail : detail
  // keepPreviousData：刚切到这个事件时可能还拿着上一个事件的详情，UID 对不上的不算数。
  const seriesMaster =
    masterCandidate &&
    masterCandidate.ical_uid === occurrence?.ical_uid &&
    !masterCandidate.recurrence_id
      ? masterCandidate
      : null
  // 系列的重复规则。例外行自己的 detail 没有 rrule，要看主事件，否则表单会显示「不重复」也不锁，
  // 选「整个系列」保存时用表单规则覆盖原规则。
  const seriesRRule = detail?.rrule || seriesMaster?.rrule || null
  // Phase 4·#3c — 周期事件 edit 时保存弹 scope 对话。展开出来的场次、单独改过的场次、
  // 主事件本身都算；例外行没有 rrule，只看 detail.rrule 会漏掉它，直接改写整个系列。
  const isRecurring =
    isEdit && ((occurrence !== null && isSeriesMember(occurrence)) || !!detail?.rrule)
  // chips = 已确认 attendees (输入 / 补全下拉在 AttendeeField 内部)
  const [chips, setChips] = useState<EventAttendeeInput[]>([])
  // Phase 4·#4 — 用户主动改与会者 (加/删 chip) 才置 true. 未 dirty 提交不传
  // attendees → 后端保留原与会者 + partstat (防退化); dirty + 删光 → clearAttendees.
  const [attendeesDirty, setAttendeesDirty] = useState(false)
  // 阶段1·1.4 (F15) — 用户主动改过描述才置 true. 未 dirty: edit 提交不传 description
  // (后端保留原值), detail 异步到达时允许回填; dirty 后回填不再覆盖用户输入.
  const [descriptionDirty, setDescriptionDirty] = useState(false)
  // inline 验证 (替代之前的 toastError, mockup §11.1)
  const [errTitle, setErrTitle] = useState(false)
  const [errTime, setErrTime] = useState(false)
  const draftKey = eventDraftKey(occurrence)
  /** 打开时预填的内容：关掉时和它比，判断有没有改过。 */
  const [initialValues, setInitialValues] = useState<EventFormDraft | null>(null)
  /** 上次收起的草稿，等用户决定要不要恢复。 */
  const [draftOffer, setDraftOffer] = useState<EventFormDraft | null>(null)

  const titleRef = useRef<HTMLInputElement>(null)
  const startRef = useRef<HTMLInputElement>(null)
  const modalRef = useRef<HTMLDivElement>(null)
  const lastFocusRef = useRef<HTMLElement | null>(null)
  // 退场延迟卸载：遮罩淡入、卡片位移缩放，进退两端都归 GSAP。
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '[data-form-card]'
  })

  function applyValues(v: EventFormDraft): void {
    setSummary(v.summary)
    setStartLocal(v.startLocal)
    setEndLocal(v.endLocal)
    setIsAllDay(v.isAllDay)
    setStartDate(v.startDate)
    setEndDate(v.endDate)
    setLocation(v.location)
    setDescription(v.description)
    setCalendarName(v.calendarName)
    setChips(v.chips)
    setRruleState(v.rruleState)
    setRruleDirty(v.rruleDirty)
    setRruleUnlocked(v.rruleDirty)
    setAttendeesDirty(v.attendeesDirty)
    setDescriptionDirty(v.descriptionDirty)
  }
  const currentValues = (): EventFormDraft => ({
    summary,
    startLocal,
    endLocal,
    isAllDay,
    startDate,
    endDate,
    location,
    description,
    calendarName,
    chips,
    rruleState,
    rruleDirty,
    attendeesDirty,
    descriptionDirty
  })
  /** 和打开时相比改过没有。描述、与会者、重复规则看各自的 dirty（编辑时它们异步回填）。 */
  const isDirty = (): boolean => {
    const init = initialValues
    if (!init) return false
    return (
      rruleDirty ||
      attendeesDirty ||
      descriptionDirty ||
      summary !== init.summary ||
      location !== init.location ||
      calendarName !== init.calendarName ||
      isAllDay !== init.isAllDay ||
      (isAllDay
        ? startDate !== init.startDate || endDate !== init.endDate
        : startLocal !== init.startLocal || endLocal !== init.endLocal)
    )
  }

  // 打开时预填 / 重置
  useEffect(() => {
    if (!open) return
    lastFocusRef.current = (document.activeElement as HTMLElement | null) ?? null
    let initial: EventFormDraft
    if (base) {
      const times = prefillTimes(base)
      initial = {
        summary: base.summary || '',
        ...times,
        isAllDay: !!base.is_all_day,
        location: base.location || '',
        // description 不在 occurrence 上, 由下方 detail effect 异步回填 (F15)
        description: '',
        calendarName: base.calendar_name || '',
        chips: (base.attendees || []).map((a) => ({ email: a.email, name: a.name || undefined })),
        rruleState: defaultRRuleState(),
        rruleDirty: false,
        attendeesDirty: false,
        descriptionDirty: false
      }
    } else {
      // create defaults: 调用方给的起点 (正在看的日期 / 双击的时段) + 1h 长
      const start = defaultStart ?? new Date(Date.now() + 60 * 60 * 1000)
      if (!defaultStart) start.setMinutes(Math.floor(start.getMinutes() / 30) * 30, 0, 0)
      const end = new Date(start.getTime() + 60 * 60 * 1000)
      initial = {
        summary: prefill?.summary ?? '',
        startLocal: toDatetimeLocal(start),
        endLocal: toDatetimeLocal(end),
        isAllDay: defaultAllDay,
        // Phase 4·#2 — 全天 date 默认起点当天单日 (toggle on 时用)
        startDate: toDatetimeLocal(start).slice(0, 10),
        endDate: toDatetimeLocal(start).slice(0, 10),
        location: prefill?.location ?? '',
        description: prefill?.description ?? '',
        calendarName: '',
        chips: prefill?.attendees ?? [],
        // Phase 4·#3 — 重复规则 (edit 的真实 rrule 由下方 detail effect 异步预填)
        rruleState: defaultRRuleState(),
        rruleDirty: false,
        attendeesDirty: false,
        descriptionDirty: false
      }
    }
    const draft = peekEventDraft(draftKey)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 模态打开按 occurrence / 预填 / 草稿重置表单。React Compiler 迁移债：真重构需 key 重置 remount，预填等价性风险高于收益。effect 合理保留。
    setInitialValues(initial)
    applyValues(resumeDraft && draft ? draft : initial)
    setDraftOffer(resumeDraft ? null : draft)
    setErrTitle(false)
    setErrTime(false)
    // focus 标题 (mockup setTimeout 60 让 transition 先跑)
    const id = window.setTimeout(() => titleRef.current?.focus(), 60)
    return () => window.clearTimeout(id)
  }, [open, base, defaultStart, defaultAllDay, prefill, draftKey, resumeDraft])

  // Phase 4·#3 — detail.rrule 到了预填 RRuleEditor (仅 edit + 未 dirty, 防覆盖
  // 用户已编辑). 复杂 RRULE parseRRule 回退 freq=NONE, 但 rruleDirty 仍 false →
  // 提交时不传 rrule → 后端保留原值, 不破坏.
  useEffect(() => {
    if (open && occurrence && detail && !rruleDirty) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- detail.rrule 异步到达后预填 RRuleEditor（仅 edit+未 dirty，防覆盖用户编辑）。响应异步 detail 数据，effect 合理。React Compiler 迁移债。
      setRruleState(parseRRule(seriesRRule))
    }
  }, [open, occurrence, detail, seriesRRule, rruleDirty])

  // 阶段1·1.4 (F15) — detail.description 到了回填描述框 (仅 edit + 未 dirty,
  // 防覆盖用户已输入). 照上方 rrule effect 模式.
  useEffect(() => {
    if (open && occurrence && detail && !descriptionDirty) {
      // 刚改过、还没同步回来的描述优先，否则再编辑会看到并存回旧描述。
      const pending = pendingOverrideFor(
        occurrence,
        useCalendarTimeOverrides.getState().overrides
      )?.description
      // eslint-disable-next-line react-hooks/set-state-in-effect -- detail.description 异步到达后回填描述框（仅 edit+未 dirty），同上方 rrule effect。React Compiler 迁移债。
      setDescription(pending ?? (detail.description || ''))
    }
  }, [open, occurrence, detail, descriptionDirty])

  const lockedRRule =
    isEdit && !rruleUnlocked && seriesRRule && !isRRuleEditable(seriesRRule) ? seriesRRule : null

  // 和打开时预填的起止相比：改没改时间、改没改开始日期（按当前生效的那组输入框比较）。
  const prefilled = base && prefillTimes(base)
  const timeChanged =
    prefilled !== null &&
    (isAllDay !== !!base?.is_all_day ||
      (isAllDay
        ? startDate !== prefilled.startDate || endDate !== prefilled.endDate
        : startLocal !== prefilled.startLocal || endLocal !== prefilled.endLocal))
  const dateChanged =
    prefilled !== null && (isAllDay ? startDate : startLocal.slice(0, 10)) !== prefilled.startDate
  // 「整个系列」不挪日期；改了时间又还没读到主事件时，也没法换算。
  const allSeriesBlocked = dateChanged || (timeChanged && !seriesMaster)
  // 与会者和重复规则只能整个系列一起改：「这一场」「这一场及以后」的请求里不带它们。
  const seriesOnlyKey =
    attendeesDirty && rruleDirty
      ? 'both'
      : attendeesDirty
        ? 'attendees'
        : rruleDirty
          ? 'rrule'
          : null
  const seriesOnlyWhat =
    seriesOnlyKey === null
      ? null
      : t(`calendar.form.recurrenceScope.seriesOnly.${seriesOnlyKey}`, {
          defaultValue: { both: '与会者和重复规则', attendees: '与会者', rrule: '重复规则' }[
            seriesOnlyKey
          ]
        })

  /** 编辑已经保存（或进了撤销窗口）：同步回来之前，日历和抽屉先按新值显示。这一场换了身份
   *  （整个系列改了时间、从这一场起拆成新系列）时返回换上去的那一场，由调用方交给 onReplaced。 */
  const showSaved = (
    occ: CalendarEventOccurrence,
    scope: RecurrenceScope | null,
    form: { startIso: string; endIso: string }
  ): CalendarEventOccurrence | null => {
    const store = useCalendarTimeOverrides.getState()
    // 地点清空时请求里不带这个字段，后端保留原值。与会者只在改整个系列（或不是周期会议）时
    // 提交，改这一场 / 以后各场不动与会者。
    const prior = new Map(occ.attendees.map((a) => [a.email.toLowerCase(), a]))
    const text = {
      summary,
      ...(location ? { location } : {}),
      ...(descriptionDirty ? { description } : {}),
      ...(attendeesDirty && scope !== 'this' && scope !== 'future'
        ? {
            attendees: chips.map((c) => ({
              ...prior.get(c.email.toLowerCase()),
              email: c.email,
              name: c.name ?? prior.get(c.email.toLowerCase())?.name ?? null
            }))
          }
        : {})
    }
    const startIso = new Date(form.startIso).toISOString()
    const endIso = new Date(form.endIso).toISOString()
    const replaced: CalendarEventOccurrence = {
      ...occ,
      ...text,
      recurrence_id: null,
      is_recurrence_instance: true,
      occurrence_start_iso: startIso,
      occurrence_end_iso: endIso,
      is_all_day: isAllDay
    }
    if (scope === 'series') {
      store.set(seriesOverrideKey(occ.ical_uid), text)
      // 单独改过的那一场不随整个系列变。
      return timeChanged && !occ.recurrence_id ? replaced : null
    }
    const key = occurrenceKey(occ)
    if (!occ.is_recurrence_instance) dropOverrideAtStart(occ.id, startIso)
    store.set(key, { ...store.overrides[key], ...text, startIso, endIso, isAllDay })
    return scope === 'future' ? replaced : null
  }

  // Phase 4·#2 — 全天: UTC midnight Z + end exclusive (inclusive endDate +1);
  // 非全天: 本地 datetime + tz offset (现有).
  const formIsos = (): { startIso: string; endIso: string } => ({
    startIso: isAllDay ? `${startDate}T00:00:00Z` : localToIsoWithOffset(startLocal),
    endIso: isAllDay ? `${addDaysToDateStr(endDate, 1)}T00:00:00Z` : localToIsoWithOffset(endLocal)
  })
  const createOpts = (): EventCreateOpts => ({
    summary,
    ...formIsos(),
    location: location || undefined,
    description: description || undefined,
    attendees: chips.length > 0 ? chips : undefined,
    calendarName: calendarName || undefined,
    rrule: buildRRule(rruleState) || undefined,
    isAllDay: isAllDay || undefined
  })

  /** 编辑要发给后端的内容。范围只对周期会议的编辑有意义，其余传 null。 */
  const buildUpdateOpts = (
    occurrence: CalendarEventOccurrence,
    scope: RecurrenceScope | null
  ): EventUpdateOpts => {
    const { startIso, endIso } = formIsos()
    const builtRrule = buildRRule(rruleState)
    const opts: EventUpdateOpts = {
      icalUid: occurrence.ical_uid,
      summary,
      startIso,
      endIso,
      location: location || undefined,
      // 阶段1·1.4 (F15) — dirty 才传: 未动 = undefined = 后端保留原值 (含
      // detail 未到就保存的窗口, 不误清); 动了原样传, '' = 显式清空 (IPC 层
      // !== undefined 才加 --description, writer 空串跳过 DESCRIPTION 行).
      description: descriptionDirty ? description : undefined,
      isAllDay
    }
    if (scope === 'this' || scope === 'future') {
      // Phase 4·#3c/#3d — 改这一次 / 改未来 (split). recurrenceId = 该次原始
      // dtstart (instance recurrence_id 或展开 start). occurrence override /
      // split 不走 builder rrule, 也不改与会者 (继承 master, 跟 CLI/writer 一致).
      opts.recurrenceId = occurrenceOriginIso(occurrence)
      if (scope === 'future') opts.splitFuture = true
    } else {
      if (isRecurring) {
        // 改整个系列：不能拿这一场的日期时间当系列起点（后端会把主事件 DTSTART
        // 换成它，之前的场次全部消失）。没改时间就不传，后端保留原 DTSTART；改了
        // 时间就按主事件自己的日期换算。范围对话框在读到主事件前不让选这一项。
        opts.startIso = undefined
        opts.endIso = undefined
        opts.isAllDay = undefined
        if (timeChanged) {
          Object.assign(
            opts,
            seriesTimesOnMasterDate(seriesMaster!, {
              isAllDay,
              startLocal,
              endLocal,
              startDate,
              endDate
            }),
            { isAllDay }
          )
        }
      }
      // 改整系列. rrule 仅用户动了重复段才传 (含 '' 删除); 没动保留原值
      // (防 builder 有损解析破坏复杂规则).
      if (rruleDirty) opts.rrule = builtRrule
      // Phase 4·#4 — attendees 三态决策抽到 lib/attendees (可单测): 未 dirty 不传
      // (后端保留原与会者 + partstat, 防退化触发 Exchange 重发邀请) / dirty 非空替换
      // / dirty 删光 → clearAttendees 显式清空 (因不传语义现在=保留).
      Object.assign(opts, resolveAttendeesUpdate(attendeesDirty, chips))
    }
    return opts
  }

  const mut = useMutation({
    // 只有没有与会者的编辑和新建走这里：保存只动自己的日历，没有要撤回的外发。
    mutationFn: async (scope: RecurrenceScope | null) => {
      if (isEdit && occurrence) {
        // 这一场刚被拖动过、还在撤销窗口里：先发出去。晚于这次保存到达的话，会把时间改回拖动的
        // 位置。
        await commitDeferredFor(RESCHEDULE_PENDING_SCOPE, occurrenceKey(occurrence))
        const opts = buildUpdateOpts(occurrence, scope)
        const saved = (await mailApi.calendar.eventUpdate(opts)) as SavedEvent | undefined
        const replaced = showSaved(occurrence, scope, formIsos())
        if (replaced) {
          onReplaced?.(
            scope === 'future'
              ? { ...replaced, ical_uid: saved?.new_ical_uid ?? replaced.ical_uid }
              : replaced
          )
        }
        return saved
      } else {
        return (await mailApi.calendar.eventCreate(createOpts())) as SavedEvent | undefined
      }
    },
    onSuccess: (saved, scope) => {
      const title = summary.trim().slice(0, 30)
      if (isEdit && seriesOnlyWhat !== null && (scope === 'this' || scope === 'future')) {
        toastInfo(
          t('calendar.form.toastUpdatedPartial', '已保存「{title}」，{what}的修改没有保存', {
            title,
            what: seriesOnlyWhat
          })
        )
      } else if (isEdit)
        toastSuccess(t('calendar.form.toastUpdated', '已保存「{title}」', { title }))
      else {
        toastSuccess(
          t('calendar.form.toastCreated', '已创建「{title}」', { title }),
          t('calendar.shared.syncing', '同步中')
        )
      }
      void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
      void qc.invalidateQueries({ queryKey: qk.calendar.event() })
      void syncQuietly(mailApi, qc, saved?.calendar_name ?? (calendarName || undefined))
      clearEventDraft(draftKey)
      onClose()
    },
    // 失败时表单一直开着，改过的内容都在，再点一次保存就是重试，提示里不另给按钮。
    onError: (error: unknown, scope) => {
      // 没等到回应的写入可能已经生效，再做一次会多出一份的操作要先提醒去看日历。
      const maybeApplied = asWriteError(error).code === 'E_CALDAV'
      // 同步一次，用户去看的才是最新的日历。
      if (maybeApplied) void syncQuietly(mailApi, qc, calendarName || undefined)
      const vars = { title: summary.trim().slice(0, 30), cause: calendarErrorText(error, t) }
      toastCalendarFailure({
        title: isEdit
          ? t('calendar.form.toastErrUpdate', '没能保存「{title}」：{cause}', vars)
          : t('calendar.form.toastErrCreate', '没能创建「{title}」：{cause}', vars),
        detail:
          maybeApplied && !isEdit
            ? t(
                'calendar.form.createCheckFirst',
                '再点「创建」之前，先看看日历里是不是已经有这场日程，免得建出两份。'
              )
            : maybeApplied && scope === 'future'
              ? t(
                  'calendar.form.splitCheckFirst',
                  '再点「保存」之前，先看看这一场及以后的场次是不是已经改好，免得拆出两个系列。'
                )
              : undefined,
        error,
        t
      })
    }
  })

  // 保存中不让关：请求已经发出，关掉后失败就看不到，改过的内容也没了。
  const savingRef = useRef(false)
  useEffect(() => {
    savingRef.current = mut.isPending
  }, [mut.isPending])
  // 有改动时关掉：内容存成草稿，提示里能接着写（不是撤销，不进 ⌘Z）。
  const closeRef = useRef<() => void>(onClose)
  useLayoutEffect(() => {
    closeRef.current = () => {
      if (isDirty()) {
        saveEventDraft(draftKey, currentValues())
        useToastStore.getState().push({
          title: t('calendar.form.draft.kept', '已收起未保存的日程「{title}」', {
            title: summary.trim().slice(0, 30) || t('calendar.shared.untitled', '未命名日程')
          }),
          ttlMs: 6000,
          ...(onResume
            ? { action: { label: t('calendar.form.draft.resume', '继续编辑'), onClick: onResume } }
            : {})
        })
      }
      onClose()
    }
  })
  const requestClose = useCallback((): void => {
    if (!savingRef.current) closeRef.current()
  }, [])

  // inline validate — 失败时 setErrTitle/setErrTime 让字段下面的说明和红框出来
  const validate = useCallback((): boolean => {
    let ok = true
    if (!summary.trim()) {
      setErrTitle(true)
      ok = false
    } else {
      setErrTitle(false)
    }
    // Phase 4·#2 — 全天用 date 比较 (单日 endDate==startDate 合法); 非全天用 datetime.
    const timeInvalid = isAllDay
      ? !!(startDate && endDate && endDate < startDate)
      : !!(startLocal && endLocal && new Date(endLocal) <= new Date(startLocal))
    if (timeInvalid) {
      setErrTime(true)
      ok = false
    } else {
      setErrTime(false)
    }
    return ok
  }, [summary, startLocal, endLocal, isAllDay, startDate, endDate])

  // 用户边改边清错 (mockup behaviour)：render 期间条件 setState（输入转有效即清错误，
  // 守卫 errX && valid 防循环），取代原两个 set-state-in-effect。
  if (errTitle && summary.trim()) setErrTitle(false)
  const timeValidNow = isAllDay
    ? !!(startDate && endDate && endDate >= startDate)
    : !!(startLocal && endLocal && new Date(endLocal) > new Date(startLocal))
  if (errTime && timeValidNow) setErrTime(false)

  /** 新建时保存会给几个人发邀请。 */
  const inviteCount = isEdit ? 0 : chips.length
  /** 编辑一场有与会者（原来有或现在有）的会议：保存会通知他们。 */
  const notifiesAttendees = isEdit && (chips.length > 0 || (base?.attendees?.length ?? 0) > 0)
  const submitLabel = isEdit
    ? t('calendar.form.actions.save', '保存')
    : inviteCount > 0
      ? t('calendar.form.actions.createAndInvite', '创建并邀请 {n} 人', { n: inviteCount })
      : t('calendar.form.actions.create', '创建')

  /** 带与会者的新建：Exchange 一收到就会给与会者发邀请，所以先在日历上显示、给撤销窗口，到点才
   *  真正创建。撤销 = 请求从未发出。 */
  const scheduleCreate = (): void => {
    const opts = createOpts()
    const values = currentValues()
    const title = summary.trim().slice(0, 30)
    const pending = usePendingCalendarCreates.getState
    // 撤销或失败后表单已经关了：内容存成草稿，下次新建时可以恢复。
    const keepDraft = (): void => saveEventDraft(draftKey, values)
    const pendingId = pending().add({
      title: opts.summary,
      startIso: opts.startIso,
      endIso: opts.endIso,
      allDay: isAllDay,
      calendarName: opts.calendarName
    })
    pushCalendarUndo({
      title: t(
        'calendar.form.toastCreatedInvite',
        '{seconds} 秒后创建「{title}」并邀请 {n} 位与会者',
        { title, n: inviteCount, seconds: CALENDAR_UNDO_MS / 1000 }
      ),
      subtitle: t('calendar.form.createInviteSubtitle', '撤销则不会发出'),
      onCommit: async () => {
        const saved = (await mailApi.calendar.eventCreate(opts)) as SavedEvent | undefined
        pending().expire(pendingId)
        void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
        void qc.invalidateQueries({ queryKey: qk.calendar.event() })
        await syncQuietly(mailApi, qc, saved?.calendar_name ?? opts.calendarName)
      },
      onUndo: () => {
        pending().remove(pendingId)
        keepDraft()
        useToastStore.getState().push({
          variant: 'success',
          title: t('calendar.form.createReverted', '已撤销，没有创建「{title}」，也没有发出邀请', {
            title
          }),
          ...(onResume
            ? { action: { label: t('calendar.form.draft.resume', '继续编辑'), onClick: onResume } }
            : {})
        })
      },
      // 不给「重试」：没等到回应的请求可能已经建好，再发一次会多出一份、再发一遍邀请。
      onError: (error) => {
        pending().remove(pendingId)
        keepDraft()
        const maybeApplied = asWriteError(error).code === 'E_CALDAV'
        if (maybeApplied) void syncQuietly(mailApi, qc, opts.calendarName)
        toastCalendarFailure({
          title: t('calendar.form.toastErrCreate', '没能创建「{title}」：{cause}', {
            title,
            cause: calendarErrorText(error, t)
          }),
          detail: maybeApplied
            ? t(
                'calendar.form.createCheckFirst',
                '再点「创建」之前，先看看日历里是不是已经有这场日程，免得建出两份。'
              )
            : t('calendar.form.createFailedKept', '填的内容已保留，再新建日程时可以恢复。'),
          error,
          t
        })
      }
    })
    clearEventDraft(draftKey)
    onClose()
  }

  /** 有与会者的日程：Exchange 一收到修改就会通知与会者，所以先按新值显示、给撤销窗口，到点才真正
   *  保存。撤销 = 请求从未发出。改动生效期间抽屉和日历显示新值，撤销或失败时退回。 */
  const scheduleUpdate = (scope: RecurrenceScope | null): void => {
    if (!occurrence) return
    const occ = occurrence
    const opts = buildUpdateOpts(occ, scope)
    const values = currentValues()
    const title = summary.trim().slice(0, 30)
    const calName = calendarName || occ.calendar_name || undefined
    const partialWhat =
      seriesOnlyWhat !== null && (scope === 'this' || scope === 'future') ? seriesOnlyWhat : null
    const store = useCalendarTimeOverrides.getState
    const keys = [occurrenceKey(occ), seriesOverrideKey(occ.ical_uid)]
    const before = keys.map((key) => [key, store().overrides[key]] as const)
    const replaced = showSaved(occ, scope, formIsos())
    if (replaced) onReplaced?.(replaced)
    const restore = (): void => {
      for (const [key, value] of before) {
        if (value) store().set(key, value)
        else store().clear(key)
      }
      if (replaced) onReplaced?.(occ)
    }
    // 撤销或失败时表单已经关了：内容存成草稿，下次编辑这个日程时可以恢复。
    const keepDraft = (): void => saveEventDraft(draftKey, values)
    const resumeAction = onResume
      ? { action: { label: t('calendar.form.draft.resume', '继续编辑'), onClick: onResume } }
      : {}
    pushCalendarUndo({
      title:
        partialWhat === null
          ? t('calendar.form.toastUpdatedNotify', '「{title}」的修改 {seconds} 秒后保存并通知与会者', {
              title,
              seconds: CALENDAR_UNDO_MS / 1000
            })
          : t(
              'calendar.form.toastUpdatedPartialLater',
              '「{title}」的修改 {seconds} 秒后保存，{what}的修改不会保存',
              { title, what: partialWhat, seconds: CALENDAR_UNDO_MS / 1000 }
            ),
      subtitle: t('calendar.form.updateNotifySubtitle', '撤销则不会发出'),
      onCommit: async () => {
        // 这一场刚被拖动过、还在撤销窗口里：先发出去，免得晚到的拖动把时间改回去。
        await commitDeferredFor(RESCHEDULE_PENDING_SCOPE, occurrenceKey(occ))
        const saved = (await mailApi.calendar.eventUpdate(opts)) as SavedEvent | undefined
        if (replaced && scope === 'future' && saved?.new_ical_uid) {
          onReplaced?.({ ...replaced, ical_uid: saved.new_ical_uid })
        }
        void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
        void qc.invalidateQueries({ queryKey: qk.calendar.event() })
        await syncQuietly(mailApi, qc, saved?.calendar_name ?? calName)
      },
      onUndo: () => {
        restore()
        keepDraft()
        useToastStore.getState().push({
          variant: 'success',
          title: t(
            'calendar.form.updateReverted',
            '已撤销，没有保存对「{title}」的修改，也没有通知与会者',
            { title }
          ),
          ...resumeAction
        })
      },
      // 不给「重试」：没等到回应的请求可能已经生效，再发一次会再通知一遍与会者。
      onError: (error) => {
        restore()
        keepDraft()
        const maybeApplied = asWriteError(error).code === 'E_CALDAV'
        if (maybeApplied) void syncQuietly(mailApi, qc, calName)
        toastCalendarFailure({
          title: t('calendar.form.toastErrUpdate', '没能保存「{title}」：{cause}', {
            title,
            cause: calendarErrorText(error, t)
          }),
          detail:
            maybeApplied && scope === 'future'
              ? t(
                  'calendar.form.splitCheckFirst',
                  '再点「保存」之前，先看看这一场及以后的场次是不是已经改好，免得拆出两个系列。'
                )
              : t('calendar.form.updateFailedKept', '改过的内容已保留，再编辑这个日程时可以恢复。'),
          error,
          t
        })
      }
    })
    clearEventDraft(draftKey)
    onClose()
  }

  /** 保存一次编辑：有与会者的进撤销窗口，其余直接保存。 */
  const saveEdit = (scope: RecurrenceScope | null): void => {
    if (notifiesAttendees) scheduleUpdate(scope)
    else mut.mutate(scope)
  }

  const handleSubmit = (): void => {
    if (mut.isPending || scopeDialogOpen) return
    if (!validate()) {
      requestAnimationFrame(() => {
        const invalidInputs = modalRef.current?.querySelectorAll<HTMLElement>('[data-invalid]')
        invalidInputs?.forEach((input) => {
          input.classList.remove('ef-invalid-shake')
          void input.offsetWidth
          input.classList.add('ef-invalid-shake')
        })
      })
      if (!summary.trim()) titleRef.current?.focus()
      else startRef.current?.focus()
      return
    }
    // Phase 4·#3c — 周期事件 edit: 先弹 scope 对话 (改这一次/整系列)
    if (isEdit && isRecurring) {
      setScopeDialogOpen(true)
      return
    }
    if (inviteCount > 0) {
      scheduleCreate()
      return
    }
    if (isEdit) saveEdit(null)
    else mut.mutate(null)
  }

  // Phase 4·#4 — 用户动手改与会者（AttendeeField 只在加/删时回调；预填不走它）。
  const handleAttendeesChange = useCallback((next: EventAttendeeInput[]): void => {
    setChips(next)
    setAttendeesDirty(true)
  }, [])

  useBlockCalendarKeys(open)

  const submitRef = useRef(handleSubmit)
  useLayoutEffect(() => {
    submitRef.current = handleSubmit
  })
  useKeymapShortcut(
    'calSubmitEvent',
    (evt) => {
      const target = evt.target as HTMLElement
      // 焦点在别处（⌘K、AI 输入框）时，⌘↩ 归它们。
      if (target !== document.body && !modalRef.current?.contains(target)) return false
      evt.preventDefault()
      if (evt.repeat) return true
      const typing = target.closest<HTMLElement>('[role="combobox"]')
      if (typing) {
        // 与会者输入框里还没收进来的邮箱在失焦时才算数，先收进来再保存。
        flushSync(() => typing.blur())
        typing.focus()
      }
      submitRef.current()
      return true
    },
    { allowInEditable: true, enabled: open && !scopeDialogOpen }
  )

  // Esc 在 capture 阶段处理，只关这一层，不连带关掉下面的抽屉。
  useEffect(() => {
    // 范围选择开着时 Esc 归它。
    if (!open || scopeDialogOpen) return
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      const target = e.target instanceof Element ? e.target : null
      // 下拉展开着：这一下 Esc 只收起它。
      if (target?.closest('[role="listbox"]')) return
      // 与会者候选列表开着：AttendeeField 自己收起来。
      if (target?.closest('[role="combobox"][aria-expanded="true"]')) return
      // 焦点在叠在上面的弹层（如 ⌘K）里：归它。
      const layer = target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
      const below = layer?.parentElement?.hasAttribute('data-ui-drawer')
      if (layer && layer !== modalRef.current && !below) return
      e.preventDefault()
      e.stopPropagation()
      requestClose()
    }
    window.addEventListener('keydown', onEsc, true)
    return () => window.removeEventListener('keydown', onEsc, true)
  }, [open, scopeDialogOpen, requestClose])

  // Tab focus-trap (mockup §a11y)，关闭时把焦点还给打开前的元素
  useEffect(() => {
    if (!open) return
    const prevFocus = lastFocusRef.current
    const handle = (e: KeyboardEvent): void => {
      if (e.key === 'Tab' && modalRef.current) {
        const focusables = modalRef.current.querySelectorAll<HTMLElement>(
          'button,input,select,textarea,[tabindex]:not([tabindex="-1"])'
        )
        const list = Array.from(focusables).filter(
          (el) => !el.hasAttribute('disabled') && el.offsetParent !== null
        )
        if (!list.length) return
        const first = list[0]
        const last = list[list.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', handle)
    return () => {
      window.removeEventListener('keydown', handle)
      prevFocus?.focus?.()
    }
  }, [open])

  if (!shouldRender) return null

  return (
    // 改过内容时点到外面不关，免得手滑；取消、×、Esc 照常关，内容存成草稿。
    <OverlayScrim
      ref={scopeRef}
      className="z-[100] flex items-center justify-center bg-black/40"
      data-testid="event-form-backdrop"
      dismiss={{ dirty: isDirty() }}
      onDismiss={requestClose}
      role="presentation"
    >
      <div
        ref={modalRef}
        data-form-card
        className="glass-pop flex max-h-[90vh] w-[500px] max-w-[94vw] flex-col rounded-[var(--r-pop)]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="efm-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-[var(--hairline)] py-3 pl-5 pr-3">
          <h2 id="efm-title" className="min-w-0 flex-1 text-lead font-semibold text-ink-fg">
            {isEdit
              ? t('calendar.form.titleEdit', '编辑日程')
              : t('calendar.form.titleCreate', '新建日程')}
          </h2>
          <HoverTip asChild text={t('calendar.shared.close', '关闭')} shortcut="calClose">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-7 shrink-0 px-0 text-ink-fg-2"
              onClick={requestClose}
              aria-label={t('calendar.shared.close', '关闭')}
            >
              <X />
            </Button>
          </HoverTip>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {draftOffer && (
            <Surface
              role="status"
              className="flex items-center gap-1 py-1.5 pl-3 pr-1.5 text-aux text-ink-fg-1"
            >
              <span className="min-w-0 flex-1">
                {t('calendar.form.draft.offer', '上次关掉时有没保存的内容')}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-ink-fg"
                onClick={() => {
                  applyValues(draftOffer)
                  setDraftOffer(null)
                }}
              >
                {t('calendar.form.draft.restore', '恢复上次没保存的内容')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="font-normal text-ink-fg-2"
                onClick={() => {
                  clearEventDraft(draftKey)
                  setDraftOffer(null)
                }}
              >
                {t('calendar.form.draft.discard', '丢弃')}
              </Button>
            </Surface>
          )}
          {/* 标题 */}
          <div>
            <Label className={LABEL} htmlFor="ef-title">
              {t('calendar.form.labelTitle', '标题')}
              <span className="ml-1 text-fail" aria-hidden>
                *
              </span>
            </Label>
            <Input
              ref={titleRef}
              id="ef-title"
              type="text"
              className={INVALID}
              data-invalid={errTitle || undefined}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return
                e.preventDefault()
                // 有与会者时保存就会给他们发邀请：回车只跳到时间框，保存认 ⌘↩ 和按钮。
                if (inviteCount > 0) startRef.current?.focus()
                else handleSubmit()
              }}
              placeholder={t('calendar.form.placeholderTitle', '日程标题')}
              autoComplete="off"
              aria-required
              aria-invalid={errTitle || undefined}
              maxLength={200}
            />
            <FieldError show={errTitle}>
              {t('calendar.form.errTitle', '请输入日程标题')}
            </FieldError>
          </div>

          {/* 起止时间 (Phase 4·#2 — 全天 toggle 切 date input) */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <Label>{t('calendar.form.labelTime', '起止时间')}</Label>
              <label className="flex cursor-pointer select-none items-center gap-1.5 text-aux text-ink-fg-1">
                <Checkbox checked={isAllDay} onCheckedChange={setIsAllDay} />
                <span>{t('calendar.form.allDayToggle', '全天')}</span>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {isAllDay ? (
                <>
                  <Input
                    ref={startRef}
                    className={cn('tabular-nums', INVALID)}
                    data-invalid={errTime || undefined}
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    aria-label={t('calendar.form.ariaStart', '开始时间')}
                  />
                  <Input
                    className={cn('tabular-nums', INVALID)}
                    data-invalid={errTime || undefined}
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    aria-label={t('calendar.form.ariaEnd', '结束时间')}
                  />
                </>
              ) : (
                <>
                  <Input
                    ref={startRef}
                    className={cn('tabular-nums', INVALID)}
                    data-invalid={errTime || undefined}
                    type="datetime-local"
                    value={startLocal}
                    onChange={(e) => setStartLocal(e.target.value)}
                    aria-label={t('calendar.form.ariaStart', '开始时间')}
                  />
                  <Input
                    className={cn('tabular-nums', INVALID)}
                    data-invalid={errTime || undefined}
                    type="datetime-local"
                    value={endLocal}
                    onChange={(e) => setEndLocal(e.target.value)}
                    aria-label={t('calendar.form.ariaEnd', '结束时间')}
                  />
                </>
              )}
            </div>
            <FieldError show={errTime}>
              {t('calendar.form.errTime', '结束时间需晚于开始时间')}
            </FieldError>
          </div>

          {/* Phase 4·#1 — 日历归属 (仅多 calendar 显示; edit 置灰) */}
          {calendars.length > 1 && (
            <div>
              <Label className={LABEL} htmlFor="ef-cal">
                {t('calendar.form.labelCalendar', '日历')}
              </Label>
              {/* 编辑态明确置灰：更新走 CalDAV PUT 原地替换，calendar 只是查这条
                  事件用的定位提示，不是移动目标（src/calendar_sync/caldav_writer.py
                  ::update_event）。下面那行说清为什么，别让人对着一个点不动的控件猜。 */}
              <FormSelect
                id="ef-cal"
                aria-label={t('calendar.form.labelCalendar', '日历')}
                value={calendarName || DEFAULT_CALENDAR}
                disabled={isEdit}
                onChange={(name) => setCalendarName(name === DEFAULT_CALENDAR ? '' : name)}
                options={[
                  {
                    value: DEFAULT_CALENDAR,
                    label: t('calendar.form.calendarDefault', '默认日历')
                  },
                  ...calendars.map((name) => ({ value: name, label: name }))
                ]}
              />
              {isEdit && (
                <div className="mt-1.5 text-aux text-ink-fg-2">
                  {t(
                    'calendar.form.calendarEditLocked',
                    '换日历等于删掉再建一次，与会者已经给的回复会丢。要换日历，请新建一个日程。'
                  )}
                </div>
              )}
            </div>
          )}

          {/* Phase 4·#3 — 重复规则 (RRULE builder)。表单表达不了的规则只读显示：控件一碰就会
              把它换成简化后的规则。 */}
          {lockedRRule ? (
            <div>
              <div className="mb-1.5 text-aux font-medium text-ink-fg">
                {t('calendar.form.repeat.label', '重复')}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-aux text-ink-fg-1">
                <span>
                  {t('calendar.form.repeat.locked', '{rule}（这里不能修改）', {
                    rule: describeRRule(lockedRRule, (key, dflt) => t(key, dflt))
                  })}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setRruleUnlocked(true)}
                >
                  {t('calendar.form.repeat.simplify', '改成简单规则')}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <RRuleEditor
                value={rruleState}
                onChange={(next) => {
                  setRruleState(next)
                  setRruleDirty(true)
                }}
                seriesHint={isEdit && !!seriesRRule}
              />
              {rruleUnlocked && (
                <div className="mt-1 text-aux text-ink-fg-2">
                  {t('calendar.form.repeat.simplifyHint', '保存后会替换原来的重复规则。')}
                </div>
              )}
            </div>
          )}

          {/* 地点 */}
          <div>
            <Label className={LABEL} htmlFor="ef-loc">
              {t('calendar.form.labelLocation', '地点')}
            </Label>
            <Input
              id="ef-loc"
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={t('calendar.form.placeholderLocation', '会议室 / Teams 链接 / 地址')}
              autoComplete="off"
              maxLength={500}
            />
          </div>

          {/* 与会者 —— chip 输入 + 通讯录补全 (P4d，复用 compose 那条链) */}
          <AttendeeField value={chips} onChange={handleAttendeesChange} />

          {/* 描述 */}
          <div>
            <Label className={LABEL} htmlFor="ef-desc">
              {t('calendar.form.labelDescription', '描述')}
            </Label>
            {/* eslint-disable-next-line mailagent/no-raw-control -- ui/ 里没有多行输入框，外观和 Input 一致 */}
            <textarea
              id="ef-desc"
              className="block min-h-[76px] w-full resize-y rounded-[var(--r-ctl)] border border-ink-border input-surface px-3 py-1.5 text-aux leading-relaxed text-ink-fg transition-colors duration-fast ease-standard placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value)
                setDescriptionDirty(true)
              }}
              placeholder={t('calendar.form.placeholderDescription', '议程、备注、相关链接…')}
              maxLength={2000}
            />
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--hairline)] px-5 py-3">
          <Button type="button" variant="outline" onClick={requestClose} disabled={mut.isPending}>
            {t('calendar.form.actions.cancel', '取消')}
          </Button>
          <HoverTip asChild text={submitLabel} shortcut="calSubmitEvent">
            <Button type="button" onClick={handleSubmit} disabled={mut.isPending}>
              {mut.isPending
                ? isEdit
                  ? t('calendar.form.actions.saving', '保存中…')
                  : t('calendar.form.actions.creating', '创建中…')
                : submitLabel}
            </Button>
          </HoverTip>
        </div>

        {isEdit && occurrence && (
          <Disclosure
            className="shrink-0 px-5 pb-3"
            title={t('calendar.drawer.techDetails', '技术详情')}
          >
            <div className="break-all text-aux text-ink-fg-2">
              UID: <span className="font-mono text-meta">{occurrence.ical_uid}</span>
            </div>
          </Disclosure>
        )}
      </div>

      <RecurrenceScopeDialog
        open={scopeDialogOpen}
        verb="save"
        title={base?.summary ?? ''}
        date={base ? eventDay(Date.parse(base.occurrence_start_iso), base.is_all_day) : new Date()}
        body={t('calendar.form.recurrenceScope.body', '此修改应用到：')}
        partialHint={
          seriesOnlyWhat === null
            ? undefined
            : t(
                'calendar.form.recurrenceScope.seriesOnlyHint',
                '只改这一场或这一场及以后时，{what}的修改不会保存：它们只能用于整个系列。',
                { what: seriesOnlyWhat }
              )
        }
        seriesDisabled={allSeriesBlocked}
        seriesHint={
          dateChanged
            ? t(
                'calendar.form.recurrenceScope.allSeriesDateChanged',
                '改了日期，不能用到整个系列：每周哪天开会由重复规则决定。'
              )
            : allSeriesBlocked
              ? t(
                  'calendar.form.recurrenceScope.allSeriesNoMaster',
                  '还没读到这个系列的重复设置，暂时不能改整个系列的时间。'
                )
              : t('calendar.form.recurrenceScope.allSeriesHint', '每一场都改成这里填的内容和时刻。')
        }
        onSelect={(scope) => {
          setScopeDialogOpen(false)
          saveEdit(scope)
        }}
        onCancel={closeScopeDialog}
      />
    </OverlayScrim>
  )
}
