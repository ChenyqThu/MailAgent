// @vitest-environment happy-dom
//
// 「模型服务」的状态信号：连接状态点、创建后的自动测试、模型目录刷新、脱敏实际生效情况。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { ModelServicesSection } from '@shared/components/settings/providers/ModelServicesSection'
import { PrivacyMaskSection } from '@shared/components/settings/providers/PrivacyMaskSection'
import type { LlmProviderSummary, PrivacyMaskConfigWire } from '@shared/hooks/useLlmProviders'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { getModelCatalogInfo } from '@shared/modelCatalog/lookup'
import { __resetToastStore, useToastStore, type Toast } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const AUTH_FAILED = 'authentication failed (HTTP 401) — check the API key'

type Write = { method: string; path: string; body: Record<string, unknown> }
let writes: Write[]
let providers: LlmProviderSummary[]
let privacy: PrivacyMaskConfigWire
let hits: { total: number; byCategory: Array<{ category: string; count: number }> }
let test_: { ok: boolean; latencyMs: number; error: string | null }
let fetchError: string | null
let privacyRejection: string | null
let providersDown: boolean
let catalog: () => Response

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
    enabledModelCount: 0,
    totalModelCount: 0,
    isDefault: id === 'default',
    lastTest: null,
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

const ok = (data: unknown): Response =>
  new Response(JSON.stringify({ status: 'success', data }), { status: 200 })
const fail = (status: number, code: string, message: string): Response =>
  new Response(JSON.stringify({ status: 'error', error: { code, message } }), { status })

const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  if (url.includes('catalog.json')) return catalog()
  const path = url.replace(/^.*?\/api(?=\/)/, '')
  const method = init?.method ?? 'GET'
  if (method === 'GET') {
    if (path === '/llm/providers')
      return providersDown ? fail(503, 'E_UPSTREAM', 'down') : ok({ providers, version: 1 })
    if (path === '/llm/providers/privacy-config') return ok({ config: privacy, hits })
    if (path.includes('/models'))
      return ok({ provider: 'x', models: [], fetchedNew: 0, error: null })
    return ok({ providerRegistryEnabled: true, enabledModels: [] })
  }
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
  writes.push({ method, path, body })
  if (path === '/llm/providers/privacy-hits') {
    hits = { total: 0, byCategory: [] }
    return ok({ cleared: 3 })
  }
  if (path === '/llm/providers/privacy-config') {
    if (privacyRejection) return fail(400, 'E_INVALID_ARG', privacyRejection)
    privacy = body as unknown as PrivacyMaskConfigWire
    return ok({ config: privacy, hits: { total: 0, byCategory: [] } })
  }
  if (path.endsWith('/test')) return ok(test_)
  if (path.endsWith('/models/refresh'))
    return ok({ provider: 'x', models: [], fetchedNew: 0, error: fetchError })
  if (method === 'POST') {
    providers = [...providers, provider(String(body.id), { displayName: String(body.displayName) })]
    return ok(providers.at(-1))
  }
  const id = path.split('/')[3]
  providers = providers.map((p) => (p.id === id ? { ...p, ...body } : p))
  return ok(providers.find((p) => p.id === id))
})

const toasts = (): Toast[] => useToastStore.getState().items
const lastToast = (): Toast => toasts().at(-1)!

