// F3 (阶段2·2.6) — 事件状态图例: 状态形态化 (斜纹=暂定 / 空心=待回复 /
// 删除线+灰=已拒绝 / 删除线+深灰=已取消) 的解码器。swatch 与消费面同款 CSS 配方 —
// 图例即样本。放在工具栏的「图例和同步详情」里 (CalendarInfoPopover)。

import { useTranslation } from 'react-i18next'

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
  return (
    <>
      <div className="cal-info-h">{t('calendar.toolbar.legend.title', '日程状态图例')}</div>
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
    </>
  )
}
