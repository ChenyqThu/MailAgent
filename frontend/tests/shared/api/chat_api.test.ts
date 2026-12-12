// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'

import { createChatRuntime } from '../../../src/shared/api/chat_api'

function envelope(data: unknown): Response {
  return new Response(JSON.stringify({ status: 'success', schema_version: 1, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createChatRuntime.importAgentPlugin', () => {
  test('posts zipBase64 through the authenticated JSON transport', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => envelope({
      plugin: { name: 'demo', source: 'upload' },
      skills: [],
      mcpServers: []
    }))
    vi.stubGlobal('fetch', fetchMock)

    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await api.importAgentPlugin('YWJj')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://mail.example/api/agent/skills/plugin/import')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ zipBase64: 'YWJj' })
    })
  })
})

describe('createChatRuntime.deleteSession', () => {
  // 删除对话走撤销窗口：关窗或刷新时才立即发出，不带 keepalive 会随页面一起被取消。
  test('DELETE /chat/sessions/{id} 带 keepalive', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => envelope(null))
    vi.stubGlobal('fetch', fetchMock)

    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await api.deleteSession(42)

    expect(fetchMock.mock.calls[0][0]).toBe('https://mail.example/api/chat/sessions/42')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'DELETE', keepalive: true })
  })
})

describe('设置页的列表读取失败', () => {
  // 吞成空数组的话，设置页会把「没读到」显示成「还没有」。
  test.each([
    ['listPolicyRules', (api: ReturnType<typeof createChatRuntime>) => api.listPolicyRules()],
    ['listProfileDocs', (api: ReturnType<typeof createChatRuntime>) => api.listProfileDocs()],
    ['listProfileHistory', (api: ReturnType<typeof createChatRuntime>) => api.listProfileHistory()]
  ])('%s 抛错，不返回空数组', async (_name, read) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await expect(read(api)).rejects.toMatchObject({ code: 'E_NETWORK' })
  })
})

describe('对话读取失败', () => {
  const reads: Array<[string, (api: ReturnType<typeof createChatRuntime>) => Promise<unknown>, unknown]> = [
    ['listGeneralSessions', (api) => api.listGeneralSessions(), []],
    ['getSession', (api) => api.getSession(7), null]
  ]

  // 当成「没有」的话，标签页会说对话已经不在了。
  test.each(reads)('%s 断网时抛错', async (_name, read) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await expect(read(api)).rejects.toMatchObject({ code: 'E_NETWORK' })
  })

  test.each(reads)('%s 遇到 404 按没有返回', async (_name, read, empty) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ status: 'error', error: { code: 'E_NOT_FOUND', message: 'gone' } }),
            { status: 404, headers: { 'content-type': 'application/json' } }
          )
      )
    )
    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await expect(read(api)).resolves.toEqual(empty)
  })
})

describe('技能列表读取失败', () => {
  const reads: Array<[string, (api: ReturnType<typeof createChatRuntime>) => Promise<unknown>]> = [
    ['listSkills', (api) => api.listSkills()],
    ['listSkillEntrypoints', (api) => api.listSkillEntrypoints()],
    ['listSkillSecretMeta', (api) => api.listSkillSecretMeta('pdf')]
  ]

  // 吞成空数组的话，界面会把「没读到」显示成「没有技能 / 没有密钥」。
  test.each(reads)('%s 断网时抛错', async (_name, read) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await expect(read(api)).rejects.toMatchObject({ code: 'E_NETWORK' })
  })

  // 功能没开（端点不存在）或技能已被删掉，按「没有」算。
  test.each(reads)('%s 遇到 404 返回空数组', async (_name, read) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ status: 'error', error: { code: 'E_NOT_FOUND', message: 'gone' } }),
            { status: 404, headers: { 'content-type': 'application/json' } }
          )
      )
    )
    const api = createChatRuntime({ baseUrl: 'https://mail.example/api' })
    await expect(read(api)).resolves.toEqual([])
  })
})
