// task 08-27 P3 —— 工具条压成单行 (r2 calbar): 今天 · 视图▾ · ‹ › · 期间标题
// … 源色点 (月视图) · 日历筛选 · 同步 · 新建日程。
//
// - 没有大标题「日历」—— 导轨上已经高亮着, 工具条只留期间标题。
// - view chips + GSAP 滑动 indicator → 下拉 (「月 ▾」), 单行放得下。
// - sync-pill (上次同步 N 秒前 hover tip) 退役 —— 同一信息在 cal-card 底部
//   statusbar 常驻, 工具条只留急刷按钮。
//
// 接口不变 (view / onViewChange / currentDate / onDateChange …)。
// CalendarView 类型从 router-instance 复用 (单一来源, 避免 enum 漂移)。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { MatterDatePicker } from '@shared/components/matters/MatterDatePicker'
import { startOfLocalDay } from '@shared/components/matters/matterDatePresets'
import { CalendarStatusLegend } from './CalendarStatusLegend'
import { useBlockCalendarKeys } from './hooks/useCalendarShortcuts'
import { calendarCapabilities } from './lib/capabilities'

const caps = calendarCapabilities()
import { weekdayLong } from './lib/weekdays'
import {
  useCalendarSyncTrigger,
  startOfWeek,
  stepViewDate,
  addDays
} from './hooks/useCalendarEvents'
import type { AgendaSource } from '@shared/api/types'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListFilterIcon,
  Loader2,
  PlusIcon,
  RefreshCwIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useNowTick } from '@shared/hooks/useNowTick'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { cn } from '@shared/lib/cn'
import { type CalendarView } from '@shared/router-instance'
import { useCalendarView } from '@shared/state/calendar-view'

// 兼容旧 import — 历史代码 `import { type CalendarView } from './CalendarToolbar'`
export type { CalendarView }

// F26 (阶段1·1.7) — 硬编码中文 t() 化; 周几走 weekdayLong 单源 (lib/weekdays)。
function fmtRangeLabel(t: TFunction, view: CalendarView, d: Date): string {
  if (view === 'today') return `${d.getMonth() + 1}/${d.getDate()} ${weekdayLong(t, d.getDay())}`
  if (view === 'week') {
    const start = startOfWeek(d)
    const end = addDays(start, 6)
    return `${start.getMonth() + 1}/${start.getDate()} – ${end.getMonth() + 1}/${end.getDate()}`
  }
  if (view === 'month')
    return t('calendar.shared.yearMonth', '{y} 年 {m} 月', {
      y: d.getFullYear(),
      m: d.getMonth() + 1
    })
  if (view === 'agenda') return t('calendar.toolbar.range.agenda', '未来 14 天')
  return t('calendar.toolbar.range.recurring', '全部周期会议')
}

const SOURCE_ORDER: readonly AgendaSource[] = ['mail', 'matter', 'agent']

const VIEW_SHORTCUTS = {
  today: 'calViewDay',
  week: 'calViewWeek',
  month: 'calViewMonth',
  agenda: 'calViewAgenda'
} as const
const MENU_VIEWS = Object.keys(VIEW_SHORTCUTS) as Array<keyof typeof VIEW_SHORTCUTS>

const ICON_BUTTON = 'w-7 shrink-0 px-0 text-ink-fg-2'
const BUTTON_ACTIVE = 'bg-ink-fg/[0.08] text-ink-fg'

interface Props {
  view: CalendarView
  onViewChange: (v: CalendarView) => void
  currentDate: Date
  onDateChange: (d: Date) => void
  /** Phase 4·#1 — 全部 calendar 名 (来自 useCalendarNames)。 */
  calendars: string[]
  /** Phase 4·#1 — 当前选中的 calendar (空 = 全部)。 */
  selectedCalendars: string[]
  /** Phase 4·#1 — 选择变化回调。 */
  onSelectedCalendarsChange: (next: string[]) => void
  /** 打开新建弹窗 (挂在 Layout, 与 N 键、空态按钮共用)。 */
  onCreate: () => void
  /** 「跳到某一天」的日期选择：点期间标题或 ⌘K「跳到日期…」打开。 */
  datePickerOpen: boolean
  onDatePickerOpenChange: (open: boolean) => void
}

