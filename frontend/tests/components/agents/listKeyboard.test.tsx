// @vitest-environment happy-dom
//
// 对话和群聊列表的键盘操作：移动的是焦点，不会打开任何东西；单键动作只认拿着焦点的那一行。

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../../../src/shared/components/agents/AgentAvatar', () => ({
  AgentAvatar: () => <span />
}))

import i18n from '@shared/i18n'
import type { ChatSessionListItem } from '@shared/api/types'
import { AgentThreadList } from '../../../src/shared/components/agents/AgentThreadList'
import { GroupList } from '../../../src/shared/components/agents/groups/GroupList'
import { useCommandContext } from '../../../src/shared/state/command-context'
import { shortcutDisplay } from '@shared/lib/formatShortcut'

await i18n.changeLanguage('zh-CN')

const NOW = Date.now()
function chat(id: number, over: Partial<ChatSessionListItem> = {}): ChatSessionListItem {
  return {
    id,
    anchor_type: 'general',
    title: `对话${id}`,
    archived: false,
    pinned_at: null,
    created_at: NOW - id,
    updated_at: NOW - id,
    origin: 'interactive',
    ...over
  } as ChatSessionListItem
}

const spies = {
  onSelect: vi.fn(),
  onDelete: vi.fn(),
  onArchive: vi.fn(),
  onRestore: vi.fn(),
  onPin: vi.fn(),
  onRename: vi.fn()
}

function Chats({
  navHidden,
  initial = [chat(1), chat(2), chat(3)]
}: {
  navHidden?: boolean
  initial?: ChatSessionListItem[]
}): React.ReactElement {
  const [items, setItems] = useState(initial)
  return (
    <>
      <textarea aria-label="外面的输入框" />
      <button type="button">外面的按钮</button>
      <AgentThreadList
        items={items}
        status="ready"
        onRetry={vi.fn()}
        activeSessionId={2}
        onNew={vi.fn()}
        onStar={vi.fn()}
        {...spies}
        onDelete={(id) => {
          spies.onDelete(id)
          setItems((prev) => prev.filter((s) => s.id !== id))
        }}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        navHidden={navHidden}
      />
    </>
  )
}

const press = (key: string, init: KeyboardEventInit = {}): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init })
}
const focusedRow = (): string | null =>
  document.activeElement?.getAttribute('data-list-row') ?? null

beforeEach(() => vi.clearAllMocks())
afterEach(() => {
  cleanup()
  useCommandContext.setState({ registrations: [] })
})

