// 回信卡的出口：确认后才发请求、带不带改过的正文、撤回、窗口过后问结果、作废、四种不能发。
// 请求在 http_client 这一层打桩，什么都不会真的发出去。

import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { MattersApi } from '@shared/api/types/matter'
import {
  createDecisionActions,
  withoutHandedOver
} from '@shared/components/matters/decisions/decisionActions'
import { createDecisionDeckStore } from '@shared/decisions/store'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionCardModel } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'

import { closeDto, listData, sendDto } from '../../../shared/decisions/fixtures'

const { request, toastFailure } = vi.hoisted(() => ({ request: vi.fn(), toastFailure: vi.fn() }))
vi.mock('@shared/api/http_client', () => ({ request, requestWithMeta: vi.fn() }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))

await i18n.changeLanguage('zh-CN')

const CHOICE = { optionId: 'send' }

function card(): DecisionCardModel {
  return toDecisionCard(sendDto, i18n.t)
}

function draft(state: string, extra: object = {}): object {
  return { id: 6, state, error_code: null, error_message: null, ...extra }
}

function apiError(code: string, reason?: string): Error {
  return Object.assign(new Error(`backend says ${code}`), {
    code,
    ...(reason ? { data: { reason } } : {})
  })
}

/** 按接口动作给回答；没列出的动作一律报错 */
function serve(answers: Record<string, () => unknown>): void {
  request.mockImplementation(async (_base: string, _method: string, path: string) => {
    const verb = path.split('/').at(-1)!
    if (!answers[verb]) throw new Error(`unexpected request ${path}`)
    return answers[verb]()
  })
}

const verbs = (): string[] => request.mock.calls.map((c) => (c[2] as string).split('/').at(-1)!)

function setup(disposed = false) {
  const client = new QueryClient()
  client.setQueryData(qk.decisions.all(), listData([sendDto]))
  const actions = createDecisionActions({
    client,
    api: {} as MattersApi,
    isDisposed: () => disposed
  })
  return { client, actions, report: vi.fn() }
}

