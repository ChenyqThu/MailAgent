// @vitest-environment happy-dom
//
// 「问 AI」带上什么、回到哪场对话（三个入口共用 toggleAskAi，入口本身在 AskAiButton.test.tsx）：
//   ① 锚对象 = 激活的邮件 / 事项标签或 Teams 页选中的会话，且它的详情正在显示；事项和 Teams 带上
//     自己的 chip，邮件是通用唤出（邮件 chip 由 AgentConversation 自己 seed）；没有锚就是通用唤出；
//   ② 按锚对象绑定的会话递请求 —— 绑了回它的会话，没绑开新会话；交替各回各的，不串。

import { beforeEach, describe, expect, test, vi } from 'vitest'

import { toggleAskAi } from '@shared/assistant/modal/askAi'
import {
  _resetMatterIdentityForTest,
  registerMatterIdentity
} from '@shared/components/matters/matterTabIdentity'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'
import { useActiveEmail } from '@shared/state/active-email'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { __resetNavShellForTest, useNavShell } from '@shared/state/nav-shell'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { resetTeamsWorkspace, useTeamsWorkspace } from '@shared/state/teams'

import { caretOffset, mountLexicalEditor } from '../../helpers/lexicalEditor'

const panel = () => useAIChatPanel.getState()
const pending = () => panel().pendingTabSession
const hide = (): void => useAIChatPanel.setState({ visible: false })
const tabs = () => useTabWorkspace.getState()

beforeEach(() => {
  useAIChatPanel.setState({
    visible: false,
    matterTarget: null,
    matterConversationEpoch: 0,
    teamsTarget: null,
    pendingTabSession: null
  })
  useTabWorkspace.setState({ tabs: [], domain: 'today', selected: {} })
  resetTeamsWorkspace()
  useActiveEmail.setState({ activeInternalId: null, navTargetId: null })
  _resetMatterIdentityForTest()
  resetMatterWorkspace()
  __resetNavShellForTest()
})

describe('锚对象', () => {
  test('邮件标签：通用唤出（不带事项种子）+ 未绑定 → 请求 null', () => {
    tabs().openTab('email', 1, 'A')
    toggleAskAi()
    expect(panel().visible).toBe(true)
    expect(panel().matterTarget).toBeNull()
    expect(pending()).toEqual({ sessionId: null, nonce: 1 })
  })

  test('事项标签：带这件事的种子唤出（与「立即跟进」同一 seed）', () => {
    registerMatterIdentity(7, 'MAT-0007')
    tabs().openTab('matter', 7, 'Vendor launch')
    toggleAskAi()
    expect(panel().matterTarget).toEqual({ id: 7, publicId: 'MAT-0007', title: 'Vendor launch' })
    expect(panel().matterConversationEpoch).toBe(1)
    expect(pending()).toEqual({ sessionId: null, nonce: 1 })
  })

  test('标签在但详情没在显示（窄屏「返回」）：不带它，通用唤出', () => {
    registerMatterIdentity(7, 'MAT-0007')
    tabs().openTab('matter', 7, 'Vendor launch')
    useMatterWorkspace.setState({ selectedId: null })
    toggleAskAi()
    expect(panel()).toMatchObject({ visible: true, matterTarget: null, pendingTabSession: null })
    hide()
    tabs().openTab('email', 1, 'A')
    useActiveEmail.setState({ activeInternalId: null })
    toggleAskAi()
    expect(panel()).toMatchObject({ visible: true, pendingTabSession: null })
  })

  test('Teams 页：锚是选中的会话；离开 Teams 页或没选会话时通用唤出', () => {
    useTeamsWorkspace.getState().selectConversation('19:a@thread.v2', { title: '会话 A' })
    toggleAskAi()
    expect(panel().teamsTarget).toEqual({ conversationId: '19:a@thread.v2', title: '会话 A' })
    expect(pending()).toEqual({ sessionId: null, nonce: 1 })

    hide()
    tabs().showDomainHome('today')
    toggleAskAi()
    expect(panel()).toMatchObject({ visible: true, teamsTarget: null })

    hide()
    tabs().showDomainHome('teams')
    useTeamsWorkspace.getState().selectConversation(null)
    toggleAskAi()
    expect(panel()).toMatchObject({ visible: true, teamsTarget: null })
    expect(pending()?.nonce).toBe(1)
  })
})

describe('标签 ↔ 会话绑定', () => {
  test('🔴 两个标签交替：各回各的会话，不串', () => {
    tabs().openTab('email', 1, 'A')
    tabs().updateTab('email:1', { chatSessionId: 5 })
    registerMatterIdentity(7, 'MAT-0007')
    tabs().openTab('matter', 7, 'B')
    tabs().updateTab('matter:7', { chatSessionId: 9 })

    toggleAskAi()
    expect(pending()?.sessionId).toBe(9)
    expect(panel().matterTarget?.publicId).toBe('MAT-0007')

    // 切回邮件标签 → 回它绑的 5（通用唤出，事项种子清掉）
    hide()
    tabs().activateTab('email:1')
    toggleAskAi()
    expect(pending()?.sessionId).toBe(5)
    expect(panel().matterTarget).toBeNull()

    hide()
    tabs().activateTab('matter:7')
    toggleAskAi()
    expect(pending()?.sessionId).toBe(9)
  })

  test('两个 Teams 会话交替：各回各的 AI 会话', () => {
    const teams = useTeamsWorkspace.getState()
    teams.bindChatSession('19:a@thread.v2', 5)
    teams.bindChatSession('19:b@thread.v2', 9)
    teams.selectConversation('19:a@thread.v2')
    toggleAskAi()
    expect(pending()?.sessionId).toBe(5)

    hide()
    teams.selectConversation('19:b@thread.v2')
    toggleAskAi()
    expect(pending()?.sessionId).toBe(9)
    expect(panel().teamsTarget?.conversationId).toBe('19:b@thread.v2')
  })

  test('同一标签收起再唤出各算一次（nonce 递增，请求不被去重吞掉）', () => {
    tabs().openTab('email', 1, 'A')
    toggleAskAi()
    expect(pending()?.nonce).toBe(1)
    hide()
    toggleAskAi()
    expect(pending()?.nonce).toBe(2)
  })
})

describe('已经在对话页', () => {
  test('把焦点放进底部输入框，光标在草稿末尾', () => {
    useNavShell.setState({ domain: 'chats' })
    const form = document.body.appendChild(document.createElement('form'))
    const { editor, root } = mountLexicalEditor('先写一半', form)
    // happy-dom 不排版，量不出「看得见」。
    vi.spyOn(root, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    try {
      toggleAskAi()
      expect(document.activeElement).toBe(root)
      expect(caretOffset(editor)).toBe(4)
      expect(panel().visible).toBe(false)
    } finally {
      form.remove()
    }
  })
})
