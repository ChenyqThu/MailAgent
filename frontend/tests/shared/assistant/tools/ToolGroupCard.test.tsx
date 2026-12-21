// @vitest-environment happy-dom
//
// harness-chat lane B — ToolGroupCard folds consecutive tool calls. Driven through the REAL ai-sdk
// runtime (useAISDKRuntime → converter → store → MessagePrimitive.Parts ToolGroup slot) so the
// grouping ranges + the parts the summary reads are production-derived. Asserts the two 灾难级 red
// lines plus the count/state header and auto-collapse:
//   ① a single tool renders BARE (no group chrome — zero regression vs the pre-grouping layout).
//   ② a group with an approval-requested / errored tool is FORCE-EXPANDED and cannot be collapsed.
// 运行中的组头只在没有更高优先级的流光时才流光（全页同一时刻最多一处，回合头像行优先）。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  type ReasoningMessagePartProps
} from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import { ReasoningText } from '@shared/assistant/components/markdown-text'
import { TurnPresenceRow } from '@shared/assistant/components/TurnPresence'
import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'
import { ToolGroupCard } from '@shared/assistant/tools/generic/ToolGroupCard'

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
  vi.unstubAllGlobals()
})

/** 退出套件默认的减少动效（先例：TurnPresence.test.tsx）。afterEach 负责还原。 */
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

function stubChatHelpers(status: string, messages: unknown[]): Parameters<typeof useAISDKRuntime>[0] {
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

// Bare tool marker so the group has children without pulling the A2UI cards in. ToolGroupCard reads
// the summary from the store parts, independent of this renderer.
const PARTS = {
  tools: { Fallback: ({ toolName }: { toolName: string }) => <span data-testid="tool">{toolName}</span> },
  ToolGroup: ToolGroupCard
} as unknown as React.ComponentProps<typeof MessagePrimitive.Parts>['components']

function TestAssistant(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={PARTS} />
    </MessagePrimitive.Root>
  )
}
function TestUser(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts />
    </MessagePrimitive.Root>
  )
}

function Harness({ status, messages }: { status: string; messages: unknown[] }): React.JSX.Element {
  const runtime = useAISDKRuntime(stubChatHelpers(status, messages))
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages
            components={{ UserMessage: TestUser, AssistantMessage: TestAssistant }}
          />
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  )
}

const USER = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }

const toolWire = (
  name: string,
  id: string,
  over: Record<string, unknown> = { state: 'input-available', input: {} }
): Record<string, unknown> => ({ type: `tool-${name}`, toolCallId: id, ...over })

const done = (name: string, id: string): Record<string, unknown> =>
  toolWire(name, id, { state: 'output-available', input: {}, output: { ok: true } })

function assistant(parts: unknown[]): Record<string, unknown> {
  return { id: 'a1', role: 'assistant', parts }
}

function reasoning(running: boolean): ReasoningMessagePartProps {
  return {
    type: 'reasoning',
    text: '先看一遍来信。',
    status: { type: running ? 'running' : 'complete' }
  } as unknown as ReasoningMessagePartProps
}

