import { PageFrame } from '@shared/components/layout/PageFrame'

import { TodaySurface } from './TodaySurface'

/** `/today` 路由的内容壳：没有二级栏。列表和侧边各自滚动，`<main>` 自己不滚。 */
export function TodayLayout(): React.ReactElement {
  return (
    <PageFrame labelKey="nav.today" mainClassName="h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <TodaySurface />
    </PageFrame>
  )
}
