// @vitest-environment happy-dom
//
// CustomMcpDialog — 三档传输（streamable_http / sse / stdio）创建、校验、编辑回显与双语对齐。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

import type { ConnectorSummary } from '../../../src/shared/api/types'

const { connectorApi, toastSuccess, toastError } = vi.hoisted(() => ({
  connectorApi: {
    createCustom: vi.fn(),
    updateCustom: vi.fn(),
    sync: vi.fn()
  },
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ connector: connectorApi })
}))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastSuccess,
  toastError
}))

import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import enCommon from '../../../src/shared/i18n/locales/en-US'
import zhCommon from '../../../src/shared/i18n/locales/zh-CN'
import { CustomMcpDialog } from '../../../src/shared/components/connectors/CustomMcpDialog'

await i18n.changeLanguage('zh-CN')

function renderDialog(initialConnector?: ConnectorSummary | null, onSaved = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const onOpenChange = vi.fn()
  render(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(CustomMcpDialog, {
        open: true,
        onOpenChange,
        initialConnector,
        onSaved
      })
    )
  )
  return { onOpenChange, onSaved }
}

function makeCustomSse(over: Partial<ConnectorSummary> = {}): ConnectorSummary {
  return {
    connector_id: 'legacy-sse',
    display_name: 'Legacy SSE Server',
    transport: 'sse',
    server_url: 'https://legacy.example.test/sse',
    status: 'connected',
    enabled: true,
    preprocess_enabled: false,
    scopes: null,
    last_error: null,
    last_synced_at: null,
    credential: null,
    flow: null,
    source: 'custom_mcp',
    superseded_by_catalog: false,
    is_custom: true,
    custom_header_names: ['Authorization'],
    stdio_command: null,
    stdio_env_keys: [],
    ...over
  }
}

beforeEach(() => {
  __resetToastStore()
  connectorApi.createCustom.mockResolvedValue(makeCustomSse())
  connectorApi.updateCustom.mockResolvedValue(makeCustomSse())
  connectorApi.sync.mockResolvedValue({
    connector_id: 'legacy-sse',
    total: 1,
    inserted: 1,
    updated: 0,
    orphaned: 0
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('CustomMcpDialog — SSE 传输支持', () => {
  test('创建模式支持选择 HTTP + SSE，校验 URL 并携带 headers 落库', async () => {
    const { onSaved } = renderDialog()

    fireEvent.click(screen.getByRole('button', { name: 'HTTP + SSE' }))
    expect(screen.getByPlaceholderText('https://mcp.example.com/sse')).toBeTruthy()
    expect(screen.queryByPlaceholderText('npx')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('如：GitHub Enterprise / 本地文件系统'), {
      target: { value: 'Legacy SSE Server' }
    })

    // 未填 URL 时拒绝提交并提示
    fireEvent.click(screen.getByRole('button', { name: '创建连接' }))
    expect(await screen.findByText('请填写 MCP 端点 URL')).toBeTruthy()
    expect(connectorApi.createCustom).not.toHaveBeenCalled()

    fireEvent.change(screen.getByPlaceholderText('https://mcp.example.com/sse'), {
      target: { value: ' https://legacy.example.test/sse ' }
    })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.change(screen.getByPlaceholderText('Authorization'), {
      target: { value: 'Authorization' }
    })
    fireEvent.change(screen.getByPlaceholderText('Bearer ...'), {
      target: { value: 'Bearer tok_123' }
    })

    fireEvent.click(screen.getByRole('button', { name: '创建连接' }))

    await waitFor(() =>
      expect(connectorApi.createCustom).toHaveBeenCalledWith({
        connector_id: 'legacy-sse-server',
        display_name: 'Legacy SSE Server',
        transport: 'sse',
        server_url: 'https://legacy.example.test/sse',
        headers: { Authorization: 'Bearer tok_123' }
      })
    )
    expect(onSaved).toHaveBeenCalledWith('legacy-sse')
  })

  test('编辑模式打开 SSE 连接器时保留 sse 传输（不折叠成 streamable_http）', async () => {
    renderDialog(makeCustomSse())

    const sseButton = screen.getByRole('button', { name: 'HTTP + SSE' })
    const httpButton = screen.getByRole('button', { name: 'Streamable HTTP' })
    expect(sseButton.getAttribute('aria-pressed')).toBe('true')
    expect(httpButton.getAttribute('aria-pressed')).toBe('false')

    const urlInput = screen.getByPlaceholderText('https://mcp.example.com/sse') as HTMLInputElement
    expect(urlInput.value).toBe('https://legacy.example.test/sse')
    expect(screen.getByText('已配置加密键：Authorization')).toBeTruthy()

    fireEvent.change(urlInput, { target: { value: 'https://legacy.example.test/v2/sse' } })
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }))

    await waitFor(() =>
      expect(connectorApi.updateCustom).toHaveBeenCalledWith('legacy-sse', {
        display_name: 'Legacy SSE Server',
        transport: 'sse',
        server_url: 'https://legacy.example.test/v2/sse'
      })
    )
  })

  test('在三种传输间切换 cleanly 切换表单字段', () => {
    renderDialog()

    fireEvent.click(screen.getByRole('button', { name: '本机进程（stdio）' }))
    expect(screen.getByPlaceholderText('npx')).toBeTruthy()
    expect(screen.queryByPlaceholderText('https://mcp.example.com/mcp')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'HTTP + SSE' }))
    expect(screen.getByPlaceholderText('https://mcp.example.com/sse')).toBeTruthy()
    expect(screen.queryByPlaceholderText('npx')).toBeNull()
  })

  test('zh-CN 与 en-US settings.connectors.custom 键集合严格对齐', () => {
    const zhKeys = Object.keys(zhCommon.settings.connectors.custom).sort()
    const enKeys = Object.keys(enCommon.settings.connectors.custom).sort()
    expect(zhKeys).toEqual(enKeys)
    expect(zhKeys).toContain('transportSse')
    expect(zhKeys).toContain('badgeSse')
  })
})

