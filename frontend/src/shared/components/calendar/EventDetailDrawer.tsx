// 视觉复刻 mockup-calendar.html §EventDetailDrawer +
// Phase 2.5 §11.6 (mockup-calendar-ops.html) — RSVP vs owner ops 视觉分流.
//
// dw-head 加 .dw-role badge (owner/attendee); dw-foot 按 isOwner 二分:
//   - owner (organizer === user.email): 单行 [编辑.btn-op.edit] [删除.btn-op.delete]
//   - attendee: .rsvp-label + 3 .btn-rsvp + 第二行 disabled [编辑][删除] + .ops-note 🔒
//
// userEmail 走 mailApi.settings.get().userEmail (跟 Sidebar 同款 query
// key='settings').  normalize = lowercase + strip "mailto:" 跟 organizer 比.
//
// Phase 2.5 §11.2 — 删除走撤销提示 (hooks/useEventDelete), 不再 window.confirm;
// 周期会议先选范围. 回复邀请同样是「立即生效, 窗口结束才发送」(RsvpButtons).
//
// task 08-27 P4d — 三源分形态: 本组件是**共用外壳**, 下面这一整套 (RSVP / 编辑 /
// 删除撤销 / 关联邮件) 是 mail 源专属; matter / agent 两源在日历上是投影, 走
// AgendaProjectionDetail (不给编辑与删除). 投影条目走 calendar-agenda-detail store
// 而不是 occurrence 形状 —— 理由见那个 store 的文件头。
//
// 🔴 两源同时有值时**投影优先**, 且投影形态渲染时 mail 的那些 mutation hook 仍然挂着
// (整段在同一个组件里, 只换渲染分支) —— F5 说的「Layout 单挂 drawer 让 deleteMut 不随
// 切换卸载」这条不变。

import {
  AlertTriangle,
  CalendarArrowUp,
  Check,
  CircleHelp,
  Clock,
  Crown,
  ExternalLink,
  Lock,
  Mail,
  MapPin,
  MessageSquare,
  Pencil,
  Sparkles,
  Trash2,
  User,
  Users,
  Video,
  X
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { EventFormModal } from './EventFormModal'
import { RecurrenceScopeDialog } from './RecurrenceScopeDialog'
import { RsvpButtons } from './RsvpButtons'
import { calendarCapabilities } from './lib/capabilities'
import { candidateFromOccurrence, conflictsFor, type ConflictCandidate } from './lib/conflict'
import { canRsvpFor, normalizeEmail } from './lib/rsvp'
import { describeRRule } from './lib/rruleSummary'

const caps = calendarCapabilities()
import {
  extractMeetingLink,
  isJoinTime,
  MEETING_PROVIDER_LABEL,
  openMeetingLink
} from './lib/meeting-link'
import { useCalendarEvent } from './hooks/useCalendarEvents'
import { activatesOnEnter, calendarKeysYield } from './hooks/useCalendarShortcuts'
import { useEventRsvp } from './hooks/useEventRsvp'
import { useEventDelete } from './hooks/useEventDelete'
import { useEventReschedule } from './hooks/useEventReschedule'
import { nudgeByDays, nudgeByMinutes, nudgedTimes } from './hooks/useNudgeShortcuts'
import { isSeriesMember, occurrenceKey, occurrenceOriginIso } from './lib/occurrence-key'
import {
  displayOccurrence,
  isPendingCreateUid,
  pendingOverrideFor,
  type RecurrenceScope
} from './lib/pendingWrites'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { useActiveEmail } from '@shared/state/active-email'
import { startChatWithPrompt, useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useMailbox } from '@shared/state/mailbox'
import { useEmailFilter, type EmailView } from '@shared/state/email-filter'
import type {
  CalendarEventAttendee,
  CalendarEventOccurrence,
  EventSourceEmail,
  RsvpResponse
} from '@shared/api/types'
import type { ShortcutId } from '@shared/keymap'
import type { PaletteCommand } from '@shared/state/command-context'
import { cn } from '@shared/lib/cn'
import { DUR, gsap, useGSAP } from '@shared/lib/gsap'
import { viewForMailbox } from '@shared/lib/mailboxSemantics'
import { narrowCalendarSource } from '@shared/lib/calendarSource'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Drawer } from '@shared/components/ui/drawer'
import { qk } from '@shared/lib/queryKeys'
import { eventDay, eventStartMs } from './lib/eventDays'
import { pad, shortTime, ymd } from './lib/format'
import { AgendaProjectionDetail } from './detail/AgendaProjectionDetail'
import { MetaRow } from './detail/MetaRow'
import { useAgendaDetail } from '@shared/state/calendar-agenda-detail'
import { useTeamsEnabled } from '@shared/components/teams/hooks'

import { CalendarTeamsSection } from './CalendarTeamsSection'
import { useCalendarReplies } from '@shared/state/calendar-replies'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import { CALENDAR_UNDO_MS } from '@shared/state/calendar-undo'

// 与会者头像 — mockup 同色, 6 色循环按 index. 数据驱动的头像底色循环表，本就该以
// hex 字面量定义（非 UI token 滥用），规则豁免。
// eslint-disable-next-line mailagent/no-raw-hex
const ATT_HUES = ['#6FA8DC', '#B58CDB', '#E89B4A', '#5DBA8C', '#E5634F', '#DB5B7C']

const RSVP_FALLBACK: Record<RsvpResponse, string> = {
  accept: '接受',
  tentative: '暂定',
  decline: '拒绝'
}
const RSVP_THIS_FALLBACK: Record<RsvpResponse, string> = {
  accept: '接受（仅这一场）',
  tentative: '暂定（仅这一场）',
  decline: '拒绝（仅这一场）'
}

/** 两次换场间隔短于这个数就算连着换。 */
const RAPID_SWITCH_MS = 400

