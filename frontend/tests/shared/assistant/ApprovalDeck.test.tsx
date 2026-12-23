// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import { AssistantMessage } from '@shared/assistant/components/message'
import { AgentAssistantMessage } from '@shared/components/agents/AgentMessage'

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
})

function stubChatHelpers(
  status: string,
  messages: unknown[]
): Parameters<typeof useAISDKRuntime>[0] {
  return {
    status,
    messages,
    error: undefined,
    setMessages: () => {},
    sendMessage: async () => {},
    regenerate: async () => {},
    stop: () => {},
    addToolResult: () => {},
    addToolOutput: () => {},
    addToolApprovalResponse: () => {},
    id: 'test-approval-deck'
  } as unknown as Parameters<typeof useAISDKRuntime>[0]
}

function TestUser(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts />
    </MessagePrimitive.Root>
  )
}

function Harness({
  status = 'ready',
  messages,
  Assistant = AssistantMessage
}: {
  status?: string
  messages: unknown[]
  Assistant?: React.ComponentType
}): React.JSX.Element {
  const runtime = useAISDKRuntime(stubChatHelpers(status, messages))
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages
            components={{ UserMessage: TestUser, AssistantMessage: Assistant }}
          />
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  )
}

const USER = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'fetch these pages' }] }

function pendingFetchPart(id: string, url: string) {
  return {
    type: 'tool-web_fetch',
    toolCallId: id,
    state: 'approval-requested',
    input: { url },
    approval: { id: `apr-${id}` }
  }
}

function approvedFetchPart(id: string, url: string) {
  return {
    type: 'tool-web_fetch',
    toolCallId: id,
    state: 'output-available',
    input: { url },
    output: { ok: true },
    approval: { id: `apr-${id}`, approved: true }
  }
}

