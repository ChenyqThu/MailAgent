// @vitest-environment happy-dom
//
// 键位与提示的原语：useKeymapAction（按键和 ⌘K 一次登记）、matchesKeymap、selectPaletteGroups、
// HoverTip 的 shortcut / asChild、Popmenu 的 shortcutId / requires。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'

import { HoverTip } from '../../src/shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '../../src/shared/components/ui/Popmenu'
import { useRegisterPaletteCommands } from '../../src/shared/components/command/registerPaletteCommands'
import {
  liveShortcutScopes,
  matchesKeymap,
  useKeymapAction
} from '../../src/shared/hooks/useKeymapShortcut'
import { __resetShortcutBus } from '../../src/shared/hooks/useShortcut'
import i18n from '../../src/shared/i18n'
import { ariaKeyShortcuts, shortcutDisplay } from '../../src/shared/lib/formatShortcut'
import {
  selectPaletteGroups,
  useCommandContext,
  type PaletteCommandRegistration
} from '../../src/shared/state/command-context'

function keydown(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(evt)
  return evt
}

function paletteGroups(): PaletteCommandRegistration[] {
  return selectPaletteGroups(useCommandContext.getState().registrations)
}

beforeEach(() => {
  __resetShortcutBus()
  useCommandContext.setState({ registrations: [] })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  __resetShortcutBus()
})

describe('useKeymapAction', () => {
  // filterUnread = ⇧⌘O
  const pressFilterUnread = (): KeyboardEvent =>
    keydown({ key: 'o', metaKey: true, shiftKey: true })

  test('一次登记：按键能触发，⌘K 里有同一条命令并带键位', async () => {
    const run = vi.fn()
    renderHook(() => useKeymapAction('filterUnread', run))

    const evt = pressFilterUnread()
    expect(run).toHaveBeenCalledTimes(1)
    expect(evt.defaultPrevented).toBe(true)

    const groups = paletteGroups()
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({
      level: 'object',
      title: i18n.t('shortcutHelp.scope.inbox'),
      source: 'keymap'
    })
    const [command] = groups[0]!.commands
    expect(command).toMatchObject({
      label: i18n.t('palette.keymap.filterUnread'),
      shortcut: 'filterUnread'
    })
    await command!.run()
    expect(run).toHaveBeenCalledTimes(2)
    expect(liveShortcutScopes().has('inbox')).toBe(true)
  })

  test('总是执行最近一次渲染给的 run', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = renderHook(({ run }) => useKeymapAction('filterUnread', run), {
      initialProps: { run: first }
    })
    rerender({ run: second })
    pressFilterUnread()
    void paletteGroups()[0]!.commands[0]!.run()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(2)
  })

  test('enabled=false：按键不响应，⌘K 里也没有', () => {
    const run = vi.fn()
    const { rerender } = renderHook(
      ({ enabled }) => useKeymapAction('filterUnread', run, { enabled }),
      { initialProps: { enabled: true } }
    )
    rerender({ enabled: false })
    pressFilterUnread()
    expect(run).not.toHaveBeenCalled()
    expect(paletteGroups()).toEqual([])
    expect(liveShortcutScopes().has('inbox')).toBe(false)
  })

  test('卸载后两边都撤下', () => {
    const run = vi.fn()
    const { unmount } = renderHook(() => useKeymapAction('filterUnread', run))
    unmount()
    pressFilterUnread()
    expect(run).not.toHaveBeenCalled()
    expect(paletteGroups()).toEqual([])
  })

  test('页面手工登记了同一个键位的命令：⌘K 里只留手工那条', () => {
    renderHook(() => {
      useKeymapAction('filterUnread', () => {})
      useKeymapAction('filterFlagged', () => {})
      useRegisterPaletteCommands(
        'mail-list',
        [{ id: 'unread', label: '只看未读（12 封）', shortcut: 'filterUnread', run: () => {} }],
        { title: '邮件列表', level: 'page' }
      )
    })
    const groups = paletteGroups()
    expect(groups.map((g) => [g.title, g.commands.map((c) => c.label)])).toEqual([
      ['邮件列表', ['只看未读（12 封）']],
      [i18n.t('shortcutHelp.scope.inbox'), [i18n.t('palette.keymap.filterFlagged')]]
    ])
  })

  test('同一作用域的几条并成一组，按键位表的顺序；同一条登记两处只留一条', () => {
    renderHook(() => {
      useKeymapAction('filterHasAttach', () => {})
      useKeymapAction('filterUnread', () => {})
    })
    renderHook(() => useKeymapAction('filterUnread', () => {}))
    const groups = paletteGroups()
    expect(groups).toHaveLength(1)
    expect(groups[0]!.commands.map((c) => c.shortcut)).toEqual(['filterUnread', 'filterHasAttach'])
  })

  test('自定义命令名和组标题', () => {
    renderHook(() =>
      useKeymapAction('contactsBack', () => {}, {
        paletteLabel: '回到张三',
        paletteGroupTitle: '这个联系人'
      })
    )
    expect(paletteGroups()[0]).toMatchObject({ title: '这个联系人' })
    expect(paletteGroups()[0]!.commands[0]!.label).toBe('回到张三')
  })
})

