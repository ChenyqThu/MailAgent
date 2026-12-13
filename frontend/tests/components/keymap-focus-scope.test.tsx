// @vitest-environment happy-dom
//
// 区域（root）契约：同一个键在两个面板里各挂一份时按焦点所在的面板分流；面板看不见时按键不
// 响应、它的命令也不进 ⌘K。业务组件还没迁，这里用两个最小的假面板。

import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { useRegisterPaletteCommands } from '../../src/shared/components/command/registerPaletteCommands'
import {
  isSurfaceVisible,
  keymapTarget,
  rowMenuShortcut,
  useKeymapShortcut,
  type KeymapTarget
} from '../../src/shared/hooks/useKeymapShortcut'
import { __resetShortcutBus } from '../../src/shared/hooks/useShortcut'
import { selectPaletteGroups, useCommandContext } from '../../src/shared/state/command-context'

// happy-dom 不排版：getClientRects 恒返回一个空矩形，display:none 也照样有。按真实浏览器的规则
// 补上——自己或祖先 display:none 时为空。
function stubLayout(): void {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement
  ) {
    for (let el: HTMLElement | null = this; el !== null; el = el.parentElement) {
      if (el.style.display === 'none') return [] as unknown as DOMRectList
    }
    return [{}] as unknown as DOMRectList
  })
}

interface PanelProps {
  name: string
  onStop: (name: string, target: KeymapTarget | null) => void
  hidden?: boolean
  inert?: boolean
  displayNone?: boolean
}

function Panel({ name, onStop, hidden, inert, displayNone }: PanelProps): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useKeymapShortcut(
    'groupStop',
    (evt) => {
      onStop(name, keymapTarget(evt, ref.current))
      return true
    },
    { root: ref }
  )
  useRegisterPaletteCommands(
    `panel-${name}`,
    [{ id: 'stop', label: `stop ${name}`, shortcut: 'groupStop', run: () => {} }],
    { title: name, root: ref }
  )
  return (
    <div
      ref={ref}
      data-testid={name}
      hidden={hidden}
      inert={inert}
      style={displayNone ? { display: 'none' } : undefined}
    >
      <button type="button">{`${name}-button`}</button>
      <div data-keymap-row={`${name}-row-1`}>
        <button type="button">{`${name}-row-button`}</button>
      </div>
      <span>{`${name}-blank`}</span>
    </div>
  )
}

function press(target: Element = document.body): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

function paletteTitles(): string[] {
  return selectPaletteGroups(useCommandContext.getState().registrations).map((r) => r.title)
}

beforeEach(() => {
  __resetShortcutBus()
  useCommandContext.setState({ registrations: [] })
  stubLayout()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  __resetShortcutBus()
})

describe('同一个键挂在两个面板上', () => {
  test('焦点在哪个面板，就只有那个面板响应，和挂载先后无关', () => {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
      </>
    )
    const left = screen.getByText('left-button')
    left.focus()
    press(left)
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['left'])

    onStop.mockClear()
    const right = screen.getByText('right-button')
    right.focus()
    press(right)
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['right'])
  })

  test('焦点落在 body 时归最近用过的面板', () => {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
      </>
    )
    const left = screen.getByText('left-button')
    left.focus()
    left.blur()
    press()
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['left'])
  })

  test('点在面板里不能聚焦的空白处，也算在用这个面板', () => {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
      </>
    )
    screen.getByText('left-blank').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    press()
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['left'])
  })

  test('被操作的那一行随后被移除、焦点掉到 body：仍归它原先所在的面板', () => {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
      </>
    )
    const rowButton = screen.getByText('left-row-button')
    rowButton.focus()
    rowButton.closest('[data-keymap-row]')!.remove()
    press()
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['left'])
  })

  test('还没有哪个面板拿过焦点（页面刚打开）：按键照常有人响应', () => {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
      </>
    )
    press()
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  test('焦点在两个面板之外的元素上：都不响应', () => {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
        <button type="button">outside</button>
      </>
    )
    const outside = screen.getByText('outside')
    outside.focus()
    press(outside)
    expect(onStop).not.toHaveBeenCalled()
  })
})

