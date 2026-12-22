// @vitest-environment happy-dom
//
// 列表行：整行可点但里面的按钮各管各的，读屏能听出未读、当前和多选，右键菜单键盘也能打开。

import { createRef } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ListRow } from '@shared/components/ui/ListRow'

afterEach(cleanup)

describe('ListRow 打开', () => {
  test('点文字、点头像、点整行的留白都打开，各触发一次', () => {
    const onOpen = vi.fn()
    render(
      <ListRow
        data-testid="row"
        title="排期确认"
        leading={<span data-testid="avatar" />}
        onOpen={onOpen}
      />
    )
    fireEvent.click(screen.getByText('排期确认'))
    fireEvent.click(screen.getByTestId('avatar'))
    fireEvent.click(screen.getByTestId('row'))
    expect(onOpen).toHaveBeenCalledTimes(3)
  })

  test('点行的留白后焦点落在行按钮上，方向键知道从哪一行开始', () => {
    render(<ListRow data-testid="row" title="排期确认" onOpen={() => {}} />)
    fireEvent.click(screen.getByTestId('row'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '排期确认' }))
  })

  test('点头像时不要求画键盘焦点框；按钮已有焦点就不再抢一次', () => {
    render(<ListRow title="排期确认" leading={<span data-testid="avatar" />} onOpen={() => {}} />)
    const button = screen.getByRole('button', { name: '排期确认' })
    const focus = vi.spyOn(button, 'focus')
    fireEvent.click(screen.getByTestId('avatar'))
    fireEvent.click(button)
    expect(focus.mock.calls).toEqual([[{ preventScroll: true, focusVisible: false }]])
  })

  test('能读到 ⇧ 和 ⌘，列表据此做范围选择', () => {
    const seen: boolean[][] = []
    render(<ListRow title="排期确认" onOpen={(e) => seen.push([e.shiftKey, e.metaKey])} />)
    const button = screen.getByRole('button')
    fireEvent.click(button, { shiftKey: true })
    fireEvent.click(button, { metaKey: true })
    expect(seen).toEqual([
      [true, false],
      [false, true]
    ])
  })

  test('点行里另外的按钮不打开这一行', () => {
    const onOpen = vi.fn()
    const onDone = vi.fn()
    const onArchive = vi.fn()
    render(
      <ListRow
        title="排期确认"
        onOpen={onOpen}
        leading={
          <button type="button" onClick={onDone}>
            完成
          </button>
        }
        actions={
          <button type="button" onClick={onArchive}>
            归档
          </button>
        }
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    fireEvent.click(screen.getByRole('button', { name: '归档' }))
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onArchive).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })

  test('从这一行弹出的菜单渲染在别处，点它也不打开这一行', () => {
    const onOpen = vi.fn()
    render(
      <ListRow
        title="排期确认"
        onOpen={onOpen}
        trailing={createPortal(<div>菜单里的空白</div>, document.body)}
      />
    )
    fireEvent.click(screen.getByText('菜单里的空白'))
    expect(onOpen).not.toHaveBeenCalled()
  })

  test('没有 onOpen 就是静态内容，不冒充按钮', () => {
    render(<ListRow title="排期确认" />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('排期确认')).toBeTruthy()
  })
})

describe('ListRow 读屏', () => {
  test('未读念在标题前面', async () => {
    await i18n.changeLanguage('zh-CN')
    render(<ListRow title="排期确认" unread onOpen={() => {}} />)
    expect(screen.getByRole('button', { name: '未读 排期确认' })).toBeTruthy()
  })

  test('打开着的一条标为当前', () => {
    render(<ListRow title="排期确认" selected onOpen={() => {}} />)
    expect(screen.getByRole('button').getAttribute('aria-current')).toBe('true')
  })

  test('多选时报是否选中；只有一个能聚焦的按钮，勾选框不重复念', () => {
    const { rerender } = render(<ListRow title="排期确认" checked={false} onOpen={() => {}} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('false')
    rerender(<ListRow title="排期确认" checked onOpen={() => {}} />)
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true')
    rerender(<ListRow title="排期确认" onOpen={() => {}} />)
    expect(screen.getByRole('button').hasAttribute('aria-pressed')).toBe(false)
  })
})

describe('ListRow 菜单', () => {
  test('右键给出光标位置，并拦下系统菜单', () => {
    const onMenu = vi.fn()
    render(<ListRow title="排期确认" onOpen={() => {}} onMenu={onMenu} />)
    const notPrevented = fireEvent.contextMenu(screen.getByText('排期确认'), {
      clientX: 40,
      clientY: 60
    })
    expect(notPrevented).toBe(false)
    expect(onMenu.mock.calls[0]![0]).toMatchObject({ clientX: 40, clientY: 60 })
  })

  test('菜单键和 ⇧F10 也能打开，单独的 F10 不行', () => {
    const onMenu = vi.fn()
    render(<ListRow title="排期确认" onOpen={() => {}} onMenu={onMenu} />)
    const button = screen.getByRole('button')
    fireEvent.keyDown(button, { key: 'F10' })
    expect(onMenu).not.toHaveBeenCalled()
    fireEvent.keyDown(button, { key: 'F10', shiftKey: true })
    fireEvent.keyDown(button, { key: 'ContextMenu' })
    expect(onMenu).toHaveBeenCalledTimes(2)
  })

  test('没有菜单时不拦系统菜单', () => {
    render(<ListRow title="排期确认" onOpen={() => {}} />)
    expect(fireEvent.contextMenu(screen.getByText('排期确认'))).toBe(true)
  })
})

describe('ListRow 接到列表里', () => {
  test('ref 和 buttonProps 落在能聚焦的按钮上，拖动属性落在整行上', () => {
    const ref = createRef<HTMLButtonElement>()
    const onKeyDown = vi.fn()
    const onDragStart = vi.fn()
    render(
      <ListRow
        ref={ref}
        data-testid="row"
        title="排期确认"
        onOpen={() => {}}
        draggable
        onDragStart={onDragStart}
        buttonProps={{ tabIndex: -1, 'aria-expanded': true, onKeyDown }}
      />
    )
    const button = screen.getByRole('button')
    expect(ref.current).toBe(button)
    expect(button.tabIndex).toBe(-1)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(button, { key: 'ArrowDown' })
    expect(onKeyDown).toHaveBeenCalledTimes(1)
    fireEvent.dragStart(screen.getByTestId('row'))
    expect(onDragStart).toHaveBeenCalledTimes(1)
  })
})
