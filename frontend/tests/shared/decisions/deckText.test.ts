// @vitest-environment happy-dom
//
// 牌堆通知和草稿描述的文案：zh-CN 逐字沿用原型（mockups/matters-motion/scenes/deck/store.ts、model.ts），
// en-US 跟着同一组参数走；通知里的字符串一律是纯文本。

import type { TFunction } from 'i18next'
import { beforeAll, describe, expect, test } from 'vitest'

import {
  agoText,
  deckHeadline,
  describeDrafts,
  noticeText,
  recipientLine,
  type TextCtx
} from '../../../src/shared/decisions/deckText'
import {
  NOTICE_LIST_SEPARATOR,
  draftParams,
  stopParams
} from '../../../src/shared/decisions/notices'
import type { DecisionDraft, DeckNotice } from '../../../src/shared/decisions/types'
import i18n from '../../../src/shared/i18n'

let zh: TextCtx
let en: TextCtx

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  zh = { t: i18n.getFixedT('zh-CN') as TFunction, locale: 'zh-CN' }
  en = { t: i18n.getFixedT('en-US') as TFunction, locale: 'en-US' }
})

const mail = (to: string[], extra: Partial<DecisionDraft> = {}): DecisionDraft => ({
  id: `d-${to.join('')}`,
  channel: 'email',
  to,
  body: '正文',
  ...extra
})

const note = (
  code: DeckNotice['code'],
  params?: DeckNotice['params'],
  tone: DeckNotice['tone'] = 'info'
): DeckNotice => ({ id: 1, code, tone, params })

const one = [mail(['林若溪'])]
const three = [mail(['方语桐']), mail(['乔子默']), mail(['叶知秋'])]

describe('草稿描述', () => {
  test('一封邮件、一封 Teams、几封、没有草稿', () => {
    expect(describeDrafts(zh, draftParams(one))).toBe('发给林若溪的邮件')
    expect(
      describeDrafts(
        zh,
        draftParams([mail(['苏蔓'], { channel: 'teams', conversation: '季度方案评审' })])
      )
    ).toBe('在 Teams「季度方案评审」给苏蔓的回复')
    expect(describeDrafts(zh, draftParams([mail(['苏蔓'], { channel: 'teams' })]))).toBe(
      '在 Teams「私聊」给苏蔓的回复'
    )
    expect(describeDrafts(zh, draftParams(three))).toBe('3 封邮件（方语桐、乔子默、叶知秋）')
    expect(describeDrafts(zh, draftParams([...one, mail(['苏蔓'], { channel: 'teams' })]))).toBe(
      '2 封消息（林若溪、苏蔓）'
    )
    expect(describeDrafts(zh, draftParams([]))).toBe('这条消息')
  })

  test('待确认那一行：几封、Teams、带抄送的邮件', () => {
    expect(recipientLine(zh, three)).toBe('逐封发给 方语桐、乔子默、叶知秋 · 邮件 · 3 封')
    expect(recipientLine(zh, [mail(['苏蔓'], { channel: 'teams', conversation: '周会' })])).toBe(
      '发到 Teams「周会」 · 回复 苏蔓'
    )
    expect(recipientLine(zh, [mail(['林若溪'], { cc: ['沈嘉禾'] })])).toBe(
      '发给 林若溪 · 抄送 沈嘉禾 · 邮件'
    )
  })

  test('名单里的字符串按纯文本拼接，不解释标记', () => {
    const text = describeDrafts(zh, draftParams([mail(['<b>x</b>'])]))
    expect(text).toBe('发给<b>x</b>的邮件')
  })
})

