// @vitest-environment happy-dom
//
// Connectors 配置台的写入反馈：先改界面、失败退回、批量操作可撤销、失败说明，以及左栏的
// 键盘操作和 URL。后端是内存里的假接口，文案用真实的 zh-CN。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type {
  ConnectorCatalogEntry,
  ConnectorSummary,
  ConnectorToolMode,
  ConnectorToolSummary,
  ToolApprovalPrefsPayload,
  ToolApprovalTierValue
} from '@shared/api/types'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { __resetToastStore, useToastStore, type Toast } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

if (window.localStorage == null) {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear()
    }
  })
}

const router = vi.hoisted(() => ({ search: {} as Record<string, unknown>, navigate: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  useSearch: () => router.search,
  useNavigate: () => router.navigate
}))
vi.mock('@shared/components/settings/custom-ai/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/settings/custom-ai/shared')>()),
  fetchConnectorToolsEnabled: () => Promise.resolve(true)
}))
const { mailApi, chat, connector } = vi.hoisted(() => {
  const chat = {
    getToolPrefs: vi.fn(),
    setToolPref: vi.fn(),
    bulkSetToolPrefs: vi.fn(),
    applyToolPrefsPreset: vi.fn(),
    resetToolPrefs: vi.fn(),
    setSendWhitelist: vi.fn()
  }
  const connector = {
    list: vi.fn(),
    catalog: vi.fn(),
    tools: vi.fn(),
    sync: vi.fn(),
    setEnabled: vi.fn(),
    setPreprocessEnabled: vi.fn(),
    setToolMode: vi.fn(),
    bulkSetToolMode: vi.fn(),
    disconnect: vi.fn(),
    setComposioKey: vi.fn(),
    clearComposioKey: vi.fn(),
    createCustom: vi.fn()
  }
  return { mailApi: { chat, connector }, chat, connector }
})
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))

import { ConnectorsConsolePage } from '../../../src/shared/components/connectors/ConnectorsConsolePage'

// ── 假后端 ──────────────────────────────────────────────────────────────────

let tiers: Map<string, ToolApprovalTierValue | null>
let modes: Map<string, ConnectorToolMode | null>
let row: ConnectorSummary
let composioConfigured: boolean
let entries: ConnectorCatalogEntry[]

const TOOL_DEFS = [
  { toolName: 'email_draft_reply', group: 'draft', defaultTier: 'auto' as const },
  { toolName: 'calendar_event_update', group: 'calendar', defaultTier: 'ask' as const }
]
const CONNECTOR_TOOLS = [
  { name: 'notion_search', crud_type: 'read' as const },
  { name: 'notion_create_page', crud_type: 'write' as const }
]

function prefs(): ToolApprovalPrefsPayload {
  return {
    tools: TOOL_DEFS.map((def) => {
      const tier = tiers.get(def.toolName) ?? null
      return {
        ...def,
        tier,
        effectiveTier: tier ?? def.defaultTier,
        configurable: true,
        dangerAuto: false
      }
    }),
    sendWhitelist: [],
    acceptEditsPreset: ['email_draft_reply', 'calendar_event_update']
  }
}

function toolList(): ConnectorToolSummary[] {
  return CONNECTOR_TOOLS.map((def) => {
    const mode = modes.get(def.name) ?? null
    return {
      ...def,
      description: '',
      input_schema_json: null,
      output_schema_json: null,
      destructive: false,
      mode_override: mode,
      effective_mode: mode ?? (def.crud_type === 'read' ? 'auto' : 'ask'),
      orphan: false,
      first_seen_at: 0,
      last_seen_at: 0
    }
  })
}

const failure = (code: string, message = 'raw backend text'): Error =>
  Object.assign(new Error(message), { code })

/** 手动放行的请求，用来看「请求还没回来」时的界面。 */
function gate(): { wait: Promise<void>; open(): void; fail(err: Error): void } {
  let open = (): void => undefined
  let fail: (err: Error) => void = () => undefined
  const wait = new Promise<void>((resolve, reject) => {
    open = resolve
    fail = reject
  })
  return { wait, open: () => open(), fail: (err) => fail(err) }
}

