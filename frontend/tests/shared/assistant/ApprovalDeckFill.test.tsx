// @vitest-environment happy-dom
//
// 审批牌堆里一张审批结束之后：牌堆不重挂，正在看的那张不被换掉；补上来的那张从挂载起
// 400 毫秒内不接受批准；补位的位移只在没开减少动效时有。
//
// tests/setup.ts 让所有用例缺省处在减少动效下，要看正常动效的用例自己改写 matchMedia。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import { AssistantMessage } from '@shared/assistant/components/message'
import { APPROVE_ARM_MS } from '@shared/assistant/tools/approvalKeyboard'

await i18n.changeLanguage('zh-CN')

beforeAll(() => {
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

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** 审批的回应最后落到这里；它不改消息，用例自己用 rerender 换成批掉之后的消息。 */
const respond = vi.fn()

function TestUser(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts />
    </MessagePrimitive.Root>
  )
}

function Harness({ messages }: { messages: unknown[] }): React.JSX.Element {
  const runtime = useAISDKRuntime({
    status: 'ready',
    messages,
    error: undefined,
    setMessages: () => {},
    sendMessage: async () => {},
    regenerate: async () => {},
    stop: () => {},
    addToolResult: () => {},
    addToolOutput: () => {},
    addToolApprovalResponse: respond,
    id: 'test-approval-deck-fill'
  } as unknown as Parameters<typeof useAISDKRuntime>[0])
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages
            components={{ UserMessage: TestUser, AssistantMessage: AssistantMessage }}
          />
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  )
}

const URLS = {
  t1: 'https://example.test/one',
  t2: 'https://example.test/two',
  t3: 'https://example.test/three'
} as const
type CallId = keyof typeof URLS

/** 三个要批准的抓取；`approved` 里的那几个已经批过并跑完。 */
function thread(approved: readonly CallId[] = []): unknown[] {
  return [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'fetch these pages' }] },
    {
      id: 'a1',
      role: 'assistant',
      parts: (Object.keys(URLS) as CallId[]).map((id) =>
        approved.includes(id)
          ? {
              type: 'tool-web_fetch',
              toolCallId: id,
              state: 'output-available',
              input: { url: URLS[id] },
              output: { ok: true },
              approval: { id: `apr-${id}`, approved: true }
            }
          : {
              type: 'tool-web_fetch',
              toolCallId: id,
              state: 'approval-requested',
              input: { url: URLS[id] },
              approval: { id: `apr-${id}` }
            }
      )
    }
  ]
}

function stubNormalMotion(): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null
      }) as unknown as MediaQueryList
  )
}

const deck = (): HTMLElement => screen.getByTestId('approval-deck')
const activeLayer = (): HTMLElement => screen.getByTestId('approval-deck-active')
const next = (): HTMLElement => screen.getByRole('button', { name: '下一项' })
const approveButton = (): HTMLElement => screen.getByRole('button', { name: '批准' })

describe('一张审批结束后当前位置保持', () => {
  test('看着第三张时第一张结束：牌堆不重挂，仍是第三张', async () => {
    const { rerender } = render(<Harness messages={thread()} />)
    const mounted = await waitFor(deck)
    fireEvent.click(next())
    fireEvent.click(next())
    expect(mounted.textContent).toContain('待批准 (3 / 3)')

    rerender(<Harness messages={thread(['t1'])} />)
    await waitFor(() => expect(deck().textContent).toContain('待批准 (2 / 2)'))
    expect(screen.getByText(URLS.t3)).toBeTruthy()
    expect(screen.queryByText(URLS.t2)).toBeNull()
    expect(deck()).toBe(mounted)
  })

  test('看着第二张时第一张结束：仍是第二张，只是计数变了', async () => {
    const { rerender } = render(<Harness messages={thread()} />)
    const mounted = await waitFor(deck)
    fireEvent.click(next())
    expect(mounted.textContent).toContain('待批准 (2 / 3)')
    const card = screen.getByRole('group')

    rerender(<Harness messages={thread(['t1'])} />)
    await waitFor(() => expect(deck().textContent).toContain('待批准 (1 / 2)'))
    expect(screen.getByText(URLS.t2)).toBeTruthy()
    expect(screen.queryByText(URLS.t3)).toBeNull()
    // 正在看的这张没有被换掉，连重新挂载都没有。
    expect(screen.getByRole('group')).toBe(card)
    expect(deck()).toBe(mounted)
  })

  test('批掉正在看的第一张：位置不动，下一张补上来', async () => {
    const { rerender } = render(<Harness messages={thread()} />)
    const mounted = await waitFor(deck)

    rerender(<Harness messages={thread(['t1'])} />)
    await waitFor(() => expect(deck().textContent).toContain('待批准 (1 / 2)'))
    expect(screen.getByText(URLS.t2)).toBeTruthy()
    expect(deck()).toBe(mounted)
  })
})

