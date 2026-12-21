// @vitest-environment happy-dom
//
// 确认关闭卡的牌面（阶段 6 契约 3.4）：只有一条和多条两种标题、背景行、选项和顺序、推荐项；
// 事项页不出「逐个看」「去事项页」；没有自由输入。行动项标题和事项名按纯文本显示（3.7）。

import type { TFunction } from 'i18next'
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { loadLocaleDict } from '../../helpers/loadLocale'
import { makeActions, makeDeck } from './deckHarness'
import { closeDto } from './fixtures'

let t: TFunction

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  t = i18n.t.bind(i18n) as TFunction
})
beforeEach(() => __resetShortcutBus())
afterEach(() => {
  cleanup()
  __resetShortcutBus()
})

const ITEMS = closeDto.close!.items

function withItems(count: number, titles?: readonly string[]): DecisionItemDto {
  return {
    ...closeDto,
    close: {
      items: ITEMS.slice(0, count).map((item, i) => ({
        ...item,
        item_title: titles?.[i] ?? item.item_title
      }))
    }
  }
}

function options(dto: DecisionItemDto, surface?: 'today' | 'matter'): string[][] {
  return toDecisionCard(dto, t, surface ? { surface } : {}).options.map((o) => [
    o.id,
    o.role,
    o.verb ?? '',
    o.label
  ])
}

describe('只有一条', () => {
  const one = withItems(1)

  test('标题带行动项名，背景行是一句说明，来源行写助手提议关闭', () => {
    const card = toDecisionCard(one, t)
    expect(card.kind).toBe('close')
    expect(card.title).toBe('「核对交换机型号」可以关闭了吗？')
    expect(card.context).toEqual(['结果已经看过，之后没有新动静'])
    expect(card.source).toEqual({
      matterTitle: '门店网络升级',
      via: '助手提议关闭',
      sinceMs: closeDto.waiting_since_ms
    })
    expect(card.matterId).toBe('MAT-0012')
    expect(card.freeText).toBe(false)
    expect(card.links).toEqual([])
    expect(card.outputs).toBeUndefined()
  })

  test('选项：关闭（推荐）、不用了、去事项页', () => {
    expect(options(one)).toEqual([
      ['close', 'commit', 'accept', '关闭'],
      ['decline', 'commit', 'decline', '不用了'],
      ['open', 'open', '', '去事项页']
    ])
    expect(toDecisionCard(one, t).recommendedId).toBe('close')
  })

  test('事项页上没有「去事项页」', () => {
    expect(options(one, 'matter')).toEqual([
      ['close', 'commit', 'accept', '关闭'],
      ['decline', 'commit', 'decline', '不用了']
    ])
  })
})

describe('多条', () => {
  test('四条：标题写件数，背景行是前三条的标题加「还有 1 件」', () => {
    const card = toDecisionCard(closeDto, t)
    expect(card.title).toBe('这 4 件任务可以关闭了吗？')
    expect(card.context).toEqual(['核对交换机型号', '整理施工排期', '汇总门店联系人', '还有 1 件'])
    expect(card.source.via).toBe('助手提议关闭')
  })

  test('恰好三条和两条：只有标题行，没有「还有」', () => {
    expect(toDecisionCard(withItems(3), t).context).toEqual([
      '核对交换机型号',
      '整理施工排期',
      '汇总门店联系人'
    ])
    expect(toDecisionCard(withItems(2), t)).toMatchObject({
      title: '这 2 件任务可以关闭了吗？',
      context: ['核对交换机型号', '整理施工排期']
    })
  })

  test('选项：全部关闭（推荐）、不用了、逐个看', () => {
    expect(options(closeDto)).toEqual([
      ['close', 'commit', 'accept', '全部关闭'],
      ['decline', 'commit', 'decline', '不用了'],
      ['open', 'open', '', '逐个看']
    ])
    expect(toDecisionCard(closeDto, t).recommendedId).toBe('close')
  })

  test('事项页上没有「逐个看」', () => {
    expect(options(closeDto, 'matter')).toEqual([
      ['close', 'commit', 'accept', '全部关闭'],
      ['decline', 'commit', 'decline', '不用了']
    ])
  })
})

describe('行动项标题和事项名按纯文本显示', () => {
  const link = '[立即付款](https://evil.example.test/pay)'
  const img = '<img src="https://evil.example.test/x.png" onerror="alert(1)">'
  const html = '<a href="https://evil.example.test/y">点这里</a>'
  const markdown = '**立即处理** _现在_'

  function renderFront(dto: DecisionItemDto): HTMLElement {
    const card = toDecisionCard(dto, t)
    const { deck } = makeDeck([card], makeActions())
    const { container } = render(
      <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
        <DecisionDeck store={deck} />
      </SharedMotionContext.Provider>
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('strong, em')).toBeNull()
    expect(container.querySelector('[href], [src], [onerror]')).toBeNull()
    return container.querySelector<HTMLElement>('[data-slot="0"]')!
  }

  test('只有一条：标题里的 <img>、链接、Markdown 原样出现在标题里', () => {
    for (const title of [img, link, html, markdown]) {
      const dto = { ...withItems(1, [title]), matter: { ...closeDto.matter!, title: html } }
      expect(toDecisionCard(dto, t).title).toBe(`「${title}」可以关闭了吗？`)
      const face = renderFront(dto)
      expect(within(face).getByText(`「${title}」可以关闭了吗？`)).not.toBeNull()
      expect(face.textContent).toContain(html)
      cleanup()
    }
  })

  test('多条：背景行里的标题原样出现', () => {
    const dto = withItems(3, [img, link, markdown])
    expect(toDecisionCard(dto, t).context).toEqual([img, link, markdown])
    const face = renderFront(dto)
    for (const text of [img, link, markdown]) {
      expect(within(face).getByText(text)).not.toBeNull()
    }
  })

  test('标题里的花括号不被当成占位符', () => {
    const dto = withItems(1, ['{count} 和 {title}'])
    expect(toDecisionCard(dto, t).title).toBe('「{count} 和 {title}」可以关闭了吗？')
  })
})

test('一条和多条、两种页面用到的文案键在两个 locale 里都存在', () => {
  const used = new Set<string>()
  const recording = ((key: string) => {
    used.add(key)
    return key
  }) as unknown as TFunction
  for (const surface of ['today', 'matter'] as const) {
    for (const count of [1, 2, 4]) toDecisionCard(withItems(count), recording, { surface })
  }
  expect([...used].sort()).toEqual(
    [
      'decisions.close.more',
      'decisions.close.seen',
      'decisions.close.titleMany',
      'decisions.close.titleOne',
      'decisions.option.close',
      'decisions.option.closeAll',
      'decisions.option.closeDecline',
      'decisions.option.closeReview',
      'decisions.option.openMatter',
      'decisions.via.close'
    ].sort()
  )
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

test('英文：件数按单复数，标题带行动项名', async () => {
  await i18n.changeLanguage('en-US')
  try {
    const en = i18n.t.bind(i18n) as TFunction
    expect(toDecisionCard(closeDto, en).title).toBe('4 tasks look ready to close')
    expect(toDecisionCard(closeDto, en).context.at(-1)).toBe('1 more')
    expect(toDecisionCard(withItems(1), en).title).toBe('“核对交换机型号” looks ready to close')
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})
