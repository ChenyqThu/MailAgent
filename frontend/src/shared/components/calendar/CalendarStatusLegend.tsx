// 日程状态的图例，放在工具栏的「图例和同步详情」里 (CalendarInfoPopover)。色块和网格里的卡片同一套画法。

import { useTranslation } from 'react-i18next'

import { RespMark } from './RespMark'

const LEGEND_KINDS = ['tentative', 'needs-action', 'declined', 'cancelled'] as const

export function CalendarStatusLegend(): React.ReactElement {
  const { t } = useTranslation()
  const labels: Record<(typeof LEGEND_KINDS)[number], { label: string; shape: string }> = {
    tentative: {
      label: t('calendar.toolbar.legend.tentative', '暂定'),
      shape: t('calendar.toolbar.legend.tentativeShape', '斜纹')
    },
    'needs-action': {
      label: t('calendar.toolbar.legend.needsAction', '待回复'),
      shape: t('calendar.toolbar.legend.needsActionShape', '空心加描边')
    },
    declined: {
      label: t('calendar.toolbar.legend.declined', '已拒绝'),
      shape: t('calendar.toolbar.legend.declinedShape', '变淡加删除线')
    },
    cancelled: {
      label: t('calendar.toolbar.legend.cancelled', '已取消'),
      shape: t('calendar.toolbar.legend.cancelledShape', '变淡加删除线')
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
