// Sprint 6 — /admin route shell.

import { useTranslation } from 'react-i18next'
import { useSearch } from '@tanstack/react-router'

import { navEntry, navLabel } from '@shared/navigation/registry'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'

import { PageFrame } from './PageFrame'
import { AdminPage } from '../admin/AdminPage'

export function AdminLayout(): React.ReactElement {
  const { t } = useTranslation()
  const focus = useSearch({ from: '/admin/kanban', select: (s) => s.focus })
  // 主标签第二段 = 当前看板（design §三）。运维域的两块看板各是一条 registry entry，
  // 面包屑直接用那条 entry 的 label —— 不在这里抄第二份看板名。
  useMainBreadcrumb('ops', navLabel(navEntry('kanban'), t))

  return (
    <PageFrame
      labelKey="nav.adminKanban"
      mainClassName="flex flex-1 min-w-0 min-h-0 overflow-hidden"
    >
      <div className="flex-1 h-full min-h-0 min-w-0 overflow-y-auto scrollbar-thin">
        {/* focus 变了就重新挂载：展开哪个区块只在挂载时定。 */}
        <AdminPage key={focus} focus={focus} />
      </div>
    </PageFrame>
  )
}
