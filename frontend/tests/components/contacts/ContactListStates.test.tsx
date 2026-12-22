// @vitest-environment happy-dom
//
// 列表为空的几种原因不能混为一谈：没读出来 / 按类型筛空 / 还在扫描 / 真的没有。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import {
  ContactListPane,
  type ContactListPaneProps
} from '@shared/components/contacts/ContactListPane'

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
})
afterEach(cleanup)

function renderPane(over: Partial<ContactListPaneProps> = {}): ContactListPaneProps {
  const props: ContactListPaneProps = {
    view: 'known',
    onViewChange: vi.fn(),
    onSearchChange: vi.fn(),
    sort: 'density',
    onSortChange: vi.fn(),
    groupBy: 'none',
    onGroupByChange: vi.fn(),
    density: 'compact',
    onDensityChange: vi.fn(),
    kindFilter: new Set(['person', 'robot', 'list', 'hidden']),
    onKindFilterToggle: vi.fn(),
    rows: [],
    total: 0,
    loading: false,
    error: null,
    staleSince: 1,
    onRetry: vi.fn(),
    onResetKinds: vi.fn(),
    onLoadMore: vi.fn(),
    hasMore: false,
    progress: undefined,
    selectedId: null,
    onToggleGroup: vi.fn(),
    actions: {
      onOpen: vi.fn(),
      onSetKind: vi.fn(),
      onToggleSelf: vi.fn(),
      onToggleHidden: vi.fn(),
      onCompose: vi.fn(),
      onComposeCc: vi.fn(),
      onMerge: vi.fn()
    },
    agentEnabled: false,
    pendingCount: 0,
    onOpenAgent: vi.fn(),
    ...over
  }
  render(<ContactListPane {...props} />)
  return props
}

const BUILDING = '正在从邮件往来建立通讯录…'

describe('通讯录列表 · 没有行时', () => {
  test('读取失败：说没加载出来并给重试，不说「正在建立」', () => {
    const props = renderPane({ error: new Error('x'), staleSince: null })
    expect(screen.getByText('通讯录没加载出来')).toBeTruthy()
    expect(screen.queryByText(BUILDING)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
  })

  test('「全部」里选中的类型没有人：说清楚并能恢复全部类型', () => {
    const props = renderPane({ view: 'all', kindFilter: new Set(['hidden']) })
    expect(screen.getByText('选中的类型里没有联系人')).toBeTruthy()
    expect(screen.queryByText(BUILDING)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '显示全部类型' }))
    expect(props.onResetKinds).toHaveBeenCalledTimes(1)
  })

  test('后面还有没加载的页时先接着拉，不急着说「没有」；失败就停手', () => {
    const props = renderPane({ view: 'all', kindFilter: new Set(['hidden']), hasMore: true })
    expect(props.onLoadMore).toHaveBeenCalled()
    expect(screen.queryByText('选中的类型里没有联系人')).toBeNull()
    cleanup()

    const failed = renderPane({
      view: 'all',
      kindFilter: new Set(['hidden']),
      hasMore: true,
      error: new Error('x')
    })
    expect(failed.onLoadMore).not.toHaveBeenCalled()
    // 后面的页没读到，还不能断定「没有」。
    expect(screen.queryByText('选中的类型里没有联系人')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(failed.onRetry).toHaveBeenCalledTimes(1)
  })

  test('只有还在扫描历史邮件时才说「正在建立」', () => {
    renderPane({ progress: { scanned: 1, total: 9, drained: false } })
    expect(screen.getByText(BUILDING)).toBeTruthy()
    cleanup()

    renderPane({ progress: { scanned: 9, total: 9, drained: true } })
    expect(screen.getByText('还没有联系人')).toBeTruthy()
    cleanup()

    renderPane({ progress: undefined })
    expect(screen.getByText('还没有联系人')).toBeTruthy()
  })
})

describe('通讯录列表 · 搜索无结果按视图给下一步', () => {
  function search(q: string): void {
    fireEvent.change(screen.getByRole('textbox', { name: /搜索/ }), { target: { value: q } })
  }

  test('在「来往」里搜不到：给「在全部里搜」，点了切到全部', () => {
    const props = renderPane({ view: 'known' })
    search('robot')
    expect(screen.getByText(i18n.t('contacts.empty.searchHint'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '在全部里搜' }))
    expect(props.onViewChange).toHaveBeenCalledWith('all')
  })

  test('已经在「全部」里：不再让人去「全部」找', () => {
    renderPane({ view: 'all' })
    search('robot')
    expect(screen.getByText('试试只搜邮箱前缀。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '在全部里搜' })).toBeNull()
  })
})

describe('通讯录列表 · 工具按钮的提示', () => {
  test('密度按钮报当前状态，悬停写点了会怎样', () => {
    renderPane({ density: 'compact' })
    const density = screen.getByRole('button', { name: '宽松密度' })
    expect(density.getAttribute('aria-pressed')).toBe('false')
    expect(density.getAttribute('title')).toBeNull()
    fireEvent.mouseEnter(density)
    expect(screen.getByRole('tooltip').textContent).toBe('切换为宽松（显示画像摘要）')
  })

  test('分组、排序按钮用统一提示，写出当前值', () => {
    renderPane({ groupBy: 'company', sort: 'recent' })
    const group = screen.getByRole('button', { name: '分组' })
    expect(group.getAttribute('title')).toBeNull()
    fireEvent.mouseEnter(group)
    expect(screen.getByRole('tooltip').textContent).toBe('分组：按公司')
    fireEvent.mouseLeave(group)
    fireEvent.mouseEnter(screen.getByRole('button', { name: '排序' }))
    expect(screen.getByRole('tooltip').textContent).toBe('排序：最近往来')
  })
})
