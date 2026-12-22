// @vitest-environment happy-dom
//
// 「点外面」的约定：没改过内容的浮层点外面就关；有改动时点外面不关，并通知调用方。Esc 始终
// 交给调用方处理。DialogContent（Radix）和 OverlayScrim（自绘遮罩）两条路行为一致。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@shared/components/ui/dialog'
import { OverlayScrim } from '@shared/components/ui/OverlayScrim'
import { nudgeBlockedOverlay, type OverlayDismiss } from '@shared/lib/overlayDismiss'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Radix 在弹窗挂稳之后再晚一拍才开始监听「点外面」。 */
const radixReady = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

/** Radix 把「按下」记下来，等到「点击」才判定点了外面。 */
function clickOutside(): void {
  fireEvent.pointerDown(document.body)
  fireEvent.click(document.body)
}

function renderDialog(dismiss: OverlayDismiss): { onOpenChange: ReturnType<typeof vi.fn> } {
  const onOpenChange = vi.fn()
  render(
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent dismiss={dismiss}>
        <DialogTitle>新建群聊</DialogTitle>
        <DialogDescription>给群聊起个名字</DialogDescription>
        <input aria-label="名称" />
      </DialogContent>
    </Dialog>
  )
  return { onOpenChange }
}

describe('DialogContent dismiss', () => {
  test('声明 free：点外面就关', async () => {
    const { onOpenChange } = renderDialog('free')
    await radixReady()
    clickOutside()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('没有改动（dirty: false）：点外面照常关，不算被拦', async () => {
    const onBlocked = vi.fn()
    const { onOpenChange } = renderDialog({ dirty: false, onBlocked })
    await radixReady()
    clickOutside()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onBlocked).not.toHaveBeenCalled()
  })

  test('有改动：点外面不关，调 onBlocked', async () => {
    const onBlocked = vi.fn()
    const { onOpenChange } = renderDialog({ dirty: true, onBlocked })
    await radixReady()
    clickOutside()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(onBlocked).toHaveBeenCalledTimes(1)
  })

  test('有改动时 Esc 和 × 仍交给调用方', async () => {
    const { onOpenChange } = renderDialog({ dirty: true })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    onOpenChange.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

test('× 的读屏名称跟随界面语言', async () => {
  renderDialog('free')
  expect(screen.getByRole('button', { name: '关闭' })).toBeTruthy()
  await act(() => i18n.changeLanguage('en-US'))
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  await act(() => i18n.changeLanguage('zh-CN'))
})

function renderScrim(dismiss: OverlayDismiss): {
  onDismiss: ReturnType<typeof vi.fn>
  onKeyDown: ReturnType<typeof vi.fn>
  scrim: HTMLElement
  card: HTMLElement
} {
  const onDismiss = vi.fn()
  const onKeyDown = vi.fn()
  render(
    <OverlayScrim
      dismiss={dismiss}
      onDismiss={onDismiss}
      onKeyDown={onKeyDown}
      data-testid="scrim"
      className="z-50 bg-black/40"
    >
      <div data-testid="card">
        <input aria-label="主题" />
      </div>
    </OverlayScrim>
  )
  return {
    onDismiss,
    onKeyDown,
    scrim: screen.getByTestId('scrim'),
    card: screen.getByTestId('card')
  }
}

describe('OverlayScrim', () => {
  test('free：点遮罩就关；点卡片里面不关', () => {
    const { onDismiss, scrim, card } = renderScrim('free')
    fireEvent.click(card)
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('有改动：点遮罩不关，调 onBlocked', () => {
    const onBlocked = vi.fn()
    const { onDismiss, scrim } = renderScrim({ dirty: true, onBlocked })
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(onBlocked).toHaveBeenCalledTimes(1)
  })

  test('没有改动（dirty: false）：点遮罩照常关', () => {
    const onBlocked = vi.fn()
    const { onDismiss, scrim } = renderScrim({ dirty: false, onBlocked })
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onBlocked).not.toHaveBeenCalled()
  })

  test('从卡片里按下、拖到遮罩上松开（拖选文字）：不算点外面', () => {
    const { onDismiss, scrim, card } = renderScrim('free')
    fireEvent.pointerDown(card)
    fireEvent.click(scrim)
    expect(onDismiss).not.toHaveBeenCalled()
    // 之后正常点一次遮罩仍然能关。
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('Esc 不归遮罩管：键盘事件原样交给调用方', () => {
    const { onDismiss, onKeyDown, scrim } = renderScrim({ dirty: true })
    fireEvent.keyDown(scrim, { key: 'Escape' })
    expect(onKeyDown).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  test('自带 fixed inset-0，调用方的类名照样生效', () => {
    const { scrim } = renderScrim('free')
    expect(scrim.className).toContain('fixed')
    expect(scrim.className).toContain('inset-0')
    expect(scrim.className).toContain('z-50')
  })
})

describe('被拦下时卡片轻晃', () => {
  const motion = (reduce: boolean): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: reduce && query.includes('prefers-reduced-motion')
    }))
  }

  test('晃的是卡片自己，用 translate，不动它原有的 transform', () => {
    motion(false)
    const animate = vi.fn()
    const card = Object.assign(document.createElement('div'), { animate })
    nudgeBlockedOverlay(card)
    expect(animate).toHaveBeenCalledTimes(1)
    expect(Object.keys(animate.mock.calls[0][0] as object)).toEqual(['translate'])
  })

  test('系统要求减少动态效果时不晃；没有卡片、环境不支持时不报错', () => {
    motion(true)
    const animate = vi.fn()
    nudgeBlockedOverlay(Object.assign(document.createElement('div'), { animate }))
    expect(animate).not.toHaveBeenCalled()
    motion(false)
    expect(() => nudgeBlockedOverlay(null)).not.toThrow()
    expect(() => nudgeBlockedOverlay({} as Element)).not.toThrow()
  })

  test('弹窗有改动时点外面：晃的是弹窗卡片', async () => {
    motion(false)
    renderDialog({ dirty: true })
    const animate = vi.fn()
    Object.assign(screen.getByRole('dialog'), { animate })
    await radixReady()
    clickOutside()
    expect(animate).toHaveBeenCalledTimes(1)
  })

  test('遮罩有改动时点遮罩：晃的是里面的卡片', () => {
    motion(false)
    const { scrim, card } = renderScrim({ dirty: true })
    const animate = vi.fn()
    Object.assign(card, { animate })
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(animate).toHaveBeenCalledTimes(1)
  })
})
