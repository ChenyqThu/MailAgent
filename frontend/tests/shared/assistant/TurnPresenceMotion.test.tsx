// @vitest-environment happy-dom
//
// 回合头像行接进共享层（shared/agent-activity）的三件事：
//   1. 头像外壳之外的指示层：每个阶段画哪个状态；等待审批时只有圆点；减少动效下不循环。
//   2. 文案换句：离场的旧句不流光；工具参数逐字流入时原地更新；减少动效直接替换、没有第二层。
//   3. 流光认领：回合头像行、思考块标题、工具组头同一时刻最多一处，头像行优先。
// 阶段文案、celebrate 时序、秒表、接线纪律（isLast / readOnly）在 TurnPresence.test.tsx，本文件不重复。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  type ReasoningMessagePartProps
} from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import {
  BackgroundRunPresence,
  CELEBRATE_FADE_MS,
  CELEBRATE_HOLD_MS,
  TurnPresence,
  TurnPresenceEmpty,
  TurnPresenceRow
} from '@shared/assistant/components/TurnPresence'
import { ReasoningText } from '@shared/assistant/components/markdown-text'
import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'
import { ToolGroupCard } from '@shared/assistant/tools/generic/ToolGroupCard'
import { DUR } from '@shared/lib/motion-tokens'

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
  vi.restoreAllMocks()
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

function row(): HTMLElement {
  return screen.getByTestId('turn-presence')
}

function indicatorOf(el: HTMLElement): HTMLElement {
  return el.querySelector<HTMLElement>('[data-aa-indicator]')!
}

function shimmerCount(el: ParentNode = document): number {
  return el.querySelectorAll('.shimmer-text').length
}

function presence(stage: TurnStage, extra: Partial<Parameters<typeof TurnPresenceRow>[0]> = {}) {
  return <TurnPresenceRow stage={stage} stallLevel={1} completed={false} {...extra} />
}

function reasoning(running: boolean): ReasoningMessagePartProps {
  return {
    type: 'reasoning',
    text: '先看一遍来信。',
    status: { type: running ? 'running' : 'complete' }
  } as unknown as ReasoningMessagePartProps
}

// --- 等值换令牌 -------------------------------------------------------------------------------

test('淡出的卸载计时取 DUR.slow：和整行的 duration-slow 过渡同值', () => {
  expect(CELEBRATE_FADE_MS).toBe(DUR.slow * 1000)
})

// --- 指示层 -----------------------------------------------------------------------------------

