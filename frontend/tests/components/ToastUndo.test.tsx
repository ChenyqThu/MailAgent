// @vitest-environment happy-dom
//
// 撤销提示的界面契约（shell-10）：悬停或键盘聚焦时暂停计时、提示退场后计时能恢复、
// ⌘Z 撤销最新一条、焦点在输入框里时把 ⌘Z 留给文字撤销、关闭按钮有中文读屏名。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ToastContainer } from '@shared/components/Toast'
import { Dialog, DialogContent, DialogTitle } from '@shared/components/ui/dialog'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { __resetDeferredCommits, deferCommit } from '@shared/lib/deferredCommit'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { toastRight, useToastInset, useToastInsetStore } from '@shared/state/toast-inset'

await i18n.changeLanguage('zh-CN')

function pressCmdZ(target: EventTarget = document): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', {
    key: 'z',
    metaKey: true,
    bubbles: true,
    cancelable: true
  })
  target.dispatchEvent(evt)
  return evt
}

function pushUndo(title: string, onUndo: () => void): number {
  return useToastStore.getState().push({
    variant: 'success',
    title,
    ttlMs: 8000,
    action: { label: '撤销', kind: 'undo', onClick: onUndo }
  })
}

/** 指针移到元素上：浏览器先发 mouseover，再发 mousemove。 */
function pointAt(element: Element): void {
  fireEvent.mouseOver(element)
  fireEvent.mouseMove(element)
}

beforeEach(() => {
  __resetShortcutBus()
  __resetToastStore()
  __resetDeferredCommits()
})

afterEach(() => {
  cleanup()
  __resetShortcutBus()
  __resetToastStore()
})

describe('ToastContainer — 避开右侧浮层', () => {
  function Overlay({ width }: { width: number }): null {
    useToastInset(width)
    return null
  }

  test('浮层开着时让到它左边，窗口窄时贴左缘；关掉后回原位', () => {
    expect(toastRight({})).toBe('min(16px, max(16px, calc(100vw - 336px)))')
    expect(toastRight({ a: 392, b: 440 })).toBe('min(456px, max(16px, calc(100vw - 336px)))')

    const view = render(<Overlay width={392} />)
    expect(Object.values(useToastInsetStore.getState().insets)).toEqual([392])
    view.unmount()
    expect(useToastInsetStore.getState().insets).toEqual({})
  })

  test('换位置后「撤销」按钮和 ⌘Z 照常可用', () => {
    const undo = vi.fn()
    render(
      <>
        <Overlay width={392} />
        <ToastContainer />
      </>
    )
    act(() => void pushUndo('已归档', undo))
    fireEvent.click(screen.getByRole('button', { name: /撤销/ }))
    expect(undo).toHaveBeenCalledTimes(1)
    act(() => void pushUndo('又归档', undo))
    act(() => void pressCmdZ())
    expect(undo).toHaveBeenCalledTimes(2)
  })
})

describe('ToastContainer — 暂停计时', () => {
  test('鼠标悬停时暂停，移开后恢复', () => {
    render(<ToastContainer />)
    act(() => void pushUndo('已删除', () => {}))
    pointAt(screen.getByText('已删除'))
    expect(useToastStore.getState().paused).toBe(true)
    fireEvent.mouseLeave(screen.getByRole('list'))
    expect(useToastStore.getState().paused).toBe(false)
  })

  // 元素出现在不动的指针下面时，浏览器只发 mouseover，不发 mousemove。
  test('提示弹在不动的指针下面：照常计时，指针动了才暂停', () => {
    render(<ToastContainer />)
    act(() => void pushUndo('已删除', () => {}))
    fireEvent.mouseOver(screen.getByText('已删除'))
    expect(useToastStore.getState().paused).toBe(false)
    fireEvent.mouseMove(screen.getByText('已删除'))
    expect(useToastStore.getState().paused).toBe(true)
  })

  test('关掉一条之后指针没动，新弹出的提示照常计时', () => {
    render(<ToastContainer />)
    act(() => void pushUndo('已删除', () => {}))
    pointAt(screen.getByText('已删除'))
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    act(() => void pushUndo('已归档', () => {}))
    fireEvent.mouseOver(screen.getByText('已归档'))
    expect(useToastStore.getState().paused).toBe(false)
  })

  test('键盘焦点进入提示时暂停，离开后恢复', () => {
    render(
      <>
        <button type="button">外面的按钮</button>
        <ToastContainer />
      </>
    )
    act(() => void pushUndo('已删除', () => {}))
    act(() => screen.getByRole('button', { name: /撤销/ }).focus())
    expect(useToastStore.getState().paused).toBe(true)
    act(() => screen.getByRole('button', { name: '外面的按钮' }).focus())
    expect(useToastStore.getState().paused).toBe(false)
  })

  test('悬停着把最后一条关掉后不会一直停在暂停状态', () => {
    render(<ToastContainer />)
    act(() => void pushUndo('已删除', () => {}))
    pointAt(screen.getByText('已删除'))
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(useToastStore.getState().items).toHaveLength(0)
    expect(useToastStore.getState().paused).toBe(false)
  })
})

