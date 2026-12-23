// @vitest-environment happy-dom
//
// 输入框的主按钮：发送和停止是同一颗，按「有没有能发的内容、AI 在不在回答」变。
// 覆盖 composer.md 第 1 节那张表的每一行，加上 sendDisabled、双击、焦点和悬停说明。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AssistantRuntimeProvider, useAui } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import { type ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { AgentComposer } from '@shared/components/agents/AgentComposer'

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
  vi.clearAllMocks()
})

const spies = {
  send: vi.fn(async () => {}),
  cancel: vi.fn(),
  enqueue: vi.fn(async () => true),
  stopBackground: vi.fn()
}

const QUEUE = { queuedInputEnabled: true, queueModeActive: true } as const

function controlsOf(over: Partial<ChatComposerControls>): ChatComposerControls {
  return {
    model: null,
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
    onEnqueueQueuedInput: spies.enqueue,
    onStopBackgroundRun: spies.stopBackground,
    ...over
  }
}

let aui: ReturnType<typeof useAui>
function AuiProbe(): null {
  aui = useAui()
  return null
}

const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })

/** `running` 决定 thread.isRunning（前台在回答）；其余状态都从 controls 来。 */
function Harness({
  running = false,
  controls = {}
}: {
  running?: boolean
  controls?: Partial<ChatComposerControls>
}): React.JSX.Element {
  const runtime = useAISDKRuntime(
    {
      status: running ? 'streaming' : 'ready',
      messages: [],
      error: undefined,
      setMessages: () => {},
      sendMessage: spies.send,
      regenerate: async () => {},
      stop: spies.cancel,
      addToolResult: () => {},
      addToolOutput: () => {},
      addToolApprovalResponse: () => {},
      id: 'test-chat'
    } as unknown as Parameters<typeof useAISDKRuntime>[0],
    {
      adapters: {
        attachments: {
          accept: '*',
          add: async ({ file }) => ({
            id: file.name,
            type: 'document',
            name: file.name,
            contentType: file.type,
            file,
            status: { type: 'requires-action', reason: 'composer-send' }
          }),
          send: async (attachment) => ({
            ...attachment,
            status: { type: 'complete' },
            content: []
          }),
          remove: async () => {}
        }
      }
    }
  )
  return (
    <QueryClientProvider client={qc}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ChatComposerControlsProvider value={controlsOf(controls)}>
          <AuiProbe />
          <AgentComposer />
        </ChatComposerControlsProvider>
      </AssistantRuntimeProvider>
    </QueryClientProvider>
  )
}

/** 库的 store 经 MessageChannel 批量刷新，写完要让出一次宏任务。 */
const flush = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

async function type(text: string): Promise<void> {
  act(() => aui.composer.setText(text))
  await flush()
}

async function attach(): Promise<void> {
  await act(() => aui.composer.addAttachment(new File(['hello'], 'notes.txt')))
  await flush()
}

const button = (): HTMLElement => {
  const found = document.querySelectorAll<HTMLElement>('[data-composer-primary]')
  expect(found).toHaveLength(1)
  return found[0]!
}
const name = (): string | null => button().getAttribute('aria-label')
const off = (): boolean => button().getAttribute('aria-disabled') === 'true'

const SEND = '发送'
const QUEUE_UP = '加入队列'
const STOP = '停止回复'

function expectNothingHappened(): void {
  for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled()
}

