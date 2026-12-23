// @vitest-environment happy-dom
//
// 「模型服务」的撤销、乐观更新和使用提示。假服务端有状态，断言看的是它最后存下了什么。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { __resetPageDrafts } from '@shared/components/settings/parts/pageDraft'
import { ModelServicesSection } from '@shared/components/settings/providers/ModelServicesSection'
import { PrivacyMaskSection } from '@shared/components/settings/providers/PrivacyMaskSection'
import type { EnvSetResult, SecretClearResult } from '@shared/api/types'
import type {
  LlmProviderModel,
  LlmProviderSummary,
  PrivacyMaskConfigWire
} from '@shared/hooks/useLlmProviders'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { useEnvStore } from '@shared/state/env'
import { useToastStore, type Toast } from '@shared/state/toast'

const scrollToAnchorWhenReady = vi.hoisted(() => vi.fn())
vi.mock('@shared/components/settings/aiTabAnchors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/settings/aiTabAnchors')>()),
  scrollToAnchorWhenReady
}))

const local = vi.hoisted(() => ({
  clearSecret: vi.fn<(slot: string) => Promise<SecretClearResult>>(),
  setSecret: vi.fn(async () => ({})),
  envSet: vi.fn<(patch: Record<string, string | null>) => Promise<EnvSetResult>>()
}))
vi.mock('@shared/api/factory', () => ({
  makeMailApi: () => ({
    env: { set: local.envSet },
    settings: { clearSecret: local.clearSecret, setSecret: local.setSecret }
  })
}))

await i18n.changeLanguage('zh-CN')

type Write = { method: string; path: string; body: Record<string, unknown> }
let writes: Write[]
let providers: LlmProviderSummary[]
let models: LlmProviderModel[]
let privacy: PrivacyMaskConfigWire
/** 返回状态码让这次写入失败；返回 Promise 则等它放行。 */
let intercept: (write: Write) => number | undefined | Promise<void>

