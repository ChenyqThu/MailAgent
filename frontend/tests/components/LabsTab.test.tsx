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
  test('渲染 warn 条、三个实验开关与页尾高级折叠区', () => {
    renderTab()

    expect(screen.getByText(/实验性功能可能不稳定/)).toBeTruthy()
    expect(screen.getByText('实验功能')).toBeTruthy()
    expect(screen.queryByText('群聊多 Agent')).toBeNull()
    expect(screen.queryByText('外部服务连接器')).toBeNull()
    expect(screen.getByText('技能目录提示')).toBeTruthy()
    expect(screen.getByText('五层记忆整理')).toBeTruthy()
    expect(screen.getByText('AG-UI 协议镜像')).toBeTruthy()
    expect(screen.queryByText('事项')).toBeNull()
    expect(screen.queryByText('通讯录')).toBeNull()
    expect(screen.getAllByRole('switch')).toHaveLength(3)
    const disclosure = screen.getByRole('button', { name: /高级实验/ })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('switch')).toHaveLength(3)
  })

  test('不直接显示配置名；「复制配置名」把它写进剪贴板', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    renderTab()
    expect(screen.queryByText('MAILAGENT_MEMORY_LAYERS')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '复制「五层记忆整理」的配置名' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('MAILAGENT_MEMORY_LAYERS'))
  })

  test('保存成功在这一行显示「已保存」，不弹提示', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('switch', { name: '五层记忆整理' }))
    expect(await screen.findByText('已保存')).toBeTruthy()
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