describe('主按钮：什么时候是发送、什么时候是停止', () => {
  test('有字、没在回答 → 发送，点了直接发', async () => {
    render(<Harness />)
    await type('看看这封')
    expect([name(), off()]).toEqual([SEND, false])
    fireEvent.click(button())
    await waitFor(() => expect(spies.send).toHaveBeenCalledTimes(1))
    expect(spies.enqueue).not.toHaveBeenCalled()
  })

  test('只有附件、没在回答 → 发送', async () => {
    render(<Harness />)
    await attach()
    expect([name(), off()]).toEqual([SEND, false])
    fireEvent.click(button())
    await waitFor(() => expect(spies.send).toHaveBeenCalledTimes(1))
  })

  test('没内容、没在回答 → 发送置灰，点了没反应', () => {
    render(<Harness />)
    expect([name(), off()]).toEqual([SEND, true])
    fireEvent.click(button())
    expectNothingHappened()
  })

  test('回答中、排队里写了字 → 加入队列，不停止也不直接发', async () => {
    render(<Harness running controls={QUEUE} />)
    await type('  再补一句 ')
    expect([name(), off()]).toEqual([QUEUE_UP, false])
    fireEvent.click(button())
    expect(spies.enqueue).toHaveBeenCalledWith('再补一句')
    await flush()
    expect(spies.send).not.toHaveBeenCalled()
    expect(spies.cancel).not.toHaveBeenCalled()
  })

  test.each([
    ['没字', async () => {}],
    ['只有空白', () => type('   ')],
    ['只有附件', () => attach()]
  ])('回答中、排队里%s → 停止', async (_case, prepare) => {
    render(<Harness running controls={QUEUE} />)
    await prepare()
    expect([name(), off()]).toEqual([STOP, false])
    fireEvent.click(button())
    await waitFor(() => expect(spies.cancel).toHaveBeenCalledTimes(1))
    expect(spies.enqueue).not.toHaveBeenCalled()
    expect(spies.stopBackground).not.toHaveBeenCalled()
  })

  test.each([
    ['排队开关关着', { queuedInputEnabled: false, queueModeActive: false }],
    ['新对话的编号还没拿到', { queuedInputEnabled: true, queueModeActive: false }]
  ])('回答中、%s → 有草稿也是停止', async (_case, controls) => {
    render(<Harness running controls={controls} />)
    await type('写到一半的草稿')
    expect([name(), off()]).toEqual([STOP, false])
    fireEvent.click(button())
    await waitFor(() => expect(spies.cancel).toHaveBeenCalledTimes(1))
    expect(aui.composer.getState().text).toBe('写到一半的草稿')
  })

  test('后台在回答：没字是停止（走后台那条停止），写了字是加入队列', async () => {
    render(<Harness controls={{ ...QUEUE, backgroundActive: true }} />)
    expect([name(), off()]).toEqual([STOP, false])
    fireEvent.click(button())
    expect(spies.stopBackground).toHaveBeenCalledTimes(1)
    expect(spies.cancel).not.toHaveBeenCalled()

    await type('接着说')
    expect(name()).toBe(QUEUE_UP)
    fireEvent.click(button())
    expect(spies.enqueue).toHaveBeenCalledWith('接着说')
    await flush()
    expect(spies.send).not.toHaveBeenCalled()
  })

  test('后台在回答、排队用不了 → 有草稿也是停止，不会撞上在跑的那一轮', async () => {
    render(<Harness controls={{ backgroundActive: true }} />)
    await type('草稿')
    expect(name()).toBe(STOP)
    fireEvent.click(button())
    expect(spies.stopBackground).toHaveBeenCalledTimes(1)
    await flush()
    expect(spies.send).not.toHaveBeenCalled()
  })

  test('等用户批准：没字是置灰的发送，写了字进队列，不会直接发', async () => {
    render(<Harness controls={QUEUE} />)
    expect([name(), off()]).toEqual([SEND, true])
    await type('批准之前先排着')
    expect([name(), off()]).toEqual([QUEUE_UP, false])
    fireEvent.click(button())
    expect(spies.enqueue).toHaveBeenCalledWith('批准之前先排着')
    await flush()
    expect(spies.send).not.toHaveBeenCalled()
  })
})

describe('主按钮：sendDisabled', () => {
  test.each([
    ['直接发', {}],
    ['排队', QUEUE]
  ])('%s：发送置灰，点了没反应', async (_case, controls) => {
    render(<Harness controls={{ ...controls, sendDisabled: true }} />)
    await type('先别发')
    expect(off()).toBe(true)
    fireEvent.click(button())
    await flush()
    expectNothingHappened()
    expect(aui.composer.getState().text).toBe('先别发')
  })

  test('正在回答时停止仍然能点，写了字也一样', async () => {
    render(<Harness running controls={{ ...QUEUE, sendDisabled: true }} />)
    await type('草稿')
    expect([name(), off()]).toEqual([STOP, false])
    fireEvent.click(button())
    await waitFor(() => expect(spies.cancel).toHaveBeenCalledTimes(1))
  })
})

describe('主按钮：双击、焦点、说明', () => {
  test('双击：第二下不会停掉刚开始的回答；前后是同一颗按钮', async () => {
    const { rerender } = render(<Harness />)
    await type('问一句')
    const before = button()
    fireEvent.click(before, { detail: 1 })
    await waitFor(() => expect(spies.send).toHaveBeenCalledTimes(1))
    rerender(<Harness running />)
    await flush()
    expect(name()).toBe(STOP)
    expect(button()).toBe(before)
    fireEvent.click(button(), { detail: 2 })
    await flush()
    expect(spies.cancel).not.toHaveBeenCalled()
    // 键盘按下去 detail 是 0，照常停止。
    fireEvent.click(button(), { detail: 0 })
    await waitFor(() => expect(spies.cancel).toHaveBeenCalledTimes(1))
  })

  test('按下鼠标不抢输入框的焦点，置灰时也一样', async () => {
    render(<Harness />)
    expect(fireEvent.mouseDown(button())).toBe(false)
    await type('有字')
    expect(fireEvent.mouseDown(button())).toBe(false)
  })

  const tip = async (): Promise<string | null> => {
    fireEvent.mouseEnter(button().parentElement!)
    const text = (await screen.findByRole('tooltip')).textContent
    fireEvent.mouseLeave(button().parentElement!)
    return text
  }

  test('说明里写键位；后台在回答时 Esc 不起作用，就不写', async () => {
    const { rerender } = render(<Harness />)
    expect(await tip()).toBe(`${SEND}↩`)

    rerender(<Harness running controls={QUEUE} />)
    await flush()
    expect(await tip()).toBe(`${STOP}Esc`)
    await type('再补一句')
    expect(await tip()).toBe('加入队列 ↩ · Esc 停止')

    rerender(<Harness controls={{ ...QUEUE, backgroundActive: true }} />)
    await flush()
    expect(await tip()).toBe(`${QUEUE_UP}↩`)
    await type('')
    expect(await tip()).toBe(STOP)
  })
})
