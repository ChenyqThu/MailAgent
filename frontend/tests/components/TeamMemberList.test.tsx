// @vitest-environment happy-dom
//
// task 09-02 misc08 — 团队页内置/自定义分组可折叠 + localStorage 记忆
// （`mailagent.team.groupsCollapsed`，先例 `group-collapse.ts` 的 EmailList 日期分组）。
//
// 变异验证目标：把 `TeamMemberList.tsx` 的 `group()` 改回裸 `<div>` 标题（去掉
// button/aria-expanded/CollapsibleRegion），下面「toggle 持久化」与「折叠不丢选中」
// 两条用例必红。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { TeamMemberList } from '@shared/components/agents/team/TeamMemberList'
import { mainMember, type TeamMember } from '@shared/components/agents/team/teamMembers'
import { useSettingsForm } from '@shared/components/agents/settings/settingsDraft'
import { memberRefKey } from '@shared/components/agents/shared'
import { useEnvStore } from '@shared/state/env'
import { useTeamGroupCollapse } from '@shared/state/team-group-collapse'

// 同 TeamWorkspace.test.tsx 的做法：整体换掉 useMailApi，chat 上不带
// getAssistantIdentity → useAssistantIdentity 静默跳过取名（不发请求）。
const mockListRuns = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    report: { listRuns: mockListRuns },
    chat: {}
  })
}))

await i18n.changeLanguage('zh-CN')

const CUSTOM_REF = { kind: 'agent' as const, agentId: 'agent-1' }
const CUSTOM_KEY = memberRefKey(CUSTOM_REF)

function customMember(): TeamMember {
  return {
    ref: CUSTOM_REF,
    key: CUSTOM_KEY,
    group: 'custom',
    cfg: null,
    canChat: true,
    tabs: ['record', 'settings'],
    recordSource: 'runs',
    hasLiveRunState: false
  }
}

function renderList(selectedKey: string | null): ReturnType<typeof render> {
  const client = new QueryClient()
  const members: TeamMember[] = [mainMember(), customMember()]
  return render(
    <QueryClientProvider client={client}>
      <TeamMemberList
        members={members}
        selectedKey={selectedKey}
        onSelect={vi.fn()}
        isLoading={false}
      />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  mockListRuns.mockReset()
  mockListRuns.mockResolvedValue({ items: [], total: 0 })
  window.localStorage.clear()
  useTeamGroupCollapse.setState({ collapsed: {} })
})

afterEach(() => {
  cleanup()
})

describe('上次运行失败', () => {
  function liveMember(enabled: boolean): TeamMember {
    return {
      ...customMember(),
      hasLiveRunState: true,
      cfg: { id: 'agent-1', title: '跟进员', type: 'custom', enabled } as TeamMember['cfg']
    }
  }
  const FAILED_RUN = {
    jobId: 77,
    agentId: 'agent-1',
    state: 'failed',
    createdAt: 1,
    error: 'E_RUN_TIMEOUT: 600s'
  }

  test('启用中、上次失败：写「上次失败」，悬停看原因；点这一行直接打开那条失败记录', async () => {
    mockListRuns.mockResolvedValue({ items: [FAILED_RUN], total: 1 })
    const onSelect = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TeamMemberList
          members={[liveMember(true)]}
          selectedKey={null}
          onSelect={onSelect}
          isLoading={false}
        />
      </QueryClientProvider>
    )
    const row = document.querySelector(`[data-team-member="${CUSTOM_KEY}"]`) as HTMLElement
    await screen.findByText('上次失败')
    expect(row.querySelector('[data-member-state]')?.getAttribute('data-member-state')).toBe(
      'failed'
    )
    const reason = i18n.t('runErrors.E_RUN_TIMEOUT')
    expect(screen.getByText('上次失败').closest('[title]')?.getAttribute('title')).toBe(reason)
    fireEvent.click(row)
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: CUSTOM_KEY }), 'run:77')
  })

  test('停用的成员不报上次失败', async () => {
    mockListRuns.mockResolvedValue({ items: [FAILED_RUN], total: 1 })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TeamMemberList
          members={[liveMember(false)]}
          selectedKey={null}
          onSelect={vi.fn()}
          isLoading={false}
        />
      </QueryClientProvider>
    )
    await screen.findByText('已停用')
    expect(screen.queryByText('上次失败')).toBeNull()
  })
})

