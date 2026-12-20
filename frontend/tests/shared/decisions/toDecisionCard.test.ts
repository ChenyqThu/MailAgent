import type { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'

import i18n from '../../../src/shared/i18n'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type { DecisionOptionRole } from '../../../src/shared/decisions/types'
import { loadLocaleDict } from '../../helpers/loadLocale'
import {
  ALL_DTOS,
  answerDto,
  approveChatDto,
  approveGoneDto,
  approveRunDto,
  approveUnknownDto,
  reminderDto,
  reviewDto
} from './fixtures'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n) as TFunction

/** 会调用作答出口的选项作用（S4：answerable 不是 yes 时一个都不能有） */
const ANSWERING_ROLES: readonly DecisionOptionRole[] = [
  'commit',
  'outbound',
  'edit-send',
  'expand',
  'select-items',
  'rejudge'
]

function roles(dto: Parameters<typeof toDecisionCard>[0]): DecisionOptionRole[] {
  return toDecisionCard(dto, t).options.map((o) => o.role)
}

describe('toDecisionCard', () => {
  test('review：标题取摘要，接受为推荐，另有不采纳和去事项页', () => {
    const card = toDecisionCard(reviewDto, t)
    expect(card).toMatchObject({
      id: 'proposal:41',
      kind: 'review',
      bucket: 'waiting',
      urgency: 'info',
      answerable: 'yes',
      answerableReason: null,
      matterId: 'MAT-0012',
      title: '截止顺延到下周二，加上法务干系人',
      recommendedId: 'accept',
      freeText: false,
      links: [],
      dto: reviewDto
    })
    expect(card.source).toEqual({
      matterTitle: '门店网络升级',
      via: '助手提议的修改',
      sinceMs: reviewDto.waiting_since_ms
    })
    expect(card.context).toEqual(['门店网络升级', '3 项变更 · 置信度 82%'])
    expect(card.options.map((o) => [o.id, o.role, o.verb, o.label])).toEqual([
      ['accept', 'commit', 'accept', '接受'],
      ['reject', 'commit', 'reject', '不采纳'],
      ['open', 'open', undefined, '去事项页逐项看']
    ])
    expect(card.drafts).toBeUndefined()
    expect(card.stale).toBeUndefined()
    expect(card.why).toBeUndefined()
  })

  test('review：摘要为空时用通用标题', () => {
    const card = toDecisionCard(
      { ...reviewDto, review: { ...reviewDto.review!, summary: null, confidence: null } },
      t
    )
    expect(card.title).toBe('助手提议了一份修改，等待审阅')
    expect(card.context).toEqual(['门店网络升级', '3 项变更'])
  })

  test('reminder：标题是事项名，按原因码组句；改期是放一边，没有推荐', () => {
    const card = toDecisionCard(reminderDto, t)
    expect(card.title).toBe('下季度预算编制')
    expect(card.context).toEqual(['事项将在 2 天后到期'])
    expect(card.recommendedId).toBeNull()
    expect(card.options.map((o) => [o.id, o.role, o.verb])).toEqual([
      ['resolve', 'commit', 'resolve'],
      ['snooze', 'later', 'snooze'],
      ['dismiss', 'commit', 'dismiss'],
      ['open', 'open', undefined]
    ])
  })

  test('reminder：没有原因码时用类型文案', () => {
    const card = toDecisionCard(
      { ...reminderDto, reminder: { ...reminderDto.reminder!, reason: null } },
      t
    )
    expect(card.context).toEqual(['临近截止'])
  })

  test('answer：每个回答一个选项并带 pickIndex，可以自由输入，没有推荐', () => {
    const card = toDecisionCard(answerDto, t)
    expect(card.title).toBe('看板数据用哪个口径')
    expect(card.context).toEqual(['周报看板上客流有两个口径，用哪个'])
    expect(card.freeText).toBe(true)
    expect(card.recommendedId).toBeNull()
    expect(card.options).toEqual([
      {
        id: 'reply-0',
        label: '按门店汇总',
        tone: 'default',
        role: 'commit',
        verb: 'reply',
        pickIndex: 0
      },
      {
        id: 'reply-1',
        label: '按时段汇总',
        tone: 'default',
        role: 'commit',
        verb: 'reply',
        pickIndex: 1
      }
    ])
  })

  test('answer：问题缺失时用兜底文案，标题回落事项名', () => {
    const card = toDecisionCard(
      { ...answerDto, answer: { ...answerDto.answer!, question: null, item_title: '' } },
      t
    )
    expect(card.title).toBe('季度方案评审')
    expect(card.context).toEqual(['助手有一个问题等待回答'])
  })

  test('approve / agent_run：标题是智能体名，说明有工具、破坏性和触发；只有打开审批卡', () => {
    const card = toDecisionCard(approveRunDto, t, { formatDateTime: () => '12/18 07:58' })
    expect(card.title).toBe('周报整理')
    expect(card.source.via).toBe('智能体运行在等批准')
    expect(card.matterId).toBeNull()
    expect(card.context).toEqual([
      '要执行：归档邮件',
      '这个动作会修改或删除数据',
      '由「定时」触发 · 12/18 07:58'
    ])
    expect(card.options.map((o) => [o.id, o.role, o.label])).toEqual([
      ['open', 'open', '打开审批卡']
    ])
    expect(card.recommendedId).toBe('open')
    expect(card.freeText).toBe(false)
  })

  test('approve / chat_session：标题是会话名原文（纯文本），认不出的工具名原样显示', () => {
    const card = toDecisionCard(approveChatDto, t)
    expect(card.title).toBe('<b>整理报价</b>')
    expect(card.source.via).toBe('对话在等批准')
    expect(card.context).toEqual(['要执行：some_unknown_tool'])
  })

  test('可作答的批准卡推荐项是打开审批卡；不可作答的没有推荐项', () => {
    expect(toDecisionCard(approveRunDto, t).recommendedId).toBe('open')
    expect(toDecisionCard(approveChatDto, t).recommendedId).toBe('open')
    expect(toDecisionCard(approveGoneDto, t).recommendedId).toBeNull()
    expect(toDecisionCard(approveUnknownDto, t).recommendedId).toBeNull()
  })

  test('批准类的卡不产出任何会调用出口去批准的选项', () => {
    for (const dto of [approveRunDto, approveChatDto, approveGoneDto, approveUnknownDto]) {
      expect(roles(dto).every((role) => role === 'open' || role === 'retry')).toBe(true)
      expect(toDecisionCard(dto, t).options.some((o) => o.verb === 'approve')).toBe(false)
    }
  })

  test('S4：answerable=no 只有 open，并说明原因', () => {
    const card = toDecisionCard(approveGoneDto, t)
    expect(card.answerable).toBe('no')
    expect(card.answerableReason).toBe('approval_gone')
    expect(roles(approveGoneDto)).toEqual(['open'])
    expect(card.freeText).toBe(false)
    expect(card.context[0]).toBe('已在别处处理')
  })

  test('S4：answerable=unknown 只有 retry 和 open，不出批准按钮', () => {
    const card = toDecisionCard(approveUnknownDto, t)
    expect(roles(approveUnknownDto)).toEqual(['retry', 'open'])
    expect(card.options[0]!.label).toBe('重试')
    expect(card.freeText).toBe(false)
    expect(card.context[0]).toBe('无法确认还能不能批准：助手服务没有响应')
  })

  test('S4：任何类型只要 answerable 不是 yes，就没有作答类选项、不能自由输入', () => {
    for (const dto of [reviewDto, reminderDto, answerDto, approveRunDto]) {
      for (const answerable of ['no', 'unknown'] as const) {
        const card = toDecisionCard({ ...dto, answerable, answerable_reason: 'probe_failed' }, t)
        expect(card.options.some((o) => ANSWERING_ROLES.includes(o.role))).toBe(false)
        expect(card.freeText).toBe(false)
        expect(card.recommendedId).toBeNull()
      }
    }
  })

  test('用到的每个文案键在两个 locale 里都存在', () => {
    const used = new Set<string>()
    const recording = ((key: string) => {
      used.add(key)
      return key
    }) as unknown as TFunction
    for (const dto of ALL_DTOS) {
      toDecisionCard(dto, recording, { formatDateTime: (iso) => iso })
      toDecisionCard(
        { ...dto, answerable: 'unknown', answerable_reason: 'probe_skipped' },
        recording
      )
      toDecisionCard({ ...dto, answerable: 'no', answerable_reason: 'approval_expired' }, recording)
    }
    for (const reason of [
      'probe_failed',
      'approval_mismatch',
      'session_missing',
      'gateway_unreachable',
      'approval_gone'
    ] as const) {
      toDecisionCard({ ...approveRunDto, answerable: 'no', answerable_reason: reason }, recording)
    }
    for (const trigger of [
      'manual',
      'cron',
      'schedule',
      'email_filter',
      'calendar_event_change',
      'calendar_before_start',
      'something_new'
    ]) {
      toDecisionCard(
        { ...approveRunDto, approve: { ...approveRunDto.approve!, trigger_kind: trigger } },
        recording,
        { formatDateTime: (iso) => iso }
      )
      toDecisionCard(
        { ...approveRunDto, approve: { ...approveRunDto.approve!, trigger_kind: trigger } },
        recording
      )
    }
    toDecisionCard({ ...reviewDto, review: { ...reviewDto.review!, summary: null } }, recording)
    toDecisionCard({ ...answerDto, answer: { ...answerDto.answer!, question: null } }, recording)
    toDecisionCard(
      { ...approveChatDto, approve: { ...approveChatDto.approve!, session_title: null } },
      recording
    )

    const decisionKeys = [...used].filter((k) => k.startsWith('decisions.'))
    expect(decisionKeys.length).toBeGreaterThan(30)
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const dict = loadLocaleDict(locale)
      const missing = [...used].filter((key) => {
        let node: unknown = dict
        for (const part of key.split('.')) {
          node =
            node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined
        }
        return typeof node !== 'string'
      })
      expect(missing, locale).toEqual([])
    }
  })
})
