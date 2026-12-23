// @vitest-environment happy-dom

import { useRef, useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { useFocusTrap } from '@shared/hooks/useFocusTrap'

import { caretOffset, mountLexicalEditor, placeCaret } from '../helpers/lexicalEditor'

afterEach(() => {
  cleanup()
})

function DialogPanel({
  open,
  restoreFocus,
  returnFocusRef,
  autoFocusSecond,
  withDisabledFirst,
  ignoreOutsideTargets,
  noFocusables,
  markSecondAutofocus,
  onClose,
  onUnmount
}: {
  open: boolean
  restoreFocus?: boolean
  returnFocusRef?: React.RefObject<HTMLElement | null>
  autoFocusSecond?: boolean
  withDisabledFirst?: boolean
  ignoreOutsideTargets?: boolean
  noFocusables?: boolean
  markSecondAutofocus?: boolean
  onClose?: () => void
  onUnmount?: () => void
}) {
  const fallbackRef = useRef<HTMLDivElement>(null)
  const { dialogRef, handleTab } = useFocusTrap({
    open,
    fallbackRef,
    restoreFocus,
    returnFocusRef,
    ignoreOutsideTargets
  })

  return (
    <div ref={fallbackRef} tabIndex={-1} data-testid="backdrop-fallback">
      <div
        ref={dialogRef}
        data-testid="dialog-root"
        onKeyDown={(e) => handleTab(e)}
      >
        {noFocusables ? (
          <span>Static body</span>
        ) : (
          <>
            <button type="button" disabled={withDisabledFirst}>
              First
            </button>
            <button
              type="button"
              autoFocus={autoFocusSecond}
              data-autofocus={markSecondAutofocus || undefined}
            >
              Second
            </button>
            <button type="button" onClick={onClose}>
              Close
            </button>
            <button type="button" onClick={onUnmount}>
              Unmount
            </button>
            <div data-testid="last-focusable" tabIndex={0}>
              Last
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function FocusTrapHarness({
  initialOpen = false,
  restoreFocus = false,
  useExplicitReturnRef = false,
  autoFocusSecond = false,
  withDisabledFirst = false,
  ignoreOutsideTargets = false,
  noFocusables = false
}: {
  initialOpen?: boolean
  restoreFocus?: boolean
  useExplicitReturnRef?: boolean
  autoFocusSecond?: boolean
  withDisabledFirst?: boolean
  ignoreOutsideTargets?: boolean
  noFocusables?: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  const [mounted, setMounted] = useState(true)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const altTriggerRef = useRef<HTMLButtonElement>(null)

  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setMounted(true)
          setOpen(true)
        }}
      >
        Open
      </button>
      <button ref={altTriggerRef} type="button">
        Alt Target
      </button>
      {open && mounted ? (
        <DialogPanel
          open={open}
          restoreFocus={restoreFocus}
          returnFocusRef={useExplicitReturnRef ? altTriggerRef : undefined}
          autoFocusSecond={autoFocusSecond}
          withDisabledFirst={withDisabledFirst}
          ignoreOutsideTargets={ignoreOutsideTargets}
          noFocusables={noFocusables}
          onClose={() => setOpen(false)}
          onUnmount={() => setMounted(false)}
        />
      ) : null}
    </div>
  )
}

describe('useFocusTrap', () => {
  test('focuses first enabled focusable element on open and wraps Tab/Shift+Tab', () => {
    render(<FocusTrapHarness withDisabledFirst />)
    const openBtn = screen.getByRole('button', { name: 'Open' })
    openBtn.focus()
    fireEvent.click(openBtn)

    const second = screen.getByRole('button', { name: 'Second' })
    const last = screen.getByTestId('last-focusable')
    expect(document.activeElement).toBe(second)

    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(second)

    second.focus()
    fireEvent.keyDown(second, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  test('ignores outside Tab targets when ignoreOutsideTargets is enabled', () => {
    function OutsidePortalHarness() {
      const { dialogRef, handleTab } = useFocusTrap({ open: true, ignoreOutsideTargets: true })
      return (
        <div onKeyDown={(e) => handleTab(e)}>
          <div ref={dialogRef}>
            <button type="button">Inner</button>
          </div>
          <button type="button">OuterPortal</button>
        </div>
      )
    }

    render(<OutsidePortalHarness />)
    const outer = screen.getByRole('button', { name: 'OuterPortal' })
    outer.focus()
    const notCanceled = fireEvent.keyDown(outer, { key: 'Tab' })
    expect(notCanceled).toBe(true)
    expect(document.activeElement).toBe(outer)
  })

  test('falls back to fallbackRef when no focusables exist and preserves inner autoFocus', () => {
    render(<FocusTrapHarness initialOpen noFocusables />)
    expect(document.activeElement).toBe(screen.getByTestId('backdrop-fallback'))

    cleanup()
    render(<FocusTrapHarness initialOpen autoFocusSecond />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Second' }))
  })

  test('restores focus to opener when restoreFocus is enabled on close and unmount', () => {
    render(<FocusTrapHarness restoreFocus />)
    const openBtn = screen.getByRole('button', { name: 'Open' })
    openBtn.focus()
    fireEvent.click(openBtn)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(openBtn)

    openBtn.focus()
    fireEvent.click(openBtn)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
    fireEvent.click(screen.getByRole('button', { name: 'Unmount' }))
    expect(document.activeElement).toBe(openBtn)
  })

  test('关闭后回到 AI 输入框：光标还在离开时的位置', () => {
    const { editor, root } = mountLexicalEditor('先写一半')
    placeCaret(editor, 3)
    root.focus()
    const view = render(<DialogPanel open />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
    const editorFocus = vi.spyOn(editor, 'focus')
    view.unmount()
    expect(document.activeElement).toBe(root)
    expect(editorFocus).toHaveBeenCalledTimes(1)
    expect(caretOffset(editor)).toBe(3)
    root.remove()
  })

  test('prefers the element marked data-autofocus over the first focusable', () => {
    render(<DialogPanel open markSecondAutofocus />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Second' }))
  })

  test('retries initial focus while the dialog is still hidden by its entry animation', async () => {
    // useExitAnimation 的入场 fromTo({ autoAlpha: 0 }) 在打开那一刻把弹窗设成
    // visibility: hidden，对里面的元素 .focus() 静默失败。happy-dom 不算可见性，
    // 这里让弹窗内的 focus() 在「隐藏」期间不生效来模拟。
    const realFocus = HTMLElement.prototype.focus
    let hidden = true
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
      opts?: FocusOptions
    ) {
      if (hidden && this.closest('[data-testid="backdrop-fallback"]')) return
      realFocus.call(this, opts)
    })
    try {
      render(<FocusTrapHarness />)
      const openBtn = screen.getByRole('button', { name: 'Open' })
      openBtn.focus()
      fireEvent.click(openBtn)
      expect(document.activeElement).toBe(openBtn)

      hidden = false
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
      )
    } finally {
      spy.mockRestore()
    }
  })

  test('retries against the current content when it is replaced while the dialog is hidden', async () => {
    // 弹窗还没显出来时内容就换了（骨架 → 加载完的列表）：焦点要落到换上来的那一项。
    const realFocus = HTMLElement.prototype.focus
    let hidden = true
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
      opts?: FocusOptions
    ) {
      if (!hidden) realFocus.call(this, opts)
    })
    function Panel({ loaded }: { loaded: boolean }): React.ReactElement {
      const { dialogRef } = useFocusTrap({ open: true })
      return (
        <div ref={dialogRef}>
          <div data-testid="list" tabIndex={-1} data-autofocus={!loaded || undefined}>
            {loaded && (
              <button type="button" data-autofocus>
                Row
              </button>
            )}
          </div>
        </div>
      )
    }
    try {
      const { rerender } = render(<Panel loaded={false} />)
      rerender(<Panel loaded />)
      hidden = false
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Row' }))
      )
    } finally {
      spy.mockRestore()
    }
  })

  test('prefers returnFocusRef when provided and safely skips detached elements', () => {
    render(<FocusTrapHarness useExplicitReturnRef />)
    const openBtn = screen.getByRole('button', { name: 'Open' })
    const altBtn = screen.getByRole('button', { name: 'Alt Target' })
    openBtn.focus()
    fireEvent.click(openBtn)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(altBtn)

    openBtn.focus()
    fireEvent.click(openBtn)
    altBtn.remove()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.activeElement).not.toBe(altBtn)
  })

  test('returns focus to the opener by default, even when a child takes focus on mount', () => {
    function Harness(): React.ReactElement {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open
          </button>
          {open && <DialogPanel open autoFocusSecond onClose={() => setOpen(false)} />}
        </>
      )
    }
    render(<Harness />)
    const openBtn = screen.getByRole('button', { name: 'Open' })
    openBtn.focus()
    fireEvent.click(openBtn)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Second' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(openBtn)
  })

  test('does not pull focus back when it already moved elsewhere on purpose', () => {
    const tree = (open: boolean): React.ReactElement => (
      <>
        <input aria-label="search" />
        <button type="button">Opener</button>
        <DialogPanel open={open} />
      </>
    )
    const { rerender } = render(tree(false))
    screen.getByRole('button', { name: 'Opener' }).focus()
    rerender(tree(true))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
    const search = screen.getByLabelText('search')
    search.focus()
    rerender(tree(false))
    expect(document.activeElement).toBe(search)
  })
})
