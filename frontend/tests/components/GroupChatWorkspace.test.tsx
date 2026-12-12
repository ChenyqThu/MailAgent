// @vitest-environment happy-dom
//
// L4 群聊 UX 批 — 三栏工作区（清单列 / 建群对话框 / 详情面开合）的契约。
//
// 既有 W1–W6 留在 GroupChat.test.tsx（lane C 独占那份文件），本文件只加本批新增的面：
//   W7  行第二行 =「{前缀}：{预览}」+ 相对时间 + 未读点；W7b 发言中脉冲（事件 Map / 本地发送态）；
//   W7c 通用 Agent投递的 user 行前缀是「通用 Agent」不是「你」；
//   W8  没有 last_message → 回落「N 名成员」（与 W1 同一条文案）；
//   W9  行 hover 菜单：重命名内联 → updateSessionTitle；删除 → 立即隐藏 + 8 秒撤销，到期才 deleteSession；
//   W10 零消息群直接出现在列表（serve-api 放宽 EXISTS 后不再靠 draftSession）；
//   W11 详情面开合按群记忆（切群不串台）；
//   W12 建群一次填齐：newSession + setGroupConfig({modes, judgeAgentId, topic})；
//   W13 第二步失败 → 删掉第一步建出来的会话（不留半建群）；
//   W14 labs off 建群：无模式无主持人，只 newSession；
//   W16 主 Agent 进候选：以 assistant identity 的名字排在最前，勾上后 members 用保留 id `main`；
//   W17 存量行占着保留 id 时候选里仍只有一条主 Agent；
//   W18 事项跟进进候选：保留 id `matter_followup`，排在主 Agent 之后。
//
// mock 面：useMailApi / groupSettings / useGroupTurnEvents（列表在场态的唯一订阅点）/
// GroupChatView（lane C 的消息流，这里只需要它的 props 接线）/ AgentAvatar 探针桩。

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { createElement } from 'react'

const mockGetConfig = vi.fn()
const mockListMessages = vi.fn()
const mockNewSession = vi.fn()
const mockUpdateTitle = vi.fn()
const mockDeleteSession = vi.fn()
const mockGetAssistantIdentity = vi.fn()
// 🔴 稳定实例：assistantIdentity store 把 useMailApi() 的返回值放进 effect deps，每次
// render 造新对象会让它每帧重取。
const mockMailApi = {
  report: { getConfig: mockGetConfig },
  chat: {
    listMessages: mockListMessages,
    newSession: mockNewSession,
    updateSessionTitle: mockUpdateTitle,
    deleteSession: mockDeleteSession,
    getAssistantIdentity: mockGetAssistantIdentity
  }
}
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => mockMailApi
}))

const mockGetLabs = vi.fn()
const mockSetGroupConfig = vi.fn()
vi.mock('@shared/api/groupSettings', () => ({
  getLabs: (...args: unknown[]) => mockGetLabs(...args),
  setLabs: vi.fn(),
  getGroupConfig: vi
    .fn()
    .mockResolvedValue({ modes: {}, config: { v: 1 }, members: [], judgeScopeStale: false }),
  setGroupConfig: (...args: unknown[]) => mockSetGroupConfig(...args),
  patchGroupMembers: vi.fn(),
  getGroupTurns: vi.fn().mockResolvedValue({ turns: [], hasMore: false }),
  getGroupMetrics: vi.fn().mockResolvedValue({
    silentRunRate: null,
    turnsPerHumanMessage: null,
    last1h: { turns: 0, tokens: 0, costUsd: null },
    last24h: { turns: 0, tokens: 0, costUsd: null },
    lastStopReason: null
  })
}))

vi.mock('@shared/hooks/useLlmModels', () => ({
  useEnabledModels: () => ({ models: [], rawEnabled: [] }),
  fetchChatConfigModelsProbe: vi.fn().mockResolvedValue({
    enabledModels: [],
    providerRegistryEnabled: false,
    kosConsumerEnabled: false,
    kosConfigured: false
  })
}))

