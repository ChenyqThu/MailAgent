import { beforeEach, describe, expect, test, vi } from 'vitest'

// 模型调用全部打桩：flag 关时走 fetch（打桩），flag 开时走 AI SDK 的 generateText（打桩）。
const {
  mockGenerateText,
  mockGetLlmApiKey,
  mockGetLlmProviderModelResolver,
  mockIsLlmProviderRegistryEnabled,
  mockResolveProviderModel,
  mockHandle
} = vi.hoisted(() => ({
  mockGenerateText: vi.fn(),
  mockGetLlmApiKey: vi.fn(),
  mockGetLlmProviderModelResolver: vi.fn(),
  mockIsLlmProviderRegistryEnabled: vi.fn(),
  mockResolveProviderModel: vi.fn(),
  mockHandle: vi.fn()
}))

vi.mock('electron', () => ({ ipcMain: { handle: mockHandle } }))

vi.mock('../../../src/electron/main/llm_settings', () => ({
  getLlmApiKey: mockGetLlmApiKey,
  getLlmBaseUrl: () => 'https://test.llm',
  getLlmModel: () => 'openai-main:gpt-5'
}))

vi.mock('../../../src/electron/main/llm_provider_resolver', () => ({
  getLlmProviderModelResolver: mockGetLlmProviderModelResolver,
  isLlmProviderRegistryEnabled: mockIsLlmProviderRegistryEnabled,
  sanitizedUpstreamErrorMessage: () => 'HTTP 401 APICallError'
}))

vi.mock('ai', () => ({ generateText: mockGenerateText }))

// 用量台账不落盘：不打桩会打开开发数据目录里的 ai_chat.db 写入测试行。
vi.mock('../../../src/electron/main/chat_db', () => ({ appendLlmUsageLog: vi.fn() }))

const fetchMock = vi.fn()
;(globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch

const handler = await import('../../../src/electron/main/handlers/compose_rewrite')

beforeEach(() => {
  vi.clearAllMocks()
  mockGetLlmApiKey.mockResolvedValue('test-key')
  mockIsLlmProviderRegistryEnabled.mockReturnValue(false)
  mockResolveProviderModel.mockResolvedValue({
    providerId: 'openai-main',
    modelId: 'gpt-5',
    model: { modelId: 'sdk-gpt-5' },
    protocol: 'openai',
    maxOutputTokens: 32_000
  })
  mockGetLlmProviderModelResolver.mockResolvedValue({ resolve: mockResolveProviderModel })
})

describe('rewriteComposeText', () => {
  test('按指令改写：系统提示写明指令，正文原样作为用户输入，去掉代码围栏', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: '```\n请于周五前回复。\n```' }] })
    })

    const result = await handler.rewriteComposeText('周五前给我回个话', 'formal')

    expect(result).toEqual({ text: '请于周五前回复。' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://test.llm/v1/messages')
    const body = JSON.parse(init.body as string) as {
      system: string
      messages: Array<{ content: string }>
    }
    expect(body.system).toContain('professional business tone')
    expect(body.messages).toEqual([{ role: 'user', content: '周五前给我回个话' }])
  })

  test('翻译：提示里写明中英互译', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: 'Please reply by Friday.' }] })
    })
    await handler.rewriteComposeText('请周五前回复', 'translate')
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)
    expect(body.system).toContain('translate into English')
  })

  test('provider registry 开着时走 AI SDK，不发 fetch', async () => {
    mockIsLlmProviderRegistryEnabled.mockReturnValue(true)
    mockGetLlmApiKey.mockResolvedValue(null)
    mockGenerateText.mockResolvedValue({ text: '短一点的版本', finishReason: 'stop', usage: {} })

    const result = await handler.rewriteComposeText('很长很长的一段', 'shorten')

    expect(result).toEqual({ text: '短一点的版本' })
    expect(mockGenerateText).toHaveBeenCalledWith(
      expect.objectContaining({ model: { modelId: 'sdk-gpt-5' }, prompt: '很长很长的一段' })
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('失败不抛：没配模型、空文字、被截断、上游报错都返回错误码', async () => {
    expect((await handler.rewriteComposeText('   ', 'polish')).error).toBe('E_EMPTY')

    mockGetLlmApiKey.mockResolvedValue(null)
    expect((await handler.rewriteComposeText('你好', 'polish')).error).toBe('E_NO_LLM_KEY')
    mockGetLlmApiKey.mockResolvedValue('test-key')

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: '半截' }], stop_reason: 'max_tokens' })
    })
    expect(await handler.rewriteComposeText('你好', 'polish')).toEqual(
      expect.objectContaining({ text: '', error: 'E_TRUNCATED' })
    )

    fetchMock.mockResolvedValue({ ok: false, status: 429 })
    expect((await handler.rewriteComposeText('你好', 'polish')).error).toBe('E_QUOTA')

    mockIsLlmProviderRegistryEnabled.mockReturnValue(true)
    mockGenerateText.mockRejectedValue(new Error('401 Authorization: Bearer sk-live-LEAK'))
    const failed = await handler.rewriteComposeText('你好', 'polish')
    expect(failed.error).toBe('E_UPSTREAM')
    expect(JSON.stringify(failed)).not.toContain('sk-live-LEAK')
  })

  test('IPC 入口拒绝未知指令', async () => {
    handler.registerComposeRewriteHandlers()
    const [channel, listener] = mockHandle.mock.calls[0] as [
      string,
      (evt: unknown, ...args: unknown[]) => Promise<unknown>
    ]
    expect(channel).toBe('email:aiRewrite')
    expect(await listener({}, '你好', 'toString')).toEqual(
      expect.objectContaining({ error: 'E_INVALID_ARG' })
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
