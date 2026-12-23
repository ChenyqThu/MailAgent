// @vitest-environment happy-dom
//
// task 08-27 P4a（lane team-shell）— 团队工作台（清单 + 对话、执行、设置三档 + 记录面壳）。
//
// 🔴 design §8.1 点名的恒绿陷阱，用例必须按它说的构造：
//   ① 「换成员恒回第一档」必须**先切到设置再换成员** —— tab 初值就是第一档，
//      只测「点 agent 后是第一档」是恒绿装饰；
//   ② 记录列穿插排序用例必须构造「会话时间落在执行之间」的数据（sessions 恰好在前时
//      去掉排序也看不出差别）——组件级再钉一次渲染顺序（纯函数级在 teamTimeline.test）。
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useContext } from 'react'

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

// 团队页只消费 useNavigate 的返回（去对话 / 去报告按钮），不需要真路由树。
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn()
}))

// 设置档挂的是 agent-config lane 的真组件（CustomAgentSettings 等），它拉动态模型
// 清单 —— 与 CustomAgentTab.test 同款模块 mock。
vi.mock('@shared/hooks/useLlmModels', () => ({
  fetchChatConfigModelsProbe: async () => ({ enabledModels: [], providerRegistryEnabled: false }),
  FALLBACK_MODELS: ['claude-opus-4-8', 'claude-fable-5'],
  useEnabledModels: () => ({
    models: ['claude-opus-4-8', 'claude-fable-5'],
    rawEnabled: ['claude-opus-4-8', 'claude-fable-5']
  }),
  useUpstreamModels: () => ({ models: [], isLoading: false, error: undefined, refresh: vi.fn() }),
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))

const mockGetConfig = vi.fn()
const mockListRuns = vi.fn()
const mockReportList = vi.fn()
const mockProgressRuns = vi.fn()
const mockRunLogSteps = vi.fn()
const mockToolOptions = vi.fn()
const mockCreateAgent = vi.fn()
const mockSetConfig = vi.fn()
const mockRunNow = vi.fn()
const mockConnectorList = vi.fn()
const mockListAllSessions = vi.fn()
const mockListGeneralSessions = vi.fn()
const mockListMessages = vi.fn()
const mockPendingCount = vi.fn()
const mockDeleteAgent = vi.fn()
const mockListSkills = vi.fn()
const mockListEnriched = vi.fn()
const mockAiFields = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => {
  // 同真实实现：每次返回同一个对象。每次都新建会让依赖它的 effect 不停重跑。
  let api: Record<string, unknown> | undefined
  const create = (): Record<string, unknown> => ({
    report: {
      getConfig: mockGetConfig,
      listRuns: mockListRuns,
      list: mockReportList,
      projectProgressRuns: mockProgressRuns,
      runLogSteps: mockRunLogSteps,
      toolOptions: mockToolOptions,
      createAgent: mockCreateAgent,
      setConfig: mockSetConfig,
      runNow: mockRunNow,
      pendingCount: mockPendingCount,
      deleteAgent: mockDeleteAgent
    },
    connector: {
      list: mockConnectorList
    },
    chat: {
      listAllSessions: mockListAllSessions,
      listGeneralSessions: mockListGeneralSessions,
      listMessages: mockListMessages,
      listSkills: mockListSkills
    },
    email: {
      listEnriched: mockListEnriched,
      aiFields: mockAiFields
    }
  })
  return { useMailApi: () => (api ??= create()) }
})

// P4b — 团队对话的运行时叶（AgentConversation 拖满整棵 assistant-ui 树 + gateway 探活）
// 打桩；真接线链（TeamRecordPane → TeamChatHost → agentIdentity）保持真组件。桩渲染
// 身份 data 属性，让「真 composer 在场且是这位成员的身份」可断言（matterChatNewSession
// 同款打桩纪律）。
vi.mock('../../src/shared/components/agents/AgentConversation', () => ({
  AgentConversation: (props: {
    agentIdentity?: {
      agentId: string
      welcome: { title: string; hint: string; titlePre?: string }
    }
    activeItem: { id: number } | null
  }) => (
    <div
      data-live-conversation
      data-auto-focus={String(useContext(ComposerAutoFocusContext))}
      data-conversation-agent={props.agentIdentity?.agentId ?? ''}
      data-conversation-session={props.activeItem?.id ?? 'new'}
      data-conversation-welcome-pre={props.agentIdentity?.welcome.titlePre ?? ''}
      data-conversation-welcome-title={props.agentIdentity?.welcome.title ?? ''}
    />
  )
}))

// env store 的 refresh() 走 makeMailApi()（不是 useMailApi hook，见 env.ts 头注释）—— 团队页
// mount 时的自动刷新断言要打这个桩（AccountsTabNotionOauth.test 同款 mock 位置）。
const mockEnvGet = vi.fn()
vi.mock('@shared/api/factory', () => ({
  makeMailApi: () => ({ env: { get: mockEnvGet, set: vi.fn() } })
}))

import i18n from '@shared/i18n'
import { undoLatestToast, useToastStore } from '@shared/state/toast'
import { useEnvStore } from '@shared/state/env'
import { __resetDeferredCommits, commitDeferredFor } from '@shared/lib/deferredCommit'
import type { ChatSessionListItem, ReportAgentConfig, EnvSnapshot } from '@shared/api/types'
import { TeamWorkspace } from '../../src/shared/components/agents/team/TeamWorkspace'
import { useAgentsNavigation } from '../../src/shared/components/agents/navigation'
import { useCommandContext } from '@shared/state/command-context'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import {
  clearSettingsDraft,
  CREATE_DRAFT_KEY
} from '../../src/shared/components/agents/settings/settingsDraft'
import { ComposerAutoFocusContext } from '../../src/shared/components/agents/composerAutoFocus'
import { AGENT_HIDE_SCOPE } from '../../src/shared/components/agents/hideScope'

await i18n.changeLanguage('zh-CN')

function cfg(id: string, type: string, over: Partial<ReportAgentConfig> = {}): ReportAgentConfig {
  return {
    id,
    type,
    enabled: true,
    title: over.title ?? id,
    schedule: { cadence: 'daily', hours: [9] },
    window_hours: null,
    prompt: '',
    prompt_is_default: true,
    model: 'claude-opus-4-8',
    kos_enrich: false,
    trigger_mode: 'rolling_24h',
    timezone: '',
    body_full_priorities: [],
    mark_read_after_processing: true,
    updated_at: null,
    ...over
  } as ReportAgentConfig
}

const AGENTS = [
  cfg('daily_email_digest', 'report', { title: '邮件日报' }),
  cfg('email_search_agent', 'search', { title: '搜索 Agent' }),
  cfg('email_preprocess_agent', 'preprocess', { title: 'AI 邮件预处理' }),
  cfg('project_progress_sync', 'project_progress', { title: '项目周报同步' }),
  cfg('dms_helper', 'custom', { title: '跟进员' })
]

