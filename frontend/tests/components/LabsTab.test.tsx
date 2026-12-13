// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const envSet = vi.hoisted(() => vi.fn())
vi.mock('@shared/api/factory', () => ({ makeMailApi: () => ({ env: { set: envSet } }) }))

vi.mock('@shared/components/agents/hooks', () => ({
  useOpennessFlags: () => ({ connectorToolsEnabled: false })
}))

// g1 — owner_settings 型实验行（群聊多 agent）的 serve-api 客户端。
const mockGetLabs = vi.fn()
const mockSetLabs = vi.fn()
vi.mock('@shared/api/groupSettings', () => ({
  getLabs: (...args: unknown[]) => mockGetLabs(...args),
  setLabs: (...args: unknown[]) => mockSetLabs(...args),
  getGroupConfig: vi.fn(),
  setGroupConfig: vi.fn(),
  getGroupMetrics: vi.fn()
}))

import i18n from '@shared/i18n'
import { LabsTab } from '../../src/shared/components/settings/tabs/LabsTab'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function renderTab(overrides: Record<string, string | undefined> = {}): void {
  const values: Record<string, string> = {
    MAILAGENT_SKILL_CATALOG_PROMPT: 'false',
    MAILAGENT_MEMORY_LAYERS: 'false',
    MAILAGENT_AG_UI_MIRROR: 'false'
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete values[key]
    else values[key] = value
  }
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values,
        managedKeys: [
          'MAILAGENT_SKILL_CATALOG_PROMPT',
          'MAILAGENT_MEMORY_LAYERS',
          'MAILAGENT_AG_UI_MIRROR'
        ],
        secretKeys: []
      }
    }
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <LabsTab />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  mockGetLabs.mockResolvedValue({ groupAgents: 'off' })
  mockSetLabs.mockResolvedValue({ groupAgents: 'on' })
  envSet.mockImplementation(async (patch: Record<string, string>) => ({
    ok: true,
    path: '/tmp/.env',
    changedKeys: Object.keys(patch),
    restartRequired: true
  }))
  useRestartStore.setState({ required: false, changedKeys: [], reopenKeys: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useEnvStore.setState({ state: { status: 'idle' } })
  __resetToastStore()
})

describe('LabsTab', () => {
  test('渲染 warn 条、四个实验开关与页尾高级折叠区', () => {
    renderTab()

    expect(screen.getByText(/实验性功能可能不稳定/)).toBeTruthy()
    expect(screen.getByText('实验功能')).toBeTruthy()
    expect(screen.getByText('群聊多 Agent')).toBeTruthy()
    expect(screen.queryByText('外部服务连接器')).toBeNull()
    expect(screen.getByText('技能目录提示')).toBeTruthy()
    expect(screen.getByText('五层记忆整理')).toBeTruthy()
    expect(screen.getByText('AG-UI 协议镜像')).toBeTruthy()
    expect(screen.queryByText('事项')).toBeNull()
    expect(screen.queryByText('通讯录')).toBeNull()
    // 三个 env 型 + 一个 owner_settings 型（MAILAGENT_MCP_CONNECTORS 已 cutover 撤出 Labs）。
    expect(screen.getAllByRole('switch')).toHaveLength(4)
    const disclosure = screen.getByRole('button', { name: /高级实验/ })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('switch')).toHaveLength(4)
  })

  test('不直接显示配置名；「复制配置名」把它写进剪贴板', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    renderTab()
    expect(screen.queryByText('MAILAGENT_MEMORY_LAYERS')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '复制「五层记忆整理」的配置名' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('MAILAGENT_MEMORY_LAYERS'))
  })

  test('群聊多 agent 是 owner_settings 型：切换调 setLabs，且这一行不谈重启', async () => {
    renderTab()
    const row = screen.getByRole('switch', { name: '群聊多 Agent' })
    // 读回来之前开关是禁用的（不知道当前值就不让点）；读到 off 之后才可点。
    await waitFor(() => expect((row as HTMLButtonElement).disabled).toBe(false))
    expect(row.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(row)
    await waitFor(() => expect(mockSetLabs).toHaveBeenCalledWith({ groupAgents: 'on' }))
    // 🔴 热读生效 → 这一行没有 restartHint（那是 env 型的形态）。
    const helper = screen.getByText(/关掉就退回原来的/)
    expect(helper.textContent).toMatch(/不需要重启/)
    expect(helper.textContent).not.toMatch(/需重启|退出重开/)
  })

  test('记忆分层要重启后端：改完进顶部的重启横幅，页内没有单独的重启按钮', async () => {
    renderTab()
    expect(screen.queryByRole('button', { name: /重启/ })).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: '五层记忆整理' }))
    await waitFor(() =>
      expect(useRestartStore.getState().changedKeys).toEqual(['MAILAGENT_MEMORY_LAYERS'])
    )
  })

  test('技能目录要重开 App：只在这一行标注，切回原值就撤掉', async () => {
    renderTab()
    const toggle = screen.getByRole('switch', { name: '技能目录提示' })
    fireEvent.click(toggle)
    expect(await screen.findByText('重新打开 App 后生效')).toBeTruthy()
    expect(useRestartStore.getState().required).toBe(false)
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.queryByText('重新打开 App 后生效')).toBeNull())
  })

  test('保存成功在这一行显示「已保存」，不弹提示', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('switch', { name: '五层记忆整理' }))
    expect(await screen.findByText('已保存')).toBeTruthy()
    const group = screen.getByRole('switch', { name: '群聊多 Agent' })
    await waitFor(() => expect((group as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(group)
    await waitFor(() => expect(mockSetLabs).toHaveBeenCalled())
    await waitFor(() => expect(screen.getAllByText('已保存').length).toBeGreaterThan(0))
    expect(useToastStore.getState().items).toEqual([])
  })

  test('没写成：用人话报错，不登记待生效', async () => {
    envSet.mockResolvedValue({
      ok: false,
      path: '/tmp/.env',
      error: { code: 'E_WRITE', message: 'EACCES /tmp/.env' }
    })
    renderTab()
    fireEvent.click(screen.getByRole('switch', { name: '技能目录提示' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('未能切换「技能目录提示」，已恢复原状态')
    expect(String(toast.detail)).toContain('没能写入配置文件')
    expect(useRestartStore.getState().reopenKeys).toEqual([])
  })
})
