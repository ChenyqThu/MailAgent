// @vitest-environment happy-dom
//
// 通讯录键盘：j/k 选中后列表要跟着滚；菜单、对话框里的按键不能同时驱动列表；`/` 聚焦搜索。

import { useImperativeHandle } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { ContactRowDto } from '@shared/api/types/contact'

const { scrollToRow } = vi.hoisted(() => ({ scrollToRow: vi.fn() }))

// happy-dom 量不到容器尺寸，真实的 List 一行都不渲染；这里只关心 listRef 上的 scrollToRow。
vi.mock('react-window', () => ({
  List: ({ listRef }: { listRef?: React.Ref<unknown> }) => {
    useImperativeHandle(listRef, () => ({ scrollToRow, element: null }), [])
    return null
  }
}))

import i18n from '@shared/i18n'
import { ContactListPane } from '@shared/components/contacts/ContactListPane'
import { useContactKeyboardNav } from '@shared/components/contacts/useContactKeyboardNav'
import type { ContactListRow } from '@shared/components/contacts/contactListModel'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { useComposeNewStore } from '@shared/state/compose-new'

function person(id: number): ContactRowDto {
  return {
    id,
    display_name: `联系人${id}`,
    formal_name: null,
    organization: null,
    department: null,
    role_title: null,
    function: null,
    seniority: null,
    gender: null,
    kind: 'person',
    hidden_at: null,
    is_self: false,
    mail_count: 10,
    sent_to_count: 2,
    first_seen_at: 1,
    last_seen_at: 2,
    email_count: 1,
    primary_email: `p${id}@corp.test`,
    manager_contact_id: null,
    manager_display_name: null,
    profile_summary: null,
    profile_min: 50,
    profile_eligible: false
  }
}

beforeEach(async () => {
  scrollToRow.mockClear()
  __resetShortcutBus()
  await i18n.changeLanguage('zh-CN')
})
afterEach(() => cleanup())

function NavProbe({
  onSelect,
  menuOpen = false,
  ids = [1, 2, 3],
  selectedId = 1
}: {
  onSelect(id: number): void
  menuOpen?: boolean
  ids?: number[]
  selectedId?: number
}): React.ReactElement {
  useContactKeyboardNav(ids, selectedId, onSelect)
  return (
    <div>
      {menuOpen ? (
        <div role="menu">
          <button type="button">菜单项</button>
        </div>
      ) : null}
      <div role="dialog">
        <button type="button">对话框按钮</button>
      </div>
      <button type="button">普通按钮</button>
    </div>
  )
}