function makeSession(over: Partial<ChatSessionListItem>): ChatSessionListItem {
  return {
    id: 100,
    email_id: null,
    anchor_type: 'general',
    anchor_id: null,
    backend_kind: 'ai-sdk',
    backend_model: null,
    backend_agent_page_id: null,
    title: null,
    archived: false,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    origin: 'agent',
    agent_id: 'dms_helper',
    first_user_message: null,
    message_count: 1,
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

async function renderWorkspace(): Promise<HTMLElement> {
  const { container } = render(<TeamWorkspace />, { wrapper: makeQcWrapper() })
  await waitFor(() => {
    expect(container.querySelector('[data-team-member="member:agent:dms_helper"]')).toBeTruthy()
  })
  return container
}

/** 记录列的会话源现在是**两条**查询（origin='agent' headless run 会话 + origin='team'
 *  人以 agent 身份开的会话）。mockResolvedValue 会让同一份数据被两条查询各返一次 →
 *  同一个 session 在时间线里出现两遍（React 还会报 duplicate key）。按 origin 分流。 */
function setAgentSessions(list: ChatSessionListItem[], teamList: ChatSessionListItem[] = []): void {
  mockListAllSessions.mockImplementation((opts?: { origin?: string }) =>
    Promise.resolve(opts?.origin === 'agent' ? list : opts?.origin === 'team' ? teamList : [])
  )
}

/** 导入入口也走裸 fetch（POST /report-agents/import），与 /chat/config 同一个桩 —— 必须
 *  按 URL 分流，否则 config 的响应会把导入结果一并冒充掉。 */
let importReply: { ok: boolean; statusText?: string; body: unknown } = {
  ok: true,
  body: { data: {} }
}
/** 导入请求发出的那一刻的钩子（用例用它把新 agent 加进 getConfig 的返回）。 */
let onImportRequest: (() => void) | null = null
function mockChatConfigFlags(
  customAgentsEnabled: boolean,
  flags: Record<string, boolean> = {}
): void {
  global.fetch = vi.fn().mockImplementation((input: unknown) => {
    if (String(input).includes('/report-agents/import')) {
      onImportRequest?.()
      return Promise.resolve({
        ok: importReply.ok,
        statusText: importReply.statusText ?? '',
        json: async () => importReply.body
      })
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({
        data: {
          customAgentsEnabled,
          agentPluginsEnabled: true,
          calendarTriggerEnabled: true,
          ...flags
        }
      })
    })
  }) as unknown as typeof fetch
}

function importBodyOf(call: unknown[]): unknown {
  return JSON.parse(String((call[1] as { body?: unknown }).body))
}

function envSnapshot(values: Record<string, string> = {}): EnvSnapshot {
  return {
    path: '/tmp/.env',
    exists: true,
    values,
    managedKeys: Object.keys(values),
    secretKeys: []
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useAgentsNavigation.getState().clear()
  useEnvStore.setState({ state: { status: 'idle' } })
  mockEnvGet.mockResolvedValue(envSnapshot())
  mockGetConfig.mockResolvedValue(AGENTS)
  mockListRuns.mockResolvedValue({ items: [], total: 0 })
  mockReportList.mockResolvedValue({ items: [], total: 0 })
  mockProgressRuns.mockResolvedValue([])
  mockRunLogSteps.mockResolvedValue([])
  mockToolOptions.mockResolvedValue({ tools: [], defaults: [] })
  mockConnectorList.mockResolvedValue([])
  setAgentSessions([])
  mockListGeneralSessions.mockResolvedValue([])
  mockListMessages.mockResolvedValue([])
  mockPendingCount.mockResolvedValue({ total: 0, byAgent: {} })
  mockDeleteAgent.mockResolvedValue({ deleted: 'x' })
  mockListSkills.mockResolvedValue([])
  mockListEnriched.mockResolvedValue([])
  mockAiFields.mockResolvedValue(null)
  importReply = { ok: true, body: { data: {} } }
  onImportRequest = null
  useToastStore.getState().clear()
  __resetDeferredCommits()
  // 默认关掉「新建 Agent」门控（多数用例不关心它）；create 流的用例单独开。
  mockChatConfigFlags(false)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  __resetShortcutBus()
  clearSettingsDraft('dms_helper')
})

describe('键盘', () => {
  const press = (init: KeyboardEventInit, target: Element = document.activeElement!): void => {
    fireEvent.keyDown(target, init)
  }
  const current = (container: HTMLElement, attr: string): string | null | undefined =>
    container.querySelector(`[${attr}]:has([aria-current])`)?.getAttribute(attr)

  test('J / K 和上下键换成员，焦点跟着走，输入框不抢焦点', async () => {
    const container = await renderWorkspace()
    press({ key: 'j' }, document.body)
    press({ key: 'ArrowDown' })
    expect(current(container, 'data-team-member')).toBe('member:agent:daily_email_digest')
    expect(
      document.activeElement?.closest('[data-team-member]')?.getAttribute('data-team-member')
    ).toBe('member:agent:daily_email_digest')
    const chat = container.querySelector('[data-live-conversation]')!
    expect(chat.getAttribute('data-auto-focus')).toBe('false')
    // 回车就是点这一行：这时输入框可以拿焦点了。
    fireEvent.click(document.activeElement!)
    expect(chat.getAttribute('data-auto-focus')).toBe('true')
    press({ key: 'k' })
    press({ key: 'ArrowUp' })
    press({ key: 'k' })
    expect(current(container, 'data-team-member')).toBe('member:main')
  })

  test('焦点不在清单里时，上下键留给页面滚动，不换成员；J 照常', async () => {
    const container = await renderWorkspace()
    press({ key: 'ArrowDown' }, document.body)
    press({ key: 'ArrowDown' }, container.querySelector('[data-go-chat]')!)
    expect(current(container, 'data-team-member')).toBe('member:main')
    press({ key: 'j' }, container.querySelector('[data-go-chat]')!)
    expect(current(container, 'data-team-member')).not.toBe('member:main')
  })

  test('清单里只有选中的那一行能 Tab 到；折叠起来的分组跳过', async () => {
    const container = await renderWorkspace()
    const stops = container.querySelectorAll('[data-team-member] [tabindex="0"]')
    expect(
      Array.from(stops, (el) => el.closest('[data-team-member]')?.getAttribute('data-team-member'))
    ).toEqual(['member:main'])
    fireEvent.click(screen.getByRole('button', { name: /内置/ }))
    press({ key: 'j' }, document.body)
    expect(current(container, 'data-team-member')).toBe('member:agent:dms_helper')
    fireEvent.click(screen.getByRole('button', { name: /内置/ }))
  })

  test('正在打字、或有弹窗盖着时不换成员', async () => {
    const container = await renderWorkspace()
    const input = document.body.appendChild(document.createElement('input'))
    press({ key: 'j' }, input)
    input.remove()
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('aria-modal', 'true')
    press({ key: 'j' }, document.body)
    dialog.remove()
    expect(current(container, 'data-team-member')).toBe('member:main')
  })

  test('焦点在下拉框上时让位：字母键在那里是选下拉项', async () => {
    const container = await renderWorkspace()
    const select = document.body.appendChild(document.createElement('button'))
    select.setAttribute('role', 'combobox')
    press({ key: 'j' }, select)
    select.remove()
    expect(current(container, 'data-team-member')).toBe('member:main')
  })

  test('用按键选中成员之后，用鼠标切回「对话」档，输入框照常拿焦点', async () => {
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    press({ key: 'k' }, document.body)
    press({ key: 'j' }, document.body)
    expect(current(container, 'data-team-member')).toBe('member:agent:dms_helper')
    fireEvent.click(screen.getByRole('tab', { name: '设置' }))
    fireEvent.click(screen.getByRole('tab', { name: '对话' }))
    expect(
      container.querySelector('[data-live-conversation]')?.getAttribute('data-auto-focus')
    ).toBe('true')
  })

  test('⇧J / ⇧K 换记录；焦点在记录列里时上下键也换记录，不换成员', async () => {
    setAgentSessions(
      [],
      [
        makeSession({ id: 1, title: '较新', updated_at: 1_700_000_002_000, origin: 'team' }),
        makeSession({ id: 2, title: '较旧', updated_at: 1_700_000_001_000, origin: 'team' })
      ]
    )
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    await screen.findByText('较旧')
    press({ key: 'J', shiftKey: true }, document.body)
    expect(current(container, 'data-record-row')).toBe('session:1')
    press({ key: 'ArrowDown' })
    expect(current(container, 'data-record-row')).toBe('session:2')
    // 到底了也不交给成员清单。
    press({ key: 'ArrowDown' })
    expect(current(container, 'data-team-member')).toBe('member:agent:dms_helper')
    press({ key: 'K', shiftKey: true })
    press({ key: 'K', shiftKey: true })
    expect(current(container, 'data-record-row')).toBeUndefined()
    expect(document.activeElement?.closest('[data-record-new]')).toBeTruthy()
    expect(
      container.querySelector('[data-live-conversation]')?.getAttribute('data-auto-focus')
    ).toBe('false')
  })

  test('⌘S 保存：有修改才生效，在输入框里也能用', async () => {
    mockSetConfig.mockResolvedValue({})
    await renderWorkspace()
    act(() => useAgentsNavigation.getState().openConfig('dms_helper'))
    const name = await screen.findByDisplayValue('跟进员')
    const save = { key: 's', metaKey: true, ctrlKey: false }
    press(save, name)
    expect(mockSetConfig).not.toHaveBeenCalled()
    fireEvent.change(name, { target: { value: '跟进员二号' } })
    press(save, name)
    await waitFor(() =>
      expect(mockSetConfig).toHaveBeenCalledWith(
        'dms_helper',
        expect.objectContaining({ title: '跟进员二号' })
      )
    )
  })
})

describe('⌘K 命令', () => {
  const commands = (): string[] =>
    useCommandContext.getState().registrations.flatMap((r) => r.commands.map((c) => c.label))
  const run = (label: string): void => {
    const all = useCommandContext.getState().registrations.flatMap((r) => r.commands)
    act(() => void all.find((c) => c.label === label)!.run())
  }

  test('跟着选中的成员走：切档、停用；「不定时」的没有「立即运行」', async () => {
    mockSetConfig.mockResolvedValue({})
    const container = await renderWorkspace()
    expect(commands()).toEqual([])
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    expect(commands()).toEqual([
      '停用',
      '切到「执行」',
      '切到「设置」',
      '添加触发条件',
      '导出配置',
      '删除这个 Agent'
    ])
    // 内置成员没有删除 / 导出 / 添加触发条件。
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:daily_email_digest"]')!
    )
    expect(commands()).not.toContain('删除这个 Agent')
    expect(commands()).not.toContain('导出配置')
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    run('切到「设置」')
    expect(container.querySelector('[data-team-settings]')).toBeTruthy()
    expect(commands()).toContain('切到「对话」')
    run('停用')
    await waitFor(() =>
      expect(mockSetConfig).toHaveBeenCalledWith('dms_helper', { enabled: false })
    )
  })

  test('删除这个 Agent：可撤销，撤销前后端没收到删除', async () => {
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    run('删除这个 Agent')
    await waitFor(() =>
      expect(container.querySelector('[data-team-member="member:agent:dms_helper"]')).toBeNull()
    )
    expect(useToastStore.getState().items.map((item) => item.title)).toContain('已删除「跟进员」')
    act(() => void undoLatestToast())
    await waitFor(() =>
      expect(container.querySelector('[data-team-member="member:agent:dms_helper"]')).toBeTruthy()
    )
    expect(mockDeleteAgent).not.toHaveBeenCalled()
  })

  test('添加触发条件：切到设置档，触发区多了一条新的并聚焦到第一栏', async () => {
    mockGetConfig.mockResolvedValue([
      ...AGENTS.filter((a) => a.id !== 'dms_helper'),
      cfg('dms_helper', 'custom', {
        title: '跟进员',
        trigger: {
          v: 2,
          triggers: [{ kind: 'email_filter', enabled: true, sender_pattern: 'a@b' }]
        }
      } as Partial<ReportAgentConfig>)
    ])
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    run('添加触发条件')
    await waitFor(() => expect(container.querySelector('[data-team-settings]')).toBeTruthy())
    await waitFor(() => expect(container.querySelectorAll('[data-trigger-row]')).toHaveLength(2))
    expect(screen.getByText('新条件（保存后生效）')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('发件人')))
  })

  test('有没保存的修改时不运行，只说明先保存', async () => {
    mockGetConfig.mockResolvedValue([
      cfg('dms_helper', 'custom', {
        title: '跟进员',
        trigger: { v: 1, kind: 'email_filter', sender: 'a@b.c' } as never
      })
    ])
    await renderWorkspace()
    act(() => useAgentsNavigation.getState().openConfig('dms_helper'))
    fireEvent.change(await screen.findByDisplayValue('跟进员'), { target: { value: '改名' } })
    run('立即运行')
    expect(useToastStore.getState().items.map((item) => item.title)).toEqual([
      i18n.t('agents.custom.runNeedsSave')
    ])
    expect(mockRunNow).not.toHaveBeenCalled()
  })

  test('「新建 Agent」请求：打开新建表单，请求用过即清', async () => {
    const container = await renderWorkspace()
    act(() => useAgentsNavigation.getState().openCreate())
    expect(container.querySelector('[data-team-create]')).toBeTruthy()
    expect(useAgentsNavigation.getState().createRequested).toBe(false)
  })

  test('带预填的新建请求：表单里是预填的名称，请求清掉后仍保留', async () => {
    const container = await renderWorkspace()
    act(() =>
      useAgentsNavigation.getState().openCreate({
        key: 'thread:T-9',
        title: '跟进 Agent: 合同',
        trigger: { kind: 'email_filter', enabled: true, thread_ids: ['T-9'] }
      })
    )
    expect(container.querySelector('[data-team-create]')).toBeTruthy()
    expect(useAgentsNavigation.getState().createPrefill).toBeNull()
    expect(await screen.findByDisplayValue('跟进 Agent: 合同')).toBeTruthy()
    clearSettingsDraft(`${CREATE_DRAFT_KEY}thread:T-9`)
  })

  test('这条线程已经有 Agent 在跟进：打开那一个的设置，不再新建第二个', async () => {
    mockGetConfig.mockResolvedValue([
      ...AGENTS.filter((a) => a.id !== 'dms_helper'),
      cfg('dms_helper', 'custom', {
        title: '跟进员',
        trigger: {
          v: 2,
          triggers: [{ kind: 'email_filter', enabled: true, thread_ids: ['T-9'] }]
        }
      } as Partial<ReportAgentConfig>)
    ])
    // 请求在配置读到之前就到了：等读到再判。
    act(() =>
      useAgentsNavigation.getState().openCreate({
        key: 'thread:T-9',
        title: '跟进 Agent: 合同',
        trigger: { kind: 'email_filter', enabled: true, thread_ids: ['T-9'] }
      })
    )
    const container = await renderWorkspace()
    await waitFor(() =>
      expect(
        container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
      ).toBeTruthy()
    )
    expect(container.querySelector('[data-team-create]')).toBeNull()
    expect(container.querySelector('[data-team-settings]')).toBeTruthy()
    expect(useToastStore.getState().items.map((item) => item.title)).toContain(
      '这条线程已经有「跟进员」在跟进，已为你打开它'
    )
    expect(useAgentsNavigation.getState().createRequested).toBe(false)
  })
})

