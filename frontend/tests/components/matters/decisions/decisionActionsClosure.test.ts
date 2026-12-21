// 确认关闭卡的出口（阶段 6 契约 3.5）：「关闭」发 close、「不用了」发 decline，items 取卡片的
// close.items；在请求体层钉住。部分被跳过仍算成功；E_INVALID_STATE 归为「已在别处处理」；
// 成功或冲突后刷新事项。「放一边」不发请求。

import { QueryClient, type QueryKey } from '@tanstack/react-query'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { MattersApi } from '@shared/api/types/matter'
import { createDecisionActions } from '@shared/components/matters/decisions/decisionActions'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionCardModel, DecisionItemDto } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'

import { closeDto, listData } from '../../../shared/decisions/fixtures'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@shared/api/http_client', () => ({ request, requestWithMeta: vi.fn() }))

await i18n.changeLanguage('zh-CN')

function card(dto: DecisionItemDto = closeDto): DecisionCardModel {
  return toDecisionCard(dto, i18n.t)
}

function apiError(code: string, httpStatus: number): Error {
  return Object.assign(new Error(`backend says ${code}`), { code, httpStatus })
}

function setup() {
  const client = new QueryClient()
  const mattersApi = Object.fromEntries(
    [
      'acceptUpdate',
      'rejectUpdate',
      'resolveAttention',
      'snoozeAttention',
      'dismissAttention',
      'answerItemDispatch'
    ].map((name) => [name, vi.fn()])
  )
  const actions = createDecisionActions({
    client,
    api: mattersApi as unknown as MattersApi,
    isDisposed: () => false
  })
  return { client, actions, mattersApi }
}

function seed(client: QueryClient, keys: readonly QueryKey[]): void {
  for (const key of keys) client.setQueryData(key, key[0] === 'decisions' ? listData([]) : {})
}

function invalidated(client: QueryClient, key: QueryKey): boolean {
  return client.getQueryState(key)?.isInvalidated === true
}

const SENT_ITEMS = [
  { item_id: 31, dispatch_id: 52 },
  { item_id: 34, dispatch_id: 55 },
  { item_id: 36, dispatch_id: 57 },
  { item_id: 39, dispatch_id: 58 }
]

beforeEach(() => {
  request.mockReset()
  request.mockResolvedValue({ closed: [31, 34, 36, 39], declined: [], skipped: [], version: 8 })
})

describe('请求体', () => {
  test('「全部关闭」：POST 到所属事项，decision=close，items 是卡上全部四条的两个编号', async () => {
    const { actions, mattersApi } = setup()
    expect(await actions.answer(card(), { optionId: 'close', verb: 'accept' })).toEqual({
      status: 'ok'
    })
    expect(request).toHaveBeenCalledTimes(1)
    const [, method, path, init] = request.mock.calls[0]
    expect([method, path]).toEqual(['POST', '/matters/MAT-0012/item-closures'])
    expect(init.body.decision).toBe('close')
    expect(init.body.items).toEqual(SENT_ITEMS)
    expect(init.body.mutation.source).toBe('desktop_ui')
    expect(init.headers['Idempotency-Key']).toBe(init.body.mutation.idempotency_key)
    for (const fn of Object.values(mattersApi)) expect(fn).not.toHaveBeenCalled()
  })

  test('「不用了」：decision=decline，items 同上', async () => {
    const { actions } = setup()
    request.mockResolvedValue({ closed: [], declined: [31, 34, 36, 39], skipped: [], version: 7 })
    await actions.answer(card(), { optionId: 'decline', verb: 'decline' })
    expect(request).toHaveBeenCalledTimes(1)
    const [, , path, init] = request.mock.calls[0]
    expect(path).toBe('/matters/MAT-0012/item-closures')
    expect(init.body.decision).toBe('decline')
    expect(init.body.items).toEqual(SENT_ITEMS)
  })

  test('只有一条：「关闭」只带这一条', async () => {
    const { actions } = setup()
    const one: DecisionItemDto = {
      ...closeDto,
      close: { items: closeDto.close!.items.slice(0, 1) }
    }
    await actions.answer(card(one), { optionId: 'close', verb: 'accept' })
    expect(request.mock.calls[0][3].body.items).toEqual([{ item_id: 31, dispatch_id: 52 }])
  })

  test('认不出的动作：failed，不发请求', async () => {
    const { actions } = setup()
    for (const choice of [
      { optionId: 'close' },
      { optionId: 'close', verb: 'resolve' as const },
      { optionId: 'close', verb: 'reject' as const }
    ]) {
      expect(await actions.answer(card(), choice)).toEqual({ status: 'failed' })
    }
    expect(request).not.toHaveBeenCalled()
  })

  test('「放一边」只在本地移走，不发请求', async () => {
    const { actions, mattersApi } = setup()
    expect(await actions.setAside!(card())).toEqual({ status: 'ok' })
    expect(request).not.toHaveBeenCalled()
    expect(mattersApi.snoozeAttention).not.toHaveBeenCalled()
  })
})

describe('结果和刷新', () => {
  const keys = [qk.decisions.list({}), qk.matters.list(), qk.matters.detail('MAT-0012')]

  test('部分被跳过仍算成功，并刷新决策队列和所属事项', async () => {
    const { client, actions } = setup()
    request.mockResolvedValue({
      closed: [31, 34],
      declined: [],
      skipped: [
        { item_id: 36, code: 'not_candidate' },
        { item_id: 39, code: 'conflict' }
      ],
      version: 9
    })
    seed(client, [...keys, qk.matters.detail('MAT-0099')])
    expect(await actions.answer(card(), { optionId: 'close', verb: 'accept' })).toEqual({
      status: 'ok'
    })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
    expect(invalidated(client, qk.matters.detail('MAT-0099'))).toBe(false)
  })

  test('E_INVALID_STATE（全部被跳过）归为「已在别处处理」，照样刷新事项', async () => {
    const { client, actions } = setup()
    request.mockRejectedValue(apiError('E_INVALID_STATE', 409))
    seed(client, keys)
    const result = await actions.answer(card(), { optionId: 'close', verb: 'accept' })
    expect(result.status).toBe('conflict')
    expect(result.status === 'ok' ? '' : result.message).not.toContain('backend says')
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
  })

  test.each([
    ['事项已不存在', 'E_MATTER_NOT_FOUND', 404, 'conflict'],
    ['请求不合法', 'E_INVALID_ARG', 400, 'failed'],
    ['网络', 'E_NETWORK', 0, 'failed'],
    ['服务端出错', 'E_INTERNAL', 500, 'failed']
  ])('「不用了」：%s（%s）→ %s', async (_label, code, httpStatus, status) => {
    const { actions } = setup()
    request.mockRejectedValue(apiError(code, httpStatus))
    const result = await actions.answer(card(), { optionId: 'decline', verb: 'decline' })
    expect(result.status).toBe(status)
    expect(request).toHaveBeenCalledTimes(1)
  })
})
