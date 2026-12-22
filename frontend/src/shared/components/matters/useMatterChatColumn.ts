// 事项页右边的对话栏什么时候开着。
//
// 宽窗口里和任务并排，打开事项就在，用户收起后记住；窄窗口里默认收起，打开后浮在任务上面。
// 右侧面板（资料、进展等）和对话占同一个位置：打开面板时对话让开，关掉面板再回来。
// 开关仍是全局那一个 `visible`，这里只补「替用户开、替用户收」的几处。

import { useEffect, useLayoutEffect, useRef } from 'react'

import { useDockAnchor } from '@shared/assistant/modal/dockAnchor'
import { openDockForTab } from '@shared/assistant/modal/dockForTab'
import { useMediaQuery } from '@shared/hooks/useMediaQuery'
import { hideChatModal, useAIChatPanel } from '@shared/state/ai-chat-panel'

import { readMatterChatOpen, writeMatterChatOpen } from './matterChatPref'
import { useMatterWorkspace } from './matterWorkspaceStore'

/** 从这个宽度起，右侧一栏和任务并排；再窄就浮在上面。MatterSidePanel 的样式用同一个断点。 */
export const MATTER_WIDE_QUERY = '(min-width: 1180px)'

export type MatterChatPlacement = 'column' | 'overlay'

/** 正在显示某件事项时给出对话栏的摆法；没有打开事项时返回 undefined，对话框照常浮着。 */
export function useMatterChatColumn(): MatterChatPlacement | undefined {
  const wide = useMediaQuery(MATTER_WIDE_QUERY)
  const anchor = useDockAnchor()
  const selected = useMatterWorkspace((state) => state.selectedId !== null)
  const panelOpen = useMatterWorkspace((state) => state.panel !== null)
  const matterTab = selected && anchor?.kind === 'matter' ? anchor : null
  const shown = matterTab !== null

  // 替用户开或收的那一下不能被当成用户的选择记下来。
  const programmatic = useRef(false)

  // 离开事项页时把对话框恢复成进来之前的开合，邮件页不会因此多出一个打开的对话框。
  // 要排在下面自动打开的那一段之前，否则记下的是已经打开之后的样子。
  useEffect(() => {
    const before = useAIChatPanel.getState().visible
    return () => {
      if (useAIChatPanel.getState().pendingPrompt !== null) return
      programmatic.current = true
      useAIChatPanel.getState().setVisible(before)
      programmatic.current = false
    }
  }, [])

  const latest = useRef({ matterTab, wide })
  useLayoutEffect(() => {
    latest.current = { matterTab, wide }
  })

  const shownBefore = useRef(false)
  useEffect(() => {
    const wasShown = shownBefore.current
    shownBefore.current = shown
    const { visible, matterTarget, pendingPrompt } = useAIChatPanel.getState()
    // 有一条指令正等着发，发起它的地方已经把对话打开并定好了带哪件事。
    if (pendingPrompt !== null) return
    programmatic.current = true
    if (shown && !panelOpen && wide && readMatterChatOpen()) {
      const { matterTab: tab } = latest.current
      if (tab && !(visible && matterTarget?.id === tab.targetId)) openDockForTab(tab)
    } else if (visible && (shown || wasShown)) {
      hideChatModal()
    }
    programmatic.current = false
  }, [shown, panelOpen, wide])

  // 换事项时由对话栏自己跟过去，但它是第一次打开才加载的：加载完之前换了事项，请求还没被它
  // 取走，要在这里改成现在这一件，否则它一直带着前一件。
  const tabTargetId = matterTab?.targetId ?? null
  useEffect(() => {
    const { visible, matterTarget, pendingPrompt, pendingTabSession } = useAIChatPanel.getState()
    const { matterTab: tab } = latest.current
    if (!tab || !visible || pendingPrompt !== null || pendingTabSession === null) return
    if (matterTarget?.id !== tab.targetId) openDockForTab(tab)
  }, [tabTargetId])

  useEffect(
    () =>
      useAIChatPanel.subscribe((state, previous) => {
        if (programmatic.current || state.visible === previous.visible) return
        const { matterTab: tab, wide: isWide } = latest.current
        if (!tab) return
        if (isWide) writeMatterChatOpen(state.visible)
        if (!state.visible) return
        useMatterWorkspace.getState().setPanel(null)
        // ⌘J 和「问 AI」是通用入口，打开时不带事项；在事项页里补上正在看的这一件。
        // 等调用方这一串写完再看：「在对话中跟进」自己会带上事项和指令。
        queueMicrotask(() => {
          const now = useAIChatPanel.getState()
          if (now.visible && !now.matterTarget && !now.teamsTarget && !now.pendingPrompt) {
            openDockForTab(tab)
          }
          focusDockComposer()
        })
      }),
    []
  )

  return shown ? (wide ? 'column' : 'overlay') : undefined
}

/** 对话栏常驻，重新打开时输入框早就挂好了，要自己把焦点放进去。 */
function focusDockComposer(): void {
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>('[data-chat-dock] form [contenteditable="true"]')
      ?.focus({ preventScroll: true })
  })
}
