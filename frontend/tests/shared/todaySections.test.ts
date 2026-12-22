// 「待回复」和「接下来」的行模型。渲染在 `TodaySurface.test.tsx`；这里只测算法。
//
// 临期只认三种 kind：判据来自后端 `attention.py::_collect_facts` 的产生条件，不是前端另定的标签。

import { describe, expect, test } from 'vitest'

import { MATTER_ATTENTION_KINDS } from '@shared/api/types/matter'
import type { AgendaEntry } from '@shared/api/types'
import type { TodayReplyItem } from '@shared/api/types/today'
import {
  buildNextRows,
  buildReplyItems,
  isDueSignalKind,
  meetingsLeft,
  remainingLabel,
  replyWhyText,
  type TodayNextContext,
  type TodayNextRow
} from '@shared/components/today/todaySections'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '@shared/decisions/types'
import i18n from '../../src/shared/i18n'
import { answerDto, reminderDto, reviewDto } from './decisions/fixtures'

const NOW = Date.UTC(2026, 7, 31, 12, 0, 0)

/** 纯模块只要 key + 插值：把 key 与参数拼成可断言的串，不引 i18next。 */
const ctx: TodayNextContext = {
  t: (key, options) =>
    options === undefined ? key : `${key}(${JSON.stringify(options, Object.keys(options).sort())})`,
  formatTime: (ms) => `T${new Date(ms).toISOString().slice(11, 16)}`
}

const zh = i18n.getFixedT('zh-CN')
const card = (dto: DecisionItemDto) => toDecisionCard(dto, zh, { formatDateTime: () => '' })

function reminder(
  kind: NonNullable<DecisionItemDto['reminder']>['attention_kind'],
  over: Partial<DecisionItemDto> = {}
): DecisionItemDto {
  return {
    ...reminderDto,
    id: `signal:${kind}`,
    reminder: { ...reminderDto.reminder!, attention_kind: kind, reason: null },
    ...over
  }
}

describe('isDueSignalKind', () => {
  test('只有三种「临期」kind 进「接下来」', () => {
    expect(MATTER_ATTENTION_KINDS.filter(isDueSignalKind)).toEqual([
      'wait_overdue',
      'action_overdue',
      'deadline_near'
    ])
  })

  test('要拿主意的四种不进', () => {
    for (const kind of ['needs_review', 'run_failed', 'context_gap', 'health_down'] as const) {
      expect(isDueSignalKind(kind), kind).toBe(false)
    }
  })
})

function meeting(over: Partial<AgendaEntry> = {}): AgendaEntry {
  return {
    id: 'a',
    source: 'mail',
    hot: false,
    title: '评审会',
    startIso: new Date(NOW + 3600_000).toISOString(),
    endIso: new Date(NOW + 7200_000).toISOString(),
    allDay: false,
    multiDay: false,
    ...over
  }
}
const iso = (offsetMin: number): string => new Date(NOW + offsetMin * 60_000).toISOString()

function next(input: Partial<Parameters<typeof buildNextRows>[0]>): TodayNextRow[] {
  return buildNextRows({ meetings: [], cards: [], pendingDecisions: 0, ...input }, NOW, ctx)
}

describe('meetingsLeft', () => {
  test('结束了的不算，正在开的、没有结束时刻但还没开始的、全天的算', () => {
    const left = meetingsLeft(
      [
        meeting({ id: '开完了', startIso: iso(-120), endIso: iso(-60) }),
        meeting({ id: '正在开', startIso: iso(-30), endIso: iso(30) }),
        meeting({ id: '开始过又没写几点结束', startIso: iso(-30), endIso: null }),
        meeting({ id: '还没开始', startIso: iso(30), endIso: null }),
        meeting({ id: '全天', startIso: '2026-08-31', endIso: null, allDay: true }),
        meeting({ id: '坏时刻', startIso: 'not-a-date' })
      ],
      NOW
    )
    expect(left.map((entry) => entry.id)).toEqual(['正在开', '还没开始', '全天'])
  })
})

