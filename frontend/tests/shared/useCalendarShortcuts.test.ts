// @vitest-environment happy-dom

// 阶段2·2.7 (F18/UX-P0④) — useCalendarShortcuts 新增 n/j/k/Enter 的契约:
//   - n → onNew (未接线时 no-op, 对应 calendarCapabilities().write 门控)
//   - j/k → onNextEvent/onPrevEvent (只动锚点, 不触发 onOpenSelected)
//   - Enter → onOpenSelected; 焦点在按钮/链接上让位原生激活
//   - INPUT/TEXTAREA/contentEditable 聚焦不劫持 (既有 guard 覆盖新键)
//   - ⌘/Ctrl/⌥ 修饰时让位 (⌘J chat modal / ⌘N compose 全局绑定同键)
//   - G 前缀序列进行中吞掉 j/k (g→j 是视图序列误键, 不是巡航)

import { afterEach, describe, expect, test, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

import { useCalendarShortcuts } from '../../src/shared/components/calendar/hooks/useCalendarShortcuts'
import { useCalendarView } from '../../src/shared/state/calendar-view'
import { useComposeNewStore } from '../../src/shared/state/compose-new'

afterEach(() => {
  document.body.innerHTML = ''
  useCalendarView.setState({ blockingOverlays: 0 })
  useComposeNewStore.setState({ open: false })
})

type Handlers = Parameters<typeof useCalendarShortcuts>[0]

function makeHandlers(over: Partial<Handlers> = {}): Handlers {
  return {
    onView: vi.fn(),
    onToday: vi.fn(),
    onPrev: vi.fn(),
    onNext: vi.fn(),
    onSync: vi.fn(),
    onNew: vi.fn(),
    onNextEvent: vi.fn(),
    onPrevEvent: vi.fn(),
    onOpenSelected: vi.fn(),
    hasDateNav: true,
    ...over
  }
}

function press(spec: {
  key: string
  meta?: boolean
  ctrl?: boolean
  alt?: boolean
  target?: Element
}): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', {
    key: spec.key,
    metaKey: spec.meta ?? false,
    ctrlKey: spec.ctrl ?? false,
    altKey: spec.alt ?? false,
    bubbles: true,
    cancelable: true
  })
  const target = spec.target ?? document.body
  if (!target.isConnected) document.body.append(target)
  target.dispatchEvent(evt)
  return evt
}

function withHook(handlers: Handlers, run: () => void): void {
  const { unmount } = renderHook(() => useCalendarShortcuts(handlers))
  try {
    run()
  } finally {
    unmount()
  }
}

describe('useCalendarShortcuts — 2.7 n/j/k/Enter', () => {
  test('n fires onNew', () => {
    const h = makeHandlers()
    withHook(h, () => press({ key: 'n' }))
    expect(h.onNew).toHaveBeenCalledTimes(1)
  })

  test('n without onNew wired (web build) is a silent no-op', () => {
    const h = makeHandlers({ onNew: undefined })
    withHook(h, () => press({ key: 'n' }))
    expect(h.onNextEvent).not.toHaveBeenCalled()
    expect(h.onOpenSelected).not.toHaveBeenCalled()
  })

  test('j/k fire onNextEvent/onPrevEvent and never open the drawer', () => {
    const h = makeHandlers()
    withHook(h, () => {
      press({ key: 'j' })
      press({ key: 'j' })
      press({ key: 'k' })
    })
    expect(h.onNextEvent).toHaveBeenCalledTimes(2)
    expect(h.onPrevEvent).toHaveBeenCalledTimes(1)
    expect(h.onOpenSelected).not.toHaveBeenCalled()
  })

  test('Enter fires onOpenSelected', () => {
    const h = makeHandlers()
    withHook(h, () => press({ key: 'Enter' }))
    expect(h.onOpenSelected).toHaveBeenCalledTimes(1)
  })

  test('Enter on a focused button yields to native activation', () => {
    const h = makeHandlers()
    const btn = document.createElement('button')
    withHook(h, () => press({ key: 'Enter', target: btn }))
    expect(h.onOpenSelected).not.toHaveBeenCalled()
  })

  test('editable targets are not hijacked (input / textarea / select / contentEditable)', () => {
    const h = makeHandlers()
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const div = document.createElement('div')
    Object.defineProperty(div, 'isContentEditable', { value: true })
    withHook(h, () => {
      for (const target of [input, textarea, select, div]) {
        press({ key: 'n', target })
        press({ key: 'j', target })
        press({ key: 'k', target })
        press({ key: 'Enter', target })
      }
    })
    expect(h.onNew).not.toHaveBeenCalled()
    expect(h.onNextEvent).not.toHaveBeenCalled()
    expect(h.onPrevEvent).not.toHaveBeenCalled()
    expect(h.onOpenSelected).not.toHaveBeenCalled()
  })

  test('modified n/j/k yield to global bindings (⌘J chat, ⌘N compose, ⌥ combos)', () => {
    const h = makeHandlers()
    withHook(h, () => {
      press({ key: 'j', meta: true })
      press({ key: 'n', meta: true })
      press({ key: 'k', ctrl: true })
      press({ key: 'j', alt: true })
    })
    expect(h.onNew).not.toHaveBeenCalled()
    expect(h.onNextEvent).not.toHaveBeenCalled()
    expect(h.onPrevEvent).not.toHaveBeenCalled()
  })

  test('j during a pending G-prefix sequence is consumed by the prefix, not nav', () => {
    const h = makeHandlers()
    withHook(h, () => {
      press({ key: 'g' })
      press({ key: 'j' })
    })
    expect(h.onNextEvent).not.toHaveBeenCalled()
    // 前缀已被消费, 后续 j 恢复巡航语义
    withHook(h, () => press({ key: 'j' }))
    expect(h.onNextEvent).toHaveBeenCalledTimes(1)
  })
})

