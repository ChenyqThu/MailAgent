// @vitest-environment happy-dom
//
// notion_agent 技能的配置面板：读取失败要说没读出来并能重新加载，不能显示成「没连接」。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const notionAgent = vi.hoisted(() => ({
  getConfig: vi.fn(),
  listModels: vi.fn(),
  listAgents: vi.fn(),
  doctor: vi.fn(),
  setAgent: vi.fn(),
  setModel: vi.fn()
}))
const api = vi.hoisted(() => ({ notionAgent }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))

import { NotionAgentSkillConfig } from '../../src/shared/components/settings/custom-ai/NotionAgentSkillConfig'

const READY = {
  configured: true,
  cliFound: true,
  cliPath: '/usr/local/bin/notion-agent',
  tokenPresent: true,
  userEmail: 'me@example.com',
  spaceName: 'Home',
  agentPageId: 'p1',
  agentName: 'Jarvis',
  defaultModel: 'auto'
}

function renderUi(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(createElement(QueryClientProvider, { client: qc }, createElement(NotionAgentSkillConfig)))
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('NotionAgentSkillConfig 读取失败', () => {
  test('配置读取失败 → 顶部失败态并能重新加载，不说未连接', async () => {
    notionAgent.listModels.mockResolvedValue([])
    notionAgent.listAgents.mockResolvedValue([])
    notionAgent.getConfig.mockRejectedValueOnce(new Error('offline'))
    notionAgent.getConfig.mockResolvedValue(READY)
    renderUi()
    expect(await screen.findByText('settings.ai.notionAgent.loadError')).toBeTruthy()
    expect(screen.queryByText('settings.ai.notionAgent.notConnected')).toBeNull()
    fireEvent.click(screen.getByText('common.reload'))
    expect(await screen.findByText('me@example.com')).toBeTruthy()
    expect(screen.queryByText('settings.ai.notionAgent.loadError')).toBeNull()
  })

  test('读到了但没有账号 → 说未连接', async () => {
    notionAgent.listModels.mockResolvedValue([])
    notionAgent.getConfig.mockResolvedValue({
      ...READY,
      configured: false,
      tokenPresent: false,
      userEmail: null
    })
    renderUi()
    expect(await screen.findByText('settings.ai.notionAgent.notConnected')).toBeTruthy()
  })

  test('Agent 列表读取失败 → 下拉框下方说没读出来并能重新加载', async () => {
    notionAgent.listModels.mockResolvedValue([])
    notionAgent.getConfig.mockResolvedValue(READY)
    notionAgent.listAgents.mockRejectedValueOnce(new Error('offline'))
    notionAgent.listAgents.mockResolvedValue([])
    renderUi()
    expect(await screen.findByText('settings.ai.notionAgent.agentsLoadError')).toBeTruthy()
    fireEvent.click(screen.getByText('common.reload'))
    await vi.waitFor(() => expect(notionAgent.listAgents).toHaveBeenCalledTimes(2))
  })
})
