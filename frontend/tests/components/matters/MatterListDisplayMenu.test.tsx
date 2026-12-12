// @vitest-environment happy-dom
//
// 筛选菜单：分组、排序、方向收在「显示方式」里，方向的说法跟着排序走。

import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { MatterList } from '@shared/components/matters/MatterList'
import { DEFAULT_MATTER_LIST_QUERY } from '@shared/components/matters/matterListQuery'
import type { MatterListQuery } from '@shared/components/matters/matterListQuery'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

const BASE_PROPS = {
  matters: [],
  now: 0,
  selectedId: null,
  scopeTotal: 0,
  attention: new Map(),
  updates: new Map(),
  tags: [],
  search: '',
  onSearchChange: vi.fn(),
  onSelect: vi.fn()
}

function renderList(props: Partial<React.ComponentProps<typeof MatterList>> = {}) {
  const onQueryChange = vi.fn()
  render(
    <MatterList
      {...BASE_PROPS}
      query={DEFAULT_MATTER_LIST_QUERY}
      onQueryChange={onQueryChange}
      {...props}
    />
  )
  return { onQueryChange }
}

test('默认一层只有筛选；展开「显示方式」才有分组、排序和方向', async () => {
  const { onQueryChange } = renderList({
    query: { ...DEFAULT_MATTER_LIST_QUERY, sort: 'due', dir: 'reverse' }
  })
  fireEvent.click(screen.getByRole('button', { name: /^筛选/ }))
  expect(screen.queryByText('最早到期在前')).toBeNull()
  fireEvent.click(screen.getByText('显示方式 · 分组 状态 · 排序 到期时间 · 最晚到期在前'))
  fireEvent.click(await screen.findByText('最早到期在前'))
  expect(onQueryChange).toHaveBeenCalledWith(
    expect.objectContaining({ sort: 'due', dir: 'default' })
  )
})

test('点摘要打开同一个菜单，关掉后焦点还给摘要', async () => {
  renderList({ query: { ...DEFAULT_MATTER_LIST_QUERY, sort: 'due' } })
  const summary = screen.getByRole('button', { name: '分组 状态 · 排序 到期时间' })
  fireEvent.click(summary)
  expect(screen.getAllByRole('menu')).toHaveLength(1)
  fireEvent.click(summary)
  expect(summary.getAttribute('aria-expanded')).toBe('false')
})

test('从摘要打开菜单后改回默认，摘要消失：关掉菜单焦点落到「筛选」按钮', async () => {
  function Host(): React.ReactElement {
    const [query, setQuery] = useState<MatterListQuery>({
      ...DEFAULT_MATTER_LIST_QUERY,
      sort: 'due'
    })
    return <MatterList {...BASE_PROPS} query={query} onQueryChange={setQuery} />
  }
  render(<Host />)
  fireEvent.click(screen.getByRole('button', { name: '分组 状态 · 排序 到期时间' }))
  fireEvent.click(screen.getByText(/^显示方式/))
  fireEvent.click(await screen.findByText(/（默认）$/))
  expect(screen.queryByRole('button', { name: /^分组 状态/ })).toBeNull()

  fireEvent.keyDown(screen.getAllByRole('menu')[0], { key: 'Escape' })
  fireEvent.keyDown(screen.queryAllByRole('menu')[0] ?? document.body, { key: 'Escape' })
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^筛选/ }))
  )
})

test('有筛选又在搜索、什么都没有：清除筛选和用搜索词新建都给', () => {
  const onCreate = vi.fn()
  const { onQueryChange } = renderList({
    onCreate,
    search: ' 合同 ',
    query: { ...DEFAULT_MATTER_LIST_QUERY, priorities: ['p0'] }
  })
  fireEvent.click(screen.getByRole('button', { name: '以「合同」新建事项' }))
  expect(onCreate).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
  expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ priorities: [] }))
})

test.each([
  ['all', '在「全部」里搜索…', '换个关键词，或去「已归档」「废纸篓」里找找。'],
  ['open', '在「进行中」里搜索…', '换个关键词，或切到「全部」再搜一次。']
] as const)('范围名加引号，不和「中」连读；已在「全部」时不再让人切到「全部」（%s）', (scope, placeholder, hint) => {
  renderList({ search: '合同', query: { ...DEFAULT_MATTER_LIST_QUERY, scope } })
  expect(screen.getByPlaceholderText(placeholder)).toBeTruthy()
  expect(screen.getByText(hint)).toBeTruthy()
})

test('范围里没有事项：范围名加引号', () => {
  renderList({ query: { ...DEFAULT_MATTER_LIST_QUERY, scope: 'open' } })
  expect(screen.getByText('「进行中」里没有事项')).toBeTruthy()
})