describe('每位成员上次选中的记录', () => {
  test('换走再换回来仍在原处；记录没了就回到默认那条', async () => {
    const rows = [
      makeSession({ id: 1, title: '较新', updated_at: 1_700_000_002_000, origin: 'team' }),
      makeSession({ id: 2, title: '较旧', updated_at: 1_700_000_001_000, origin: 'team' })
    ]
    setAgentSessions([], rows)
    const container = await renderWorkspace()
    const open = (key: string): void =>
      void fireEvent.click(container.querySelector(`[data-team-member="${key}"]`)!)
    const selected = (): string | null | undefined =>
      container
        .querySelector('[data-record-row]:has([aria-current])')
        ?.getAttribute('data-record-row')
    open('member:agent:dms_helper')
    fireEvent.click(await screen.findByText('较旧'))
    open('member:main')
    open('member:agent:dms_helper')
    await waitFor(() => expect(selected()).toBe('session:2'))

    open('member:main')
    setAgentSessions([], [rows[0]])
    // 列表 10 秒内算新的，过了才重读。
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11_000 })
    open('member:agent:dms_helper')
    await waitFor(() => expect(screen.queryByText('较旧')).toBeNull())
    expect(selected()).toBeUndefined()
    expect(container.querySelector('[data-live-conversation]')).toBeTruthy()
  })
})

describe('清单与分组', () => {
  test('内置/自定义两组；主 Agent 在最前', async () => {
    const container = await renderWorkspace()
    const keys = Array.from(container.querySelectorAll('[data-team-member]')).map((el) =>
      el.getAttribute('data-team-member')
    )
    expect(keys).toEqual([
      'member:main',
      // 09-02 misc05 — 第二个合成成员（事项跟进）：不是 report_agent 行，恒在主 Agent 之后。
      'member:matter_followup',
      'member:agent:daily_email_digest',
      'member:agent:email_search_agent',
      'member:agent:email_preprocess_agent',
      'member:agent:project_progress_sync',
      'member:agent:dms_helper'
    ])
    expect(screen.getByText('内置')).toBeTruthy()
    expect(screen.getByText('自定义')).toBeTruthy()
  })
})

// 09-02 misc05 —「事项跟进」：合成成员（无 report_agent 行），会话按 anchor 归属。
describe('事项跟进成员', () => {
  /** 桩即服务端语义：`anchorType` 由 serve-api 过滤。读侧漏传这个参数 → 这里回全量，
   *  下面「别人的历史不串进来」当场红。 */
  function setInteractiveSessions(list: ChatSessionListItem[]): void {
    mockListAllSessions.mockImplementation((opts?: { origin?: string; anchorType?: string }) => {
      if (opts?.origin !== 'interactive') return Promise.resolve([])
      return Promise.resolve(
        opts.anchorType ? list.filter((row) => row.anchor_type === opts.anchorType) : list
      )
    })
  }

  test('记录列只列 anchor_type=matter 的会话，别人的历史不串进来', async () => {
    setInteractiveSessions([
      makeSession({
        id: 501,
        origin: 'interactive',
        agent_id: null,
        anchor_type: 'matter',
        anchor_id: 7,
        title: '续签合同',
        updated_at: 1_700_000_005_000
      }),
      // 同一份全量里的普通对话 —— 归主对话历史，不该出现在这条 lane。
      makeSession({
        id: 502,
        origin: 'interactive',
        agent_id: null,
        anchor_type: 'general',
        title: '随便聊聊',
        updated_at: 1_700_000_009_000
      })
    ])
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:matter_followup"]')!)
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="session:501"]')).toBeTruthy()
    )
    expect(container.querySelector('[data-record-row="session:502"]')).toBeNull()
    // 过滤在服务端：请求必须带 anchorType（拉全量再前端筛会被那 300 条上限挤掉）。
    expect(mockListAllSessions).toHaveBeenCalledWith({
      origin: 'interactive',
      anchorType: 'matter'
    })
    expect(container.querySelector('[data-record-row="session:501"]')?.textContent).toContain(
      '续签合同'
    )
    // 不接对话：没有「新对话」入口，也不挂真 composer（对话在那件事里开）。
    expect(container.querySelector('[data-record-new]')).toBeNull()
    expect(container.querySelector('[data-live-conversation]')).toBeNull()
    expect(container.querySelector('[data-no-chat-reason]')).toBeTruthy()
    // 第一档不叫「执行」：这位成员一条执行台账都没有（跟进 run 的归宿是那件事的页面）。
    expect(screen.getByRole('tab', { name: '事项对话' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: '执行' })).toBeNull()
  })

  test('清单行不渲染启停徽标 —— 跑不跑由每件事的跟进规则决定', async () => {
    setInteractiveSessions([])
    const container = await renderWorkspace()
    const row = container.querySelector('[data-team-member="member:matter_followup"]')!
    expect(row.textContent).toContain('按事项规则')
    // 🔴 它没有全局启停位：渲染成「已停用」/「已启用」都是撒谎。
    expect(row.textContent).not.toContain('已停用')
    expect(row.textContent).not.toContain('已启用')
  })

  test('设置档 = 全局跟进默认直接铺开（指令 / 模型 / 能力三区，不再是弹窗入口）', async () => {
    mockChatConfigFlags(true)
    setInteractiveSessions([])
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:matter_followup"]')!)
    fireEvent.click(screen.getByRole('tab', { name: '设置' }))
    expect(container.querySelector('[data-matter-followup-settings]')).toBeTruthy()
    expect(screen.queryByText('打开全局跟进配置')).toBeNull()
    for (const label of ['指令', '模型', '能碰什么', '它自己的设置']) {
      expect(container.querySelector(`section[aria-label="${label}"]`), label).toBeTruthy()
    }
    // 任务契约编辑框就在指令区里；模型区是嵌入形态（分区卡已有标题，面板自己的标题不再重复）。
    const instructions = container.querySelector('section[aria-label="指令"]')!
    await waitFor(() => expect(instructions.querySelector('#matter-global-prompt')).toBeTruthy())
    expect(screen.queryByText('工具面：只读全库 + 一个提案通道')).toBeNull()
  })
})

describe('视图档', () => {
  test('🔴 换成员恒回第一档（先切到设置再换成员，才测得到 reset）', async () => {
    const container = await renderWorkspace()
    // 进跟进员：默认第一档（对话）→ 新会话落点（P4b：真 composer 宿主）。
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    await waitFor(() => expect(container.querySelector('[data-team-chat-host]')).toBeTruthy())
    // 切到设置档。
    fireEvent.click(screen.getByRole('tab', { name: '设置' }))
    expect(container.querySelector('[data-team-settings]')).toBeTruthy()
    expect(container.querySelector('[data-team-record-pane]')).toBeNull()
    // 换成员（邮件日报，同样有这几档）→ 必须回第一档，而不是停在设置。
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:daily_email_digest"]')!
    )
    await waitFor(() => expect(container.querySelector('[data-team-record-pane]')).toBeTruthy())
    expect(container.querySelector('[data-team-settings]')).toBeNull()
  })

  test('主 Agent：只有设置档 + 「去对话」按钮，无视图档切换', async () => {
    const container = await renderWorkspace()
    // 先停在别人的第一档（record），再切主 Agent —— 不能白屏。
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    fireEvent.click(container.querySelector('[data-team-member="member:main"]')!)
    await waitFor(() => expect(container.querySelector('[data-team-settings]')).toBeTruthy())
    expect(container.querySelector('[data-go-chat]')).toBeTruthy()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(container.querySelector('[data-team-record-pane]')).toBeNull()
  })

  test('搜索 Agent：只有设置档 + ⌘K 说明（主 session 拍板偏离 design §8.0）', async () => {
    const container = await renderWorkspace()
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:email_search_agent"]')!
    )
    await waitFor(() => expect(container.querySelector('[data-team-settings]')).toBeTruthy())
    expect(container.querySelector('[data-no-chat-reason]')?.textContent).toContain('⌘K')
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
  })
})

