// Sprint 6 — /llm route shell.

import { useTranslation } from 'react-i18next'
import { useSearch } from '@tanstack/react-router'

import { navEntry, navLabel } from '@shared/navigation/registry'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'

import { PageFrame } from './PageFrame'
import { LlmDashboardPage } from '../llm/LlmDashboardPage'

export function LlmDashboardLayout(): React.ReactElement {
  const { t } = useTranslation()
  const focus = useSearch({ from: '/admin/llm', select: (s) => s.focus })
  // 运维域的第二块看板（另一块在 AdminLayout）；面包屑第二段同样取 registry 的 entry label。
  useMainBreadcrumb('ops', navLabel(navEntry('llm'), t))

  return (
    <PageFrame labelKey="llm.title" mainClassName="flex flex-1 min-w-0 min-h-0 overflow-hidden">
      <div className="flex-1 h-full min-h-0 min-w-0 overflow-y-auto scrollbar-thin">
        {/* focus 变了就重新挂载：滚到哪个区块只在挂载时定。 */}
        <LlmDashboardPage key={focus} focus={focus} />
      </div>
    </PageFrame>
  )
}
