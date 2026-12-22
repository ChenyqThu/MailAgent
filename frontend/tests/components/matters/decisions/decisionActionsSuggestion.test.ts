// 建议卡的出口（阶段 2 契约 10.2）：三个动作各调哪个接口、带什么参数；成功、冲突、失败后的刷新。

import { QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { MattersApi } from '@shared/api/types/matter'
import { createDecisionActions } from '@shared/components/matters/decisions/decisionActions'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionCardModel, DecisionItemDto } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'

import {
  listData,
  organizeDto,
  startMatterDto,
  startTaskDto
} from '../../../shared/decisions/fixtures'

const assistant = vi.hoisted(() => ({
  startSuggestion: vi.fn(),
  laterSuggestion: vi.fn(),
  declineSuggestion: vi.fn(),
  organizeSuggestion: vi.fn()
}))
vi.mock('@shared/api/assistant', () => assistant)

await i18n.changeLanguage('zh-CN')

function card(dto: DecisionItemDto): DecisionCardModel {
  return toDecisionCard(dto, i18n.t)
}

function apiError(code: string, httpStatus: number): Error {
  return Object.assign(new Error(`backend says ${code}`), { code, httpStatus })
}

function mutationData(startedMatter: string | null = null): unknown {
  return {
    suggestion: { started_matter_public_id: startedMatter },
    matter: null,
    item: null,
    dispatch: null,
    dispatch_error_code: null
  }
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

beforeEach(() => {
  useToastStore.setState({ items: [] })
  assistant.startSuggestion.mockResolvedValue(mutationData('MAT-0012'))
  assistant.laterSuggestion.mockResolvedValue(mutationData())
  assistant.declineSuggestion.mockResolvedValue(mutationData())
  assistant.organizeSuggestion.mockResolvedValue(mutationData('MAT-0077'))
})
afterEach(() => vi.clearAllMocks())

describe('分派', () => {
  test('「我来做」「交给助手」：开始，owner 由选项 id 决定', async () => {
    const { actions, mattersApi } = setup()
    expect(
      await actions.answer(card(startTaskDto), { optionId: 'start-me', verb: 'start' })
    ).toEqual({ status: 'ok' })
    await actions.answer(card(startTaskDto), { optionId: 'start-agent', verb: 'start' })
    expect(assistant.startSuggestion.mock.calls).toEqual([
      [21, 'me'],
      [21, 'agent']
    ])
    for (const fn of Object.values(mattersApi)) expect(fn).not.toHaveBeenCalled()
  })

  test('「不需要」：调不需要，不带别的参数', async () => {
    const { actions } = setup()
    await actions.answer(card(startTaskDto), { optionId: 'decline', verb: 'decline' })
    expect(assistant.declineSuggestion).toHaveBeenCalledExactlyOnceWith(21)
    expect(assistant.startSuggestion).not.toHaveBeenCalled()
  })

  test('「稍后」走 setAside：调稍后', async () => {
    const { actions, mattersApi } = setup()
    expect(await actions.setAside!(card(startTaskDto))).toEqual({ status: 'ok' })
    expect(assistant.laterSuggestion).toHaveBeenCalledExactlyOnceWith(21)
    expect(mattersApi.snoozeAttention).not.toHaveBeenCalled()
  })

  test('新事项的建议没有所属事项，三个动作照常发出', async () => {
    const { actions } = setup()
    await actions.answer(card(startMatterDto), { optionId: 'start-agent', verb: 'start' })
    await actions.answer(card(startMatterDto), { optionId: 'decline', verb: 'decline' })
    await actions.setAside!(card(startMatterDto))
    expect(assistant.startSuggestion).toHaveBeenCalledExactlyOnceWith(22, 'agent')
    expect(assistant.declineSuggestion).toHaveBeenCalledExactlyOnceWith(22)
    expect(assistant.laterSuggestion).toHaveBeenCalledExactlyOnceWith(22)
  })

  test('整理提议：归成一个事项、不需要、稍后各调各的，不调开始', async () => {
    const { actions } = setup()
    const organize = card(organizeDto)
    expect(await actions.answer(organize, { optionId: 'organize', verb: 'accept' })).toEqual({
      status: 'ok'
    })
    await actions.answer(organize, { optionId: 'decline', verb: 'decline' })
    await actions.setAside!(organize)
    expect(assistant.organizeSuggestion).toHaveBeenCalledExactlyOnceWith(23)
    expect(assistant.declineSuggestion).toHaveBeenCalledExactlyOnceWith(23)
    expect(assistant.laterSuggestion).toHaveBeenCalledExactlyOnceWith(23)
    expect(assistant.startSuggestion).not.toHaveBeenCalled()
  })

  test('整理提议有任务移不走：卡片回到牌堆，说明原因', async () => {
    const { actions } = setup()
    assistant.organizeSuggestion.mockRejectedValue(apiError('E_ITEM_MOVE_BLOCKED', 409))
    expect(
      await actions.answer(card(organizeDto), { optionId: 'organize', verb: 'accept' })
    ).toEqual({ status: 'failed', message: i18n.t('matters.errors.itemMoveBlocked') })
  })

  test('认不出的选项：failed，不发请求', async () => {
    const { actions } = setup()
    expect(await actions.answer(card(startTaskDto), { optionId: 'other', verb: 'start' })).toEqual({
      status: 'failed'
    })
    expect(await actions.answer(card(startTaskDto), { optionId: 'start-me' })).toEqual({
      status: 'failed'
    })
    expect(assistant.startSuggestion).not.toHaveBeenCalled()
  })
})

describe('刷新', () => {
  test('开始成功：决策队列、主动状态、所属事项', async () => {
    const { client, actions } = setup()
    const keys = [qk.decisions.list({}), qk.assistant.status(), qk.matters.detail('MAT-0012')]
    seed(client, [...keys, qk.matters.detail('MAT-0099')])
    await actions.answer(card(startTaskDto), { optionId: 'start-me', verb: 'start' })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
    expect(invalidated(client, qk.matters.detail('MAT-0099'))).toBe(false)
  })

  test('新事项的建议开始后刷新返回的新事项', async () => {
    const { client, actions } = setup()
    assistant.startSuggestion.mockResolvedValue(mutationData('MAT-0077'))
    seed(client, [qk.matters.detail('MAT-0077'), qk.assistant.status()])
    await actions.answer(card(startMatterDto), { optionId: 'start-me', verb: 'start' })
    await vi.waitFor(() => {
      expect(invalidated(client, qk.matters.detail('MAT-0077'))).toBe(true)
      expect(invalidated(client, qk.assistant.status())).toBe(true)
    })
  })

  test('整理收集箱后刷新收集箱和新事项', async () => {
    const { client, actions } = setup()
    const keys = [qk.matters.detail('MAT-0001'), qk.matters.detail('MAT-0077')]
    seed(client, keys)
    await actions.answer(card(organizeDto), { optionId: 'organize', verb: 'accept' })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
  })

  test.each([
    ['不需要', 'decline'],
    ['稍后', 'later']
  ] as const)('%s成功：决策队列和主动状态，不动事项', async (_label, which) => {
    const { client, actions } = setup()
    const keys = [qk.decisions.list({}), qk.assistant.status()]
    seed(client, [...keys, qk.matters.detail('MAT-0012')])
    if (which === 'decline') {
      await actions.answer(card(startTaskDto), { optionId: 'decline', verb: 'decline' })
    } else {
      await actions.setAside!(card(startTaskDto))
    }
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
    expect(invalidated(client, qk.matters.detail('MAT-0012'))).toBe(false)
  })
})

describe('失败归类', () => {
  test.each([
    ['已在别处开始或不需要', 'E_INVALID_STATE', 409, 'conflict'],
    ['建议已被清理', 'E_NOT_FOUND', 404, 'conflict'],
    ['网络', 'E_NETWORK', 0, 'failed'],
    ['服务端出错', 'E_INTERNAL', 500, 'failed']
  ])('开始：%s（%s）→ %s', async (_label, code, httpStatus, status) => {
    const { actions } = setup()
    assistant.startSuggestion.mockRejectedValue(apiError(code, httpStatus))
    const result = await actions.answer(card(startTaskDto), { optionId: 'start-me', verb: 'start' })
    expect(result.status).toBe(status)
    expect(result.status === 'ok' ? '' : result.message).not.toContain('backend says')
  })

  test('冲突后和成功一样刷新决策队列、主动状态和所属事项', async () => {
    const { client, actions } = setup()
    assistant.startSuggestion.mockRejectedValue(apiError('E_INVALID_STATE', 409))
    const keys = [qk.decisions.list({}), qk.assistant.status(), qk.matters.detail('MAT-0012')]
    seed(client, keys)
    await actions.answer(card(startTaskDto), { optionId: 'start-agent', verb: 'start' })
    await vi.waitFor(() => {
      for (const key of keys) expect(invalidated(client, key), JSON.stringify(key)).toBe(true)
    })
  })

  test('稍后 409 归冲突；网络失败归 failed 并让决策队列失效', async () => {
    const { client, actions } = setup()
    assistant.laterSuggestion.mockRejectedValueOnce(apiError('E_INVALID_STATE', 409))
    expect((await actions.setAside!(card(startTaskDto))).status).toBe('conflict')

    seed(client, [qk.decisions.list({})])
    assistant.laterSuggestion.mockRejectedValueOnce(apiError('E_NETWORK', 0))
    expect((await actions.setAside!(card(startTaskDto))).status).toBe('failed')
    expect(invalidated(client, qk.decisions.list({}))).toBe(true)
    expect(assistant.laterSuggestion).toHaveBeenCalledTimes(2)
  })
})