describe('记录面壳', () => {
  test('窗口窄到记录列被强制收起：留把手，点开后记录列浮在详情上，选一条就收回', async () => {
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
    try {
      mockListRuns.mockResolvedValue({
        items: [
          {
            jobId: 1,
            agentId: 'dms_helper',
            state: 'completed',
            createdAt: 1_700_000_001_000,
            summary: '第一次执行',
            triggerKind: 'schedule'
          }
        ],
        total: 1
      })
      const container = await renderWorkspace()
      fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
      fireEvent.click(screen.getByRole('tab', { name: '执行' }))
      const handle = await waitFor(() => {
        const node = container.querySelector<HTMLElement>('[data-record-col-handle]')
        expect(node).toBeTruthy()
        return node!
      })
      expect(container.querySelector('[data-record-col]')).toBeNull()
      expect(handle.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(handle)
      expect(container.querySelector('[data-record-col="overlay"]')).toBeTruthy()
      const row = await waitFor(() => {
        const node = container.querySelector<HTMLElement>('[data-record-row="run:1"]')
        expect(node).toBeTruthy()
        return node!
      })
      fireEvent.click(row)
      expect(container.querySelector('[data-record-col]')).toBeNull()
      expect(container.querySelector('[data-team-run-stats="1"]')).toBeTruthy()
      // Esc 也收回。
      fireEvent.click(handle)
      fireEvent.keyDown(container.querySelector('[data-record-col="overlay"]')!, { key: 'Escape' })
      expect(container.querySelector('[data-record-col]')).toBeNull()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
  })

  test('浮层打开后焦点进到记录列，直接按 Esc 就能收回，焦点回到把手', async () => {
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
    try {
      const container = await renderWorkspace()
      fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
      const handle = await waitFor(() => {
        const node = container.querySelector<HTMLElement>('[data-record-col-handle]')
        expect(node).toBeTruthy()
        return node!
      })
      handle.focus()
      fireEvent.click(handle)
      const overlay = container.querySelector('[data-record-col="overlay"]')!
      await waitFor(() => expect(overlay.contains(document.activeElement)).toBe(true))
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(container.querySelector('[data-record-col]')).toBeNull()
      expect(document.activeElement).toBe(handle)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
  })

  test('浮层里按列头的收起按钮：列收回，焦点回到把手而不是掉到页面上', async () => {
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
    try {
      const container = await renderWorkspace()
      fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
      const handle = await waitFor(() => {
        const node = container.querySelector<HTMLElement>('[data-record-col-handle]')
        expect(node).toBeTruthy()
        return node!
      })
      handle.focus()
      fireEvent.click(handle)
      const overlay = container.querySelector<HTMLElement>('[data-record-col="overlay"]')!
      const collapse = within(overlay).getByRole('button', { name: '收起记录列' })
      collapse.focus()
      fireEvent.click(collapse)
      expect(container.querySelector('[data-record-col]')).toBeNull()
      expect(document.activeElement).toBe(handle)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
  })

  test('被跳过的执行：记录行写明「已跳过」，详情说明是到了每日运行上限', async () => {
    mockListRuns.mockResolvedValue({
      items: [
        {
          jobId: 1,
          agentId: 'dms_helper',
          state: 'skipped',
          createdAt: 1_700_000_001_000,
          triggerKind: 'schedule'
        }
      ],
      total: 1
    })
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    fireEvent.click(screen.getByRole('tab', { name: '执行' }))
    const row = await waitFor(() => {
      const node = container.querySelector('[data-record-row="run:1"]')
      expect(node?.textContent).toContain('已跳过')
      return node!
    })
    fireEvent.click(row)
    expect(container.querySelector('[data-team-run-stats="1"]')?.textContent).toContain(
      '已达到每日运行上限'
    )
  })

  test('🔴 执行档按时间倒序穿插（会话落在两次执行之间）+ 自动标记；对话档默认落新对话', async () => {
    mockListRuns.mockResolvedValue({
      items: [
        {
          jobId: 1,
          agentId: 'dms_helper',
          state: 'completed',
          createdAt: 1_700_000_001_000,
          summary: '第一次执行',
          triggerKind: 'schedule'
        },
        {
          jobId: 3,
          agentId: 'dms_helper',
          state: 'failed',
          createdAt: 1_700_000_003_000,
          summary: '第三次执行',
          triggerKind: 'schedule'
        }
      ],
      total: 2
    })
    setAgentSessions([makeSession({ id: 100, updated_at: 1_700_000_002_000, title: '中间的会话' })])
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    // 能对话的先落「对话」：顶部有「新对话」，默认落新会话 —— P4b 起是**真 composer**（TeamChatHost 挂
    // AgentConversation，身份 = 这位成员），禁用占位条已随写侧接通退役。
    expect(container.querySelector('[data-record-new]')).toBeTruthy()
    expect(container.querySelector('[data-team-chat-host="member:agent:dms_helper"]')).toBeTruthy()
    expect(
      container.querySelector('[data-live-conversation]')?.getAttribute('data-conversation-agent')
    ).toBe('dms_helper')
    expect(container.querySelector('[data-pending-composer]')).toBeNull()
    // 09-01 dogfood：欢迎句拆成 newSessionTitlePre + newSessionTitleRest 两个 key，改名全程
    // 无闸——key 打错会渲染裸 key 串且全绿。锁：桩透出的两段 = i18n 解析值，且不是裸 key。
    const live = container.querySelector('[data-live-conversation]')!
    const welcomePre = live.getAttribute('data-conversation-welcome-pre')
    expect(welcomePre).toBe(i18n.t('team.record.newSessionTitlePre'))
    expect(welcomePre).not.toMatch(/^team\.record\./)
    expect(live.getAttribute('data-conversation-welcome-title')).toBe(
      i18n.t('team.record.newSessionTitleRest', { name: '跟进员' })
    )
    fireEvent.click(screen.getByRole('tab', { name: '执行' }))
    await waitFor(() =>
      expect(container.querySelectorAll('[data-record-row]').length).toBeGreaterThanOrEqual(3)
    )
    const rowKeys = Array.from(container.querySelectorAll('[data-record-row]')).map((el) =>
      el.getAttribute('data-record-row')
    )
    expect(rowKeys).toEqual(['run:3', 'session:100', 'run:1'])
    // 自动：schedule run 与 origin=agent 会话都标。
    expect(container.querySelector('[data-record-row="run:3"] [data-auto-badge]')).toBeTruthy()
  })

  test('P4b — 记录列点中 origin=team 会话 → 续聊（真 composer）；origin=agent 保持只读', async () => {
    setAgentSessions(
      [makeSession({ id: 300, updated_at: 1_700_000_001_000, title: 'headless 记录' })],
      [
        makeSession({
          id: 301,
          updated_at: 1_700_000_002_000,
          title: '上次以它身份的对话',
          origin: 'team'
        })
      ]
    )
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="session:301"]')).toBeTruthy()
    )
    // team 会话 → TeamChatHost（真 composer），activeItem 是该行。
    fireEvent.click(container.querySelector('[data-record-row="session:301"]')!)
    await waitFor(() =>
      expect(
        container
          .querySelector('[data-live-conversation]')
          ?.getAttribute('data-conversation-session')
      ).toBe('301')
    )
    // agent 会话（headless 降级形态行）归「执行」→ 只读详情，无 composer（P4 红线镜像）。
    expect(container.querySelector('[data-record-row="session:300"]')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '执行' }))
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="session:300"]')).toBeTruthy()
    )
    expect(container.querySelector('[data-record-row="session:301"]')).toBeNull()
    fireEvent.click(container.querySelector('[data-record-row="session:300"]')!)
    await waitFor(() =>
      expect(container.querySelector('[data-team-session-detail="300"]')).toBeTruthy()
    )
    // 🔴 会话详情根必须 min-w-0（与 TeamRunTranscript 根同一修点：作为记录面 row 的 flex
    // item，缺了它 header 超长单行标题把面板撑出窗口）。happy-dom 量不出布局，锁 class。
    expect(
      container.querySelector('[data-team-session-detail="300"]')?.classList.contains('min-w-0')
    ).toBe(true)
    expect(container.querySelector('[data-live-conversation]')).toBeNull()
  })

  test('不能对话（项目周报）：无「新建」，默认落最新一条执行 + 顶部写明为什么不接', async () => {
    mockProgressRuns.mockResolvedValue([
      { internalId: 8, subject: '旧一封', status: 'completed', startedAt: 1_700_000_000 },
      { internalId: 9, subject: '新一封', status: 'failed', startedAt: 1_700_000_100 }
    ])
    const container = await renderWorkspace()
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:project_progress_sync"]')!
    )
    await waitFor(() => expect(container.querySelector('[data-team-progress-detail]')).toBeTruthy())
    expect(container.querySelector('[data-record-new]')).toBeNull()
    // 默认选中最新（startedAt 大的 internalId=9）。
    expect(
      container
        .querySelector('[data-team-progress-detail]')
        ?.getAttribute('data-team-progress-detail')
    ).toBe('9')
    expect(container.querySelector('[data-no-chat-reason]')?.textContent).toContain('不走 AI')
  })

  test('预处理：per-邮件清单 + 顶部说明（跟着收信逐封跑）', async () => {
    mockListEnriched.mockResolvedValue([
      {
        internal_id: 101,
        subject: '被分类的邮件',
        sender: 'a@x.test',
        date_received: '2026-08-30T10:00:00+08:00',
        mailbox: '收件箱',
        is_read: true,
        is_flagged: false,
        lang: 'zh',
        ai_priority: 'important',
        ai_action: '回复',
        ai_category: '💼 产品管理',
        attach_count: 0,
        is_important: false,
        processing_status: null,
        snippet: null
      },
      {
        internal_id: 102,
        subject: '没跑过 LLM 的邮件',
        sender: 'b@x.test',
        date_received: '2026-08-30T11:00:00+08:00',
        mailbox: '收件箱',
        is_read: true,
        is_flagged: false,
        lang: 'unknown',
        ai_priority: null,
        ai_action: null,
        ai_category: null,
        attach_count: 0,
        is_important: false,
        processing_status: null,
        snippet: null
      }
    ])
    const container = await renderWorkspace()
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:email_preprocess_agent"]')!
    )
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="email:101"]')).toBeTruthy()
    )
    // 未分类的邮件不进执行面。
    expect(container.querySelector('[data-record-row="email:102"]')).toBeNull()
    expect(container.querySelector('[data-no-chat-reason]')?.textContent).toContain('流水线')
    expect(container.querySelector('[data-team-preprocess-detail]')).toBeTruthy()
  })

  // 08-31 — r10 §0 抓到的缺陷：失败的预处理在读侧分不出来（没有 labels ⇒ 被列表面的
  // labels 判据整批滤掉），团队页里根本看不见。
  test('🔴 预处理失败行可见且标失败态（判据是 llm_status，不是 labels 派生字段）', async () => {
    mockListEnriched.mockResolvedValue([
      {
        internal_id: 103,
        subject: '分类失败的邮件',
        sender: 'c@x.test',
        date_received: '2026-08-30T12:00:00+08:00',
        mailbox: '收件箱',
        is_read: true,
        is_flagged: false,
        lang: 'unknown',
        // 失败行没有任何 labels 派生字段 —— 这正是它此前被滤掉的原因。
        ai_priority: null,
        ai_action: null,
        ai_category: null,
        attach_count: 0,
        is_important: false,
        processing_status: null,
        snippet: null,
        llm_status: 'failed'
      }
    ])
    mockAiFields.mockResolvedValue({
      internal_id: 103,
      processing_status: null,
      mailbox: '收件箱',
      is_read: true,
      is_flagged: false,
      ai_priority: null,
      ai_action: null,
      ai_review_status: 'pending',
      sentiment: null,
      ai_model: 'claude-fable-5',
      labels_raw: null,
      llm_status: 'failed',
      latency_ms: 4200,
      input_tokens: 1200,
      output_tokens: 0,
      retry_count: 3,
      last_error: 'upstream 529 overloaded'
    })
    const container = await renderWorkspace()
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:email_preprocess_agent"]')!
    )
    const row = await waitFor(() => {
      const el = container.querySelector('[data-record-row="email:103"]')
      expect(el).toBeTruthy()
      return el!
    })
    // 失败上色，成功行不写状态。
    expect(row.querySelector('[data-record-status]')?.className).toContain('text-fail')
    expect(row.querySelector('[data-record-status]')?.textContent).toBe('这一封没跑通')
    // 详情给出错误原文 + 耗时 + 重试次数，并写清为什么这么处置。
    await waitFor(() => expect(screen.getByText('upstream 529 overloaded')).toBeTruthy())
    expect(screen.getByText('4.2秒')).toBeTruthy()
    expect(screen.getAllByText('这一封没跑通').length).toBeGreaterThan(0)
  })

  // 08-31 — 报告 / 画像 / 项目周报的过程台账（agent_run_log）与 async_jobs run、会话
  // 同一条时间线穿插，不另开一栏。
  test('🔴 run_log 行穿插进记录列，点开走步骤合成的 transcript', async () => {
    mockListRuns.mockResolvedValue({
      items: [
        {
          jobId: 1,
          agentId: 'dms_helper',
          state: 'completed',
          createdAt: 1_700_000_001_000,
          summary: '老台账的执行',
          triggerKind: 'schedule'
        },
        {
          kind: 'run_log',
          runLogId: 5,
          jobId: 5,
          agentId: 'dms_helper',
          state: 'completed',
          createdAt: new Date(1_700_000_003_000).toISOString(),
          summary: '新台账的执行',
          triggerKind: 'schedule',
          triggerDetail: '按日排程'
        }
      ],
      total: 2
    })
    setAgentSessions([makeSession({ id: 100, updated_at: 1_700_000_002_000, title: '中间的会话' })])
    mockRunLogSteps.mockResolvedValue([
      { seq: 0, kind: 'trig', detail: '按日排程', payload: null, ok: null, ms: null },
      { seq: 1, kind: 'out', detail: '这是步骤合成的输出', payload: null, ok: null, ms: null }
    ])
    const container = await renderWorkspace()
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    fireEvent.click(screen.getByRole('tab', { name: '执行' }))
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="runlog:5"]')).toBeTruthy()
    )
    const rowKeys = Array.from(container.querySelectorAll('[data-record-row]')).map((el) =>
      el.getAttribute('data-record-row')
    )
    // 时间倒序穿插：run_log(t3) > 会话(t2) > 老 run(t1)，不按来源分块。
    expect(rowKeys).toEqual(['runlog:5', 'session:100', 'run:1'])
    fireEvent.click(container.querySelector('[data-record-row="runlog:5"]')!)
    await waitFor(() => expect(screen.getByText('这是步骤合成的输出')).toBeTruthy())
    expect(mockRunLogSteps).toHaveBeenCalledWith(5)
  })
})

