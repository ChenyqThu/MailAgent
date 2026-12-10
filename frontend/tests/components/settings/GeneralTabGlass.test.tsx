// @vitest-environment happy-dom
// 高级玻璃调节：「恢复默认」可撤销；实色时整块不可操作。

import { afterEach, beforeEach, expect, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { GeneralTab } from '@shared/components/settings/tabs/GeneralTab'
import { useAppearance } from '@shared/state/appearance'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

beforeEach(() => useAppearance.setState({ surface: 'frosted', glassKnobs: {} }))
afterEach(() => {
  cleanup()
  __resetToastStore()
})

const reset = (): HTMLButtonElement => screen.getByText('恢复默认') as HTMLButtonElement

test('「恢复默认」能撤销回原来的参数；没调过时不可点', () => {
  render(<GeneralTab />)
  expect(reset().disabled).toBe(true)
  act(() => {
    useAppearance.getState().setGlassKnob('blur', 30)
    useAppearance.getState().setGlassKnob('sat', 1.2)
  })
  const before = useAppearance.getState().glassKnobs
  fireEvent.click(reset())
  expect(useAppearance.getState().glassKnobs).toEqual({})
  expect(useToastStore.getState().items[0].title).toBe('已恢复默认玻璃参数')
  act(() => void undoLatestToast())
  expect(useAppearance.getState().glassKnobs).toEqual(before)
})

test('实色时玻璃的两块设置不能用键盘进入', () => {
  useAppearance.setState({ surface: 'solid' })
  render(<GeneralTab />)
  expect(reset().closest('[inert]')).not.toBeNull()
  expect(screen.getByText('银纱').closest('[inert]')).not.toBeNull()
})