// 列表在场态：工作区订阅一次，这里直接给 Map（事件本身由 lane C 的 reducer 用例钉）。
const mockLiveMap = vi.fn()
vi.mock('../../src/shared/components/agents/groups/useGroupTurnEvents', () => ({
  useGroupLiveMap: (enabled: boolean) => mockLiveMap(enabled)
}))

// 群聊视图：本文件只关心工作区往下发的四个 props 接得对不对（消息流本身归 lane C）。
const mockViewProps = vi.fn()
vi.mock('../../src/shared/components/agents/groups/GroupChatView', () => ({
  GroupChatView: (props: {
    session: { id: number }
    detailsOpen: boolean
    onToggleDetails: () => void
  }) => {
    mockViewProps(props)
    return (
      <div data-group-chat={props.session.id}>
        <button type="button" data-toggle-details onClick={props.onToggleDetails}>
          details
        </button>
      </div>
    )
  }
}))

vi.mock('../../src/shared/components/agents/AgentAvatar', () => ({
  AgentAvatar: (props: { agentId: string; size?: number; title?: string }) => (
    <span data-avatar={props.agentId} data-size={props.size} title={props.title} />
  )
}))

import i18n from '@shared/i18n'
import type { ChatSession, ChatSessionListItem, ReportAgentConfig } from '@shared/api/types'
import { __resetAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { qk } from '@shared/lib/queryKeys'
import { beginGroupRound, useGroupLocalRuns } from '@shared/state/group-local-runs'
import { useGroupsView } from '@shared/state/groups-view'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { GroupChatWorkspace } from '../../src/shared/components/agents/groups/GroupChatWorkspace'

const GATEWAY_PORT_KEY = 'mailagent:aiGatewayPort'

await i18n.changeLanguage('zh-CN')

function cfg(id: string, type: string, over: Partial<ReportAgentConfig> = {}): ReportAgentConfig {
  return {
    id,
    type,
    enabled: true,
    title: over.title ?? id,
    schedule: { cadence: 'daily', hours: [9] },
    model: 'claude-opus-4-8',
    updated_at: null,
    ...over
  } as ReportAgentConfig
}

const AGENTS = [
  cfg('daily_email_digest', 'report', { title: '邮件日报' }),
  cfg('a1', 'custom', { title: '调研员' }),
  cfg('a2', 'custom', { title: '跟进官' })
]

/** 三天前 —— 相对时间恒走「M/D HH:MM」档，不依赖分钟档的活动时钟。 */
const OLD = Date.now() - 3 * 24 * 3600_000

function groupRow(over: Partial<ChatSessionListItem> = {}): ChatSessionListItem {
  return {
    id: 300,
    email_id: null,
    anchor_type: 'general',
    anchor_id: null,
    backend_kind: 'ai-sdk',
    backend_model: null,
    backend_agent_page_id: null,
    title: '项目对齐群',
    archived: false,
    created_at: OLD,
    updated_at: OLD,
    origin: 'group',
    members_json: '["a1","a2"]',
    first_user_message: null,
    message_count: 2,
    email_subject: null,
    email_sender: null,
    ...over
  } as ChatSessionListItem
}

function makeQcWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return ({ children }: { children: React.ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children)
}

function renderWorkspace(items: ChatSessionListItem[] = [groupRow()], invalidate = vi.fn()) {
  const view = render(
    <GroupChatWorkspace
      items={items}
      status="ready"
      onRetry={vi.fn()}
      invalidate={invalidate}
      narrow={false}
    />,
    {
      wrapper: makeQcWrapper()
    }
  )
  return { container: view.container, invalidate }
}

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  // 模块级缓存（TTL 60s）跨用例存活 —— 不清就只有第一条用例真的走一次取。
  __resetAssistantIdentity()
  useGroupLocalRuns.setState({ runs: {} })
  __resetDeferredCommits()
  __resetToastStore()
  useGroupsView.setState({
    activeGroupSessionId: null,
    detailsOpenBySession: {}
  })
  mockGetAssistantIdentity.mockResolvedValue({ name: '小欧', avatar: null })
  mockGetConfig.mockResolvedValue(AGENTS)
  mockListMessages.mockResolvedValue([])
  mockUpdateTitle.mockResolvedValue(undefined)
  mockDeleteSession.mockResolvedValue(undefined)
  mockSetGroupConfig.mockResolvedValue({
    modes: {},
    config: { v: 1 },
    members: [],
    judgeScopeStale: false
  })
  mockLiveMap.mockReturnValue(new Map())
  window.sessionStorage.setItem(GATEWAY_PORT_KEY, '8321')
  mockGetLabs.mockResolvedValue({ groupAgents: 'off' })
})