describe('对话列表', () => {
  test('方向键和 J/K 从打开着的那一条开始移动焦点，Home/End 到首尾，不打开对话', () => {
    render(<Chats />)
    press('ArrowDown')
    expect(focusedRow()).toBe('3')
    press('k')
    press('k')
    expect(focusedRow()).toBe('1')
    press('End')
    expect(focusedRow()).toBe('3')
    press('Home')
    expect(focusedRow()).toBe('1')
    expect(spies.onSelect).not.toHaveBeenCalled()
  })

  test('整张列表只占一个 Tab 位，跟着焦点走', () => {
    const { container } = render(<Chats />)
    const stops = (): string[] =>
      [...container.querySelectorAll('[data-list-row][tabindex="0"]')].map(
        (el) => el.getAttribute('data-list-row') ?? ''
      )
    expect(stops()).toEqual(['2'])
    press('ArrowDown')
    expect(stops()).toEqual(['3'])
  })

  test('删除拿着焦点的那一条，焦点落到相邻的一条；按住不放不会连着删', async () => {
    render(<Chats />)
    press('k')
    expect(focusedRow()).toBe('1')
    press('Backspace')
    expect(spies.onDelete).toHaveBeenCalledWith(1)
    await waitFor(() => expect(focusedRow()).toBe('2'))
    press('Backspace', { repeat: true })
    expect(spies.onDelete).toHaveBeenCalledTimes(1)
  })

  test('F2 改名，改完焦点回到这一行；E 归档；P 置顶', async () => {
    render(<Chats />)
    press('j')
    press('F2')
    const input = screen.getByLabelText('重命名')
    fireEvent.change(input, { target: { value: '新名字' } })
    press('Enter')
    expect(spies.onRename).toHaveBeenCalledWith(3, '新名字')
    await waitFor(() => expect(focusedRow()).toBe('3'))
    press('e')
    expect(spies.onArchive).toHaveBeenCalledWith(3)
    press('p')
    expect(spies.onPin).toHaveBeenCalledWith(3, true)
  })

  test('输入法组词时的回车和 Esc 不结束改名', () => {
    render(<Chats />)
    press('j')
    press('F2')
    const input = screen.getByLabelText('重命名')
    fireEvent.change(input, { target: { value: 'xin ming zi' } })
    press('Enter', { isComposing: true, keyCode: 229 })
    press('Escape', { isComposing: true, keyCode: 229 })
    expect(document.activeElement).toBe(input)
    expect(spies.onRename).not.toHaveBeenCalled()
    press('Enter')
    expect(spies.onRename).toHaveBeenCalledWith(3, 'xin ming zi')
  })

  test('点别处结束改名：焦点不回到这一行，接着按 E 不会归档它', () => {
    render(<Chats />)
    press('j')
    press('F2')
    const input = screen.getByLabelText('重命名')
    fireEvent.change(input, { target: { value: '新名字' } })
    act(() => input.blur())
    expect(spies.onRename).toHaveBeenCalledWith(3, '新名字')
    expect(focusedRow()).toBeNull()
    press('e')
    expect(spies.onArchive).not.toHaveBeenCalled()
  })

  test('归档里的：E 恢复，P 不响应', () => {
    render(<Chats initial={[chat(1, { archived: true }), chat(2)]} />)
    fireEvent.click(screen.getByText('归档'))
    press('End')
    ;(document.querySelector('[data-list-row="1"]') as HTMLElement).focus()
    press('p')
    expect(spies.onPin).not.toHaveBeenCalled()
    press('e')
    expect(spies.onRestore).toHaveBeenCalledWith(1)
  })

  test('焦点在输入框、别处的按钮、弹窗里，或这一列收起时都不响应', () => {
    const { rerender } = render(<Chats />)
    screen.getByLabelText('外面的输入框').focus()
    press('j')
    expect(focusedRow()).toBeNull()
    screen.getByText('外面的按钮').focus()
    press('ArrowDown')
    expect(focusedRow()).toBeNull()
    ;(document.activeElement as HTMLElement).blur()
    press('Backspace')
    expect(spies.onDelete).not.toHaveBeenCalled()

    const dialog = document.createElement('div')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    press('j')
    expect(focusedRow()).toBeNull()
    dialog.remove()

    rerender(<Chats navHidden />)
    press('j')
    expect(focusedRow()).toBeNull()
  })
})

describe('对话列表的「…」菜单', () => {
  test('改名、置顶、归档、删除旁边都有键位', () => {
    render(<Chats />)
    fireEvent.click(
      screen.getAllByRole('button', { name: i18n.t('agentView.more') })[0] as HTMLElement
    )
    for (const [key, id] of [
      ['agentView.rename', 'sessionsRename'],
      ['agentView.pin', 'sessionsPin'],
      ['agentView.archive', 'sessionsArchive'],
      ['agentView.delete', 'sessionsDelete']
    ] as const) {
      const item = screen.getByRole('button', { name: i18n.t(key) })
      expect(item.querySelector('kbd')?.textContent).toBe(shortcutDisplay(id))
    }
  })
})