describe('项目周报的状态', () => {
  function renderProgress(enabled: boolean, master: 'true' | 'false'): void {
    useEnvStore.setState({
      state: {
        status: 'ready',
        snapshot: { values: { PROJECT_PROGRESS_SYNC_ENABLED: master }, secretKeys: [] }
      }
    } as never)
    const member = {
      ...customMember(),
      group: 'builtin',
      recordSource: 'progress',
      cfg: { id: 'agent-1', title: '项目周报同步', type: 'project_progress', enabled }
    } as TeamMember
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TeamMemberList members={[member]} selectedKey={null} onSelect={vi.fn()} isLoading={false} />
      </QueryClientProvider>
    )
  }

  afterEach(() => {
    useEnvStore.setState({ state: { status: 'idle' } })
  })

  test.each([
    [true, 'true', '已启用'],
    [true, 'false', '总开关没开，不会运行'],
    [false, 'false', '已停用'],
    [false, 'true', '已停用']
  ] as const)('自己的开关 %s、总开关 %s：写「%s」', (enabled, master, text) => {
    renderProgress(enabled, master)
    expect(
      document.querySelector(`[data-team-member="${CUSTOM_KEY}"] [data-member-state]`)?.textContent
    ).toBe(text)
  })
})

describe('「未保存」标记', () => {
  test('只标有没保存改动的成员，改动没了就消失', () => {
    renderList(null)
    const mark = (): Element | null | undefined =>
      document
        .querySelector(`[data-team-member="${CUSTOM_KEY}"]`)
        ?.querySelector('[data-member-unsaved]')
    expect(mark()).toBeNull()
    const { result } = renderHook(() => useSettingsForm('agent-1', { title: 'a' }))
    act(() => result.current.set({ title: 'b' }))
    expect(mark()?.textContent).toBe('未保存')
    expect(document.querySelectorAll('[data-member-unsaved]')).toHaveLength(1)
    act(() => result.current.set({ title: 'a' }))
    expect(mark()).toBeNull()
  })
})

describe('TeamMemberList group collapse (task 09-02 misc08)', () => {
  test('groups default expanded; toggling persists collapsed state to localStorage', () => {
    renderList(null)

    const builtinHeader = screen.getByRole('button', { name: /内置/ })
    expect(builtinHeader.getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(builtinHeader)
    expect(builtinHeader.getAttribute('aria-expanded')).toBe('false')

    const persisted = JSON.parse(
      window.localStorage.getItem('mailagent.team.groupsCollapsed') ?? '{}'
    ) as Record<string, boolean>
    expect(persisted.builtin).toBe(true)

    // 再点一次翻回展开，且落盘同步更新（不是只在折叠方向落盘）。
    fireEvent.click(builtinHeader)
    expect(builtinHeader.getAttribute('aria-expanded')).toBe('true')
    const persisted2 = JSON.parse(
      window.localStorage.getItem('mailagent.team.groupsCollapsed') ?? '{}'
    ) as Record<string, boolean>
    expect(persisted2.builtin).toBe(false)
  })

  test('persisted collapsed state seeds initial render', () => {
    window.localStorage.setItem('mailagent.team.groupsCollapsed', JSON.stringify({ custom: true }))
    useTeamGroupCollapse.setState({ collapsed: { custom: true } })

    renderList(null)

    const customHeader = screen.getByRole('button', { name: /自定义/ })
    expect(customHeader.getAttribute('aria-expanded')).toBe('false')
  })

  test('collapsing a group keeps its selected member selected', () => {
    renderList(CUSTOM_KEY)

    const selected = (): Element | null =>
      document.querySelector(`[data-team-member="${CUSTOM_KEY}"] [aria-current="true"]`)
    expect(selected()).toBeTruthy()

    const customHeader = screen.getByRole('button', { name: /自定义/ })
    fireEvent.click(customHeader)
    expect(customHeader.getAttribute('aria-expanded')).toBe('false')

    // 折叠后该成员行仍在 DOM 且仍是选中（CollapsibleRegion 恒挂载，只是
    // height:0 + inert —— 选中态活在父层 selectedKey，不随折叠丢失）。
    expect(selected()).toBeTruthy()
  })
})
