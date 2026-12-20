// 放一边的本地规则对建议卡的表现（阶段 2 契约 4.4 末尾）：真实的牌面映射、真实的出口、
// 真实的牌堆状态机，只把接口换成 vi.fn。读模型的刷新用 sync 喂两次数据模拟。

import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { MattersApi } from '@shared/api/types/matter'
import { createDecisionActions } from '@shared/components/matters/decisions/decisionActions'
import { createDecisionDeckStore } from '@shared/decisions/store'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionCardModel, DecisionDeckStore } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { useToastStore } from '@shared/state/toast'

import { fakeClock, flush, type FakeClock } from '../../../shared/decisions/deckHarness'
import { reminderDto, startTaskDto } from '../../../shared/decisions/fixtures'

const assistant = vi.hoisted(() => ({
  startSuggestion: vi.fn(),
  laterSuggestion: vi.fn(),
  declineSuggestion: vi.fn()
}))
vi.mock('@shared/api/assistant', () => assistant)

await i18n.changeLanguage('zh-CN')

const WINDOW_MS = 5000

const suggestion = (): DecisionCardModel => toDecisionCard(startTaskDto, i18n.t)
const reminder = (): DecisionCardModel => toDecisionCard(reminderDto, i18n.t)

function apiError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

interface Harness {
  deck: DecisionDeckStore
  clock: FakeClock
}

function mount(cards: readonly DecisionCardModel[]): Harness {
  const clock = fakeClock()
  const actions = createDecisionActions({
    client: new QueryClient(),
    api: { snoozeAttention: vi.fn(async () => ({})) } as unknown as MattersApi,
    isDisposed: () => false
  })
  // 产品缺省的 5 秒窗口（1B 契约 2.7）
  const deck = createDecisionDeckStore({
    cards,
    actions,
    clock,
    timing: { answerDelayMs: WINDOW_MS }
  })
  return { deck, clock }
}

const ids = (deck: DecisionDeckStore): string[] => deck.getState().queue.map((e) => e.card.id)

beforeEach(() => {
  useToastStore.setState({ items: [] })
  assistant.laterSuggestion.mockResolvedValue({ suggestion: {} })
})
afterEach(() => vi.clearAllMocks())

describe('选「稍后」', () => {
  test('走出口：卡片立刻离开，已处理数加一，进 5 秒窗口，窗口里不发请求', () => {
    const { deck } = mount([suggestion(), reminder()])
    deck.choose('later')
    expect(ids(deck)).toEqual(['signal:77'])
    expect(deck.getState().handled).toBe(1)
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['window'])
    expect(assistant.laterSuggestion).not.toHaveBeenCalled()
  })

  test('S 键的放一边和选「稍后」是同一个出口', async () => {
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.setAside()
    clock.advance(WINDOW_MS)
    await flush()
    expect(assistant.laterSuggestion).toHaveBeenCalledExactlyOnceWith(21)
  })

  test('窗口里按 Z：不发请求，卡片回来，已处理数减一', async () => {
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.choose('later')
    deck.undo()
    clock.advance(WINDOW_MS * 2)
    await flush()
    expect(assistant.laterSuggestion).not.toHaveBeenCalled()
    expect(ids(deck)).toEqual(['suggestion:21', 'signal:77'])
    expect(deck.getState().handled).toBe(0)
  })

  test('窗口过后调「稍后」；读模型还列着它时不出现，不再列出后到期回来时作为新卡加到底部', async () => {
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.choose('later')
    clock.advance(WINDOW_MS)
    await flush()
    expect(assistant.laterSuggestion).toHaveBeenCalledExactlyOnceWith(21)
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])

    // 读模型刷新前仍列着它：不出现
    deck.sync([suggestion(), reminder()])
    expect(ids(deck)).toEqual(['signal:77'])
    // 服务端已是 later、没到期：读模型不列它
    deck.sync([reminder()])
    expect(ids(deck)).toEqual(['signal:77'])
    // 第二天 later_until 到期，读模型重新列出：当成新卡，加到底部
    deck.sync([reminder(), suggestion()])
    expect(ids(deck)).toEqual(['signal:77', 'suggestion:21'])
    expect(deck.getState().handled).toBe(1)
  })

  test('「稍后」返回 409：按冲突撤下并提示，已处理数减一', async () => {
    assistant.laterSuggestion.mockRejectedValueOnce(apiError('E_INVALID_STATE'))
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.choose('later')
    clock.advance(WINDOW_MS)
    await flush()
    expect(ids(deck)).toEqual(['signal:77'])
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().notice).toMatchObject({ code: 'conflict' })
    // 读模型还列着它（刷新前）也不再出现
    deck.sync([suggestion(), reminder()])
    expect(ids(deck)).toEqual(['signal:77'])
  })

  test('网络失败：卡片回到最前，已处理数减一', async () => {
    assistant.laterSuggestion.mockRejectedValueOnce(apiError('E_NETWORK'))
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.choose('later')
    clock.advance(WINDOW_MS)
    await flush()
    expect(ids(deck)).toEqual(['suggestion:21', 'signal:77'])
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().notice).toMatchObject({ code: 'failed' })
  })
})

describe('promote 对放一边过的建议卡（第 ⑤ 种）', () => {
  test('解除放一边、已处理数减一、提到最前；读模型下一次不列它时被移走', async () => {
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.choose('later')
    clock.advance(WINDOW_MS)
    await flush()

    deck.promote('suggestion:21', suggestion())
    expect(ids(deck)).toEqual(['suggestion:21', 'signal:77'])
    expect(deck.getState().handled).toBe(0)

    deck.sync([reminder()])
    expect(ids(deck)).toEqual(['signal:77'])
  })

  test('没给 fallback：不动', async () => {
    const { deck, clock } = mount([suggestion(), reminder()])
    deck.choose('later')
    clock.advance(WINDOW_MS)
    await flush()
    deck.promote('suggestion:21')
    expect(ids(deck)).toEqual(['signal:77'])
  })
})
