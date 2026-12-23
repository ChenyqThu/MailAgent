// @vitest-environment happy-dom
//
// 回信卡的牌面：标题是任务，背景是原消息和上次没发出的原因，草稿块带收件人、主题和全文；
// 选项是发送（对外动作）、不用这份、去事项页。没有发送出口时「发送」不显示。

import type { TFunction } from 'i18next'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { makeActions, makeDeck } from './deckHarness'
import { sendDto } from './fixtures'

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

function withSend(send: Partial<NonNullable<DecisionItemDto['send']>>): DecisionItemDto {
  return { ...sendDto, send: { ...sendDto.send!, ...send } }
}

const LONG = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 段说明。`).join('\n\n')

describe('toDecisionCard', () => {
  test('邮件：任务名、原消息、选项、草稿块', () => {
    const card = toDecisionCard(sendDto, t)
    expect(card.title).toBe('回复交换机到货时间')
    expect(card.source.via).toBe('助手写好了回信')
    expect(card.context).toEqual(['林若溪：交换机什么时候能到？'])
    expect(card.options.map((o) => [o.id, o.role, o.verb, o.label])).toEqual([
      ['send', 'outbound', undefined, '发送'],
      ['drop', 'commit', 'decline', '不用这份'],
      ['open', 'open', undefined, '去事项页']
    ])
    expect(card.recommendedId).toBe('send')
    expect(card.freeText).toBe(false)
    expect(card.drafts).toEqual([
      {
        id: '6',
        channel: 'email',
        to: ['林若溪'],
        cc: ['苏蔓'],
        subject: 'Re: 交换机到货时间',
        body: sendDto.send!.body,
        attachments: []
      }
    ])
  })

  test('Teams：带会话名和回复谁，没有主题', () => {
    const card = toDecisionCard(
      withSend({ channel: 'teams', to: [], cc: [], subject: null, conversation_name: '门店群' }),
      t
    )
    expect(card.drafts).toEqual([
      {
        id: '6',
        channel: 'teams',
        to: ['林若溪'],
        conversation: '门店群',
        body: sendDto.send!.body
      }
    ])
  })

  test('上次没发出：牌面写归类后的原因，不带原始报错', () => {
    const failed = { error_code: 'E_UPSTREAM', error_message: 'SMTP 554 rejected' }
    expect(toDecisionCard(withSend(failed), t).context.at(-1)).toBe(
      '上次没有发出。邮件服务器或外部服务暂时没有响应，请稍后重试。'
    )
  })

  test('事项页上没有「去事项页」', () => {
    const card = toDecisionCard(sendDto, t, { surface: 'matter' })
    expect(card.options.map((o) => o.id)).toEqual(['send', 'drop'])
  })
})

function renderDeck(
  dto: DecisionItemDto,
  density: 'full' | 'compact',
  actions = makeActions()
): { front: () => HTMLElement; actions: ReturnType<typeof makeActions> } {
  const { deck } = makeDeck([toDecisionCard(dto, t)], actions)
  const view = render(
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <DecisionDeck store={deck} density={density} />
    </SharedMotionContext.Provider>
  )
  const front = (): HTMLElement =>
    view.container.querySelector<HTMLElement>('[data-card="item_draft:6"]')!
  return { front, actions }
}

describe('牌面', () => {
  test('完整牌面：收件人、主题、全文，不截断', () => {
    const { front } = renderDeck(withSend({ body: LONG }), 'full')
    const face = within(front())
    expect(face.getByText('发给 林若溪 · 抄送 苏蔓')).toBeTruthy()
    expect(face.getByText('Re: 交换机到货时间')).toBeTruthy()
    const body = face.getByText(/第 12 段说明/)
    expect(body.className).not.toContain('line-clamp')
  })

  test.each(['full', 'compact'] as const)('%s 牌面写明带哪些附件，没有时也写明', (density) => {
    const files = [
      { attachment_id: 7, filename: '到货清单.xlsx', size_bytes: 2048 },
      { attachment_id: 8, filename: '机柜图.pdf', size_bytes: null }
    ]
    const withFiles = renderDeck(withSend({ attachments: files }), density).front()
    expect(within(withFiles).getByText('附件：到货清单.xlsx（2 KB）、机柜图.pdf')).toBeTruthy()
    cleanup()
    expect(within(renderDeck(sendDto, density).front()).getByText('不带附件')).toBeTruthy()
    cleanup()
    const teams = renderDeck(withSend({ channel: 'teams', to: [], cc: [], subject: null }), density)
    expect(teams.front().textContent).not.toContain('附件')
  })

  test('紧凑牌面：看得到全文，「改一下」直接在牌面里改', () => {
    const { front } = renderDeck(withSend({ body: LONG }), 'compact')
    const summary = front().querySelector('[data-draft-summary]')!
    expect(summary.textContent).toContain('第 12 段说明')
    expect(summary.className).not.toContain('line-clamp')
    fireEvent.click(front().querySelector('[data-option="edit"]')!)
    expect(front().querySelector('textarea')!.value).toBe(LONG)
  })

  test('按一次「发送」就交给出口，带上当场改过的正文', () => {
    const { front, actions } = renderDeck(sendDto, 'full')
    fireEvent.click(front().querySelector('[data-option="edit"]')!)
    fireEvent.change(front().querySelector('textarea')!, { target: { value: '周五到。' } })
    fireEvent.click(front().querySelector('[data-option="send"]')!)
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    expect(actions.confirmOutbound.mock.calls[0]![1].draftBodies).toEqual({ '6': '周五到。' })
  })

  test('紧凑牌面：收件人和渠道一直看得到', () => {
    const { front } = renderDeck(sendDto, 'compact')
    expect(within(front()).getByText('发给 林若溪 · 抄送 苏蔓 · 邮件')).toBeTruthy()
  })
})
