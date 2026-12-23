// Radix 下拉的操作：happy-dom 里点击不会打开，要发 pointerdown。
import { act, fireEvent, screen, within } from '@testing-library/react'

/** 打开读屏名为 `name` 的下拉，返回选项列表。 */
export function openSelect(name: string | RegExp): HTMLElement {
  const trigger = screen.getByRole('combobox', { name })
  act(() => {
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
    fireEvent.pointerUp(trigger)
  })
  return screen.getByRole('listbox')
}

/** 在读屏名为 `name` 的下拉里选 `option`。 */
export function pickOption(name: string | RegExp, option: string): void {
  fireEvent.click(within(openSelect(name)).getByRole('option', { name: option }))
}
