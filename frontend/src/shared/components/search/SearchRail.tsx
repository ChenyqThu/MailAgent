// 时间线右侧的月份刻度：长度是条数，间距是时间，点一下跳到那个月。

import { memo } from 'react'
import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'

import type { RailTick } from './searchLayout'
import { monthLabel } from './searchText'

/** 条的长度：有结果的至少 4px，最长 22px。 */
const barWidth = (count: number, peak: number): number =>
  count === 0 ? 0 : 4 + (count / peak) * 18

export const SearchRail = memo(function SearchRail({
  ticks,
  now,
  onJump
}: {
  ticks: readonly RailTick[]
  /** 列表顶上显示的是哪个月。 */
  now: string | null
  onJump(month: string): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const peak = Math.max(1, ...ticks.map((tick) => tick.count))
  return (
    <nav
      className="sx-rail"
      aria-label={t(ticks[0]?.quarterly ? 'search.rail.byQuarter' : 'search.rail.byMonth')}
    >
      {ticks.map(({ key, year, unit, quarterly, count, target, months }, i) => {
        const name = quarterly
          ? t('search.rail.quarter', { year, quarter: unit })
          : monthLabel(months[0], i18n.language)
        // 每年的最后一格写年份，其余写月份或季度。
        const yearMark = i > 0 && unit === (quarterly ? 4 : 12)
        return (
          <HoverTip key={key} asChild side="left" text={t('search.rail.title', { name, n: count })}>
            <button
              type="button"
              tabIndex={-1}
              disabled={target === null}
              className="sx-month"
              data-now={now !== null && months.includes(now)}
              aria-label={t('search.rail.jump', { name, n: count })}
              onClick={() => target !== null && onJump(target)}
            >
              <i style={{ width: barWidth(count, peak) }} />
              <span>{yearMark ? `’${String(year).slice(2)}` : quarterly ? `Q${unit}` : unit}</span>
            </button>
          </HoverTip>
        )
      })}
    </nav>
  )
})
