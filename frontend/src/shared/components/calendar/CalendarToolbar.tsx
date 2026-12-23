// 单行工具条：左边 今天 · ‹ › · 期间标题，右边 视图▾ · 同步 · 图例和同步详情 · 新建日程。
//
// - 没有大标题「日历」—— 导轨上已经高亮着, 工具条只留期间标题。
// - 选哪些日历在来源栏 (CalendarSourcePanel), 这里不再放一份。来源栏收起时, 导轨上的
//   「日历」悬停或按 → 能打开它的浮层。
// - 同步失败写在同步按钮旁边: 来源栏收起时也要看得见, 而且只在这一处给「重试」。
//
// CalendarView 类型从 router-instance 复用 (单一来源, 避免 enum 漂移)。

import { useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { MatterDatePicker } from '@shared/components/matters/MatterDatePicker'
import { startOfLocalDay } from '@shared/components/matters/matterDatePresets'
import { CalendarInfoPopover } from './CalendarInfoPopover'
import { useBlockCalendarKeys } from './hooks/useCalendarShortcuts'
import {
  calendarSyncErrorKind,
  calendarSyncErrorText,
  openAccountSettings
} from './lib/calendarErrorText'
import { calendarCapabilities } from './lib/capabilities'

const caps = calendarCapabilities()
import { dayAndWeekdayText, dayText } from './lib/format'
import {
  pickSyncHead,
  useCalendarSyncStatus,
  startOfWeek,
  stepViewDate,
  addDays
} from './hooks/useCalendarEvents'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PlusIcon,
  RefreshCwIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useNowTick } from '@shared/hooks/useNowTick'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import type { ShortcutId } from '@shared/keymap'
import { type CalendarView } from '@shared/router-instance'

// 兼容旧 import — 历史代码 `import { type CalendarView } from './CalendarToolbar'`
export type { CalendarView }

function fmtRangeLabel(t: TFunction, view: CalendarView, d: Date): string {
  if (view === 'today') return dayAndWeekdayText(t, d)
  if (view === 'week') {
    const start = startOfWeek(d)
    const end = addDays(start, 6)
    const endText =
      start.getMonth() === end.getMonth()
        ? t('calendar.shared.dayOfMonth', '{d} 日', { d: end.getDate() })
        : dayText(t, end, false)
    return `${dayText(t, start)} – ${endText}`
  }
  if (view === 'month')
    return t('calendar.shared.yearMonth', '{y} 年 {m} 月', {
      y: d.getFullYear(),
      m: d.getMonth() + 1
    })
  if (view === 'agenda') return t('calendar.toolbar.range.agenda', '未来 14 天')
  return t('calendar.toolbar.range.recurring', '全部周期会议')
}

const VIEW_SHORTCUTS = {
  today: 'calViewDay',
  week: 'calViewWeek',
  month: 'calViewMonth',
  agenda: 'calViewAgenda',
  recurring: 'calViewRecurring'
} as const satisfies Record<CalendarView, ShortcutId>
const MENU_VIEWS = Object.keys(VIEW_SHORTCUTS) as CalendarView[]

const ICON_BUTTON = 'w-7 shrink-0 px-0 text-ink-fg-2'
const BUTTON_ACTIVE = 'bg-ink-fg/[0.08] text-ink-fg'

