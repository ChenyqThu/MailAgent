// @vitest-environment happy-dom
//
// notion_agent 技能的配置面板：读取失败要说没读出来并能重新加载，不能显示成「没连接」。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

describe('NotionAgentSkillConfig 模型列表与连接检查', () => {
  test('模型列表读取失败 → 默认模型下方说没读出来并能重新加载', async () => {
    notionAgent.getConfig.mockResolvedValue(READY)
    notionAgent.listAgents.mockResolvedValue([])
    notionAgent.listModels.mockRejectedValueOnce(new Error('offline'))
    notionAgent.listModels.mockResolvedValue(['auto'])
    renderUi()
    expect(await screen.findByText('settings.ai.notionAgent.modelsLoadError')).toBeTruthy()
    fireEvent.click(
      screen.getAllByText('common.reload').find((el) => el.closest('[data-models-error]'))!
    )
    await waitFor(() =>
      expect(screen.queryByText('settings.ai.notionAgent.modelsLoadError')).toBeNull()
    )
  })

  test('连接检查结果按步骤说人话，命令行原文只进「复制详情」', async () => {
    notionAgent.getConfig.mockResolvedValue(READY)
    notionAgent.listAgents.mockResolvedValue([])
    notionAgent.listModels.mockResolvedValue([])
    notionAgent.doctor.mockResolvedValue([
      { status: 'ok', check: 'account file readable', detail: '/Users/me/.notion/account.json' },
      { status: 'info', check: 'custom-agent binding', detail: '(none — default surface)' },
      { status: 'fail', check: 'token_v2 accepted by /loadUserContent', detail: '[E_AUTH] expired' },
      { status: 'ok', check: 'brand new check', detail: '' }
    ])
    renderUi()
    fireEvent.click(await screen.findByText('settings.ai.notionAgent.doctor.button'))
    expect(await screen.findByText('settings.ai.notionAgent.doctorChecks.accountFile')).toBeTruthy()
    expect(screen.getByText('settings.ai.notionAgent.doctorChecks.agentBinding')).toBeTruthy()
    expect(screen.getByText('settings.ai.notionAgent.doctorChecks.token')).toBeTruthy()
    // 认不出的步骤名原样显示，不吞掉。
    expect(screen.getByText('brand new check')).toBeTruthy()
    expect(screen.queryByText(/E_AUTH/)).toBeNull()
    expect(screen.queryByText('/Users/me/.notion/account.json')).toBeNull()
    expect(screen.getByText('common.copyDetails')).toBeTruthy()
  })
})
