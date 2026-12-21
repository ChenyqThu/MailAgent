// 常设规则五个界面接口的线上请求：方法、路径、请求体和查询参数。
// 判定接口只给 Gateway 用，这个客户端里不该有它。

import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

import { beforeEach, describe, expect, test, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@shared/api/http_client', () => ({ request, requestWithMeta: vi.fn() }))
vi.mock('@shared/lib/apiBaseUrl', () => ({ resolveApiBaseUrl: () => 'http://x' }))

const {
  createStandingRule,
  listStandingRuleHits,
  listStandingRules,
  previewStandingRule,
  revokeStandingRule
} = await import('@shared/api/standingRules')

beforeEach(() => {
  request.mockReset()
  request.mockResolvedValue({ ok: true })
})

describe('常设规则接口', () => {
  test('列表：GET /standing-rules', async () => {
    await listStandingRules()
    expect(request.mock.calls[0].slice(0, 3)).toEqual(['http://x', 'GET', '/standing-rules'])
  })

  test('新建：POST，请求体原样蛇形，没有名字或说明字段', async () => {
    const body = {
      action_class: 'email.send.internal' as const,
      level: 'deny' as const,
      scope_kind: 'global' as const,
      recipients: ['ann@corp.example.test'],
      created_via: 'approval_card' as const,
      created_ref: 'toolu_01'
    }
    await createStandingRule(body)
    const [, method, path, init] = request.mock.calls[0]
    expect([method, path]).toEqual(['POST', '/standing-rules'])
    expect(init.body).toEqual(body)
  })

  test('预览：POST /standing-rules/preview', async () => {
    await previewStandingRule({ tool_name: 'teams_prepare_send', session_id: 3 })
    const [, method, path, init] = request.mock.calls[0]
    expect([method, path]).toEqual(['POST', '/standing-rules/preview'])
    expect(init.body).toEqual({ tool_name: 'teams_prepare_send', session_id: 3 })
  })

  test('撤销：POST 到具体规则', async () => {
    await revokeStandingRule(12)
    const [, method, path] = request.mock.calls[0]
    expect([method, path]).toEqual(['POST', '/standing-rules/12/revoke'])
  })

  test('命中记录：GET，过滤和翻页放在查询参数里', async () => {
    await listStandingRuleHits({ rule_id: 4, before: 99, limit: 20 })
    const [, method, path, init] = request.mock.calls[0]
    expect([method, path]).toEqual(['GET', '/standing-rules/hits'])
    expect(init.query).toEqual({ rule_id: 4, before: 99, limit: 20 })
  })

  test('客户端里没有判定接口', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(resolve(here, '../../../src/shared/api/standingRules.ts'), 'utf8')
    expect(source.includes("'/standing-rules/evaluate'")).toBe(false)
  })
})
