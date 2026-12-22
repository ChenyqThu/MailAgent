import { useCallback } from 'react'
import { useNavigate } from '@tanstack/react-router'

import { BROWSER_TAB_ID, useTabWorkspace } from '@shared/state/tab-workspace'
import { useManagedBrowserUi } from '@shared/state/managed-browser-ui'

import { ManagedBrowserPane } from './ManagedBrowserPane'

export function BrowserTabPage(): React.ReactElement {
  const navigate = useNavigate()

  const handleReturnToSidebar = useCallback((): void => {
    useManagedBrowserUi.getState().openSidebar()
    // 先到 AI 对话再关：在没有标签的主菜单里关掉它，会退回打开它之前的页面。
    useTabWorkspace.getState().enterDomain('chats')
    useTabWorkspace.getState().closeTab(BROWSER_TAB_ID)
    void navigate({ to: '/sessions' })
  }, [navigate])

  const handleActiveTitleChange = useCallback((title: string): void => {
    if (!title) return
    useTabWorkspace.getState().updateTab(BROWSER_TAB_ID, { title })
  }, [])

  const handleOpenConnectors = useCallback((): void => {
    void navigate({
      to: '/settings',
      search: { tab: 'connectors', item: 'connector:browser_use' }
    })
  }, [navigate])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <ManagedBrowserPane
        mode="tab"
        onReturnToSidebar={handleReturnToSidebar}
        onActiveTitleChange={handleActiveTitleChange}
        onOpenConnectors={handleOpenConnectors}
      />
    </div>
  )
}