describe('matchesKeymap', () => {
  const evt = (init: KeyboardEventInit): KeyboardEvent => new KeyboardEvent('keydown', init)

  test('只认键位表里这一条的键，备选键都算', () => {
    expect(matchesKeymap(evt({ key: 'Backspace', metaKey: true }), 'paletteRemoveRecent')).toBe(
      true
    )
    expect(matchesKeymap(evt({ key: 'Backspace' }), 'paletteRemoveRecent')).toBe(false)
    expect(matchesKeymap(evt({ key: 'Backspace', metaKey: true }), 'sessionsDelete')).toBe(true)
    expect(matchesKeymap(evt({ key: 'Backspace' }), 'sessionsDelete')).toBe(true)
    expect(matchesKeymap(evt({ key: 'Delete' }), 'sessionsDelete')).toBe(true)
    expect(matchesKeymap(evt({ key: 'u' }), 'toggleRead')).toBe(true)
    expect(matchesKeymap(evt({ key: 'u', metaKey: true }), 'toggleRead')).toBe(false)
  })

  test('输入法选词中的按键不算', () => {
    expect(matchesKeymap(evt({ key: 'u', isComposing: true }), 'toggleRead')).toBe(false)
  })

  test('没接线的条目恒为 false', () => {
    expect(shortcutDisplay('viewerRotate')).toBeUndefined()
    expect(matchesKeymap(evt({ key: 'r' }), 'viewerRotate')).toBe(false)
  })

  test('接受 React 的合成事件', () => {
    const seen: boolean[] = []
    render(
      <input
        aria-label="field"
        onKeyDown={(e) => seen.push(matchesKeymap(e, 'paletteRemoveRecent'))}
      />
    )
    fireEvent.keyDown(screen.getByLabelText('field'), { key: 'Backspace', metaKey: true })
    fireEvent.keyDown(screen.getByLabelText('field'), { key: 'Backspace' })
    expect(seen).toEqual([true, false])
  })
})

