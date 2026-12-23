// 回复状态的图标，图例（CalendarStatusLegend）和日程块、列表行用同一套。

import { Ban, CircleDashed, CircleHelp, CircleX } from '@shared/components/icons'

import type { RespState } from './lib/respState'

const ICON: Record<RespState, typeof Ban> = {
  tentative: CircleDashed,
  'needs-action': CircleHelp,
  declined: CircleX,
  cancelled: Ban
}

export function RespMark({ state }: { state: RespState }): React.ReactElement {
  const Icon = ICON[state]
  return <Icon className="cal-resp-mark shrink-0" size={12} strokeWidth={2} aria-hidden />
}