describe('GroupChatWorkspace — 清单列（本批新增）', () => {
  test('W7 行：「你：预览」+ 相对时间 + 未读点', async () => {
    const { container } = renderWorkspace([
      groupRow({
        last_read_at: OLD - 1000,
        last_message: {
          content: '大家好',
          role: 'user',
          speaker_agent_id: null,
          via: null,
          created_at: OLD
        }
      })
    ])
    await waitFor(() => expect(screen.getByText('项目对齐群')).toBeTruthy())
    expect(screen.getByText('你：大家好')).toBeTruthy()
    // 相对时间（三天前 → M/D HH:MM 档）。
    const row = container.querySelector('[data-group-row="300"]') as HTMLElement
    expect(row.textContent).toMatch(/\d+\/\d+ \d{2}:\d{2}/)
    // 未读 = 读过之后又有新内容，且不是当前选中行。
    expect(row.querySelector('[data-session-unread-dot]')).toBeTruthy()
  })

  test('W7b 发言中脉冲：事件 Map 命中的行有，别群没有；本地发送态同样点亮', async () => {
    mockLiveMap.mockReturnValue(new Map([[300, { inFlight: 'a1', preparing: null, queued: [] }]]))
    const { container } = renderWorkspace([groupRow(), groupRow({ id: 301, title: '四人群' })])
    await waitFor(() => expect(screen.getByText('项目对齐群')).toBeTruthy())
    const row300 = container.querySelector('[data-group-row="300"]') as HTMLElement
    const row301 = container.querySelector('[data-group-row="301"]') as HTMLElement
    expect(row300.querySelector('[aria-label="发言中"]')).toBeTruthy()
    await waitFor(() => expect(row300.textContent).toContain('调研员 正在输入…'))
    expect(row301.querySelector('[aria-label="发言中"]')).toBeNull()

    // labs off 没有服务端事件：v1 发送期间由 group-local-runs 记着，离开群以后列表照样点亮。
    cleanup()
    mockLiveMap.mockReturnValue(new Map())
    const second = renderWorkspace([groupRow(), groupRow({ id: 301, title: '四人群' })])
    await screen.findByText('项目对齐群')
    act(() => void beginGroupRound(300, 300))
    await waitFor(() =>
      expect(
        (second.container.querySelector('[data-group-row="300"]') as HTMLElement).querySelector(
          '[aria-label="发言中"]'
        )
      ).toBeTruthy()
    )
    expect(
      (second.container.querySelector('[data-group-row="301"]') as HTMLElement).querySelector(
        '[aria-label="发言中"]'
      )
    ).toBeNull()
  })

  test('W7c 通用 Agent投递的 user 行 → 前缀「通用 Agent」（不是「你」）', async () => {
    renderWorkspace([
      groupRow({
        last_message: {
          content: '帮我问一下进度',
          role: 'user',
          speaker_agent_id: null,
          via: 'main_agent',
          created_at: OLD
        }
      })
    ])
    await waitFor(() => expect(screen.getByText('通用 Agent：帮我问一下进度')).toBeTruthy())
    expect(screen.queryByText('你：帮我问一下进度')).toBeNull()
  })

  test('W8 没有 last_message → 回落「N 名成员」（与 W1 同一条文案）', async () => {
    renderWorkspace([groupRow({ last_message: null })])
    await waitFor(() => expect(screen.getByText('2 名成员')).toBeTruthy())
  })

  test('W9 行菜单：重命名内联 → updateSessionTitle', async () => {
    renderWorkspace()
    await waitFor(() => expect(screen.getByText('项目对齐群')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('更多'))
    fireEvent.click(await screen.findByText('重命名'))
    const input = (await screen.findByLabelText('重命名')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '攻坚群' } })
    fireEvent.blur(input)
    await waitFor(() => expect(mockUpdateTitle).toHaveBeenCalledWith(300, '攻坚群'))
  })

  test('W9d 删除群聊：立即从列表消失并给撤销，撤销放回；到期才真的删', async () => {
    useGroupsView.setState({ activeGroupSessionId: 300 })
    renderWorkspace([groupRow(), groupRow({ id: 301, title: '四人群' })])
    await screen.findByText('项目对齐群')
    const deleteRow300 = async (): Promise<void> => {
      const row = document.querySelector('[data-group-row="300"]') as HTMLElement
      fireEvent.click(row.querySelector('[aria-label="更多"]') as HTMLElement)
      fireEvent.click(await screen.findByText('删除群聊'))
    }

    await deleteRow300()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(document.querySelector('[data-group-row="300"]')).toBeNull())
    expect(mockDeleteSession).not.toHaveBeenCalled()
    // 正在看的群被删：落到相邻的群，不停在已删的群上。
    expect(useGroupsView.getState().activeGroupSessionId).toBe(301)
    const toast = useToastStore.getState().items[0]
    expect(toast?.title).toBe('已删除群聊「项目对齐群」')

    act(() => toast?.action?.onClick())
    await waitFor(() => expect(document.querySelector('[data-group-row="300"]')).toBeTruthy())
    expect(useGroupsView.getState().activeGroupSessionId).toBe(300)
    expect(mockDeleteSession).not.toHaveBeenCalled()

    await deleteRow300()
    await waitFor(() => expect(document.querySelector('[data-group-row="300"]')).toBeNull())
    act(() => flushDeferredCommits())
    await waitFor(() => expect(mockDeleteSession).toHaveBeenCalledWith(300))
  })

  test('W9e 删除群聊失败：群放回列表，标题写结果，原因放第二行', async () => {
    mockDeleteSession.mockRejectedValue(new TypeError('Failed to fetch'))
    renderWorkspace()
    await screen.findByText('项目对齐群')
    fireEvent.click(screen.getByLabelText('更多'))
    fireEvent.click(await screen.findByText('删除群聊'))
    await waitFor(() => expect(document.querySelector('[data-group-row="300"]')).toBeNull())
    act(() => flushDeferredCommits())
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)?.title).toBe(i18n.t('groupChat.deleteFailed'))
    )
    const failure = useToastStore.getState().items.at(-1)
    expect(failure?.detail).toBeTruthy()
    expect(failure?.detail).not.toContain('Failed to fetch')
    await waitFor(() => expect(document.querySelector('[data-group-row="300"]')).toBeTruthy())
  })

  test('W9b 改名失败：已打开的群名字回到原名，并说明没改成', async () => {
    let reject!: (err: Error) => void
    mockUpdateTitle.mockImplementation(() => new Promise((_, rej) => (reject = rej)))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(qk.chat.groupOriginSessions(), [groupRow()])
    function Host(): React.ReactElement {
      const { data = [] } = useQuery<ChatSessionListItem[]>({
        queryKey: qk.chat.groupOriginSessions(),
        queryFn: () => Promise.resolve([groupRow()]),
        staleTime: Infinity
      })
      return (
        <GroupChatWorkspace
          items={data}
          status="ready"
          onRetry={vi.fn()}
          invalidate={vi.fn()}
          narrow={false}
        />
      )
    }
    render(<Host />, {
      wrapper: ({ children }) => createElement(QueryClientProvider, { client: qc }, children)
    })
    fireEvent.click(await screen.findByLabelText('更多'))
    fireEvent.click(await screen.findByText('重命名'))
    const input = (await screen.findByLabelText('重命名')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '攻坚群' } })
    fireEvent.blur(input)
    await waitFor(() => expect(screen.getByText('攻坚群')).toBeTruthy())
    await act(async () => reject(new Error('boom')))
    await waitFor(() => expect(screen.getByText('项目对齐群')).toBeTruthy())
    expect(screen.queryByText('攻坚群')).toBeNull()
    expect(useToastStore.getState().items.at(-1)?.title).toBe(i18n.t('groupChat.renameFailed'))
  })

  test('W9c 清单读取失败：说明原因和重新加载，不显示成「还没有群聊」', async () => {
    const onRetry = vi.fn()
    render(
      <GroupChatWorkspace
        items={[]}
        status="error"
        error={new Error('offline')}
        onRetry={onRetry}
        invalidate={vi.fn()}
        narrow={false}
      />,
      { wrapper: makeQcWrapper() }
    )
    expect(screen.getByText(i18n.t('groupChat.listLoadFailed'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('groupChat.emptyList'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(onRetry).toHaveBeenCalled()
  })

  test('W9d 按 / 聚焦搜索框，按群名筛选；没有结果时可以清除', async () => {
    renderWorkspace([groupRow(), groupRow({ id: 301, title: '四人群' })])
    const box = screen.getByPlaceholderText(
      i18n.t('groupChat.searchPlaceholder')
    ) as HTMLInputElement
    fireEvent.keyDown(document.body, { key: '/' })
    expect(document.activeElement).toBe(box)
    fireEvent.change(box, { target: { value: '四人' } })
    await waitFor(() => expect(screen.queryByText('项目对齐群')).toBeNull())
    expect(screen.getByText('四人群')).toBeTruthy()
    fireEvent.change(box, { target: { value: '没有这个' } })
    expect(await screen.findByText(i18n.t('groupChat.noMatch'))).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: i18n.t('sessions.clearSearch') })[1]!)
    expect(screen.getByText('项目对齐群')).toBeTruthy()
  })

  test('W10 零消息群直接出现在列表（不依赖 draftSession）', async () => {
    const { container } = renderWorkspace([groupRow({ message_count: 0, last_message: null })])
    await waitFor(() => expect(container.querySelector('[data-group-row="300"]')).toBeTruthy())
    expect(screen.getByText('项目对齐群')).toBeTruthy()
  })

  test('W10b 行上的相对时间跟着时钟走', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { container } = renderWorkspace([groupRow({ updated_at: Date.now() })])
      const row = container.querySelector('[data-group-row="300"]') as HTMLElement
      expect(row.textContent).toContain(i18n.t('groupChat.timeJustNow'))
      act(() => void vi.advanceTimersByTime(3 * 60_000))
      expect(row.textContent).toContain(i18n.t('groupChat.timeMinutesAgo', { count: 3 }))
    } finally {
      vi.useRealTimers()
    }
  })

  test('W11b 收起详情面：播完收起动画后真正卸载', async () => {
    const { container } = renderWorkspace()
    fireEvent.click(await screen.findByText('项目对齐群'))
    const toggle = await waitFor(
      () => container.querySelector('[data-toggle-details]') as HTMLElement
    )
    fireEvent.click(toggle)
    await waitFor(() => expect(container.querySelector('[data-group-details="300"]')).toBeTruthy())
    fireEvent.click(toggle)
    await waitFor(() => expect(container.querySelectorAll('aside')).toHaveLength(1))
  })

  test('W11 详情面开合按群记忆（切群不串台）', async () => {
    const { container } = renderWorkspace([groupRow(), groupRow({ id: 301, title: '四人群' })])
    fireEvent.click(await screen.findByText('项目对齐群'))
    await waitFor(() => expect(container.querySelector('[data-group-chat="300"]')).toBeTruthy())
    expect(container.querySelector('[data-group-details="300"]')).toBeNull()
    fireEvent.click(container.querySelector('[data-toggle-details]') as HTMLElement)
    await waitFor(() => expect(container.querySelector('[data-group-details="300"]')).toBeTruthy())

    // 切到别的群：那个群的详情面是各自的记忆（默认关）。
    fireEvent.click(screen.getByText('四人群'))
    await waitFor(() => expect(container.querySelector('[data-group-chat="301"]')).toBeTruthy())
    expect(container.querySelector('[data-group-details="301"]')).toBeNull()
    // 切回来仍然开着。
    fireEvent.click(screen.getByText('项目对齐群'))
    await waitFor(() => expect(container.querySelector('[data-group-details="300"]')).toBeTruthy())
  })
})