describe('通知文案（zh-CN 与原型逐字一致）', () => {
  test('待确认、退回待确认（超时 / 主动）', () => {
    expect(noticeText(zh, note('armed', draftParams(one), 'warn'))).toBe(
      '待确认：发给林若溪的邮件还没有发出'
    )
    expect(noticeText(zh, note('disarmed', { reason: 'timeout' }))).toBe(
      '待确认已退回：几秒内没有确认，什么都没有发出'
    )
    expect(noticeText(zh, note('disarmed', { reason: 'esc' }))).toBe('已退出待确认，什么都没有发出')
    expect(noticeText(zh, note('disarmed', { reason: 'switch' }))).toBe(
      '已退出待确认，什么都没有发出'
    )
  })

  test('已排队（一封 / 逐封）、已发送、停止其余', () => {
    expect(noticeText(zh, note('queued', { ...draftParams(one), seconds: 5 }, 'warn'))).toBe(
      '已排队：发给林若溪的邮件，5 秒后发送 · Z 撤销'
    )
    expect(noticeText(zh, note('queued', { ...draftParams(three), seconds: 5 }, 'warn'))).toBe(
      '已排队：3 封邮件（方语桐、乔子默、叶知秋），5 秒后开始逐封发送 · Z 撤销'
    )
    expect(noticeText(zh, note('sent', draftParams(one), 'ok'))).toBe('已发送：发给林若溪的邮件')
    expect(noticeText(zh, note('sent', draftParams(three), 'ok'))).toBe('已发送 3 封')
    expect(
      noticeText(zh, note('stopped-rest', stopParams(three.slice(0, 1), three.slice(1)), 'warn'))
    ).toBe('已停止其余：已发 1 封（方语桐），2 封没有发出（乔子默、叶知秋）')
  })

  test('撤销：对外动作、普通作答、不能撤销、没有可撤销', () => {
    expect(noticeText(zh, note('undone', { what: 'drafts', ...draftParams(one) }))).toBe(
      '已撤销：发给林若溪的邮件没有发出，什么都没有发生'
    )
    expect(
      noticeText(zh, note('undone', { what: 'option', label: '接受', optionId: 'accept' }))
    ).toBe('已撤销：「接受」，卡片回到最前')
    expect(
      noticeText(zh, note('undo-refused', { reason: 'sent', ...draftParams(one) }, 'warn'))
    ).toBe('不能撤销：发给林若溪的邮件已经发出')
    expect(noticeText(zh, note('undo-refused', { reason: 'committed' }, 'warn'))).toBe(
      '不能撤销：这次作答已经交出'
    )
    expect(noticeText(zh, note('nothing-to-undo'))).toBe('没有可以撤销的作答')
  })

  test('作答、放一边、重新判断、过期、提问', () => {
    expect(noticeText(zh, note('answered', { label: '接受', optionId: 'accept' }, 'ok'))).toBe(
      '已选「接受」 · Z 撤销'
    )
    expect(noticeText(zh, note('answered', { label: '', optionId: 'note' }, 'ok'))).toBe(
      '已选「给助手的话」 · Z 撤销'
    )
    expect(
      noticeText(
        zh,
        note('answered', { label: '接受', optionId: 'accept', picked: 2, total: 3 }, 'ok')
      )
    ).toBe('已选「接受所选 2 项」 · Z 撤销')
    expect(noticeText(zh, note('answered', { note: '先别发' }, 'ok'))).toBe(
      '已交给助手：「先别发」 · Z 撤销'
    )
    expect(noticeText(zh, note('answered', { rule: '周报类邮件自动归档' }, 'ok'))).toBe(
      '已生成规则：周报类邮件自动归档'
    )
    expect(noticeText(zh, note('set-aside'))).toBe('放一边 · Z 撤销')
    expect(noticeText(zh, note('set-aside', { hint: '明早再提醒' }))).toBe(
      '放一边，明早再提醒 · Z 撤销'
    )
    expect(noticeText(zh, note('rejudging'))).toBe('助手正在重新判断这张卡')
    expect(noticeText(zh, note('rejudge-withdrawn', { reason: '已不需要' }, 'ok'))).toBe(
      '已撤下：已不需要'
    )
    expect(noticeText(zh, note('rejudge-updated', { reason: '改了日期' }, 'ok'))).toBe(
      '已更新：改了日期'
    )
    expect(noticeText(zh, note('stale', { basis: '对方又回了一封' }, 'warn'))).toBe(
      '这张卡过期了：对方又回了一封'
    )
    expect(noticeText(zh, note('asked'))).toBe('已问助手，回答会写在卡片上')
  })

  test('原型没有的两条：别处已处理（conflict）、没有成功（failed）', () => {
    expect(noticeText(zh, note('conflict', { title: '回复林若溪' }, 'warn'))).toBe(
      '「回复林若溪」已在别处处理或来源已变，卡片已撤下'
    )
    expect(
      noticeText(zh, note('failed', { title: '回复林若溪', message: '网络断了' }, 'warn'))
    ).toBe('「回复林若溪」没有成功：网络断了')
  })

  test('名单参数按界面语言的分隔符重新连接', () => {
    const params = {
      sentCount: 1,
      sentTo: '甲',
      unsentCount: 2,
      unsentTo: ['乙', '丙'].join(NOTICE_LIST_SEPARATOR)
    }
    expect(noticeText(zh, note('stopped-rest', params))).toContain('（乙、丙）')
    expect(noticeText(en, note('stopped-rest', params))).toContain('(乙, 丙)')
  })

  test('en-US 同一组参数有对应的句子', () => {
    expect(noticeText(en, note('armed', draftParams(one), 'warn'))).toBe(
      'Waiting for confirmation: the email to 林若溪 has not been sent'
    )
    expect(noticeText(en, note('queued', { ...draftParams(one), seconds: 5 }, 'warn'))).toBe(
      'Queued: the email to 林若溪, sends in 5s · Z to undo'
    )
    expect(noticeText(en, note('undo-refused', { reason: 'committed' }, 'warn'))).toBe(
      'Cannot undo: this answer has already been handed over'
    )
  })

  test('通知里的字符串不解释标记', () => {
    expect(noticeText(zh, note('answered', { note: '<b>x</b>' }, 'ok'))).toBe(
      '已交给助手：「<b>x</b>」 · Z 撤销'
    )
  })
})

describe('标题行和相对时间', () => {
  test('N 件事需要我 → 已处理 · 还剩 → 没有事情在等', () => {
    const entry = (n: number): { key: string; card: never }[] =>
      Array.from({ length: n }, (_, i) => ({ key: `k${i}`, card: {} as never }))
    expect(deckHeadline(zh, { queue: entry(5), handled: 0 })).toBe('5 件事需要我')
    expect(deckHeadline(zh, { queue: entry(2), handled: 3 })).toBe('已处理 3 · 还剩 2')
    expect(deckHeadline(zh, { queue: [], handled: 5 })).toBe('没有事情在等')
  })

  test('刚刚 / 分钟 / 小时 / 天', () => {
    const now = 10 * 24 * 3_600_000
    expect(agoText(zh, now - 20_000, now)).toBe('刚刚')
    expect(agoText(zh, now - 12 * 60_000, now)).toBe('12 分钟前')
    expect(agoText(zh, now - 3 * 3_600_000, now)).toBe('3 小时前')
    expect(agoText(zh, now - 2 * 24 * 3_600_000, now)).toBe('2 天前')
  })
})
