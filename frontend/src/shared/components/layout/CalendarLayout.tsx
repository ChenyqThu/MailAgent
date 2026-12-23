// 视觉复刻 mockup-calendar.html (2026-05-23) +
// Phase 2.5 §11.5 (mockup-calendar-ops.html) — 副 status bar 重做.
//
// 结构: toolbar + 视图区 (撑满剩余, 内含视图 + 内部
// .statusbar 用户向 metric + ℹ️ 点开的同步详情).
//
// PageFrame 已经提供 TitleBar + Sidebar + StatusBar 三段; main override
// 成 flex-col overflow-hidden 让视图区 own scroll, 避免双滚动条.

import { useNavigate, useSearch } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { CalendarErrorBoundary } from '../calendar/CalendarErrorBoundary'
import { qk } from '@shared/lib/queryKeys'
import { CalendarPage } from '../calendar/CalendarPage'
import { CalendarToolbar, type CalendarView } from '../calendar/CalendarToolbar'
import { EventDetailDrawer } from '../calendar/EventDetailDrawer'
import { useCalendarShortcuts } from '../calendar/hooks/useCalendarShortcuts'
import { useNudgeShortcuts } from '../calendar/hooks/useNudgeShortcuts'
import { useEventReschedule } from '../calendar/hooks/useEventReschedule'
import { useCalendarAgenda } from '../calendar/hooks/useCalendarAgenda'
import {
  pickSyncHead,
  relativeTime,
  stepViewDate,
  useCalendarEventsInWindow,
  useCalendarNames,
  useCalendarSyncStatus,
  useCalendarSyncTrigger,
  useNowTick
} from '../calendar/hooks/useCalendarEvents'
import { resolveMailOccurrence } from '../calendar/lib/agendaLayout'
import { isPendingCreateUid } from '../calendar/lib/pendingWrites'
import {
  calendarSyncErrorKind,
  calendarSyncErrorText,
  openAccountSettings
} from '../calendar/lib/calendarErrorText'
import { calendarCapabilities } from '../calendar/lib/capabilities'
import { eventDay, eventDays } from '../calendar/lib/eventDays'
import { shortTime, ymd } from '../calendar/lib/format'
import { nextJoinableMeeting, openMeetingLink } from '../calendar/lib/meeting-link'
import { newEventDefaults, type NewEventDefaults } from '../calendar/lib/newEventDefaults'
import { findLiveOccurrence } from '../calendar/lib/occurrence-key'
import { canRsvpFor } from '../calendar/lib/rsvp'
import { selectionFromExclusions } from '../calendar/lib/sourceTree'
import { countInWindow, viewCountWindow, type ViewCountRange } from '../calendar/lib/viewCount'

