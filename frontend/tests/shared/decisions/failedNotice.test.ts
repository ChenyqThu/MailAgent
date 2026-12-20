// @vitest-environment happy-dom
//
// 逐封发送中途失败：已经发出过的收不回，顶部通知要写清发了几封、几封没发；
// 一封都没发出就失败时卡片回到牌堆，通知仍是中性的。

import type { TFunction } from 'i18next'
import { beforeAll, describe, expect, test } from 'vitest'

import { noticeText, type TextCtx } from '../../../src/shared/decisions/deckText'
import i18n from '../../../src/shared/i18n'

import { TIMING, batchCard, flush, ids, makeActions, makeDeck, type Report } from './deckHarness'

let zh: TextCtx

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  zh = { t: i18n.getFixedT('zh-CN') as TFunction, locale: 'zh-CN' }
})

async function startSending(): Promise<{
  deck: ReturnType<typeof makeDeck>['deck']
  report: Report
}> {
  const actions = makeActions()
  let report: Report = () => undefined
  actions.confirmOutbound.mockImplementationOnce(async (_c, _ch, r) => {
    report = r
    return { status: 'ok', undoMs: 5000 }
  })
  const { deck, clock } = makeDeck([batchCard('b')], actions)
  deck.primary()
  clock.advance(TIMING.armSettleMs)
  deck.primary()
  await flush()
  return { deck, report: (p) => report(p) }
}

describe('部分发出后失败的通知', () => {
  test('已发一封再失败：参数带已发和未发的封数，整句写清', async () => {
    const { deck, report } = await startSending()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    report({ type: 'failed' })
    const notice = deck.getState().notice!
    expect(notice.code).toBe('failed')
    expect(notice.params).toMatchObject({ sentCount: 1, unsentCount: 2 })
    expect(noticeText(zh, notice)).toBe('「卡片 b」发送中断：已发 1 封，2 封没有发出')
    expect(ids(deck)).toEqual([])
  })

  test('带出口给的原因时照格式追加', async () => {
    const { deck, report } = await startSending()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    report({ type: 'failed', message: 'SMTP 拒收' })
    expect(noticeText(zh, deck.getState().notice!)).toBe(
      '「卡片 b」发送中断：已发 1 封，2 封没有发出：SMTP 拒收'
    )
  })

  test('一封都没发出就失败：卡片回到牌堆，通知不带封数，文案是中性的', async () => {
    const { deck, report } = await startSending()
    report({ type: 'failed' })
    const notice = deck.getState().notice!
    expect(notice.code).toBe('failed')
    expect(notice.params).not.toHaveProperty('sentCount')
    expect(noticeText(zh, notice)).toBe('「卡片 b」没有成功')
    expect(ids(deck)).toEqual(['b'])
  })
})
