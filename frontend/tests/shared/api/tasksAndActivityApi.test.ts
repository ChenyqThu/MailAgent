// 任务页和今日页的两个只读请求：方法和路径。

import { beforeEach, expect, test, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@shared/api/http_client', () => ({ request, requestWithMeta: vi.fn() }))

const { listMatterTasks } = await import('@shared/api/matters')
const { getAssistantActivity } = await import('@shared/api/assistant')

beforeEach(() => {
  request.mockReset()
  request.mockResolvedValue({ marker: 1 })
})

test('任务页：GET /matters/tasks，原样返回', async () => {
  expect(await listMatterTasks('http://x')).toEqual({ marker: 1 })
  expect(request.mock.calls).toEqual([['http://x', 'GET', '/matters/tasks']])
})

test('已替你做的：GET /assistant/activity，原样返回', async () => {
  expect(await getAssistantActivity()).toEqual({ marker: 1 })
  expect(request.mock.calls[0].slice(1)).toEqual(['GET', '/assistant/activity'])
})