interface Props {
  view: CalendarView
  onViewChange: (v: CalendarView) => void
  currentDate: Date
  onDateChange: (d: Date) => void
  /** 「今天」：翻到今天，列表视图里滚回最上面。 */
  onToday: () => void
  onSync: () => void
  syncing: boolean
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
  onToday,
  onSync,
  syncing,
  onCreate,
  datePickerOpen,
  onDatePickerOpenChange
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: syncStatus } = useCalendarSyncStatus()
  const head = pickSyncHead(syncStatus)
  const syncError = head?.last_error ?? null

  const VIEW_LABELS: Record<CalendarView, string> = {
    today: t('calendar.toolbar.viewDay', '日'),
    week: t('calendar.toolbar.viewWeek', '周'),
    month: t('calendar.toolbar.viewMonth', '月'),
    agenda: t('calendar.toolbar.viewAgenda', '列表'),
    recurring: t('calendar.toolbar.viewRecurring', '周期会议')
  }

  const [viewMenuOpen, setViewMenuOpen] = useState(false)
  const viewTriggerRef = useRef<HTMLButtonElement>(null)
  const viewItems: PopmenuItem[] = MENU_VIEWS.flatMap((v): PopmenuItem[] => {
    const item: PopmenuItem = {
      kind: 'radio',
      id: v,
      label: VIEW_LABELS[v],
      checked: v === view,
      shortcutId: VIEW_SHORTCUTS[v],
      closeOnSelect: true,
      onSelect: () => onViewChange(v)
    }
    // 「周期会议」是排查同步到 Notion 用的表, 和按日期看的四个视图隔开。
    return v === 'recurring' ? [{ kind: 'separator', id: 'recurring-sep' }, item] : [item]
  })

  const showDateNav = view === 'today' || view === 'week' || view === 'month'
  const titleRef = useRef<HTMLButtonElement>(null)
  const now = useNowTick(60_000)
  const pickerOpen = datePickerOpen && showDateNav
  useBlockCalendarKeys(pickerOpen)
  const rangeLabel = fmtRangeLabel(t, view, currentDate)

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1 px-3 py-2 [container-type:inline-size]">
      {view !== 'recurring' && (
        // 列表视图里 T 不响应（没有日期可翻），这里也就不提示键位。
        <HoverTip
          asChild
          text={t('calendar.toolbar.todayTitle', '跳到今天')}
          shortcut={showDateNav ? 'calToday' : undefined}
        >
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="shrink-0"
            onClick={onToday}
          >
            {t('calendar.toolbar.today', '今天')}
          </Button>
        </HoverTip>
      )}

      {/* date nav — agenda/recurring 隐藏 */}
      {showDateNav && (
        <div className="ml-1 flex shrink-0 items-center">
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
        {/* 视图下拉 — 「月 ▾」 */}
        <HoverTip asChild text={t('calendar.toolbar.viewAria', '视图切换')}>
          <Button
            ref={viewTriggerRef}
            type="button"
            variant="secondary"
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
          align="end"
          width={200}
          portal
        />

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
              if (!syncing) onSync()
            }}
            aria-disabled={syncing || undefined}
            aria-busy={syncing || undefined}
            aria-label={t('calendar.toolbar.syncBtn', '同步')}
          >
            {syncing ? <Loader2 className="animate-spin" /> : <RefreshCwIcon />}
          </Button>
        </HoverTip>
        {syncError !== null && (
          <div className="flex shrink-0 items-center">
            <HoverTip asChild text={calendarSyncErrorText(syncError, t)}>
              <StatusText tone="fail">
                <span className="[@container_(max-width:580px)]:sr-only">
                  {t('calendar.statusbar.syncFailed', '同步失败')}
                </span>
              </StatusText>
            </HoverTip>
            {calendarSyncErrorKind(syncError) === 'auth' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => openAccountSettings(navigate)}
              >
                {t('calendar.error.reauth', '去重新登录')}
              </Button>
            ) : (
              <Button type="button" variant="ghost" size="sm" disabled={syncing} onClick={onSync}>
                {syncing
                  ? t('calendar.empty.syncing', '同步中…')
                  : t('calendar.error.retry', '重试')}
              </Button>
            )}
          </div>
        )}

        <CalendarInfoPopover head={head} />

        {/* 阶段 3 (#11) — caps.write 门控 (serve-api 写端点就绪后两端可用)。 */}
        {caps.write && (
          <HoverTip
            asChild
            text={t('calendar.toolbar.newTitle', '新建日程，保存后写入 Exchange 日历')}
            shortcut="calNewEvent"
          >
            <Button type="button" size="sm" className="ml-1 shrink-0" onClick={onCreate}>
              <PlusIcon className="!size-3.5" />
              {/* 放不下时先收起这几个字，把地方留给期间标题。 */}
              <span
                className={
                  syncError === null
                    ? '[@container_(max-width:510px)]:sr-only'
                    : '[@container_(max-width:680px)]:sr-only'
                }
              >
                {t('calendar.toolbar.newBtn', '新建日程')}
              </span>
            </Button>
          </HoverTip>
        )}
      </div>
    </div>
  )
}