const AI_BUTTON =
  'inline-flex flex-1 items-center justify-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-1.5 text-aux font-medium text-ink-fg transition-colors hover:bg-ink-3'

interface Props {
  /** Null = 关闭抽屉. 抽屉永远 mount 走 CSS transition, occurrence 控制 .open. */
  occurrence: CalendarEventOccurrence | null
  onClose: () => void
  /** F5 — 撤销删除时 reopen drawer (传 setActive(target) 复活选中事件).
   *  可选, 不传则撤销只显示 toast 不 reopen. */
  onReopen?: (occ: CalendarEventOccurrence) => void
  /** 保存之后换了身份的场次 (整个系列改了时间, 或从这一场起拆成新系列)。 */
  onReplaced?: (occ: CalendarEventOccurrence) => void
  /** 关闭那一刻问日历：焦点该还给哪个日程。日历重拉后旧元素可能已经不在，所以不能在打开时记。
   *  返回 null 就还给打开前的元素。 */
  getReturnFocus?: () => HTMLElement | null
}

// F32 — pad 抽到 ./lib/format

function formatRange(t: TFunction, startIso: string, endIso: string, isAllDay: boolean): string {
  const s = new Date(startIso)
  const e = new Date(endIso)
  const dateStr = ymd(eventDay(s.getTime(), isAllDay))
  if (isAllDay) {
    const allDayLabel = t('calendar.shared.allDay', '全天')
    const days = Math.round((e.getTime() - s.getTime()) / 86400_000)
    const span = days > 1 ? ` ${t('calendar.drawer.spanDays', '· 跨 {n} 天', { n: days })}` : ''
    return `${dateStr} ${allDayLabel}${span}`
  }
  const t1 = `${pad(s.getHours())}:${pad(s.getMinutes())}`
  const t2 = `${pad(e.getHours())}:${pad(e.getMinutes())}`
  return `${dateStr}  ${t1} → ${t2}`
}

function RespBadge({ status }: { status: string }): React.ReactElement {
  const { t } = useTranslation()
  const RESP_MAP: Record<string, { cls: string; label: string }> = {
    ACCEPTED: { cls: 'resp-accepted', label: t('calendar.drawer.resp.accepted', '已接受') },
    TENTATIVE: { cls: 'resp-tentative', label: t('calendar.drawer.resp.tentative', '暂定') },
    DECLINED: { cls: 'resp-declined', label: t('calendar.drawer.resp.declined', '已拒绝') },
    'NEEDS-ACTION': { cls: 'resp-needs', label: t('calendar.drawer.resp.needsAction', '待回复') }
  }
  const s = (status || '').toUpperCase()
  const m = RESP_MAP[s] ?? { cls: 'resp-tentative', label: status || '—' }
  return <span className={`resp-badge ${m.cls}`}>{m.label}</span>
}

function attRespCls(r?: string): string {
  const ATT_RESP_CLS: Record<string, string> = {
    ACCEPTED: 'a',
    TENTATIVE: 't',
    DECLINED: 'd',
    'NEEDS-ACTION': 'n'
  }
  return ATT_RESP_CLS[(r || '').toUpperCase()] ?? 't'
}

function AttRow({
  attendee,
  hue
}: {
  attendee: CalendarEventAttendee
  hue: string
}): React.ReactElement {
  const { t } = useTranslation()
  const ATT_RESP_TXT: Record<string, string> = {
    ACCEPTED: t('calendar.drawer.resp.accepted', '已接受'),
    TENTATIVE: t('calendar.drawer.resp.tentative', '暂定'),
    DECLINED: t('calendar.drawer.resp.declined', '已拒绝'),
    'NEEDS-ACTION': t('calendar.drawer.resp.needsAction', '待回复')
  }
  function attRespTxt(r?: string): string {
    if (!r) return ''
    return ATT_RESP_TXT[r.toUpperCase()] ?? r
  }

  const name = attendee.name || attendee.email
  const initial = (name || '?').slice(0, 1).toUpperCase()
  return (
    <div className="att-row">
      <span className="att-avatar" style={{ background: hue }} aria-hidden>
        {initial}
      </span>
      <div className="min-w-0 flex-1">
        <div className="att-name truncate">{name}</div>
        {attendee.name && attendee.email !== attendee.name && (
          <div className="att-email truncate">{attendee.email}</div>
        )}
      </div>
      {attendee.response && (
        <span className={`att-resp ${attRespCls(attendee.response)}`}>
          {attRespTxt(attendee.response)}
        </span>
      )}
    </div>
  )
}