function provider(id: string, over: Partial<LlmProviderSummary> = {}): LlmProviderSummary {
  return {
    id,
    protocol: 'openai-compatible',
    displayName: id.toUpperCase(),
    baseUrl: 'https://relay.example.com/v1',
    headerNames: [],
    enabled: true,
    sortOrder: 0,
    hasKey: true,
    keyLast4: '1234',
    keyCount: 1,
    extraKeyLast4s: [],
    customIcon: null,
    enabledModelCount: 2,
    totalModelCount: 3,
    isDefault: id === 'default',
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

function model(id: string, over: Partial<LlmProviderModel> = {}): LlmProviderModel {
  return {
    id,
    displayName: null,
    groupName: null,
    enabled: true,
    capabilities: null,
    maxOutput: null,
    contextWindow: null,
    source: 'fetched',
    fetchedAt: null,
    ...over
  }
}

function respond(status: number, payload: object): Response {
  const outcome = status < 400 ? 'success' : 'error'
  return new Response(JSON.stringify({ status: outcome, ...payload }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function apply({ method, path, body }: Write): unknown {
  if (path === '/llm/providers/privacy-config') {
    privacy = body as unknown as PrivacyMaskConfigWire
    return { config: privacy, hits: { total: 0, byCategory: [] } }
  }
  if (path === '/llm/providers/reorder' || path === '/llm/providers/order') return {}
  const [, , , rawId, sub, action] = path.split('/')
  const id = rawId?.split('?')[0]
  if (sub?.startsWith('models')) {
    const ids = body.modelIds as string[] | undefined
    if (action === 'batch') {
      const hit = (m: LlmProviderModel): boolean => !ids || ids.includes(m.id)
      if (body.action === 'clear_unenabled_fetched') models = models.filter((m) => !hit(m))
      else models = models.map((m) => (hit(m) ? { ...m, enabled: body.action === 'enable' } : m))
      return { provider: id, models, affected: ids?.length ?? models.length }
    }
    if (method === 'DELETE') {
      const modelId = new URLSearchParams(sub.split('?')[1]).get('modelId')
      models = models.filter((m) => m.id !== modelId)
      return {}
    }
    models = models.map((m) => (m.id === body.id ? { ...m, ...body } : m))
    return {}
  }
  if (sub === 'test') return { ok: true, latencyMs: 12, error: null }
  if (method === 'DELETE') {
    providers = providers.filter((p) => p.id !== id)
    return {}
  }
  if (method === 'POST') {
    providers = [...providers, provider(String(body.id))]
    return providers.at(-1)
  }
  providers = providers.map((p) =>
    p.id !== id
      ? p
      : {
          ...p,
          ...(body.enabled !== undefined ? { enabled: body.enabled as boolean } : {}),
          ...(body.apiKey !== undefined
            ? { hasKey: body.apiKey !== null, keyLast4: body.apiKey === null ? null : '9999' }
            : {}),
          ...(body.extraApiKeys !== undefined ? { extraKeyLast4s: [] } : {})
        }
  )
  return providers.find((p) => p.id === id)
}

const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^.*?\/api(?=\/)/, '')
  const method = init?.method ?? 'GET'
  if (method === 'GET') {
    if (path === '/llm/providers') return respond(200, { data: { providers, version: 1 } })
    if (path === '/llm/providers/privacy-config')
      return respond(200, { data: { config: privacy, hits: { total: 0, byCategory: [] } } })
    if (path.includes('/models'))
      return respond(200, { data: { provider: 'x', models, fetchedNew: 0, error: null } })
    return respond(200, { data: { providerRegistryEnabled: true, enabledModels: [] } })
  }
  const write: Write = {
    method,
    path,
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
  }
  writes.push(write)
  const verdict = await intercept(write)
  if (typeof verdict === 'number')
    return respond(verdict, { error: { code: 'E_TEST', message: 'nope' } })
  return respond(200, { data: apply(write) })
})

const toasts = (): Toast[] => useToastStore.getState().items
const lastToast = (): Toast => toasts().at(-1)!
const undoLast = (): void => act(() => useToastStore.getState().runAction(lastToast().id))
const closeLast = (): void => act(() => useToastStore.getState().dismiss(lastToast().id))

const envOk = (changedKeys: string[]): EnvSetResult => ({
  ok: true,
  path: '/tmp/fake.env',
  changedKeys,
  restartRequired: true
})

function setEnv(values: Record<string, string>): void {
  useEnvStore.setState({
    state: { status: 'ready', snapshot: { values, secretKeys: [], path: '/tmp/fake.env' } }
  } as never)
}

function mount(ui: React.ReactElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

async function openDialog(name: string, tab?: '连接与安全'): Promise<HTMLElement> {
  fireEvent.click(await screen.findByLabelText(`配置 ${name}`))
  const dialog = await screen.findByRole('dialog')
  if (tab) fireEvent.click(within(dialog).getByRole('tab', { name: tab }))
  return dialog
}

beforeEach(() => {
  writes = []
  intercept = () => undefined
  providers = [provider('default'), provider('relay', { keyCount: 2, extraKeyLast4s: ['5678'] })]
  models = [model('m-a'), model('m-b'), model('m-c', { enabled: false })]
  privacy = {
    builtIn: { secret: true, id_card: true, phone: true, email: true, bank_card: true },
    customRules: [
      { id: 'r1', name: '工号', pattern: 'EMP-\\d{6}', tag: 'EMP', enabled: true },
      { id: 'r2', name: '项目号', pattern: 'PRJ-\\d{4}', tag: 'PRJ', enabled: true }
    ]
  }
  setEnv({})
  local.envSet.mockImplementation(async (patch) => envOk(Object.keys(patch)))
  local.clearSecret.mockImplementation(async () => ({
    env: envOk(['LLM_API_KEY']),
    keychain: { ok: true }
  }))
  vi.stubGlobal('fetch', fakeFetch)
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetPageDrafts()
  useToastStore.setState({ items: [] })
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('删除服务商', () => {
  test('立即从列表消失，提示写明一起删掉什么；撤销后回来，没有发出请求', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY')
    fireEvent.click(within(dialog).getByLabelText('删除 RELAY'))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('RELAY')).toBeNull()
    expect(lastToast().title).toBe('已删除「RELAY」及其 API Key 与模型列表')
    expect(lastToast().detail).toBe('一起删除 2 个 API Key 和 3 个模型。')

    undoLast()
    expect(screen.getByText('RELAY')).toBeTruthy()
    expect(writes).toEqual([])
  })

  test('窗口结束才删除；失败则放回列表并说明', async () => {
    intercept = () => 500
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY')
    fireEvent.click(within(dialog).getByLabelText('删除 RELAY'))
    closeLast()
    await waitFor(() => expect(lastToast()?.title).toBe('未能删除「RELAY」，已放回列表'))
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(['DELETE /llm/providers/relay'])
    expect(screen.getByText('RELAY')).toBeTruthy()
  })

  test('窗口内用同一个 id 新建：先删旧的再建新的，新的不会被删掉', async () => {
    providers = [provider('default'), provider('anthropic')]
    mount(<ModelServicesSection />)
    const dialog = await openDialog('ANTHROPIC', '连接与安全')
    fireEvent.click(within(dialog).getByLabelText('清除 API Key'))
    fireEvent.click(within(dialog).getByLabelText('删除 ANTHROPIC'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    const add = await screen.findByRole('dialog')
    const id = within(add).queryByDisplayValue('anthropic')
    if (!id) fireEvent.click(within(add).getByText(/高级/))
    fireEvent.change(within(add).getByPlaceholderText('小写字母开头，可含数字/-/_'), {
      target: { value: 'anthropic' }
    })
    fireEvent.click(within(add).getByText('创建'))
    await waitFor(() => expect(writes.some((w) => w.method === 'POST')).toBe(true))
    // 还没提交的清除 Key 也要赶在新建之前，不然到期时清掉的是新服务商的 Key。
    expect(writes.slice(0, 3).map((w) => w.method)).toEqual(['PATCH', 'DELETE', 'POST'])
    await waitFor(() => expect(providers.map((p) => p.id)).toEqual(['default', 'anthropic']))
  })
})

describe('清除密钥', () => {
  test('显示为未设置，撤销后恢复，没有发出请求', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(dialog).getByLabelText('清除 API Key'))
    expect(await within(dialog).findByPlaceholderText('未设置')).toBeTruthy()
    expect(lastToast().title).toBe('已清除「RELAY」的 API Key')
    undoLast()
    expect(within(dialog).getByPlaceholderText(/····1234/)).toBeTruthy()
    expect(writes).toEqual([])
  })

  test('窗口内保存新 Key：清除先提交，新 Key 留下来', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(dialog).getByLabelText('清除 API Key'))
    const input = await within(dialog).findByPlaceholderText('未设置')
    fireEvent.change(input, { target: { value: 'fake-new-key' } })
    fireEvent.blur(input)
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes.map((w) => w.body)).toEqual([{ apiKey: null }, { apiKey: 'fake-new-key' }])
    expect(await within(dialog).findByPlaceholderText(/····9999/)).toBeTruthy()
    expect(within(dialog).getByText('已保存')).toBeTruthy()
  })

  test('关掉弹窗不会丢掉清除，也不会提前提交', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(dialog).getByText('清空'))
    expect(lastToast().title).toBe('已清空 1 个备用 API Key')
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(writes).toEqual([])
    closeLast()
    await waitFor(() => expect(writes.map((w) => w.body)).toEqual([{ extraApiKeys: [] }]))
  })

  test('清除失败 → 恢复显示并说明', async () => {
    intercept = () => 500
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(dialog).getByLabelText('清除 API Key'))
    closeLast()
    await waitFor(() => expect(lastToast()?.title).toBe('未能清除「RELAY」的 API Key，已恢复'))
    expect(within(dialog).getByPlaceholderText(/····1234/)).toBeTruthy()
  })
})

