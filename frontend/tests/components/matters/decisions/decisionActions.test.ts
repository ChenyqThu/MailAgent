// 决策牌堆的产品出口（阶段 1B 契约 2.2 到 2.5）：分派、版本号、失败归类、成功后的刷新。

import { QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { MattersApi } from '@shared/api/types/matter'
import {
  classifyAnswerError,
  createDecisionActions,
  withoutHandedOver
} from '@shared/components/matters/decisions/decisionActions'
import { globalAttentionKey, matterAttentionKey } from '@shared/components/matters/hooks'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionCardModel, DecisionItemDto } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'

import {
  answerDto,
  approveChatDto,
  approveRunDto,
  listData,
  reminderDto,
  reviewDto
} from '../../../shared/decisions/fixtures'

await i18n.changeLanguage('zh-CN')

function card(dto: DecisionItemDto): DecisionCardModel {
  return toDecisionCard(dto, i18n.t)
}

function apiError(code: string, httpStatus: number): Error {
  return Object.assign(new Error(`backend says ${code}`), {
    code,
    httpStatus,
    hint: 'english hint'
  })
}

type ApiMock = { [K in keyof MattersApi]: ReturnType<typeof vi.fn> }

function fakeApi(): ApiMock {
  const ok = (): Promise<unknown> => Promise.resolve({ matter: null })
  return {
    acceptUpdate: vi.fn(ok),
    rejectUpdate: vi.fn(ok),
    resolveAttention: vi.fn(ok),
    snoozeAttention: vi.fn(ok),
    dismissAttention: vi.fn(ok),
    answerItemDispatch: vi.fn(ok)
  } as unknown as ApiMock
}

function setup(opts: { disposed?: boolean } = {}) {
  const client = new QueryClient()
  const api = fakeApi()
  const actions = createDecisionActions({
    client,
    api: api as unknown as MattersApi,
    isDisposed: () => opts.disposed ?? false
  })
  return { client, api, actions }
}

function seed(client: QueryClient, keys: readonly QueryKey[]): void {
  for (const key of keys) client.setQueryData(key, key[0] === 'decisions' ? listData([]) : {})
}

function invalidated(client: QueryClient, key: QueryKey): boolean {
  return client.getQueryState(key)?.isInvalidated === true
}

function apiCalls(api: ApiMock): number {
  return Object.values(api).reduce((n, fn) => n + fn.mock.calls.length, 0)
}

beforeEach(() => useToastStore.setState({ items: [] }))
afterEach(() => vi.restoreAllMocks())

