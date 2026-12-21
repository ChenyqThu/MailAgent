// 依赖三个接口的线上请求：方法、路径、请求体方向。
// 方向写反时界面一切照常、库里的依赖却是反的，所以在请求体层钉住。

import { beforeEach, describe, expect, test, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@shared/api/http_client', () => ({ request, requestWithMeta: vi.fn() }))

const { addItemDep, listItemDeps, removeItemDep } = await import('@shared/api/matters')

beforeEach(() => {
  request.mockReset()
  request.mockResolvedValue({ items: [{ dep_id: 1 }] })
})

describe('依赖接口', () => {
  test('添加：POST，后置是 item_id，前置是 depends_on_item_id，带 mutation 和版本', async () => {
    await addItemDep(
      'http://x',
      'MAT-0001',
      { itemId: 5, dependsOnItemId: 3 },
      { expectedVersion: 9 }
    )
    const [base, method, path, init] = request.mock.calls[0]
    expect([base, method, path]).toEqual(['http://x', 'POST', '/matters/MAT-0001/item-deps'])
    expect(init.body.item_id).toBe(5)
    expect(init.body.depends_on_item_id).toBe(3)
    expect(init.body.mutation.expected_version).toBe(9)
    expect(init.body.mutation.idempotency_key).toBeTruthy()
    expect(init.headers['Idempotency-Key']).toBe(init.body.mutation.idempotency_key)
  })

  test('解除：DELETE 到具体依赖，请求体带 mutation', async () => {
    await removeItemDep('http://x', 'MAT-0001', 12, { expectedVersion: 4 })
    const [, method, path, init] = request.mock.calls[0]
    expect([method, path]).toEqual(['DELETE', '/matters/MAT-0001/item-deps/12'])
    expect(init.body.mutation.expected_version).toBe(4)
  })

  test('列表：GET，返回取 items', async () => {
    const rows = await listItemDeps('http://x', 'MAT-0001')
    const [, method, path] = request.mock.calls[0]
    expect([method, path]).toEqual(['GET', '/matters/MAT-0001/item-deps'])
    expect(rows).toEqual([{ dep_id: 1 }])
  })
})
