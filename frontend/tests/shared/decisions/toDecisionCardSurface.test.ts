// 牌面按所在页面出选项：事项页上人已经在这件事项里，「去事项页」没有意义。

import type { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'

import i18n from '../../../src/shared/i18n'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '../../../src/shared/decisions/types'
import { loadLocaleDict } from '../../helpers/loadLocale'
import { ALL_DTOS, answerDto, approveRunDto, reminderDto, reviewDto } from './fixtures'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n) as TFunction

function options(dto: DecisionItemDto, surface?: 'today' | 'matter'): string[][] {
  return toDecisionCard(dto, t, surface ? { surface } : {}).options.map((o) => [
    o.id,
    o.role,
    o.label
  ])
}

describe('「今天」页（缺省）', () => {
  test('提醒卡带「去事项页」，提案卡是「去事项页逐项看」，和不给参数时一样', () => {
    for (const dto of ALL_DTOS) {
      expect(options(dto, 'today'), dto.id).toEqual(options(dto))
    }
    expect(options(reminderDto, 'today').at(-1)).toEqual(['open', 'open', '去事项页'])
    expect(options(reviewDto, 'today').at(-1)).toEqual(['open', 'open', '去事项页逐项看'])
  })
})

describe('事项页', () => {
  test('提醒卡没有打开选项，只剩处理完了、改期、忽略', () => {
    expect(options(reminderDto, 'matter')).toEqual([
      ['resolve', 'commit', '处理完了'],
      ['snooze', 'later', '改期'],
      ['dismiss', 'commit', '忽略']
    ])
  })

  test('不可作答的提醒卡在事项页也不带打开选项', () => {
    for (const answerable of ['no', 'unknown'] as const) {
      const card = toDecisionCard(
        { ...reminderDto, answerable, answerable_reason: 'probe_skipped' },
        t,
        { surface: 'matter' }
      )
      expect(card.options.some((o) => o.role === 'open')).toBe(false)
    }
  })

  test('提案卡的打开选项叫「逐项看」，不提事项页', () => {
    expect(options(reviewDto, 'matter')).toEqual([
      ['accept', 'commit', '接受'],
      ['reject', 'commit', '不采纳'],
      ['open', 'open', '逐项看']
    ])
  })

  test('派发卡和批准卡不变', () => {
    expect(options(answerDto, 'matter')).toEqual(options(answerDto))
    expect(options(approveRunDto, 'matter')).toEqual(options(approveRunDto))
  })
})

test('两种页面用到的文案键在两个 locale 里都存在', () => {
  const used = new Set<string>()
  const recording = ((key: string) => {
    used.add(key)
    return key
  }) as unknown as TFunction
  for (const surface of ['today', 'matter'] as const) {
    for (const dto of ALL_DTOS) toDecisionCard(dto, recording, { surface })
  }
  expect(used).toContain('decisions.option.reviewItems')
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
