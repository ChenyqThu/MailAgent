// 回复状态的说法。日程块用斜纹、描边、删除线区分状态，单看形状认不出来，读屏也读不到：文字进悬停
// 说明和可访问名称，图标见 RespMark。

import type { TFunction } from 'i18next'

export type RespState = 'tentative' | 'needs-action' | 'declined' | 'cancelled'

/** 需要说出来的状态；已接受、没有状态的返回 null。 */
export function respStateOf(
  occ: { status?: string | null; response_status?: string | null } | null
): RespState | null {
  if ((occ?.status ?? '').toUpperCase() === 'CANCELLED') return 'cancelled'
  switch ((occ?.response_status ?? '').toUpperCase()) {
    case 'TENTATIVE':
      return 'tentative'
    case 'NEEDS-ACTION':
      return 'needs-action'
    case 'DECLINED':
      return 'declined'
    default:
      return null
  }
}

export function respStateText(state: RespState, t: TFunction): string {
  switch (state) {
    case 'tentative':
      return t('calendar.drawer.resp.tentative', '暂定')
    case 'needs-action':
      return t('calendar.drawer.resp.needsAction', '待回复')
    case 'declined':
      return t('calendar.drawer.resp.declined', '已拒绝')
    case 'cancelled':
      return t('calendar.toolbar.legend.cancelled', '已取消')
  }
}