beforeEach(() => {
  router.search = {}
  __resetToastStore()
  __resetDeferredCommits()
  tiers = new Map([['calendar_event_update', 'deny']])
  modes = new Map([['notion_search', 'off']])
  composioConfigured = true
  entries = []
  row = {
    connector_id: 'notion',
    display_name: 'Notion',
    server_url: 'https://mcp.example.test/mcp',
    transport: 'streamable_http',
    status: 'connected',
    enabled: true,
    preprocess_enabled: false,
    scopes: null,
    last_error: null,
    last_synced_at: null,
    credential: null,
    flow: null,
    source: 'composio',
    superseded_by_catalog: false
  }
  window.localStorage.setItem('mailagent.connectors.toolfaceNotice.v1.notion', '1')

  chat.getToolPrefs.mockImplementation(async () => prefs())
  chat.setToolPref.mockImplementation(async (name, tier) => {
    tiers.set(name, tier)
    return prefs()
  })
  chat.resetToolPrefs.mockImplementation(async () => {
    const removed = [...tiers.values()].filter((v) => v !== null).length
    tiers.clear()
    return { ...prefs(), removed }
  })
  chat.applyToolPrefsPreset.mockImplementation(async () => {
    for (const name of prefs().acceptEditsPreset) tiers.set(name, 'auto')
    return { ...prefs(), updated: 2 }
  })
  connector.list.mockImplementation(async () => [{ ...row }])
  connector.tools.mockImplementation(async () => toolList())
  connector.catalog.mockImplementation(async () => ({
    composio: { configured: composioConfigured, updated_at: 1 },
    entries,
    self_hosted_presets: []
  }))
  connector.setEnabled.mockImplementation(async (_id, enabled) => {
    row = { ...row, enabled }
    return { connector_id: 'notion', enabled }
  })
  connector.setToolMode.mockImplementation(async (_id, name, mode) => {
    modes.set(name, mode)
  })
  connector.bulkSetToolMode.mockImplementation(async (_id, mode) => {
    for (const { name } of CONNECTOR_TOOLS) modes.set(name, mode)
    return { connector_id: 'notion', mode, crud_type: null, updated: 2 }
  })
  connector.clearComposioKey.mockImplementation(async () => {
    composioConfigured = false
    return { configured: false, updated_at: null }
  })
  connector.setComposioKey.mockImplementation(async () => {
    composioConfigured = true
    return { configured: true, updated_at: 2 }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  vi.useRealTimers()
  window.localStorage.clear()
})

function renderPage(item?: string): void {
  if (item) router.search = { tab: 'connectors', item }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <ConnectorsConsolePage view={item?.startsWith('builtin:') ? 'tools' : 'connectors'} />
    </QueryClientProvider>
  )
}

const toasts = (): readonly Toast[] => useToastStore.getState().items
const lastToast = (): Toast | undefined => toasts().at(-1)

async function runToastAction(title: string): Promise<void> {
  const toast = toasts().find((x) => x.title === title)
  expect(toast?.action).toBeTruthy()
  await act(async () => {
    useToastStore.getState().runAction(toast!.id)
  })
}

/** 某个工具的三档按钮里，正按下的那个。 */
function pressed(group: HTMLElement): string | null {
  return (
    within(group)
      .getAllByRole('button')
      .find((b) => b.getAttribute('aria-pressed') === 'true')
      ?.getAttribute('aria-label') ?? null
  )
}

describe('内置工具档位', () => {
  const seg = (): Promise<HTMLElement> =>
    screen.findByRole('group', { name: '审批方式 · 起草回复' })

  test('点下去立刻变，不等接口；失败退回原来的档，提示写明是哪个工具', async () => {
    renderPage('builtin:draft')
    const group = await seg()
    const pending = gate()
    chat.setToolPref.mockImplementationOnce(() => pending.wait)

    fireEvent.click(within(group).getByRole('button', { name: '禁用' }))
    await waitFor(() => expect(pressed(group)).toBe('禁用'))

    pending.fail(failure('E_INTERNAL'))
    await waitFor(() => expect(pressed(group)).toBe('免审批'))
    expect(lastToast()?.title).toBe('没能修改「起草回复」的审批方式')
    expect(lastToast()?.detail).not.toContain('raw backend text')
  })

  test('写入之后没能重新读到档位：说明读取失败，不只显示旧的档', async () => {
    renderPage('builtin:draft')
    const group = await seg()
    chat.getToolPrefs.mockRejectedValue(failure('E_NETWORK'))
    fireEvent.click(within(group).getByRole('button', { name: '禁用' }))
    await screen.findByText('没能读取工具审批方式')

    chat.getToolPrefs.mockImplementation(async () => prefs())
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.queryByText('没能读取工具审批方式')).toBeNull())
    expect(pressed(group)).toBe('禁用')
  })

  test('重置所有内置工具：在页标题旁，撤销后每个工具回到之前的档', async () => {
    renderPage('builtin:draft')
    fireEvent.click(await screen.findByRole('button', { name: '内置工具操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '重置所有内置工具' }))
    const title = '已把 1 个工具恢复为默认审批方式'
    await waitFor(() => expect(lastToast()?.title).toBe(title))
    expect(tiers.get('calendar_event_update') ?? null).toBeNull()

    await runToastAction(title)
    await waitFor(() => expect(lastToast()?.title).toBe('已恢复 1 个工具的审批方式'))
    expect(tiers.get('calendar_event_update')).toBe('deny')
  })

  test('撤销编辑类免审批预设：原来没设过档的工具也回到「跟随默认」', async () => {
    renderPage('builtin:draft')
    fireEvent.click(await screen.findByRole('button', { name: '编辑类免审批预设' }))
    const title = '已套用编辑类免审批预设（2 个工具）'
    await waitFor(() => expect(lastToast()?.title).toBe(title))
    expect(tiers.get('email_draft_reply')).toBe('auto')

    await runToastAction(title)
    await waitFor(() => expect(lastToast()?.title).toBe('已恢复 2 个工具的审批方式'))
    expect(tiers.get('email_draft_reply')).toBeNull()
    expect(tiers.get('calendar_event_update')).toBe('deny')
  })
})

describe('外部连接', () => {
  test('启用开关立刻翻转；打开失败而服务端其实已经打开时，关回去', async () => {
    row = { ...row, enabled: false }
    renderPage('connector:notion')
    const toggle = await screen.findByRole('switch', { name: '启用此连接' })
    const pending = gate()
    connector.setEnabled.mockImplementationOnce(async () => {
      row = { ...row, enabled: true }
      await pending.wait
    })

    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))

    pending.fail(failure('E_TIMEOUT'))
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(connector.setEnabled).toHaveBeenLastCalledWith('notion', false)
    expect(row.enabled).toBe(false)
    expect(lastToast()?.title).toBe('未能切换「启用此连接」，已恢复原状态')
  })

  test('重置此连接的全部审批方式可以撤销；这期间在别处改过的不动', async () => {
    modes.set('notion_create_page', 'auto')
    renderPage('connector:notion')
    fireEvent.click(await screen.findByRole('button', { name: '重置此连接的全部审批方式' }))
    const title = '已重置 2 个工具的审批方式'
    await waitFor(() => expect(lastToast()?.title).toBe(title))

    modes.set('notion_create_page', 'ask')
    await runToastAction(title)
    await waitFor(() => expect(lastToast()?.title).toBe('已恢复 1 个工具的审批方式'))
    expect(lastToast()?.detail).toBe('1 个工具已在别处改过，保持现在的审批方式')
    expect(modes.get('notion_search')).toBe('off')
    expect(modes.get('notion_create_page')).toBe('ask')
  })

  test('同步失败：标题说清是哪一步，正文是原因，原文不进正文', async () => {
    connector.sync.mockImplementationOnce(async () => {
      row = { ...row, status: 'needs_reauth' }
      throw failure('E_CONNECTOR_NOT_CONNECTED')
    })
    renderPage('connector:notion')
    fireEvent.click(await screen.findByRole('button', { name: '同步工具' }))
    await waitFor(() => expect(lastToast()?.title).toBe('同步工具清单失败'))
    expect(lastToast()?.detail).toBe('没有可用的授权，请重新连接并完成授权。')
    // 照提示要去重新连接，按钮得跟着出现。
    await screen.findByRole('button', { name: '重新连接' })
  })

  test('最近一次错误：显示能看懂的一句，复制的原文里没有密钥', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    row = {
      ...row,
      status: 'error',
      last_error: 'ConnectorError: request timed out, Authorization: Bearer fake-token-12345'
    }
    renderPage('connector:notion')
    await screen.findByText(/最近一次错误：等待服务响应超时/)
    expect(document.body.textContent).not.toContain('ConnectorError')
    fireEvent.click(screen.getByRole('button', { name: '复制详情' }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0][0]).toContain('request timed out')
    expect(writeText.mock.calls[0][0]).not.toContain('fake-token-12345')
  })
})

