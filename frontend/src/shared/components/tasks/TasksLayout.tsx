import { useEffect } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'

import { AssistantChatDock } from '@shared/assistant/modal/AssistantChatDock'
import { PageFrame } from '@shared/components/layout/PageFrame'
import { useMediaQuery } from '@shared/hooks/useMediaQuery'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'

import { MATTER_WIDE_QUERY } from '../matters/useMatterChatColumn'
import { useMatterWorkspace } from '../matters/matterWorkspaceStore'
import { TasksPage } from './TasksPage'
import { useTasksView } from './tasksStore'

/** `/tasks` 的内容壳。右边的对话在宽窗口里占一栏，窄了就浮在详情上面。 */
export function TasksLayout(): React.ReactElement {
  const wide = useMediaQuery(MATTER_WIDE_QUERY)
  const navigate = useNavigate()
  const { item } = useSearch({ from: '/tasks' })
  useEffect(() => {
    if (item === undefined) return
    useTasksView.getState().request(item)
    void navigate({ to: '/tasks', search: {}, replace: true })
  }, [item, navigate])
  useEffect(() => {
    const before = useAIChatPanel.getState().visible
    return () => {
      useMatterWorkspace.getState().dropChatTask()
      // 有一条话正等着发出去时，对话的开合由发起它的地方决定
      if (useAIChatPanel.getState().pendingPrompt === null) {
        useAIChatPanel.getState().setVisible(before)
      }
    }
  }, [])
  return (
    // relative 是窄窗口里对话浮起来时的参照
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <PageFrame
        labelKey="tasks.nav"
        mainClassName="flex-1 min-w-0 overflow-hidden"
        rightDock={<AssistantChatDock pinned={wide ? 'column' : 'overlay'} />}
      >
        <TasksPage />
      </PageFrame>
    </div>
  )
}