describe('分派（契约 2.2）', () => {
  test('提案接受：不带 selected_change_ids，带版本号', async () => {
    const { api, actions } = setup()
    const result = await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    expect(result).toEqual({ status: 'ok' })
    expect(api.acceptUpdate).toHaveBeenCalledExactlyOnceWith(
      'MAT-0012',
      41,
      {},
      {
        expectedVersion: 7
      }
    )
  })

  test('提案不采纳：理由为空串，带版本号', async () => {
    const { api, actions } = setup()
    await actions.answer(card(reviewDto), { optionId: 'reject', verb: 'reject' })
    expect(api.rejectUpdate).toHaveBeenCalledExactlyOnceWith('MAT-0012', 41, '', {
      expectedVersion: 7
    })
  })

  test('提醒处理完了、忽略：不带版本，忽略不带理由', async () => {
    const { api, actions } = setup()
    await actions.answer(card(reminderDto), { optionId: 'resolve', verb: 'resolve' })
    await actions.answer(card(reminderDto), { optionId: 'dismiss', verb: 'dismiss' })
    expect(api.resolveAttention).toHaveBeenCalledExactlyOnceWith('MAT-0031', 77)
    expect(api.dismissAttention).toHaveBeenCalledExactlyOnceWith('MAT-0031', 77)
  })

  test('提醒改期走 setAside：三天', async () => {
    const { api, actions } = setup()
    const result = await actions.setAside!(card(reminderDto))
    expect(result).toEqual({ status: 'ok' })
    expect(api.snoozeAttention).toHaveBeenCalledExactlyOnceWith('MAT-0031', 77, { preset: '3d' })
  })

  test('回答派发：选项发原文，自由输入发 note；不带版本', async () => {
    const { api, actions } = setup()
    await actions.answer(card(answerDto), { optionId: 'reply-1', verb: 'reply', pickIndex: 1 })
    await actions.answer(card(answerDto), { optionId: 'note', note: '两个都要' })
    expect(api.answerItemDispatch.mock.calls).toEqual([
      ['MAT-0044', 5, '按时段汇总'],
      ['MAT-0044', 5, '两个都要']
    ])
  })

  test('回答超过 4000 字：直接返回 failed，不发请求', async () => {
    const { api, actions } = setup()
    const result = await actions.answer(card(answerDto), {
      optionId: 'note',
      note: '字'.repeat(4001)
    })
    expect(result).toEqual({ status: 'failed', message: '回答超过 4000 字，没有发出' })
    expect(apiCalls(api)).toBe(0)
    // 正好 4000 个字（含一个占两个码元的字符）照常发出
    await actions.answer(card(answerDto), { optionId: 'note', note: '😀' + '字'.repeat(3999) })
    expect(api.answerItemDispatch).toHaveBeenCalledOnce()
  })

  test('批准类卡片：answer 和 setAside 都不发任何请求', async () => {
    const { api, actions } = setup()
    for (const dto of [approveRunDto, approveChatDto]) {
      expect(await actions.answer(card(dto), { optionId: 'open' })).toEqual({ status: 'failed' })
      expect(await actions.setAside!(card(dto))).toEqual({ status: 'ok' })
    }
    expect(apiCalls(api)).toBe(0)
  })

  test('批准类卡片带着事项和各种 id 也一样：不发任何请求', async () => {
    const { api, actions } = setup()
    const approve = card({
      ...approveChatDto,
      answer_via: {
        ...approveChatDto.answer_via,
        matter_public_id: 'MAT-0044',
        update_id: 41,
        signal_id: 77,
        dispatch_id: 5
      }
    })
    for (const verb of ['accept', 'reject', 'resolve', 'dismiss'] as const) {
      expect(await actions.answer(approve, { optionId: 'open', verb })).toEqual({
        status: 'failed'
      })
    }
    expect(await actions.answer(approve, { optionId: 'open', note: '好', pickIndex: 0 })).toEqual({
      status: 'failed'
    })
    expect(await actions.setAside!(approve)).toEqual({ status: 'ok' })
    expect(apiCalls(api)).toBe(0)
  })

  test('提案、派发的「放一边」：返回 ok，不发请求（Q6）', async () => {
    const { api, actions } = setup()
    expect(await actions.setAside!(card(reviewDto))).toEqual({ status: 'ok' })
    expect(await actions.setAside!(card(answerDto))).toEqual({ status: 'ok' })
    expect(apiCalls(api)).toBe(0)
  })
})

describe('expected_version（契约 2.3）', () => {
  test('缓存里的版本比卡片新时用缓存里的', async () => {
    const { client, api, actions } = setup()
    const newer: DecisionItemDto = {
      ...reviewDto,
      answer_via: { ...reviewDto.answer_via, expected_version: 9 }
    }
    client.setQueryData(qk.decisions.list({ matter: 'MAT-0012' }), listData([newer]))
    await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    expect(api.acceptUpdate.mock.calls[0]![3]).toEqual({ expectedVersion: 9 })
  })

  test('多份缓存时取最近更新的一份', async () => {
    const { client, api, actions } = setup()
    const at = (version: number): DecisionItemDto => ({
      ...reviewDto,
      answer_via: { ...reviewDto.answer_via, expected_version: version }
    })
    client.setQueryData(qk.decisions.list({}), listData([at(11)]), { updatedAt: 2000 })
    client.setQueryData(qk.decisions.list({ matter: 'MAT-0012' }), listData([at(10)]), {
      updatedAt: 1000
    })
    await actions.answer(card(reviewDto), { optionId: 'reject', verb: 'reject' })
    expect(api.rejectUpdate.mock.calls[0]![3]).toEqual({ expectedVersion: 11 })
  })

  test('缓存里没有这张卡：用卡片自带的', async () => {
    const { client, api, actions } = setup()
    client.setQueryData(qk.decisions.list({}), listData([reminderDto]))
    await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    expect(api.acceptUpdate.mock.calls[0]![3]).toEqual({ expectedVersion: 7 })
  })
})

