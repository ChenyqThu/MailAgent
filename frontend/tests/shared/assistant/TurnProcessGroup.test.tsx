// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import i18n from '@shared/i18n'
import { DUR, EASE_OUT_CSS, MOTION_TOKENS } from '@shared/lib/motion-tokens'
import { AssistantMessage } from '@shared/assistant/components/message'
import { AgentAssistantMessage } from '@shared/components/agents/AgentMessage'
import { TurnProcessGroup } from '@shared/assistant/tools/generic/TurnProcessGroup'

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
    id: 'test-chat'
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
  status,
  messages,
  Assistant = AssistantMessage
}: {
  status: string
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

const USER = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'find redis docs' }] }

describe('TurnProcessGroup — unified auto-collapse timeline', () => {
  test('expands with active narration while streaming, then auto-collapses when prose begins', async () => {
    const runningTurn = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: '**Searching inbox**\nLooking closely', state: 'done' },
          {
            type: 'tool-email_search_fulltext',
            toolCallId: 't1',
            state: 'input-available',
            input: { query: 'redis timeout' }
          }
        ]
      }
    ]
    const { rerender } = render(<Harness status="streaming" messages={runningTurn} />)

    const toggle = await waitFor(() =>
      screen.getByTestId('turn-process-group').querySelector('button[aria-expanded]')
    )
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByText('正在全文搜索邮件「redis timeout」…').length).toBeGreaterThan(0)

    const settledWithProse = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: '**Searching inbox**\nLooking closely', state: 'done' },
          {
            type: 'tool-email_search_fulltext',
            toolCallId: 't1',
            state: 'output-available',
            input: { query: 'redis timeout' },
            output: { items: [{ internal_id: 1, subject: 'Redis fix' }] }
          },
          { type: 'text', text: '已经定位到相关邮件。' }
        ]
      }
    ]
    rerender(<Harness status="ready" messages={settledWithProse} />)

    await waitFor(() =>
      expect(
        screen
          .getByTestId('turn-process-group')
          .querySelector('button[aria-expanded]')
          ?.getAttribute('aria-expanded')
      ).toBe('false')
    )
    expect(screen.getByText(/已完成 2 步 · 全文搜索邮件/)).toBeTruthy()
    expect(screen.getByText('已经定位到相关邮件。')).toBeTruthy()
  })

  test('bounds live trace to last 3 steps with show-all toggle on AgentAssistantMessage', async () => {
    const manySteps = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'step 0', state: 'done' },
          {
            type: 'tool-email_search_fulltext',
            toolCallId: 't1',
            state: 'output-available',
            input: { query: 'first-hidden' },
            output: { items: [] }
          },
          {
            type: 'tool-email_get',
            toolCallId: 't2',
            state: 'output-available',
            input: {},
            output: {}
          },
          {
            type: 'tool-email_body',
            toolCallId: 't3',
            state: 'output-available',
            input: {},
            output: {}
          },
          {
            type: 'tool-kos_query',
            toolCallId: 't4',
            state: 'input-available',
            input: { q: 'visible-last' }
          }
        ]
      }
    ]
    render(<Harness status="streaming" messages={manySteps} Assistant={AgentAssistantMessage} />)

    const showAllBtn = await waitFor(() => screen.getByText('展开全部 5 步'))
    expect(screen.queryByText('first-hidden')).toBeNull()
    expect(screen.getByText('visible-last')).toBeTruthy()

    fireEvent.click(showAllBtn)
    await waitFor(() => expect(screen.getByText('first-hidden')).toBeTruthy())
  })

  test('renders indented steps without heavy box or competing shimmer inside group', async () => {
    const runningTurn = [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'text', text: '先核对历史告警邮件。' },
          { type: 'reasoning', text: 'checking inbox', state: 'done' },
          {
            type: 'tool-email_search_fulltext',
            toolCallId: 't1',
            state: 'input-available',
            input: { query: 'redis timeout' }
          }
        ]
      }
    ]
    render(<Harness status="streaming" messages={runningTurn} />)

    const group = await waitFor(() => screen.getByTestId('turn-process-group'))
    expect(group.className).not.toContain('bg-ink-2')
    expect(group.className).not.toContain('rounded-lg')
    expect(group.querySelector('.shimmer-text')).toBeNull()
    // 展开的步骤靠缩进表示层级，不画线。
    expect(group.querySelector('[class*="border"]')).toBeNull()
    expect(group.querySelectorAll('.timeline-step-enter').length).toBe(3)
    expect(screen.getByText('先核对历史告警邮件。')).toBeTruthy()
  })

  test('runs FLIP eviction ghost + WAAPI glide on live step increment when motion is allowed', async () => {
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
      const threeSteps = [
        USER,
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-email_search_fulltext',
              toolCallId: 't1',
              state: 'output-available',
              input: { query: 'evicted-step' },
              output: { items: [] }
            },
            {
              type: 'tool-email_get',
              toolCallId: 't2',
              state: 'output-available',
              input: {},
              output: {}
            },
            {
              type: 'tool-kos_query',
              toolCallId: 't3',
              state: 'input-available',
              input: { q: 'step-3' }
            }
          ]
        }
      ]

      const { rerender } = render(
        <Harness status="streaming" messages={threeSteps} Assistant={AgentAssistantMessage} />
      )
      await waitFor(() => expect(screen.getByText('evicted-step')).toBeTruthy())
      expect(animateSpy).not.toHaveBeenCalled()

      const fourSteps = [
        USER,
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-email_search_fulltext',
              toolCallId: 't1',
              state: 'output-available',
              input: { query: 'evicted-step' },
              output: { items: [] }
            },
            {
              type: 'tool-email_get',
              toolCallId: 't2',
              state: 'output-available',
              input: {},
              output: {}
            },
            {
              type: 'tool-email_body',
              toolCallId: 't3',
              state: 'output-available',
              input: {},
              output: {}
            },
            {
              type: 'tool-kos_query',
              toolCallId: 't4',
              state: 'input-available',
              input: { q: 'step-4' }
            }
          ]
        }
      ]

      rerender(
        <Harness status="streaming" messages={fourSteps} Assistant={AgentAssistantMessage} />
      )

      await waitFor(() => expect(screen.getByText('展开全部 4 步')).toBeTruthy())
      expect(animateSpy).toHaveBeenCalled()
      const firstCall = animateSpy.mock.calls[0] as unknown as [
        Keyframe[],
        KeyframeAnimationOptions
      ]
      expect(firstCall[0]).toEqual([
        { transform: expect.stringMatching(/^translateY\(\d+px\)$/) },
        { transform: 'translateY(0)' }
      ])
      expect(firstCall[1]).toMatchObject({ duration: DUR.base * 1000, easing: EASE_OUT_CSS })

      // Ghost clears after the base duration so the evicted step leaves the live DOM cleanly.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, DUR.base * 1000 + 100))
      })
      expect(screen.queryByText('evicted-step')).toBeNull()
      expect(screen.getByText('step-4')).toBeTruthy()
    } finally {
      Element.prototype.animate = origAnimate
      vi.unstubAllGlobals()
    }
  })

  test('keeps TurnProcessGroup exported', () => {
    expect(typeof TurnProcessGroup).toBe('function')
  })
})