export function CalendarToolbar({
  view,
  onViewChange,
  currentDate,
  onDateChange,
  calendars,
  selectedCalendars,
  onSelectedCalendarsChange,
  onCreate,
  datePickerOpen,
  onDatePickerOpenChange
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const { trigger, isPending } = useCalendarSyncTrigger()
  // P3 — 三源开关 (calendar-view store): 月视图工具条右簇的源色点与月网格同步变。
  const sources = useCalendarView((s) => s.sources)
  const setGroupAll = useCalendarView((s) => s.setGroupAll)

  const VIEW_LABELS: Record<CalendarView, string> = {
    today: t('calendar.toolbar.viewDay', '日'),
    week: t('calendar.toolbar.viewWeek', '周'),
    month: t('calendar.toolbar.viewMonth', '月'),
    agenda: t('calendar.toolbar.viewAgenda', '列表'),
    recurring: t('calendar.toolbar.viewRecurring', '周期会议')
  }
  const SOURCE_LABELS: Record<AgendaSource, string> = {
    mail: t('calendar.sources.mail', '邮箱日历'),
    matter: t('calendar.sources.matter', '事项日历'),
    agent: t('calendar.sources.agent', 'Agent 日历')
  }

  const [viewMenuOpen, setViewMenuOpen] = useState(false)
  const viewTriggerRef = useRef<HTMLButtonElement>(null)
  const viewItems: PopmenuItem[] = MENU_VIEWS.map((v) => ({
    kind: 'radio',
    id: v,
    label: VIEW_LABELS[v],
    checked: v === view,
    shortcutId: VIEW_SHORTCUTS[v],
    closeOnSelect: true,
    onSelect: () => onViewChange(v)
  }))

  // 「周期会议」是排查同步到 Notion 用的表, 不和日 / 周 / 月 / 列表放在一起。
  const moreItems: PopmenuItem[] = [
    {
      kind: 'radio',
      id: 'recurring',
      label: VIEW_LABELS.recurring,
      checked: view === 'recurring',
      shortcutId: 'calViewRecurring',
      closeOnSelect: true,
      onSelect: () => onViewChange('recurring')
    }
  ]

  // Phase 4·#1 — calendar 多选筛选 dropdown (仅 >1 calendar 时显示)。
  const [calFilterOpen, setCalFilterOpen] = useState(false)
  const filterTriggerRef = useRef<HTMLButtonElement>(null)
  const toggleCalendar = (name: string): void => {
    const set = new Set(selectedCalendars)
    if (set.has(name)) set.delete(name)
    else set.add(name)
    onSelectedCalendarsChange(Array.from(set))
  }
  const allSelected = sources.mail && selectedCalendars.length === 0
  const filterItems: PopmenuItem[] = [
    ...(sources.mail
      ? []
      : [
          {
            kind: 'action' as const,
            id: 'show-mail',
            label: t('calendar.toolbar.calendarFilter.showMail', '显示邮箱日历'),
            onSelect: () => setGroupAll('mail', true)
          },
          { kind: 'separator' as const, id: 'show-mail-sep' }
        ]),
    {
      kind: 'checkbox',
      id: 'all',
      label: t('calendar.toolbar.calendarFilter.all', '全部日历'),
      checked: allSelected,
      onToggle: () => onSelectedCalendarsChange([])
    },
    ...calendars.map((name) => ({
      kind: 'checkbox' as const,
      id: `cal:${name}`,
      label: name,
      checked: selectedCalendars.includes(name),
      onToggle: () => toggleCalendar(name)
    }))
  ]

  const showDateNav = view === 'today' || view === 'week' || view === 'month'
  const titleRef = useRef<HTMLButtonElement>(null)
  const now = useNowTick(60_000)
  const pickerOpen = datePickerOpen && showDateNav
  useBlockCalendarKeys(pickerOpen)
  // P5 — 三源聚合接完日/周后, 源色点覆盖月/周/日三个网格视图 (agenda/recurring
  // 仍是单源列表, 不画)。
  const showSourceDots = view === 'today' || view === 'week' || view === 'month'
  const rangeLabel = fmtRangeLabel(t, view, currentDate)
  const enabledSources = SOURCE_ORDER.filter((s) => sources[s])

  return (
    // 工具栏窄于 620px 时收起来源色点和筛选按钮的文字，给期间标题让出位置。
    // z-30：按宽度查询会让这一条自成一层，状态图例展开时要盖住下面的网格。
    <div className="relative z-30 flex min-w-0 shrink-0 items-center gap-1 px-3 py-2 [container-type:inline-size]">
      {/* 列表、周期会议视图里 T 不响应（没有日期可翻），这里也就不提示键位。 */}
      <HoverTip
        asChild
        text={t('calendar.toolbar.todayTitle', '跳到今天')}
        shortcut={showDateNav ? 'calToday' : undefined}
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={() => onDateChange(new Date())}
        >
          {t('calendar.toolbar.today', '今天')}
        </Button>
      </HoverTip>

      {/* 视图下拉 — 「月 ▾」 */}
      <HoverTip asChild text={t('calendar.toolbar.viewAria', '视图切换')}>
        <Button
          ref={viewTriggerRef}
          type="button"
          variant="ghost"
          size="sm"
          className={cn('shrink-0', viewMenuOpen && BUTTON_ACTIVE)}
          onClick={() => setViewMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={viewMenuOpen}
        >
          <span>{VIEW_LABELS[view]}</span>
          <ChevronDown strokeWidth={2} className="!size-3.5 text-ink-fg-2" />
        </Button>
      </HoverTip>
      <Popmenu
        open={viewMenuOpen}
        onClose={() => setViewMenuOpen(false)}
        ariaLabel={t('calendar.toolbar.viewAria', '视图切换')}
        items={viewItems}
        triggerRef={viewTriggerRef}
        width={200}
        portal
      />

      {/* date nav — agenda/recurring 隐藏 */}
      {showDateNav && (
        <div className="flex shrink-0 items-center">
          <HoverTip
            asChild
            text={t('calendar.toolbar.prevTitle', '上一段时间')}
            shortcut="calPrevNext"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ICON_BUTTON}
              onClick={() => onDateChange(stepViewDate(view, -1, currentDate))}
              aria-label={t('calendar.toolbar.prevAria', '上一段')}
            >
              <ChevronLeft strokeWidth={2} />
            </Button>
          </HoverTip>
          <HoverTip
            asChild
            text={t('calendar.toolbar.nextTitle', '下一段时间')}
            shortcut="calPrevNext"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ICON_BUTTON}
              onClick={() => onDateChange(stepViewDate(view, 1, currentDate))}
              aria-label={t('calendar.toolbar.nextAria', '下一段')}
            >
              <ChevronRight strokeWidth={2} />
            </Button>
          </HoverTip>
        </div>
      )}

      {/* 期间标题：有日期可翻的视图里点开日期选择，选中哪天就跳到那天所在的这段，视图不变。 */}
      {showDateNav ? (
        <>
          <HoverTip asChild text={t('calendar.toolbar.jumpToDate', '跳到某一天')}>
            <Button
              ref={titleRef}
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                'min-w-0 px-1.5 text-lead font-semibold tabular-nums text-ink-fg',
                pickerOpen && BUTTON_ACTIVE
              )}
              onClick={() => onDatePickerOpenChange(!pickerOpen)}
              aria-haspopup="menu"
              aria-expanded={pickerOpen}
            >
              <span className="truncate">{rangeLabel}</span>
            </Button>
          </HoverTip>
          <MatterDatePicker
            open={pickerOpen}
            onClose={() => onDatePickerOpenChange(false)}
            value={startOfLocalDay(currentDate.getTime())}
            now={now}
            onSelect={(day) => {
              onDatePickerOpenChange(false)
              if (day !== null) onDateChange(new Date(day))
            }}
            triggerRef={titleRef}
            ariaLabel={t('calendar.toolbar.jumpToDate', '跳到某一天')}
            clearable={false}
            portal
          />
        </>
      ) : (
        <span className="min-w-0 truncate px-1.5 text-lead font-semibold tabular-nums text-ink-fg">
          {rangeLabel}
        </span>
      )}

      {/* 右簇 */}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {/* 源色点 — 月/周/日网格视图; 关掉一组这里同步消失 */}
        {showSourceDots && enabledSources.length > 0 && (
          <span className="cal-src-dots [@container_(max-width:620px)]:hidden" aria-hidden>
            {enabledSources.map((s) => (
              <span key={s} className="cal-src-dot" data-src={s} title={SOURCE_LABELS[s]} />
            ))}
          </span>
        )}

        {/* Phase 4·#1 — calendar 多选筛选 (仅多 calendar 用户显示)。P5 起 agenda
            mail 条目带 calendarName, 筛选对三源数据同样生效 (只滤 mail;
            matter/agent 恒显示), 控件恢复全视图常驻。 */}
        {calendars.length > 1 && (
          <>
            <HoverTip asChild text={t('calendar.toolbar.calendarFilter.title', '按日历筛选')}>
              <Button
                ref={filterTriggerRef}
                type="button"
                variant="ghost"
                size="sm"
                className={cn((calFilterOpen || !allSelected) && BUTTON_ACTIVE)}
                onClick={() => setCalFilterOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={calFilterOpen}
              >
                <ListFilterIcon />
                <span className="[@container_(max-width:620px)]:sr-only">
                  {!sources.mail
                    ? t('calendar.toolbar.calendarFilter.hidden', '邮箱日历已隐藏')
                    : allSelected
                      ? t('calendar.toolbar.calendarFilter.all', '全部日历')
                      : t('calendar.toolbar.calendarFilter.selected', '{n} 个日历', {
                          n: selectedCalendars.length
                        })}
                </span>
              </Button>
            </HoverTip>
            <Popmenu
              open={calFilterOpen}
              onClose={() => setCalFilterOpen(false)}
              ariaLabel={t('calendar.toolbar.calendarFilter.ariaLabel', '日历筛选')}
              items={filterItems}
              triggerRef={filterTriggerRef}
              align="end"
              width={240}
              portal
            />
          </>
        )}

        {/* sync — icon-only 急刷; 上次同步/错误态常驻在底部 statusbar */}
        <HoverTip
          asChild
          text={t('calendar.toolbar.syncTitle', '立即同步日历（平时每分钟自动同步一次）')}
          shortcut="calSync"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ICON_BUTTON}
            onClick={() => {
              if (!isPending) trigger({ full: true })
            }}
            aria-disabled={isPending || undefined}
            aria-busy={isPending || undefined}
            aria-label={t('calendar.toolbar.syncBtn', '同步')}
          >
            {isPending ? <Loader2 className="animate-spin" /> : <RefreshCwIcon />}
          </Button>
        </HoverTip>

        {/* F3 (阶段2·2.6) — 状态形态图例入口 (hover/focus 显示 tip) */}
        <CalendarStatusLegend />

        <OverflowMenu items={moreItems} label={t('common.more', '更多')} />

        {/* 阶段 3 (#11) — caps.write 门控 (serve-api 写端点就绪后两端可用)。 */}
        {caps.write && (
          <HoverTip
            asChild
            text={t('calendar.toolbar.newTitle', '新建日程，保存后写入 Exchange 日历')}
            shortcut="calNewEvent"
          >
            <Button type="button" size="sm" className="ml-1 shrink-0" onClick={onCreate}>
              <PlusIcon className="!size-3.5" />
              <span>{t('calendar.toolbar.newBtn', '新建日程')}</span>
            </Button>
          </HoverTip>
        )}
      </div>
    </div>
  )
}
