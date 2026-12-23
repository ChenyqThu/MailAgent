// 日程详情侧栏：日历右边的一栏，没有遮罩，开着时日历照常用。放不下时浮在日历右侧上面。
//
// 按自己的身份分两种操作:
//   - 组织者 (organizer === user.email): 编辑、删除
//   - 与会者: 我的回复三键 + 一句「只能由组织者修改」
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
// (整段在同一个组件里, 只换渲染分支) —— F5 说的「Layout 单挂详情让 deleteMut 不随
// 切换卸载」这条不变。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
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
  openMeetingLink,
  type MeetingLink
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
import { matchesKeymap, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { isEditableTarget } from '@shared/hooks/useShortcut'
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
import { DUR, gsap, useGSAP } from '@shared/lib/gsap'
import { viewForMailbox } from '@shared/lib/mailboxSemantics'
import { narrowCalendarSource } from '@shared/lib/calendarSource'
import {
  CalendarArrowUp,
  Check,
  CircleHelp,
  Clock,
  ExternalLink,
  Pencil,
  Sparkles,
  Trash2,
  Video,
  X
} from '@shared/components/icons'
import { Avatar } from '@shared/components/ui/Avatar'
import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'
import { qk } from '@shared/lib/queryKeys'
import { eventDay, eventStartMs } from './lib/eventDays'
import { dayText, eventTimeText, shortTime } from './lib/format'
import { AgendaProjectionDetail } from './detail/AgendaProjectionDetail'
import { DetailHeader } from './detail/DetailHeader'
import { DetailSection } from './detail/DetailSection'
import { MetaGroup, MetaRow } from './detail/MetaRow'
import { useAgendaDetail } from '@shared/state/calendar-agenda-detail'
import { useCalendarView } from '@shared/state/calendar-view'
import { useToastInset } from '@shared/state/toast-inset'
import { useTeamsEnabled } from '@shared/components/teams/hooks'

import { CalendarTeamsSection } from './CalendarTeamsSection'
import { useCalendarReplies } from '@shared/state/calendar-replies'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import { CALENDAR_UNDO_MS } from '@shared/state/calendar-undo'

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

const PANEL_WIDTH = 360
/** 侧栏占位之后日历网格至少还要这么宽，不够就浮起来。 */
const MIN_GRID_WIDTH = 620

/** 还不能编辑或删除时，按钮看着是禁用的，但仍能聚焦，悬停提示说明原因。 */
const BLOCKED = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

function UrlLink({ url }: { url: string }): React.ReactElement {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all rounded-[var(--r-small)] underline decoration-ink-fg-3 underline-offset-2 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
    >
      {url.length > 60 ? url.slice(0, 60) + '…' : url}
      <ExternalLink
        size={14}
        strokeWidth={2}
        aria-hidden
        className="ml-1 inline align-[-2px] text-ink-fg-2"
      />
    </a>
  )
}

interface Props {
  /** null = 没有选中日程（投影条目开着时侧栏仍然在）。 */
  occurrence: CalendarEventOccurrence | null
  onClose: () => void
  /** F5 — 撤销删除时重新打开详情。可选, 不传则撤销只显示 toast. */
  onReopen?: (occ: CalendarEventOccurrence) => void
  /** 保存之后换了身份的场次 (整个系列改了时间, 或从这一场起拆成新系列)。 */
  onReplaced?: (occ: CalendarEventOccurrence) => void
  /** 日历的视图区，选中的日程在里面带 `.is-selected`：收起后焦点还给它，焦点在它上面时按 ↩ 是编辑。 */
  viewRef?: RefObject<HTMLElement | null>
}

/** 地点里的会议链接换成「Teams 会议」这样的名字，不显示一长串网址。 */
function locationText(t: TFunction, location: string): string {
  return location.replace(/https:\/\/\S+/gi, (url) => {
    const link = extractMeetingLink({ location: url })
    if (link) return providerName(t, link)
    return url.toLowerCase().includes('teams.microsoft.com')
      ? t('calendar.drawer.teamsMeeting', 'Teams 会议')
      : url
  })
}