/** 打开标题栏的「＋」菜单，返回里面的各项。 */
async function openCreateMenu(container: HTMLElement): Promise<HTMLElement[]> {
  const trigger = await waitFor(() => {
    const el = container.querySelector('[data-team-create-menu][aria-haspopup]')
    expect(el).toBeTruthy()
    return el!
  })
  fireEvent.click(trigger)
  return screen.getAllByRole('menuitem')
}

async function openCreate(container: HTMLElement): Promise<void> {
  fireEvent.click((await openCreateMenu(container))[0])
}

describe('新建 Agent（design §8.4：新建走设置，只有设置档）', () => {
  test('flag 开 → 标题栏「＋」里的「新建 Agent」 → CustomAgentCreateView；点成员即退出新建态', async () => {
    mockChatConfigFlags(true)
    const container = await renderWorkspace()
    await openCreate(container)
    await waitFor(() => expect(container.querySelector('[data-team-create]')).toBeTruthy())
    // 新建态只有设置表单：无成员详情、无视图档。
    expect(container.querySelector('[data-team-member-detail]')).toBeNull()
    // 点任意成员 → 退出新建态回成员详情。
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    await waitFor(() =>
      expect(
        container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
      ).toBeTruthy()
    )
    expect(container.querySelector('[data-team-create]')).toBeNull()
  })

  test('窄窗单栏：新建页头有返回，点了回到成员清单', async () => {
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 })
    try {
      mockChatConfigFlags(true)
      const container = await renderWorkspace()
      await openCreate(container)
      await waitFor(() => expect(container.querySelector('[data-team-create]')).toBeTruthy())
      expect(container.querySelector('[data-team-member]')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: i18n.t('agents.reports.backToList') }))
      await waitFor(() => expect(container.querySelector('[data-team-member]')).toBeTruthy())
      expect(container.querySelector('[data-team-create]')).toBeNull()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
  })

  test('导入和模板没开 → 点「＋」直接新建，不再过一层菜单', async () => {
    mockChatConfigFlags(true, { agentPluginsEnabled: false })
    const container = await renderWorkspace()
    const trigger = await waitFor(() => {
      const el = container.querySelector('[data-team-create-menu]')
      expect(el).toBeTruthy()
      return el!
    })
    await waitFor(() => expect(trigger.getAttribute('aria-haspopup')).toBeNull())
    fireEvent.click(trigger)
    expect(container.querySelector('[data-team-create]')).toBeTruthy()
  })

  test('flag 关 → 没有「＋」', async () => {
    const container = await renderWorkspace()
    expect(container.querySelector('[data-team-create-menu]')).toBeNull()
  })
})

