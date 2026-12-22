// @vitest-environment happy-dom
//
// 顶栏的组装：左段（收起、后退、前进）、标签条、右段（搜索、通知、问 AI）。成员和顺序在每种
// 收起状态下都一样 —— 少一个、挪了位置，看起来都像「什么也没坏」，所以钉在这里。
// 通知、更新、问 AI、标签条各有自己的测试，这里换成占位。

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@shared/components/layout/UpdateIndicator', () => ({
  UpdateIndicator: () => <div data-testid="stub-update" />
}))
vi.mock('@shared/components/notifications/NotificationBellBadge', () => ({
  NotificationBellBadge: () => <div data-testid="stub-bell" />
}))
vi.mock('@shared/components/layout/AskAiButton', () => ({
  AskAiButton: () => <div data-testid="stub-ask-ai" />
}))
vi.mock('@shared/components/tabs/TabStrip', () => ({
  TabStrip: () => <div data-testid="stub-tabstrip" />
}))

import i18n from '../../../src/shared/i18n'
import { TitleBar } from '@shared/components/layout/TitleBar'
import { useCommandPalette } from '@shared/state/command-palette'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { __resetNavShellForTest, domainPref, useNavShell } from '@shared/state/nav-shell'

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  __resetNavShellForTest()
  useTabWorkspace.setState({ tabs: [], domain: 'mail', selected: {} })
})
afterEach(cleanup)

function names(root: Element): Array<string | null> {
  return [...root.querySelectorAll('[aria-label], [data-testid]')].map(
    (el) => el.getAttribute('data-testid') ?? el.getAttribute('aria-label')
  )
}

function layout(container: HTMLElement): Array<string | null>[] {
  return [...container.querySelector('header')!.children].map((el) =>
    el.hasAttribute('data-testid') ? [el.getAttribute('data-testid')] : names(el)
  )
}

const RIGHT = ['stub-update', '搜索', 'stub-bell', 'stub-ask-ai']

describe('顶栏', () => {
  test('展开、收起列表、隐藏主菜单：按钮和顺序不变，只有收起按钮的名称跟着状态变', () => {
    const { container } = render(<TitleBar />)
    const expectLeft = (toggle: string): void =>
      expect(layout(container)).toEqual([[toggle, '后退', '前进'], ['stub-tabstrip'], RIGHT])
    act(() => useNavShell.getState().setDomain('mail'))
    expectLeft('收起列表')
    act(() => useNavShell.getState().setCollapsed('mail', true))
    expectLeft('展开列表')
    act(() => useNavShell.getState().setRailHidden(true))
    expectLeft('显示主菜单')
  })

  test('标签条：四个有标签的主菜单一直有；其他主菜单留空，按钮不挪位置', () => {
    const { container } = render(<TitleBar />)
    const strip = (): HTMLElement | null => screen.queryByTestId('stub-tabstrip')
    for (const domain of ['mail', 'matters', 'chats', 'library'] as const) {
      act(() => useTabWorkspace.getState().enterDomain(domain))
      expect(strip(), domain).not.toBeNull()
    }
    act(() => useTabWorkspace.getState().enterDomain('teams'))
    expect(strip()).toBeNull()
    expect(layout(container)).toEqual([expect.arrayContaining(['后退', '前进']), [], RIGHT])
    // Teams 里打开内置浏览器：要有地方关掉它。
    act(() => void useTabWorkspace.getState().openSingleton('browser', 'x'))
    expect(strip()).not.toBeNull()
  })

  test('没有列表的页面，收起按钮写的是隐藏主菜单', () => {
    render(<TitleBar />)
    act(() => useNavShell.getState().setDomain(null))
    const toggle = screen.getByRole('button', { name: '隐藏主菜单' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(useNavShell.getState().railHidden).toBe(true)
    expect(screen.getByRole('button', { name: '显示主菜单' }).getAttribute('aria-expanded')).toBe(
      'false'
    )
  })

  test('有列表的页面，点收起按钮只收这个主菜单的列表', () => {
    render(<TitleBar />)
    act(() => useNavShell.getState().setDomain('mail'))
    fireEvent.click(screen.getByRole('button', { name: '收起列表' }))
    const { prefs, railHidden } = useNavShell.getState()
    expect(domainPref(prefs, 'mail').collapsed).toBe(true)
    expect(railHidden).toBe(false)
  })

  test('搜索只有图标，快捷键写在提示里；再点一次关上', () => {
    render(<TitleBar />)
    const search = screen.getByRole('button', { name: '搜索' })
    expect(search.textContent).toBe('')
    fireEvent.mouseEnter(search)
    expect(screen.getByRole('tooltip').textContent).toContain('⌘K')
    fireEvent.click(search)
    expect(useCommandPalette.getState().open).toBe(true)
    fireEvent.click(search)
    expect(useCommandPalette.getState().open).toBe(false)
  })

  test('窄屏抽屉态：左上是菜单按钮，后退前进还在', () => {
    const { container } = render(<TitleBar />)
    act(() => useNavShell.getState().setMode('drawer'))
    expect(layout(container)[0]).toEqual([i18n.t('nav.drawer'), '后退', '前进'])
    expect(container.querySelector('.topbar-lights')).toBeNull()
    fireEvent.click(container.querySelector('[data-nav-drawer-toggle]')!)
    expect(useNavShell.getState().drawerOpen).toBe(true)
  })
})