describe('指示层 — 每个阶段画哪个状态', () => {
  test.each([
    ['connecting', 'checking'],
    ['thinking', 'checking'],
    ['calling-tool', 'running'],
    ['writing', 'drafting'],
    ['awaiting-approval', 'waiting'],
    ['stalled', 'stuck'],
    ['error', 'error']
  ] as [TurnStage, string][])('%s → %s', (stage, visual) => {
    render(presence(stage, { toolName: 'web_search' }))
    expect(indicatorOf(row()).dataset.visual).toBe(visual)
  })

  test('真完成：庆祝期间是「完成」的勾，淡出时也不变', () => {
    allowMotion()
    vi.useFakeTimers()
    const view = render(presence('writing'))
    view.rerender(<TurnPresenceRow stage="idle" stallLevel={0} completed={true} />)
    expect(row().dataset.botState).toBe('celebrate')
    expect(indicatorOf(row()).dataset.visual).toBe('done')

    act(() => vi.advanceTimersByTime(CELEBRATE_HOLD_MS))
    expect(row().className).toContain('opacity-0')
    expect(indicatorOf(row()).dataset.visual).toBe('done')
  })

  test('中止（没有真完成）：行直接消失，不会出现「完成」的勾', () => {
    allowMotion()
    const view = render(presence('writing'))
    view.rerender(<TurnPresenceRow stage="idle" stallLevel={0} completed={false} />)
    expect(screen.queryByTestId('turn-presence')).toBeNull()
  })

  test('指示层是头像外壳的兄弟，不在带 overflow-hidden 的外壳里面', () => {
    render(presence('thinking'))
    const shell = row().querySelector('svg')!.parentElement!
    const indicator = indicatorOf(row())
    expect(shell.className).toContain('overflow-hidden')
    expect(shell.contains(indicator)).toBe(false)
    expect(indicator.parentElement).toBe(shell.parentElement)
    // 外壳在前、指示层在后：指示画在头像上面
    expect(shell.nextElementSibling).toBe(indicator)
  })

  // 环贴着 bot 头像的轮廓画；上传图铺满外壳，环会压在图的四角上。
  test.each([
    ['thinking', 'resting'],
    ['calling-tool', 'resting'],
    ['stalled', 'resting'],
    ['writing', 'drafting'],
    ['awaiting-approval', 'waiting'],
    ['error', 'error']
  ] as [TurnStage, string][])('上传图头像：%s 画 %s（不画环，角标照常）', (stage, visual) => {
    const src = `data:image/webp;base64,${'A'.repeat(24)}`
    render(presence(stage, { imageSrc: src, toolName: 'web_search' }))
    const shell = row().querySelector('img')!.parentElement!
    expect(shell.nextElementSibling).toBe(indicatorOf(row()))
    expect(indicatorOf(row()).dataset.visual).toBe(visual)
  })

  test.each([[true], [false]])(
    '等待审批只有圆点：没有文字、没有秒表（允许动效 = %s）',
    async (motion) => {
      if (motion) allowMotion()
      render(presence('awaiting-approval'))
      expect(indicatorOf(row()).dataset.visual).toBe('waiting')
      expect(row().querySelector('[data-aa-dot]')).toBeTruthy()
      // 等一会儿：秒表不会自己长出来，圆点里也没有数字
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(row().textContent).toBe('')
      expect(screen.queryByTitle('本回合已运行')).toBeNull()
    }
  )
})

describe('指示层 — 循环和减少动效', () => {
  test.each([
    'connecting',
    'thinking',
    'calling-tool',
    'writing',
    'awaiting-approval',
    'stalled',
    'error'
  ] as TurnStage[])('减少动效（套件默认）：%s 不循环', (stage) => {
    render(presence(stage, { toolName: 'web_search' }))
    const indicator = indicatorOf(row())
    expect(indicator.dataset.reduced).toBe('true')
    expect(indicator.dataset.loop).toBe('false')
  })

  test.each([
    ['connecting', 'true'],
    ['thinking', 'true'],
    ['calling-tool', 'true'],
    ['writing', 'true'],
    ['awaiting-approval', 'false'],
    ['stalled', 'false'],
    ['error', 'false']
  ] as [TurnStage, string][])('允许动效：%s 的 data-loop 为 %s', (stage, loop) => {
    allowMotion()
    render(presence(stage, { toolName: 'web_search' }))
    expect(indicatorOf(row()).dataset.loop).toBe(loop)
  })

  test('同屏两行都在进行中：只有一个指示层在循环', () => {
    allowMotion()
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      <>
        {presence('thinking')}
        <BackgroundRunPresence active startedAt={null} />
      </>
    )
    const loops = [
      indicatorOf(row()).dataset.loop,
      indicatorOf(screen.getByTestId('background-run-presence')).dataset.loop
    ]
    expect(loops.filter((v) => v === 'true')).toHaveLength(1)
  })
})

// --- 换句 -------------------------------------------------------------------------------------

