// @vitest-environment happy-dom
//
// 模型相关子页 — provider registry 门控（task 07-12 P3）。
//
// 覆盖：
//   1. flag off（/chat/config.providerRegistryEnabled=false，默认）→ 旧「LLM 网关」区在场
//      （网关 base URL / LLM API Key / 启用模型列表），「模型服务」区不渲染 —— 字节级现状。
//   2. flag on → 「模型服务」区渲染；LLM_API_BASE / LLM_API_KEY / 启用模型勾选区消失；
//      全局默认模型 / 备用模型下拉保留（选项源升级在 EnvField optionGroups 内部）。
//
// 只渲染受门控影响的三个子页：默认模型、模型服务商、出站隐私脱敏。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

const { getAutoCompact, setAutoCompact, testLlm } = vi.hoisted(() => ({
  testLlm: vi.fn(),
  getAutoCompact: vi.fn().mockResolvedValue('on'),
  setAutoCompact: vi.fn().mockImplementation(async (mode: 'on' | 'off') => mode)
}))

const navigateMock = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateMock
}))

vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    prompts: { list: vi.fn().mockResolvedValue({ inbox: null, sent: null }) },
    settings: { testLlm },
    llm: {
      listUpstreamModels: vi.fn().mockResolvedValue({ models: [], cached: false, cached_at: null })
    },
    chat: { getAutoCompact, setAutoCompact }
  }
  return { useMailApi: () => api }
})

import i18n from '@shared/i18n'
import { PageHeader } from '@shared/components/settings/parts/PageHeader'
import { SettingsPageContent } from '@shared/components/settings/SettingsPageContent'
import { useVisibleSettingsPages } from '@shared/components/settings/useSettingsPages'
import { useEnvStore } from '@shared/state/env'
import { useToastStore } from '@shared/state/toast'
import { useAgentsNavigation } from '@shared/components/agents/navigation'
import { EMAIL_PREPROCESS_AGENT_ID } from '@shared/components/agents/shared'

await i18n.changeLanguage('zh-CN')

let registryEnabled = false
let chatCompactEnabled = false
let chatAutoCompactEnabled = false
const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  let data: unknown = {}
  if (url.includes('/chat/config')) {
    data = {
      providerRegistryEnabled: registryEnabled,
      enabledModels: [],
      chatCompactEnabled,
      chatAutoCompactEnabled
    }
  } else if (url.includes('/llm/providers')) {
    data = { providers: [], version: 1 }
  }
  return {
    ok: true,
    status: 200,
    // request() 消费 text()；/chat/config 的 flag 探针消费 json() —— 两面都给。
    text: async () => JSON.stringify({ status: 'success', data }),
    json: async () => ({ status: 'success', data })
  } as unknown as Response
})

function setReadyEnv(): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values: {},
        managedKeys: [],
        secretKeys: []
      }
    }
  })
}

/** 现在能打开的模型相关子页，逐页列出来。 */
function ModelPages(): React.ReactElement {
  const visible = useVisibleSettingsPages()
  return (
    <>
      {(['ai/models', 'ai/providers', 'ai/privacy'] as const)
        .filter((page) => visible.has(page))
        .map((page) => (
          <section key={page}>
            <PageHeader page={page} />
            <SettingsPageContent page={page} />
          </section>
        ))}
    </>
  )
}

function renderUi() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(createElement(QueryClientProvider, { client: qc }, createElement(ModelPages)))
}

function autoCompactSwitch(): HTMLElement {
  const title = screen.getByText('自动压缩上下文')
  const section = title.parentElement?.parentElement
  if (!section) throw new Error('automatic Compact section not found')
  return within(section).getByRole('switch')
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  getAutoCompact.mockResolvedValue('on')
  setAutoCompact.mockImplementation(async (mode: 'on' | 'off') => mode)
  chatCompactEnabled = false
  chatAutoCompactEnabled = false
  useEnvStore.setState({ state: { status: 'idle' } })
})

describe('AiTab — 网关分节讲用途', () => {
  test('标题是「AI 网关与默认模型」，说明里能直接去团队页改预处理的模型', async () => {
    registryEnabled = false
    setReadyEnv()
    renderUi()
    expect((await screen.findAllByText('AI 网关与默认模型')).length).toBeGreaterThan(0)
    expect(screen.queryByText('AI 邮件预处理')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '去团队页设置' }))
    expect(useAgentsNavigation.getState().targetAgentId).toBe(EMAIL_PREPROCESS_AGENT_ID)
    expect(navigateMock).toHaveBeenCalledWith({ to: '/agents' })
  })
})