describe('GroupChatWorkspace — 建群对话框（一次填齐）', () => {
  test('W12 labs on：newSession 后 setGroupConfig({modes, judgeAgentId, topic})', async () => {
    mockGetLabs.mockResolvedValue({ groupAgents: 'on' })
    const created: ChatSession = {
      ...groupRow({ id: 555, title: '攻坚群' })
    } as unknown as ChatSession
    mockNewSession.mockResolvedValue(created)
    renderWorkspace([])
    fireEvent.click(await screen.findByText('新建群聊'))
    // 候选 = 主 Agent + 事项跟进 + 邮件日报 + 调研员 + 跟进官（主 Agent 在最前）。
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(5))
    const boxes = screen.getAllByRole('checkbox')
    fireEvent.click(boxes[3]) // 调研员
    fireEvent.click(boxes[4]) // 跟进官
    // 勾了人之后：占位仍是「新群聊」（W4 靠它），成员名走下方次级提示。
    expect((screen.getByPlaceholderText('新群聊') as HTMLInputElement).value).toBe('')
    expect(screen.getByText(/留空则用：调研员/)).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('一句话说明这个群讨论什么'), {
      target: { value: '对齐本周进度' }
    })
    const a1Track = await screen.findByLabelText('调研员 的响应模式')
    fireEvent.click(
      Array.from(a1Track.querySelectorAll('button')).find(
        (b) => b.textContent === '实时'
      ) as HTMLButtonElement
    )
    fireEvent.click(screen.getByRole('combobox', { name: '主持人（可选）' }))
    fireEvent.click(await screen.findByRole('option', { name: '跟进官' }))
    fireEvent.click(screen.getByText('创建'))

    await waitFor(() => expect(mockNewSession).toHaveBeenCalledTimes(1))
    expect(mockNewSession).toHaveBeenCalledWith({
      anchorType: 'general',
      backendKind: 'ai-sdk',
      groupMembers: ['a1', 'a2'],
      title: '调研员、跟进官'
    })
    await waitFor(() =>
      expect(mockSetGroupConfig).toHaveBeenCalledWith(555, {
        modes: { a1: 'realtime' },
        judgeAgentId: 'a2',
        topic: '对齐本周进度'
      })
    )
  })

  test('W13 第二步失败 → 删掉第一步建出来的会话（不留半建群）', async () => {
    mockGetLabs.mockResolvedValue({ groupAgents: 'on' })
    mockNewSession.mockResolvedValue({ ...groupRow({ id: 556 }) } as unknown as ChatSession)
    mockSetGroupConfig.mockRejectedValue(new Error('boom'))
    renderWorkspace([])
    fireEvent.click(await screen.findByText('新建群聊'))
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(5))
    fireEvent.click(screen.getAllByRole('checkbox')[3])
    fireEvent.change(screen.getByPlaceholderText('一句话说明这个群讨论什么'), {
      target: { value: '有用途就有第二步' }
    })
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(mockDeleteSession).toHaveBeenCalledWith(556))
    // 半建群不进列表（回滚了就当没建过）。
    expect(document.querySelector('[data-group-row="556"]')).toBeNull()
  })

  test('W14 labs off 建群：无响应模式、无主持人，只 newSession', async () => {
    mockNewSession.mockResolvedValue({ ...groupRow({ id: 557 }) } as unknown as ChatSession)
    renderWorkspace([])
    fireEvent.click(await screen.findByText('新建群聊'))
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(5))
    fireEvent.click(screen.getAllByRole('checkbox')[3])
    expect(screen.queryByLabelText('调研员 的响应模式')).toBeNull()
    expect(screen.queryByRole('combobox', { name: '主持人（可选）' })).toBeNull()
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(mockNewSession).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(mockSetGroupConfig).not.toHaveBeenCalled()
  })

  test('W16 主 Agent 进候选：用 assistant identity 的名字 + 保留 id main，也能当主持人', async () => {
    mockGetLabs.mockResolvedValue({ groupAgents: 'on' })
    mockNewSession.mockResolvedValue({ ...groupRow({ id: 558 }) } as unknown as ChatSession)
    const { container } = renderWorkspace([])
    fireEvent.click(await screen.findByText('新建群聊'))
    // 名字来自 assistant identity（既不是保留 id `main`，也不是 chat.title 那个缺省）。
    await waitFor(() => expect(screen.getByText('小欧')).toBeTruthy())
    expect(screen.queryByText('通用 Agent')).toBeNull()
    // 头像探针钉住「这一行确实是保留 id 那条」——名字对但 id 错会让建群 payload 静默写错。
    expect(container.ownerDocument.querySelector('[data-avatar="main"][title="小欧"]')).toBeTruthy()

    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(5)
    fireEvent.click(boxes[0]) // 主 Agent 排在最前
    fireEvent.click(boxes[3]) // 调研员
    // 主持人位对主 Agent 开放。
    fireEvent.click(screen.getByRole('combobox', { name: '主持人（可选）' }))
    fireEvent.click(await screen.findByRole('option', { name: '小欧' }))
    fireEvent.click(screen.getByText('创建'))

    await waitFor(() => expect(mockNewSession).toHaveBeenCalledTimes(1))
    expect(mockNewSession).toHaveBeenCalledWith({
      anchorType: 'general',
      backendKind: 'ai-sdk',
      groupMembers: ['main', 'a1'],
      title: '小欧、调研员'
    })
    await waitFor(() =>
      expect(mockSetGroupConfig).toHaveBeenCalledWith(558, { judgeAgentId: 'main' })
    )
  })

  test('W17 存量行占着保留 id：候选里仍只有一条主 Agent（不出现同 key 两行）', async () => {
    // serve-api 拒收新的、启动时只对存量行告警 —— 所以库里**可能**有一条 id 叫 main 的
    // custom 行。它在 gateway 侧已经解析成主 Agent，再列一遍就是同 key 两行。
    mockGetConfig.mockResolvedValue([...AGENTS, cfg('main', 'custom', { title: '冒名顶替' })])
    const { container } = renderWorkspace([])
    fireEvent.click(await screen.findByText('新建群聊'))
    await waitFor(() => expect(screen.getByText('小欧')).toBeTruthy())
    expect(container.ownerDocument.querySelectorAll('[data-avatar="main"]')).toHaveLength(1)
    expect(screen.queryByText('冒名顶替')).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
  })

  test('W18 事项跟进进候选：保留 id matter_followup + 固定名「事项跟进」，排在主 Agent 之后', async () => {
    mockNewSession.mockResolvedValue({ ...groupRow({ id: 559 }) } as unknown as ChatSession)
    const { container } = renderWorkspace([])
    fireEvent.click(await screen.findByText('新建群聊'))
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(5))
    // 头像探针钉住 id：名字对但 id 错，建群 payload 会静默写错。
    expect(
      container.ownerDocument.querySelector('[data-avatar="matter_followup"][title="事项跟进"]')
    ).toBeTruthy()
    const boxes = screen.getAllByRole('checkbox')
    fireEvent.click(boxes[1]) // 事项跟进
    fireEvent.click(boxes[3]) // 调研员
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(mockNewSession).toHaveBeenCalledTimes(1))
    expect(mockNewSession).toHaveBeenCalledWith({
      anchorType: 'general',
      backendKind: 'ai-sdk',
      groupMembers: ['matter_followup', 'a1'],
      title: '事项跟进、调研员'
    })
  })
})