describe('文案换句', () => {
  test('减少动效（套件默认）：直接替换，没有第二层，也没有换句的壳', () => {
    const view = render(presence('thinking'))
    expect(screen.getByText('AI 思考中…')).toBeTruthy()

    view.rerender(presence('writing'))
    expect(screen.queryByText('AI 思考中…')).toBeNull()
    const sentence = screen.getByText('正在回复…')
    expect(sentence.parentElement!.className).toBe('min-w-0 truncate')
    expect(sentence.parentElement!.parentElement).toBe(row())
  })

  test('允许动效：旧句离场时是静态字，换句的一瞬间整行只有一处流光', () => {
    allowMotion()
    const view = render(presence('thinking'))
    expect(shimmerCount(row())).toBe(1)

    view.rerender(presence('writing'))
    // 旧句还在页面上（正在上移淡出），但已经不是流光：只剩一个文本节点
    const leaving = screen.getByText('AI 思考中…')
    expect(leaving.closest('.shimmer-text')).toBeNull()
    expect(shimmerCount(row())).toBe(1)
    expect(row().querySelector('.shimmer-text')!.textContent).toContain('正在回复…')
  })

  test('允许动效：进入等待审批，旧句离场时不流光，整行没有流光', () => {
    allowMotion()
    const view = render(presence('calling-tool', { toolName: 'web_search' }))
    expect(shimmerCount(row())).toBe(1)

    view.rerender(presence('awaiting-approval'))
    expect(shimmerCount(row())).toBe(0)
  })

  test('允许动效：同一个工具的参数逐字流入时原地更新，不留下离场的旧句', () => {
    allowMotion()
    const view = render(
      presence('calling-tool', { toolName: 'web_search', liveLabel: '正在联网搜索「a」…' })
    )
    view.rerender(
      presence('calling-tool', { toolName: 'web_search', liveLabel: '正在联网搜索「ab」…' })
    )
    expect(screen.queryByText('正在联网搜索「a」…')).toBeNull()
    expect(shimmerCount(row())).toBe(1)
    expect(row().querySelector('.shimmer-text-base')!.textContent).toBe('正在联网搜索「ab」…')
  })

  test('允许动效：换了一个工具是换句，旧句离场', () => {
    allowMotion()
    const view = render(
      presence('calling-tool', { toolName: 'web_search', liveLabel: '正在联网搜索「a」…' })
    )
    view.rerender(
      presence('calling-tool', { toolName: 'email_search', liveLabel: '正在搜索邮件「a」…' })
    )
    expect(screen.getByText('正在联网搜索「a」…').closest('.shimmer-text')).toBeNull()
    expect(shimmerCount(row())).toBe(1)
  })
})

// --- 流光认领 ---------------------------------------------------------------------------------

describe('流光认领 — 同一时刻最多一处，回合头像行优先', () => {
  test('头像行在流光：思考块标题是同样的字、静态；头像行先挂载也一样赢', () => {
    allowMotion()
    render(
      <>
        {presence('thinking')}
        <ReasoningText {...reasoning(true)} />
      </>
    )
    expect(shimmerCount()).toBe(1)
    expect(shimmerCount(row())).toBe(1)
    // 静态字：只有一个文本节点（流光时 base 和 hi 两层各一个）
    expect(screen.getByText('思考中…').closest('.shimmer-text')).toBeNull()
  })

  test('思考块后来才开始：抢不走头像行的流光', () => {
    allowMotion()
    const tree = (running: boolean): React.JSX.Element => (
      <>
        {presence('thinking')}
        <ReasoningText {...reasoning(running)} />
      </>
    )
    const view = render(tree(false))
    view.rerender(tree(true))
    expect(shimmerCount()).toBe(1)
    expect(shimmerCount(row())).toBe(1)
  })

  test.each(['stalled', 'awaiting-approval', 'error'] as TurnStage[])(
    '头像行进入 %s（不流光）：流光让给思考块标题；回到进行中再拿回来',
    (stage) => {
      allowMotion()
      const tree = (s: TurnStage): React.JSX.Element => (
        <>
          {presence(s)}
          <ReasoningText {...reasoning(true)} />
        </>
      )
      const view = render(tree('thinking'))
      expect(shimmerCount(row())).toBe(1)

      view.rerender(tree(stage))
      expect(shimmerCount(row())).toBe(0)
      expect(shimmerCount()).toBe(1)
      expect(document.querySelector('.shimmer-text')!.textContent).toContain('思考中…')

      view.rerender(tree('writing'))
      expect(shimmerCount()).toBe(1)
      expect(shimmerCount(row())).toBe(1)
    }
  )

  test('后台在场行和回合行同一个优先级：它在流光时思考块标题不流光', () => {
    allowMotion()
    render(
      <>
        <BackgroundRunPresence active startedAt={null} />
        <ReasoningText {...reasoning(true)} />
      </>
    )
    expect(shimmerCount()).toBe(1)
    expect(shimmerCount(screen.getByTestId('background-run-presence'))).toBe(1)
    expect(indicatorOf(screen.getByTestId('background-run-presence')).dataset.visual).toBe(
      'running'
    )
  })

  // 头像行自己没认领到时也不流光：同优先级的两行同时进行中，只有后认领的那一行流光。
  test.each([
    ['回合行先挂载，后台在场行后挂载', 'background-run-presence'],
    ['后台在场行先挂载，回合行后挂载', 'turn-presence']
  ])('同优先级的两行同时进行中（%s）：只有后认领的一行流光', (_order, winner) => {
    allowMotion()
    const turn = presence('thinking')
    const background = <BackgroundRunPresence active startedAt={null} />
    render(
      winner === 'turn-presence' ? (
        <>
          {background}
          {turn}
        </>
      ) : (
        <>
          {turn}
          {background}
        </>
      )
    )
    expect(shimmerCount()).toBe(1)
    expect(shimmerCount(screen.getByTestId(winner))).toBe(1)
  })

  test('两处回合行同时进行中：只有后挂载的一处流光，另一处是同样的字、静态', () => {
    allowMotion()
    render(
      <>
        <div data-testid="first">{presence('thinking')}</div>
        <div data-testid="second">{presence('writing')}</div>
      </>
    )
    expect(shimmerCount()).toBe(1)
    expect(shimmerCount(screen.getByTestId('second'))).toBe(1)
    expect(screen.getByText('AI 思考中…').closest('.shimmer-text')).toBeNull()
  })
})