// 被移除的提示还要播一段退场动画才离开 DOM，这段时间里焦点仍在它上面、指针也可能还压着它；
// 节点真正删掉时 React 收不到 blur / mouseleave。屏幕上有别的提示时，列表不会整个卸载。
describe('ToastContainer — 提示退场之后，剩下的提示照常计时', () => {
  const WINDOW_MS = 300

  /** 两条延迟提交，返回各自的 commit。最新的（second）排在最上面。 */
  function pushTwoDeferred(): {
    first: ReturnType<typeof vi.fn>
    second: ReturnType<typeof vi.fn>
  } {
    const first = vi.fn()
    const second = vi.fn()
    act(() => {
      deferCommit({ title: '第一条', windowMs: WINDOW_MS, commit: first })
      deferCommit({ title: '第二条', windowMs: WINDOW_MS, commit: second })
    })
    return { first, second }
  }

  /** 退场中的节点还在 DOM 里时先确认前提成立，再等它离开。 */
  async function waitForExit(node: HTMLElement): Promise<void> {
    expect(node.isConnected).toBe(true)
    await waitFor(() => expect(node.isConnected).toBe(false))
  }

  test('键盘点「撤销」：恢复计时，另一条到期提交，「已撤销」也会自己消失', async () => {
    render(<ToastContainer />)
    const { first, second } = pushTwoDeferred()
    const [undo] = screen.getAllByRole('button', { name: /撤销/ })
    act(() => undo.focus())
    expect(useToastStore.getState().paused).toBe(true)
    fireEvent.click(undo)
    expect(document.activeElement).toBe(undo)
    await waitForExit(undo)
    expect(useToastStore.getState().paused).toBe(false)
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    expect(second).not.toHaveBeenCalled()
    expect(useToastStore.getState().items.map((item) => item.title)).toEqual(['已撤销'])
    expect(useToastStore.getState().items[0].expiresAt).not.toBeNull()
  })

  test('键盘点 ×：恢复计时，另一条到期提交', async () => {
    render(<ToastContainer />)
    const { first, second } = pushTwoDeferred()
    const [close] = screen.getAllByRole('button', { name: '关闭提示' })
    act(() => close.focus())
    fireEvent.click(close)
    expect(second).toHaveBeenCalledTimes(1)
    await waitForExit(close)
    expect(useToastStore.getState().paused).toBe(false)
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
  })

  test('悬停着点下面那条的 ×：指针下已经没有提示，另一条到期提交', async () => {
    render(<ToastContainer />)
    const { first, second } = pushTwoDeferred()
    const close = screen.getAllByRole('button', { name: '关闭提示' })[1]
    pointAt(close)
    expect(useToastStore.getState().paused).toBe(true)
    fireEvent.click(close)
    expect(first).toHaveBeenCalledTimes(1)
    await waitForExit(close)
    expect(useToastStore.getState().paused).toBe(false)
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1))
  })

  test('关掉一条之后指针停在另一条上：仍然暂停，移开才恢复', async () => {
    render(<ToastContainer />)
    const { first } = pushTwoDeferred()
    const [close] = screen.getAllByRole('button', { name: '关闭提示' })
    pointAt(close)
    fireEvent.click(close)
    fireEvent.mouseOver(screen.getByText('第一条'))
    await waitForExit(close)
    expect(useToastStore.getState().paused).toBe(true)
    expect(first).not.toHaveBeenCalled()
    fireEvent.mouseLeave(screen.getByRole('list'))
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
  })
})