// 08-31 — P4a 丢掉的 Agent Plugin 入口（导入 / 用模板创建）恢复到清单列。链路是
// POST /report-agents/import，不是技能包那条 zip 链。
describe('导入 Agent / 用模板创建', () => {
  const IMPORTED = cfg('meeting_prep_agent', 'custom', { title: '会前准备' })

  /** 导入成功后清单里才有这行 —— 让 getConfig 在导入请求发出后多返一行（invalidate 会重取）。 */
  function serveImportedAgentAfterCall(): void {
    let served = [...AGENTS]
    mockGetConfig.mockImplementation(async () => served)
    importReply = { ok: true, body: { data: { agent: IMPORTED } } }
    onImportRequest = () => {
      served = [...AGENTS, IMPORTED]
    }
  }

  const importCalls = (): unknown[][] =>
    (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) =>
      String(c[0]).includes('/report-agents/import')
    )

  /** 「＋」菜单里除「新建 Agent」以外的项：导入在最前，后面是四个模板。 */
  const openMenu = async (container: HTMLElement): Promise<HTMLElement[]> =>
    (await openCreateMenu(container)).slice(1)

  test('flag 开 → 一个菜单收着「导入」和四个模板，每项带一句说明；flag 关 → 不在', async () => {
    mockChatConfigFlags(true)
    const container = await renderWorkspace()
    const items = await openMenu(container)
    expect(items.map((item) => item.querySelector('[data-popmenu-label]')?.textContent)).toEqual([
      '导入 Agent',
      '会前准备',
      '邮件摘要',
      '跟进追踪',
      '会议速记'
    ])
    expect(items[1].textContent).toContain('会议前汇总背景、相关邮件和待办')

    cleanup()
    mockChatConfigFlags(true, { agentPluginsEnabled: false })
    const off = await renderWorkspace()
    await waitFor(() =>
      expect(off.querySelector('[data-team-create-menu]:not([aria-haspopup])')).toBeTruthy()
    )
  })

  test('「邮件搜索」被删掉 → 菜单里能加回来，加回后选中它；还在时不出现这一项', async () => {
    mockChatConfigFlags(true, { agentPluginsEnabled: false })
    let served = AGENTS.filter((a) => a.type !== 'search')
    mockGetConfig.mockImplementation(async () => served)
    mockCreateAgent.mockImplementation(async () => {
      served = [...AGENTS]
      return AGENTS.find((a) => a.type === 'search')
    })
    const container = await renderWorkspace()
    const items = await openCreateMenu(container)
    expect(items.map((item) => item.querySelector('[data-popmenu-label]')?.textContent)).toEqual([
      '新建 Agent',
      '加回「邮件搜索」'
    ])
    fireEvent.click(items[1])
    await waitFor(() =>
      expect(
        container.querySelector('[data-team-member-detail="member:agent:email_search_agent"]')
      ).toBeTruthy()
    )
    expect(mockCreateAgent).toHaveBeenCalledWith({
      id: 'email_search_agent',
      type: 'search',
      title: '邮件搜索',
      enabled: true
    })
    // 已经有了，「＋」又回到直接新建。
    await waitFor(() =>
      expect(
        container.querySelector('[data-team-create-menu]')?.getAttribute('aria-haspopup')
      ).toBeNull()
    )
  })

  test('日历同步没开 → 只有靠日历触发的「会前准备」不可用，并写明原因', async () => {
    mockChatConfigFlags(true, { calendarTriggerEnabled: false })
    const container = await renderWorkspace()
    const items = await openMenu(container)
    await waitFor(() => expect(items[1].textContent).toContain('需启用日历同步'))
    const disabled = (el: HTMLElement): boolean =>
      el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled
    expect(items.map(disabled)).toEqual([false, true, false, false, false])
    fireEvent.click(items[1])
    expect(importCalls()).toHaveLength(0)
  })

  test('用模板创建 → POST {template:meeting_prep} → 选中新成员并落设置档，提示说明还没启用', async () => {
    mockChatConfigFlags(true)
    serveImportedAgentAfterCall()
    const container = await renderWorkspace()
    fireEvent.click((await openMenu(container))[1])

    await waitFor(() => {
      expect(
        container.querySelector('[data-team-member-detail="member:agent:meeting_prep_agent"]')
      ).toBeTruthy()
    })
    expect(container.querySelector('[data-team-settings]')).toBeTruthy()
    const [call] = importCalls()
    expect(String(call[0])).toBe('http://127.0.0.1:8200/api/report-agents/import')
    expect((call[1] as { method?: string }).method).toBe('POST')
    expect(importBodyOf(call)).toEqual({ template: 'meeting_prep' })
    expect(useToastStore.getState().items.map((item) => item.title)).toContain(
      '已创建「会前准备」，目前未启用。检查设置后打开「启用」。'
    )
  })

  // 后端不认的 key 会 404，所以把每一项发出去的 template 都钉住。
  test('四个模板发出的 key 与后端 AGENT_TEMPLATES 对齐', async () => {
    mockChatConfigFlags(true)
    serveImportedAgentAfterCall()
    const container = await renderWorkspace()
    for (let i = 1; i <= 4; i++) {
      fireEvent.click((await openMenu(container))[i])
      await waitFor(() => expect(importCalls()).toHaveLength(i))
      await waitFor(() =>
        expect(container.querySelector('[data-team-create-menu][aria-disabled]')).toBeNull()
      )
    }
    expect(importCalls().map(importBodyOf)).toEqual([
      { template: 'meeting_prep' },
      { template: 'mail_digest' },
      { template: 'followup_tracker' },
      { template: 'meeting_scribe' }
    ])
  })

  test('🔴 创建途中连点不会建出两个：按钮显示「正在创建…」，菜单打不开', async () => {
    mockChatConfigFlags(true)
    serveImportedAgentAfterCall()
    const container = await renderWorkspace()
    const item = (await openMenu(container))[2]
    fireEvent.click(item)
    fireEvent.click(item)
    const trigger = container.querySelector('[data-team-create-menu]')!
    expect(trigger.getAttribute('aria-label')).toBe('正在创建…')
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await waitFor(() => expect(trigger.getAttribute('aria-label')).toBe('新建 Agent'))
    expect(importCalls()).toHaveLength(1)
  })

  test('选文件导入 → POST {payload}；未满足依赖逐条列出（提示活过跳转，挂在清单列）', async () => {
    mockChatConfigFlags(true)
    serveImportedAgentAfterCall()
    importReply = {
      ok: true,
      body: {
        data: {
          agent: IMPORTED,
          unmet_dependencies: [
            { type: 'skill', ref: 'meeting_notes' },
            { type: 'connector', ref: 'notion' }
          ]
        }
      }
    }
    const container = await renderWorkspace()
    const input = await waitFor(() => {
      const el = container.querySelector('input[type="file"]')
      expect(el).toBeTruthy()
      return el!
    })
    const file = new File([JSON.stringify({ agent: { title: '会前准备' } })], 'agent-x.json', {
      type: 'application/json'
    })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => {
      expect(
        container.querySelector('[data-team-member-detail="member:agent:meeting_prep_agent"]')
      ).toBeTruthy()
    })
    expect(importBodyOf(importCalls()[0])).toEqual({ payload: { agent: { title: '会前准备' } } })
    // 提示留在清单列（跳去新成员的设置档后仍在），且把依赖插值出来 —— 不是字面 {items}。
    const notice = container.querySelector('[data-team-import-notice]')!
    expect(notice.querySelector('[data-team-import-notice-text]')?.textContent).toBe(
      '它用到的这些还没就绪：技能「meeting_notes」、连接器「notion」。'
    )
    // 每类依赖给一个去补齐的入口；提示可以关掉。
    expect(within(notice as HTMLElement).getByRole('button', { name: '去安装技能' })).toBeTruthy()
    expect(within(notice as HTMLElement).getByRole('button', { name: '去连接' })).toBeTruthy()
    expect(within(notice as HTMLElement).queryByRole('button', { name: '去设置模型' })).toBeNull()
    fireEvent.click(within(notice as HTMLElement).getByRole('button', { name: '关闭' }))
    expect(container.querySelector('[data-team-import-notice]')).toBeNull()
  })

  test('导入的内容不对：说清要选什么文件，且不跳转', async () => {
    mockChatConfigFlags(true)
    importReply = {
      ok: false,
      statusText: 'Bad Request',
      body: { error: { code: 'E_INVALID_ARG', message: 'bad manifest' } }
    }
    const container = await renderWorkspace()
    const input = await waitFor(() => {
      const el = container.querySelector('input[type="file"]')
      expect(el).toBeTruthy()
      return el!
    })
    const pickFile = (text: string): void => {
      fireEvent.change(input, { target: { files: [new File([text], 'agent-x.json')] } })
    }
    pickFile('{}')

    await waitFor(() => {
      const toast = useToastStore.getState().items.find((i) => i.title === '没能创建 Agent')
      expect(toast?.detail).toBe(
        '这份内容不是有效的 Agent 配置。请选择从 MailAgent 导出的 .json 文件。'
      )
      expect(toast?.variant).toBe('error')
    })
    // 不是 JSON 的文件同样说清，不发请求。
    useToastStore.getState().clear()
    pickFile('not json')
    await waitFor(() =>
      expect(useToastStore.getState().items[0]?.detail).toContain('不是有效的 Agent 配置')
    )
    expect(importCalls()).toHaveLength(1)
    expect(container.querySelector('[data-team-import-notice]')).toBeNull()
    expect(container.querySelector('[data-team-member-detail="member:main"]')).toBeTruthy()
  })

  test('用模板创建时服务端回的不是 JSON → 不怪到文件内容上', async () => {
    mockChatConfigFlags(true)
    importReply = {
      ok: false,
      statusText: 'Bad Gateway',
      get body(): unknown {
        throw new SyntaxError('Unexpected token <')
      }
    }
    const container = await renderWorkspace()
    fireEvent.click((await openMenu(container))[2])
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('没能创建 Agent')
    expect(toast.detail).not.toContain('不是有效的 Agent 配置')
  })
})

describe('跨页直达（通讯录「去配置」store-intent）', () => {
  // 09-02 通知深链修正：agent 执行终态通知的落点是**团队页这位成员的那条记录**，不是对话域
  // AI 分段（那一段按 origin 过滤根本不列 origin='agent' 的行）。这里钉的是 intent 的消费端：
  // 选中成员 + 落记录档 + 把选中态挪到命中行 —— 三件缺一件，点通知都还是「跳错地方」。
  test('记录直达：openRecord(agentId, sessionId) → 记录档 + 命中那条 run 行被选中', async () => {
    mockListRuns.mockResolvedValue({
      items: [
        {
          jobId: 1,
          agentId: 'dms_helper',
          state: 'completed',
          createdAt: 1_700_000_002_000,
          summary: '别的执行',
          triggerKind: 'schedule'
        },
        // 🔴 目标行故意是**更旧**的那条：默认落点（能对话 → 新会话；不能 → 最新一条）都不是
        // 它，选中态落在这里才证明 intent 真的生效，而不是恰好等于默认。
        {
          jobId: 2,
          agentId: 'dms_helper',
          state: 'completed',
          createdAt: 1_700_000_001_000,
          summary: '通知指向的执行',
          sessionId: 263,
          triggerKind: 'schedule'
        }
      ],
      total: 2
    })
    useAgentsNavigation.getState().openRecord('dms_helper', 263)
    const container = await renderWorkspace()
    await waitFor(() => {
      expect(
        container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
      ).toBeTruthy()
    })
    // 落记录档（「去配置」那条直达才落设置档）。
    await waitFor(() => expect(container.querySelector('[data-record-row="run:2"]')).toBeTruthy())
    expect(container.querySelector('[data-team-record-pane]')).toBeTruthy()
    expect(container.querySelector('[data-team-settings]')).toBeNull()
    // 选中落在命中行，且详情面换成了那次执行。
    await waitFor(() => {
      expect(container.querySelector('[data-record-row="run:2"] [aria-current]')).toBeTruthy()
    })
    expect(container.querySelector('[data-record-row="run:1"] [aria-current]')).toBeNull()
    expect(container.querySelector('[data-team-run-detail="job:2"]')).toBeTruthy()
    // intent 消费即清（两个字段一起）。
    expect(useAgentsNavigation.getState().targetAgentId).toBeNull()
    expect(useAgentsNavigation.getState().targetRecordSessionId).toBeNull()
  })

  test('store 点名 agent id → 选中该成员并落设置档，消费即清', async () => {
    useAgentsNavigation.getState().openConfig('dms_helper')
    const container = await renderWorkspace()
    await waitFor(() => {
      expect(
        container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
      ).toBeTruthy()
    })
    expect(container.querySelector('[data-team-settings]')).toBeTruthy()
    expect(useAgentsNavigation.getState().targetAgentId).toBeNull()
  })
})