describe('面板看不见时', () => {
  test.each([
    ['hidden', { hidden: true }],
    ['inert', { inert: true }],
    ['display:none', { displayNone: true }]
  ])('%s：按键不触发，⌘K 里没有它的命令', (_label, props) => {
    const onStop = vi.fn()
    const { rerender } = render(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} />
      </>
    )
    expect(paletteTitles().sort()).toEqual(['left', 'right'])
    // 最近用的是 right，然后它被切到后台。
    screen.getByText('right-button').focus()
    ;(document.activeElement as HTMLElement).blur()

    rerender(
      <>
        <Panel name="left" onStop={onStop} />
        <Panel name="right" onStop={onStop} {...props} />
      </>
    )
    expect(isSurfaceVisible(screen.getByTestId('right'))).toBe(false)
    expect(paletteTitles()).toEqual(['left'])

    press()
    // right 看不见，不响应；left 是剩下唯一看得见的面板，接手。
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['left'])

    onStop.mockClear()
    press(screen.getByText('right-button'))
    expect(onStop).not.toHaveBeenCalled()
  })

  test('重新显示后恢复', () => {
    const onStop = vi.fn()
    const { rerender } = render(<Panel name="only" onStop={onStop} hidden />)
    press()
    expect(onStop).not.toHaveBeenCalled()
    expect(paletteTitles()).toEqual([])

    rerender(<Panel name="only" onStop={onStop} />)
    press()
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(paletteTitles()).toEqual(['only'])
  })

  test('卸载的节点、aria-hidden 的祖先都算看不见', () => {
    const { unmount } = render(
      <div aria-hidden="true">
        <Panel name="covered" onStop={() => {}} />
      </div>
    )
    const el = screen.getByTestId('covered')
    expect(isSurfaceVisible(el)).toBe(false)
    unmount()
    expect(isSurfaceVisible(el)).toBe(false)
    expect(isSurfaceVisible(null)).toBe(false)
  })
})

describe('keymapTarget：单键动作作用于谁', () => {
  function targets(): { onStop: ReturnType<typeof vi.fn>; last: () => KeymapTarget | null } {
    const onStop = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <button type="button">outside</button>
      </>
    )
    return { onStop, last: () => onStop.mock.calls.at(-1)?.[1] as KeymapTarget | null }
  }

  test('焦点在列表行上（或行内的按钮上）：是那一行', () => {
    const { last } = targets()
    const rowButton = screen.getByText('left-row-button')
    rowButton.focus()
    press(rowButton)
    expect(last()).toMatchObject({ kind: 'row', id: 'left-row-1' })
    expect((last() as { el: HTMLElement }).el).toBe(rowButton.closest('[data-keymap-row]'))
  })

  test('焦点在区域内别处，或落在 body：是打开的对象', () => {
    const { last } = targets()
    const button = screen.getByText('left-button')
    button.focus()
    press(button)
    expect(last()).toEqual({ kind: 'object' })
    button.blur()
    press()
    expect(last()).toEqual({ kind: 'object' })
  })

  test('焦点落在 body、最近用的是别的区域：null，和总线的判断一致', () => {
    // right 的 handler 没在总线上挂 root，只靠 keymapTarget 判断；它后挂载，先拿到按键。
    function LooseRight({ onTarget }: { onTarget: (t: KeymapTarget | null) => void }) {
      const ref = useRef<HTMLDivElement>(null)
      useKeymapShortcut('groupStop', (evt) => {
        const target = keymapTarget(evt, ref.current)
        onTarget(target)
        return target !== null
      })
      return (
        <div ref={ref}>
          <button type="button">loose-button</button>
        </div>
      )
    }
    const onStop = vi.fn()
    const onTarget = vi.fn()
    render(
      <>
        <Panel name="left" onStop={onStop} />
        <LooseRight onTarget={onTarget} />
      </>
    )
    const left = screen.getByText('left-button')
    left.focus()
    left.blur()
    press()
    expect(onTarget).toHaveBeenCalledWith(null)
    expect(onStop.mock.calls.map(([name]) => name)).toEqual(['left'])
  })

  test('焦点在区域外：null', () => {
    targets()
    const outside = screen.getByText('outside')
    const evt = new KeyboardEvent('keydown', { key: 'u', bubbles: true })
    Object.defineProperty(evt, 'target', { value: outside })
    expect(keymapTarget(evt, screen.getByTestId('left'))).toBeNull()
    expect(keymapTarget(evt, null)).toBeNull()
  })
})

test('rowMenuShortcut：只有按键作用的那一行才标键位', () => {
  expect(rowMenuShortcut('toggleRead', true)).toBe('toggleRead')
  expect(rowMenuShortcut('toggleRead', false)).toBeUndefined()
})