// --- 三处同时进行中（真实 runtime 管线） ------------------------------------------------------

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

const PARTS = {
  Empty: TurnPresenceEmpty,
  Text: ({ text }: { text: string }) => <span>{text}</span>,
  Reasoning: ReasoningText,
  tools: {
    Fallback: ({ toolName }: { toolName: string }) => <span data-testid="tool">{toolName}</span>
  },
  ToolGroup: ToolGroupCard
} as unknown as React.ComponentProps<typeof MessagePrimitive.Parts>['components']

function TestAssistant(): React.JSX.Element {
  return (
    <MessagePrimitive.Root>
      <TurnPresence />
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

/** 两个工具还在跑（成组，组头「正在使用工具…」），后面的思考块正在流式输出，回合阶段是思考：
 *  回合头像行、思考块标题、工具组头三处都处于进行中。 */
const ALL_THREE_LIVE = [
  USER,
  {
    id: 'a1',
    role: 'assistant',
    parts: [
      { type: 'tool-email_search', toolCallId: 't1', state: 'input-available', input: {} },
      { type: 'tool-kos_query', toolCallId: 't2', state: 'input-available', input: {} },
      { type: 'reasoning', text: '先看一遍来信。', state: 'streaming' }
    ]
  }
]

describe('三处同时进行中', () => {
  test('允许动效：只有回合头像行在流光，思考块标题和工具组头是静态字', async () => {
    allowMotion()
    render(<Harness status="streaming" messages={ALL_THREE_LIVE} />)
    // 三处都在场，且各自处于进行中的写法
    await waitFor(() => expect(screen.getByText('正在使用工具…')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('思考中…')).toBeTruthy())
    expect(row().dataset.botState).toBe('thinking')

    await waitFor(() => expect(shimmerCount(row())).toBe(1))
    expect(shimmerCount()).toBe(1)
    expect(screen.getByText('正在使用工具…').closest('.shimmer-text')).toBeNull()
    expect(screen.getByText('思考中…').closest('.shimmer-text')).toBeNull()
  })

  test('减少动效（套件默认）：三处都是静态字', async () => {
    render(<Harness status="streaming" messages={ALL_THREE_LIVE} />)
    await waitFor(() => expect(screen.getByText('正在使用工具…')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('思考中…')).toBeTruthy())
    expect(screen.getByTestId('turn-presence')).toBeTruthy()
    expect(shimmerCount()).toBe(0)
  })
})
