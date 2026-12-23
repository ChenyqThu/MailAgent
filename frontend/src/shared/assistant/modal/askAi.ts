// 「问 AI」的唯一动作：顶栏按钮、⌘J、Mac 菜单都调它。
//
// 展开着就收起。收着时，当前打开着邮件、事项或 Teams 会话就带上那个对象和它绑定的会话
// （openDockForTab）；没有打开的对象就是通用唤出。对话页本身就是对话，不再叠一层：把焦点
// 放进输入框，没有输入框（窄屏只剩列表）就开一个新对话。

import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { focusTextInput } from '@shared/lib/focusTextInput'
import { openNewChatTab } from '@shared/state/active-chat'
import { useActiveEmail } from '@shared/state/active-email'
import { hideChatModal, openChatModal, useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useNavShell } from '@shared/state/nav-shell'

import { getDockAnchor, type DockAnchor } from './dockAnchor'
import { openDockForTab } from './dockForTab'

/** 对话页（主菜单「AI 对话」）。 */
export function useOnChatPage(): boolean {
  return useNavShell((s) => s.domain === 'chats')
}

/** 打开着、且详情正在显示的对象：窄屏「返回」和选中项掉出列表时没有正文可聊，不算。 */
function shownAnchor(): DockAnchor | null {
  const anchor = getDockAnchor()
  if (anchor?.kind === 'email' && useActiveEmail.getState().activeInternalId === null) return null
  if (anchor?.kind === 'matter' && useMatterWorkspace.getState().selectedId === null) return null
  return anchor
}

/** 消息的编辑框也在 form 里，都排在底部输入框之前，取最后一个看得见的。 */
function focusChatInput(): boolean {
  const input = [
    ...document.querySelectorAll<HTMLElement>('form :is([contenteditable="true"], textarea)')
  ].findLast((el) => el.getClientRects().length > 0)
  focusTextInput(input)
  return input !== undefined
}

export function toggleAskAi(): void {
  if (useNavShell.getState().domain === 'chats') {
    if (!focusChatInput()) openNewChatTab()
    return
  }
  if (useAIChatPanel.getState().visible) {
    hideChatModal()
    return
  }
  const anchor = shownAnchor()
  if (anchor === null) openChatModal()
  else openDockForTab(anchor)
}