describe('默认服务商的 Key 在本机还有一份', () => {
  const clearDefault = async (): Promise<HTMLElement> => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('DEFAULT', '连接与安全')
    fireEvent.click(within(dialog).getByLabelText('清除 API Key'))
    return dialog
  }

  test('两处一起清，两个请求当场发出；否则下次启动又会填回来', async () => {
    await clearDefault()
    expect(local.clearSecret).not.toHaveBeenCalled()
    flushDeferredCommits()
    expect(local.clearSecret.mock.calls).toEqual([['llmApiKey']])
    await waitFor(() => expect(writes.map((w) => w.body)).toEqual([{ apiKey: null }]))
  })

  test('撤销后两处都没动；清除别的服务商不碰本机那一份', async () => {
    const dialog = await clearDefault()
    undoLast()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    const relay = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(relay).getByLabelText('清除 API Key'))
    closeLast()
    await waitFor(() => expect(writes.map((w) => w.path)).toEqual(['/llm/providers/relay']))
    expect(local.clearSecret).not.toHaveBeenCalled()
  })

  test('本机那一份没清掉：说明留在哪里，可以重试', async () => {
    local.clearSecret.mockResolvedValueOnce({
      env: envOk(['LLM_API_KEY']),
      keychain: { ok: false, message: 'denied' }
    })
    await clearDefault()
    closeLast()
    await waitFor(() => expect(lastToast()?.title).toBe('这台电脑上还留着一份 API Key'))
    expect(lastToast().detail).toContain('系统钥匙串里的没清掉')
    expect(lastToast().action?.label).toBe('重试')
    act(() => useToastStore.getState().runAction(lastToast().id))
    await waitFor(() => expect(local.clearSecret).toHaveBeenCalledTimes(2))
  })

  test('邮件预处理在用：清除时说明会停用，重新填写后补回来', async () => {
    setEnv({ LLM_API_KEY: '***', LLM_AGENT_ENABLED: 'true', LLM_MODEL: 'relay:m-a' })
    const dialog = await clearDefault()
    expect(lastToast().detail).toContain('「AI 邮件预处理」也会停用')
    const input = await within(dialog).findByPlaceholderText('未设置')
    fireEvent.change(input, { target: { value: 'fake-new-key' } })
    fireEvent.blur(input)
    await waitFor(() => expect(local.setSecret).toHaveBeenCalledWith('llmApiKey', 'fake-new-key'))
    expect(local.clearSecret).toHaveBeenCalledTimes(1)
    expect(local.envSet.mock.calls.map(([patch]) => patch)).toEqual([
      { LLM_API_BASE: 'https://relay.example.com/v1' },
      { LLM_API_KEY: 'fake-new-key' }
    ])
  })

  test('没开邮件预处理：重新填写只存到服务商', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('DEFAULT', '连接与安全')
    const input = await within(dialog).findByPlaceholderText(/····1234/)
    fireEvent.change(input, { target: { value: 'fake-new-key' } })
    fireEvent.blur(input)
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(local.envSet).not.toHaveBeenCalled()
  })
})