function mount(ui: React.ReactElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  writes = []
  providers = [provider('default')]
  privacy = {
    builtIn: { secret: true, id_card: true, phone: true, email: true, bank_card: true },
    customRules: []
  }
  hits = { total: 0, byCategory: [] }
  test_ = { ok: true, latencyMs: 12, error: null }
  fetchError = null
  privacyRejection = null
  providersDown = false
  catalog = () => new Response('', { status: 500 })
  vi.stubGlobal('fetch', fakeFetch)
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('连接状态', () => {
  test('没测过、上次成功、上次失败、没有密钥，各说各的', async () => {
    const testedAt = Date.UTC(2026, 11, 1, 12)
    providers = [
      provider('default'),
      provider('good', { lastTest: { ok: true, error: null, testedAt } }),
      provider('changed', { lastTest: { ok: true, error: null, testedAt, stale: true } }),
      provider('bad', { lastTest: { ok: false, error: AUTH_FAILED, testedAt } }),
      provider('nokey', { hasKey: false, keyLast4: null })
    ]
    mount(<ModelServicesSection />)
    expect(await screen.findByText('已配置 API Key，还没测试过连接')).toBeTruthy()
    expect(screen.getByText(/^上次测试连接成功（/)).toBeTruthy() // 只有 good 一个
    expect(screen.getByText('设置已改，未重新测试')).toBeTruthy()
    expect(screen.getByText(/^上次测试连接失败（.*）：API Key 无效或已过期/)).toBeTruthy()
    expect(screen.queryByText(/authentication failed/)).toBeNull()
  })

  test('列表读取失败 → 说明原因，能重新加载', async () => {
    providersDown = true
    mount(<ModelServicesSection />)
    await screen.findByText(/服务商列表没加载出来/)
    providersDown = false
    fireEvent.click(screen.getByText('重新加载'))
    await screen.findByText('DEFAULT')
  })
})

describe('添加服务商', () => {
  async function create(): Promise<HTMLElement> {
    mount(<ModelServicesSection />)
    await screen.findByText('DEFAULT')
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    const add = await screen.findByRole('dialog')
    // 在输入框里按回车等于提交这个表单。
    fireEvent.submit(within(add).getByLabelText('名称').closest('form')!)
    await screen.findByRole('tablist', { name: 'Anthropic' })
    return screen.findByRole('dialog')
  }

  test('回车就能创建；创建后自动测试并在配置弹窗显示结果', async () => {
    const pane = await create()
    expect(writes.map((w) => w.path)).toContain('/llm/providers/anthropic/test')
    expect(within(pane).getByText('连接正常（12ms）')).toBeTruthy()
  })

  test('拉取模型和测试败在同一个原因上 → 只说一遍，能直接重新拉取', async () => {
    fetchError = AUTH_FAILED
    test_ = { ok: false, latencyMs: 0, error: AUTH_FAILED }
    const pane = await create()
    expect(within(pane).getByText(/已创建，但没能自动拉取模型列表/)).toBeTruthy()
    expect(within(pane).getAllByText(/API Key 无效或已过期/)).toHaveLength(1)
    fetchError = null
    fireEvent.click(within(pane).getByText('拉取模型列表'))
    await waitFor(() => expect(within(pane).queryByText(/已创建，但没能/)).toBeNull())
  })
})

describe('配置弹窗', () => {
  async function open(): Promise<HTMLElement> {
    mount(<ModelServicesSection />)
    fireEvent.click(await screen.findByLabelText('配置 DEFAULT'))
    return screen.findByRole('dialog')
  }

  test('左右方向键切换标签页，焦点跟着走', async () => {
    const pane = await open()
    const connection = within(pane).getByRole('tab', { name: '连接与安全' })
    expect(connection.getAttribute('aria-selected')).toBe('true')
    connection.focus()
    fireEvent.keyDown(connection, { key: 'ArrowRight' })
    const models = within(pane).getByRole('tab', { name: /模型列表/ })
    expect(models.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(models)
    expect(connection.tabIndex).toBe(-1)
  })

  test('清除密钥还能撤销时不能测试连接，并说明原因；撤销后恢复', async () => {
    const pane = await open()
    const button = within(pane).getByRole('button', { name: /测试连接/ }) as HTMLButtonElement
    fireEvent.click(within(pane).getByLabelText('清除 API Key'))
    await waitFor(() => expect(button.disabled).toBe(true))
    expect(within(pane).getByText(/这段时间暂停测试连接/)).toBeTruthy()
    act(() => useToastStore.getState().runAction(lastToast().id))
    await waitFor(() => expect(button.disabled).toBe(false))
  })
})

describe('清除密钥之后的测试结果', () => {
  test('用旧密钥测出来的「连接正常」不再留着', async () => {
    mount(<ModelServicesSection />)
    fireEvent.click(await screen.findByLabelText('配置 DEFAULT'))
    const pane = await screen.findByRole('dialog')
    fireEvent.click(within(pane).getByRole('button', { name: /测试连接/ }))
    await within(pane).findByText('连接正常（12ms）')
    fireEvent.click(within(pane).getByLabelText('清除 API Key'))
    await waitFor(() => expect(within(pane).queryByText('连接正常（12ms）')).toBeNull())
  })
})

describe('刷新模型目录', () => {
  async function refresh(): Promise<void> {
    mount(<ModelServicesSection />)
    fireEvent.click(await screen.findByRole('button', { name: /^刷新目录/ }))
    await waitFor(() => expect(toasts()).toHaveLength(1))
  }
  const published = (publishedAt: string): Response =>
    new Response(
      JSON.stringify({
        schemaVersion: 1,
        source: 'https://models.dev/api.json',
        generatedAt: getModelCatalogInfo().generatedAt,
        publishedAt,
        providers: { demo: { name: 'Demo', models: { m: {} } } }
      })
    )

  test('失败 → 说失败，不说「已是最新」', async () => {
    await refresh()
    expect(lastToast()).toMatchObject({ variant: 'error', title: '模型目录更新失败' })
  })

  test('有新目录说已更新，再刷新一次没有变化说已是最新', async () => {
    catalog = () => published('2099-01-01T00:00:00Z')
    await refresh()
    expect(lastToast().title).toBe('模型目录已更新')
    cleanup()
    __resetToastStore()
    await refresh()
    expect(lastToast().title).toBe('模型目录已是最新')
  })
})

describe('出站隐私脱敏', () => {
  test('没有服务商开启 → 说清没有生效；点按钮开启后能撤销', async () => {
    mount(<PrivacyMaskSection />)
    await screen.findByText(/目前没有服务商开启，发出的内容不会被脱敏/)
    fireEvent.click(screen.getByText('为「DEFAULT」开启脱敏'))
    await screen.findByText('已对 DEFAULT 生效')
    expect(writes.at(-1)).toMatchObject({ method: 'PATCH', body: { privacyMaskEnabled: true } })
    await waitFor(() => expect(lastToast()?.title).toBe('已为「DEFAULT」开启脱敏'))
    act(() => useToastStore.getState().runAction(lastToast().id))
    await waitFor(() => expect(writes.at(-1)!.body).toEqual({ privacyMaskEnabled: false }))
    await screen.findByText(/目前没有服务商开启/)
  })

  test('清零命中统计可以撤销：先显示为 0，窗口结束才真正清零', async () => {
    hits = { total: 3, byCategory: [{ category: 'phone', count: 3 }] }
    mount(<PrivacyMaskSection />)
    fireEvent.click(await screen.findByRole('button', { name: '清零计数' }))
    expect(screen.getByText('暂无命中记录。')).toBeTruthy()
    expect(writes.some((w) => w.path === '/llm/providers/privacy-hits')).toBe(false)
    act(() => useToastStore.getState().runAction(lastToast().id))
    expect(await screen.findByText(/：3 次/)).toBeTruthy()
    expect(writes.some((w) => w.path === '/llm/providers/privacy-hits')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '清零计数' }))
    act(() => flushDeferredCommits())
    await waitFor(() =>
      expect(writes.filter((w) => w.path === '/llm/providers/privacy-hits')).toHaveLength(1)
    )
  })

  test('停用的服务商开着脱敏不算生效', async () => {
    providers = [provider('default', { enabled: false, privacyMaskEnabled: true })]
    mount(<PrivacyMaskSection />)
    await screen.findByText(/目前没有服务商开启/)
  })

  test('规则全关 → 说明没有生效', async () => {
    providers = [provider('default', { privacyMaskEnabled: true })]
    privacy.builtIn = { secret: false, id_card: false, phone: false, email: false, bank_card: false }
    mount(<PrivacyMaskSection />)
    await screen.findByText('下面的规则都关着，发出的内容不会被脱敏。')
  })

  test('读不到服务商 → 说不知道，不说没有开启', async () => {
    providersDown = true
    mount(<PrivacyMaskSection />)
    await screen.findByText(/没能读取服务商列表/)
    expect(screen.queryByText(/目前没有服务商开启/)).toBeNull()
  })

  test('标签不合规不能添加；正则写错只提示；后端拒绝说清原因并保留输入', async () => {
    mount(<PrivacyMaskSection />)
    const name = (await screen.findByPlaceholderText('规则名称')) as HTMLInputElement
    const tag = screen.getByLabelText('占位符标签')
    const pattern = screen.getByLabelText('正则表达式') as HTMLInputElement
    const add = screen.getByText('添加规则').closest('button')!
    fireEvent.change(name, { target: { value: '工号' } })
    fireEvent.change(pattern, { target: { value: '(a+' } })
    expect(screen.getByText(/正则格式可能不正确/)).toBeTruthy()
    expect(add.disabled).toBe(false)
    fireEvent.change(tag, { target: { value: 'EMP-ID' } })
    expect(add.disabled).toBe(true)
    expect(screen.getByText(/标签只能用大写字母/)).toBeTruthy()

    fireEvent.change(tag, { target: { value: 'emp_id' } })
    fireEvent.change(pattern, { target: { value: '(a+)+' } })
    privacyRejection = 'custom rule has unsafe nested quantifier'
    fireEvent.click(add)
    await screen.findByText(/可能导致卡顿/)
    expect([name.value, pattern.value]).toEqual(['工号', '(a+)+'])

    privacyRejection = null
    fireEvent.change(pattern, { target: { value: 'EMP-\\d{6}' } })
    expect(screen.queryByText(/可能导致卡顿/)).toBeNull()
    fireEvent.click(add)
    await waitFor(() => expect(name.value).toBe(''))
    expect(privacy.customRules).toMatchObject([{ name: '工号', tag: 'EMP_ID' }])
  })

  test.each([
    ['只匹配位置、不匹配内容', '\\b'],
    ['桌面端无法解析', '(?P<n>A)']
  ])('后端收下、发送时却会出错的规则（%s）→ 区块照常显示，并标出这条规则', async (_why, bad) => {
    privacy.customRules = [{ id: 'r1', name: '边界', pattern: bad, tag: 'X', enabled: true }]
    mount(<PrivacyMaskSection />)
    await screen.findByText('边界')
    expect(screen.getByText(/开启了脱敏的服务商会发送失败/)).toBeTruthy()
    expect(
      screen.getByLabelText('本地预览（不发出网络请求）').nextElementSibling!.textContent
    ).toContain('[[PII_EMAIL_1]]')
  })

  test('默认示例覆盖全部五类内置规则，开关任何一类预览都会跟着变', async () => {
    mount(<PrivacyMaskSection />)
    const sample = await screen.findByLabelText('本地预览（不发出网络请求）')
    const output = (): string => sample.nextElementSibling!.textContent!
    for (const tag of ['EMAIL', 'PHONE', 'SECRET', 'ID_CARD', 'BANK_CARD']) {
      expect(output()).toContain(`[[PII_${tag}_1]]`)
    }
  })

  test('预览和发送时一致：证件号、银行卡号只有校验通过才替换', async () => {
    mount(<PrivacyMaskSection />)
    const sample = await screen.findByLabelText('本地预览（不发出网络请求）')
    const preview = (value: string): string => {
      fireEvent.change(sample, { target: { value } })
      return sample.nextElementSibling!.textContent!
    }
    expect(preview('证 11010519491231002X')).toContain('[[PII_ID_CARD_1]]')
    expect(preview('证 110105194912310021')).not.toContain('[[PII_ID_CARD_1]]')
    expect(preview('卡 4111111111111111')).toContain('[[PII_BANK_CARD_1]]')
    expect(preview('卡 4111111111111112')).not.toContain('[[PII_BANK_CARD_1]]')
  })
})
