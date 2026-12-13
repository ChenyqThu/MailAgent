// @vitest-environment happy-dom
//
// 远程 web 版的写邮件、新标签、关标签用 ⌥N / ⌥T / ⌥W：焦点在输入框里也要生效，并且不能
// 把 ⌥ 组合打出来的字符（如「∑」）写进输入框。

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

type Mod = typeof import('@shared/components/keyboard/GlobalShortcuts')
let GlobalShortcuts: Mod['GlobalShortcuts']
let resetBus: () => void
let tabs: typeof import('@shared/state/tab-workspace')
let composeNew: typeof import('@shared/state/compose-new')

beforeAll(async () => {
  vi.stubEnv('VITE_BUILD_TARGET', 'web')
  vi.resetModules()
  ;({ GlobalShortcuts } = await import('@shared/components/keyboard/GlobalShortcuts'))
  ;({ __resetShortcutBus: resetBus } = await import('@shared/hooks/useShortcut'))
  tabs = await import('@shared/state/tab-workspace')
  composeNew = await import('@shared/state/compose-new')
})
afterAll(() => {
  vi.unstubAllEnvs()
})

let input: HTMLInputElement

function pressAlt(key: string): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true })
  input.dispatchEvent(evt)
  return evt
}

beforeEach(() => {
  resetBus()
  tabs.useTabWorkspace.setState({
    tabs: [],
    active: tabs.MAIN_SLOT,
    mainPage: tabs.DEFAULT_MAIN_PAGE,
    mainBreadcrumb: null,
    maxTabs: 8,
    closedStack: []
  })
  tabs.useTabWorkspace.getState().openTab('email', 1, '邮件1')
  composeNew.useComposeNewStore.setState({ open: false })
  render(<GlobalShortcuts />)
  input = document.createElement('input')
  document.body.append(input)
  input.focus()
})
afterEach(() => {
  input.remove()
  cleanup()
  resetBus()
})

describe('web 版 ⌥ 快捷键在输入框里', () => {
  test('⌥N 打开写新邮件，并拦下默认输入', () => {
    const evt = pressAlt('n')
    expect(composeNew.useComposeNewStore.getState().open).toBe(true)
    expect(evt.defaultPrevented).toBe(true)
  })

  test('⌥T 打开新标签页，并拦下默认输入', () => {
    const evt = pressAlt('t')
    expect(tabs.useTabWorkspace.getState().active).toBe(tabs.SEARCH_TAB_ID)
    expect(evt.defaultPrevented).toBe(true)
  })

  test('⌥W 关掉当前标签，并拦下默认输入', () => {
    const evt = pressAlt('w')
    expect(tabs.useTabWorkspace.getState().tabs).toEqual([])
    expect(evt.defaultPrevented).toBe(true)
  })
})