describe('正在使用的服务商', () => {
  beforeEach(() => setEnv({ LLM_MODEL: 'relay:m-a', LLM_TRANSLATE_MODEL: 'relay:m-b' }))

  test('列表行写明哪些功能在用；停用后提示影响，撤销会重新启用', async () => {
    mount(<ModelServicesSection />)
    expect(await screen.findByText('正在用于：全局默认模型和翻译模型')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('启用/停用 RELAY'))
    await waitFor(() => expect(lastToast()?.title).toBe('已停用「RELAY」'))
    expect(lastToast().detail).toContain('全局默认模型和翻译模型正在使用它')
    undoLast()
    await waitFor(() =>
      expect(writes.map((w) => w.body)).toEqual([{ enabled: false }, { enabled: true }])
    )
    await waitFor(() =>
      expect(screen.getByLabelText('启用/停用 RELAY').getAttribute('aria-checked')).toBe('true')
    )
  })

  test('没有功能在用的服务商停用时不弹提示', async () => {
    setEnv({})
    mount(<ModelServicesSection />)
    fireEvent.click(await screen.findByLabelText('启用/停用 RELAY'))
    await waitFor(() => expect(providers[1].enabled).toBe(false))
    expect(toasts()).toEqual([])
  })

  test('从没选过模型时，default 服务商仍在被默认模型使用，停用要提示', async () => {
    setEnv({})
    mount(<ModelServicesSection />)
    fireEvent.click(await screen.findByLabelText('启用/停用 DEFAULT'))
    await waitFor(() => expect(lastToast()?.title).toBe('已停用「DEFAULT」'))
    expect(lastToast().detail).toContain('全局默认模型')
  })

  test('删除时写明影响；清除 Key 时，还有备用 Key 就不提示影响', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(dialog).getByLabelText('清除 API Key'))
    expect(lastToast().detail).toBeUndefined()
    fireEvent.click(await within(dialog).findByText('清空'))
    expect(lastToast().detail).toContain('清除 API Key 后这些功能会无法使用')
    fireEvent.click(within(dialog).getByLabelText('删除 RELAY'))
    expect(lastToast().detail).toContain('需要重新选择模型')
  })
})

