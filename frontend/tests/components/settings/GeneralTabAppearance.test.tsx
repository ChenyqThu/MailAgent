// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'

import { afterEach, beforeEach, expect, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { GeneralTab } from '@shared/components/settings/tabs/GeneralTab'
import { useAppearance } from '@shared/state/appearance'

await i18n.changeLanguage('zh-CN')

beforeEach(() => useAppearance.getState().setSurface('frosted'))
afterEach(() => {
  cleanup()
  useAppearance.getState().setSurface('frosted')
})

/** happy-dom 原样保留十六进制写法，统一成「r, g, b」。 */
function cssRgb(value: string): string {
  const hex = /^#(..)(..)(..)$/.exec(value)
  return hex
    ? hex
        .slice(1)
        .map((part) => parseInt(part, 16))
        .join(', ')
    : value.replace(/^rgb\(|\)$/g, '')
}

test('窗口材质选实色后，整页切到不透明外壳并记住选择', () => {
  render(<GeneralTab />)
  fireEvent.click(screen.getByText('实色'))
  expect(useAppearance.getState().surface).toBe('solid')
  expect(document.documentElement.getAttribute('data-surface')).toBe('solid')
  expect(localStorage.getItem('mailagent.surface')).toBe('solid')
})

test('强调色名称按界面语言显示', () => {
  render(<GeneralTab />)
  expect(screen.getByRole('radio', { name: '陶土' })).toBeTruthy()
  expect(screen.queryByText('Terracotta')).toBeNull()
})

test('强调色圆点的颜色和 tokens.css 一致，深色浅色各一套', () => {
  const css = readFileSync('src/electron/renderer/styles/tokens.css', 'utf8')
  const accentOf = (selector: string): string => {
    const block = css.slice(css.indexOf(`${selector} {`))
    return /--c-accent: (\d+) (\d+) (\d+);/.exec(block)!.slice(1).join(', ')
  }
  const ids = ['coral', 'cobalt', 'teal', 'rose', 'slate', 'olive', 'amber', 'emerald', 'violet']
  render(<GeneralTab />)
  for (const theme of ['dark', 'light'] as const) {
    act(() => useAppearance.setState({ resolvedTheme: theme }))
    for (const id of ids) {
      const name = i18n.t(`settings.general.accent.names.${id}`)
      const selector =
        theme === 'light'
          ? `:root[data-theme='light'][data-accent='${id}']`
          : id === 'coral'
            ? ':root'
            : `:root[data-accent='${id}']`
      const dot = screen.getByRole('radio', { name })
      expect(cssRgb(dot.style.backgroundColor), `${theme} ${id}`).toBe(accentOf(selector))
    }
  }
})
