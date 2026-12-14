// @vitest-environment happy-dom
//
// 群聊输入框草稿：换到别的群 / 话题再回来，没发出去的字、@ 的资料引用和附件都还在；
// 正文和资料引用落盘（重启后还在），附件是 File 只在本次运行内保留；发出去后清掉。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'

vi.mock('@shared/api/library', () => ({
  createLibraryApi: () => ({
    search: vi.fn(async () => ({ query: '', mode: 'like', hits: [], warnings: [] }))
  })
}))
vi.mock('@shared/components/agents/AgentAvatar', () => ({
  AgentAvatar: ({ title }: { title?: string }) => createElement('span', null, title ?? '')
}))

import { GroupComposer, type GroupDraft } from '@shared/components/agents/groups/GroupComposer'
import { clearDraft, readDraft, writeDraft } from '@shared/hooks/useDraft'

const KEY_A = 'groupChat.composer.1'
const KEY_B = 'groupChat.composer.2'

function composer(draftKey: string, onSend = vi.fn(async (_d: GroupDraft) => undefined)) {
  return createElement(GroupComposer, {
    key: draftKey,
    draftKey,
    onSend,
    sending: false,
    replying: false,
    onStopRound: vi.fn(),
    disabled: false,
    members: [{ agentId: 'a1', title: '策划' }],
    modes: null,
    labsOn: false,
    labsLoading: false,
    realtimeCount: null,
    runAlive: false
  })
}

const input = (): HTMLTextAreaElement => screen.getByRole('textbox') as HTMLTextAreaElement

beforeEach(() => {
  for (const key of [KEY_A, KEY_B]) {
    clearDraft(key, 'local')
    clearDraft(key, 'memory')
  }
})
afterEach(cleanup)

describe('GroupComposer — 草稿', () => {
  test('换到另一个群再回来，没发出去的字还在；另一个群的输入框是空的', async () => {
    const view = render(composer(KEY_A))
    fireEvent.change(input(), { target: { value: '写到一半的话' } })
    await waitFor(() => expect(readDraft(KEY_A, 'local')).toBeDefined())

    view.rerender(composer(KEY_B))
    await waitFor(() => expect(input().value).toBe(''))

    view.rerender(composer(KEY_A))
    await waitFor(() => expect(input().value).toBe('写到一半的话'))
  })

  test('正文和资料引用写进 localStorage，重启后按键读回来', async () => {
    writeDraft(
      KEY_A,
      {
        text: '@报价单.pdf 看看',
        libraryRefs: [{ fileId: 42, path: 'my-docs/报价单.pdf', name: '报价单.pdf' }]
      },
      'local'
    )
    const onSend = vi.fn(async (_d: GroupDraft) => undefined)
    render(composer(KEY_A, onSend))
    await waitFor(() => expect(input().value).toBe('@报价单.pdf 看看'))
    expect(window.localStorage.getItem(`mailagent.draft.v1.${KEY_A}`)).toContain('报价单')

    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalled())
    expect(onSend.mock.calls[0][0].libraryRefs).toEqual([
      { fileId: 42, path: 'my-docs/报价单.pdf', name: '报价单.pdf' }
    ])
    // 发出去后清掉，下次进来不会再冒出来。
    await waitFor(() => expect(readDraft(KEY_A, 'local')).toBeUndefined())
    expect(window.localStorage.getItem(`mailagent.draft.v1.${KEY_A}`)).toBeNull()
  })

  test('附件只在内存里保留，回到这个群时重新放进输入框', async () => {
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    writeDraft(KEY_A, [file], 'memory')
    render(composer(KEY_A))
    await waitFor(() => expect(screen.getByText('notes.txt')).toBeTruthy())
  })
})
