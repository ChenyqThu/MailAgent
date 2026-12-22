// @vitest-environment happy-dom
//
// 建议卡的牌面（阶段 2 契约 4.4）：选项、顺序、推荐项，「去事项页」只在「今天」页且建议落在
// 已有事项上时出现，背景行和来源行；来自模型的文字按纯文本显示（契约 S7）。

import type { TFunction } from 'i18next'
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { makeActions, makeDeck } from './deckHarness'
import { organizeDto, startMatterDto, startTaskDto } from './fixtures'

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

function options(dto: DecisionItemDto, surface?: 'today' | 'matter'): string[][] {
  return toDecisionCard(dto, t, surface ? { surface } : {}).options.map((o) => [
    o.id,
    o.role,
    o.verb ?? '',
    o.label
  ])
}

describe('选项和推荐项', () => {
  test('「今天」页、落在已有事项、推荐我来做：五个选项，我来做在前', () => {
    const card = toDecisionCard(startTaskDto, t)
    expect(options(startTaskDto)).toEqual([
      ['start-me', 'commit', 'start', '我来做'],
      ['start-agent', 'commit', 'start', '交给助手'],
      ['decline', 'commit', 'decline', '不需要'],
      ['later', 'later', '', '稍后'],
      ['open', 'open', '', '去事项页']
    ])
    expect(card.recommendedId).toBe('start-me')
    expect(card.kind).toBe('start')
    expect(card.freeText).toBe(false)
    expect(card.options.some((o) => o.role === 'outbound')).toBe(false)
  })

  test('落在收集箱：来源行用本地化的名字，不出「去事项页」', () => {
    const dto: DecisionItemDto = {
      ...startTaskDto,
      matter: { ...startTaskDto.matter!, title: 'Inbox', builtin: 'inbox' }
    }
    expect(toDecisionCard(dto, t).source.matterTitle).toBe('收集箱')
    expect(options(dto).map(([id]) => id)).not.toContain('open')
  })

  test('推荐交给助手时，交给助手排第一并作为推荐项', () => {
    const dto: DecisionItemDto = {
      ...startTaskDto,
      start: { ...startTaskDto.start!, proposed_owner: 'agent' }
    }
    expect(
      options(dto)
        .slice(0, 2)
        .map(([id]) => id)
    ).toEqual(['start-agent', 'start-me'])
    expect(toDecisionCard(dto, t).recommendedId).toBe('start-agent')
  })

  test('事项页上没有「去事项页」', () => {
    expect(options(startTaskDto, 'matter').map(([id]) => id)).toEqual([
      'start-me',
      'start-agent',
      'decline',
      'later'
    ])
  })

  test('要新建事项的建议在「今天」页也没有「去事项页」', () => {
    expect(options(startMatterDto, 'today').map(([id]) => id)).toEqual([
      'start-agent',
      'start-me',
      'decline',
      'later'
    ])
  })
})

describe('整理收集箱的提议', () => {
  test('三个选项，推荐归成一个事项；标题写主题和条数，背景行列出会移过去的任务', () => {
    const card = toDecisionCard(organizeDto, t)
    expect(options(organizeDto)).toEqual([
      ['organize', 'commit', 'accept', '归成一个事项'],
      ['decline', 'commit', 'decline', '不需要'],
      ['later', 'later', '', '稍后']
    ])
    expect(card.recommendedId).toBe('organize')
    expect(card.title).toBe('把「客户培训」的 4 件任务归成一个事项')
    expect(card.context).toEqual(['预订场地', '确认讲师', '发培训通知', '还有 1 件'])
    expect(card.source).toMatchObject({ matterTitle: '收集箱', via: '助手建议 · 整理收集箱' })
  })
})

describe('标题、背景行、来源行', () => {
  test('落在已有事项：理由、下一步；事项名在来源行；来源写来自邮件', () => {
    const card = toDecisionCard(startTaskDto, t)
    expect(card.title).toBe('确认交换机到货时间')
    // 事项名只在来源行，不进背景行
    expect(card.context).toEqual([
      '供应商来信说下周二到货，和施工排期冲突',
      '下一步：回信问能否提前到周一'
    ])
    expect(card.source).toMatchObject({ matterTitle: '门店网络升级', via: '助手建议 · 来自邮件' })
    expect(card.matterId).toBe('MAT-0012')
  })

  test('新事项：第一行写「新事项：」，空的行不出；来源写来自 Teams 消息', () => {
    const card = toDecisionCard(startMatterDto, t)
    expect(card.context).toEqual(['新事项：年会筹备', '供应商来信说下周二到货，和施工排期冲突'])
    expect(card.source).toMatchObject({ matterTitle: '', via: '助手建议 · 来自 Teams 消息' })
    expect(card.matterId).toBeNull()
  })

  test('快速添加的来源行', () => {
    const dto: DecisionItemDto = {
      ...startMatterDto,
      start: {
        ...startMatterDto.start!,
        source_kind: 'quick_add',
        found_by: 'quick_add',
        why: null
      }
    }
    const card = toDecisionCard(dto, t)
    expect(card.source.via).toBe('快速添加')
    expect(card.context).toEqual(['新事项：年会筹备'])
  })

  test('来自会议的建议，来源行写会议', () => {
    const start = { ...startMatterDto.start!, source_kind: 'calendar' as const }
    expect(toDecisionCard({ ...startMatterDto, start }, t).source.via).toBe('助手建议 · 来自会议')
  })
})

describe('来自模型的文字按纯文本显示', () => {
  const link = '<a href="https://evil.example.test/x">点这里</a>'
  const markdown = '**立即处理** [打开](https://evil.example.test/y)'

  test('标题、理由、下一步、新事项名里的标签和 Markdown 都是字面文字', () => {
    const dto: DecisionItemDto = {
      ...startMatterDto,
      start: {
        ...startMatterDto.start!,
        title: link,
        why: markdown,
        next_step: link,
        new_matter_title: markdown
      }
    }
    const card = toDecisionCard(dto, t)
    expect(card.title).toBe(link)
    expect(card.context).toEqual([`新事项：${markdown}`, markdown, `下一步：${link}`])

    const { deck } = makeDeck([card], makeActions())
    const { container } = render(
      <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
        <DecisionDeck store={deck} />
      </SharedMotionContext.Provider>
    )
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('strong')).toBeNull()
    expect(container.querySelector('[href]')).toBeNull()
    const face = container.querySelector<HTMLElement>('[data-slot="0"]')!
    expect(within(face).getByText(link)).not.toBeNull()
    expect(within(face).getByText(markdown)).not.toBeNull()
    expect(within(face).getByText(`下一步：${link}`)).not.toBeNull()
  })
})