// 08-31 回归修复：env store 默认 idle，仅 SettingsShell mount 时 refresh。清单列的启停
// 徽标（TeamMemberList）与设置档的 enable/model 预填（Preprocess/ProjectProgressSettings）
// 都读它 —— 没开过设置页的会话进团队页必须自己拉一次，否则两个 agent 恒显示禁用
// （P4a 从 AgentsTab 迁移时丢了这段 mount 补丁）。
describe('env store 自动刷新（团队页 mount 不依赖先开过设置页）', () => {
  afterEach(() => useEnvStore.setState({ state: { status: 'idle' } }))

  test('mount 时 env store 为 idle → 自动 refresh 一次，状态转 ready', async () => {
    useEnvStore.setState({ state: { status: 'idle' } })
    mockEnvGet.mockResolvedValue(envSnapshot({ LLM_AGENT_ENABLED: 'true' }))
    await renderWorkspace()
    await waitFor(() => expect(mockEnvGet).toHaveBeenCalledTimes(1))
    expect(useEnvStore.getState().state.status).toBe('ready')
  })

  test('mount 时 env store 已 ready → 不重复 refresh', async () => {
    useEnvStore.setState({ state: { status: 'ready', snapshot: envSnapshot() } })
    await renderWorkspace()
    // 给其余 mount 副作用一点时间落定，再确认没有多余的 env:get 调用。
    await waitFor(() => expect(mockGetConfig).toHaveBeenCalled())
    expect(mockEnvGet).not.toHaveBeenCalled()
  })
})

// 配置页视觉批（lane C）——设置档外壳收敛的两条不变量。
describe('设置档外壳收敛', () => {
  test('顶部条已显示成员名和角色 → 骨架页头不再重复', async () => {
    const container = await renderWorkspace()
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:email_search_agent"]')!
    )
    await waitFor(() => expect(container.querySelector('[data-team-settings]')).toBeTruthy())
    expect(screen.getAllByRole('heading', { name: '搜索 Agent' })).toHaveLength(1)
    expect(screen.getAllByText('内置成员')).toHaveLength(1)
  })

  test('详情区只剩一层滚动容器（外层交给骨架自己滚）', async () => {
    const container = await renderWorkspace()
    fireEvent.click(
      container.querySelector('[data-team-member="member:agent:email_search_agent"]')!
    )
    await waitFor(() => expect(container.querySelector('[data-team-settings]')).toBeTruthy())
    const host = container.querySelector<HTMLElement>('[data-team-settings]')!
    const isScroller = (el: HTMLElement): boolean =>
      el.classList.contains('overflow-y-auto') || el.style.overflowY === 'auto'
    // 外壳自己不滚（收敛前它是 overflow-y-auto）。
    expect(isScroller(host)).toBe(false)
    // 里面恰好一层在滚 —— 骨架那层，不多不少。
    expect([...host.querySelectorAll<HTMLElement>('*')].filter(isScroller)).toHaveLength(1)
  })
})

describe('读取失败与加载中', () => {
  const run = (jobId: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    jobId,
    agentId: 'dms_helper',
    state: 'completed',
    createdAt: 1_700_000_000_000 + jobId,
    summary: `执行 ${jobId}`,
    triggerKind: 'schedule',
    ...over
  })
  const openHelper = (container: HTMLElement): void => {
    fireEvent.click(container.querySelector('[data-team-member="member:agent:dms_helper"]')!)
    fireEvent.click(screen.getByRole('tab', { name: '执行' }))
  }

  test('成员配置读取失败 → 说明没能读取，重试后补上；深链等读到手才消费', async () => {
    mockGetConfig.mockRejectedValueOnce(new Error('down'))
    useAgentsNavigation.getState().openConfig('dms_helper')
    const { container } = render(<TeamWorkspace />, { wrapper: makeQcWrapper() })
    expect(container.querySelector('[data-member-skeleton]')).toBeTruthy()
    const alert = await waitFor(() => {
      const el = container.querySelector('[data-member-load-failed]')
      expect(el).toBeTruthy()
      return el!
    })
    expect(container.querySelector('[data-team-member="member:main"]')).toBeTruthy()
    expect(useAgentsNavigation.getState().targetAgentId).toBe('dms_helper')
    fireEvent.click(alert.querySelector('button')!)
    await waitFor(() =>
      expect(
        container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
      ).toBeTruthy()
    )
    expect(container.querySelector('[data-member-load-failed]')).toBeNull()
  })

  test('🔴 记录读取失败 → 不说「还没有执行记录」，重试只重拉失败的那一路', async () => {
    let down = true
    mockListRuns.mockImplementation(async () => {
      if (down) throw new Error('down')
      return { items: [run(1)], total: 1 }
    })
    const container = await renderWorkspace()
    openHelper(container)
    const alert = await waitFor(() => {
      const el = container.querySelector('[data-record-load-failed]')
      expect(el).toBeTruthy()
      return el!
    })
    expect(alert.textContent).toContain('执行记录没能读取。')
    expect(screen.queryByText(/还没有执行记录/)).toBeNull()
    const sessionReads = mockListAllSessions.mock.calls.length
    down = false
    fireEvent.click(alert.querySelector('button')!)
    await waitFor(() => expect(container.querySelector('[data-record-row="run:1"]')).toBeTruthy())
    expect(container.querySelector('[data-record-load-failed]')).toBeNull()
    expect(mockListAllSessions.mock.calls.length).toBe(sessionReads)
  })

  test('首次加载显示骨架，不先说「还没有」', async () => {
    mockListRuns.mockReturnValue(new Promise(() => {}))
    const container = await renderWorkspace()
    openHelper(container)
    await waitFor(() => expect(container.querySelector('[data-record-skeleton]')).toBeTruthy())
    expect(screen.queryByText(/还没有执行记录/)).toBeNull()
  })

  test('超过一页 → 「加载更多」取下一页；失败和等待批准在行里写明', async () => {
    const all = Array.from({ length: 25 }, (_, i) => run(25 - i))
    all[0].state = 'paused_pending'
    all[1].state = 'failed'
    mockListRuns.mockImplementation(async (opts: { limit: number; offset?: number }) => ({
      items: all.slice(opts.offset ?? 0, (opts.offset ?? 0) + opts.limit),
      total: all.length
    }))
    const container = await renderWorkspace()
    openHelper(container)
    await waitFor(() => expect(container.querySelector('[data-record-row="run:25"]')).toBeTruthy())
    const status = (id: number): string | undefined =>
      container
        .querySelector(`[data-record-row="run:${id}"] [data-record-status]`)
        ?.textContent?.trim()
    expect(status(25)).toBe(i18n.t('agents.custom.runs.state.pausedPending'))
    expect(status(24)).toBe(i18n.t('agents.custom.runs.state.failed'))
    expect(status(23)).toBeUndefined()
    // 顺利完成的不占地方，读屏仍念得到。
    expect(container.querySelector('[data-record-row="run:23"] .sr-only')?.textContent).toBe(
      i18n.t('agents.custom.runs.state.completed')
    )
    expect(container.querySelector('[data-record-row="run:1"]')).toBeNull()
    fireEvent.click(container.querySelector('[data-record-load-more]')!)
    await waitFor(() => expect(container.querySelector('[data-record-row="run:1"]')).toBeTruthy())
    expect(container.querySelector('[data-record-load-more]')).toBeNull()
  })

  test('执行过程读取失败 → 可以重试，不说「没有产生任何输出」', async () => {
    mockListRuns.mockResolvedValue({ items: [run(1, { sessionId: 77 })], total: 1 })
    mockListMessages.mockRejectedValue(new Error('down'))
    const container = await renderWorkspace()
    openHelper(container)
    const row = await waitFor(() => {
      const el = container.querySelector('[data-record-row="run:1"]')
      expect(el).toBeTruthy()
      return el!
    })
    fireEvent.click(row)
    await waitFor(() => expect(screen.getByText('这次执行的过程没能读取')).toBeTruthy())
    expect(screen.queryByText('这次运行没有产生任何输出。')).toBeNull()
  })

  test('按 key 直达：记录不在第一页 → 自动往后翻到它并选中', async () => {
    const all = Array.from({ length: 25 }, (_, i) => run(25 - i))
    mockListRuns.mockImplementation(async (opts: { limit: number; offset?: number }) => ({
      items: all.slice(opts.offset ?? 0, (opts.offset ?? 0) + opts.limit),
      total: all.length
    }))
    useAgentsNavigation.getState().openRecordKey('dms_helper', 'run:2')
    const container = await renderWorkspace()
    await waitFor(() => expect(container.querySelector('[data-team-run-stats="2"]')).toBeTruthy())
    expect(useAgentsNavigation.getState().targetRecordKey).toBeNull()
  })

  test('有运行在等批准 → 清单写明次数，点击直接打开等得最久的那条', async () => {
    mockChatConfigFlags(true)
    mockPendingCount.mockResolvedValue({ total: 2, byAgent: { dms_helper: 2 } })
    const items = [
      run(9, { state: 'paused_pending' }),
      run(8),
      run(7, { state: 'paused_pending' }),
      run(6)
    ]
    mockListRuns.mockImplementation(async (opts: { state?: string }) => {
      const hits = opts.state ? items.filter((item) => item.state === opts.state) : items
      return { items: hits, total: hits.length }
    })
    const container = await renderWorkspace()
    const row = container.querySelector('[data-team-member="member:agent:dms_helper"]')!
    await waitFor(() => expect(row.textContent).toContain('待你批准 2'))
    expect(row.querySelector('[data-member-state="pending"]')).toBeTruthy()
    fireEvent.click(row)
    await waitFor(() => expect(container.querySelector('[data-team-run-stats="7"]')).toBeTruthy())
  })
})