describe('CustomMcpDialog — 字段校验', () => {
  test('提交时一次标出所有问题，并把焦点放到第一个出错的字段', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: '创建连接' }))
    const name = screen.getByLabelText('显示名称')
    const url = screen.getByLabelText('MCP 端点 URL')
    expect(document.activeElement).toBe(name)
    for (const [input, message] of [
      [name, '请填写显示名称'],
      [screen.getByLabelText('连接器 ID'), /ID 须为/],
      [url, '请填写 MCP 端点 URL']
    ] as const) {
      expect(input.getAttribute('aria-invalid')).toBe('true')
      const error = screen.getByText(message)
      expect(input.getAttribute('aria-describedby')).toBe(error.id)
    }
    expect(connectorApi.createCustom).not.toHaveBeenCalled()
  })

  test.each([
    ['http://mcp.example.test/mcp', false],
    ['ftp://localhost/mcp', false],
    ['https:mcp.example.test', false],
    ['http://localhost.example.test/mcp', false],
    ['https://mcp.example.test/mcp', true],
    ['http://localhost:3000/mcp', true],
    ['http://127.0.0.1:3000/mcp', true],
    ['http://[::1]:3000/mcp', true]
  ])('离开地址框时校验 %s → %s', (value, valid) => {
    renderDialog()
    const url = screen.getByLabelText('MCP 端点 URL')
    fireEvent.blur(url)
    expect(url.getAttribute('aria-invalid')).toBe('false')
    fireEvent.change(url, { target: { value } })
    fireEvent.blur(url)
    expect(url.getAttribute('aria-invalid')).toBe(String(!valid))
    // 再次输入时先收起说明，等离开再判断。
    fireEvent.change(url, { target: { value: `${value}x` } })
    expect(url.getAttribute('aria-invalid')).toBe('false')
  })

  test('传输方式按钮报出当前选中的是哪一个', () => {
    renderDialog()
    const sse = screen.getByRole('button', { name: 'HTTP + SSE' })
    expect(sse.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(sse)
    expect(sse.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('CustomMcpDialog — 保存后的结果', () => {
  function fillAndSubmit(): void {
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'Demo' } })
    fireEvent.change(screen.getByLabelText('MCP 端点 URL'), {
      target: { value: 'https://mcp.example.test/mcp' }
    })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.change(screen.getByPlaceholderText('Authorization'), {
      target: { value: 'X-Internal' }
    })
    fireEvent.change(screen.getByPlaceholderText('Bearer ...'), {
      target: { value: 'plain-fake-secret' }
    })
    fireEvent.click(screen.getByRole('button', { name: '创建连接' }))
  }

  test('存下了但没同步成：只有一条提示，附「重试同步」，复制的详情里没有请求头的值', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    connectorApi.sync.mockRejectedValueOnce(
      Object.assign(new Error('rejected plain-fake-secret'), { code: 'E_CONNECTOR_TIMEOUT' })
    )
    const { onSaved } = renderDialog()
    fillAndSubmit()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('legacy-sse'))

    const toasts = useToastStore.getState().items
    expect(toasts).toHaveLength(1)
    expect(toasts[0].title).toBe('已保存「Demo」，但没能同步工具清单')
    expect(toasts[0].detail).toBe('等待服务响应超时，请稍后重试。')
    expect(toastSuccess).not.toHaveBeenCalled()

    toasts[0].secondaryAction?.onClick()
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0][0]).toContain('E_CONNECTOR_TIMEOUT')
    expect(writeText.mock.calls[0][0]).not.toContain('plain-fake-secret')

    expect(toasts[0].action?.label).toBe('重试同步')
    toasts[0].action?.onClick()
    await waitFor(() => expect(connectorApi.sync).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('同步完成：新增 1·更新 0·失效 0'))
  })

  test('ID 已被占用：说清楚原因，表单留着', async () => {
    connectorApi.createCustom.mockRejectedValueOnce(
      Object.assign(new Error('connector exists'), { code: 'E_CONFLICT' })
    )
    const { onOpenChange } = renderDialog()
    fillAndSubmit()
    await screen.findByText('这个连接器 ID 已被占用，请换一个。')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByText('connector exists')).toBeNull()
  })
})
