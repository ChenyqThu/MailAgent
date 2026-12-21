// /search 标签页：统一搜索放在整页里，用来连续打开多条结果。内容和 ⌘K 面板是同一个组件。

import { PageFrame } from '@shared/components/layout/PageFrame'
import { useTabSearch } from '@shared/state/search-session'

import { SearchSurface } from './SearchSurface'

/** 执行完命令清掉 `/…`，回到这一页时是空的搜索。 */
function clearCommand(): void {
  useTabSearch.getState().setQuery('')
}

export function SearchTabPage(): React.ReactElement {
  return (
    <PageFrame
      labelKey="tabs.searchTitle"
      mainClassName="min-w-0 flex-1 overflow-hidden [--sx-bg:rgb(var(--ink-0))]"
    >
      <SearchSurface session={useTabSearch} onRun={clearCommand} />
    </PageFrame>
  )
}