function providerName(t: TFunction, link: MeetingLink): string {
  return t('calendar.drawer.providerMeeting', '{p} 会议', {
    p: MEETING_PROVIDER_LABEL[link.provider]
  })
}

/** 邮件日期认不出来时原样显示。 */
function mailDayText(t: TFunction, raw: string): string {
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? raw : dayText(t, d)
}

/** 认不得的回复状态原样显示。 */
function respText(t: TFunction, status: string): string {
  const labels: Record<string, string> = {
    ACCEPTED: t('calendar.drawer.resp.accepted', '已接受'),
    TENTATIVE: t('calendar.drawer.resp.tentative', '暂定'),
    DECLINED: t('calendar.drawer.resp.declined', '已拒绝'),
    'NEEDS-ACTION': t('calendar.drawer.resp.needsAction', '待回复')
  }
  return labels[status.toUpperCase()] ?? status
}

function AttRow({ attendee }: { attendee: CalendarEventAttendee }): React.ReactElement {
  const { t } = useTranslation()
  const name = attendee.name || attendee.email
  return (
    <div className="flex items-center gap-2.5 border-b border-[var(--hairline)] py-2 leading-5 last:border-b-0">
      <Avatar name={attendee.name || attendee.email.split('@')[0]} id={attendee.email} size={28} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-ink-fg">{name}</div>
        {attendee.name && attendee.email !== attendee.name && (
          <div className="truncate text-ink-fg-2">{attendee.email}</div>
        )}
      </div>
      {attendee.response && (
        <span className="shrink-0 text-ink-fg-2">{respText(t, attendee.response)}</span>
      )}
    </div>
  )
}

/** 侧栏占位还是浮起，以及它的左缘离窗口右缘多远（右上角的提示给它让位）。右边可能还开着 AI 侧栏，
 *  所以量的是日历这一块的宽度，不是窗口宽度。 */