beforeEach(() => {
  vi.useFakeTimers()
  request.mockReset()
  toastFailure.mockReset()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('发送', () => {
  test('没改过的不带正文，返回撤销窗口；这时还不问结果', async () => {
    serve({ send: () => draft('sending', { undo_ms: 10_000 }) })
    const { actions, report } = setup()
    expect(await actions.confirmOutbound!(card(), CHOICE, report)).toEqual({
      status: 'ok',
      undoMs: 10_000
    })
    const [, method, path, init] = request.mock.calls[0]
    expect([method, path]).toEqual(['POST', '/assistant/item-drafts/6/send'])
    expect(Object.keys(init.body)).toEqual(['mutation'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(verbs()).toEqual(['send'])
    expect(report).not.toHaveBeenCalled()
  })

  test('当场改过的正文一起发出', async () => {
    serve({ send: () => draft('sending', { undo_ms: 10_000 }) })
    const { actions, report } = setup()
    await actions.confirmOutbound!(card(), { ...CHOICE, draftBodies: { '6': '周五到。' } }, report)
    expect(request.mock.calls[0][3].body.body).toBe('周五到。')
  })

  test('改成空的或过长：不发请求，说明原因', async () => {
    const { actions, report } = setup()
    for (const body of ['  ', '长'.repeat(8001)]) {
      expect(
        await actions.confirmOutbound!(card(), { ...CHOICE, draftBodies: { '6': body } }, report)
      ).toEqual({ status: 'failed', message: '正文是空的或超过 8000 字，没有发出' })
    }
    expect(request).not.toHaveBeenCalled()
  })

  test('窗口过后问到发出为止：排队中、请求失败都接着问，发出后只报一次', async () => {
    const settle = vi
      .fn()
      .mockReturnValueOnce(draft('sending'))
      .mockImplementationOnce(() => {
        throw new Error('offline')
      })
      .mockReturnValue(draft('sent'))
    serve({ send: () => draft('sending', { undo_ms: 10_000 }), settle })
    const { actions, client, report } = setup()
    await actions.confirmOutbound!(card(), CHOICE, report)
    client.setQueryData(qk.decisions.all(), listData([]))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(settle).toHaveBeenCalledTimes(3)
    expect(report.mock.calls).toEqual([[{ type: 'sent' }]])
    expect(client.getQueryState(qk.decisions.all())?.isInvalidated).toBe(true)
  })

  test('没发出：报失败和原因；已离开页面时改用全局提示', async () => {
    serve({
      send: () => draft('sending', { undo_ms: 10_000 }),
      settle: () => draft('ready', { error_code: 'E_UPSTREAM', error_message: 'SMTP 554' })
    })
    for (const disposed of [false, true]) {
      const { actions, report } = setup(disposed)
      await actions.confirmOutbound!(card(), CHOICE, report)
      await vi.advanceTimersByTimeAsync(20_000)
      const message = '邮件服务器或外部服务暂时没有响应，请稍后重试。'
      expect(report.mock.calls).toEqual([[{ type: 'failed', message }]])
      expect(toastFailure).toHaveBeenCalledTimes(disposed ? 1 : 0)
    }
  })

  test('不确定有没有发出：卡片不放回牌堆，提示先核对', async () => {
    serve({
      send: () => draft('sending', { undo_ms: 10_000 }),
      settle: () => draft('dropped', { error_code: 'E_SEND_RESULT_UNKNOWN' })
    })
    const { actions } = setup()
    const store = createDecisionDeckStore({ cards: [card()], actions, timing: { armSettleMs: 0 } })
    store.choose('send')
    store.confirm()
    await vi.advanceTimersByTimeAsync(20_000)
    const state = store.getState()
    expect(state.queue).toEqual([])
    expect(state.notice).toMatchObject({ code: 'conflict' })
    expect(state.notice?.params?.message).toContain('不确定有没有发出')
    store.dispose()
  })
})

describe('不能发', () => {
  test.each([
    ['closed', '任务已经结束，回信没有发出'],
    ['replied', '已经自己回过了，这份没有发出'],
    ['newer_message', '对方又来了新消息，这份没有发出'],
    ['sending', '已经在发送了'],
    ['sent', '已经发出了'],
    ['gone', '这份回信已经作废，没有发出']
  ])('409 %s：撤下卡片并说明', async (reason, message) => {
    serve({
      send: () => {
        throw apiError('E_INVALID_STATE', reason)
      }
    })
    const { actions, report } = setup()
    expect(await actions.confirmOutbound!(card(), CHOICE, report)).toEqual({
      status: 'conflict',
      message
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(verbs()).toEqual(['send'])
  })

  test('Teams 停用：卡片留着，说明原因', async () => {
    serve({
      send: () => {
        throw apiError('E_DISABLED')
      }
    })
    const { actions, report } = setup()
    expect(await actions.confirmOutbound!(card(), CHOICE, report)).toEqual({
      status: 'failed',
      message: 'Teams 没有启用或同步已暂停，没有发出'
    })
    expect(withoutHandedOver([card()])).toHaveLength(1)
  })
})

describe('撤回', () => {
  test('窗口里撤回：卡片回到最前，之后不再问结果', async () => {
    serve({ send: () => draft('sending', { undo_ms: 10_000 }), undo: () => draft('ready') })
    const { actions } = setup()
    const store = createDecisionDeckStore({ cards: [card()], actions, timing: { armSettleMs: 0 } })
    store.choose('send')
    store.confirm()
    await vi.advanceTimersByTimeAsync(3000)
    expect(store.getState().queue).toEqual([])
    store.undo()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(store.getState().queue.map((e) => e.card.id)).toEqual(['item_draft:6'])
    expect(verbs()).toEqual(['send', 'undo'])
    store.dispose()
  })

  test('撤回晚了：不放回卡片，接着等发出的结果', async () => {
    serve({
      send: () => draft('sending', { undo_ms: 10_000 }),
      undo: () => {
        throw apiError('E_INVALID_STATE', 'sending')
      },
      settle: () => draft('sent')
    })
    const { actions, report } = setup()
    await actions.confirmOutbound!(card(), CHOICE, report)
    expect((await actions.undoOutbound!(card(), undefined)).status).toBe('conflict')
    await vi.advanceTimersByTimeAsync(5000)
    expect(report.mock.calls).toEqual([[{ type: 'sent' }]])
  })

  test('其他卡片没有撤回和发送：不发请求', async () => {
    const { actions, report } = setup()
    const other = toDecisionCard(closeDto, i18n.t)
    expect(await actions.confirmOutbound!(other, CHOICE, report)).toEqual({ status: 'failed' })
    expect(await actions.undoOutbound!(other, undefined)).toEqual({ status: 'failed' })
    expect(actions.undo).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  })
})

describe('不用这份、放一边', () => {
  test('「不用这份」作废回信', async () => {
    serve({ drop: () => draft('dropped') })
    const { actions } = setup()
    expect(await actions.answer(card(), { optionId: 'drop', verb: 'decline' })).toEqual({
      status: 'ok'
    })
    expect(request.mock.calls[0][2]).toBe('/assistant/item-drafts/6/drop')
  })

  test('「放一边」不发请求；作答出口不会发送', async () => {
    const { actions } = setup()
    expect(await actions.setAside!(card())).toEqual({ status: 'ok' })
    expect(await actions.answer(card(), CHOICE)).toEqual({ status: 'failed' })
    expect(request).not.toHaveBeenCalled()
  })
})
