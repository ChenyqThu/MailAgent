// 任务页和今日页用的请求：方法、路径和请求体。

import { beforeEach, expect, test, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@shared/api/http_client', () => ({ request, requestWithMeta: vi.fn() }))

const { listMatterTasks, undoAutoAcceptedUpdate } = await import('@shared/api/matters')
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

test('撤销助手写进任务的结果：不给版本也能发，请求头和请求体用同一个幂等键', async () => {
  expect(await undoAutoAcceptedUpdate('http://x', 'MAT-0001', 7)).toEqual({ marker: 1 })
  const [base, method, path, { body, headers }] = request.mock.calls[0]
  expect([base, method, path]).toEqual(['http://x', 'POST', '/matters/MAT-0001/updates/7/undo'])
  expect(body).toEqual({
    mutation: {
      source: 'desktop_ui',
      idempotency_key: expect.any(String),
      expected_version: null,
      reason: null
    }
  })
  expect(headers).toEqual({ 'Idempotency-Key': body.mutation.idempotency_key })
})
