import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

describe('tests run offline (tests/setup.ts)', () => {
  test.each([
    'http://127.0.0.1:8200/api/notifications/7/read',
    'http://localhost:8300/health',
    'https://example.com/',
    '/api/chat/config'
  ])('an unstubbed request to %s fails without leaving the process', async (url) => {
    await expect(fetch(url)).rejects.toThrow(/tests run offline/)
  })

  test('a per-test stub still wins, and unstubbing restores the block', async () => {
    vi.stubGlobal('fetch', async () => new Response('ok'))
    expect(await (await fetch('http://127.0.0.1:8200/x')).text()).toBe('ok')
    vi.unstubAllGlobals()
    await expect(fetch('http://127.0.0.1:8200/x')).rejects.toThrow(/tests run offline/)
  })

  test('a throwaway local server stays reachable from node tests', async () => {
    const server = createServer((_req, res) => res.end('up'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('up')
    await new Promise((resolve) => server.close(resolve))
  })
})