describe('开关立刻生效', () => {
  test('请求还没返回就已经翻转；失败后恢复并说明', async () => {
    let fail = (): void => {}
    intercept = () => new Promise<void>((_, reject) => (fail = () => reject(new Error('offline'))))
    mount(<ModelServicesSection />)
    const toggle = await screen.findByLabelText('启用/停用 RELAY')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(providers[1].enabled).toBe(true)
    fail()
    await waitFor(() => expect(lastToast()?.title).toBe('未能切换「RELAY」，已恢复原状态'))
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  test('连着拨两下：按顺序发，最后一次为准', async () => {
    const release: Array<() => void> = []
    intercept = () => new Promise<void>((resolve) => release.push(resolve))
    mount(<ModelServicesSection />)
    const toggle = await screen.findByLabelText('启用/停用 RELAY')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(writes).toHaveLength(1)
    release[0]()
    await waitFor(() => expect(writes).toHaveLength(2))
    release[1]()
    await waitFor(() => expect(providers[1].enabled).toBe(true))
    expect(writes.map((w) => w.body.enabled)).toEqual([false, true])
  })
})

describe('模型列表', () => {
  test('删除模型可撤销，窗口结束才提交', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY')
    fireEvent.click(await within(dialog).findByLabelText('删除模型 m-a'))
    await waitFor(() => expect(within(dialog).queryByText('m-a')).toBeNull())
    undoLast()
    expect(await within(dialog).findByText('m-a')).toBeTruthy()
    expect(writes).toEqual([])

    fireEvent.click(within(dialog).getByLabelText('删除模型 m-a'))
    closeLast()
    await waitFor(() => expect(models.map((m) => m.id)).toEqual(['m-b', 'm-c']))
  })

  test('全部停用的撤销只恢复原来启用的那几个', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY')
    const disableAll = (await within(dialog).findByText('全部停用')) as HTMLButtonElement
    fireEvent.click(disableAll)
    await waitFor(() => expect(lastToast()?.title).toBe('已停用 2 个模型'))
    expect(models.every((m) => !m.enabled)).toBe(true)
    await waitFor(() => expect(disableAll.disabled).toBe(true))
    undoLast()
    await waitFor(() => expect(models.map((m) => m.enabled)).toEqual([true, true, false]))
  })

  test('清理未启用的模型可撤销；重新拉取之前先提交清理', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY')
    fireEvent.click(await within(dialog).findByText('清理未启用拉取项'))
    expect(lastToast().title).toBe('已清理 1 个未启用的模型')
    undoLast()
    expect(await within(dialog).findByText('m-c')).toBeTruthy()
    expect(writes).toEqual([])

    fireEvent.click(within(dialog).getByText('清理未启用拉取项'))
    fireEvent.click(within(dialog).getByText('拉取模型列表'))
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes[0].body).toEqual({ action: 'clear_unenabled_fetched', modelIds: ['m-c'] })
    expect(writes[1].path).toContain('/models/refresh')
  })
})

