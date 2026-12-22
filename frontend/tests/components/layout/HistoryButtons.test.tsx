// @vitest-environment happy-dom
//
// 后退、前进按钮：能不能用、历史菜单列什么、点哪条跳哪条。

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const go = vi.hoisted(() => ({ goBack: vi.fn(), goForward: vi.fn(), goToHistory: vi.fn() }))
vi.mock('@shared/navigation/useNavHistory', () => go)

import i18n from '../../../src/shared/i18n'
import { HistoryButtons } from '@shared/components/layout/HistoryButtons'
import {
  __resetNavHistoryForTest,
  recordSnapshot,
  useNavHistory,
  type HistoryPlace
} from '@shared/state/nav-history'

await i18n.changeLanguage('zh-CN')

const visit = (place: HistoryPlace, title: string | null, at: number): void =>
  recordSnapshot(
    { place, container: '', item: title, title, pathname: '/', search: {}, view: null },
    at
  )
const backButton = (): HTMLElement => screen.getByRole('button', { name: '后退' })
const forwardButton = (): HTMLElement => screen.getByRole('button', { name: '前进' })
const menuItems = (): Array<string | null> =>
  screen.queryAllByRole('menuitem').map((el) => el.textContent)

beforeEach(() => {
  __resetNavHistoryForTest()
  Object.values(go).forEach((fn) => fn.mockClear())
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('后退、前进按钮', () => {
  test('没有可去的地方时不可用：点了不动，右键也不出菜单', () => {
    render(<HistoryButtons />)
    expect(backButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(backButton())
    fireEvent.contextMenu(backButton())
    expect(go.goBack).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  test('右键列出最近几条，最近的在最上面，没有名字的写主菜单名；点哪条跳哪条', () => {
    visit('today', null, 0)
    visit('mail', '季度报告', 5000)
    visit('search', null, 10_000)
    visit('mail', '发布说明', 15_000)
    render(<HistoryButtons />)
    expect(forwardButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.contextMenu(backButton())
    expect(menuItems()).toEqual([i18n.t('tabs.searchTitle'), '季度报告', '今日'])
    fireEvent.click(screen.getByRole('menuitem', { name: '季度报告' }))
    expect(go.goToHistory).toHaveBeenCalledWith(1)
  })

  test('按住不放出菜单，松手那一下不算点击；短按照常后退', () => {
    vi.useFakeTimers()
    visit('today', null, 0)
    visit('mail', '季度报告', 5000)
    render(<HistoryButtons />)
    fireEvent.pointerDown(backButton(), { button: 0 })
    act(() => void vi.advanceTimersByTime(500))
    expect(menuItems()).toEqual(['今日'])
    fireEvent.pointerUp(backButton())
    fireEvent.click(backButton())
    expect(go.goBack).not.toHaveBeenCalled()
    fireEvent.pointerDown(backButton(), { button: 0 })
    fireEvent.pointerUp(backButton())
    fireEvent.click(backButton())
    expect(go.goBack).toHaveBeenCalledTimes(1)
  })

  test('前进菜单从紧挨着的下一条开始', () => {
    visit('today', null, 0)
    visit('mail', '甲', 5000)
    visit('mail', '乙', 10_000)
    useNavHistory.setState({ index: 0 })
    render(<HistoryButtons />)
    fireEvent.contextMenu(forwardButton())
    expect(menuItems()).toEqual(['甲', '乙'])
    fireEvent.click(screen.getByRole('menuitem', { name: '乙' }))
    expect(go.goToHistory).toHaveBeenCalledWith(2)
  })
})
