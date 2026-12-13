// @vitest-environment happy-dom
//
// 顶栏亮暗单 icon 钮（08-27 dogfood 修正批：三态 popover 退役）。
//
// 两条判据都压在**同一个锚点**上——`resolvedTheme` 而不是 `themeMode`：
//   · 点击 = 从「现在实际是亮还是暗」翻转，落成显式值；
//   · icon = 「现在实际是亮还是暗」。
// 用 themeMode 当锚点在显式态下碰巧等价，只有 themeMode='system' 那一支会露馅
// （点击不动 / 两个 icon 都不亮），所以下面每条都从 system 态入手。

import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '../../../src/shared/i18n'
import { useAppearance } from '@shared/state/appearance'
import { ThemeToggleButton } from '@shared/components/layout/ThemeToggleButton'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  // setThemeMode → applyResolvedTheme 走 rAF；happy-dom 不一定有。
  if (!('requestAnimationFrame' in globalThis)) {
    ;(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (
      cb: FrameRequestCallback
    ) => setTimeout(() => cb(0), 0) as unknown as number
  }
})

beforeEach(() => {
  useAppearance.setState({ themeMode: 'system', resolvedTheme: 'dark' })
})
afterEach(cleanup)

/** icon-swap 的两个 item：[Sun, Moon]，data-active 指示哪个可见。 */
function iconActive(container: HTMLElement): { sun: boolean; moon: boolean } {
  const items = [...container.querySelectorAll('.icon-swap-item')]
  expect(items).toHaveLength(2)
  return {
    sun: items[0].getAttribute('data-active') === 'true',
    moon: items[1].getAttribute('data-active') === 'true'
  }
}

describe('ThemeToggleButton', () => {
  test('提示写的是点下去会怎样', () => {
    const { container } = render(<ThemeToggleButton />)
    expect(container.querySelector('button')!.getAttribute('aria-label')).toContain('切换为浅色')
    act(() => useAppearance.setState({ themeMode: 'light', resolvedTheme: 'light' }))
    const btn = container.querySelector('button')!
    expect(btn.getAttribute('aria-label')).toContain('切换为深色')
    // 悬停提示与 aria-label 同串（icon-only 钮，读屏拿不到别的）。
    fireEvent.mouseEnter(btn)
    expect(screen.getByRole('tooltip').textContent).toBe(btn.getAttribute('aria-label'))
  })

  test('system 态点击 = 离开 system，落到与当前实际亮暗相反的显式值', () => {
    const { container } = render(<ThemeToggleButton />)
    fireEvent.click(container.querySelector('button')!)
    // resolved 是 dark ⇒ 落 light。按 themeMode('system') 判的实现会落 dark。
    expect(useAppearance.getState().themeMode).toBe('light')
  })

  test('显式态点击在 light / dark 之间互切', () => {
    useAppearance.setState({ themeMode: 'dark', resolvedTheme: 'dark' })
    const { container, rerender } = render(<ThemeToggleButton />)
    fireEvent.click(container.querySelector('button')!)
    expect(useAppearance.getState().themeMode).toBe('light')

    useAppearance.setState({ themeMode: 'light', resolvedTheme: 'light' })
    rerender(<ThemeToggleButton />)
    fireEvent.click(container.querySelector('button')!)
    expect(useAppearance.getState().themeMode).toBe('dark')
  })

  test('icon 跟 resolvedTheme：system + 实际暗 = 月亮亮着（不是两个都灭）', () => {
    const { container, rerender } = render(<ThemeToggleButton />)
    expect(iconActive(container)).toEqual({ sun: false, moon: true })

    useAppearance.setState({ themeMode: 'system', resolvedTheme: 'light' })
    rerender(<ThemeToggleButton />)
    expect(iconActive(container)).toEqual({ sun: true, moon: false })
  })
})