const gmail: ConnectorCatalogEntry = {
  connector_id: 'gmail',
  display_name: 'Gmail',
  track: 'composio',
  server_url: null,
  description_key: 'settings.connectors.catalog.desc.gmail',
  category: 'work',
  logo_text: 'G',
  logo_color: '#111111',
  toolkits: [],
  tool_count: 1,
  configured: false,
  superseded: false
}

describe('Composio API Key', () => {
  test('清除 Key：界面先变成未配置，说明影响几个连接；撤销后 Key 一直都在', async () => {
    renderPage('composio')
    fireEvent.click(await screen.findByRole('button', { name: '清除 Key' }))
    expect(screen.queryByRole('button', { name: '清除 Key' })).toBeNull()
    const toast = lastToast()
    expect(toast?.title).toBe('已清除 Composio API Key')
    expect(toast?.detail).toContain('1 个经 Composio 的连接将无法使用')

    await runToastAction('已清除 Composio API Key')
    await screen.findByRole('button', { name: '清除 Key' })
    expect(connector.clearComposioKey).not.toHaveBeenCalled()
  })

  test('窗口结束才真正清除；清除失败时说明 Key 仍在使用', async () => {
    connector.clearComposioKey.mockRejectedValueOnce(failure('E_INTERNAL'))
    renderPage('composio')
    fireEvent.click(await screen.findByRole('button', { name: '清除 Key' }))
    expect(connector.clearComposioKey).not.toHaveBeenCalled()
    act(() => useToastStore.getState().dismiss(lastToast()!.id))
    await waitFor(() => expect(lastToast()?.title).toBe('没能清除 Composio API Key，它仍在使用中'))
    await screen.findByRole('button', { name: '清除 Key' })
  })

  test('窗口里又保存了新 Key：先落实清除再保存，新 Key 不会被一起清掉', async () => {
    renderPage('composio')
    fireEvent.click(await screen.findByRole('button', { name: '清除 Key' }))
    fireEvent.change(screen.getByLabelText('Composio API Key'), { target: { value: 'fake-new' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(connector.setComposioKey).toHaveBeenCalledWith('fake-new'))
    expect(connector.clearComposioKey.mock.invocationCallOrder[0]).toBeLessThan(
      connector.setComposioKey.mock.invocationCallOrder[0]
    )
    await screen.findByRole('button', { name: '清除 Key' })
    expect(composioConfigured).toBe(true)
  })

  test('清除还没落实时，目录里的 Composio 服务也不能连接', async () => {
    entries = [gmail]
    renderPage('composio')
    fireEvent.click(await screen.findByRole('button', { name: '清除 Key' }))
    fireEvent.click(screen.getByRole('option', { name: /Gmail/ }))
    const connect = await screen.findByRole('button', { name: '连接' })
    expect((connect as HTMLButtonElement).disabled).toBe(true)
  })

  test('自定义 MCP 的指引：桌面端指向左侧入口，网页版说明要去桌面端', async () => {
    renderPage('composio')
    await screen.findByText(/请用左侧的「添加自定义 MCP」/)
    cleanup()
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    renderPage('composio')
    await screen.findByText(/可以在桌面端添加自定义 MCP/)
  })
})

describe('左栏', () => {
  test('只有一个 Tab 停留点；方向键移动、选中并写回 URL，仍留在这一页', async () => {
    entries = [gmail, { ...gmail, connector_id: 'slack', display_name: 'Slack' }]
    router.search = { tab: 'connectors', section: 'connectors' }
    renderPage()
    await screen.findByRole('option', { name: /Slack/ })
    const rows = screen.getAllByRole('option')
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1])

    rows[0].focus()
    fireEvent.keyDown(rows[0], { key: 'End' })
    expect(document.activeElement).toBe(rows[3])
    expect(rows[3].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(rows[3], { key: 'ArrowUp' })
    expect(rows[2].getAttribute('aria-selected')).toBe('true')
    expect(rows.filter((r) => r.tabIndex === 0)).toEqual([rows[2]])

    const call = router.navigate.mock.lastCall?.[0]
    expect(call).toEqual({
      to: '/settings',
      search: { tab: 'connectors', section: 'connectors', item: 'catalog:slack' },
      replace: true
    })

    // 带修饰键的组合留给全局快捷键。
    fireEvent.keyDown(rows[2], { key: 'ArrowUp', metaKey: true })
    expect(rows[2].getAttribute('aria-selected')).toBe('true')
  })
})