describe('ToolGroupCard — RED LINE ①: single tool renders bare', () => {
  test('a lone tool call has NO group header and no group toggle button', async () => {
    render(
      <Harness status="streaming" messages={[USER, assistant([toolWire('email_search', 't1')])]} />
    )
    await waitFor(() => expect(screen.getByTestId('tool')).toBeTruthy())
    // no group header text, no group button.
    expect(screen.queryByText(/正在使用工具|使用了|待批准|有失败/)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('ToolGroupCard — running / done header + auto-collapse', () => {
  const RUNNING_GROUP = [
    USER,
    assistant([toolWire('email_search', 't1'), toolWire('kos_query', 't2'), toolWire('email_get', 't3')])
  ]

  test('multiple running tools → one running-header group', async () => {
    render(<Harness status="streaming" messages={RUNNING_GROUP} />)
    await waitFor(() => expect(screen.getByText('正在使用工具…')).toBeTruthy())
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-expanded')).toBe('true') // running → expanded
    // all three tool markers present inside the group.
    expect(screen.getAllByTestId('tool')).toHaveLength(3)
  })

  test('running header shimmers when no higher-priority shimmer holds the claim', async () => {
    allowMotion()
    render(<Harness status="streaming" messages={RUNNING_GROUP} />)
    const button = await waitFor(() => screen.getByRole('button'))
    await waitFor(() => expect(button.querySelector('.shimmer-text')).toBeTruthy())
    expect(button.querySelector('.shimmer-text-base')!.textContent).toBe('正在使用工具…')
  })

  test('回合头像行在流光时组头让开：同样的字、静态；头像行不流光了组头才流光', async () => {
    allowMotion()
    const tree = (stage: TurnStage): React.JSX.Element => (
      <>
        <TurnPresenceRow stage={stage} stallLevel={0} completed={false} />
        <Harness status="streaming" messages={RUNNING_GROUP} />
      </>
    )
    const view = render(tree('thinking'))
    // 静态字只有一个文本节点（流光时 base 和 hi 两层各一个，getByText 会报多个）
    await waitFor(() => expect(screen.getByText('正在使用工具…')).toBeTruthy())
    const button = screen.getByRole('button')
    expect(button.querySelector('.shimmer-text')).toBeNull()
    expect(screen.getByTestId('turn-presence').querySelector('.shimmer-text')).toBeTruthy()
    expect(button.getAttribute('aria-expanded')).toBe('true')

    view.rerender(tree('awaiting-approval'))
    await waitFor(() => expect(button.querySelector('.shimmer-text')).toBeTruthy())
    expect(screen.getByTestId('turn-presence').querySelector('.shimmer-text')).toBeNull()
  })

  // 裸渲染的单工具组没有组头：它要是也去认领，会把别处的流光拿走，自己却什么都不画。
  test('单工具的组在运行中不认领：思考块标题照常流光', async () => {
    allowMotion()
    const tree = (withTool: boolean): React.JSX.Element => (
      <>
        <ReasoningText {...reasoning(true)} />
        {withTool && (
          <Harness status="streaming" messages={[USER, assistant([toolWire('email_search', 't1')])]} />
        )}
      </>
    )
    const view = render(tree(false))
    expect(document.querySelector('.shimmer-text-base')!.textContent).toBe('思考中…')

    // 单工具的组后挂载，认领时刻更晚：它要是认领了就会赢
    view.rerender(tree(true))
    await waitFor(() => expect(screen.getByTestId('tool')).toBeTruthy())
    expect(document.querySelectorAll('.shimmer-text')).toHaveLength(1)
    expect(document.querySelector('.shimmer-text-base')!.textContent).toBe('思考中…')
  })

  test('已经结束的思考块不占认领：运行中的工具组头照常流光', async () => {
    allowMotion()
    const tree = (withReasoning: boolean): React.JSX.Element => (
      <>
        <Harness status="streaming" messages={RUNNING_GROUP} />
        {withReasoning && <ReasoningText {...reasoning(false)} />}
      </>
    )
    const view = render(tree(false))
    const header = await waitFor(() => screen.getByRole('button'))
    await waitFor(() => expect(header.querySelector('.shimmer-text')).toBeTruthy())

    // 结束的思考块后挂载，认领时刻更晚：它要是也认领就会赢
    view.rerender(tree(true))
    expect(screen.getByText('思考过程')).toBeTruthy()
    expect(header.querySelector('.shimmer-text')).toBeTruthy()
    expect(document.querySelectorAll('.shimmer-text')).toHaveLength(1)
  })

  test('all-done group (history) → count header + starts collapsed (auto-collapse)', async () => {
    render(
      <Harness
        status="ready"
        messages={[USER, assistant([done('email_search', 't1'), done('kos_query', 't2'), done('email_get', 't3')])]}
      />
    )
    await waitFor(() => expect(screen.getByText('使用了 3 个工具')).toBeTruthy())
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('ToolGroupCard — RED LINE ②: force-expand, cannot collapse', () => {
  test('group containing an approval tool → awaiting header, expanded, click cannot collapse', async () => {
    render(
      <Harness
        status="streaming"
        messages={[
          USER,
          assistant([
            done('email_search', 't1'),
            toolWire('email_draft_reply', 't2', {
              state: 'approval-requested',
              input: {},
              approval: { id: 'ap1' }
            })
          ])
        ]}
      />
    )
    await waitFor(() => expect(screen.getByText('待批准')).toBeTruthy())
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    // clicking must NOT collapse a force-expanded group (the approval card would vanish).
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })

  test('group containing an errored tool → error header, force-expanded', async () => {
    render(
      <Harness
        status="ready"
        messages={[
          USER,
          assistant([
            done('email_search', 't1'),
            toolWire('email_get', 't2', { state: 'output-error', input: {}, errorText: 'boom' })
          ])
        ]}
      />
    )
    await waitFor(() => expect(screen.getByText('2 个工具 · 有失败')).toBeTruthy())
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })
})