describe('HoverTip', () => {
  test('只传 shortcut：提示里只有键位', () => {
    render(
      <HoverTip shortcut="composeNew">
        <button type="button">写邮件</button>
      </HoverTip>
    )
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseEnter(screen.getByText('写邮件').parentElement!)
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe(shortcutDisplay('composeNew'))
    expect(tip.querySelector('kbd')).not.toBeNull()
  })

  test('只传 shortcut 而这条键位没接线：不出提示', () => {
    render(
      <HoverTip shortcut="viewerRotate">
        <button type="button">旋转</button>
      </HoverTip>
    )
    fireEvent.mouseEnter(screen.getByText('旋转').parentElement!)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  test('说明和键位一起给：说明在前，键位在 kbd 里', () => {
    render(
      <HoverTip text="归档" shortcut="archiveEmail">
        <button type="button" aria-label="归档" />
      </HoverTip>
    )
    fireEvent.mouseEnter(screen.getByLabelText('归档').parentElement!)
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe(`归档${shortcutDisplay('archiveEmail')}`)
    expect(tip.querySelector('kbd')?.textContent).toBe(shortcutDisplay('archiveEmail'))
  })

  test('asChild：不加包裹元素，事件并到子元素上，子元素自己的 handler 照常', () => {
    const onMouseEnter = vi.fn()
    const { container } = render(
      <HoverTip asChild text="删除这一行">
        <button type="button" className="w-full" aria-label="删除" onMouseEnter={onMouseEnter} />
      </HoverTip>
    )
    const button = screen.getByLabelText('删除')
    expect(container.firstElementChild).toBe(button)
    expect(container.childElementCount).toBe(1)

    fireEvent.mouseEnter(button)
    expect(onMouseEnter).toHaveBeenCalledTimes(1)
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe('删除这一行')
    // 提示 portal 到 body，不在按钮的容器里。
    expect(container.contains(tip)).toBe(false)
    expect(button.getAttribute('aria-describedby')).toBe(tip.id)

    fireEvent.mouseLeave(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(button.hasAttribute('aria-describedby')).toBe(false)
  })

  test('asChild：说明和按钮的名字一样时不挂 aria-describedby；键位写进 aria-keyshortcuts', () => {
    render(
      <HoverTip asChild text="归档" shortcut="archiveEmail">
        <button type="button" aria-label="归档" />
      </HoverTip>
    )
    const button = screen.getByLabelText('归档')
    expect(button.getAttribute('aria-keyshortcuts')).toBe(
      ariaKeyShortcuts(shortcutDisplay('archiveEmail')!)
    )
    fireEvent.mouseEnter(button)
    expect(screen.getByRole('tooltip')).not.toBeNull()
    expect(button.hasAttribute('aria-describedby')).toBe(false)
  })

  test('asChild：aria-disabled 的按钮拿到键盘焦点时显示原因', () => {
    render(
      <HoverTip asChild text="只能在桌面应用里操作">
        <button type="button" aria-disabled="true">
          在访达中显示
        </button>
      </HoverTip>
    )
    const button = screen.getByText('在访达中显示')
    fireEvent.focus(button)
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe('只能在桌面应用里操作')
    expect(button.getAttribute('aria-describedby')).toBe(tip.id)
    fireEvent.blur(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('Popmenu 的 shortcutId 和 requires', () => {
  function renderItems(items: PopmenuItem[]): void {
    render(<Popmenu open onClose={() => {}} items={items} ariaLabel="menu" />)
  }

  test('shortcutId：文字和 aria-keyshortcuts 都从键位表取', () => {
    renderItems([
      {
        kind: 'action',
        id: 'read',
        label: '标为已读',
        shortcutId: 'toggleRead',
        onSelect: () => {}
      }
    ])
    const item = screen.getByRole('menuitem', { name: '标为已读' })
    expect(item.querySelector('kbd')?.textContent).toBe(shortcutDisplay('toggleRead'))
    expect(item.getAttribute('aria-keyshortcuts')).toBe('U')
  })

  test('shortcutId 指向没接线的键位：不显示', () => {
    renderItems([
      {
        kind: 'action',
        id: 'rotate',
        label: '旋转',
        shortcutId: 'viewerRotate',
        onSelect: () => {}
      }
    ])
    const item = screen.getByRole('menuitem', { name: '旋转' })
    expect(item.querySelector('kbd')).toBeNull()
    expect(item.hasAttribute('aria-keyshortcuts')).toBe(false)
  })

  test('requires：有这个能力时照常', () => {
    const onSelect = vi.fn()
    renderItems([
      { kind: 'action', id: 'popout', label: '独立窗口', requires: 'secondWindow', onSelect }
    ])
    const item = screen.getByRole('menuitem', { name: '独立窗口' })
    expect(item.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(item)
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  test('requires：缺这个能力时禁用，并在这一行说明原因', () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    try {
      const onSelect = vi.fn()
      renderItems([
        {
          kind: 'action',
          id: 'popout',
          label: '独立窗口',
          description: '把对话拆出去',
          requires: 'secondWindow',
          onSelect
        }
      ])
      const item = screen.getByRole('menuitem', { name: /独立窗口/ })
      expect(item.getAttribute('aria-disabled')).toBe('true')
      expect(item.textContent).toContain(i18n.t('caps.secondWindow.reason'))
      expect(item.textContent).not.toContain('把对话拆出去')
      fireEvent.click(item)
      expect(onSelect).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