describe('ToastContainer — ⌘Z', () => {
  test('撤销最新一条撤销提示，并吃掉按键', () => {
    const undone: string[] = []
    render(<ToastContainer />)
    act(() => {
      pushUndo('第一条', () => undone.push('first'))
      pushUndo('第二条', () => undone.push('second'))
    })
    let evt!: KeyboardEvent
    act(() => {
      evt = pressCmdZ()
    })
    expect(undone).toEqual(['second'])
    expect(evt.defaultPrevented).toBe(true)
  })

  test('焦点在输入框里时不撤销，也不拦按键', () => {
    const onUndo = vi.fn()
    render(
      <>
        <input aria-label="搜索" />
        <ToastContainer />
      </>
    )
    act(() => void pushUndo('已删除', onUndo))
    const input = screen.getByRole('textbox', { name: '搜索' })
    let evt!: KeyboardEvent
    act(() => {
      evt = pressCmdZ(input)
    })
    expect(onUndo).not.toHaveBeenCalled()
    expect(evt.defaultPrevented).toBe(false)
  })

  test('没有撤销提示时不拦按键；「打开」这类动作不会被 ⌘Z 触发', () => {
    const open = vi.fn()
    render(<ToastContainer />)
    act(() => {
      useToastStore
        .getState()
        .push({ title: '已关联', ttlMs: 8000, action: { label: '打开', onClick: open } })
    })
    let evt!: KeyboardEvent
    act(() => {
      evt = pressCmdZ()
    })
    expect(open).not.toHaveBeenCalled()
    expect(evt.defaultPrevented).toBe(false)
  })
})

describe('ToastContainer — 按钮', () => {
  test('关闭按钮的读屏名跟随界面语言', () => {
    render(<ToastContainer />)
    act(() => void useToastStore.getState().push({ title: '已保存' }))
    expect(screen.getByRole('button', { name: '关闭提示' })).toBeTruthy()
  })

  test('只有最新一条撤销提示旁边显示 ⌘Z，悬停说明写撤销窗口', () => {
    render(<ToastContainer />)
    act(() => {
      pushUndo('第一条', () => {})
      pushUndo('第二条', () => {})
    })
    const buttons = screen.getAllByRole('button', { name: /撤销/ })
    expect(buttons).toHaveLength(2)
    expect(screen.getAllByText('⌘Z')).toHaveLength(1)
    // 最新的排在最上面
    expect(buttons[0].textContent).toContain('⌘Z')
    fireEvent.mouseEnter(buttons[0])
    expect(screen.getByRole('tooltip').textContent).toBe('8 秒内可撤销')
  })

  test('点「撤销」只执行一次动作', () => {
    const onUndo = vi.fn()
    render(<ToastContainer />)
    act(() => void pushUndo('已删除', onUndo))
    const button = screen.getByRole('button', { name: /撤销/ })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onUndo).toHaveBeenCalledTimes(1)
  })
})

describe('ToastContainer — 和弹窗同时出现', () => {
  test('在提示上按下指针不算「点弹窗外面」：弹窗不关，「撤销」照常生效', async () => {
    const onOpenChange = vi.fn()
    const onUndo = vi.fn()
    render(
      <>
        <ToastContainer />
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent dismiss="free" aria-describedby={undefined}>
            <DialogTitle>管理标签</DialogTitle>
          </DialogContent>
        </Dialog>
      </>
    )
    act(() => void pushUndo('已删除', onUndo))
    // Radix 在弹窗打开后的下一个宏任务才开始监听外部点击。
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    // 弹窗打开时页面其余部分对读屏隐藏，所以查询要带 hidden。
    const undo = screen.getByRole('button', { name: /撤销/, hidden: true })
    fireEvent.pointerDown(undo)
    fireEvent.click(undo)
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    // 点别处照旧会关。
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('ToastContainer — 两个动作', () => {
  test('两个按钮各做各的，点任意一个提示就收起', () => {
    const open = vi.fn()
    const discard = vi.fn()
    render(<ToastContainer />)
    const pushBoth = (): void =>
      void useToastStore.getState().push({
        title: '已存为草稿',
        action: { label: '打开草稿', onClick: open },
        secondaryAction: { label: '丢弃', onClick: discard }
      })
    act(pushBoth)
    fireEvent.click(screen.getByRole('button', { name: '丢弃' }))
    expect(discard).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
    expect(useToastStore.getState().items).toHaveLength(0)
    act(pushBoth)
    fireEvent.click(screen.getAllByRole('button', { name: '打开草稿' })[0])
    expect(open).toHaveBeenCalledTimes(1)
    expect(discard).toHaveBeenCalledTimes(1)
  })
})

describe('ToastContainer — 第二行字体', () => {
  test('中文界面的第二行用无衬线字，英文界面保持等宽', async () => {
    render(<ToastContainer />)
    act(() => {
      useToastStore.getState().push({ variant: 'error', title: '没存上', detail: '网络断开了' })
    })
    expect(screen.getByText('网络断开了').className).not.toContain('font-mono')
    await act(async () => {
      await i18n.changeLanguage('en-US')
    })
    expect(screen.getByText('网络断开了').className).toContain('font-mono')
    await act(async () => {
      await i18n.changeLanguage('zh-CN')
    })
  })
})