/** 弹层里的一个按钮。 */
function buttonIn(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.body.querySelector('button')!
}

describe('useCalendarShortcuts — 视图、翻页和同步', () => {
  test('G 再按视图键切视图；G A 不会同时触发别的单键', () => {
    const h = makeHandlers()
    withHook(h, () => {
      for (const key of ['d', 'w', 'm', 'a', 'r']) {
        press({ key: 'g' })
        expect(press({ key }).defaultPrevented).toBe(true)
      }
    })
    expect(vi.mocked(h.onView).mock.calls.map(([v]) => v)).toEqual([
      'today',
      'week',
      'month',
      'agenda',
      'recurring'
    ])
  })

  test('T 回今天，← / → 翻页，⌘R 同步并拦住整窗刷新', () => {
    const h = makeHandlers()
    withHook(h, () => {
      press({ key: 't' })
      press({ key: 'ArrowLeft' })
      press({ key: 'ArrowRight' })
      expect(press({ key: 'r', meta: true }).defaultPrevented).toBe(true)
    })
    for (const fn of [h.onToday, h.onPrev, h.onNext, h.onSync]) expect(fn).toHaveBeenCalledTimes(1)
  })

  test('列表、周期会议视图没有日期可翻：T、←、→ 不响应，也不拦住按键', () => {
    const h = makeHandlers({ hasDateNav: false })
    withHook(h, () => {
      for (const key of ['t', 'ArrowLeft', 'ArrowRight']) {
        expect(press({ key }).defaultPrevented).toBe(false)
      }
    })
    for (const fn of [h.onToday, h.onPrev, h.onNext]) expect(fn).not.toHaveBeenCalled()
  })
})

describe('useCalendarShortcuts — 让位', () => {
  const pressAll = (target?: Element): void => {
    for (const key of ['n', 'j', 'k', 't', 'ArrowLeft', 'Enter']) press({ key, target })
    press({ key: 'g', target })
    press({ key: 'm', target })
  }
  const expectQuiet = (h: Handlers): void => {
    for (const fn of Object.values(h)) {
      if (typeof fn === 'function') expect(fn).not.toHaveBeenCalled()
    }
  }

  test('编辑弹窗打开时全部让位；⌘R 仍拦住刷新但不同步', () => {
    const h = makeHandlers()
    const release = useCalendarView.getState().holdBlockingOverlay()
    withHook(h, () => {
      pressAll()
      expect(press({ key: 'r', meta: true }).defaultPrevented).toBe(true)
      expectQuiet(h)
      release()
      press({ key: 'j' })
    })
    expect(h.onNextEvent).toHaveBeenCalledTimes(1)
  })

  test('写新邮件的浮窗打开时让位', () => {
    const h = makeHandlers()
    useComposeNewStore.setState({ open: true })
    withHook(h, () => pressAll())
    expectQuiet(h)
  })

  test('焦点在别的弹窗或菜单里时让位', () => {
    const h = makeHandlers()
    withHook(h, () => {
      pressAll(buttonIn('<div role="dialog"><button></button></div>'))
      pressAll(buttonIn('<div role="menu"><button></button></div>'))
    })
    expectQuiet(h)
  })

  test('日程详情抽屉不算遮挡：J / K 照常换场', () => {
    const h = makeHandlers()
    withHook(h, () =>
      press({
        key: 'j',
        target: buttonIn(
          '<div data-ui-drawer><aside role="dialog"><button></button></aside></div>'
        )
      })
    )
    expect(h.onNextEvent).toHaveBeenCalledTimes(1)
  })
})
