import { PageFrame } from '@shared/components/layout/PageFrame'

import { TodaySurface } from './TodaySurface'

/** `/today` 路由的内容壳：没有二级栏，`<main>` 独占内容区、自管滚动（PageFrame 默认）。 */
export function TodayLayout(): React.ReactElement {
  return (
    <PageFrame labelKey="nav.today">
      <TodaySurface />
    </PageFrame>
  )
}
