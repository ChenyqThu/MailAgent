// 外壳补的对话栏：没有自己那份的页面（今日、报告、设置等）用它，所以每个页面点「问 AI」都有反应。
//
// 对话页本身就是对话，不补。内置浏览器的网页由系统画在最上层，悬浮窗会让它整个消失，所以那一页
// 固定用侧边栏形态。

import { selectRouteTarget, useTabWorkspace } from '@shared/state/tab-workspace'

import { useOnChatPage } from './askAi'
import { AssistantChatDock } from './AssistantChatDock'
import { usePageHasDock } from './pageDock'

export function ShellChatDock(): React.JSX.Element | null {
  const pageHasDock = usePageHasDock()
  const onChatPage = useOnChatPage()
  const onBrowserPage = useTabWorkspace((s) => selectRouteTarget(s) === 'browser')
  if (pageHasDock || onChatPage) return null
  return <AssistantChatDock shell forceSidebar={onBrowserPage} />
}