describe('删除自定义 Agent', () => {
  const TWO = [...AGENTS, cfg('second', 'custom', { title: '第二个' })]
  const row = (container: HTMLElement, id: string): Element | null =>
    container.querySelector(`[data-team-member="member:agent:${id}"]`)

  async function deleteHelper(): Promise<HTMLElement> {
    mockGetConfig.mockResolvedValue(TWO)
    useAgentsNavigation.getState().openConfig('dms_helper')
    const container = await renderWorkspace()
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: i18n.t('agents.search.delete') })).toBeTruthy()
    )
    fireEvent.click(screen.getByRole('button', { name: i18n.t('agents.search.delete') }))
    await waitFor(() => expect(row(container, 'dms_helper')).toBeNull())
    return container
  }

  test('点删除立刻消失并选中相邻的一个；8 秒内可撤销，撤销后回到它', async () => {
    const container = await deleteHelper()
    expect(container.querySelector('[data-team-member-detail="member:agent:second"]')).toBeTruthy()
    expect(mockDeleteAgent).not.toHaveBeenCalled()
    const toast = useToastStore.getState().items.find((item) => item.title === '已删除「跟进员」')
    act(() => toast!.action!.onClick())
    await waitFor(() => expect(row(container, 'dms_helper')).toBeTruthy())
    await waitFor(() =>
      expect(
        container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
      ).toBeTruthy()
    )
    expect(mockDeleteAgent).not.toHaveBeenCalled()
  })

  test('到期提交失败 → 放回清单并提示', async () => {
    const container = await deleteHelper()
    mockDeleteAgent.mockRejectedValue(new Error('down'))
    await act(() => commitDeferredFor(AGENT_HIDE_SCOPE, 'dms_helper').catch(() => {}))
    expect(mockDeleteAgent).toHaveBeenCalledWith('dms_helper')
    await waitFor(() => expect(row(container, 'dms_helper')).toBeTruthy())
    expect(useToastStore.getState().items.map((item) => item.title)).toContain('没能删除「跟进员」')
  })
})

describe('顶部条和成员菜单', () => {
  const SCHEDULED = cfg('dms_helper', 'custom', {
    title: '跟进员',
    trigger: { v: 1, kind: 'email_filter', sender: 'a@b.c' } as never
  })
  const ALL = [
    ...AGENTS.filter((a) => a.id !== 'dms_helper'),
    cfg('contact_profile_agent', 'contact_profile', { title: '联系人画像' }),
    cfg('contact_governance_agent', 'contact_governance', { title: '通讯录治理' }),
    SCHEDULED
  ]
  const row = (container: HTMLElement, id: string): HTMLElement =>
    container.querySelector<HTMLElement>(`[data-team-member="member:agent:${id}"]`)!
  const labels = (): (string | null | undefined)[] =>
    screen
      .getAllByRole('menuitem')
      .map((item) => item.querySelector('[data-popmenu-label]')?.textContent)
  const toastTitles = (): (string | undefined)[] =>
    useToastStore.getState().items.map((item) => item.title)
  const jobRun = (jobId: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    jobId,
    agentId: 'dms_helper',
    state: 'completed',
    createdAt: 1_700_000_000_000 + jobId,
    summary: `执行 ${jobId}`,
    triggerKind: 'manual',
    ...over
  })

  beforeEach(() => {
    mockGetConfig.mockResolvedValue(ALL)
  })

  test('右键一行和顶部「更多」是同一份；正在看的那一档不列', async () => {
    const container = await renderWorkspace()
    fireEvent.contextMenu(row(container, 'dms_helper'))
    const all = [
      '立即运行',
      '停用',
      '切到「对话」',
      '切到「执行」',
      '切到「设置」',
      '添加触发条件',
      '导出配置',
      '删除这个 Agent'
    ]
    expect(labels()).toEqual(all)
    // 右键不换成员；从菜单里切档才过去。
    expect(container.querySelector('[data-team-member-detail="member:main"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: '切到「执行」' }))
    expect(
      container.querySelector('[data-team-member-detail="member:agent:dms_helper"]')
    ).toBeTruthy()
    expect(screen.getByRole('tab', { name: '执行' }).getAttribute('aria-selected')).toBe('true')

    const bar = container.querySelector<HTMLElement>('[data-team-member-bar]')!
    fireEvent.click(within(bar).getByRole('button', { name: '更多' }))
    expect(labels()).toEqual(all.filter((label) => label !== '切到「执行」'))
  })

  test('项目周报自己开着、同步总开关没开 → 顶部开关旁说明不会运行；总开关开着就不写', async () => {
    const note = (container: HTMLElement): string | null | undefined =>
      container.querySelector('[data-member-master-off]')?.textContent
    for (const [master, text] of [
      ['false', '总开关没开，不会运行'],
      ['true', undefined]
    ] as const) {
      useEnvStore.setState({
        state: {
          status: 'ready',
          snapshot: envSnapshot({ PROJECT_PROGRESS_SYNC_ENABLED: master })
        }
      })
      const container = await renderWorkspace()
      act(() => useAgentsNavigation.getState().openConfig('project_progress_sync'))
      await waitFor(() =>
        expect(
          container.querySelector('[data-team-member-detail="member:agent:project_progress_sync"]')
        ).toBeTruthy()
      )
      expect(note(container)).toBe(text)
      cleanup()
    }
  })

  test('每位成员的启用只有一处：预处理在设置里随保存生效，其余有配置的在顶部条', async () => {
    mockChatConfigFlags(true)
    const container = await renderWorkspace()
    await waitFor(() => expect(row(container, 'contact_governance_agent')).toBeTruthy())
    for (const agent of ALL) {
      act(() => useAgentsNavigation.getState().openConfig(agent.id))
      await waitFor(() =>
        expect(
          container.querySelector(`[data-team-member-detail="member:agent:${agent.id}"]`)
        ).toBeTruthy()
      )
      const bar = container.querySelector<HTMLElement>('[data-team-member-bar]')!
      const settings = container.querySelector<HTMLElement>('[data-team-settings]')!
      const switches = (el: HTMLElement): number =>
        within(el).queryAllByRole('switch', { name: '启用此 Agent' }).length
      const inSettings = agent.type === 'preprocess'
      await waitFor(() =>
        expect([switches(bar), switches(settings)], agent.id).toEqual(inSettings ? [0, 1] : [1, 0])
      )
      expect(within(settings).queryByRole('button', { name: '立即运行' }), agent.id).toBeNull()
      expect(bar.querySelector('[data-team-run]') !== null, agent.id).toBe(
        agent.type === 'report' || agent.type === 'custom'
      )
    }
  })

  test('立即运行 → 切到「执行」并选中这一次，提示里不再放「查看执行记录」', async () => {
    let runs = [jobRun(5)]
    mockListRuns.mockImplementation(async () => ({ items: runs, total: runs.length }))
    mockRunNow.mockImplementation(async () => {
      runs = [jobRun(9, { state: 'running' }), ...runs]
      return { jobId: 9, skipped: false }
    })
    const container = await renderWorkspace()
    fireEvent.click(row(container, 'dms_helper'))
    fireEvent.click(container.querySelector('[data-team-run]')!)
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="run:9"] [aria-current]')).toBeTruthy()
    )
    expect(screen.getByRole('tab', { name: '执行' }).getAttribute('aria-selected')).toBe('true')
    expect(mockRunNow).toHaveBeenCalledTimes(1)
    expect(useToastStore.getState().items[0].action).toBeUndefined()
  })

  test('在失败的旧记录上「再运行一次」→ 和「立即运行」一样切到新的这一次', async () => {
    const failed = { kind: 'run_log', runLogId: 5, ...jobRun(5, { state: 'failed' }) }
    let runs: Record<string, unknown>[] = [failed]
    mockListRuns.mockImplementation(async () => ({ items: runs, total: runs.length }))
    mockRunNow.mockImplementation(async () => {
      runs = [jobRun(9, { state: 'running' }), ...runs]
      return { jobId: 9, skipped: false }
    })
    const container = await renderWorkspace()
    fireEvent.click(row(container, 'dms_helper'))
    fireEvent.click(screen.getByRole('tab', { name: '执行' }))
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="runlog:5"]')).toBeTruthy()
    )
    fireEvent.click(container.querySelector('[data-record-row="runlog:5"]')!)
    fireEvent.click(await screen.findByRole('button', { name: '再运行一次' }))
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="run:9"] [aria-current]')).toBeTruthy()
    )
    expect(mockRunNow).toHaveBeenCalledTimes(1)
  })

  test('请求在路上时换去看别的成员 → 不把人拉回来，提示里留着入口', async () => {
    let started = (_result: unknown): void => {}
    mockRunNow.mockReturnValue(new Promise((resolve) => (started = resolve)))
    const container = await renderWorkspace()
    fireEvent.click(row(container, 'dms_helper'))
    fireEvent.click(container.querySelector('[data-team-run]')!)
    await waitFor(() => expect(mockRunNow).toHaveBeenCalled())
    fireEvent.click(row(container, 'daily_email_digest'))
    await act(async () => started({ jobId: 9, skipped: false }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0].action?.label).toBe('查看执行记录')
    expect(
      container.querySelector('[data-team-member-detail="member:agent:daily_email_digest"]')
    ).toBeTruthy()
  })

  test('停用的不能运行：▶ 说明要先启用，菜单里没有「立即运行」', async () => {
    mockGetConfig.mockResolvedValue([{ ...SCHEDULED, enabled: false }])
    const container = await renderWorkspace()
    fireEvent.contextMenu(row(container, 'dms_helper'))
    expect(labels()).not.toContain('立即运行')
    fireEvent.click(row(container, 'dms_helper'))
    const run = container.querySelector('[data-team-run]')!
    expect(run.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(run)
    expect(toastTitles()).toEqual([i18n.t('agents.custom.runNeedsEnable')])
    expect(mockRunNow).not.toHaveBeenCalled()
  })

  test('搜索 Agent 也能从菜单里删除，8 秒内可撤销', async () => {
    const container = await renderWorkspace()
    fireEvent.contextMenu(row(container, 'email_search_agent'))
    fireEvent.click(screen.getByRole('menuitem', { name: '删除这个 Agent' }))
    await waitFor(() => expect(row(container, 'email_search_agent')).toBeNull())
    expect(toastTitles()).toContain('已删除「搜索 Agent」')
    act(() => void undoLatestToast())
    await waitFor(() => expect(row(container, 'email_search_agent')).toBeTruthy())
    expect(mockDeleteAgent).not.toHaveBeenCalled()
  })

  test('深链点名的是一段用户的对话 → 落「对话」档并选中它', async () => {
    setAgentSessions(
      [makeSession({ id: 300, title: '它自己跑的' })],
      [makeSession({ id: 301, title: '我和它聊的', origin: 'team' })]
    )
    useAgentsNavigation.getState().openRecord('dms_helper', 301)
    const container = await renderWorkspace()
    await waitFor(() =>
      expect(container.querySelector('[data-record-row="session:301"] [aria-current]')).toBeTruthy()
    )
    expect(screen.getByRole('tab', { name: '对话' }).getAttribute('aria-selected')).toBe('true')
  })
})
