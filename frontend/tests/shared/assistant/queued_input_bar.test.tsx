// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { QueuedInput } from '@shared/api/types'
import i18n from '@shared/i18n'

let composerText = ''
const setText = vi.fn((text: string) => {
  composerText = text
})
vi.mock('@assistant-ui/react', () => ({
  useAui: () => ({ composer: { setText, getState: () => ({ text: composerText }) } })
}))

let queuedHandler: ((payload: { sessionId: number }) => void) | undefined
let turnHandler:
  | ((payload: {
      sessionId: number
      status: 'finished' | 'paused' | 'compacted'
      runId: string | null
    }) => void)
  | undefined
const disposeQueued = vi.fn()
const disposeTurn = vi.fn()
const mailApi = {
  chat: {
    onQueuedInputChanged: vi.fn((handler: typeof queuedHandler) => {
      queuedHandler = handler
      return disposeQueued
    }),
    onTurnPersisted: vi.fn((handler: typeof turnHandler) => {
      turnHandler = handler
      return disposeTurn
    })
  }
}
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))

import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import type { ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { QueuedInputBar } from '@shared/assistant/components/QueuedInputBar'
import { flushDeferredCommits } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'

import { caretOffset, mountLexicalEditor } from '../../helpers/lexicalEditor'

beforeAll(async () => {
  await i18n.changeLanguage('en-US')
})

afterEach(() => {
  cleanup()
  composerText = ''
  useToastStore.setState({ items: [] })
  setText.mockClear()
  disposeQueued.mockClear()
  disposeTurn.mockClear()
  mailApi.chat.onQueuedInputChanged.mockClear()
  mailApi.chat.onTurnPersisted.mockClear()
  queuedHandler = undefined
  turnHandler = undefined
  vi.unstubAllGlobals()
})

function item(overrides: Partial<QueuedInput> = {}): QueuedInput {
  return {
    id: 1,
    sessionId: 7,
    runId: null,
    mode: 'follow_up',
    content: 'queued text',
    status: 'queued',
    createdAt: 1,
    updatedAt: 1,
    deliveredMessageId: null,
    ...overrides
  }
}

function renderBar(
  items: QueuedInput[],
  options: {
    approvalPendingExists?: boolean
    queryClient?: QueryClient
    dispatchedRowIds?: ReadonlySet<number>
    /** 写操作的回应；缺省 200。 */
    write?: (path: string) => Response | Promise<Response>
    onEnqueue?: (text: string) => Promise<boolean>
  } = {}
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (options.write && !url.includes('?')) return options.write(url.split('/').pop()!)
    if (url.includes('/api/ai/queued-input?')) {
      return new Response(JSON.stringify({ items }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  const queryClient =
    options.queryClient ??
    new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ChatComposerControlsProvider
        value={{ onEnqueueQueuedInput: options.onEnqueue } as unknown as ChatComposerControls}
      >
        <QueuedInputBar
          enabled
          gatewayBaseUrl="http://gateway"
          sessionId={7}
          approvalPendingExists={options.approvalPendingExists === true}
          dispatchedRowIds={options.dispatchedRowIds}
        />
      </ChatComposerControlsProvider>
    </QueryClientProvider>
  )
  return { ...view, fetchMock, queryClient }
}

describe('QueuedInputBar', () => {
  test('empty queue renders zero DOM', async () => {
    renderBar([])
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(screen.queryByTestId('queued-input-bar')).toBeNull()
  })

  test('queued copy switches for approval waiting; claimed has no action buttons', async () => {
    const first = renderBar([item()])
    expect(await screen.findByText('Will send after the current task finishes')).toBeTruthy()
    first.unmount()

    renderBar([item()], { approvalPendingExists: true })
    expect(await screen.findByText('Will send after you approve or reject')).toBeTruthy()
    cleanup()

    renderBar([item({ status: 'claimed' })])
    expect(await screen.findByText('Sending…')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('restored row exposes send action', async () => {
    renderBar([item({ status: 'restored' })])
    expect(
      await screen.findByText("The last run stopped. This message hasn't been sent.")
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send queued message' })).toBeTruthy()
  })

  const toasts = () => useToastStore.getState().items
  const ok = (): Response => new Response(JSON.stringify({ ok: true }), { status: 200 })
  const conflict = (): Response =>
    new Response(JSON.stringify({ error: 'E_QUEUED_INPUT_STATE' }), { status: 409 })

  test('编辑：取消成功之后才把文字放进输入框，等待期间这一行的按钮都禁用', async () => {
    let settle: (r: Response) => void = () => {}
    composerText = '正在写的'
    renderBar([item()], { write: () => new Promise<Response>((resolve) => (settle = resolve)) })
    const edit = (await screen.findByRole('button', {
      name: 'Edit queued message'
    })) as HTMLButtonElement
    fireEvent.click(edit)
    await waitFor(() => expect(edit.disabled).toBe(true))
    expect(
      (screen.getByRole('button', { name: 'Delete queued message' }) as HTMLButtonElement).disabled
    ).toBe(true)
    expect(setText).not.toHaveBeenCalled()
    settle(ok())
    await waitFor(() => expect(setText).toHaveBeenCalledWith('正在写的\n\nqueued text'))
    expect(setText).toHaveBeenCalledTimes(1)
  })

  test('编辑：输入框里已有草稿时，光标在末尾', async () => {
    const view = renderBar([item()], { write: ok })
    view.container.setAttribute('data-chat-thread', '')
    const { editor, root } = mountLexicalEditor('先写一半', view.container)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit queued message' }))
    await waitFor(() => expect(document.activeElement).toBe(root))
    expect(caretOffset(editor)).toBe(4)
  })

  test('编辑：这条已被取走发送（409）→ 不进输入框，说明原因', async () => {
    renderBar([item()], { write: conflict })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit queued message' }))
    await waitFor(() => expect(toasts()[0]?.title).toMatch(/already being sent/))
    expect(setText).not.toHaveBeenCalled()
  })

  test('编辑：等待期间离开了这个对话 → 不写别处的输入框，内容留在提示里可复制', async () => {
    let settle: (r: Response) => void = () => {}
    const view = renderBar([item()], {
      write: () => new Promise<Response>((resolve) => (settle = resolve))
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit queued message' }))
    await waitFor(() => expect(view.fetchMock).toHaveBeenCalledTimes(2))
    view.unmount()
    settle(ok())
    await waitFor(() => expect(toasts()[0]?.detail).toBe('queued text'))
    expect(toasts()[0]?.action?.label).toBe('Copy text')
    expect(setText).not.toHaveBeenCalled()
  })

  test('删除排队中的：立即取消，撤销 = 按原文重新排队，只排一次', async () => {
    const onEnqueue = vi.fn(async () => true)
    const view = renderBar([item({ id: 2 })], { onEnqueue, write: ok })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete queued message' }))
    await waitFor(() => expect(toasts()[0]?.title).toBe('Queued message deleted'))
    expect(view.fetchMock.mock.calls.map((c) => String(c[0]))).toContain(
      'http://gateway/api/ai/queued-input/cancel'
    )
    expect(onEnqueue).not.toHaveBeenCalled()
    toasts()[0]!.action!.onClick()
    await waitFor(() => expect(onEnqueue).toHaveBeenCalledWith('queued text'))
    expect(onEnqueue).toHaveBeenCalledTimes(1)
  })

  test('删除失败：没有撤销，提示没能完成', async () => {
    renderBar([item({ id: 2 })], {
      onEnqueue: vi.fn(async () => true),
      write: () => new Response('{}', { status: 500 })
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete queued message' }))
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()[0]!.variant).toBe('error')
    expect(screen.getByText('queued text')).toBeTruthy()
  })

  test('删除待确认的：先藏起来，撤销后原样回来，一次请求都不发', async () => {
    const onEnqueue = vi.fn(async () => true)
    const view = renderBar([item({ id: 4, status: 'restored' })], { onEnqueue, write: ok })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete queued message' }))
    await waitFor(() => expect(screen.queryByText('queued text')).toBeNull())
    toasts()[0]!.action!.onClick()
    expect(await screen.findByText('queued text')).toBeTruthy()
    expect(view.fetchMock.mock.calls.every((c) => String(c[0]).includes('?'))).toBe(true)
    expect(onEnqueue).not.toHaveBeenCalled()
  })

  test('删除待确认的：关窗时才发出的取消也要发得出去（keepalive）', async () => {
    const view = renderBar([item({ id: 4, status: 'restored' })], { write: ok })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete queued message' }))
    await waitFor(() => expect(screen.queryByText('queued text')).toBeNull())
    flushDeferredCommits()
    expect(view.fetchMock).toHaveBeenCalledWith(
      'http://gateway/api/ai/queued-input/cancel',
      expect.objectContaining({ body: JSON.stringify({ id: 4 }), keepalive: true })
    )
  })

  test('待确认的可以直接发送', async () => {
    const view = renderBar([item({ id: 3, status: 'restored' })])
    fireEvent.click(await screen.findByRole('button', { name: 'Send queued message' }))
    await waitFor(() =>
      expect(view.fetchMock).toHaveBeenCalledWith(
        'http://gateway/api/ai/queued-input/send',
        expect.any(Object)
      )
    )
  })

  test('insert-now posts the interrupt endpoint and re-probes run-active', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } }
    })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const view = renderBar([item({ id: 5 })], { queryClient })
    fireEvent.click(await screen.findByRole('button', { name: 'Insert now' }))
    await waitFor(() =>
      expect(view.fetchMock).toHaveBeenCalledWith(
        'http://gateway/api/ai/queued-input/interrupt',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: 5 }) })
      )
    )
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['ai-gateway', 'run-active', 'http://gateway', 7]
      })
    )
  })

  test('insert-now is disabled with a hint while an approval is pending', async () => {
    renderBar([item()], { approvalPendingExists: true })
    const button = (await screen.findByRole('button', { name: 'Insert now' })) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.mouseEnter(button.parentElement!)
    expect(await screen.findByText('Resolve the pending approval first')).toBeTruthy()
  })

  test('rows already carried by a persisted envelope are hidden', async () => {
    renderBar([item({ id: 1 }), item({ id: 2, content: 'still queued' })], {
      dispatchedRowIds: new Set([1])
    })
    expect(await screen.findByText('still queued')).toBeTruthy()
    expect(screen.queryByText('queued text')).toBeNull()
  })

  test('queued-input broadcast invalidates only matching session and disposers run on unmount', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } }
    })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const view = renderBar([item()], { queryClient })
    await screen.findByTestId('queued-input-bar')
    invalidate.mockClear()

    queuedHandler?.({ sessionId: 8 })
    expect(invalidate).not.toHaveBeenCalled()
    queuedHandler?.({ sessionId: 7 })
    expect(invalidate).toHaveBeenCalledTimes(1)

    view.unmount()
    expect(disposeQueued).toHaveBeenCalledOnce()
    expect(disposeTurn).toHaveBeenCalledOnce()
  })
})
