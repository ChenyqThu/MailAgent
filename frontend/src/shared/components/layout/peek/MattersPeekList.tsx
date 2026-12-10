// 事项域 peek —— 同一组件 `MatterList`（真行 / 真分组 / 真筛选 chip）。
// 数据与筛选 = `useMatterListRows`（与工作台同一套缓存、同一组筛选条件，访问过零请求）；
// 选中态与折叠组也读同一个 store。
// 点行 = `revealMatter`（工作台点行的同一条桥：开对象标签 + 切清单视图）。
// 新建 / 管理标签 = 去事项页并在那里打开弹窗：浮层随指针离开就卸载，装不住表单。

import { useNavigate } from '@tanstack/react-router'

import type { Matter } from '@shared/api/types/matter'
import { useMatterFlags } from '@shared/components/matters/hooks'
import { MatterList } from '@shared/components/matters/MatterList'
import { useMatterListRows } from '@shared/components/matters/useMatterListRows'
import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { navigateToDomain } from '@shared/navigation/domain-location'

import type { PeekListProps } from './PeekChrome'

export default function MattersPeekList({ onNavigate }: PeekListProps): React.ReactElement {
  const navigate = useNavigate()
  const { matterAgentEnabled } = useMatterFlags()
  const list = useMatterListRows({ enabled: true, agentEnabled: matterAgentEnabled })
  const query = useMatterWorkspace((s) => s.query)
  const search = useMatterWorkspace((s) => s.search)
  const selectedId = useMatterWorkspace((s) => s.selectedId)
  const setQuery = useMatterWorkspace((s) => s.setQuery)
  const setSearch = useMatterWorkspace((s) => s.setSearch)
  const setDialog = useMatterWorkspace((s) => s.setDialog)
  const openCreate = useMatterWorkspace((s) => s.openCreate)
  const revealMatter = useMatterWorkspace((s) => s.revealMatter)

  const goToMatters = (): void => {
    navigateToDomain(navigate, 'matters')
    onNavigate()
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-nav-peek-list="matters">
      <MatterList
        matters={list.visible}
        query={query}
        onQueryChange={setQuery}
        scopeTotal={list.scopeTotal}
        tags={list.tags}
        now={list.now}
        selectedId={selectedId}
        attention={list.attentionIndex}
        updates={list.updateIndex}
        search={search}
        loading={list.loading}
        onRetry={list.onRetry}
        onRetrySearch={list.onRetrySearch}
        partial={list.partial}
        onSearchChange={setSearch}
        onSelect={(matter: Matter) => {
          revealMatter(matter, list.queryContext)
          goToMatters()
        }}
        onCreate={() => {
          openCreate({ withContext: true })
          goToMatters()
        }}
        onManageTags={() => {
          setDialog('tags')
          goToMatters()
        }}
      />
    </div>
  )
}