describe('AiTab — providerRegistryEnabled=false（默认，字节级现状）', () => {
  test('旧 LLM 网关区在场，「模型服务」不渲染', async () => {
    registryEnabled = false
    setReadyEnv()
    renderUi()
    expect(await screen.findByText('网关 base URL')).toBeTruthy()
    expect(screen.getByText('LLM API Key')).toBeTruthy()
    expect(screen.getAllByText('启用模型列表').length).toBeGreaterThan(0)
    expect(screen.getByText('全局默认模型')).toBeTruthy()
    expect(screen.queryByText('模型服务商')).toBeNull()
    // 旧网关的请求不经过脱敏，显示规则会让人误以为在保护。
    expect(screen.queryByText('出站隐私脱敏')).toBeNull()
  })

  test.each([
    ['配置缺项', { ok: false, detail: 'LLM_API_KEY is empty' }, '配置不完整'],
    ['请求没成功', { ok: false, code: 'E_UNREACHABLE', detail: 'ECONNREFUSED' }, '没能检查配置']
  ])('检查配置：%s 时分别提示，原始报错不进正文', async (_case, result, title) => {
    registryEnabled = false
    useToastStore.setState({ items: [] })
    testLlm.mockResolvedValue(result)
    setReadyEnv()
    renderUi()
    fireEvent.click(await screen.findByRole('button', { name: '检查配置' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]
    expect(toast.title).toBe(title)
    expect(toast.detail ?? '').not.toContain(result.detail)
  })
})

describe('AiTab — providerRegistryEnabled=true（模型服务取代旧网关区）', () => {
  test('「模型服务」渲染；base/key/启用模型勾选消失；模型/fallback 下拉保留', async () => {
    registryEnabled = true
    setReadyEnv()
    renderUi()
    expect(await screen.findByText('模型服务商')).toBeTruthy()
    expect(screen.getByText('出站隐私脱敏')).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByText('网关 base URL')).toBeNull()
    })
    expect(screen.queryByText('LLM API Key')).toBeNull()
    expect(screen.queryByText('启用模型列表')).toBeNull()
    // 功能位下拉保留（选项源在 EnvField optionGroups 内部升级）
    expect(screen.getByText('全局默认模型')).toBeTruthy()
    expect(screen.getByText('备用模型')).toBeTruthy()
    expect(screen.getByText('翻译模型')).toBeTruthy()
  })
})

describe('AiTab — automatic Compact owner setting', () => {
  test('P3 与 P4 两个 flag 都开时渲染，并读取 owner 缺省 on', async () => {
    chatCompactEnabled = true
    chatAutoCompactEnabled = true
    setReadyEnv()
    renderUi()

    expect(await screen.findByText('自动压缩上下文')).toBeTruthy()
    await waitFor(() => expect(getAutoCompact).toHaveBeenCalled())
    expect(autoCompactSwitch().getAttribute('data-state')).toBe('checked')
  })

  test('任一 flag 关闭都不渲染设置面', async () => {
    chatCompactEnabled = true
    chatAutoCompactEnabled = false
    setReadyEnv()
    const first = renderUi()
    await screen.findByText('对话自动标题')
    expect(screen.queryByText('自动压缩上下文')).toBeNull()
    first.unmount()

    chatCompactEnabled = false
    chatAutoCompactEnabled = true
    renderUi()
    await screen.findByText('对话自动标题')
    expect(screen.queryByText('自动压缩上下文')).toBeNull()
    expect(getAutoCompact).not.toHaveBeenCalled()
  })

  test('读取失败：行内说明原因，可以重新加载，不只弹一次提示', async () => {
    chatCompactEnabled = true
    chatAutoCompactEnabled = true
    useToastStore.setState({ items: [] })
    getAutoCompact.mockRejectedValueOnce(new Error('boom'))
    setReadyEnv()
    renderUi()

    expect(await screen.findByText('没能读取「自动压缩上下文」的开关状态')).toBeTruthy()
    expect(useToastStore.getState().items).toHaveLength(0)
    expect((autoCompactSwitch() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(autoCompactSwitch().getAttribute('data-state')).toBe('checked'))
    expect((autoCompactSwitch() as HTMLButtonElement).disabled).toBe(false)
  })

  test('Switch 写入 off，并收敛到服务端返回值', async () => {
    chatCompactEnabled = true
    chatAutoCompactEnabled = true
    setReadyEnv()
    renderUi()

    await screen.findByText('自动压缩上下文')
    await waitFor(() => expect(autoCompactSwitch().getAttribute('data-state')).toBe('checked'))
    const toggle = autoCompactSwitch()
    toggle.click()
    await waitFor(() => expect(setAutoCompact).toHaveBeenCalledWith('off'))
    await waitFor(() => expect(toggle.getAttribute('data-state')).toBe('unchecked'))
  })
})
