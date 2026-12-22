// @vitest-environment happy-dom
//
// Teams 工作区 store：会话在页内切换、不占标签，选中项与 AI 会话绑定跨重启恢复。

import { beforeEach, describe, expect, test, vi } from 'vitest'

const KEY = 'mailagent.teams.workspace.v1'
const A = '19:a@thread.v2'
const B = '19:b@thread.v2'

/** 重启 = 丢掉模块缓存重新求值，localStorage 保留。 */
async function boot() {
  vi.resetModules()
  const { useTeamsWorkspace } = await import('@shared/state/teams')
  const { selectActiveId, useTabWorkspace } = await import('@shared/state/tab-workspace')
  const { usePopoutMode } = await import('@shared/state/popout-mode')
  return { teams: () => useTeamsWorkspace.getState(), tabs: useTabWorkspace, usePopoutMode, selectActiveId }
}

beforeEach(() => window.localStorage.clear())

describe('选中会话', () => {
  test('从邮件标签打开会话 → 切到 Teams 页，不新开标签；连开两个也不涨', async () => {
    const { teams, tabs, selectActiveId } = await boot()
    tabs.getState().openTab('email', 1, '邮件一')

    teams().selectConversation(A, { title: '会话 A', focusMessageId: 7 })
    expect(tabs.getState().domain).toBe('teams')
    expect(selectActiveId(tabs.getState())).toBeNull()
    expect(teams()).toMatchObject({ selectedConversationId: A, focusMessageId: 7 })

    teams().selectConversation(B)
    expect(tabs.getState().tabs.map((t) => t.id)).toEqual(['email:1'])
    expect(teams()).toMatchObject({ selectedConversationId: B, selectedTitle: null })
  })

  test('往别的会话填草稿（提案卡「填入输入框」）→ 选中它并切到 Teams 页', async () => {
    const { teams, tabs } = await boot()
    teams().injectComposerDraft({ conversationId: A, bodyMarkdown: '草稿' })
    expect(teams().selectedConversationId).toBe(A)
    expect(tabs.getState().domain).toBe('teams')
  })

  test('迟到的标题只写给仍选中的会话', async () => {
    const { teams } = await boot()
    teams().selectConversation(B, { title: '会话 B' })
    teams().setConversationTitle(A, '会话 A')
    expect(teams().selectedTitle).toBe('会话 B')
    teams().setConversationTitle(B, '新名字')
    expect(teams().selectedTitle).toBe('新名字')
  })
})

describe('持久化', () => {
  test('重启后回到上次选中的会话，AI 会话绑定还在', async () => {
    const first = await boot()
    first.teams().selectConversation(A, { title: '会话 A' })
    first.teams().bindChatSession(A, 5)
    first.teams().bindChatSession(B, 9)
    first.teams().bindChatSession(B, null)

    const { teams, tabs } = await boot()
    expect(teams()).toMatchObject({
      selectedConversationId: A,
      selectedTitle: '会话 A',
      chatSessions: { [A]: 5 }
    })
    expect(tabs.getState().domain).toBe('teams')
  })

  test('坏存档 → 回默认', async () => {
    for (const raw of ['{ 不是 json', '[]', '{"selectedConversationId":3,"chatSessions":{"x":-1}}']) {
      window.localStorage.setItem(KEY, raw)
      const { teams } = await boot()
      expect(teams()).toMatchObject({ selectedConversationId: null, chatSessions: {} })
    }
  })

  test('弹出窗里选会话不动主窗停在哪与存档', async () => {
    const { teams, tabs, usePopoutMode } = await boot()
    usePopoutMode.getState().setPopout(1)
    teams().selectConversation(A)
    expect(teams().selectedConversationId).toBe(A)
    expect(tabs.getState().domain).toBe('today')
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })
})