describe('失败归类（契约 2.4）', () => {
  test.each([
    ['事项版本冲突', 'E_VERSION_CONFLICT', 409, 'failed'],
    ['提案已过期', 'E_UPDATE_STALE', 409, 'conflict'],
    ['提案已被处理', 'E_UPDATE_ALREADY_REVIEWED', 409, 'conflict'],
    ['提醒已关闭、派发不在等回答', 'E_INVALID_STATE', 409, 'conflict'],
    ['事项不存在', 'E_MATTER_NOT_FOUND', 404, 'conflict'],
    ['提案、派发不存在', 'E_CHILD_NOT_FOUND', 404, 'conflict'],
    ['提醒不存在', 'E_NOT_FOUND', 404, 'conflict'],
    ['参数不合法', 'E_INVALID_ARG', 400, 'failed'],
    ['幂等键冲突', 'E_IDEMPOTENCY_CONFLICT', 409, 'failed'],
    ['无权以这个身份作答', 'E_AUTH_FAILED', 403, 'failed'],
    ['网络', 'E_NETWORK', 0, 'failed'],
    ['服务端出错', 'E_INTERNAL', 500, 'failed']
  ])('%s（%s）→ %s', (_label, code, httpStatus, status) => {
    const result = classifyAnswerError(apiError(code, httpStatus))
    expect(result.status).toBe(status)
    // 给人看的文字按界面语言，不带后端的英文
    expect(result.message).toBeTruthy()
    expect(result.message).not.toContain('backend says')
    expect(result.message).not.toContain('english hint')
  })

  test('E_VERSION_CONFLICT：返回 failed 并让 qk.decisions 失效；只请求一次，不重试', async () => {
    const { client, api, actions } = setup()
    seed(client, [qk.decisions.list({})])
    api.acceptUpdate.mockRejectedValue(apiError('E_VERSION_CONFLICT', 409))
    const result = await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    expect(result.status).toBe('failed')
    expect(invalidated(client, qk.decisions.list({}))).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(api.acceptUpdate).toHaveBeenCalledOnce()
  })

  test.each([
    ['派发已回答', answerDto, 'answerItemDispatch', { optionId: 'reply-0', pickIndex: 0 }],
    ['提醒已关闭', reminderDto, 'resolveAttention', { optionId: 'resolve', verb: 'resolve' }]
  ] as const)('%s：E_INVALID_STATE 归 conflict', async (_label, dto, method, choice) => {
    const { api, actions } = setup()
    api[method].mockRejectedValue(apiError('E_INVALID_STATE', 409))
    const result = await actions.answer(card(dto), choice)
    expect(result.status).toBe('conflict')
  })
})

describe('成功后的刷新（契约 2.5）', () => {
  test('提案：qk.decisions 和 refreshMatter 的清单', async () => {
    const { client, actions } = setup()
    const keys = [
      qk.decisions.list({}),
      qk.matters.detail('MAT-0012'),
      qk.matters.list(),
      qk.matters.pendingUpdates(),
      qk.matters.itemDispatches(),
      qk.matters.runSteps('MAT-0012')
    ]
    seed(client, [...keys, qk.matters.detail('MAT-0099'), qk.matters.runSteps('MAT-0099')])
    await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
    expect(invalidated(client, qk.matters.detail('MAT-0099'))).toBe(false)
    expect(invalidated(client, qk.matters.runSteps('MAT-0099'))).toBe(false)
  })

  test('提醒：qk.decisions 和两份提醒缓存，不动事项详情', async () => {
    const { client, actions } = setup()
    const keys = [qk.decisions.list({}), globalAttentionKey(), matterAttentionKey('MAT-0031')]
    seed(client, [...keys, qk.matters.detail('MAT-0031')])
    await actions.answer(card(reminderDto), { optionId: 'dismiss', verb: 'dismiss' })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
    expect(invalidated(client, qk.matters.detail('MAT-0031'))).toBe(false)
  })

  test('提醒改期：同提醒', async () => {
    const { client, actions } = setup()
    const keys = [qk.decisions.list({}), globalAttentionKey(), matterAttentionKey('MAT-0031')]
    seed(client, keys)
    await actions.setAside!(card(reminderDto))
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
  })

  test('派发回答：qk.decisions 和 refreshMatter 的清单', async () => {
    const { client, actions } = setup()
    const keys = [qk.decisions.list({}), qk.matters.detail('MAT-0044'), qk.matters.itemDispatches()]
    seed(client, keys)
    await actions.answer(card(answerDto), { optionId: 'reply-0', pickIndex: 0 })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
  })
})

