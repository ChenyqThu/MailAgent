// @vitest-environment happy-dom
//
// 重新生成、编辑提问之后 8 秒内可以撤销，找回原来的回复。挂真实的 AI SDK runtime：新回复是同一
// 位置上的另一个分支，撤销切回原来那一支，靠的是 runtime 的分支能力，只测提示拦不住它失效。

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { AiSdkRuntimeProvider } from '@shared/assistant/runtime/AiSdkRuntimeProvider'
import { AgentThread } from '@shared/components/agents/AgentThread'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import { type ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { chatMessageToUIMessage } from '@shared/assistant/uiMessage'
import { useToastStore } from '@shared/state/toast'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = (): void => {}
})

function stubControls(): ChatComposerControls {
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
    onRemoveAttachment: vi.fn()
  }
}

function row(
  id: number,
  role: 'user' | 'assistant',
  text: string
): Parameters<typeof chatMessageToUIMessage>[0] {
  return {
    id,
    role,
    content: text,
    thinking: null,
    model: null,
    tokens_input: null,
    tokens_output: null
  } as Parameters<typeof chatMessageToUIMessage>[0]
}

function sse(chunks: unknown[]): string {
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
}

let reply = '新的回复'

beforeEach(() => {
  reply = '新的回复'
  useToastStore.getState().clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/ai/chat')) {
        return new Response(
          sse([
            { type: 'start', messageId: `asst-${reply}` },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: reply },
            { type: 'text-end', id: 't1' },
            { type: 'finish' }
          ]),
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }
          }
        )
      }
      return new Response('{}', { status: 200 })
    })
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <AiSdkRuntimeProvider
        gatewayBaseUrl="http://127.0.0.1:1"
        sessionId={77}
        initialMessages={[row(1, 'user', '原来的问题'), row(2, 'assistant', '原来的回复')].map(
          chatMessageToUIMessage
        )}
      >
        <ChatComposerControlsProvider value={stubControls()}>
          <AgentThread />
        </ChatComposerControlsProvider>
      </AiSdkRuntimeProvider>
    </QueryClientProvider>
  )
}

function undoToast(): { id: number; title: string } | undefined {
  return useToastStore.getState().items.find((x) => x.action?.kind === 'undo')
}

describe('重新生成 / 编辑提问可以撤销', () => {
  test('重新生成后撤销：原来的回复回来，新回复不再显示', async () => {
    mount()
    expect(await screen.findByText('原来的回复')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
    expect(await screen.findByText('新的回复')).toBeTruthy()
    expect(screen.queryByText('原来的回复')).toBeNull()
    const toast = undoToast()
    expect(toast?.title).toBe('正在重新生成，原来的回复可以找回')

    act(() => useToastStore.getState().runAction(toast!.id))
    await waitFor(() => expect(screen.getByText('原来的回复')).toBeTruthy())
    expect(screen.queryByText('新的回复')).toBeNull()
    await waitFor(() =>
      expect(useToastStore.getState().items.some((x) => x.title === '已恢复原来的回复')).toBe(true)
    )
  })

  test('新回复还在生成时撤销：先停下，再切回原来的回复', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.includes('/api/ai/chat')) return new Response('{}', { status: 200 })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const head = sse([
              { type: 'start', messageId: 'asst-live' },
              { type: 'text-start', id: 't1' },
              { type: 'text-delta', id: 't1', delta: '还没写完的回复' }
            ]).replace('data: [DONE]\n\n', '')
            controller.enqueue(new TextEncoder().encode(head))
            init?.signal?.addEventListener('abort', () =>
              controller.error(new DOMException('aborted', 'AbortError'))
            )
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }
        })
      })
    )
    mount()
    expect(await screen.findByText('原来的回复')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
    expect(await screen.findByText('还没写完的回复')).toBeTruthy()

    act(() => useToastStore.getState().runAction(undoToast()!.id))
    await waitFor(() => expect(screen.getByText('原来的回复')).toBeTruthy())
    expect(screen.queryByText('还没写完的回复')).toBeNull()
  })

  test('编辑提问后撤销：原来的问题和回复都回来', async () => {
    reply = '改后的回复'
    mount()
    const question = await screen.findByText('原来的问题')
    // 不是最后一条的消息，操作栏悬停才出现。
    fireEvent.mouseEnter(question.closest('[data-message-id]') ?? question)
    fireEvent.mouseOver(question)
    fireEvent.click(
      await screen.findByRole('button', { name: '编辑并重新询问（会替换之后的回复）' })
    )
    const input = await screen.findByDisplayValue('原来的问题')
    fireEvent.change(input, { target: { value: '改过的问题' } })
    fireEvent.click(screen.getByRole('button', { name: '更新' }))
    expect(await screen.findByText('改后的回复')).toBeTruthy()
    expect(screen.queryByText('原来的回复')).toBeNull()
    const toast = undoToast()
    expect(toast?.title).toBe('已按修改重新询问，原来的回复可以找回')

    act(() => useToastStore.getState().runAction(toast!.id))
    await waitFor(() => expect(screen.getByText('原来的回复')).toBeTruthy())
    expect(screen.getByText('原来的问题')).toBeTruthy()
    expect(screen.queryByText('改后的回复')).toBeNull()
  })
})
