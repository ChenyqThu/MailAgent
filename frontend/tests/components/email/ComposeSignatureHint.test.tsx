// @vitest-environment happy-dom
//
// 没有签名时的「签名」按钮：能跳去设置时，提示要说清点了会离开、回来内容还在，按钮也不能
// 标成不可用；写新邮件浮窗里不跳，照旧只说明去哪添加。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider
} from '@tanstack/react-router'

import i18n from '@shared/i18n'
import { ComposeActionHeader } from '@shared/components/email/compose/ComposeHeaderFields'
import type { ComposeTabDraftMode } from '@shared/components/email/compose/composeTabDraft'

await i18n.changeLanguage('zh-CN')

afterEach(() => cleanup())

function Header({ mode }: { mode: ComposeTabDraftMode }): React.ReactElement {
  return (
    <ComposeActionHeader
      mode={mode}
      modeLocked={false}
      onSwitchMode={vi.fn()}
      busy={false}
      sendBlocked={null}
      saveBlocked={null}
      uploading={0}
      sendPending={false}
      savePending={false}
      lastSavedAt={null}
      signature={null}
      libraryPickerAvailable={false}
      headerHint=""
      fileInputRef={{ current: null }}
      onSendClick={vi.fn()}
      onDiscard={vi.fn()}
      onSaveDraftClick={vi.fn()}
      onInsertSignature={vi.fn()}
      onOpenLibraryPicker={vi.fn()}
      onFilesSelected={vi.fn()}
    />
  )
}

function renderWithRouter(mode: ComposeTabDraftMode): void {
  const rootRoute = createRootRoute({ component: () => <Header mode={mode} /> })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] })
  })
  render(<RouterProvider router={router} />)
}

const signatureButton = (): HTMLElement => screen.getByRole('button', { name: /^签名/ })

describe('没有签名时的「签名」按钮', () => {
  test('回复里能跳去设置：说清会离开、内容还在，按钮不标不可用', async () => {
    renderWithRouter('reply')
    await waitFor(() => expect(signatureButton()).toBeTruthy())
    const button = signatureButton()
    expect(button.getAttribute('aria-disabled')).toBeNull()
    expect(button.getAttribute('aria-description')).toBe(
      '还没有签名。点一下去「设置 → 账户与同步」添加，回来时正在写的内容还在'
    )
  })

  test('写新邮件浮窗里不跳：只说去哪添加，按钮标不可用', async () => {
    renderWithRouter('new')
    await waitFor(() => expect(signatureButton()).toBeTruthy())
    const button = signatureButton()
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('aria-description')).toBe(
      '还没有签名，可以在「设置 → 账户与同步」里添加'
    )
  })
})
