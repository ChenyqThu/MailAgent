// 打开事项、看板跳转、标签改名时，清单的筛选和显示方式怎么变。

import { beforeEach, describe, expect, test, vi } from 'vitest'

import { DEFAULT_MATTER_LIST_QUERY } from '@shared/components/matters/matterListQuery'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'

vi.mock('@shared/components/matters/matterLastSelected', () => ({
  readLastSelectedMatterId: () => null,
  writeLastSelectedMatterId: () => {}
}))

const DISPLAY = { group: 'tag', sort: 'due', dir: 'reverse' } as const
const store = (): ReturnType<typeof useMatterWorkspace.getState> => useMatterWorkspace.getState()
const target = {
  public_id: 'MAT-0001',
  title: '合同',
  status: 'active' as const,
  tags: ['法务'],
  priority: 'p1' as const
}

beforeEach(() => {
  resetMatterWorkspace()
  store().setQuery({ ...DEFAULT_MATTER_LIST_QUERY, ...DISPLAY })
})

describe('revealMatter', () => {
  test('看得见：筛选和搜索词都不动，返回 null', () => {
    store().setSearch('合同')
    const before = store().query
    expect(store().revealMatter(target)).toBeNull()
    expect(store().query).toBe(before)
    expect(store().search).toBe('合同')
    expect(store().selectedId).toBe('MAT-0001')
  })

  test('被挡住：放宽并返回原来的；恢复后选中还在', () => {
    store().setQuery({ ...store().query, priorities: ['p0'] })
    const original = store().query
    const before = store().revealMatter(target)
    expect(store().query).toEqual({ ...DEFAULT_MATTER_LIST_QUERY, ...DISPLAY })
    store().restoreView(before!)
    expect(store().query).toEqual(original)
    expect(store().selectedId).toBe('MAT-0001')
  })
})

test('看板跳转：筛选按卡片的口径重置，分组、排序、方向保留', () => {
  store().setQuery({ ...store().query, scope: 'done', tags: ['法务'] })
  store().applyQuickFilter('due')
  expect(store().query).toEqual({ ...DEFAULT_MATTER_LIST_QUERY, ...DISPLAY, quick: ['due'] })
})

describe('replaceTagInView', () => {
  beforeEach(() => {
    store().setQuery({ ...store().query, tags: ['法务', '客户'] })
    store().toggleGroup('tag:法务')
  })

  test('改名：筛选和折叠的分组跟着换；改成已选中的名字时不重复', () => {
    store().replaceTagInView('法务', '合规')
    expect(store().query.tags).toEqual(['合规', '客户'])
    expect([...store().collapsedGroups]).toEqual(['tag:合规'])
    store().replaceTagInView('合规', '客户')
    expect(store().query.tags).toEqual(['客户'])
  })

  test('删除：从筛选里移除；没用到的标签不产生新状态', () => {
    store().replaceTagInView('法务', null)
    expect(store().query.tags).toEqual(['客户'])
    expect([...store().collapsedGroups]).toEqual([])
    const { query, collapsedGroups } = store()
    store().replaceTagInView('别的', null)
    expect(store().query).toBe(query)
    expect(store().collapsedGroups).toBe(collapsedGroups)
  })
})

test('openCreate：在清单旁新建带上搜索词、标签和唯一的优先级；别处新建不带', () => {
  store().setSearch(' 续签 ')
  store().setQuery({ ...store().query, tags: ['法务'], priorities: ['p0'] })
  store().openCreate({ withContext: true })
  expect(store().dialog).toBe('create')
  expect(store().createDefaults).toEqual({ title: '续签', tags: ['法务'], priority: 'p0' })

  store().setQuery({ ...store().query, priorities: ['p0', 'p1'] })
  store().openCreate({ withContext: true })
  expect(store().createDefaults?.priority).toBeUndefined()

  store().openCreate()
  expect(store().createDefaults).toBeNull()
})
