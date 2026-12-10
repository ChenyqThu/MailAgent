// @vitest-environment happy-dom

import { useRef, useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { useShortcut } from '@shared/hooks/useShortcut'

afterEach(cleanup)

function Dialog({ onClose }: { onClose: () => void }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap({ open: true, containerRef: ref })
  return (
    <div ref={ref} role="dialog">
      <button type="button" onClick={onClose}>
        close dialog
      </button>
    </div>
  )
}

function Row({ onRowClick }: { onRowClick: () => void }): React.ReactElement {
  const [dialog, setDialog] = useState(false)
  return (
    <div onClick={onRowClick}>
      <OverflowMenu
        items={[{ kind: 'action', id: 'rename', label: 'Rename', onSelect: () => setDialog(true) }]}
      />
      {dialog && <Dialog onClose={() => setDialog(false)} />}
    </div>
  )
}

describe('OverflowMenu', () => {
  test('an item can open a dialog: focus goes in, then back to the trigger', async () => {
    const onRowClick = vi.fn()
    render(<Row onRowClick={onRowClick} />)
    const trigger = screen.getByRole('button', { name: i18n.t('common.more') })
    trigger.focus()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    const item = screen.getByRole('menuitem', { name: 'Rename' })
    item.focus()
    fireEvent.click(item)
    const close = screen.getByRole('button', { name: 'close dialog' })
    // 菜单关闭后的下一帧也不许把焦点从弹窗里拽回来。
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(document.activeElement).toBe(close)
    expect(onRowClick).not.toHaveBeenCalled()

    fireEvent.click(close)
    expect(document.activeElement).toBe(trigger)
  })

  test('keys pressed inside the open menu do not reach page shortcuts', () => {
    const onPageKey = vi.fn()
    function Page(): React.ReactElement {
      useShortcut('j down esc', onPageKey)
      return (
        <OverflowMenu
          items={[
            { kind: 'action', id: 'a', label: 'Rename', onSelect: () => {} },
            { kind: 'action', id: 'b', label: 'Archive', onSelect: () => {} }
          ]}
        />
      )
    }
    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.more') }))
    const item = screen.getByRole('menuitem', { name: 'Rename' })
    item.focus()
    fireEvent.keyDown(item, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Archive' }))
    fireEvent.keyDown(document.activeElement!, { key: 'j' })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onPageKey).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'j' })
    expect(onPageKey).toHaveBeenCalledTimes(1)
  })

  test('renders nothing without items', () => {
    const { container } = render(<OverflowMenu items={[]} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('Disclosure', () => {
  test('starts collapsed, opens on a search hit, and can still be collapsed', () => {
    const { rerender } = render(<Disclosure title="Technical details">body</Disclosure>)
    const toggle = screen.getByRole('button', { name: 'Technical details' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    rerender(
      <Disclosure title="Technical details" forceOpen>
        body
      </Disclosure>
    )
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('HoverTip shortcut', () => {
  test('shows the key of a wired binding and nothing for an unwired one', () => {
    render(
      <>
        <HoverTip text="Close" shortcut="tabClose">
          <button type="button">a</button>
        </HoverTip>
        <HoverTip text="Send" shortcut="composeSend">
          <button type="button">b</button>
        </HoverTip>
      </>
    )
    for (const name of ['a', 'b']) fireEvent.mouseOver(screen.getByRole('button', { name }))
    expect(screen.getByText('⌘W').tagName).toBe('KBD')
    expect(document.querySelectorAll('kbd')).toHaveLength(1)
  })
})
