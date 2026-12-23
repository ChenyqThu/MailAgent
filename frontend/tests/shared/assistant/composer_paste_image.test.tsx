// @vitest-environment happy-dom
//
// issue #61 — 「往 AI 助手对话框粘贴一张图片，base64 有没有随消息发给模型？」
//
// 粘贴、拖拽、「＋」都走 assistant-ui 标准通路：composer.addAttachment → MailAgent
// AttachmentAdapter（chatAttachmentAdapter.ts：图片 → 有界 data URL file part；文本/二进制 →
// panel injectedContext），chip 由 ComposerPrimitive.Attachments 从 composer state 渲染。
//
// 覆盖的链路（每一跳都是真实代码，无 mock）：
//   1. AgentComposer 的 dropzone 上挂的 onPaste → composer.addAttachment（Lexical 自己不收文件）；
//   2. 发送时 adapter.send() 把小图原字节变成 base64 data URL（大图降采样重编码）；
//   3. transport 原样把 messages 放进 POST /api/ai/chat 的 body。
//
// 唯一 stub 的是 globalThis.fetch —— 用来**捕获**真实 transport 组装出来的请求体（不改变链路）。
// 再下一跳（gateway 侧 convertToModelMessages 把 FileUIPart 变成模型能看的 image content）
// 在 tests/ai-gateway/image_file_part.test.ts 里单独钉。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAui } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import { AiSdkRuntimeProvider } from '@shared/assistant/runtime/AiSdkRuntimeProvider'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import { type ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { AgentComposer } from '@shared/components/agents/AgentComposer'

