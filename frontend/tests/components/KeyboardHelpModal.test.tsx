// @vitest-environment happy-dom
//
// Sprint 7 D2 — KeyboardHelpModal renders the SHORTCUTS SSoT as a grouped
// list and respects open/close state from the zustand store.

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { I18nextProvider } from 'react-i18next'

import i18n from '../../src/shared/i18n'
import { KeyboardHelpModal } from '../../src/shared/components/keyboard/KeyboardHelpModal'
import { useKeymapShortcut } from '../../src/shared/hooks/useKeymapShortcut'
import { SHORTCUTS } from '../../src/shared/keymap'
import { closeKeyboardHelp, openKeyboardHelp } from '../../src/shared/state/keyboard-help'

function renderModal(): ReturnType<typeof render> {
  return render(
    <I18nextProvider i18n={i18n}>
      <KeyboardHelpModal />
    </I18nextProvider>
  )
}

describe('KeyboardHelpModal', () => {
  beforeEach(() => {
    closeKeyboardHelp()
  })
  afterEach(() => {
    cleanup()
    closeKeyboardHelp()
  })

  test('returns null when store is closed', () => {
    renderModal()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('renders dialog with grouped sections + headliner bindings when open', () => {
    openKeyboardHelp()
    renderModal()
    const dialogs = screen.getAllByRole('dialog')
    expect(dialogs.length).toBeGreaterThanOrEqual(1)
    // The dialog renders the kbd display strings — confirm a few headliners
    // are visible (use queryAll to tolerate any portal residue).
    expect(screen.getAllByText('⌘K').length).toBeGreaterThan(0)
    expect(screen.getAllByText('⌘,').length).toBeGreaterThan(0)
    expect(screen.getAllByText('?').length).toBeGreaterThan(0)
    expect(screen.getAllByText('J').length).toBeGreaterThan(0)
    expect(screen.getAllByText('K').length).toBeGreaterThan(0)
  })

  test('lists only bindings that have a handler', () => {
    openKeyboardHelp()
    renderModal()
    for (const id of ['inspectorToggle', 'mattersNavDown', 'settingsSearch', 'notifications']) {
      expect(screen.getAllByText(i18n.t(`shortcutHelp.binding.${id}`)).length, id).toBeGreaterThan(
        0
      )
    }
    for (const def of SHORTCUTS.filter((s) => !s.wired && s.scope === 'compose')) {
      expect(screen.queryByText(i18n.t(def.labelKey)), def.id).toBeNull()
    }
  })

  test('focuses the filter, narrows by label or key, and resets when reopened', () => {
    openKeyboardHelp()
    renderModal()
    const filter = screen.getByRole('textbox')
    expect(document.activeElement).toBe(filter)

    fireEvent.change(filter, { target: { value: '⌘K' } })
    expect(screen.getByText(i18n.t('shortcutHelp.binding.commandPalette'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('shortcutHelp.binding.settings'))).toBeNull()

    fireEvent.change(filter, { target: { value: 'zzz' } })
    expect(screen.getByRole('status').textContent).toBe(i18n.t('shortcutHelp.noMatch'))

    act(() => closeKeyboardHelp())
    act(() => openKeyboardHelp())
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
  })

  test('puts the scopes that are live on the current page first', () => {
    function MattersPage(): null {
      useKeymapShortcut('mattersNavDown', () => {})
      return null
    }
    render(<MattersPage />)
    openKeyboardHelp()
    renderModal()
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings.slice(0, 2)).toEqual([
      i18n.t('shortcutHelp.scope.matters'),
      i18n.t('shortcutHelp.scope.global')
    ])
  })

  test('gives focus back to where it was on close', () => {
    render(<button type="button">row</button>)
    const row = screen.getByRole('button', { name: 'row' })
    row.focus()
    renderModal()
    act(() => openKeyboardHelp())
    expect(document.activeElement).toBe(screen.getByRole('textbox'))
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(document.activeElement).toBe(row)
  })

  // 08-27 标签工作区 P2 — 四条标签绑定必须出现在帮助面板里。面板按 keymap 目录
  // 渲染，所以这里真正锁的是「新绑定进了 SSoT 而不是只写在 GlobalShortcuts 里」。
  test('renders the tab-workspace bindings', () => {
    openKeyboardHelp()
    renderModal()
    for (const display of ['⌘W', '⇧⌘T', '⌃⇥ / ⌃⇧⇥', '⌘1-9']) {
      expect(screen.getAllByText(display).length, display).toBeGreaterThan(0)
    }
  })

  // 09-02 对话域拆分 —— 两个域各一条全局直达键。同上：面板按 keymap 目录渲染，这里锁的
  // 是「⌘G 进了 SHORTCUTS 而不是只写在 GlobalShortcuts 里」（只写接线的话按得动、但用户
  // 在帮助面板里永远发现不了它）。
  test('renders the AI Chat / Groups navigation bindings', () => {
    openKeyboardHelp()
    renderModal()
    for (const display of ['⌘O', '⌘G']) {
      expect(screen.getAllByText(display).length, display).toBeGreaterThan(0)
    }
  })
})
