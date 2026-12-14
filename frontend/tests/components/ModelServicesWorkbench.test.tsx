// @vitest-environment happy-dom
//
// Phase 1 — Magpie-grade Master-Detail Provider Workbench + AddProviderDialog + Rich ModelSelect.

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { ModelSelect } from '@shared/components/providers/ModelSelect'
import { ModelServicesSection } from '@shared/components/settings/providers/ModelServicesSection'
import type { LlmProviderSummary } from '@shared/hooks/useLlmProviders'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { useCommandContext } from '@shared/state/command-context'

vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

const mockFetchCalls: Array<{ url: string; method: string; body?: unknown }> = []

const PROVIDERS: LlmProviderSummary[] = [
  {
    id: 'default',
    protocol: 'anthropic',
    displayName: 'Anthropic 主网关',
    baseUrl: 'https://api.anthropic.com',
    headerNames: ['X-Secret-A', 'X-Secret-B'],
    enabled: true,
    sortOrder: 0,
    hasKey: true,
    keyLast4: '1234',
    keyCount: 2,
    extraKeyLast4s: ['5678'],
    customIcon: null,
    enabledModelCount: 1,
    totalModelCount: 2,
    isDefault: true,
    createdAt: 1000,
    updatedAt: 1000
  },
  {
    id: 'dashscope',
    protocol: 'openai-compatible',
    displayName: '通义千问中转',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    headerNames: [],
    enabled: true,
    sortOrder: 1,
    hasKey: true,
    keyLast4: '9999',
    keyCount: 1,
    extraKeyLast4s: [],
    customIcon: null,
    enabledModelCount: 1,
    totalModelCount: 1,
    isDefault: false,
    createdAt: 1001,
    updatedAt: 1001
  }
]

const stubFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const body = init?.body ? JSON.parse(String(init.body)) : undefined
  mockFetchCalls.push({ url, method, body })

  let data: unknown = {}
  if (url.endsWith('/llm/providers') && method === 'GET') {
    data = { providers: PROVIDERS, version: 1 }
  } else if (url.includes('/models') && method === 'GET') {
    data = {
      provider: url.includes('/dashscope/') ? 'dashscope' : 'default',
      models: url.includes('/dashscope/')
        ? [
            {
              id: 'qwen-max',
              displayName: null,
              groupName: null,
              enabled: true,
              capabilities: null,
              maxOutput: null,
              contextWindow: null,
              source: 'manual',
              fetchedAt: null
            }
          ]
        : [
            {
              id: 'claude-sonnet-4-6',
              displayName: null,
              groupName: null,
              enabled: true,
              capabilities: null,
              maxOutput: null,
              contextWindow: null,
              source: 'fetched',
              fetchedAt: null
            }
          ],
      fetchedNew: 0,
      error: null
    }
  } else if (url.endsWith('/llm/providers/probe')) {
    data = { ok: true, latencyMs: 42, error: null }
  } else if (method === 'PATCH') {
    data = { ...PROVIDERS[0], headerNames: ['X-Secret-B'] }
  }

  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: 'success', data }),
    json: async () => ({ status: 'success', data })
  } as unknown as Response
})

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  vi.stubGlobal('fetch', stubFetch)
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  vi.unstubAllGlobals()
  mockFetchCalls.length = 0
  stubFetch.mockClear()
})

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

