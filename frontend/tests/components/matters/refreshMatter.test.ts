// refreshMatter 的失效清单：用户点击路径上也要刷新决策队列和这件事项的步骤快照。
// 两者都不在 `['matters','detail',id]` 前缀下；没有 SSE 时，漏掉它们就要等轮询或换页。

import { QueryClient, type QueryKey } from '@tanstack/react-query'
import { describe, expect, test } from 'vitest'

import { refreshMatter } from '@shared/components/matters/matterMutation'
import { qk } from '@shared/lib/queryKeys'

function seeded(keys: readonly QueryKey[]): QueryClient {
  const client = new QueryClient()
  for (const key of keys) client.setQueryData(key, {})
  return client
}

function invalidated(client: QueryClient, key: QueryKey): boolean {
  return client.getQueryState(key)?.isInvalidated === true
}

describe('refreshMatter', () => {
  test('决策队列的查询（任意参数）被标成过期', async () => {
    const lists = [qk.decisions.list({}), qk.decisions.list({ matter: 'MAT-0001' })]
    const client = seeded(lists)
    await refreshMatter(client, 'MAT-0001')
    for (const key of lists) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
  })

  test('没给事项编号时也刷新决策队列', async () => {
    const client = seeded([qk.decisions.list({})])
    await refreshMatter(client, null)
    expect(invalidated(client, qk.decisions.list({}))).toBe(true)
  })

  test('这件事项的步骤快照被标成过期，别的事项的不受影响', async () => {
    const client = seeded([qk.matters.runSteps('MAT-0001'), qk.matters.runSteps('MAT-0002')])
    await refreshMatter(client, 'MAT-0001')
    expect(invalidated(client, qk.matters.runSteps('MAT-0001'))).toBe(true)
    expect(invalidated(client, qk.matters.runSteps('MAT-0002'))).toBe(false)
  })

  test('这件事项的前置依赖查询被标成过期，别的事项的不受影响', async () => {
    const client = seeded([qk.matters.itemDeps('MAT-0001'), qk.matters.itemDeps('MAT-0002')])
    await refreshMatter(client, 'MAT-0001')
    expect(invalidated(client, qk.matters.itemDeps('MAT-0001'))).toBe(true)
    expect(invalidated(client, qk.matters.itemDeps('MAT-0002'))).toBe(false)
  })
})