describe('useContactKeyboardNav 让路', () => {
  test('基线：焦点在普通控件上，j 选中下一位', () => {
    const onSelect = vi.fn()
    render(<NavProbe onSelect={onSelect} />)
    fireEvent.keyDown(screen.getByText('普通按钮'), { key: 'j' })
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  test.each([['菜单项'], ['对话框按钮']])('焦点在「%s」里时不换人', (label) => {
    const onSelect = vi.fn()
    render(<NavProbe onSelect={onSelect} menuOpen />)
    fireEvent.keyDown(screen.getByText(label), { key: 'ArrowDown' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('菜单开着、写新邮件浮窗开着时，焦点在别处也不换人', () => {
    const onSelect = vi.fn()
    const { rerender } = render(<NavProbe onSelect={onSelect} menuOpen />)
    fireEvent.keyDown(document.body, { key: 'j' })
    rerender(<NavProbe onSelect={onSelect} />)
    useComposeNewStore.setState({ open: true })
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(onSelect).not.toHaveBeenCalled()

    useComposeNewStore.setState({ open: false })
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  test('选中的人刚从列表里消失 → 从他原来的位置接着走，不跳回第一位', () => {
    const onSelect = vi.fn()
    const { rerender } = render(<NavProbe onSelect={onSelect} ids={[1, 2, 3, 4]} selectedId={3} />)
    rerender(<NavProbe onSelect={onSelect} ids={[1, 2, 4]} selectedId={3} />)
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(onSelect).toHaveBeenLastCalledWith(4)
    fireEvent.keyDown(document.body, { key: 'k' })
    expect(onSelect).toHaveBeenLastCalledWith(2)
  })

  test('别处已经处理过的按键（defaultPrevented）不再驱动列表', () => {
    const onSelect = vi.fn()
    render(<NavProbe onSelect={onSelect} />)
    document.addEventListener('keydown', (e) => e.preventDefault(), { once: true, capture: true })
    fireEvent.keyDown(screen.getByText('普通按钮'), { key: 'j' })
    expect(onSelect).not.toHaveBeenCalled()
  })
})

function pane(
  selectedId: number | null,
  count = 60,
  onOpen = vi.fn(),
  { loading = false, onSearchChange = vi.fn() } = {}
): React.ReactElement {
  const rows: ContactListRow[] = Array.from({ length: count }, (_unused, i) => ({
    type: 'contact',
    key: `c:${i + 1}`,
    item: person(i + 1)
  }))
  const noop = vi.fn()
  return (
    <ContactListPane
      view="known"
      onViewChange={noop}
      onSearchChange={onSearchChange}
      sort="density"
      onSortChange={noop}
      groupBy="none"
      onGroupByChange={noop}
      density="compact"
      onDensityChange={noop}
      kindFilter={new Set(['person'])}
      onKindFilterToggle={noop}
      rows={rows}
      total={count}
      loading={loading}
      error={null}
      staleSince={null}
      onRetry={noop}
      onResetKinds={noop}
      onLoadMore={noop}
      hasMore={false}
      progress={undefined}
      selectedId={selectedId}
      onToggleGroup={noop}
      actions={{
        onOpen,
        onSetKind: noop,
        onToggleSelf: noop,
        onToggleHidden: noop,
        onCompose: noop,
        onComposeCc: noop,
        onMerge: noop
      }}
      agentEnabled={false}
      pendingCount={0}
      onOpenAgent={noop}
    />
  )
}

describe('ContactListPane', () => {
  test('选中项换了 → 滚到那一行（虚拟列表里视口外的行不在 DOM）', () => {
    const { rerender } = render(pane(null))
    expect(scrollToRow).not.toHaveBeenCalled()
    rerender(pane(40))
    expect(scrollToRow).toHaveBeenLastCalledWith({ index: 39, align: 'auto' })
    rerender(pane(41))
    expect(scrollToRow).toHaveBeenLastCalledWith({ index: 40, align: 'auto' })
  })

  test('同一个选中项在列表续拉 / 刷新（rows 变了）时不重复滚动，不把用户滚走的位置拽回来', () => {
    const { rerender } = render(pane(40, 60))
    expect(scrollToRow).toHaveBeenCalledTimes(1)
    rerender(pane(40, 80))
    expect(scrollToRow).toHaveBeenCalledTimes(1)
  })

  test('`/` 聚焦搜索框，且不把斜杠打进去', () => {
    render(pane(null))
    const input = screen.getByPlaceholderText(i18n.t('contacts.search.placeholder'))
    expect(document.activeElement).not.toBe(input)
    const notPrevented = fireEvent.keyDown(document.body, { key: '/' })
    expect(document.activeElement).toBe(input)
    expect(notPrevented).toBe(false)
  })

  test('焦点在对话框里时 `/` 不把焦点抢到后面的搜索框', () => {
    render(
      <>
        {pane(null)}
        <div role="dialog">
          <button type="button">对话框按钮</button>
        </div>
      </>
    )
    const inDialog = screen.getByText('对话框按钮')
    inDialog.focus()
    fireEvent.keyDown(inDialog, { key: '/' })
    expect(document.activeElement).toBe(inDialog)
  })

  test('搜索框里 Esc：有字先清空，再按一次离开输入框', () => {
    render(pane(null))
    const input = screen.getByPlaceholderText(
      i18n.t('contacts.search.placeholder')
    ) as HTMLInputElement
    input.focus()
    fireEvent.change(input, { target: { value: '张' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).not.toBe(input)
  })

  test.each([['ArrowDown'], ['Enter']])('搜索框里按 %s：离开输入框并选中第一条结果', (key) => {
    const onOpen = vi.fn()
    render(pane(null, 5, onOpen))
    const input = screen.getByPlaceholderText(i18n.t('contacts.search.placeholder'))
    input.focus()
    fireEvent.keyDown(input, { key })
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
    expect(document.activeElement).not.toBe(input)
  })

  test('刚输入、结果还没出来时按 Enter：不选上一次结果里的人，先把搜索发出去', () => {
    const onOpen = vi.fn()
    const onSearchChange = vi.fn()
    const { rerender } = render(pane(null, 5, onOpen, { onSearchChange }))
    const input = screen.getByPlaceholderText(i18n.t('contacts.search.placeholder'))
    input.focus()
    fireEvent.change(input, { target: { value: '张' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpen).not.toHaveBeenCalled()
    expect(onSearchChange).toHaveBeenCalledWith('张')
    expect(document.activeElement).toBe(input)
    // 新结果还在路上（列表显示的是占位的旧数据）。
    rerender(pane(null, 5, onOpen, { onSearchChange, loading: true }))
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(onOpen).not.toHaveBeenCalled()
    rerender(pane(null, 5, onOpen, { onSearchChange }))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
  })

  test('输入法选词时的 Enter / Esc 不离开搜索框', () => {
    const onOpen = vi.fn()
    render(pane(null, 5, onOpen))
    const input = screen.getByPlaceholderText(i18n.t('contacts.search.placeholder'))
    input.focus()
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(onOpen).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
  })
})