const caps = calendarCapabilities()
import {
  buildKeyNavSequence,
  keyNavWindow,
  matchFocusTarget,
  occurrenceKey,
  stepAnchor
} from '../calendar/lib/key-nav'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import {
  CalendarDaysIcon,
  ChevronLeft,
  ChevronRight,
  Info,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  Video
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import { StatusText } from '@shared/components/ui/StatusText'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { useAgendaDetail } from '@shared/state/calendar-agenda-detail'
import { useCalendarFocus, type CalendarFocusTarget } from '@shared/state/calendar-focus'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import { useCalendarView } from '@shared/state/calendar-view'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import { openNewEvent } from '@shared/state/new-event'
import { AgendaView } from '../calendar/views/AgendaView'
import { DayView } from '../calendar/views/DayView'
import { MonthView } from '../calendar/views/MonthView'
import { WeekView } from '../calendar/views/WeekView'
import type { CalendarEventOccurrence } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { DUR, gsap, useGSAP } from '@shared/lib/gsap'
import { CALENDAR_VIEWS } from '@shared/router-instance'

import { PageFrame } from './PageFrame'
import { AssistantChatDock } from '@shared/assistant/modal/AssistantChatDock'

// Lane D — 视图切换 cue: fade + x:±16 方向位移 (subtle, 非 parallax).
// 方向按 CALENDAR_VIEWS 索引差符号推导: 前进 (索引增大) dir=+1 (新视图从右
// x:+16 进), 后退 dir=-1 (从左). 切 view 时内部 view 分支整段 remount, 外层
// 包裹 div (持 ref) key 不变 → 对包裹做新内容入场 fromTo (旧 DOM 已被 React
// 同步替换, 无法退场动画; 入场淡入替换符合 §4.5 内容区瞬切语义).

/** 状态栏「本周 N 个日程」：按视图说清数的是哪段时间。 */
function eventCountText(t: TFunction, range: ViewCountRange, n: number): string {
  switch (range) {
    case 'today':
      return t('calendar.statusbar.rangeCount.today', '今天 {n} 个日程', { n })
    case 'day':
      return t('calendar.statusbar.rangeCount.day', '这一天 {n} 个日程', { n })
    case 'thisWeek':
      return t('calendar.statusbar.rangeCount.thisWeek', '本周 {n} 个日程', { n })
    case 'week':
      return t('calendar.statusbar.rangeCount.week', '这一周 {n} 个日程', { n })
    case 'thisMonth':
      return t('calendar.statusbar.rangeCount.thisMonth', '本月 {n} 个日程', { n })
    case 'month':
      return t('calendar.statusbar.rangeCount.month', '这个月 {n} 个日程', { n })
    case 'agenda':
      return t('calendar.statusbar.rangeCount.agenda', '未来 14 天 {n} 个日程', { n })
  }
}

function isoDateOnly(daysFromToday: number): string {
  const d = new Date()
  d.setDate(d.getDate() + daysFromToday)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 这一场在日历上显示在哪一天（刚改过期、还没同步回来的按新时间算）。 */
function shownDay(occ: CalendarEventOccurrence): Date {
  const override = useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]
  const startIso = override?.startIso ?? occ.occurrence_start_iso
  return eventDay(Date.parse(startIso), override?.isAllDay ?? occ.is_all_day)
}

/** 窗口按本地日期切，查询会带上相邻一天的全天日程；画不出来的不能当成要定位的那一场。 */
function shownInWindow(occ: CalendarEventOccurrence, fromIso: string, toIso: string): boolean {
  if (!occ.is_all_day) return true
  const { firstDay, lastDay } = eventDays(occ.occurrence_start_iso, occ.occurrence_end_iso, true)
  return lastDay.getTime() >= Date.parse(fromIso) && firstDay.getTime() < Date.parse(toIso)
}

export function CalendarLayout(): React.ReactElement {
  const { t } = useTranslation()
  const search = useSearch({ from: '/admin/calendar' }) as { view?: CalendarView }
  const navigate = useNavigate({ from: '/admin/calendar' })
  const lastView = useCalendarView((s) => s.lastView)
  const setLastView = useCalendarView((s) => s.setLastView)
  // 「周期会议」是偶尔才看的排查表, 不记成上次的视图, 下次进日历仍回到日程。
  const view: CalendarView =
    search.view ?? CALENDAR_VIEWS.find((v) => v === lastView && v !== 'recurring') ?? 'week'
  useEffect(() => {
    if (view !== 'recurring') setLastView(view)
  }, [view, setLastView])

  // P3 — currentDate 提升为模块级 store (calendar-view): 二级栏 (CalendarSourcePanel)
  // 靠它按同一个锚定日期算成员聚合窗口; 邮件里点会议邀请定位仍走 calendar-focus。
  const currentDate = useCalendarView((s) => s.currentDate)
  const setCurrentDate = useCalendarView((s) => s.setCurrentDate)
  // 历史菜单里显示当前月份，格式与工具条的期间标题同一条 i18n。
  useMainBreadcrumb(
    'calendar',
    t('calendar.shared.yearMonth', '{y} 年 {m} 月', {
      y: currentDate.getFullYear(),
      m: currentDate.getMonth() + 1
    })
  )
  // Phase 4·#1 —「按日历筛选」多选 (空 = 全部). client-side filter 不重 fetch.
  //
  // dogfood 轮 2 收敛: 权威状态迁到 calendar-view store 的**邮箱组排除集** ——
  // 二级栏日历源树的邮箱组和这个下拉动的是同一份数据, 两处不许各存一套选中态.
  // 这里只做「排除集 ⇄ 选中集」的换算: 三源视图 (月/日/周/日程) 直接读 store,
  // 下拉与走老 events 端点的 j-k 巡航收这个投影.
  const sources = useCalendarView((s) => s.sources)
  const excluded = useCalendarView((s) => s.excluded)
  const excludedMail = excluded.mail
  // query-optional: 读不到时不显示「按日历筛选」；读取失败由二级栏的日历源面板说明并给「重新加载」。
  const { data: calendarNames } = useCalendarNames()
  const calendars = useMemo(() => calendarNames ?? [], [calendarNames])
  const selectedCalendars = useMemo(
    () => selectionFromExclusions(calendars, excludedMail),
    [calendars, excludedMail]
  )
  const setSelectedCalendars = useCallback(
    (next: string[]): void => {
      useCalendarView.getState().setSelectedMembers('mail', calendars, next)
    },
    [calendars]
  )
  // F5 — 单一 active selected event, 4 view 通过 onSelect callback 上提.
  // Drawer 跟着挂在 Layout 层 (单 mount), 切 view 不丢, deleteMut hook 不
  // unmount → 修 Critical #4 deleteMut stale closure + 撤销可 reopen drawer.
  const [active, setActive] = useState<CalendarEventOccurrence | null>(null)
  // 2.7 (F18/UX-P0④) — j/k 巡航锚点, 与 active (drawer) 解耦: j/k 只动锚点
  // 不开抽屉, Enter 才把锚点提升为 active. 点击事件两者同落 (j/k 从点击处续航).
  const [anchor, setAnchor] = useState<CalendarEventOccurrence | null>(null)
  // 锚点在当前视图里的最新样子, 看不见 (翻走了 / 日历被关掉) 时为空。
  const anchorRef = useRef<CalendarEventOccurrence | null>(null)

  const handleSelect = useCallback((occ: CalendarEventOccurrence): void => {
    setAnchor(occ)
    setActive(occ)
  }, [])

  // 新建日程 (全局表单 NewEventHost), 先填的开始时间跟着正在看的日期。工具栏按钮、N 键、空态
  // 按钮、双击共用。
  const openCreate = useCallback(
    (at?: NewEventDefaults): void =>
      openNewEvent(at ?? newEventDefaults(view, useCalendarView.getState().currentDate, new Date())),
    [view]
  )

  const setView = useCallback(
    (v: CalendarView): void => {
      if (v === view) return
      if (v === 'recurring') {
        // 周期会议表没有时间轴, 选中的那一场在这里无处显示。
        setActive(null)
        setAnchor(null)
      } else if (anchorRef.current) {
        // 选中和抽屉都留着, 新视图翻到那一场所在的日期。
        setCurrentDate(shownDay(anchorRef.current))
      }
      void navigate({ search: { view: v } })
    },
    [navigate, view, setCurrentDate]
  )

  // Lane D — 视图切换入场动画. 包裹 view 区的稳定容器 (key 不变, 内部 view
  // remount), prevView 记上一视图算方向. reduced-motion 整段短路 (无 set/无 tween).
  const viewScopeRef = useRef<HTMLDivElement>(null)
  const prevViewRef = useRef<CalendarView>(view)
  const reduceMotion = useReducedMotion()
  useGSAP(
    () => {
      const el = viewScopeRef.current
      if (!el) return
      const prev = prevViewRef.current
      prevViewRef.current = view
      if (reduceMotion || prev === view) return
      const dir = Math.sign(CALENDAR_VIEWS.indexOf(view) - CALENDAR_VIEWS.indexOf(prev)) || 1
      gsap.fromTo(
        el,
        { autoAlpha: 0, x: dir * 16 },
        { autoAlpha: 1, x: 0, duration: DUR.base, overwrite: 'auto' }
      )
    },
    { dependencies: [view, reduceMotion], scope: viewScopeRef }
  )

  const { trigger: triggerSync, isPending: syncing } = useCalendarSyncTrigger()
  const { data: syncStatus } = useCalendarSyncStatus()
  const now = useNowTick()

  // §11.5 — 副 status bar 数据. recurring count: 90d 内 RRULE-bearing series (5min cache, mount auto fetch)
  const mailApi = useMailApi()
  const recurringSince = useMemo(() => isoDateOnly(-90), [])
  const { data: recurringList } = useQuery({
    queryKey: qk.calendar.recurringStatus90d(recurringSince),
    queryFn: () => mailApi.calendar.recurringDiscover({ since: recurringSince }),
    staleTime: 5 * 60_000
  })
  const recurringCount = recurringList?.length ?? null

  // Lane C (#5) — 拖拽改期: mutation 挂在 Layout (撤销窗口内切视图不丢);
  // userEmail 判组织者 (与 drawer 编辑门控同判据), 与 drawer 共用 settings 缓存.
  const reschedule = useEventReschedule()
  const { data: settings } = useQuery({
    queryKey: qk.settings.all(),
    queryFn: () => mailApi.settings.get(),
    staleTime: 5 * 60_000
  })
  const userEmail = settings?.userEmail ?? null
  const onReschedule = caps.write ? reschedule : undefined

  // F19/Q6 — 健康优先选行统一走 pickSyncHead (与 CalendarViewEmpty 同源,
  // 孤儿行场景不再上绿下红同屏矛盾; 工具条那处 sync-pill 08-27 P3 已退役).
  const head = pickSyncHead(syncStatus)
  const ctag = head?.ctag ?? null
  const lastIso = head?.last_incremental_sync_at_iso ?? head?.last_full_sync_at_iso ?? null
  const lastDate = lastIso ? new Date(lastIso) : null
  const lastSyncLabel = lastDate
    ? relativeTime(lastDate)
    : t('calendar.statusbar.noSync', '尚未同步')
  const lastError = head?.last_error ?? null
  const calendarsLabel = head?.calendar_name ?? t('calendar.statusbar.calendarFallback', '日历')

  // 2.7 — j/k 巡航序列: Layout 用与当前视图相同的窗口参数跑同一
  // useCalendarEventsInWindow (同 queryKey → react-query 缓存命中, 零额外
  // IPC); recurring 无时间轴, enabled=false 不发查询也不参与巡航.
  const navWindow = useMemo(() => keyNavWindow(view, currentDate), [view, currentDate])
  const navRange = { fromIso: navWindow?.fromIso ?? '', toIso: navWindow?.toIso ?? '' }
  // query-optional: 只给键盘巡航、抽屉跟新和定位用；读取失败由视图自己显示。
  const { data: navEvents, isFetching: navFetching } = useCalendarEventsInWindow(
    navRange,
    selectedCalendars,
    navWindow !== null
  )
  // 视图实际画出来的同一份数据 (组开关和日历筛选都已生效)。
  const agenda = useCalendarAgenda(navRange, sources, navWindow !== null, excluded)
  const navEntries = agenda.data
  // 状态栏只数这段时间里看得见的条数; 还在读、或显示的还是上一段时间的数据时不显示。
  const countWindow = viewCountWindow(view, currentDate, new Date(now))
  const eventCount =
    countWindow && navEntries && !agenda.isPlaceholderData
      ? { range: countWindow.range, n: countInWindow(navEntries, countWindow) }
      : null
  // 抽屉和高亮跟着最新数据走: 编辑、回复、改期同步回来之后, 点开时的快照已经过时 (例外场次
  // 连 id 都会换)。抽屉里的日程不在当前窗口时沿用快照; 锚点不沿用, 否则按 Enter 会打开刚删掉的
  // 日程。
  const liveActive = useMemo(
    () => active && ((navEvents && findLiveOccurrence(navEvents, active)) ?? active),
    [navEvents, active]
  )
  // 键盘只在看得见的日程之间走: 关掉的日历不进序列, 锚点也不能停在上面。没有时间轴的视图里查询
  // 停了, 但 navEntries 还留着上一个视图的数据, 所以要先看 navWindow。
  const navSeq = useMemo(
    () =>
      navWindow && navEntries
        ? buildKeyNavSequence(
            view,
            navEntries
              // 还没写进 Exchange 的新建日程打不开详情，不进键盘序列。
              .filter((e) => e.source === 'mail' && !isPendingCreateUid(e.icalUid))
              .map((e) => resolveMailOccurrence(e, navEvents ?? []))
          )
        : null,
    [view, navWindow, navEntries, navEvents]
  )
  const liveAnchor = useMemo(
    () => (anchor && navSeq ? findLiveOccurrence(navSeq, anchor) : anchor),
    [navSeq, anchor]
  )
  const selected = liveAnchor ?? liveActive
  const selectedKey = selected ? occurrenceKey(selected) : null
  // 序列/锚点走 ref — j/k handler 保持稳定引用, keydown listener 不随数据
  // refetch / 每次巡航 re-bind.
  const navSeqRef = useRef<CalendarEventOccurrence[]>([])
  useEffect(() => {
    navSeqRef.current = navSeq ?? []
  }, [navSeq])
  useEffect(() => {
    anchorRef.current = liveAnchor
  }, [liveAnchor])

  // 抽屉里现在是哪一场。投影条目 (事项 / Agent 排程) 开着时, j/k 也要换到日程上。
  const activeRef = useRef<CalendarEventOccurrence | null>(null)
  useEffect(() => {
    activeRef.current = liveActive
  }, [liveActive])

  // 2.7 — 选中变化或切视图后把目标滚进视口; 目标视图的数据可能还没到, 等它画出来再滚。四视图
  // 选中元素统一 .is-selected 标记; agenda 跨天多命中取首个 (最早一天).
  const revealRef = useRef(false)
  useEffect(() => {
    const scope = viewScopeRef.current
    revealRef.current = anchor !== null
    if (!anchor || !scope) return
    // 焦点原来在另一个日程上时跟着走, 否则按 Enter 打开的是焦点所在的旧日程。
    const el = scope.querySelector<HTMLElement>('.is-selected')
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || !scope.contains(focused)) return
    if (!el) focused.blur()
    else if (!el.contains(focused)) el.focus({ preventScroll: true })
  }, [anchor, view])
  useEffect(() => {
    if (!revealRef.current) return
    const el = viewScopeRef.current?.querySelector('.is-selected')
    if (!el) return
    revealRef.current = false
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [anchor, view, navSeq])

  // 2.2↔2.7 —「在日历中查看」跨面定位读侧: MeetingInviteCard 写 pending
  // target (calendar-focus store) 后 navigate 过来; 此处 consume (单次消费)
  // → 日期跳转, 匹配交给下方 effect. 视图不切 — 写侧 navigate 已显式带
  // view ('today': 小时级 timeline 定位最准), 读侧不二次决策.
  const pendingFocus = useCalendarFocus((s) => s.pending)
  const [focusTarget, setFocusTarget] = useState<
    (CalendarFocusTarget & { readonly requestedAt: number }) | null
  >(null)
  useEffect(() => {
    if (!pendingFocus) return
    const target = useCalendarFocus.getState().consume()
    if (!target) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 跨面 one-shot 信号消费 (照 AiChatPanel 先例): consume() 带清空 store 副作用, 只能在 effect 做, 消费结果落两个本地 state.
    setFocusTarget({ ...target, requestedAt: Date.now() })
    setCurrentDate(new Date(target.dateIso))
  }, [pendingFocus, setCurrentDate])

  // 匹配: 等当前视图窗口覆盖目标日期且数据就位 (isFetching 排除 keepPreviousData 旧窗口留屏)
  // 在渲染期完成一次定位收敛 + 清 target。
  if (focusTarget && navWindow && !navFetching && navEvents) {
    const targetMs = Date.parse(focusTarget.dateIso)
    if (targetMs >= Date.parse(navWindow.fromIso) && targetMs < Date.parse(navWindow.toIso)) {
      const match = matchFocusTarget(
        buildKeyNavSequence(
          view,
          navEvents.filter((o) => shownInWindow(o, navWindow.fromIso, navWindow.toIso))
        ),
        focusTarget,
        focusTarget.requestedAt
      )
      if (match) {
        setAnchor(match)
        if (focusTarget.openDrawer) {
          setActive(match)
        }
      }
      setFocusTarget(null)
    }
  }

  // useCallback 包 callback — 让 useCalendarShortcuts 的 keydown listener 不会
  // 每次 CalendarLayout re-render 都 unbind+re-bind (闭包问题 §4.5)
  // 2.7 — 日期步进/跳今天清巡航锚点 (窗口变了, 旧锚点大概率不在序列);
  // active (drawer) 沿用现语义不动.
  const handleToday = useCallback(() => {
    setAnchor(null)
    setCurrentDate(new Date())
  }, [setCurrentDate])
  const handlePrev = useCallback(() => {
    setAnchor(null)
    // store setter 无 updater 形态 — 从 store 现读再步进 (getState 不入 deps)。
    setCurrentDate(stepViewDate(view, -1, useCalendarView.getState().currentDate))
  }, [view, setCurrentDate])
  const handleNext = useCallback(() => {
    setAnchor(null)
    setCurrentDate(stepViewDate(view, 1, useCalendarView.getState().currentDate))
  }, [view, setCurrentDate])
  const handleDateChange = useCallback(
    (d: Date) => {
      setAnchor(null)
      setCurrentDate(d)
    },
    [setCurrentDate]
  )
  const handleSync = useCallback(() => triggerSync({ full: true }), [triggerSync])
  const stepEvent = useCallback((dir: 1 | -1): void => {
    const cur = anchorRef.current ?? activeRef.current
    const next = stepAnchor(navSeqRef.current, cur ? occurrenceKey(cur) : null, dir, Date.now())
    if (!next) return
    setAnchor(next)
    // 抽屉开着: 内容跟着换, 高亮和抽屉里始终是同一场。
    if (activeRef.current || useAgendaDetail.getState().entry) setActive(next)
  }, [])
  const handleNextEvent = useCallback(() => stepEvent(1), [stepEvent])
  const handlePrevEvent = useCallback(() => stepEvent(-1), [stepEvent])
  const handleOpenSelected = useCallback(() => {
    const cur = anchorRef.current
    if (cur) setActive(cur)
  }, [])

  const hasDateNav = view === 'today' || view === 'week' || view === 'month'
  const [datePickerOpen, setDatePickerOpen] = useState(false)
  useCalendarShortcuts({
    onView: setView,
    onToday: handleToday,
    onPrev: handlePrev,
    onNext: handleNext,
    onSync: handleSync,
    // 阶段 3 (#11) — caps.write 门控, 与 Toolbar [+ 新建] 按钮同一判定.
    onNew: caps.write ? openCreate : undefined,
    onNextEvent: handleNextEvent,
    onPrevEvent: handlePrevEvent,
    // 抽屉开着时 ↩ 是编辑，归抽屉。
    onOpenSelected: active ? undefined : handleOpenSelected,
    hasDateNav
  })
  const onCreate = caps.write ? openCreate : undefined
  // ⌥ + 方向键改期: 与拖动同一判据 —— 列表数据里有这一场 (不是临时拼出来的), 自己是组织者。
  useNudgeShortcuts(
    () =>
      selected &&
      navEvents?.includes(selected) &&
      userEmail !== null &&
      !canRsvpFor(selected.organizer, userEmail)
        ? selected
        : null,
    onReschedule
  )

  // 抽屉关掉后焦点回到选中的日程。
  const getReturnFocus = useCallback(
    () => viewScopeRef.current?.querySelector<HTMLElement>('.is-selected') ?? null,
    []
  )

  // ⌘K 里的日历命令。「加入会议」看的是此刻, 与正在看哪一周无关; 窗口取本周, 与周视图共用缓存。
  const thisWeek = keyNavWindow('week', new Date(now))!
  // query-optional: 读不到时只是不出现「加入会议」命令。
  const { data: thisWeekEvents } = useCalendarEventsInWindow({
    fromIso: thisWeek.fromIso,
    toIso: thisWeek.toIso
  })
  const joinable = nextJoinableMeeting(thisWeekEvents ?? [], now)
  const overlayOpen = useCalendarView((s) => s.blockingOverlays > 0)
  useRegisterPaletteCommands(
    'calendar',
    [
      {
        id: 'join',
        label: t('calendar.palette.join', '加入会议「{title}」', {
          title: joinable?.occ.summary || t('calendar.shared.untitled', '未命名日程')
        }),
        keywords: ['join next meeting', '加入下一场会议'],
        icon: Video,
        enabled: joinable !== null,
        run: () => {
          if (joinable) openMeetingLink(joinable.link)
        }
      },
      {
        id: 'new',
        label: t('calendar.palette.newEvent', '新建日程'),
        keywords: ['new event create meeting', '新建日程 会议'],
        icon: PlusIcon,
        shortcut: 'calNewEvent',
        enabled: caps.write,
        run: () => openCreate()
      },
      // 与工具栏一致：列表从今天起、周期会议表没有时间轴，跳到今天、上一段、下一段在那里都没有意义。
      {
        id: 'today',
        label: t('calendar.palette.today', '跳到今天'),
        keywords: ['go to today', '跳到今天'],
        icon: CalendarDaysIcon,
        shortcut: 'calToday',
        enabled: hasDateNav,
        run: handleToday
      },
      {
        id: 'jumpToDate',
        label: t('calendar.palette.jumpToDate', '跳到日期…'),
        keywords: ['go to date jump pick day', '跳到日期 某一天 选日期'],
        icon: CalendarDaysIcon,
        enabled: hasDateNav,
        run: () => setDatePickerOpen(true)
      },
      {
        id: 'prev',
        label: t('calendar.palette.prev', '上一段时间'),
        keywords: ['previous period back', '上一段 上一周 上个月'],
        icon: ChevronLeft,
        shortcut: 'calPrevNext',
        enabled: hasDateNav,
        run: handlePrev
      },
      {
        id: 'next',
        label: t('calendar.palette.next', '下一段时间'),
        keywords: ['next period forward', '下一段 下一周 下个月'],
        icon: ChevronRight,
        shortcut: 'calPrevNext',
        enabled: hasDateNav,
        run: handleNext
      },
      {
        id: 'viewDay',
        label: t('calendar.palette.viewDay', '切到日视图'),
        keywords: ['day view', '日视图'],
        icon: CalendarDaysIcon,
        shortcut: 'calViewDay',
        enabled: view !== 'today',
        run: () => setView('today')
      },
      {
        id: 'viewWeek',
        label: t('calendar.palette.viewWeek', '切到周视图'),
        keywords: ['week view', '周视图'],
        icon: CalendarDaysIcon,
        shortcut: 'calViewWeek',
        enabled: view !== 'week',
        run: () => setView('week')
      },
      {
        id: 'viewMonth',
        label: t('calendar.palette.viewMonth', '切到月视图'),
        keywords: ['month view', '月视图'],
        icon: CalendarDaysIcon,
        shortcut: 'calViewMonth',
        enabled: view !== 'month',
        run: () => setView('month')
      },
      {
        id: 'viewAgenda',
        label: t('calendar.palette.viewAgenda', '切到列表视图'),
        keywords: ['agenda list view', '列表视图 日程'],
        icon: CalendarDaysIcon,
        shortcut: 'calViewAgenda',
        enabled: view !== 'agenda',
        run: () => setView('agenda')
      },
      {
        id: 'viewRecurring',
        label: t('calendar.palette.viewRecurring', '切到周期会议视图'),
        keywords: ['recurring meetings view', '周期会议 视图'],
        icon: RepeatIcon,
        shortcut: 'calViewRecurring',
        enabled: view !== 'recurring',
        run: () => setView('recurring')
      },
      {
        id: 'sync',
        label: t('calendar.palette.sync', '立即同步日历'),
        keywords: ['sync calendar now refresh', '同步日历 刷新'],
        icon: RefreshCwIcon,
        shortcut: 'calSync',
        run: handleSync
      }
    ],
    { title: t('calendar.palette.title', '日历'), level: 'page', enabled: !overlayOpen }
  )

  return (
      <PageFrame
        labelKey="nav.calendar"
        mainClassName="flex-1 min-w-0 flex flex-col overflow-hidden"
        rightDock={<AssistantChatDock />}
      >
        <CalendarToolbar
          view={view}
          onViewChange={setView}
          currentDate={currentDate}
          onDateChange={handleDateChange}
          calendars={calendars}
          selectedCalendars={selectedCalendars}
          onSelectedCalendarsChange={setSelectedCalendars}
          onCreate={() => openCreate()}
          datePickerOpen={datePickerOpen}
          onDatePickerOpenChange={setDatePickerOpen}
        />
      <div className="flex-1 min-h-0 border-t border-[var(--hairline)]">
        <div className="h-full overflow-hidden flex flex-col">
          <div ref={viewScopeRef} className="flex-1 min-h-0 overflow-hidden">
            {/* F7 — 每个 view 套 CalendarErrorBoundary, 任一 view crash
                (rrule 解析 / Date.parse NaN / IPC reject) 不冒到 PageFrame
                黑屏整页. 切 view 时 view + Boundary 都 unmount 自动 reset. */}
            {view === 'today' && (
              <CalendarErrorBoundary viewName={t('calendar.toolbar.viewDay', '日')}>
                <DayView
                  date={currentDate}
                  onSelect={handleSelect}
                  selectedKey={selectedKey}
                  onReschedule={onReschedule}
                  userEmail={userEmail}
                  onCreate={onCreate}
                />
              </CalendarErrorBoundary>
            )}
            {view === 'week' && (
              <CalendarErrorBoundary viewName={t('calendar.toolbar.viewWeek', '周')}>
                <WeekView
                  date={currentDate}
                  onSelect={handleSelect}
                  selectedKey={selectedKey}
                  onReschedule={onReschedule}
                  userEmail={userEmail}
                  onCreate={onCreate}
                />
              </CalendarErrorBoundary>
            )}
            {view === 'month' && (
              <CalendarErrorBoundary viewName={t('calendar.toolbar.viewMonth', '月')}>
                <MonthView
                  date={currentDate}
                  onSelect={handleSelect}
                  selectedKey={selectedKey}
                  onCreate={onCreate}
                />
              </CalendarErrorBoundary>
            )}
            {view === 'agenda' && (
              <CalendarErrorBoundary viewName={t('calendar.toolbar.viewAgenda', '列表')}>
                <AgendaView onSelect={handleSelect} selectedKey={selectedKey} onCreate={onCreate} />
              </CalendarErrorBoundary>
            )}
            {view === 'recurring' && (
              <CalendarErrorBoundary viewName={t('calendar.toolbar.viewRecurring', '周期会议')}>
                <CalendarPage />
              </CalendarErrorBoundary>
            )}
          </div>

          {/* §11.5 — 副 status bar: 用户向 metric + ml-auto ℹ️ 点开的同步详情 */}
          <div className="statusbar">
            <div className="sb-metric">
              {eventCount !== null && (
                <>
                  <span>{eventCountText(t, eventCount.range, eventCount.n)}</span>
                  <span className="sb-sep">·</span>
                </>
              )}
              {recurringCount !== null && (
                <>
                  <span>
                    {t('calendar.statusbar.recurringCount', '{n} 个周期会议', {
                      n: recurringCount
                    })}
                  </span>
                  <span className="sb-sep">·</span>
                </>
              )}
              {lastError ? (
                <>
                  <StatusText tone="fail">
                    {t('calendar.statusbar.syncFailed', '同步失败：{cause}', {
                      cause: calendarSyncErrorText(lastError, t)
                    })}
                  </StatusText>
                  {calendarSyncErrorKind(lastError) === 'auth' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 shrink-0 px-2"
                      onClick={() => openAccountSettings(navigate)}
                    >
                      {t('calendar.error.reauth', '去重新登录')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 shrink-0 px-2"
                      disabled={syncing}
                      onClick={handleSync}
                    >
                      {syncing
                        ? t('calendar.empty.syncing', '同步中…')
                        : t('calendar.error.retry', '重试')}
                    </Button>
                  )}
                </>
              ) : (
                <span>
                  {t('calendar.statusbar.autoSync', '自动同步')}{' '}
                  <span className="sb-num">{lastSyncLabel}</span>
                </span>
              )}
            </div>
            <Popover>
              <HoverTip asChild text={t('calendar.statusbar.popoverTitle', '同步详情')}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-auto h-6 w-6 shrink-0 px-0 text-ink-fg-2 data-[state=open]:bg-ink-fg/[0.08] data-[state=open]:text-ink-fg"
                    aria-label={t('calendar.statusbar.popoverTitle', '同步详情')}
                  >
                    <Info strokeWidth={2} className="!size-3.5" />
                  </Button>
                </PopoverTrigger>
              </HoverTip>
              <PopoverContent
                align="end"
                side="top"
                className="sb-pop"
                aria-label={t('calendar.statusbar.popoverTitle', '同步详情')}
              >
                <div className="sb-pop-h">{t('calendar.statusbar.popoverTitle', '同步详情')}</div>
                <div className="sb-pop-main">
                  <div className="sb-pop-row">
                    <span className="k">{t('calendar.statusbar.lastSync', '上次同步')}</span>
                    <span className="v">
                      {lastDate
                        ? `${ymd(lastDate)} ${shortTime(lastDate.toISOString())}`
                        : t('calendar.statusbar.noSync', '尚未同步')}
                    </span>
                  </div>
                  <div className="sb-pop-row">
                    <span className="k">{t('calendar.statusbar.syncRange', '同步范围')}</span>
                    <span className="v">
                      {t('calendar.statusbar.syncRangeValue', '过去 30 天到未来 180 天')}
                    </span>
                  </div>
                  <div className="sb-pop-row">
                    <span className="k">{t('calendar.statusbar.calendars', '日历')}</span>
                    <span className="v">{calendarsLabel}</span>
                  </div>
                </div>
                <Disclosure
                  className="mt-2"
                  title={t('calendar.drawer.techDetails', '技术详情')}
                >
                  <div className="sb-pop-row is-raw">
                    <span className="k">bridge</span>
                    <span className="v">DavMail · :1080</span>
                  </div>
                  <div className="sb-pop-row is-raw">
                    <span className="k">last_full_sync</span>
                    <span className="v">
                      {head?.last_full_sync_at_iso
                        ? head.last_full_sync_at_iso.replace('T', ' ').slice(0, 19)
                        : '—'}
                    </span>
                  </div>
                  <div className="sb-pop-row is-raw">
                    <span className="k">ctag</span>
                    <span className="v">{ctag ? ctag.slice(0, 8) : '—'}</span>
                  </div>
                  <div className="sb-pop-row is-raw">
                    <span className="k">schema</span>
                    <span className="v">calendar_event v15</span>
                  </div>
                  {lastError && (
                    <div className="sb-pop-row is-raw">
                      <span className="k">error</span>
                      <span className="v">
                        <CopyDetailsButton details={lastError} />
                      </span>
                    </div>
                  )}
                </Disclosure>
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </div>

      {/* F5 — Drawer 单挂在 Layout 层, view 切换不卸载; undo 撤销可通过 onReopen
          复活选中事件 */}
      <EventDetailDrawer
        occurrence={liveActive}
        onClose={() => setActive(null)}
        onReopen={(occ) => handleSelect(occ)}
        getReturnFocus={getReturnFocus}
        onReplaced={(occ) => {
          // 保存期间抽屉可能已经被关掉 (切视图), 不把它重新打开。
          setActive((cur) => cur && occ)
          setAnchor((cur) => cur && occ)
        }}
      />
    </PageFrame>
  )
}
