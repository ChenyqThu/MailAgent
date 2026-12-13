// 外发邮件的提示标题：排队、发出、失败、结果未知四种状态都写明主题和第一位收件人。

import { afterAll, describe, expect, test } from 'vitest'

import i18n from '@shared/i18n'
import { outboundTitle, type OutboundMessage } from '@shared/components/email/compose/outboundTitle'
import { SEND_UNDO_SECONDS as COMPOSE_SECONDS } from '@shared/components/email/compose/pendingSends'
import { SEND_UNDO_SECONDS } from '@shared/lib/outbound'

import { SEND_UNDO_SECONDS as GATEWAY_SECONDS } from '../../src/ai-gateway/tools/send'

await i18n.changeLanguage('zh-CN')

afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

const t = i18n.t.bind(i18n)

const one: OutboundMessage = { subject: 'Q3 计划', to: ['li@example.com'] }
const many: OutboundMessage = {
  subject: ' Q3 计划 ',
  to: ['li@example.com', 'wang@example.com'],
  cc: ['zhao@example.com']
}

function allStates(message: OutboundMessage): string[] {
  return [
    outboundTitle(message, 'queued', t, SEND_UNDO_SECONDS),
    outboundTitle(message, 'sent', t),
    outboundTitle(message, 'failed', t),
    outboundTitle(message, 'unknown', t)
  ]
}

describe('outboundTitle', () => {
  test('四种状态的标题都写明主题和收件人', () => {
    for (const title of allStates(one)) {
      expect(title).toContain('「Q3 计划」')
      expect(title).toContain('li@example.com')
    }
  })

  test('多位收件人：点名第一位，其余写人数（抄送也算）', () => {
    for (const title of allStates(many)) {
      expect(title).toContain('「Q3 计划」')
      expect(title).toContain('li@example.com 和另外 2 人')
      expect(title).not.toContain('wang@example.com')
    }
  })

  test('各状态的说法', () => {
    expect(outboundTitle(one, 'queued', t, 10)).toBe('「Q3 计划」10 秒后发给 li@example.com')
    expect(outboundTitle(one, 'sent', t)).toBe('「Q3 计划」已发给 li@example.com')
    expect(outboundTitle(one, 'failed', t)).toBe('「Q3 计划」没有发给 li@example.com')
    // 结果未知不能说成「没有发出」，否则用户会再发一遍。
    expect(outboundTitle(one, 'unknown', t)).toBe(
      '不确定「Q3 计划」有没有发给 li@example.com，请先到「已发送」确认，再决定是否重发'
    )
  })

  test('没有主题：不写空引号，照样点名收件人', () => {
    for (const title of allStates({ subject: '  ', to: ['li@example.com'] })) {
      expect(title).not.toContain('「」')
      expect(title).toContain('li@example.com')
    }
    expect(outboundTitle({ subject: '', to: ['li@example.com'] }, 'failed', t)).toBe(
      '给 li@example.com 的邮件没有发出'
    )
  })

  test('只有密送收件人时也点名', () => {
    expect(outboundTitle({ subject: '通知', to: [], bcc: ['all@example.com'] }, 'sent', t)).toBe(
      '「通知」已发给 all@example.com'
    )
  })

  test('英文界面', async () => {
    await i18n.changeLanguage('en-US')
    const en = i18n.t.bind(i18n)
    expect(outboundTitle(many, 'queued', en, 1)).toBe(
      '“Q3 计划” goes to li@example.com and 2 others in 1 second'
    )
    expect(outboundTitle(one, 'failed', en)).toBe("“Q3 计划” wasn't sent to li@example.com")
  })
})

describe('撤销发送的窗口只有一个来源', () => {
  test('撰写窗口和 AI 代发用的是同一个数', () => {
    expect(SEND_UNDO_SECONDS).toBe(10)
    expect(COMPOSE_SECONDS).toBe(SEND_UNDO_SECONDS)
    expect(GATEWAY_SECONDS).toBe(SEND_UNDO_SECONDS)
  })
})