describe('ModelServicesSection 纵向列表 + 配置弹窗工作台', () => {
  test('纵向列表打开配置弹窗 + 连接与安全 Tab 增量删除 Header + 多 Key 池提交', async () => {
    wrap(<ModelServicesSection />)

    // 纵向列表渲染两家 provider，默认未弹窗
    expect(await screen.findByText('Anthropic 主网关')).toBeTruthy()
    expect(screen.getByText('通义千问中转')).toBeTruthy()

    // 点开第一家 provider 的配置弹窗并切换到「连接与安全」
    fireEvent.click(screen.getByLabelText('配置 Anthropic 主网关'))
    const dialog1 = await screen.findByRole('dialog')
    fireEvent.click(within(dialog1).getByRole('tab', { name: '连接与安全' }))

    expect(within(dialog1).getByDisplayValue('https://api.anthropic.com')).toBeTruthy()
    expect(within(dialog1).getByText('X-Secret-A')).toBeTruthy()
    expect(within(dialog1).getByText('X-Secret-B')).toBeTruthy()

    // 单击删除 X-Secret-A，撤销窗口结束 → PATCH headerPatch { 'X-Secret-A': null }（无需重填 X-Secret-B）
    fireEvent.click(within(dialog1).getByLabelText('删除请求头 X-Secret-A'))
    expect(mockFetchCalls.some((c) => c.method === 'PATCH')).toBe(false)
    flushDeferredCommits()
    await waitFor(() => {
      const patchCall = mockFetchCalls.find(
        (c) => c.method === 'PATCH' && c.url.includes('/llm/providers/default')
      )
      expect(patchCall?.body).toEqual({ headerPatch: { 'X-Secret-A': null } })
    })

    // 修改备用 Key 池并点击保存 → PATCH extraApiKeys
    const poolTextarea = within(dialog1).getByPlaceholderText(/每行一个备用 API Key/)
    fireEvent.change(poolTextarea, { target: { value: 'sk-spare-1\nsk-spare-2' } })
    fireEvent.click(within(dialog1).getByText('保存备用 API Key'))
    await waitFor(() => {
      const poolPatch = mockFetchCalls.find(
        (c) =>
          c.method === 'PATCH' &&
          (c.body as { extraApiKeys?: string[] } | undefined)?.extraApiKeys !== undefined
      )
      expect(poolPatch?.body).toEqual({ extraApiKeys: ['sk-spare-1', 'sk-spare-2'] })
    })
    // 保存成功在原地说「已保存」，不弹提示。
    expect(await within(dialog1).findByText('已保存')).toBeTruthy()
    const { toastSuccess } = await import('@shared/state/toast')
    expect(toastSuccess).not.toHaveBeenCalled()

    // 关闭第一个弹窗 → 点开第二家 provider → 切换到连接与安全检查 API 地址
    fireEvent.click(within(dialog1).getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByLabelText('配置 通义千问中转'))
    const dialog2 = await screen.findByRole('dialog')
    fireEvent.click(within(dialog2).getByRole('tab', { name: '连接与安全' }))
    expect(
      await within(dialog2).findByDisplayValue('https://dashscope.aliyuncs.com/compatible-mode/v1')
    ).toBeTruthy()
  })

  test('AddProviderDialog 本地模板选择 + 先测后存 (/probe)', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')

    fireEvent.click(screen.getAllByText('添加')[0])
    expect(await screen.findByText('添加服务商')).toBeTruthy()

    // 切换到「本地」分类，选 Ollama（本地）
    fireEvent.click(screen.getByText('本地'))
    fireEvent.click(screen.getByText('Ollama（本地）'))

    fireEvent.click(within(screen.getByRole('dialog')).getByText('测试连接'))
    await waitFor(() => {
      const probe = mockFetchCalls.find((c) => c.url.endsWith('/llm/providers/probe'))
      expect(probe?.body).toMatchObject({
        protocol: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1'
      })
    })
    expect(await screen.findByText('连接正常（42ms）')).toBeTruthy()

    // 改了地址或 API Key，上次的「连接正常」就不再作数。
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('API 地址'), {
      target: { value: 'http://127.0.0.1:9999/v1' }
    })
    expect(screen.queryByText('连接正常（42ms）')).toBeNull()
  })

  test('AddProviderDialog：关掉再打开，回到默认模板，不停在上次选的模板和地址上', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    fireEvent.click(screen.getAllByText('添加')[0])
    let dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('本地'))
    fireEvent.click(within(dialog).getByText('Ollama（本地）'))
    expect((within(dialog).getByLabelText('API 地址') as HTMLInputElement).value).toBe(
      'http://127.0.0.1:11434/v1'
    )
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(screen.getAllByText('添加')[0])
    dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByLabelText('API 地址') as HTMLInputElement).value).toBe('')
    expect((within(dialog).getByLabelText('名称') as HTMLInputElement).value).toBe('Anthropic')
    expect(within(dialog).getByText('全部').closest('button')?.getAttribute('aria-pressed')).toBe(
      'true'
    )
  })

  test('AddProviderDialog：ID 不合法时，收起高级区也能看到「创建」为什么不能点', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    fireEvent.click(screen.getAllByText('添加')[0])
    const dialog = await screen.findByRole('dialog')
    const toggle = within(dialog).getByRole('button', { name: /高级/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.change(within(dialog).getByLabelText('ID'), { target: { value: '9bad' } })
    fireEvent.click(toggle)
    const submit = within(dialog).getByRole('button', { name: '创建' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    const hint = within(dialog).getByText(/ID 需以小写字母开头/)
    expect(submit.getAttribute('aria-describedby')).toBe(hint.id)
  })
})

describe('AddProviderDialog：ID 与已有服务商重复', () => {
  async function openAdvanced(): Promise<HTMLElement> {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    fireEvent.click(screen.getAllByText('添加')[0])
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /高级/ }))
    return dialog
  }

  test('填了已有的 ID：当场说明，「创建」不能点', async () => {
    const dialog = await openAdvanced()
    fireEvent.change(within(dialog).getByLabelText('ID'), { target: { value: 'dashscope' } })
    expect(within(dialog).getByText('已有服务商用了这个 ID，请换一个')).toBeTruthy()
    const submit = within(dialog).getByRole('button', { name: '创建' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
  })

  test('后台说 ID 被占用：展开高级区指出 ID，不弹「提交的内容有误」', async () => {
    const dialog = await openAdvanced()
    fireEvent.change(within(dialog).getByLabelText('ID'), { target: { value: 'fresh-id' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /高级/ }))
    stubFetch.mockImplementationOnce(async (input, init) => {
      mockFetchCalls.push({ url: String(input), method: init?.method ?? 'GET' })
      const body = {
        status: 'error',
        error: { code: 'E_CONFLICT', message: "provider id already exists: 'fresh-id'" }
      }
      return {
        ok: false,
        status: 409,
        text: async () => JSON.stringify(body),
        json: async () => body
      } as unknown as Response
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    expect(await within(dialog).findByText('已有服务商用了这个 ID，请换一个')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: /高级/ }).getAttribute('aria-expanded')).toBe(
      'true'
    )
    expect(screen.queryByText('提交的内容有误')).toBeNull()
  })
})