describe('冲突后的刷新：来源已在别处变了，一起刷新来源', () => {
  test('派发回答撞上 E_INVALID_STATE：refreshMatter 的清单，别的事项不动', async () => {
    const { client, api, actions } = setup()
    const keys = [
      qk.decisions.list({}),
      qk.matters.itemDispatches(),
      qk.matters.runSteps('MAT-0044'),
      qk.matters.detail('MAT-0044')
    ]
    seed(client, [...keys, qk.matters.detail('MAT-0099'), qk.matters.runSteps('MAT-0099')])
    api.answerItemDispatch.mockRejectedValue(apiError('E_INVALID_STATE', 409))
    const result = await actions.answer(card(answerDto), { optionId: 'reply-0', pickIndex: 0 })
    expect(result.status).toBe('conflict')
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
    expect(invalidated(client, qk.matters.detail('MAT-0099'))).toBe(false)
    expect(invalidated(client, qk.matters.runSteps('MAT-0099'))).toBe(false)
  })

  test('提醒处理撞上 E_INVALID_STATE：qk.decisions 和两份提醒缓存', async () => {
    const { client, api, actions } = setup()
    const keys = [qk.decisions.list({}), globalAttentionKey(), matterAttentionKey('MAT-0031')]
    seed(client, keys)
    api.resolveAttention.mockRejectedValue(apiError('E_INVALID_STATE', 409))
    const result = await actions.answer(card(reminderDto), { optionId: 'resolve', verb: 'resolve' })
    expect(result.status).toBe('conflict')
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
  })
})

describe('已交出、还没刷新的卡（契约 2.7）', () => {
  test('请求在途时被滤掉；成功并刷新后放行', async () => {
    const { api, actions } = setup()
    let finish!: () => void
    api.acceptUpdate.mockReturnValue(new Promise<void>((r) => (finish = r)))
    const review = card(reviewDto)
    const pending = actions.answer(review, { optionId: 'accept', verb: 'accept' })
    expect(withoutHandedOver([review, card(reminderDto)]).map((c) => c.id)).toEqual(['signal:77'])
    finish()
    await pending
    await vi.waitFor(() => expect(withoutHandedOver([review])).toHaveLength(1))
  })

  test('失败的卡立刻放行，好回到牌堆', async () => {
    const { api, actions } = setup()
    api.acceptUpdate.mockRejectedValue(apiError('E_NETWORK', 0))
    const review = card(reviewDto)
    await actions.answer(review, { optionId: 'accept', verb: 'accept' })
    expect(withoutHandedOver([review])).toHaveLength(1)
  })
})

describe('牌堆释放后的失败（契约 2.7）', () => {
  test('牌堆已释放：failed 和 conflict 都出全局提示，带标题和原因', async () => {
    const { api, actions } = setup({ disposed: true })
    api.acceptUpdate.mockRejectedValue(apiError('E_NETWORK', 0))
    await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    const items = useToastStore.getState().items
    expect(items).toHaveLength(1)
    expect(items[0]!.title).toMatch(/^「截止顺延到下周二，加上法务干系人」没有成功：/)

    api.resolveAttention.mockRejectedValue(apiError('E_INVALID_STATE', 409))
    await actions.answer(card(reminderDto), { optionId: 'resolve', verb: 'resolve' })
    const after = useToastStore.getState().items
    expect(after).toHaveLength(2)
    expect(after[1]!.variant).toBe('error')
    expect(after[1]!.title).toMatch(/^「下季度预算编制」已在别处处理或来源已变，卡片已撤下：.+/)
    expect(after[1]!.title).not.toContain('backend says')
  })

  test('牌堆还在：失败只交给牌堆，不出全局提示', async () => {
    const { api, actions } = setup()
    api.acceptUpdate.mockRejectedValue(apiError('E_NETWORK', 0))
    await actions.answer(card(reviewDto), { optionId: 'accept', verb: 'accept' })
    api.resolveAttention.mockRejectedValue(apiError('E_INVALID_STATE', 409))
    await actions.answer(card(reminderDto), { optionId: 'resolve', verb: 'resolve' })
    expect(useToastStore.getState().items).toHaveLength(0)
  })
})