describe('群聊列表', () => {
  const onDelete = vi.fn()
  const show = (): void =>
    void render(
      <GroupList
        items={[1, 2].map((id) => ({
          id,
          title: `群${id}`,
          members_json: '["a1"]',
          updated_at: NOW
        }))}
        status="ready"
        onRetry={vi.fn()}
        memberMeta={new Map()}
        activeId={1}
        liveBySession={new Map()}
        sendingGroupIds={[]}
        canCreate
        unreadOf={() => false}
        narrow={false}
        navHidden={false}
        onSelect={spies.onSelect}
        onNew={vi.fn()}
        onRename={spies.onRename}
        onDelete={onDelete}
      />
    )

  test('移动焦点后按删除键直接删除（能撤销，不再弹确认框）', () => {
    show()
    press('ArrowDown')
    expect(focusedRow()).toBe('2')
    press('Delete')
    expect(onDelete).toHaveBeenCalledWith(2)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  test('改名：按 Enter 结束时焦点回到这一行，点别处结束时不回', () => {
    show()
    const rename = (): HTMLElement => {
      ;(document.querySelector('[data-list-row="2"]') as HTMLElement).focus()
      press('F2')
      return screen.getByLabelText(i18n.t('groupChat.rename'))
    }
    rename()
    press('Enter')
    expect(focusedRow()).toBe('2')
    const input = rename()
    act(() => input.blur())
    expect(focusedRow()).toBeNull()
  })

  test('输入法组词时的回车和 Esc 不结束改名', () => {
    show()
    ;(document.querySelector('[data-list-row="2"]') as HTMLElement).focus()
    press('F2')
    const input = screen.getByLabelText(i18n.t('groupChat.rename'))
    fireEvent.change(input, { target: { value: 'xin ming zi' } })
    press('Enter', { isComposing: true, keyCode: 229 })
    press('Escape', { isComposing: true, keyCode: 229 })
    expect(document.activeElement).toBe(input)
    expect(spies.onRename).not.toHaveBeenCalled()
    press('Enter')
    expect(spies.onRename).toHaveBeenCalledWith(2, 'xin ming zi')
  })

  test('删掉的群先收起再离开，不让下面的行直接跳上来', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    const props = {
      status: 'ready' as const,
      onRetry: vi.fn(),
      memberMeta: new Map(),
      activeId: 1,
      liveBySession: new Map(),
      sendingGroupIds: [],
      canCreate: true,
      unreadOf: () => false,
      narrow: false,
      navHidden: false,
      onSelect: vi.fn(),
      onNew: vi.fn(),
      onRename: vi.fn(),
      onDelete: vi.fn()
    }
    const row = (id: number) => ({ id, title: `群${id}`, members_json: '["a1"]', updated_at: NOW })
    const { rerender } = render(<GroupList items={[1, 2, 3].map(row)} {...props} />)
    rerender(<GroupList items={[1, 3].map(row)} {...props} />)
    const leaving = document.querySelector('[data-list-row="2"]')
    expect(leaving).not.toBeNull()
    expect(leaving?.closest('[inert]')).not.toBeNull()
    // 离开的行留在原来的位置（第 1、3 行之间）。
    const order = [...document.querySelectorAll('[data-list-row]')].map((el) =>
      el.getAttribute('data-list-row')
    )
    expect(order).toEqual(['1', '2', '3'])
    vi.unstubAllGlobals()
  })

  test('「…」菜单里列出改名和删除的键位', () => {
    show()
    fireEvent.click(
      screen.getAllByRole('button', { name: i18n.t('agentView.more') })[0] as HTMLElement
    )
    const rename = screen.getByRole('button', { name: i18n.t('groupChat.rename') })
    const del = screen.getByRole('button', { name: i18n.t('groupChat.delete') })
    expect(rename.querySelector('kbd')?.textContent).toBe(shortcutDisplay('groupsRename'))
    expect(del.querySelector('kbd')?.textContent).toBe(shortcutDisplay('groupsDelete'))
  })

  test('打开着的群在 ⌘K 里可以改名和删除', () => {
    show()
    const registration = useCommandContext
      .getState()
      .registrations.find((r) => r.title === '这个群聊 · 群1')!
    expect(registration.commands.map((c) => c.label)).toEqual([
      i18n.t('groupChat.rename'),
      i18n.t('groupChat.delete')
    ])
    act(() => void registration.commands[0].run())
    expect(document.activeElement).toBe(screen.getByLabelText(i18n.t('groupChat.rename')))
  })
})