describe('配置脱敏规则', () => {
  test('先关弹窗，再跳到脱敏区块', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY', '连接与安全')
    fireEvent.click(within(dialog).getByText('配置脱敏规则'))
    await waitFor(() =>
      expect(scrollToAnchorWhenReady).toHaveBeenCalledWith('settings-ai-privacy-mask')
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('普通关闭不跳转', async () => {
    mount(<ModelServicesSection />)
    const dialog = await openDialog('RELAY')
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(scrollToAnchorWhenReady).not.toHaveBeenCalled()
  })
})

describe('隐私脱敏', () => {
  test('保存期间其他开关仍可用；连续关掉两项，两项都存下来，各给一条能撤销的提示', async () => {
    const release: Array<() => void> = []
    intercept = () => new Promise<void>((resolve) => release.push(resolve))
    mount(<PrivacyMaskSection />)
    const phone = await screen.findByRole('switch', { name: '手机号码' })
    const email = screen.getByRole('switch', { name: '邮箱地址' }) as HTMLButtonElement
    fireEvent.click(phone)
    await waitFor(() => expect(phone.getAttribute('aria-checked')).toBe('false'))
    expect(email.disabled).toBe(false)
    fireEvent.click(email)
    await waitFor(() => expect(email.getAttribute('aria-checked')).toBe('false'))
    release[0]()
    await waitFor(() => expect(writes).toHaveLength(2))
    release[1]()
    await waitFor(() => expect(privacy.builtIn).toMatchObject({ phone: false, email: false }))
    await waitFor(() =>
      expect(toasts().map((x) => x.title)).toEqual(['已关闭「手机号码」', '已关闭「邮箱地址」'])
    )
  })

  test('关掉内置规则后可以撤销；重新打开不弹提示', async () => {
    mount(<PrivacyMaskSection />)
    const phone = await screen.findByRole('switch', { name: '手机号码' })
    fireEvent.click(phone)
    await waitFor(() => expect(lastToast()?.title).toBe('已关闭「手机号码」'))
    expect(privacy.builtIn.phone).toBe(false)
    undoLast()
    await waitFor(() => expect(privacy.builtIn.phone).toBe(true))
    await waitFor(() => expect(phone.getAttribute('aria-checked')).toBe('true'))

    const titles = toasts().length
    fireEvent.click(screen.getByRole('switch', { name: '银行卡号' }))
    await waitFor(() => expect(privacy.builtIn.bank_card).toBe(false))
    fireEvent.click(screen.getByRole('switch', { name: '银行卡号' }))
    await waitFor(() => expect(privacy.builtIn.bank_card).toBe(true))
    expect(toasts().filter((x) => x.title === '已关闭「银行卡号」')).toHaveLength(1)
    expect(toasts().length).toBeLessThanOrEqual(titles + 1)
  })

  test('关闭某项失败后，下一次保存不会把这次关闭带进去', async () => {
    let first = true
    intercept = () => {
      if (!first) return undefined
      first = false
      return 500
    }
    mount(<PrivacyMaskSection />)
    const phone = await screen.findByRole('switch', { name: '手机号码' })
    fireEvent.click(phone)
    fireEvent.click(screen.getByRole('switch', { name: '邮箱地址' }))
    await waitFor(() => expect(writes).toHaveLength(2))
    await waitFor(() => expect(privacy.builtIn).toMatchObject({ phone: true, email: false }))
    await waitFor(() => expect(phone.getAttribute('aria-checked')).toBe('true'))
    await waitFor(() =>
      expect(toasts().map((x) => x.title)).toEqual([
        '未能切换「手机号码」，已恢复原状态',
        '已关闭「邮箱地址」'
      ])
    )
  })

  test('删除规则：窗口内规则仍然生效，撤销后回到列表', async () => {
    mount(<PrivacyMaskSection />)
    fireEvent.click(await screen.findByLabelText('删除规则 工号'))
    await waitFor(() => expect(screen.queryByText('工号')).toBeNull())
    // 窗口内改别的开关，保存的整份配置里必须还有这条规则。
    fireEvent.click(screen.getByRole('switch', { name: '项目号' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(privacy.customRules.map((r) => [r.id, r.enabled])).toEqual([
      ['r1', true],
      ['r2', false]
    ])
    undoLast()
    expect(await screen.findByText('工号')).toBeTruthy()
    expect(writes).toHaveLength(1)
  })

  test('删除规则提交后只删这一条', async () => {
    mount(<PrivacyMaskSection />)
    fireEvent.click(await screen.findByLabelText('删除规则 工号'))
    closeLast()
    await waitFor(() => expect(privacy.customRules.map((r) => r.id)).toEqual(['r2']))
  })

  test('添加规则失败时保留填好的内容', async () => {
    intercept = () => 500
    mount(<PrivacyMaskSection />)
    const name = (await screen.findByPlaceholderText('规则名称')) as HTMLInputElement
    fireEvent.change(name, { target: { value: '合同号' } })
    fireEvent.change(screen.getByPlaceholderText('EMP-\\d{6}'), { target: { value: 'CT-\\d+' } })
    fireEvent.click(screen.getByText('添加规则'))
    // 提交时停用输入框会让焦点掉到页面上。
    expect([name.disabled, name.readOnly]).toEqual([false, true])
    await screen.findByText('未添加，输入内容已保留，可以修改后重试')
    expect(name.value).toBe('合同号')
  })

  test('没添加的规则离开这一页还在；添加成功后清空', async () => {
    mount(<PrivacyMaskSection />)
    fireEvent.change(await screen.findByPlaceholderText('规则名称'), {
      target: { value: '合同号' }
    })
    fireEvent.change(screen.getByPlaceholderText('EMP-\\d{6}'), { target: { value: 'CT-\\d+' } })
    cleanup()

    mount(<PrivacyMaskSection />)
    const name = await screen.findByPlaceholderText<HTMLInputElement>('规则名称')
    expect(name.value).toBe('合同号')
    fireEvent.click(screen.getByText('添加规则'))
    await waitFor(() => expect(name.value).toBe(''))
    expect(privacy.customRules.at(-1)).toMatchObject({ name: '合同号', pattern: 'CT-\\d+' })
  })
})