export function EventDetailDrawer({
  occurrence: selected,
  onClose,
  onReopen,
  onReplaced,
  getReturnFocus
}: Props): React.ReactElement {
  const { t } = useTranslation()
  // 还没写进 Exchange 的新建日程没有详情可看，也不能编辑或删除：点它不开抽屉。
  const target = selected && !isPendingCreateUid(selected.ical_uid) ? selected : null
  // P4d — 投影条目 (matter / agent)。与 occurrence 是两个槽位, 同时有值时投影在前。
  const projection = useAgendaDetail((s) => s.entry)
  // `target` 是服务端那一行, 删除、编辑、回复按它定位; `occurrence` 是现在该显示的样子
  // (刚改过的时间、标题和回复状态, 本地数据几十秒后才追上)。
  const overrides = useCalendarTimeOverrides((s) => s.overrides)
  const replies = useCalendarReplies((s) => s.replies)
  const occurrence = useMemo(
    () => (target ? displayOccurrence(target, overrides, replies) : null),
    [target, overrides, replies]
  )
  const open = occurrence !== null || projection !== null
  const opts = target
    ? {
        icalUid: target.ical_uid,
        recurrenceId: target.recurrence_id,
        source: narrowCalendarSource(target.source)
      }
    : null
  const {
    data: detail,
    isLoading,
    isError: detailError,
    refetch: refetchDetail
  } = useCalendarEvent(opts)

  const mailApi = useMailApi()
  const navigate = useNavigate()
  const teamsEnabled = useTeamsEnabled()

  // Phase 2.5 §11.6 — userEmail 用于判 isOwner. 跟 Sidebar 同 query key,
  // react-query 缓存 share, settings 不会因 drawer 反复重拉.
  const { data: settings } = useQuery({
    queryKey: qk.settings.all(),
    queryFn: () => mailApi.settings.get(),
    staleTime: 5 * 60_000
  })
  const userEmail = settings?.userEmail ?? null
  // task 07-15 问题2 — RSVP 门控单源 canRsvpFor: organizer 非空且 ≠ 自己才有
  // RSVP; 空 organizer (自建事件经 Exchange 回读被吃掉) 按 owner 渲染, 编辑/
  // 删除照常, 不给必失败的 RSVP 三键。
  const canRsvp = canRsvpFor(occurrence?.organizer, userEmail)
  const isOwner = !!occurrence && !canRsvp

  // 阶段2·2.3 — 「关联邮件」真联动: ical_uid → email_meeting 反查来源邀请邮件
  // (批1 地基 eventSourceEmail; occurrence.related_email_internal_id 恒 NULL,
  // 调研 P1-3 定罪后弃用). null = 无映射 (纯 caldav 事件), 渲染既有空态.
  const { data: sourceEmail, isLoading: sourceEmailLoading } = useQuery({
    queryKey: qk.calendar.sourceEmail(occurrence?.ical_uid),
    queryFn: () => mailApi.calendar.eventSourceEmail(occurrence!.ical_uid),
    // P4d — 门控从 `open` 收窄到「有 occurrence」: 投影形态也让抽屉 open, 但它没有
    // ical_uid, 沿用 open 会让 queryFn 拿着 undefined 发一次必失败的反查。
    enabled: occurrence !== null,
    staleTime: 60_000
  })

  // P5 — 时间冲突: 以本场起止窗查同窗口 occurrences。queryKey 与邮件详情邀请卡的
  // 冲突 chip 同一把 (缓存共享, 日历写后/同步后 events 族 invalidate 顺带刷新);
  // 判据单源 lib/conflict.ts, 与日/周事件块、议程行同一把尺子。
  // 🔴 这里查的是真日历事件, **不吃**二级栏的日历勾选 —— 勾掉某个日历是「不想看」,
  // 不是「那场会不存在了」, 详情页不该跟着把已经存在的冲突藏起来。
  const selfCandidate = useMemo(() => {
    const self = occurrence ? candidateFromOccurrence(occurrence) : null
    // id 取服务端那一行的, 刚改过时间的会才不会跟自己的旧时间「冲突」。
    return self && target ? { ...self, id: occurrenceKey(target) } : null
  }, [occurrence, target])
  const conflictQ = useQuery({
    queryKey: qk.calendar.inviteConflicts(
      occurrence?.occurrence_start_iso ?? '',
      occurrence?.occurrence_end_iso ?? ''
    ),
    queryFn: () =>
      mailApi.calendar.eventsList({
        fromIso: occurrence!.occurrence_start_iso,
        toIso: occurrence!.occurrence_end_iso
      }),
    // 本场不占时间 (全天 / 已取消 / 自己已拒) 就没有冲突可谈, 连查都不查。
    enabled: selfCandidate !== null,
    staleTime: 60_000
  })
  const conflicts = useMemo((): ConflictCandidate[] => {
    if (!selfCandidate || !conflictQ.data) return []
    return conflictsFor(
      selfCandidate,
      conflictQ.data.map(candidateFromOccurrence).filter((c): c is ConflictCandidate => c !== null)
    )
  }, [selfCandidate, conflictQ.data])

  const setActiveEmail = useActiveEmail((s) => s.setActive)
  const setActiveMailbox = useMailbox((s) => s.setActive)
  const setEmailView = useEmailFilter((s) => s.setView)

  // 跳转复用 CommandPalette.activateHit 同款机制: 先同步 EmailList 的 view +
  // mailbox 让目标行真的会出现在列表, 再 setActive(navTarget) —— navTarget 豁免
  // EmailList active-reset 并触发滚动定位 (useEmailListRows 滚动 effect).
  const openSourceEmailInInbox = (src: EventSourceEmail): void => {
    const view: EmailView = viewForMailbox(src.mailbox)
    if (src.mailbox) setActiveMailbox(src.mailbox)
    setEmailView(view)
    setActiveEmail(src.internal_id, { navTarget: true })
    onClose()
    void navigate({ to: '/', search: { view } })
  }

  // 打开编辑时冻结编辑目标: 后台重拉会换掉 occurrence 的引用, 表单跟着重置会丢掉正在改的内容。
  const [editTarget, setEditTarget] = useState<{
    target: CalendarEventOccurrence
    shown: CalendarEventOccurrence
    /** 从「继续编辑」重新打开：直接接着写收起的草稿。 */
    resume?: boolean
  } | null>(null)
  const closeEdit = useCallback(() => setEditTarget(null), [])
  // 收起草稿时记下是哪一场，「继续编辑」重新打开同一个表单。
  const lastEditRef = useRef<{
    target: CalendarEventOccurrence
    shown: CalendarEventOccurrence
  } | null>(null)
  useEffect(() => {
    if (editTarget) lastEditRef.current = { target: editTarget.target, shown: editTarget.shown }
  }, [editTarget])
  const resumeEdit = useCallback(() => {
    const last = lastEditRef.current
    if (last) setEditTarget({ ...last, resume: true })
  }, [])

  // keepPreviousData: 刚切过来时 detail 可能还是上一个日程的, UID 对不上的不算数。
  const ownDetail = detail && detail.ical_uid === target?.ical_uid ? detail : null
  const isSeries = !!target && (isSeriesMember(target) || !!ownDetail?.rrule)
  // 列表数据还没到时点开的条目是临时拼的 (agendaLayout.resolveMailOccurrence, status 为空),
  // 看不出是不是周期会议: 等详情回来; 详情也读不到就照样问范围 (后端对单次日程忽略范围)。
  const seriesUnknown = !!target && !isSeries && !target.status && !ownDetail
  // 读失败时详情可能还是上一场的（keepPreviousData），不能一直显示骨架。
  const detailFailed = detailError && !ownDetail
  // 详情还是上一场的也算没到：按住 J / K 换场时不能闪出上一场的描述和会议链接。
  const detailPending = !detailFailed && (isLoading || (!!detail && !ownDetail))
  // 刚改过、还在撤销窗口或等同步回来的描述，先按新值显示。
  const pendingDescription = target
    ? pendingOverrideFor(target, overrides)?.description
    : undefined
  const description = pendingDescription ?? ownDetail?.description
  const deletePending = seriesUnknown && detailPending

  const deleteEvent = useEventDelete()
  const [deleteScopeOpen, setDeleteScopeOpen] = useState(false)
  const closeDeleteScope = useCallback(() => setDeleteScopeOpen(false), [])
  if (deleteScopeOpen && !target) setDeleteScopeOpen(false)

  const handleDelete = (scope: RecurrenceScope | null): void => {
    if (!target) return
    setDeleteScopeOpen(false)
    onClose()
    // F5 — drawer 挂在 Layout 层 (单 mount), 撤销后由 Layout 复活选中。
    deleteEvent(target, scope, () => onReopen?.(target))
  }

  // 阶段2·2.5 — Join: url/location/description 按序提取 Teams/Zoom/Meet 链接.
  // description 在 detail (event-get) 里, 加载完成前 Join 仅凭 url/location 判定.
  const meetingLink = extractMeetingLink({
    url: occurrence?.url,
    location: occurrence?.location,
    description
  })
  const hasMeeting = !!(
    meetingLink ||
    occurrence?.url ||
    occurrence?.location?.toLowerCase().includes('teams.microsoft.com')
  )

  const nowMs = useNowTick()
  const joinNow = meetingLink && occurrence && isJoinTime(occurrence, nowMs) ? meetingLink : null
  const started =
    !!occurrence && nowMs >= eventStartMs(occurrence.occurrence_start_iso, occurrence.is_all_day)

  const askAi = (kind: 'followUp' | 'prep'): void => {
    if (!occurrence) return
    const facts = {
      title: occurrence.summary || t('calendar.shared.untitled', '未命名日程'),
      time: formatRange(
        t,
        occurrence.occurrence_start_iso,
        occurrence.occurrence_end_iso,
        occurrence.is_all_day
      ),
      organizer: occurrence.organizer
        ? t('calendar.drawer.aiPrompt.organizer', '，组织者：{name}', {
            name: normalizeEmail(occurrence.organizer)
          })
        : ''
    }
    useAIChatPanel.getState().setMode('sidebar')
    startChatWithPrompt(
      kind === 'followUp'
        ? t(
            'calendar.drawer.aiPrompt.followUp',
            '请结合日历里的会议「{title}」（时间：{time}{organizer}）和相关邮件，帮我整理当前情况和下一步跟进建议。',
            facts
          )
        : t(
            'calendar.drawer.aiPrompt.prep',
            '请为即将开始的会议「{title}」（时间：{time}{organizer}）做会前准备：查找相关历史邮件和待办，按「会议背景 / 相关邮件要点 / 未决问题 / 建议准备事项」四部分简要输出。',
            facts
          ),
      sourceEmail?.internal_id ?? null
    )
  }

  // 当前 response_status (用于 RSVP button .sel 高亮 + label "待回复" 提示)
  const myResp = (occurrence?.response_status || '').toUpperCase()
  const isNeedsAction = myResp === 'NEEDS-ACTION'

  // P4d — 关闭恒清两个槽位: 投影是 store 态, 只调 onClose (Layout 的 setActive(null))
  // 会把它留在那儿, 下次开抽屉还是上一条投影。
  const closeAll = (): void => {
    useAgendaDetail.getState().close()
    onClose()
  }

  // j/k 巡航的 Enter (CalendarLayout.handleOpenSelected) 与时间轴上的 EventBlock 都直接
  // 走 onSelect, 绕开点击分流 —— 投影还开着时它会一直压在邮件详情上面。occurrence **换了**
  // 就让位。
  //
  // 🔴 判据是「换了」不是「非空」: 挂载时两边都可能已有值 (先点了一封会再点事项截止, 或
  // 抽屉重挂时 active 还是旧的), 按非空清会把刚打开的投影当场关掉。
  const occKey = target ? `${target.ical_uid}|${target.occurrence_start_iso}` : null
  const prevOccKey = useRef(occKey)
  useEffect(() => {
    if (occKey !== null && occKey !== prevOccKey.current) useAgendaDetail.getState().close()
    prevOccKey.current = occKey
  }, [occKey])

  // 关闭的那次提交里问好焦点还给谁，Drawer 随后读它。投影条目在日历上没有选中态，不问。
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const wasProjection = useRef(false)
  useLayoutEffect(() => {
    if (open) {
      wasProjection.current = projection !== null
      returnFocusRef.current = null
    } else if (!wasProjection.current) {
      returnFocusRef.current = getReturnFocus?.() ?? null
    }
  }, [open, projection, getReturnFocus])

  // 抽屉开着换了一场：从头看起，内容淡入（按住 J / K 连着换时不淡，免得一直闪）；原来有焦点的按钮如果不在了，焦点收回标题，键盘不会掉到页面上。
  const contentRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const lastSwitchMs = useRef(0)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const reduceMotion = useReducedMotion()
  const shownKey = projection ? null : occKey
  const prevShownKey = useRef(shownKey)
  useGSAP(
    () => {
      const switched = prevShownKey.current !== null
      const changed = prevShownKey.current !== shownKey
      prevShownKey.current = shownKey
      if (!changed || shownKey === null) return
      if (document.activeElement === document.body) titleRef.current?.focus({ preventScroll: true })
      if (bodyRef.current) bodyRef.current.scrollTop = 0
      const now = performance.now()
      const rapid = now - lastSwitchMs.current < RAPID_SWITCH_MS
      lastSwitchMs.current = now
      if (!switched || !contentRef.current) return
      if (reduceMotion || rapid) {
        gsap.killTweensOf(contentRef.current)
        gsap.set(contentRef.current, { opacity: 1 })
        return
      }
      gsap.fromTo(
        contentRef.current,
        { opacity: 0 },
        { opacity: 1, duration: DUR.base, overwrite: 'auto' }
      )
    },
    { dependencies: [shownKey, reduceMotion] }
  )

  const canOperate =
    target !== null && projection === null && isOwner && caps.write && !editTarget && !deleteScopeOpen
  const openEdit = (): void => {
    if (target && occurrence && !seriesUnknown) setEditTarget({ target, shown: occurrence })
  }
  const requestDelete = (): void => {
    if (deletePending) return
    if (isSeries || seriesUnknown) setDeleteScopeOpen(true)
    else handleDelete(null)
  }
  const byKey = (evt: KeyboardEvent, action: () => void): boolean => {
    if (evt.repeat || calendarKeysYield(evt.target)) return false
    evt.preventDefault()
    action()
    return true
  }
  useKeymapShortcut('calEditEvent', (evt) => byKey(evt, openEdit), { enabled: canOperate })
  // 详情开着时 ↩ 也是编辑（选中后 ↩ 打开详情，再按一次 ↩ 编辑）；焦点在按钮或链接上时让它自己处理。
  useKeymapShortcut(
    'calOpenSelected',
    (evt) => !activatesOnEnter(evt.target) && byKey(evt, openEdit),
    { enabled: canOperate && !seriesUnknown }
  )
  useKeymapShortcut('calDeleteEvent', (evt) => byKey(evt, requestDelete), { enabled: canOperate })

  // ⌘K 改期与 ⌥ 方向键同一判据：列表数据里的这一场（不是临时拼的），自己是组织者，不是全天。
  const reschedule = useEventReschedule()
  const canNudge = canOperate && !!target?.status && !target.is_all_day
  const nudge = (shift: (ms: number) => number): void => {
    if (target) reschedule(target, nudgedTimes(target, shift))
  }

  const reply = useEventRsvp()
  const rsvpCommand = (
    response: RsvpResponse,
    icon: PaletteCommand['icon'],
    shortcut: ShortcutId
  ): PaletteCommand => ({
    id: response,
    label: isSeries
      ? t(`calendar.drawer.palette.${response}This`, RSVP_THIS_FALLBACK[response])
      : t(`calendar.drawer.rsvp.${response}`, RSVP_FALLBACK[response]),
    keywords: [response, RSVP_FALLBACK[response]],
    icon,
    shortcut,
    enabled: !isOwner && caps.rsvp,
    run: () => {
      if (!occurrence || !target) return
      reply(
        {
          uid: occurrence.ical_uid,
          title: occurrence.summary,
          source: narrowCalendarSource(occurrence.source),
          // 周期会议从这里回复只作用于这一场；要回复整个系列用抽屉里的范围开关。
          scope: isSeries ? 'this' : null,
          originIso: isSeries ? occurrenceOriginIso(target) : null,
          serverStatus: target.response_status ?? ''
        },
        response
      )
    }
  })
  useRegisterPaletteCommands(
    'calendar-event',
    [
      {
        id: 'join',
        label: t('calendar.join.button', '加入会议'),
        keywords: ['join meeting', '加入会议', '入会'],
        icon: Video,
        enabled: meetingLink !== null,
        run: () => {
          if (meetingLink) openMeetingLink(meetingLink)
        }
      },
      {
        id: 'edit',
        label: t('calendar.drawer.ops.edit', '编辑'),
        keywords: ['edit event', '编辑日程'],
        icon: Pencil,
        shortcut: 'calEditEvent',
        enabled: isOwner && caps.write && !seriesUnknown,
        run: openEdit
      },
      {
        id: 'nudgeLater',
        label: t('calendar.drawer.palette.nudgeLater', '推后 15 分钟'),
        keywords: ['later 15 minutes reschedule', '推后 改期'],
        icon: Clock,
        shortcut: 'calNudgeTime',
        enabled: canNudge,
        run: () => nudge(nudgeByMinutes(1))
      },
      {
        id: 'nudgeTomorrow',
        label: t('calendar.drawer.palette.nudgeNextDay', '挪到后一天'),
        keywords: ['next day tomorrow reschedule', '挪到明天 后一天 改期'],
        icon: CalendarArrowUp,
        shortcut: 'calNudgeDay',
        enabled: canNudge,
        run: () => nudge(nudgeByDays(1))
      },
      rsvpCommand('accept', Check, 'calAccept'),
      rsvpCommand('tentative', CircleHelp, 'calTentative'),
      rsvpCommand('decline', X, 'calDecline'),
      {
        id: 'followUp',
        label: t('calendar.drawer.aiFollowUp', 'AI 跟进这场会'),
        keywords: ['follow up with ai', 'AI 跟进'],
        icon: Sparkles,
        run: () => askAi('followUp')
      },
      {
        id: 'prep',
        label: t('calendar.drawer.meetingPrep', '会前准备'),
        keywords: ['prep with ai', 'meeting prep', '会前准备'],
        icon: Sparkles,
        enabled: !started,
        run: () => askAi('prep')
      },
      {
        id: 'delete',
        label: isSeries
          ? t('calendar.drawer.ops.deleteScoped', '删除…')
          : t('calendar.drawer.ops.delete', '删除'),
        keywords: ['delete event', '删除日程'],
        icon: Trash2,
        shortcut: 'calDeleteEvent',
        enabled: isOwner && caps.write && !deletePending,
        run: requestDelete
      }
    ],
    {
      title: t('calendar.drawer.palette.title', '这场日程 · {title}', {
        title: occurrence?.summary || t('calendar.shared.untitled', '未命名日程')
      }),
      // 还不知道自己是不是组织者时（设置没读到）不给命令，免得给错角色。编辑表单或删除范围
      // 盖着时撤下，免得在它上面又改这一场。
      enabled:
        occurrence !== null &&
        projection === null &&
        userEmail !== null &&
        !editTarget &&
        !deleteScopeOpen
    }
  )

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(nextOpen) => !nextOpen && closeAll()}
        ariaLabel={
          projection?.title || occurrence?.summary || t('calendar.drawer.ariaFallback', '日程详情')
        }
        width={420}
        returnFocusRef={returnFocusRef}
      >
        {projection && <AgendaProjectionDetail entry={projection} onClose={closeAll} />}
        {!projection && occurrence && (
          <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
            <div className="dw-head">
              <span className="dw-accent" aria-hidden />
              <div className="flex-1 min-w-0">
                {/* §11.6 — 角色 badge: 组织者 / 与会者 */}
                <span className={cn('dw-role', isOwner ? 'owner' : 'attendee')}>
                  {isOwner ? (
                    <>
                      <Crown size={10} strokeWidth={2.2} />
                      {t('calendar.drawer.role.owner', '组织者')}
                    </>
                  ) : (
                    <>
                      <User size={10} strokeWidth={2.2} />
                      {t('calendar.drawer.role.attendee', '与会者')}
                    </>
                  )}
                </span>
                <h2
                  ref={titleRef}
                  className="dw-title outline-none"
                  tabIndex={-1}
                  data-autofocus
                >
                  {occurrence.summary || (
                    <span className="empty-field">
                      {t('calendar.shared.untitled', '未命名日程')}
                    </span>
                  )}
                </h2>
              </div>
              <HoverTip
                asChild
                text={t('calendar.drawer.closeTitle', '关闭')}
                shortcut="calClose"
              >
                <button
                  type="button"
                  className="dw-close"
                  onClick={onClose}
                  aria-label={t('calendar.shared.closeAria', '关闭')}
                >
                  <X size={16} strokeWidth={2} />
                </button>
              </HoverTip>
            </div>

            <div ref={bodyRef} className="dw-body scrollbar-thin">
              <MetaRow label={t('calendar.drawer.meta.time', '时间')}>
                <span className="meta-v mono">
                  {formatRange(
                    t,
                    occurrence.occurrence_start_iso,
                    occurrence.occurrence_end_iso,
                    occurrence.is_all_day
                  )}
                </span>
              </MetaRow>

              {/* P5 — 无冲突时整行不渲染: 这是「有事才说一声」的轻提示, 每场会都
                  挂一行「无冲突」只会把真正要看的那行淹掉。 */}
              {conflicts.length > 0 && (
                <MetaRow
                  icon={<AlertTriangle size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.conflict', '时间冲突')}
                >
                  <span className="text-warn">
                    {t('calendar.invite.conflictCount', '与 {n} 场日程重叠', {
                      n: conflicts.length
                    })}
                  </span>
                  <div className="mt-1.5">
                    {conflicts.map((c) => (
                      <div key={c.id} className="truncate text-[11px] text-ink-fg-2">
                        <span className="mono">
                          {shortTime(new Date(c.startMs).toISOString())}–
                          {shortTime(new Date(c.endMs).toISOString())}
                        </span>{' '}
                        {c.title || t('calendar.shared.untitled', '未命名日程')}
                      </div>
                    ))}
                  </div>
                </MetaRow>
              )}

              {occurrence.calendar_name && (
                <MetaRow label={t('calendar.drawer.meta.calendar', '日历')}>
                  <span>{occurrence.calendar_name}</span>
                </MetaRow>
              )}

              <MetaRow
                icon={<MapPin size={13} strokeWidth={2} />}
                label={t('calendar.drawer.meta.location', '地点')}
              >
                {occurrence.location ? (
                  <span className="break-all">{occurrence.location}</span>
                ) : (
                  <span className="empty-field">—</span>
                )}
              </MetaRow>

              {occurrence.organizer && (
                <MetaRow
                  icon={<User size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.organizer', '组织者')}
                >
                  <span className="meta-v mono">
                    {occurrence.organizer}
                    {isOwner && (
                      <span className="empty-field" style={{ fontStyle: 'normal', marginLeft: 6 }}>
                        {t('calendar.drawer.me', '(我)')}
                      </span>
                    )}
                  </span>
                </MetaRow>
              )}

              {occurrence.attendees && occurrence.attendees.length > 0 && (
                <MetaRow
                  icon={<Users size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.attendees', '与会者')}
                >
                  <div>
                    {t('calendar.drawer.attendeeCount', '{n} 人', {
                      n: occurrence.attendees.length
                    })}
                  </div>
                  <div className="mt-1.5">
                    {occurrence.attendees.slice(0, 12).map((a, i) => (
                      <AttRow key={i} attendee={a} hue={ATT_HUES[i % ATT_HUES.length]} />
                    ))}
                    {occurrence.attendees.length > 12 && (
                      <div className="att-row text-[11px] text-ink-fg-2">
                        {t('calendar.drawer.moreAttendees', '… 还有 {n} 位', {
                          n: occurrence.attendees.length - 12
                        })}
                      </div>
                    )}
                  </div>
                </MetaRow>
              )}

              {occurrence.response_status && !isOwner && (
                <MetaRow label={t('calendar.drawer.meta.myResponse', '我的回复')}>
                  <RespBadge status={occurrence.response_status} />
                </MetaRow>
              )}

              {hasMeeting && (
                <MetaRow
                  icon={<Video size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.meetingLink', '会议链接')}
                >
                  {meetingLink && !joinNow && (
                    <HoverTip
                      asChild
                      text={t('calendar.join.title', '加入会议 — 在 {p} 中打开', {
                        p: MEETING_PROVIDER_LABEL[meetingLink.provider]
                      })}
                    >
                      <button
                        type="button"
                        className="cal-join-btn"
                        onClick={() => openMeetingLink(meetingLink)}
                      >
                        <Video size={13} strokeWidth={2.2} />
                        {t('calendar.join.button', '加入会议')}
                      </button>
                    </HoverTip>
                  )}
                  {occurrence.url ? (
                    <a
                      href={occurrence.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link-row"
                    >
                      <span className="font-mono text-[12px] break-all">
                        {occurrence.url.length > 60
                          ? occurrence.url.slice(0, 60) + '…'
                          : occurrence.url}
                      </span>
                      <ExternalLink size={11} strokeWidth={2} />
                    </a>
                  ) : !meetingLink ? (
                    <span className="link-row">
                      <Video size={11} strokeWidth={2} />
                      <span className="text-aux">
                        {t('calendar.drawer.teamsMeeting', 'Teams 会议')}
                      </span>
                    </span>
                  ) : joinNow ? (
                    <span>{MEETING_PROVIDER_LABEL[joinNow.provider]}</span>
                  ) : null}
                </MetaRow>
              )}

              {teamsEnabled && (
                <MetaRow
                  icon={<MessageSquare size={13} strokeWidth={2} />}
                  label={t('teams.meeting.sectionLabel', 'Teams 会议')}
                >
                  <CalendarTeamsSection
                    occurrence={occurrence}
                    onCloseParentDrawer={onClose}
                  />
                </MetaRow>
              )}

              <MetaRow
                icon={<Mail size={13} strokeWidth={2} />}
                label={t('calendar.drawer.meta.relatedEmail', '关联邮件')}
              >
                {sourceEmail ? (
                  // 阶段2·2.3 — 来源邀请邮件摘要卡: 点击跳 inbox 并选中定位该行
                  // (F13 阶段0 只回 inbox 不定位, 此处接真联动).
                  <HoverTip
                    asChild
                    text={t('calendar.drawer.sourceEmail.openTitle', '在收件箱中定位该邮件')}
                  >
                  <button
                    type="button"
                    className="cal-srcmail"
                    onClick={() => openSourceEmailInInbox(sourceEmail)}
                  >
                    <span className="cal-srcmail-subject truncate">
                      {sourceEmail.subject ||
                        t('calendar.drawer.sourceEmail.noSubject', '(无主题)')}
                    </span>
                    <span className="cal-srcmail-meta truncate">
                      {sourceEmail.sender_name || sourceEmail.sender || '—'}
                      {sourceEmail.date_received
                        ? ' · ' + sourceEmail.date_received.slice(0, 10)
                        : ''}
                      {sourceEmail.linked_email_count > 1
                        ? ' · ' +
                          t('calendar.drawer.sourceEmail.linkedCount', '共 {n} 封', {
                            n: sourceEmail.linked_email_count
                          })
                        : ''}
                    </span>
                    <ExternalLink size={11} strokeWidth={2} className="cal-srcmail-ext" />
                  </button>
                  </HoverTip>
                ) : sourceEmailLoading ? (
                  <span className="skel" style={{ width: '60%' }} />
                ) : (
                  <span className="empty-field">
                    {t('calendar.drawer.noRelatedEmail', '无关联邮件')}
                  </span>
                )}
              </MetaRow>

              {detailFailed ? (
                <MetaRow label={t('calendar.drawer.meta.description', '描述')}>
                  <span className="empty-field">
                    {t('calendar.drawer.detailFailed', '没读到描述和重复规则')}
                  </span>
                  <button
                    type="button"
                    className="ml-2 text-ink-fg-1 underline underline-offset-2 hover:text-ink-fg"
                    onClick={() => void refetchDetail()}
                  >
                    {t('common.reload', '重新加载')}
                  </button>
                </MetaRow>
              ) : detailPending ? (
                <MetaRow label={t('calendar.drawer.meta.rrule', '重复规则')}>
                  <span className="skel" style={{ width: '70%' }} />
                </MetaRow>
              ) : ownDetail?.rrule ? (
                <MetaRow label={t('calendar.drawer.meta.rrule', '重复规则')}>
                  <span title={ownDetail.rrule}>{describeRRule(ownDetail.rrule, t)}</span>
                </MetaRow>
              ) : null}

              {detailPending && pendingDescription === undefined ? (
                <MetaRow label={t('calendar.drawer.meta.description', '描述')}>
                  <span className="skel" style={{ width: '88%' }} />
                  <span className="skel" style={{ width: '70%' }} />
                </MetaRow>
              ) : description ? (
                <MetaRow label={t('calendar.drawer.meta.description', '描述')}>
                  <div className="desc-box scrollbar-thin">{description}</div>
                </MetaRow>
              ) : null}
            </div>

            {/* ═══ Phase 2.5 §11.6 — dw-foot RSVP vs owner 分流 ═══
                阶段 3 (#11) — 能力表门控: owner 编辑/删除区走 caps.write,
                attendee RSVP 区走 caps.rsvp (写端点就绪后两端 true). */}
            <div className="dw-foot">
              {joinNow && (
                <HoverTip
                  asChild
                  text={t('calendar.join.title', '加入会议 — 在 {p} 中打开', {
                    p: MEETING_PROVIDER_LABEL[joinNow.provider]
                  })}
                >
                  <button
                    type="button"
                    className="cal-join-btn w-full justify-center"
                    onClick={() => openMeetingLink(joinNow)}
                  >
                    <Video size={13} strokeWidth={2.2} />
                    {t('calendar.join.button', '加入会议')}
                  </button>
                </HoverTip>
              )}
              {isOwner
                ? caps.write && (
                    /* owner: 单行 [编辑.btn-op.edit] [删除.btn-op.delete] */
                    <div className="owner-ops-row">
                      {seriesUnknown ? (
                        <HoverTip
                          asChild
                          text={t(
                            'calendar.drawer.ops.editPending',
                            '还没读到这场日程的完整信息，暂时不能编辑'
                          )}
                        >
                          <button
                            type="button"
                            className={cn('btn-op', !joinNow && 'edit')}
                            aria-disabled
                          >
                            <Pencil size={13} strokeWidth={2} />
                            {t('calendar.drawer.ops.edit', '编辑')}
                          </button>
                        </HoverTip>
                      ) : (
                        <HoverTip
                          asChild
                          text={t(
                            'calendar.drawer.ops.editTitle',
                            '编辑这个日程，保存到 Exchange 日历'
                          )}
                          shortcut="calEditEvent"
                        >
                          <button
                            type="button"
                            className={cn('btn-op', !joinNow && 'edit')}
                            onClick={openEdit}
                          >
                            <Pencil size={13} strokeWidth={2} />
                            {t('calendar.drawer.ops.edit', '编辑')}
                          </button>
                        </HoverTip>
                      )}
                      <HoverTip
                        asChild
                        text={
                          isSeries
                            ? t(
                                'calendar.drawer.ops.deleteScopedTitle',
                                '先选删除哪些场次，删除后 {seconds} 秒内可撤销',
                                { seconds: CALENDAR_UNDO_MS / 1000 }
                              )
                            : t(
                                'calendar.drawer.ops.deleteTitle',
                                '删除这个日程，{seconds} 秒内可撤销',
                                { seconds: CALENDAR_UNDO_MS / 1000 }
                              )
                        }
                        shortcut="calDeleteEvent"
                      >
                        <button
                          type="button"
                          className="btn-op delete"
                          aria-disabled={deletePending || undefined}
                          onClick={requestDelete}
                        >
                          <Trash2 size={13} strokeWidth={2} />
                          {isSeries
                            ? t('calendar.drawer.ops.deleteScoped', '删除…')
                            : t('calendar.drawer.ops.delete', '删除')}
                        </button>
                      </HoverTip>
                    </div>
                  )
                : /* attendee: RSVP 高亮 + 第二行 disabled owner ops + 🔒 note */
                  caps.rsvp && (
                    <>
                      <div className="rsvp-label">
                        <Check size={11} strokeWidth={2} />
                        {t('calendar.drawer.rsvp.label', '我的回复')}
                        {isNeedsAction
                          ? ' ' + t('calendar.drawer.rsvp.labelPending', '· 待回复')
                          : ''}
                      </div>
                      <div className="flex flex-col gap-2">
                        <RsvpButtons
                          uid={occurrence.ical_uid}
                          title={occurrence.summary}
                          source={narrowCalendarSource(occurrence.source)}
                          originIso={isSeries && target ? occurrenceOriginIso(target) : null}
                          serverStatus={target?.response_status ?? ''}
                          scope={isSeries ? 'choose' : null}
                          rowClassName="rsvp-row"
                          shortcuts={userEmail !== null}
                        />
                      </div>
                      <div className="owner-ops-row secondary">
                        {/* 为什么不能改写在下面的 ops-note 里，按钮本身不再挂提示。 */}
                        <button type="button" className="btn-op" disabled>
                          <Pencil size={13} strokeWidth={2} />
                          {t('calendar.drawer.ops.edit', '编辑')}
                        </button>
                        <button type="button" className="btn-op" disabled>
                          <Trash2 size={13} strokeWidth={2} />
                          {t('calendar.drawer.ops.delete', '删除')}
                        </button>
                      </div>
                      <div className="ops-note">
                        <Lock size={11} strokeWidth={2} />
                        {t('calendar.drawer.ops.ownerOnly', '只能由组织者修改')}
                      </div>
                    </>
                  )}

              <div className="mt-2.5 flex items-center gap-2">
                <button type="button" onClick={() => askAi('followUp')} className={AI_BUTTON}>
                  <Sparkles size={13} strokeWidth={2} />
                  <span>{t('calendar.drawer.aiFollowUp', 'AI 跟进这场会')}</span>
                </button>
                {!started && (
                  <button type="button" onClick={() => askAi('prep')} className={AI_BUTTON}>
                    <Sparkles size={13} strokeWidth={2} />
                    <span>{t('calendar.drawer.meetingPrep', '会前准备')}</span>
                  </button>
                )}
              </div>

              <Disclosure className="mt-2.5" title={t('calendar.drawer.techDetails', '技术详情')}>
                <div className="fm">
                  UID: {occurrence.ical_uid}
                  <br />
                  {t('calendar.drawer.sourceLabel', '来源')}: {occurrence.source}
                  {occurrence.is_recurrence_instance &&
                    ' · ' + t('calendar.drawer.rruleInstance', '周期会议中的一场')}
                  {ownDetail?.rrule && (
                    <>
                      <br />
                      {ownDetail.rrule}
                    </>
                  )}
                </div>
              </Disclosure>
            </div>
          </div>
        )}
      </Drawer>

      {/* Phase 2.3 — edit modal (occurrence 预填 = edit 语义) */}
      <EventFormModal
        open={editTarget !== null}
        onClose={closeEdit}
        occurrence={editTarget?.target ?? null}
        shown={editTarget?.shown}
        resumeDraft={editTarget?.resume}
        onResume={resumeEdit}
        onReplaced={onReplaced}
      />

      <RecurrenceScopeDialog
        open={deleteScopeOpen}
        verb="delete"
        title={occurrence?.summary ?? ''}
        date={
          occurrence
            ? eventDay(Date.parse(occurrence.occurrence_start_iso), occurrence.is_all_day)
            : new Date()
        }
        body={t('calendar.recurrenceScope.deleteBody', '删除哪些场次？')}
        onSelect={handleDelete}
        onCancel={closeDeleteScope}
      />
    </>
  )
}
