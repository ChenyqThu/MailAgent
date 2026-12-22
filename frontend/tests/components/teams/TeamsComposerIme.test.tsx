// @vitest-environment happy-dom
//
// 输入法组词时，回车、方向键、Esc 都归输入法，Teams 输入区不当成选人或插链接。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { TeamsComposer } from '@shared/components/teams/TeamsComposer'

await i18n.changeLanguage('zh-CN')

const COMPOSING = { isComposing: true, keyCode: 229 }

function member(id: string, displayName: string) {
  return {
    mri: `8:orgid:${id}`,
    displayName,
    email: `${id}@example.com`,
    role: null,
    isExternal: false,
    isBot: false,
    resolvedAtMs: 0
  }
}

beforeEach(() => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TeamsComposer
        conversationId="19:ime@thread.v2"
        chatType="group"
        initialDraft={null}
        members={[member('alice', 'Alice Chen'), member('alex', 'Alex Lee')]}
        quotedMessage={null}
        replyRootId={null}
        replyThreadPreview={null}
        sending={false}
        onClearQuoted={vi.fn()}
        onClearReplyRoot={vi.fn()}
        onSaveDraft={vi.fn(async () => undefined)}
        onSend={vi.fn(async () => undefined)}
      />
    </QueryClientProvider>
  )
})
afterEach(cleanup)

const composer = (): HTMLTextAreaElement =>
  screen.getByTestId('teams-composer-input') as HTMLTextAreaElement

test('@ 成员候选开着时组词：不选人、不移动高亮、不收候选', () => {
  fireEvent.change(composer(), { target: { value: '@al', selectionStart: 3 } })
  expect(screen.getByTestId('teams-mention-autocomplete')).toBeTruthy()
  for (const key of ['ArrowDown', 'Enter', 'Tab', 'Escape']) {
    fireEvent.keyDown(composer(), { key, ...COMPOSING })
  }
  expect(composer().value).toBe('@al')
  expect(screen.getByTestId('teams-mention-autocomplete')).toBeTruthy()

  fireEvent.keyDown(composer(), { key: 'Enter' })
  expect(composer().value).toBe('@Alice Chen ')
})

test('链接地址框里组词：回车不插入，Esc 不收起', () => {
  fireEvent.keyDown(composer(), { key: 'k', metaKey: true })
  const url = screen.getByPlaceholderText(i18n.t('teams.composer.linkPrompt'))
  fireEvent.change(url, { target: { value: 'https://example.com' } })
  fireEvent.keyDown(url, { key: 'Enter', ...COMPOSING })
  fireEvent.keyDown(url, { key: 'Escape', ...COMPOSING })
  expect(composer().value).toBe('')
  expect(url.isConnected).toBe(true)

  fireEvent.keyDown(url, { key: 'Enter' })
  expect(composer().value).toBe('[https://example.com](https://example.com)')
})