// 1x1 透明 PNG（真实字节，读出来的 data URL 必须逐字等于它）
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`

function pngFile(name = 'screenshot.png'): File {
  const bin = atob(PNG_BASE64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], name, { type: 'image/png' })
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = (): void => {}
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  capturedAui = null
})

function stubControls(over: Partial<ChatComposerControls> = {}): ChatComposerControls {
  return {
    model: 'claude-sonnet-4-6',
    availableModels: [],
    onModelChange: vi.fn(),
    modelPickerDisabled: false,
    mentions: [],
    onAddMention: vi.fn(),
    onRemoveMention: vi.fn(),
    agentMentions: [],
    onAddAgentMention: vi.fn(),
    onRemoveAgentMention: vi.fn(),
    attachments: [],
    onAddAttachment: vi.fn(),
    onRemoveAttachment: vi.fn(),
    ...over
  }
}

const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })

/** 从 provider 内部抓 aui client，好直接读 composer 的 attachments state（第 1-2 跳的落点）。 */
let capturedAui: ReturnType<typeof useAui> | null = null
function AuiProbe(): null {
  capturedAui = useAui()
  return null
}

function Harness(): React.ReactElement {
  return (
    <QueryClientProvider client={qc}>
      <AiSdkRuntimeProvider gatewayBaseUrl="http://127.0.0.1:1" sessionId={7}>
        <ChatComposerControlsProvider value={stubControls()}>
          <AuiProbe />
          <AgentComposer />
        </ChatComposerControlsProvider>
      </AiSdkRuntimeProvider>
    </QueryClientProvider>
  )
}

/** stub fetch 只为捕获 transport 真实组装的请求体；返回一个立即结束的 SSE 流。 */
function stubChatFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(
    async () =>
      new Response('data: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

type SentPart = { type: string; url?: string; mediaType?: string; filename?: string; text?: string }
type SentMessage = { role: string; parts: SentPart[] }

/** 取最后一次 POST /api/ai/chat 的 body.messages。 */
function sentMessages(fetchMock: ReturnType<typeof vi.fn>): SentMessage[] {
  const call = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/ai/chat')).at(-1)
  if (!call) return []
  const init = call[1] as RequestInit | undefined
  return (JSON.parse(String(init?.body ?? '{}')) as { messages?: SentMessage[] }).messages ?? []
}

/** 在输入框上派发一个真实的 paste 事件（testing-library 会把 clipboardData 挂上去）。
 *  返回事件对象，好断言 defaultPrevented（= 内置 handler 是否接管了这次粘贴）。 */
function firePaste(el: Element, init: { files?: File[]; text?: string }): Event {
  const clipboardData = {
    files: init.files ?? [],
    items: (init.files ?? []).map((f) => ({ kind: 'file', type: f.type })),
    types: init.text != null ? ['text/plain'] : [],
    getData: () => init.text ?? ''
  }
  const ev = createEvent.paste(el, { clipboardData })
  fireEvent(el, ev)
  return ev
}

describe('issue #61 前置判定 — 粘贴图片是否真的以 file part 发给模型', () => {
  test('反向 — 纯文本粘贴不被接管、不产生 file part', async () => {
    const fetchMock = stubChatFetch()
    const { container } = render(<Harness />)
    await waitFor(() =>
      expect(capturedAui!.thread().getState().capabilities.attachments).toBe(true)
    )
    const editable = container.querySelector('[contenteditable="true"]')!

    // 无 file 的 paste：onPaste 直接 return，文字交给 Lexical 自己处理
    firePaste(editable, { text: 'hello there' })
    await new Promise((r) => setTimeout(r, 30))
    expect(capturedAui!.composer().getState().attachments).toHaveLength(0)

    act(() => capturedAui!.composer().setText('hello there'))
    fireEvent.keyDown(editable, { key: 'Enter' })

    await waitFor(() => expect(sentMessages(fetchMock).length).toBeGreaterThan(0))
    const last = sentMessages(fetchMock).at(-1)!
    expect(last.parts.every((p) => p.type !== 'file')).toBe(true)
  })

  test('capability 前提 — runtime 的 attachments adapter 存在（MailAgent 自定义 adapter）', async () => {
    stubChatFetch()
    render(<Harness />)
    // 这一条独立于 paste：它直接钉住「useMailAgentAiSdkRuntime 显式传了 adapters.attachments」
    // 这个前提。哪天有人传了 adapters:{attachments:undefined}，其余几条会以「粘贴没反应」的
    // 形式红，这一条会告诉你红在哪。
    await waitFor(() =>
      expect(capturedAui!.thread().getState().capabilities.attachments).toBe(true)
    )
    // Lane 3 转正：chip 现在由 ComposerPrimitive.Attachments 从 composer state 渲染 ——
    // addAttachment 后文件名可见（修复前这里断言 toBeNull()，钉的是「图进了消息体但没 chip」
    // 的观感 bug，正是 issue #61 的病根之一）。
    await act(async () => {
      await capturedAui!.composer().addAttachment(pngFile())
    })
    expect(capturedAui!.composer().getState().attachments).toHaveLength(1)
    expect(screen.queryByText('screenshot.png')).not.toBeNull()
  })

  test('加过图片后回车：图片随消息发出去', async () => {
    const fetchMock = stubChatFetch()
    const { container } = render(<Harness />)
    await waitFor(() =>
      expect(capturedAui!.thread().getState().capabilities.attachments).toBe(true)
    )
    const editable = container.querySelector('[contenteditable="true"]')!
    expect(editable).toBeTruthy()

    await act(async () => {
      await capturedAui!.composer().addAttachment(pngFile())
    })
    act(() => capturedAui!.composer().setText('这张图里写了什么'))
    fireEvent.keyDown(editable, { key: 'Enter' })

    await waitFor(() => expect(sentMessages(fetchMock).length).toBeGreaterThan(0))
    const fileParts = sentMessages(fetchMock)
      .at(-1)!
      .parts.filter((p) => p.type === 'file')
    expect(fileParts).toHaveLength(1)
    expect(fileParts[0].url).toBe(PNG_DATA_URL)
  })

  // LexicalComposerInput 没有 paste handler，不接 onPaste 时粘贴的图片会被直接丢掉。
  test('粘贴 PNG → 发出去的消息里有 base64 data URL 的 file part', async () => {
    const fetchMock = stubChatFetch()
    const { container } = render(<Harness />)
    await waitFor(() =>
      expect(capturedAui!.thread().getState().capabilities.attachments).toBe(true)
    )
    const editable = container.querySelector('[contenteditable="true"]')!

    firePaste(editable, { files: [pngFile()] })
    await new Promise((r) => setTimeout(r, 60))

    act(() => capturedAui!.composer().setText('这张图里写了什么'))
    fireEvent.keyDown(editable, { key: 'Enter' })
    await waitFor(() => expect(sentMessages(fetchMock).length).toBeGreaterThan(0))

    const fileParts = sentMessages(fetchMock)
      .at(-1)!
      .parts.filter((p) => p.type === 'file')
    expect(fileParts).toHaveLength(1)
    expect(fileParts[0].url).toBe(PNG_DATA_URL)
  })
})