describe('补上来的那张不能被顺手批掉', () => {
  test('露出后 400 毫秒内的点击和双击的第二下都不算，停稳之后的单击才算', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { rerender } = render(<Harness messages={thread()} />)
    await waitFor(deck)
    vi.advanceTimersByTime(APPROVE_ARM_MS)
    fireEvent.click(approveButton(), { detail: 1 })
    expect(respond).toHaveBeenCalledTimes(1)
    expect(respond.mock.calls[0]?.[0]).toMatchObject({ id: 'apr-t1', approved: true })

    rerender(<Harness messages={thread(['t1'])} />)
    await waitFor(() => expect(screen.getByText(URLS.t2)).toBeTruthy())
    // 「批准」只剩补上来的这一张有：批过的那张已经没有按钮。
    fireEvent.click(approveButton(), { detail: 2 })
    fireEvent.click(approveButton(), { detail: 1 })
    vi.advanceTimersByTime(APPROVE_ARM_MS - 1)
    fireEvent.click(approveButton(), { detail: 1 })
    expect(respond).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    fireEvent.click(approveButton(), { detail: 1 })
    expect(respond).toHaveBeenCalledTimes(2)
    expect(respond.mock.calls[1]?.[0]).toMatchObject({ id: 'apr-t2', approved: true })
  })

  test('翻到下一张也一样：露出后 400 毫秒内的点击不算', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    render(<Harness messages={thread()} />)
    await waitFor(deck)
    vi.advanceTimersByTime(APPROVE_ARM_MS)

    fireEvent.click(next())
    expect(screen.getByText(URLS.t2)).toBeTruthy()
    fireEvent.click(approveButton(), { detail: 1 })
    expect(respond).not.toHaveBeenCalled()

    vi.advanceTimersByTime(APPROVE_ARM_MS)
    fireEvent.click(approveButton(), { detail: 1 })
    expect(respond).toHaveBeenCalledTimes(1)
    expect(respond.mock.calls[0]?.[0]).toMatchObject({ id: 'apr-t2', approved: true })
  })

  test('补上来的那张拿到的焦点在卡片上，不在「批准」上', async () => {
    const { rerender } = render(<Harness messages={thread()} />)
    await waitFor(deck)
    approveButton().focus()

    rerender(<Harness messages={thread(['t1'])} />)
    await waitFor(() => expect(screen.getByText(URLS.t2)).toBeTruthy())
    expect(document.activeElement).not.toBe(approveButton())
    expect(document.activeElement).toBe(screen.getByRole('group'))
  })
})

describe('补位的位移', () => {
  test('正常动效：补上来的那张从下一层的位置起步，垫在下面的那层同样上移一层', async () => {
    stubNormalMotion()
    const animate = vi.fn(() => ({ cancel: () => {} }) as unknown as Animation)
    const origAnimate = Element.prototype.animate
    Element.prototype.animate = animate
    try {
      const { rerender } = render(<Harness messages={thread()} />)
      await waitFor(deck)
      // 牌堆刚出现时没有出场动画。
      expect(activeLayer().style.transform).not.toMatch(/translate|scale/)

      rerender(<Harness messages={thread(['t1'])} />)
      expect(screen.getByText(URLS.t2)).toBeTruthy()
      expect(activeLayer().style.transform).toMatch(/translateY\(6px\)/)
      expect(activeLayer().style.transform).toMatch(/scale\(0\.985\)/)
      const ghosts = screen.getAllByTestId('approval-deck-ghost')
      expect(ghosts).toHaveLength(1)
      expect(ghosts[0]?.style.transform).toMatch(/translateY\(12px\)/)
      // 翻牌的左右平移和变淡只属于「上一项 / 下一项」，补位不带。
      expect(animate).not.toHaveBeenCalled()
    } finally {
      Element.prototype.animate = origAnimate
    }
  })

  test('减少动效：没有补位动画，补上来的那张和垫层直接在各自的位置上', async () => {
    const { rerender } = render(<Harness messages={thread()} />)
    await waitFor(deck)

    rerender(<Harness messages={thread(['t1'])} />)
    expect(screen.getByText(URLS.t2)).toBeTruthy()
    expect(deck().textContent).toContain('待批准 (1 / 2)')
    expect(activeLayer().style.transform).not.toMatch(/translate|scale/)
    const ghosts = screen.getAllByTestId('approval-deck-ghost')
    expect(ghosts).toHaveLength(1)
    expect(ghosts[0]?.style.transform).toMatch(/translateY\(6px\)/)
  })
})