describe('ApprovalDeck — stacked multi-approval presentation', () => {
  test('groups >= 2 contiguous pending approvals into a deck with counter, ghost stack, and prev/next navigation', async () => {
    const messages = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          pendingFetchPart('t1', 'https://example.test/one'),
          pendingFetchPart('t2', 'https://example.test/two')
        ]
      }
    ]

    render(<Harness messages={messages} />)

    const deck = await waitFor(() => screen.getByTestId('approval-deck'))
    expect(deck.textContent).toContain('待批准 1 / 2')
    expect(screen.getByText('https://example.test/one')).toBeTruthy()
    expect(screen.queryByText('https://example.test/two')).toBeNull()

    // Two pending approvals -> 1 subtle depth card behind the active card
    expect(screen.getAllByTestId('approval-deck-ghost')).toHaveLength(1)

    const prevBtn = screen.getByRole('button', { name: '上一项' }) as HTMLButtonElement
    const nextBtn = screen.getByRole('button', { name: '下一项' }) as HTMLButtonElement
    expect(prevBtn.disabled).toBe(true)
    expect(nextBtn.disabled).toBe(false)

    fireEvent.click(nextBtn)
    await waitFor(() => expect(screen.getByText('https://example.test/two')).toBeTruthy())
    expect(deck.textContent).toContain('待批准 2 / 2')
    expect(screen.queryByText('https://example.test/one')).toBeNull()
    expect(prevBtn.disabled).toBe(false)
    expect(nextBtn.disabled).toBe(true)

    fireEvent.click(prevBtn)
    await waitFor(() => expect(screen.getByText('https://example.test/one')).toBeTruthy())
    expect(deck.textContent).toContain('待批准 1 / 2')
  })

  test('← / → switch cards, focus lands on the new card and never on its Approve button', async () => {
    render(
      <Harness
        Assistant={AgentAssistantMessage}
        messages={[
          USER,
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              pendingFetchPart('t1', 'https://example.test/one'),
              pendingFetchPart('t2', 'https://example.test/two')
            ]
          }
        ]}
      />
    )
    await waitFor(() => screen.getByTestId('approval-deck'))
    const first = screen.getByRole('group')
    expect(document.activeElement).toBe(first)

    // Switching away from a control inside the card must not act on either card.
    screen.getByRole('button', { name: '批准' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(screen.getByText('https://example.test/two')).toBeTruthy()
    const second = screen.getByRole('group')
    expect(second).not.toBe(first)
    expect(document.activeElement).toBe(second)

    fireEvent.keyDown(second, { key: 'ArrowLeft', altKey: true })
    expect(screen.getByText('https://example.test/two')).toBeTruthy()
    fireEvent.keyDown(second, { key: 'ArrowLeft' })
    expect(screen.getByText('https://example.test/one')).toBeTruthy()

    // Typing a rejection reason keeps the arrows for the caret.
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    fireEvent.keyDown(screen.getByLabelText('拒绝理由（可选）'), { key: 'ArrowRight' })
    expect(screen.getByText('https://example.test/one')).toBeTruthy()
  })

  test('auto-clamps active index when 3 approvals shrink to 2, then unwraps cleanly when 1 remains', async () => {
    const threePending = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          pendingFetchPart('t1', 'https://example.test/one'),
          pendingFetchPart('t2', 'https://example.test/two'),
          pendingFetchPart('t3', 'https://example.test/three')
        ]
      }
    ]

    const { rerender } = render(
      <Harness messages={threePending} Assistant={AgentAssistantMessage} />
    )

    const deck = await waitFor(() => screen.getByTestId('approval-deck'))
    expect(deck.textContent).toContain('待批准 1 / 3')
    // Three pending approvals -> capped at 2 ghost stack layers
    expect(screen.getAllByTestId('approval-deck-ghost')).toHaveLength(2)

    const nextBtn = screen.getByRole('button', { name: '下一项' })
    fireEvent.click(nextBtn)
    fireEvent.click(nextBtn)
    await waitFor(() => expect(screen.getByText('https://example.test/three')).toBeTruthy())
    expect(deck.textContent).toContain('待批准 3 / 3')

    // Resolve the 3rd approval -> deck shrinks to [0, 1], activeIndex clamps safely from 2 -> 1
    const twoPending = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          pendingFetchPart('t1', 'https://example.test/one'),
          pendingFetchPart('t2', 'https://example.test/two'),
          approvedFetchPart('t3', 'https://example.test/three')
        ]
      }
    ]
    rerender(<Harness messages={twoPending} Assistant={AgentAssistantMessage} />)

    await waitFor(() =>
      expect(screen.getByTestId('approval-deck').textContent).toContain('待批准 2 / 2')
    )
    expect(screen.getByText('https://example.test/two')).toBeTruthy()
    expect(screen.getAllByTestId('approval-deck-ghost')).toHaveLength(1)

    // Resolve the 2nd approval -> only 1 pending left -> unwraps out of ApprovalDeck
    const onePending = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          pendingFetchPart('t1', 'https://example.test/one'),
          approvedFetchPart('t2', 'https://example.test/two'),
          approvedFetchPart('t3', 'https://example.test/three')
        ]
      }
    ]
    rerender(<Harness messages={onePending} Assistant={AgentAssistantMessage} />)

    await waitFor(() => expect(screen.queryByTestId('approval-deck')).toBeNull())
    expect(screen.getByText('https://example.test/one')).toBeTruthy()
  })

  test('does NOT render ApprovalDeck for a single pending approval', async () => {
    const messages = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [pendingFetchPart('t1', 'https://example.test/solo')]
      }
    ]

    render(<Harness messages={messages} />)

    await waitFor(() => expect(screen.getByText('https://example.test/solo')).toBeTruthy())
    expect(screen.queryByTestId('approval-deck')).toBeNull()
  })

  test('triggers WAAPI transition on card navigation when reduced motion is off', async () => {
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
    const cancelSpy = vi.fn()
    const animateSpy = vi.fn(() => ({ cancel: cancelSpy }) as unknown as Animation)
    const origAnimate = Element.prototype.animate
    Element.prototype.animate = animateSpy

    try {
      const messages = [
        USER,
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            pendingFetchPart('t1', 'https://example.test/one'),
            pendingFetchPart('t2', 'https://example.test/two')
          ]
        }
      ]
      render(<Harness messages={messages} />)
      await waitFor(() => screen.getByTestId('approval-deck'))
      expect(animateSpy).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: '下一项' }))
      await waitFor(() => expect(screen.getByText('https://example.test/two')).toBeTruthy())
      expect(animateSpy).toHaveBeenCalledTimes(1)
      const [, options] = animateSpy.mock.calls[0] as unknown as [
        Keyframe[],
        KeyframeAnimationOptions
      ]
      expect(options).toMatchObject({
        duration: 220,
        easing: 'cubic-bezier(0.4, 0, 0.2, 1)'
      })
    } finally {
      Element.prototype.animate = origAnimate
      vi.unstubAllGlobals()
    }
  })
})