function usePanelPlacement(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean
): { floating: boolean; inset: number } {
  const [placement, setPlacement] = useState({ floating: false, inset: PANEL_WIDTH })
  useLayoutEffect(() => {
    const row = panelRef.current?.parentElement
    if (!open || !row) return
    const measure = (): void => {
      const { width, right } = row.getBoundingClientRect()
      const floating = width > 0 && width < PANEL_WIDTH + MIN_GRID_WIDTH
      const inset = Math.max(0, window.innerWidth - right) + PANEL_WIDTH
      setPlacement((cur) =>
        cur.floating === floating && cur.inset === inset ? cur : { floating, inset }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [panelRef, open])
  return placement
}

export function EventDetailPanel({
  occurrence: selected,
  onClose,
  onReopen,
  onReplaced,
  viewRef
}: Props): React.ReactElement {
  const { t } = useTranslation()
  // 还没写进 Exchange 的新建日程没有详情可看，也不能编辑或删除：点它不开详情。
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
  // react-query 缓存 share, settings 不会因侧栏反复重拉.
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
  const organizerEmail = normalizeEmail(occurrence?.organizer)
  // 组织者只带邮箱，名字从与会者里找，同一个人两处的头像才一样。
  const organizerName =
    occurrence?.attendees?.find((a) => normalizeEmail(a.email) === organizerEmail)?.name ||
    organizerEmail.split('@')[0]!

  // 阶段2·2.3 — 「关联邮件」真联动: ical_uid → email_meeting 反查来源邀请邮件
  // (批1 地基 eventSourceEmail; occurrence.related_email_internal_id 恒 NULL,
  // 调研 P1-3 定罪后弃用). null = 无映射 (纯 caldav 事件), 渲染既有空态.
  const { data: sourceEmail, isLoading: sourceEmailLoading } = useQuery({
    queryKey: qk.calendar.sourceEmail(occurrence?.ical_uid),
    queryFn: () => mailApi.calendar.eventSourceEmail(occurrence!.ical_uid),
    // 投影形态也让侧栏 open, 但它没有 ical_uid, 所以看的是「有 occurrence」。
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

  const panelRef = useRef<HTMLElement>(null)
  const { floating, inset } = usePanelPlacement(panelRef, open)
  useToastInset(open ? inset : null)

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
  const pendingDescription = target ? pendingOverrideFor(target, overrides)?.description : undefined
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
    // F5 — 详情挂在 Layout 层 (单 mount), 撤销后由 Layout 复活选中。
    deleteEvent(target, scope, () => onReopen?.(target))
  }

  // 阶段2·2.5 — Join: url/location/description 按序提取 Teams/Zoom/Meet 链接.
  // description 在 detail (event-get) 里, 加载完成前 Join 仅凭 url/location 判定.
  const meetingLink = extractMeetingLink({
    url: occurrence?.url,
    location: occurrence?.location,
    description
  })
  const nowMs = useNowTick()
  const joinNow = meetingLink && occurrence && isJoinTime(occurrence, nowMs) ? meetingLink : null
  const started =
    !!occurrence && nowMs >= eventStartMs(occurrence.occurrence_start_iso, occurrence.is_all_day)

  const askAi = (kind: 'followUp' | 'prep'): void => {
    if (!occurrence) return
    const facts = {
      title: occurrence.summary || t('calendar.shared.untitled', '未命名日程'),
      time: eventTimeText(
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
  // 会把它留在那儿, 下次打开还是上一条投影。
  const closeAll = (): void => {
    useAgendaDetail.getState().close()
    onClose()
  }

  // j/k 巡航的 Enter (CalendarLayout.handleOpenSelected) 与时间轴上的 EventBlock 都直接
  // 走 onSelect, 绕开点击分流 —— 投影还开着时它会一直压在邮件详情上面。occurrence **换了**
  // 就让位。
  //
  // 🔴 判据是「换了」不是「非空」: 挂载时两边都可能已有值 (先点了一封会再点事项截止, 或
  // 侧栏重挂时 active 还是旧的), 按非空清会把刚打开的投影当场关掉。
  const occKey = target ? `${target.ical_uid}|${target.occurrence_start_iso}` : null
  const prevOccKey = useRef(occKey)
  useEffect(() => {
    if (occKey !== null && occKey !== prevOccKey.current) useAgendaDetail.getState().close()
    prevOccKey.current = occKey
  }, [occKey])

  // 最后一次操作是按键还是指针：按键打开时焦点进侧栏标题、不做动画；指针点开时焦点留在日程上。
  const lastInput = useRef<'key' | 'pointer'>('key')
  // 焦点刚才在不在侧栏里。有焦点的按钮随内容一起没了时，焦点会掉到页面上，靠它认出来再接住。
  const hadFocus = useRef(false)
  const openerRef = useRef<Element | null>(null)
  useEffect(() => {
    const onKey = (): void => {
      lastInput.current = 'key'
    }
    const onPointer = (evt: PointerEvent): void => {
      lastInput.current = 'pointer'
      if (!(evt.target instanceof Node) || !panelRef.current?.contains(evt.target)) {
        hadFocus.current = false
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])
  const focusTitle = (): void =>
    panelRef.current
      ?.querySelector<HTMLElement>('[data-detail-title]')
      ?.focus({ preventScroll: true })

  const contentRef = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  const shownKey = projection ? `projection|${projection.id}` : occKey
  const prevShownKey = useRef<string | null>(null)
  useGSAP(
    () => {
      const prev = prevShownKey.current
      if (prev === shownKey) return
      prevShownKey.current = shownKey
      const focusLost = document.activeElement === document.body && hadFocus.current
      if (shownKey === null) {
        hadFocus.current = false
        if (!focusLost) return
        const opener = openerRef.current
        const selectedEl = viewRef?.current?.querySelector<HTMLElement>('.is-selected')
        const back =
          selectedEl ?? (opener instanceof HTMLElement && opener.isConnected ? opener : null)
        back?.focus({ preventScroll: true })
        return
      }
      if (prev === null) openerRef.current = document.activeElement
      if (prev === null ? lastInput.current === 'key' : focusLost) focusTitle()
      const content = contentRef.current
      if (!content) return
      const body = content.querySelector('[data-detail-body]')
      if (body) body.scrollTop = 0
      // 换日程时内容直接换掉，只有打开侧栏那一下淡入。
      if (prev !== null || reduceMotion || lastInput.current === 'key') {
        if (gsap.getTweensOf(content).length > 0) {
          gsap.killTweensOf(content)
          gsap.set(content, { clearProps: 'opacity,transform' })
        }
        return
      }
      gsap.fromTo(
        content,
        { opacity: 0, x: 8 },
        { opacity: 1, x: 0, duration: DUR.fast, overwrite: 'auto', clearProps: 'opacity,transform' }
      )
    },
    { dependencies: [shownKey, reduceMotion] }
  )

  const canOperate =
    target !== null &&
    projection === null &&
    isOwner &&
    caps.write &&
    !editTarget &&
    !deleteScopeOpen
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
  // 焦点在日历里选中的那个日程上时，由下面 capture 阶段的监听接。
  useKeymapShortcut(
    'calOpenSelected',
    (evt) => !activatesOnEnter(evt.target) && byKey(evt, openEdit),
    { enabled: canOperate && !seriesUnknown }
  )
  useKeymapShortcut('calDeleteEvent', (evt) => byKey(evt, requestDelete), { enabled: canOperate })

  // Esc 收起。一次只退一层：焦点在菜单、弹窗、AI 侧栏或输入框里时归它们。
  const handleEscape = (evt: KeyboardEvent): void => {
    if (evt.key !== 'Escape' || evt.defaultPrevented || evt.isComposing) return
    if (isEditableTarget(evt.target) || calendarKeysYield(evt.target)) return
    evt.preventDefault()
    closeAll()
  }
  // 焦点在选中的日程上时按 ↩：日程自己会当成又点了一次，把侧栏收起来，所以要在它之前接住。
  // 能编辑就编辑，不能编辑就把焦点送进侧栏。
  const handleSelectedEnter = (evt: KeyboardEvent): void => {
    const el = evt.target
    if (projection !== null || !(el instanceof HTMLElement) || !el.matches('.is-selected')) return
    if (!matchesKeymap(evt, 'calOpenSelected') || !viewRef?.current?.contains(el)) return
    if (calendarKeysYield(el)) return
    evt.preventDefault()
    evt.stopPropagation()
    if (evt.repeat) return
    if (canOperate && !seriesUnknown) openEdit()
    else focusTitle()
  }
  const keyHandlers = useRef({ handleEscape, handleSelectedEnter })
  useEffect(() => {
    keyHandlers.current = { handleEscape, handleSelectedEnter }
  })
  useEffect(() => {
    if (!open) return
    // 盖在日历上的弹层在同一次按键里先收起了自己，冒泡到这里时登记已经撤掉，所以在 capture 阶段记下。
    let covered = false
    const onCapture = (evt: KeyboardEvent): void => {
      covered = useCalendarView.getState().blockingOverlays > 0
      keyHandlers.current.handleSelectedEnter(evt)
    }
    const onBubble = (evt: KeyboardEvent): void => {
      if (!covered) keyHandlers.current.handleEscape(evt)
    }
    window.addEventListener('keydown', onCapture, true)
    window.addEventListener('keydown', onBubble)
    return () => {
      window.removeEventListener('keydown', onCapture, true)
      window.removeEventListener('keydown', onBubble)
    }
  }, [open])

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
          // 周期会议从这里回复只作用于这一场；要回复整个系列用侧栏里的范围开关。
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

  // 地点没填、链接写在别处时也显示「Teams 会议」。
  const location =
    locationText(t, occurrence?.location ?? '') || (meetingLink ? providerName(t, meetingLink) : '')
  // 认不出是哪家会议的网址没有「加入会议」可用，单独留一行。
  const otherUrl = !meetingLink && occurrence?.url ? occurrence.url : null
  const attendees = occurrence?.attendees ?? []

  return (
    <>
      {open && (
        <aside
          ref={panelRef}
          aria-label={t('calendar.drawer.ariaFallback', '日程详情')}
          data-testid="event-detail-panel"
          data-floating={floating || undefined}
          onFocus={() => {
            hadFocus.current = true
          }}
          onBlur={(evt) => {
            if (evt.relatedTarget && !evt.currentTarget.contains(evt.relatedTarget)) {
              hadFocus.current = false
            }
          }}
          className={cn(
            'flex max-w-full shrink-0 flex-col overflow-hidden border-l border-[var(--hairline)]',
            floating && 'absolute inset-y-0 right-0 z-30 bg-ink-1 [box-shadow:var(--pop-shadow)]'
          )}
          style={{ width: PANEL_WIDTH }}
        >
          <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
            {projection && <AgendaProjectionDetail entry={projection} onClose={closeAll} />}
            {!projection && occurrence && (
              <>
                <DetailHeader
                  role={
                    isOwner
                      ? t('calendar.drawer.role.owner', '组织者')
                      : t('calendar.drawer.role.attendee', '与会者')
                  }
                  title={occurrence.summary}
                  onClose={closeAll}
                />

                <div
                  data-detail-body
                  data-testid="event-detail-body"
                  className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-4"
                >
                  <MetaGroup>
                    <MetaRow label={t('calendar.drawer.meta.time', '时间')}>
                      <span className="tabular-nums text-ink-fg">
                        {eventTimeText(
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
                      <MetaRow label={t('calendar.drawer.meta.conflict', '时间冲突')}>
                        <StatusText tone="warn" className="align-middle">
                          {t('calendar.invite.conflictCount', '与 {n} 场日程重叠', {
                            n: conflicts.length
                          })}
                        </StatusText>
                        {conflicts.map((c) => (
                          <div key={c.id} className="truncate text-ink-fg-2">
                            <span className="tabular-nums">
                              {shortTime(new Date(c.startMs).toISOString())} –{' '}
                              {shortTime(new Date(c.endMs).toISOString())}
                            </span>{' '}
                            {c.title || t('calendar.shared.untitled', '未命名日程')}
                          </div>
                        ))}
                      </MetaRow>
                    )}

                    {occurrence.calendar_name && (
                      <MetaRow label={t('calendar.drawer.meta.calendar', '日历')}>
                        {occurrence.calendar_name}
                      </MetaRow>
                    )}

                    <MetaRow label={t('calendar.drawer.meta.location', '地点')}>
                      {location || <span className="text-ink-fg-2">—</span>}
                    </MetaRow>

                    {otherUrl && (
                      <MetaRow label={t('calendar.drawer.meta.meetingLink', '会议链接')}>
                        <UrlLink url={otherUrl} />
                      </MetaRow>
                    )}

                    {occurrence.organizer && (
                      <MetaRow label={t('calendar.drawer.meta.organizer', '组织者')}>
                        <span className="flex items-start gap-2">
                          <span className="flex h-6 shrink-0 items-center">
                            <Avatar name={organizerName} id={organizerEmail} size={20} />
                          </span>
                          <span className="min-w-0 break-words">
                            {organizerName}
                            {isOwner && (
                              <span className="ml-1.5 text-ink-fg-2">
                                {t('calendar.drawer.me', '(我)')}
                              </span>
                            )}
                            {organizerName !== organizerEmail && (
                              <span className="block truncate leading-5 text-ink-fg-2">
                                {organizerEmail}
                              </span>
                            )}
                          </span>
                        </span>
                      </MetaRow>
                    )}

                    {detailPending && isSeriesMember(target!) ? (
                      <MetaRow label={t('calendar.drawer.meta.rrule', '重复规则')}>
                        <span className="skel mt-1.5" style={{ width: '70%' }} />
                      </MetaRow>
                    ) : ownDetail?.rrule ? (
                      <MetaRow label={t('calendar.drawer.meta.rrule', '重复规则')}>
                        <span title={ownDetail.rrule}>{describeRRule(ownDetail.rrule, t)}</span>
                      </MetaRow>
                    ) : null}
                  </MetaGroup>

                  <div data-testid="event-detail-actions" className="mb-5 flex flex-wrap gap-2">
                    {meetingLink && (
                      <HoverTip
                        asChild
                        text={t('calendar.join.title', '加入会议 — 在 {p} 中打开', {
                          p: MEETING_PROVIDER_LABEL[meetingLink.provider]
                        })}
                      >
                        <Button
                          type="button"
                          variant={joinNow ? 'default' : 'secondary'}
                          size="sm"
                          onClick={() => openMeetingLink(meetingLink)}
                        >
                          <Video />
                          {t('calendar.join.button', '加入会议')}
                        </Button>
                      </HoverTip>
                    )}
                    {!started && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => askAi('prep')}
                      >
                        {t('calendar.drawer.meetingPrep', '会前准备')}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => askAi('followUp')}
                    >
                      {t('calendar.drawer.aiFollowUp', 'AI 跟进这场会')}
                    </Button>
                    {/* 阶段 3 (#11) — 能力表门控: 编辑/删除走 caps.write, 我的回复走 caps.rsvp. */}
                    {isOwner && caps.write && (
                      <>
                        <HoverTip
                          asChild
                          text={
                            seriesUnknown
                              ? t(
                                  'calendar.drawer.ops.editPending',
                                  '还没读到这场日程的完整信息，暂时不能编辑'
                                )
                              : t(
                                  'calendar.drawer.ops.editTitle',
                                  '编辑这个日程，保存到 Exchange 日历'
                                )
                          }
                          shortcut={seriesUnknown ? undefined : 'calEditEvent'}
                        >
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className={BLOCKED}
                            aria-disabled={seriesUnknown || undefined}
                            onClick={openEdit}
                          >
                            {t('calendar.drawer.ops.edit', '编辑')}
                          </Button>
                        </HoverTip>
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
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className={BLOCKED}
                            aria-disabled={deletePending || undefined}
                            onClick={requestDelete}
                          >
                            {isSeries
                              ? t('calendar.drawer.ops.deleteScoped', '删除…')
                              : t('calendar.drawer.ops.delete', '删除')}
                          </Button>
                        </HoverTip>
                      </>
                    )}
                  </div>

                  {!isOwner && caps.rsvp && (
                    <DetailSection
                      title={
                        t('calendar.drawer.rsvp.label', '我的回复') +
                        (isNeedsAction
                          ? ' ' + t('calendar.drawer.rsvp.labelPending', '· 待回复')
                          : '')
                      }
                    >
                      <div className="flex flex-col gap-2">
                        <RsvpButtons
                          uid={occurrence.ical_uid}
                          title={occurrence.summary}
                          source={narrowCalendarSource(occurrence.source)}
                          originIso={isSeries && target ? occurrenceOriginIso(target) : null}
                          serverStatus={target?.response_status ?? ''}
                          scope={isSeries ? 'choose' : null}
                          rowClassName="flex gap-2 [&>button]:h-7"
                          shortcuts={userEmail !== null}
                        />
                      </div>
                      <p className="mt-2 text-ink-fg-2">
                        {t('calendar.drawer.ops.ownerOnly', '只能由组织者修改')}
                      </p>
                    </DetailSection>
                  )}

                  {attendees.length > 0 && (
                    <DetailSection
                      title={t('calendar.drawer.attendeesTitle', '与会者 · {n} 人', {
                        n: attendees.length
                      })}
                    >
                      {attendees.slice(0, 12).map((a, i) => (
                        <AttRow key={i} attendee={a} />
                      ))}
                      {attendees.length > 12 && (
                        <div className="pt-1 text-ink-fg-2">
                          {t('calendar.drawer.moreAttendees', '… 还有 {n} 位', {
                            n: attendees.length - 12
                          })}
                        </div>
                      )}
                    </DetailSection>
                  )}

                  {(sourceEmail || sourceEmailLoading) && (
                    <DetailSection title={t('calendar.drawer.meta.relatedEmail', '关联邮件')}>
                      {sourceEmail ? (
                        // 阶段2·2.3 — 来源邀请邮件: 点击跳 inbox 并选中定位该行.
                        <HoverTip
                          asChild
                          text={t('calendar.drawer.sourceEmail.openTitle', '在收件箱中定位该邮件')}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            className="-mx-2 h-auto w-[calc(100%+16px)] items-start justify-between px-2 py-1 text-left font-normal leading-5"
                            onClick={() => openSourceEmailInInbox(sourceEmail)}
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-ink-fg">
                                {sourceEmail.subject ||
                                  t('calendar.drawer.sourceEmail.noSubject', '(无主题)')}
                              </span>
                              <span className="block truncate text-ink-fg-2">
                                {sourceEmail.sender_name || sourceEmail.sender || '—'}
                                {sourceEmail.date_received
                                  ? ' · ' + mailDayText(t, sourceEmail.date_received)
                                  : ''}
                                {sourceEmail.linked_email_count > 1
                                  ? ' · ' +
                                    t('calendar.drawer.sourceEmail.linkedCount', '共 {n} 封', {
                                      n: sourceEmail.linked_email_count
                                    })
                                  : ''}
                              </span>
                            </span>
                            <ExternalLink className="mt-0.5 !size-3.5 text-ink-fg-2" />
                          </Button>
                        </HoverTip>
                      ) : (
                        <span className="skel mt-1.5" style={{ width: '60%' }} />
                      )}
                    </DetailSection>
                  )}

                  {teamsEnabled && (
                    <CalendarTeamsSection
                      key={occurrence.ical_uid}
                      occurrence={occurrence}
                      onCloseDetail={closeAll}
                    />
                  )}

                  {detailFailed ? (
                    <DetailSection title={t('calendar.drawer.meta.description', '描述')}>
                      <span>{t('calendar.drawer.detailFailed', '没读到描述和重复规则')}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-1"
                        onClick={() => void refetchDetail()}
                      >
                        {t('common.reload', '重新加载')}
                      </Button>
                    </DetailSection>
                  ) : detailPending && pendingDescription === undefined ? (
                    <DetailSection title={t('calendar.drawer.meta.description', '描述')}>
                      <span className="skel mt-1.5" style={{ width: '88%' }} />
                      <span className="skel" style={{ width: '70%' }} />
                    </DetailSection>
                  ) : description ? (
                    <DetailSection title={t('calendar.drawer.meta.description', '描述')}>
                      <div className="whitespace-pre-wrap break-words leading-6 text-ink-fg-1">
                        {description}
                      </div>
                    </DetailSection>
                  ) : null}

                  <Disclosure title={t('calendar.drawer.techDetails', '技术详情')}>
                    <div className="break-all text-aux text-ink-fg-2">
                      UID: <span className="font-mono text-meta">{occurrence.ical_uid}</span>
                      <br />
                      {t('calendar.drawer.sourceLabel', '来源')}: {occurrence.source}
                      {occurrence.is_recurrence_instance &&
                        ' · ' + t('calendar.drawer.rruleInstance', '周期会议中的一场')}
                      {ownDetail?.rrule && (
                        <>
                          <br />
                          <span className="font-mono text-meta">{ownDetail.rrule}</span>
                        </>
                      )}
                      {meetingLink && (
                        <>
                          <br />
                          {t('calendar.drawer.meta.meetingLink', '会议链接')}:{' '}
                          <UrlLink url={meetingLink.httpsUrl} />
                        </>
                      )}
                    </div>
                  </Disclosure>
                </div>
              </>
            )}
          </div>
        </aside>
      )}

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
