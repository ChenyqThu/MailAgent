// @vitest-environment happy-dom
//
// 回复出错时的说明框：先说原因和下一步，原始报错收进「查看详情」，重新生成就在框里。

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import { AssistantActionBar } from '@shared/assistant/components/action-bar'
import { AssistantMessageError } from '@shared/assistant/components/message'
import {
  ChatComposerControlsContext,
  type ChatComposerControls
} from '@shared/assistant/components/composerControlsContext'
import { ThreadReadOnlyContext } from '@shared/assistant/components/threadReadOnlyContext'
import { classifyTurnError } from '@shared/assistant/turnErrorText'

const regenerate = vi.fn(async () => {})

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  for (const key of ['ResizeObserver', 'IntersectionObserver'] as const) {
    if (!(key in globalThis)) {
      ;(globalThis as Record<string, unknown>)[key] = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
        takeRecords(): [] {
          return []
        }
      }
    }
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = (): void => {}
})
beforeEach(() => regenerate.mockClear())
afterEach(cleanup)

describe('classifyTurnError', () => {
  test.each([
    ['HTTP 401 Unauthorized — {"error":"bad key"}', 'auth'],
    ['HTTP 403 Forbidden', 'auth'],
    ['Anthropic API key is missing. Pass it using the apiKey parameter.', 'auth'],
    ['HTTP 429 Too Many Requests', 'quota'],
    ['HTTP 529 Overloaded', 'quota'],
    // 有的服务把余额不足报成 401。
    ['HTTP 401 — {"type":"CreditsError","message":"Insufficient balance"}', 'quota'],
    ['HTTP 400 Your credit balance is too low to access the API', 'quota'],
    ['HTTP 502 Bad Gateway', 'network'],
    ['fetch failed', 'network'],
    ['Failed to fetch', 'network'],
    ['connect ECONNREFUSED 127.0.0.1:9', 'network'],
    ['{"error":"E_RUN_ACTIVE","hint":"chat run active for session"}', 'busy'],
    // 400 的正文里提到 network、quota 这类词不能算数。
    ['HTTP 400 Invalid schema for function network_quota_get', 'unknown'],
    ['HTTP 400 messages.3: image input is not supported', 'unknown'],
    ['', 'unknown']
  ])('%s → %s', (detail, kind) => {
    expect(classifyTurnError(detail)).toBe(kind)
  })
})

function AssistantRow(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts />
      <MessagePrimitive.Error>
        <AssistantMessageError />
      </MessagePrimitive.Error>
      <AssistantActionBar inlineOnHover />
    </MessagePrimitive.Root>
  )
}
function UserRow(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts />
    </MessagePrimitive.Root>
  )
}

function Harness({
  error,
  readOnly,
  sendDisabled = false
}: {
  error: string
  readOnly: boolean
  sendDisabled?: boolean
}): React.JSX.Element {
  const runtime = useAISDKRuntime({
    status: 'error',
    messages: [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }] },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: '写了一半' }] }
    ],
    error: new Error(error),
    setMessages: () => {},
    sendMessage: async () => {},
    regenerate,
    stop: () => {},
    addToolResult: () => {},
    addToolOutput: () => {},
    addToolApprovalResponse: () => {},
    id: 'test-chat'
  } as unknown as Parameters<typeof useAISDKRuntime>[0])
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadReadOnlyContext.Provider value={readOnly}>
        <ChatComposerControlsContext.Provider
          value={{ sendDisabled } as unknown as ChatComposerControls}
        >
          <ThreadPrimitive.Root>
            <ThreadPrimitive.Viewport>
              <ThreadPrimitive.Messages
                components={{ UserMessage: UserRow, AssistantMessage: AssistantRow }}
              />
            </ThreadPrimitive.Viewport>
          </ThreadPrimitive.Root>
        </ChatComposerControlsContext.Provider>
      </ThreadReadOnlyContext.Provider>
    </AssistantRuntimeProvider>
  )
}

const label = (): string => i18n.t('chat.messageActions.regenerate')
/** 框里的按钮带文字；操作栏那颗只有图标。 */
const boxButton = (): HTMLElement | null => screen.queryByText(label(), { selector: 'button' })

describe('AssistantMessageError', () => {
  test('先说原因，原始报错默认收着；展开后能看全、能复制', async () => {
    const raw = `HTTP 402 Payment Required — ${'x'.repeat(900)}尾巴`
    render(<Harness error={raw} readOnly={false} />)
    expect(await screen.findByText(i18n.t('chat.error.quota'))).toBeTruthy()
    expect(screen.queryByText(/HTTP 402/)).toBeNull()

    const toggle = screen.getByRole('button', { name: i18n.t('chat.approvalShell.details') })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/HTTP 402/).textContent).toContain('尾巴')

    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.copyDetails') }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(raw))
    vi.unstubAllGlobals()
  })

  test('认不出原因 → 只说没有完成，不瞎猜', async () => {
    render(<Harness error="HTTP 400 tools.0: bad schema" readOnly={false} />)
    expect(await screen.findByText(i18n.t('chat.aiSdk.turnError'))).toBeTruthy()
  })

  test('框里带文字的重新生成按钮能用；操作栏那颗用同一个名字', async () => {
    render(<Harness error="fetch failed" readOnly={false} />)
    await screen.findByText(i18n.t('chat.error.network'))
    expect(screen.getAllByRole('button', { name: label() })).toHaveLength(2)
    fireEvent.click(boxButton()!)
    await waitFor(() => expect(regenerate).toHaveBeenCalledTimes(1))
  })

  test('禁止发送期间，两处重新生成都不能用', async () => {
    render(<Harness error="fetch failed" readOnly={false} sendDisabled />)
    await screen.findByText(i18n.t('chat.error.network'))
    const buttons = screen.getAllByRole('button', { name: label() }) as HTMLButtonElement[]
    expect(buttons.map((b) => b.disabled)).toEqual([true, true])
    fireEvent.click(boxButton()!)
    expect(regenerate).not.toHaveBeenCalled()
  })

  test('只读的对话只说明，不给重新生成', async () => {
    render(<Harness error="fetch failed" readOnly />)
    await screen.findByText(i18n.t('chat.error.network'))
    expect(boxButton()).toBeNull()
  })
})
