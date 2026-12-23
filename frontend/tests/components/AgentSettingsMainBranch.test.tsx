// @vitest-environment happy-dom
//
// P4a agent-config lane — AgentSettingsView 的主 Agent 分支闸（变异验证 ④ 的落点）：
// 主 Agent 不是 report_agent 的一行（r8 §B.1 唯一例外），保存必须走
// chat.setAssistantIdentity（agent_config profile），**绝不**发 PUT /api/report-agents
// （= useSetConfig().save）。把主分支改成走 report patch 通道 → 两条断言都红。
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

const { mockSave, mockSetIdentity, STABLE_TOOL_OPTIONS } = vi.hoisted(() => ({
  mockSave: vi.fn(),
  mockSetIdentity: vi.fn(),
  STABLE_TOOL_OPTIONS: { tools: [], defaults: [] }
}))
mockSave.mockResolvedValue({})
mockSetIdentity.mockResolvedValue({ name: '小助', avatar: null })

vi.mock('../../src/shared/components/agents/hooks', () => ({
  useSetConfig: () => ({ save: mockSave, isSaving: false }),
  useReportConfig: () => ({ agents: [], isLoading: false }),
  useCreateAgent: () => ({ create: vi.fn(), isCreating: false }),
  useRunNow: () => ({ run: vi.fn(), isRunning: false }),
  useKosAvailable: () => false,
  useToolOptions: () => ({ options: STABLE_TOOL_OPTIONS, isLoading: false }),
  useOpennessFlags: () => ({}),
  useConnectorOptions: () => [],
  useTriggerV2Enabled: () => false,
  useCalendarTriggerEnabled: () => false,
  useAgentPluginsEnabled: () => false,
  useProjectProgressRuns: () => ({ runs: [], isLoading: false })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { setAssistantIdentity: mockSetIdentity } })
}))

vi.mock('@shared/assistant/assistantIdentity', () => ({
  useAssistantIdentity: () => ({ name: '小助', avatar: null }),
  primeAssistantIdentity: vi.fn()
}))

// 身份文档编辑器是 设置 → AI 的同一个组件（自带数据依赖），这里打桩。
vi.mock('@shared/components/settings/custom-ai/StandingDocsSection', () => ({
  StandingDocsSection: () => <textarea aria-label="身份文档" />
}))

vi.mock('@shared/hooks/useLlmModels', () => ({
  fetchChatConfigModelsProbe: async () => ({ enabledModels: [], providerRegistryEnabled: false }),
  FALLBACK_MODELS: ['claude-sonnet-4-6'],
  resolveApiBaseUrl: () => 'http://127.0.0.1:0/api',
  useEnabledModels: () => ({ models: ['claude-sonnet-4-6'], rawEnabled: ['claude-sonnet-4-6'] }),
  useUpstreamModels: () => ({ models: [], isLoading: false, error: undefined, refresh: vi.fn() })
}))

import i18n from '@shared/i18n'
import { AgentSettingsView } from '../../src/shared/components/agents/settings/AgentSettingsView'

await i18n.changeLanguage('zh-CN')

function makeQcWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: React.ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children)
}

afterEach(() => {
  cleanup()
  mockSave.mockClear()
  mockSetIdentity.mockClear()
})

describe('AgentSettingsView 主 Agent 分支（变异 ④）', () => {
  test('member={kind:main} → 渲染主 Agent 配置页（身份区在场，无启用开关）', () => {
    render(createElement(AgentSettingsView, { member: { kind: 'main' } }), {
      wrapper: makeQcWrapper()
    })
    // 名字回显当前生效名；主 Agent 没有「停用」这回事 → 页头无启用开关。
    expect(screen.getByDisplayValue('小助')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: '启用' })).toBeNull()
  })

  test('🔴 保存走 chat.setAssistantIdentity，绝不发 report_agent patch', async () => {
    render(createElement(AgentSettingsView, { member: { kind: 'main' } }), {
      wrapper: makeQcWrapper()
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockSetIdentity).toHaveBeenCalledTimes(1))
    // 未编辑名字 → 保持服务端原值（不把默认字面量写死）。
    expect(mockSetIdentity.mock.calls[0][0]).toMatchObject({ name: '小助' })
    expect(mockSave).not.toHaveBeenCalled()
  })

  test('保存失败：页头下写明原因，放弃修改后消失', async () => {
    mockSetIdentity.mockRejectedValueOnce(new Error('boom'))
    render(createElement(AgentSettingsView, { member: { kind: 'main' } }), {
      wrapper: makeQcWrapper()
    })
    fireEvent.change(screen.getByDisplayValue('小助'), { target: { value: '新名字' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/^没能保存名称和头像。./)
    expect(screen.getByDisplayValue('新名字')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^保存/ }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  test('⌘S 保存名字；焦点在身份文档的编辑框里时让给它自己处理', async () => {
    render(createElement(AgentSettingsView, { member: { kind: 'main' } }), {
      wrapper: makeQcWrapper()
    })
    const name = screen.getByDisplayValue('小助')
    fireEvent.change(name, { target: { value: '快捷键改名' } })
    fireEvent.keyDown(screen.getByLabelText('身份文档'), { key: 's', metaKey: true })
    expect(mockSetIdentity).not.toHaveBeenCalled()
    fireEvent.keyDown(name, { key: 's', metaKey: true })
    await waitFor(() => expect(mockSetIdentity).toHaveBeenCalledTimes(1))
  })

  test('换头像的弹窗开着时 ⌘S 不保存；关上后照常', async () => {
    render(createElement(AgentSettingsView, { member: { kind: 'main' } }), {
      wrapper: makeQcWrapper()
    })
    fireEvent.click(screen.getByRole('button', { name: '换头像' }))
    fireEvent.click(screen.getByTestId('avatar-preset-row').querySelector('button')!)
    fireEvent.keyDown(document.body, { key: 's', metaKey: true })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 's', metaKey: true })
    expect(mockSetIdentity).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.keyDown(document.body, { key: 's', metaKey: true })
    await waitFor(() => expect(mockSetIdentity).toHaveBeenCalledTimes(1))
  })

  test('member={kind:agent} 查无此行 → 如实提示，不渲染任何表单', () => {
    render(
      createElement(AgentSettingsView, { member: { kind: 'agent', agentId: 'ghost_agent' } }),
      { wrapper: makeQcWrapper() }
    )
    expect(screen.getByText('没有找到这位成员的配置。')).toBeTruthy()
  })
})
