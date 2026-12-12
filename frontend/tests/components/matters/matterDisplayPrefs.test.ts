// 分组、排序和方向跨重启记住；范围、筛选和搜索词不记。

import { beforeEach, expect, test, vi } from 'vitest'

const { saved, writes } = vi.hoisted(() => ({
  saved: { current: {} as Record<string, unknown> },
  writes: [] as unknown[]
}))

vi.mock('@shared/components/matters/matterDisplayPrefs', () => ({
  readMatterDisplayPrefs: () => saved.current,
  writeMatterDisplayPrefs: (prefs: unknown) => void writes.push(prefs)
}))

const { resetMatterWorkspace, useMatterWorkspace } =
  await import('@shared/components/matters/matterWorkspaceStore')

beforeEach(() => {
  saved.current = {}
  writes.length = 0
})

test('启动时沿用上次的分组、排序和方向，筛选仍是默认', () => {
  saved.current = { group: 'due', sort: 'due', dir: 'reverse' }
  resetMatterWorkspace()
  expect(useMatterWorkspace.getState().query).toMatchObject({
    group: 'due',
    sort: 'due',
    dir: 'reverse',
    scope: 'all',
    quick: [],
    priorities: []
  })
})

test('改分组、排序或方向时记下来；只改筛选不写', () => {
  resetMatterWorkspace()
  const { setQuery } = useMatterWorkspace.getState()
  setQuery({ ...useMatterWorkspace.getState().query, priorities: ['p0'], scope: 'open' })
  expect(writes).toEqual([])
  setQuery({ ...useMatterWorkspace.getState().query, group: 'priority' })
  expect(writes).toEqual([{ group: 'priority', sort: 'rank', dir: 'default' }])
})