function allowMotion(): void {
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

/** 一个三步的回合：done 为真时工具都已返回。每次调用都给新对象（convertMessage 按对象缓存）。 */
function threeStepTurn(done: boolean, prose?: string): unknown[] {
  const tool = (type: string, id: string, input: Record<string, unknown>): object =>
    done
      ? { type, toolCallId: id, state: 'output-available', input, output: { items: [] } }
      : { type, toolCallId: id, state: 'input-available', input }
  return [
    USER,
    {
      id: 'a1',
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: 'checking inbox', state: 'done' },
        tool('tool-email_search_fulltext', 't1', { query: 'redis timeout' }),
        tool('tool-kos_query', 't2', { q: 'okr' }),
        ...(prose ? [{ type: 'text', text: prose }] : [])
      ]
    }
  ]
}

function groupToggle(): Element | null {
  return screen.getByTestId('turn-process-group').querySelector('button[aria-expanded]')
}

describe('TurnProcessGroup — 回合结束时的错开收起', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('回合结束（后面没有正文）：可见步骤按 deal 令牌逐个淡出，淡完才收起', async () => {
    allowMotion()
    const { rerender } = render(<Harness status="streaming" messages={threeStepTurn(false)} />)
    await waitFor(() => expect(groupToggle()?.getAttribute('aria-expanded')).toBe('true'))

    rerender(<Harness status="ready" messages={threeStepTurn(true)} />)
    const group = screen.getByTestId('turn-process-group')
    await waitFor(() => expect(group.querySelectorAll('.timeline-step-exit').length).toBe(3))
    // 淡出期间还没收起，入场类全部换下。
    expect(groupToggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(group.querySelectorAll('.timeline-step-enter').length).toBe(0)
    const steps = Array.from(group.querySelectorAll<HTMLElement>('.timeline-step-exit'))
    const { stagger } = MOTION_TOKENS.deal
    expect(steps.map((el) => el.style.animationDelay)).toEqual(
      [0, stagger, stagger * 2].map((ms) => `${ms}ms`)
    )
    for (const el of steps) expect(el.style.animationDuration).toBe(`${DUR.fast * 1000}ms`)

    await waitFor(() => expect(groupToggle()?.getAttribute('aria-expanded')).toBe('false'))
    // 收起途中步骤停在淡出终态，不会再放一遍入场。
    expect(group.querySelectorAll('.timeline-step-enter').length).toBe(0)

    // 用户再展开：步骤回到入场类。
    fireEvent.click(groupToggle()!)
    expect(groupToggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(group.querySelectorAll('.timeline-step-exit').length).toBe(0)
    expect(group.querySelectorAll('.timeline-step-enter').length).toBe(3)
  })

  test('可见步骤多于 deal 的错开上限：第 maxStagger 项起与前一项同时淡出', async () => {
    allowMotion()
    const { stagger, maxStagger } = MOTION_TOKENS.deal
    const count = maxStagger + 2
    const turnOf = (done: boolean): unknown[] => [
      USER,
      {
        id: 'a1',
        role: 'assistant',
        parts: Array.from({ length: count }, (_, i) => {
          const live = !done && i === count - 1
          return {
            type: 'tool-kos_query',
            toolCallId: `t${i}`,
            state: live ? 'input-available' : 'output-available',
            input: { q: `q${i}` },
            ...(live ? {} : { output: {} })
          }
        })
      }
    ]
    const { rerender } = render(
      <Harness status="streaming" messages={turnOf(false)} Assistant={AgentAssistantMessage} />
    )
    fireEvent.click(await waitFor(() => screen.getByText(`展开全部 ${count} 步`)))

    rerender(<Harness status="ready" messages={turnOf(true)} Assistant={AgentAssistantMessage} />)
    const group = screen.getByTestId('turn-process-group')
    await waitFor(() => expect(group.querySelectorAll('.timeline-step-exit').length).toBe(count))
    const delays = Array.from(group.querySelectorAll<HTMLElement>('.timeline-step-exit')).map(
      (el) => el.style.animationDelay
    )
    const capped = Array.from(
      { length: count },
      (_, i) => `${Math.min(i, maxStagger - 1) * stagger}ms`
    )
    expect(delays).toEqual(capped)
    expect(delays[maxStagger]).toBe(delays[maxStagger - 1])
  })

  test('正文开始流式输出：照旧立即收起，不错开', async () => {
    allowMotion()
    const { rerender } = render(<Harness status="streaming" messages={threeStepTurn(false)} />)
    await waitFor(() => expect(groupToggle()?.getAttribute('aria-expanded')).toBe('true'))

    rerender(<Harness status="streaming" messages={threeStepTurn(true, '已经定位到相关邮件。')} />)
    await waitFor(() => expect(screen.getByText('已经定位到相关邮件。')).toBeTruthy())
    expect(groupToggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(
      screen.getByTestId('turn-process-group').querySelectorAll('.timeline-step-exit').length
    ).toBe(0)
  })

  test('减少动效：回合结束立即收起，不错开', async () => {
    const { rerender } = render(<Harness status="streaming" messages={threeStepTurn(false)} />)
    await waitFor(() => expect(groupToggle()?.getAttribute('aria-expanded')).toBe('true'))

    rerender(<Harness status="ready" messages={threeStepTurn(true)} />)
    await waitFor(() => expect(groupToggle()?.getAttribute('aria-expanded')).toBe('false'))
    expect(
      screen.getByTestId('turn-process-group').querySelectorAll('.timeline-step-exit').length
    ).toBe(0)
  })

  test('减少动效：滚动窗口不滑动', async () => {
    const animateSpy = vi.fn()
    const origAnimate = Element.prototype.animate
    Element.prototype.animate = animateSpy
    try {
      const steps = (n: number): unknown[] => [
        USER,
        {
          id: 'a1',
          role: 'assistant',
          parts: Array.from({ length: n }, (_, i) => ({
            type: 'tool-kos_query',
            toolCallId: `t${i}`,
            state: i === n - 1 ? 'input-available' : 'output-available',
            input: { q: `q${i}` },
            ...(i === n - 1 ? {} : { output: {} })
          }))
        }
      ]
      const { rerender } = render(
        <Harness status="streaming" messages={steps(3)} Assistant={AgentAssistantMessage} />
      )
      await waitFor(() => expect(screen.getByText('q2')).toBeTruthy())
      rerender(<Harness status="streaming" messages={steps(4)} Assistant={AgentAssistantMessage} />)
      await waitFor(() => expect(screen.getByText('展开全部 4 步')).toBeTruthy())
      expect(animateSpy).not.toHaveBeenCalled()
    } finally {
      Element.prototype.animate = origAnimate
    }
  })
})

describe('chat-motion.css — 时间线步骤的入场和淡出', () => {
  const css = readFileSync(
    resolve(__dirname, '../../../src/electron/renderer/styles/chat-motion.css'),
    'utf8'
  )
  function rule(selector: string): string {
    const start = css.indexOf(`${selector} {`)
    expect(start).toBeGreaterThanOrEqual(0)
    return css.slice(start, css.indexOf('}', start))
  }

  test('入场时长取令牌档，不写字面量', () => {
    const enter = rule('.timeline-step-enter')
    expect(enter).toContain("theme('transitionDuration.base')")
    expect(enter).not.toMatch(/\d+m?s/)
  })

  test('淡出类只动 opacity，减少动效时关掉', () => {
    const exit = css.slice(css.indexOf('@keyframes timeline-step-out'))
    expect(exit.slice(0, exit.indexOf('.timeline-step-exit'))).not.toMatch(/transform|filter/)
    const allReduced = css.split('@media (prefers-reduced-motion: reduce)').slice(1).join('\n')
    expect(allReduced).toMatch(/\.timeline-step-exit,[^{]*\{\s*animation: none !important;/)
  })
})
