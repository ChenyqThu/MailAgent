// 工具栏的「图例和同步详情」：上面是日程状态的图例，下面是同步详情。

import { useTranslation } from 'react-i18next'

import type { CalendarSyncStateItem } from '@shared/api/types'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Info } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import { StatusText } from '@shared/components/ui/StatusText'

import { CalendarStatusLegend } from './CalendarStatusLegend'
import { calendarSyncErrorText } from './lib/calendarErrorText'
import { momentText } from './lib/format'
import { lastSyncDate } from './hooks/useCalendarEvents'

export function CalendarInfoPopover({
  head
}: {
  head: CalendarSyncStateItem | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const label = t('calendar.toolbar.info', '图例和同步详情')
  const lastDate = lastSyncDate(head)
  const lastError = head?.last_error ?? null
  return (
    <Popover>
      <HoverTip asChild text={label}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-7 shrink-0 px-0 text-ink-fg-2 data-[state=open]:bg-ink-fg/[0.08] data-[state=open]:text-ink-fg"
            aria-label={label}
          >
            <Info strokeWidth={2} />
          </Button>
        </PopoverTrigger>
      </HoverTip>
      <PopoverContent align="end" className="cal-info" aria-label={label}>
        <CalendarStatusLegend />
        <div className="cal-info-h mt-2 border-t border-[var(--hairline)] pt-2.5">
          {t('calendar.statusbar.popoverTitle', '同步详情')}
        </div>
        {lastError && (
          <StatusText tone="fail" className="mb-1 [&>span:last-child]:whitespace-normal">
            {calendarSyncErrorText(lastError, t)}
          </StatusText>
        )}
        <div className="cal-info-main">
          <div className="cal-info-row">
            <span className="k">{t('calendar.statusbar.lastSync', '上次同步')}</span>
            <span className="v">
              {lastDate
                ? momentText(t, lastDate.toISOString())
                : t('calendar.statusbar.noSync', '尚未同步')}
            </span>
          </div>
          <div className="cal-info-row">
            <span className="k">{t('calendar.statusbar.syncRange', '同步范围')}</span>
            <span className="v">
              {t('calendar.statusbar.syncRangeValue', '过去 30 天到未来 180 天')}
            </span>
          </div>
          <div className="cal-info-row">
            <span className="k">{t('calendar.statusbar.calendars', '日历')}</span>
            <span className="v">
              {head?.calendar_name ?? t('calendar.statusbar.calendarFallback', '日历')}
            </span>
          </div>
        </div>
        <Disclosure className="mt-2" title={t('calendar.drawer.techDetails', '技术详情')}>
          <div className="cal-info-row is-raw">
            <span className="k">bridge</span>
            <span className="v">DavMail · :1080</span>
          </div>
          <div className="cal-info-row is-raw">
            <span className="k">last_full_sync</span>
            <span className="v">
              {head?.last_full_sync_at_iso
                ? head.last_full_sync_at_iso.replace('T', ' ').slice(0, 19)
                : '—'}
            </span>
          </div>
          <div className="cal-info-row is-raw">
            <span className="k">ctag</span>
            <span className="v">{head?.ctag ? head.ctag.slice(0, 8) : '—'}</span>
          </div>
          <div className="cal-info-row is-raw">
            <span className="k">schema</span>
            <span className="v">calendar_event v15</span>
          </div>
          {lastError && (
            <div className="cal-info-row is-raw">
              <span className="k">error</span>
              <span className="v">
                <CopyDetailsButton details={lastError} />
              </span>
            </div>
          )}
        </Disclosure>
      </PopoverContent>
    </Popover>
  )
}