describe('ModelServicesSection ⌘K 与键盘', () => {
  const palette = () => useCommandContext.getState().registrations
  const runCommand = (label: string): void => {
    const cmd = palette()
      .flatMap((r) => r.commands)
      .find((c) => c.label === label)
    expect(cmd, label).toBeTruthy()
    act(() => void cmd!.run())
  }

  test('⌘K 里有「添加服务商」，运行后打开添加弹窗', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    expect(palette().map((r) => r.title)).toContain('模型服务商')
    runCommand('添加服务商')
    expect(await screen.findByText('添加服务商', { selector: 'h2' })).toBeTruthy()
  })

  test('打开某个服务商后，⌘K 里有「测试连接」，标题点名是哪个服务商', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    fireEvent.click(screen.getByLabelText('配置 Anthropic 主网关'))
    await screen.findByRole('dialog')
    expect(palette().map((r) => r.title)).toContain('这个服务商 · Anthropic 主网关')
    runCommand('测试连接')
    await waitFor(() =>
      expect(
        mockFetchCalls.some(
          (c) => c.method === 'POST' && c.url.includes('/llm/providers/default/test')
        )
      ).toBe(true)
    )
  })

  test('名称和 API 地址输入框有可读名称；保存期间只读而不是禁用，焦点不丢', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    fireEvent.click(screen.getByLabelText('配置 Anthropic 主网关'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('tab', { name: '连接与安全' }))
    const name = within(dialog).getByLabelText('名称') as HTMLInputElement
    const url = within(dialog).getByLabelText('API 地址') as HTMLInputElement
    expect(url.value).toBe('https://api.anthropic.com')
    name.focus()
    fireEvent.change(name, { target: { value: 'Anthropic 新名字' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(name.disabled).toBe(false)
    expect(name.readOnly).toBe(true)
    expect(document.activeElement).toBe(name)
    await waitFor(() => expect(name.readOnly).toBe(false))
  })

  test('添加请求头：保存期间这一行不消失、只读，焦点不丢；备用 API Key 和请求头输入框有可读名称', async () => {
    wrap(<ModelServicesSection />)
    await screen.findByText('Anthropic 主网关')
    fireEvent.click(screen.getByLabelText('配置 Anthropic 主网关'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('tab', { name: '连接与安全' }))
    // 这个服务商已有备用 API Key 和请求头，两个折叠区默认展开。
    expect(within(dialog).getByRole('textbox', { name: '备用 API Key' })).toBeTruthy()
    const key = within(dialog).getByLabelText('请求头名称') as HTMLInputElement
    const value = within(dialog).getByLabelText('值') as HTMLInputElement
    fireEvent.change(key, { target: { value: 'x-team' } })
    fireEvent.change(value, { target: { value: 'secret-value' } })
    const add = within(dialog).getByRole('button', { name: '添加' })
    add.focus()
    fireEvent.click(add)
    expect(within(dialog).getByLabelText('请求头名称')).toBe(key)
    expect(key.readOnly).toBe(true)
    expect(document.activeElement).toBe(add)
    await waitFor(() => expect(key.readOnly).toBe(false))
  })
})

describe('ModelSelect 富模型选择器', () => {
  test('按人类 provider.displayName 分组 + 搜索过滤 + 回传完整 providerRef', () => {
    const onChange = vi.fn()
    const models = [
      'claude-sonnet-4-6',
      'dashscope:qwen-max',
      'dashscope:m2',
      'dashscope:m3',
      'dashscope:m4',
      'dashscope:m5',
      'dashscope:m6',
      'dashscope:m7'
    ]
    wrap(
      <ModelSelect
        value="claude-sonnet-4-6"
        onValueChange={onChange}
        models={models}
        providers={PROVIDERS}
        ariaLabel="选择模型"
      />
    )

    fireEvent.click(screen.getByLabelText('选择模型'))
    // 人类名称组标题而非裸 slug 'dashscope'
    expect(screen.getByText('通义千问中转')).toBeTruthy()
    expect(screen.getByText('Anthropic 主网关')).toBeTruthy()

    // >=8 个模型自动展示搜索框并可过滤（按 wire id 搜 'qwen-max'，命中目录显示名 Qwen Max）
    const searchInput = screen.getByPlaceholderText('搜索模型或服务商…')
    fireEvent.change(searchInput, { target: { value: 'qwen-max' } })
    fireEvent.click(screen.getByText(/Qwen/i))
    expect(onChange).toHaveBeenCalledWith('dashscope:qwen-max')
  })
})
