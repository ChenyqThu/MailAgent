// F3 (阶段2·2.6) — 事件状态图例: 状态形态化 (斜纹=暂定 / 空心=待回复 /
// 删除线+灰=已拒绝 / 删除线+深灰=已取消) 的解码器。toolbar info 入口,
// CSS-only hover/focus 触发 (.cal-legend-tip, 零 JS 状态)。swatch 与
// 消费面同款 CSS 配方 — 图例即样本。

import { useTranslation } from 'react-i18next'

import { Info } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'

import { RespMark } from './RespMark'

const LEGEND_KINDS = ['tentative', 'needs-action', 'declined', 'cancelled'] as const

export function CalendarStatusLegend(): React.ReactElement {
  const { t } = useTranslation()
  const labels: Record<(typeof LEGEND_KINDS)[number], { label: string; shape: string }> = {
    tentative: {
      label: t('calendar.toolbar.legend.tentative', '暂定'),
      shape: t('calendar.toolbar.legend.tentativeShape', '斜纹填充')
    },
    'needs-action': {
      label: t('calendar.toolbar.legend.needsAction', '待回复'),
      shape: t('calendar.toolbar.legend.needsActionShape', '空心描边')
    },
    declined: {
      label: t('calendar.toolbar.legend.declined', '已拒绝'),
      shape: t('calendar.toolbar.legend.declinedShape', '删除线 + 灰')
    },
    cancelled: {
      label: t('calendar.toolbar.legend.cancelled', '已取消'),
      shape: t('calendar.toolbar.legend.cancelledShape', '删除线 + 深灰')
    }
  }
  const aria = t('calendar.toolbar.legend.aria', '日程状态图例')
  return (
    <div className="cal-legend">
      {/* 悬停 / 聚焦时下面的整块图例就是说明，不再叠一个原生 title 或 HoverTip。 */}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-7 px-0 text-ink-fg-2"
        aria-label={aria}
      >
        <Info strokeWidth={2} />
      </Button>
      <div className="cal-legend-tip glass-pop" role="tooltip">
        <div className="text-aux text-ink-fg font-medium mb-1">
          {t('calendar.toolbar.legend.title', '日程状态图例')}
        </div>
        {LEGEND_KINDS.map((kind) => (
          <div key={kind} className="cal-legend-row">
            <span className="cal-legend-swatch" data-kind={kind} aria-hidden />
            <span className="cal-legend-label" data-kind={kind}>
              {labels[kind].label}
            </span>
            <RespMark state={kind} />
            <span className="cal-legend-shape">{labels[kind].shape}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
