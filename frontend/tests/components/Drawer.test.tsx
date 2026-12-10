// @vitest-environment happy-dom

import { useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import '@shared/i18n'
import { Drawer } from '@shared/components/ui/drawer'

afterEach(cleanup)

function Harness(): React.ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        trigger
      </button>
      <Drawer open={open} onOpenChange={setOpen} ariaLabel="details">
        <button type="button">first</button>
        <button type="button">last</button>
        <div role="dialog" aria-label="nested">
          <input aria-label="nested input" />
        </div>
      </Drawer>
    </>
  )
}

describe('Drawer focus', () => {
  test('moves focus in on open, wraps Tab, and gives focus back on Esc', async () => {
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'trigger' })
    trigger.focus()
    fireEvent.click(trigger)
    const first = screen.getByRole('button', { name: 'first' })
    expect(document.activeElement).toBe(first)

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByLabelText('nested input'))

    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})

describe('Drawer Esc', () => {
  test('an Esc that belongs to a layer inside the drawer does not close it', () => {
    const onOpenChange = vi.fn()
    render(
      <Drawer open onOpenChange={onOpenChange}>
        <div role="dialog" aria-label="nested">
          <input aria-label="nested input" />
        </div>
        <input aria-label="own input" onKeyDown={(e) => e.preventDefault()} />
      </Drawer>
    )
    fireEvent.keyDown(screen.getByLabelText('nested input'), { key: 'Escape' })
    fireEvent.keyDown(screen.getByLabelText('own input'), { key: 'Escape' })
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  test('with focus outside every layer, Esc closes only the topmost drawer', () => {
    const onLower = vi.fn()
    const onUpper = vi.fn()
    const tree = (upper: boolean): React.ReactElement => (
      <>
        <Drawer open onOpenChange={(v) => onLower(v)}>
          lower
        </Drawer>
        <Drawer open={upper} onOpenChange={(v) => onUpper(v)}>
          upper
        </Drawer>
      </>
    )
    const { rerender } = render(tree(false))
    rerender(tree(true))
    // 下层抽屉重渲染（内联回调换了引用）不改变谁在最上面。
    rerender(tree(true))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onUpper).toHaveBeenCalledExactlyOnceWith(false)
    expect(onLower).not.toHaveBeenCalled()
  })
})
