// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import type { TeamsSendMessageBody } from '@shared/api/teams'
import { TeamsComposer } from '@shared/components/teams/TeamsComposer'

interface Flight {
  resolve: () => void
  reject: () => void
}

const sent = vi.fn<(body: TeamsSendMessageBody) => void>()
const saveDraft = vi.fn<(draft: string | null) => Promise<void>>()
let flight: Flight

/** 和会话页一样：发送期间 `sending` 为真，失败时 `onSend` 抛错。 */
function Host({ initialDraft = null }: { initialDraft?: string | null }): React.ReactElement {
  const [sending, setSending] = useState(false)
  return (
    <I18nextProvider i18n={i18n}>
      <TeamsComposer
        conversationId="19:room@thread.v2"
        chatType="group"
        initialDraft={initialDraft}
        members={[]}
        quotedMessage={null}
        replyRootId={null}
        replyThreadPreview={null}
        sending={sending}
        onClearQuoted={() => {}}
        onClearReplyRoot={() => {}}
        onSaveDraft={saveDraft}
        onSend={(body) => {
          sent(body)
          setSending(true)
          return new Promise<void>((resolve, reject) => {
            flight = { resolve, reject: () => reject(new Error('E_NETWORK: offline')) }
          }).finally(() => setSending(false))
        }}
      />
      <button type="button">elsewhere</button>
    </I18nextProvider>
  )
}

const input = (): HTMLTextAreaElement => screen.getByTestId('teams-composer-input')
const type = (value: string): void => {
  fireEvent.change(input(), { target: { value, selectionStart: value.length } })
}
const pressSend = (): void => {
  fireEvent.keyDown(input(), { key: 'Enter', metaKey: true })
}
const settle = async (how: 'resolve' | 'reject'): Promise<void> => {
  await act(async () => {
    flight[how]()
    await Promise.resolve()
  })
}

describe('sending from the composer', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    sent.mockReset()
    saveDraft.mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  test('焦点一直留在输入框，发送期间不能再发', async () => {
    render(<Host />)
    input().focus()
    type('hello')
    pressSend()
    pressSend()
    expect(input().disabled).toBe(false)
    expect(document.activeElement).toBe(input())
    pressSend()
    fireEvent.submit(screen.getByTestId('teams-composer'))
    expect(sent).toHaveBeenCalledTimes(1)

    await settle('resolve')
    expect(input().value).toBe('')
    expect(document.activeElement).toBe(input())
  })

  test('点发送按钮后焦点回到输入框', async () => {
    render(<Host />)
    type('hello')
    const send = screen.getByTestId('teams-composer-send-btn')
    send.focus()
    fireEvent.click(send)
    expect(document.activeElement).toBe(input())
    await settle('resolve')
    expect(document.activeElement).toBe(input())
  })

  test('发送期间焦点移到别处，发完不抢回来', async () => {
    render(<Host />)
    input().focus()
    type('hello')
    pressSend()
    screen.getByRole('button', { name: 'elsewhere' }).focus()
    await settle('resolve')
    expect(document.activeElement?.textContent).toBe('elsewhere')
  })

  test('发送期间打的字发完还在，并存成草稿', async () => {
    render(<Host />)
    type('hello')
    pressSend()
    type('hello next one')
    await settle('resolve')
    expect(sent.mock.calls[0][0].bodyMarkdown).toBe('hello')
    expect(input().value).toBe(' next one')
    expect(saveDraft).toHaveBeenLastCalledWith(' next one')

    pressSend()
    expect(sent.mock.calls[1][0].bodyMarkdown).toBe('next one')
  })

  test('发送期间把内容整个改写，改写后的内容不丢', async () => {
    render(<Host />)
    type('hello')
    pressSend()
    type('something else')
    await settle('resolve')
    expect(input().value).toBe('something else')
  })

  test('发送期间打字又离开会话，留下的草稿不含已发的内容', async () => {
    const view = render(<Host />)
    type('hello')
    pressSend()
    type('hello next one')
    view.unmount()
    await settle('resolve')
    expect(saveDraft).toHaveBeenLastCalledWith(' next one')
  })

  test('正在用输入法组词时不清空，组完词再去掉已发的内容', async () => {
    render(<Host />)
    type('hello')
    pressSend()
    fireEvent.compositionStart(input())
    type('helloni hao')
    await settle('resolve')
    expect(input().value).toBe('helloni hao')
    type('hello你好')
    fireEvent.compositionEnd(input())
    expect(input().value).toBe('你好')
  })

  test('发送失败时原文和新打的字都留着，可以再发', async () => {
    render(<Host />)
    type('hello')
    pressSend()
    type('hello again')
    await settle('reject')
    expect(input().value).toBe('hello again')
    pressSend()
    expect(sent).toHaveBeenCalledTimes(2)
  })
})
