// fetchPendingApproval 区分三种结果：确实没有（404 → null）、网关不可用或网络错误（抛错）、
// 返回格式错误（抛错）。只有 404 能被界面说成「已失效」，其余要让查询进入 error 态给出重试。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mockBaseUrl = vi.fn<() => string | null>()
vi.mock('@shared/assistant/runtime/flags', () => ({
  resolveAiGatewayBaseUrl: () => mockBaseUrl()
}))

import { fetchPendingApproval } from '@shared/assistant/approvalRecordClient'

const fetchMock = vi.fn()

beforeEach(() => {
  mockBaseUrl.mockReturnValue('http://gw')
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('fetchPendingApproval', () => {
  test('命中返回审批信息', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { pending: true, approvalId: 'a1', toolName: 'send_email' })
    )
    await expect(fetchPendingApproval(7)).resolves.toMatchObject({
      approvalId: 'a1',
      toolName: 'send_email'
    })
  })

  test('404 = 确实没有，返回 null', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { pending: false }))
    await expect(fetchPendingApproval(7)).resolves.toBeNull()
  })

  test('网关返回 5xx 时抛错，不当成没有', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: 'E_UPSTREAM' }))
    await expect(fetchPendingApproval(7)).rejects.toThrow('E_UPSTREAM')
  })

  test('网络错误时抛错', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(fetchPendingApproval(7)).rejects.toThrow('Failed to fetch')
  })

  test('网关地址取不到时抛错', async () => {
    mockBaseUrl.mockReturnValue(null)
    await expect(fetchPendingApproval(7)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('返回格式错误时抛错', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { pending: true }))
    await expect(fetchPendingApproval(7)).rejects.toThrow()
    fetchMock.mockResolvedValue(new Response('not json', { status: 200 }))
    await expect(fetchPendingApproval(7)).rejects.toThrow()
  })
})