describe('buildNextRows', () => {
  test('有时刻的按时间排在前；其后是逾期、等太久、今天、几天后', () => {
    const rows = next({
      meetings: [
        meeting({ id: '晚', startIso: iso(180), endIso: iso(240) }),
        meeting({ id: '早', startIso: iso(25), endIso: iso(60) }),
        meeting({ id: '全天', startIso: '2026-08-31', endIso: null, allDay: true })
      ],
      cards: [
        card(
          reminder('deadline_near', {
            id: 'signal:3天后',
            reminder: {
              ...reminderDto.reminder!,
              attention_kind: 'deadline_near',
              reason: { ...reminderDto.reminder!.reason!, params: { days: 3 } }
            }
          })
        ),
        card(reminder('wait_overdue')),
        card(reminder('action_overdue'))
      ]
    })
    expect(rows.map((row) => row.id)).toEqual([
      'calendar:早',
      'calendar:晚',
      'signal:action_overdue',
      'signal:wait_overdue',
      'calendar:全天',
      'signal:3天后'
    ])
    expect(rows.map((row) => row.time)).toEqual([
      'T12:25',
      'T15:00',
      'today.next.overdue',
      'today.next.waiting',
      'today.meet.allDay',
      'today.next.inDays({"n":3})'
    ])
  })

  test('「还有多久」和「在那之前有几件」只写在下一场上；没有要拍板的就不提', () => {
    const meetings = [
      meeting({ id: '在开', startIso: iso(-10), endIso: iso(20) }),
      meeting({ id: '下一场', startIso: iso(25), endIso: iso(60) }),
      meeting({ id: '再下一场', startIso: iso(90), endIso: iso(120) })
    ]
    expect(next({ meetings, pendingDecisions: 2 }).map((row) => row.note)).toEqual([
      'today.next.started',
      'today.next.inMinutes({"n":25}) · today.next.pendingBefore({"count":2})',
      ''
    ])
    expect(next({ meetings })[1]!.note).toBe('today.next.inMinutes({"n":25})')
  })

  test('只取临期那三种提醒；别的提醒、别的类型、缺事项编号的都不进', () => {
    const rows = next({
      cards: [
        card(reminder('deadline_near')),
        card(reminder('needs_review')),
        card(reviewDto),
        card(answerDto),
        card(
          reminder('wait_overdue', {
            answer_via: { ...reminderDto.answer_via, matter_public_id: null }
          })
        )
      ]
    })
    expect(rows.map((row) => row.id)).toEqual(['signal:deadline_near'])
    expect(rows[0]).toMatchObject({
      text: '下季度预算编制',
      link: { kind: 'matter', publicId: 'MAT-0031' }
    })
  })

  test('落点带上那一场的定位信息；缺 icalUid 的日程不编造一个', () => {
    const [located, unlocated] = next({
      meetings: [
        meeting({ id: 'a', icalUid: 'uid-1', recurrenceId: '2026-08-31T06:00:00Z' }),
        meeting({ id: 'b' })
      ]
    })
    expect(located!.link).toEqual({
      kind: 'calendar',
      dateIso: iso(60),
      icalUid: 'uid-1',
      recurrenceId: '2026-08-31T06:00:00Z'
    })
    expect(unlocated!.link).toEqual({ kind: 'calendar', dateIso: iso(60), recurrenceId: null })
  })
})

describe('buildReplyItems', () => {
  const row: TodayReplyItem = {
    id: 'mail:1',
    source: 'mail',
    title: '主题',
    action: '需要回复',
    why: '需要回复 · 等了 26 小时',
    meta: '张三',
    atIso: new Date(NOW - 26 * 3600_000).toISOString(),
    waitedMs: 26 * 3600_000,
    actionable: true,
    link: { kind: 'mail', internalId: 1 }
  }

  test('原因按界面语言用 action + waitedMs 组，不用后端的中文 why', () => {
    const zh = i18n.getFixedT('zh-CN')
    const [item] = buildReplyItems([{ ...row, why: '后端旧句' }], zh)
    expect(item.why).toBe(replyWhyText(row, zh))
    expect(item.why).not.toBe('后端旧句')
    expect(item.atMs).toBe(NOW - 26 * 3600_000)
    expect(item.actionable).toBe(true)
  })

  test('action 为空串时原因留空（渲染面据此按缺席处理，不在这里编一句）', () => {
    const [item] = buildReplyItems([{ ...row, action: '' }], i18n.getFixedT('zh-CN'))
    expect(item.why).toBe('')
  })
})

describe('remainingLabel', () => {
  const t = (key: string, options?: Record<string, unknown>): string =>
    `${key}:${JSON.stringify(options ?? {})}`

  test('不足一小时报分钟；不足一分钟也报「1 分钟」（不显示 0）', () => {
    expect(remainingLabel(t, 40 * 60_000)).toBe('today.next.inMinutes:{"n":40}')
    expect(remainingLabel(t, 20_000)).toBe('today.next.inMinutes:{"n":1}')
  })

  test('整点不写「2 小时 0 分」', () => {
    expect(remainingLabel(t, 2 * 3600_000)).toBe('today.next.inHoursOnly:{"h":2}')
    expect(remainingLabel(t, 2 * 3600_000 + 40 * 60_000)).toBe('today.next.inHours:{"h":2,"m":40}')
  })

  test('已经开始 → 空串（调用方换一句「已经开始」，不显示负数）', () => {
    expect(remainingLabel(t, 0)).toBe('')
    expect(remainingLabel(t, -60_000)).toBe('')
  })
})

describe('replyWhyText', () => {
  test('处理方式和等待时长按界面语言组句', () => {
    const zh = i18n.getFixedT('zh-CN')
    const en = i18n.getFixedT('en-US')
    expect(replyWhyText({ action: '需要回复', waitedMs: 3 * 3_600_000 }, zh)).toBe(
      '需要回复 · 3 小时前收到'
    )
    expect(replyWhyText({ action: '需要决策', waitedMs: 30_000 }, zh)).toBe('需要决策 · 刚刚收到')
    const enText = replyWhyText({ action: '需要回复', waitedMs: 2 * 86_400_000 }, en)
    expect(enText).toBe(`${en('actionType.reply')} · received 2 d ago`)
    expect(enText).not.toMatch(/[\u4e00-\u9fff]/)
  })

  test('没有处理方式时返回空串，按缺席渲染', () => {
    expect(replyWhyText({ action: '', waitedMs: 1000 }, i18n.getFixedT('zh-CN'))).toBe('')
  })
})
