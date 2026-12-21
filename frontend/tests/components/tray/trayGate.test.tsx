// @vitest-environment happy-dom
//
// 阶段 5 验收门（契约 6.3）：读模型能产出的六种卡（第六种是阶段 6 的确认关闭卡），每一种在托盘
// 弹窗的紧凑牌堆里，要么能完成作答并调到和「今天」页同一个出口、同样的参数，要么有一个「打开」
// 出口把主窗口带到能作答的地方。
// 安全线 S2：批准类卡在弹窗里只有「打开」，点了只发一条 tray:action，链接类型是 session。
//
// 出口（createDecisionActions）整体打桩成记录器；两边用同一个桩，比较调用的出口和参数。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import type {
  DecisionCardModel,
  DecisionDeckStore,
  DecisionItemDto
} from '../../../src/shared/decisions/types'
import i18n from '../../../src/shared/i18n'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import { useToastStore } from '../../../src/shared/state/toast'
import {
  answerDto,
  approveChatDto,
  approveRunDto,
  closeDto,
  reminderDto,
  reviewDto,
  startMatterDto,
  startTaskDto
} from '../../shared/decisions/fixtures'
import { installBackend, installIpc, removeIpc, type FakeIpc } from './trayHarness'

const { exits, stores } = vi.hoisted(() => ({
  exits: {
    answer: vi.fn(async () => ({ status: 'ok' as const })),
    setAside: vi.fn(async () => ({ status: 'ok' as const }))
  },
  stores: [] as DecisionDeckStore[]
}))

vi.mock('../../../src/shared/components/matters/decisions/decisionActions', async (orig) => ({
  ...(await orig<
    typeof import('../../../src/shared/components/matters/decisions/decisionActions')
  >()),
  createDecisionActions: () => exits
}))
vi.mock('../../../src/shared/decisions/store', async (orig) => {
  const real = await orig<typeof import('../../../src/shared/decisions/store')>()
  return {
    ...real,
    createDecisionDeckStore: (...args: Parameters<typeof real.createDecisionDeckStore>) => {
      const [input] = args
      const store = real.createDecisionDeckStore({
        ...input,
        timing: { ...input.timing, answerDelayMs: 0 }
      })
      stores.push(store)
      return store
    }
  }
})

const { useProductDeck } =
  await import('../../../src/shared/components/matters/decisions/useProductDeck')
const { TodayNeedsMe } = await import('../../../src/shared/components/today/workbench/TodayNeedsMe')
const { TrayNeedsMe } = await import('../../../src/electron/renderer/tray/TrayNeedsMe')

await i18n.changeLanguage('zh-CN')

const CARDS: Record<string, DecisionItemDto> = {
  review: reviewDto,
  reminder: reminderDto,
  answer: answerDto,
  approve: approveRunDto,
  start: startTaskDto,
  close: closeDto
}

function TodayHarness(): React.JSX.Element {
  const deck = useProductDeck({}, () => {}, 'today')
  const rootRef = useRef<HTMLDivElement | null>(null)
  return <TodayNeedsMe deck={deck} deckRootRef={rootRef} nowMs={Date.now()} />
}

type Surface = 'today' | 'tray'

async function mountSurface(surface: Surface, dto: DecisionItemDto): Promise<DecisionDeckStore> {
  const backend = installBackend()
  backend.setDecisions([dto])
  stores.length = 0
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <QueryClientProvider client={client}>
        {surface === 'today' ? (
          <TodayHarness />
        ) : (
          <TrayNeedsMe focusRequest={{ target: 'deck', seq: 0 }} onOpenMain={() => {}} />
        )}
      </QueryClientProvider>
    </SharedMotionContext.Provider>
  )
  await waitFor(() => expect(stores.at(-1)?.getState().queue).toHaveLength(1))
  return stores.at(-1)!
}

function frontCard(store: DecisionDeckStore): DecisionCardModel {
  return store.getState().queue[0]!.card
}

let ipc: FakeIpc

beforeEach(() => {
  __resetShortcutBus()
  exits.answer.mockClear()
  exits.setAside.mockClear()
  useToastStore.setState({ items: [] })
  ipc = installIpc()
})

afterEach(() => {
  cleanup()
  removeIpc()
  vi.unstubAllGlobals()
  __resetShortcutBus()
})

describe('验收门：六种卡在弹窗里的出口和「今天」页相同', () => {
  for (const [name, dto] of Object.entries(CARDS)) {
    test(`${name}：弹窗牌堆的选项集合等于「今天」页的`, async () => {
      const today = await mountSurface('today', dto)
      const todayOptions = frontCard(today).options.map((o) => [o.id, o.role, o.verb])
      cleanup()
      const tray = await mountSurface('tray', dto)
      expect(frontCard(tray).options.map((o) => [o.id, o.role, o.verb])).toEqual(todayOptions)
    })
  }

  for (const name of ['review', 'reminder', 'answer', 'start', 'close'] as const) {
    test(`${name}：每个作答类选项在两边调到同一个出口、同样的参数`, async () => {
      const dto = CARDS[name]!
      const probe = await mountSurface('today', dto)
      const optionIds = frontCard(probe)
        .options.filter((o) => o.role === 'commit' || o.role === 'later')
        .map((o) => o.id)
      expect(optionIds.length).toBeGreaterThan(0)
      cleanup()

      for (const optionId of optionIds) {
        const seen: unknown[][] = []
        for (const surface of ['today', 'tray'] as const) {
          exits.answer.mockClear()
          exits.setAside.mockClear()
          const store = await mountSurface(surface, dto)
          act(() => store.choose(optionId))
          await waitFor(() =>
            expect(exits.answer.mock.calls.length + exits.setAside.mock.calls.length).toBe(1)
          )
          seen.push([
            ...exits.answer.mock.calls.map((c) => ['answer', ...c]),
            ...exits.setAside.mock.calls.map((c) => ['setAside', ...c])
          ])
          cleanup()
        }
        expect(seen[1], `${name}/${optionId}`).toEqual(seen[0])
      }
    })
  }

  test('answer 卡带自由输入的作答：两边同样的备注参数', async () => {
    const seen: unknown[] = []
    for (const surface of ['today', 'tray'] as const) {
      exits.answer.mockClear()
      const store = await mountSurface(surface, answerDto)
      act(() => store.setEditing('note'))
      act(() => store.submitNote('先按门店汇总'))
      await waitFor(() => expect(exits.answer).toHaveBeenCalledTimes(1))
      seen.push(exits.answer.mock.calls[0])
      cleanup()
    }
    expect(seen[1]).toEqual(seen[0])
  })

  for (const dto of [approveRunDto, approveChatDto]) {
    test(`approve（${dto.id}）：只有「打开」，点了只发一条 tray:action，链接是会话`, async () => {
      const store = await mountSurface('tray', dto)
      const card = frontCard(store)
      expect(card.options.map((o) => o.role)).toEqual(['open'])

      const open = document.querySelector<HTMLButtonElement>(
        '[data-slot="0"] button[data-option="open"]'
      )
      expect(open).not.toBeNull()
      fireEvent.click(open!)

      expect(ipc.invoke).toHaveBeenCalledTimes(1)
      expect(ipc.invoke).toHaveBeenCalledWith('tray:action', {
        kind: 'openNotification',
        payload: { link: { type: 'session', sessionId: dto.answer_via.session_id } }
      })
      expect(exits.answer).not.toHaveBeenCalled()
      expect(exits.setAside).not.toHaveBeenCalled()
    })
  }

  test('approve 没有会话编号：不发 tray:action，用提示说找不到会话', async () => {
    const dto: DecisionItemDto = {
      ...approveRunDto,
      answer_via: { ...approveRunDto.answer_via, session_id: null }
    }
    await mountSurface('tray', dto)
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-slot="0"] button[data-option="open"]')!
    )
    expect(ipc.invoke).not.toHaveBeenCalled()
    expect(useToastStore.getState().items.map((i) => i.title)).toEqual([
      i18n.t('decisions.open.noSession')
    ])
  })

  test('其余五种的「打开」：有所属事项就发事项链接，且不带通知编号', async () => {
    for (const name of ['review', 'reminder', 'start', 'close'] as const) {
      ipc.invoke.mockClear()
      const dto = CARDS[name]!
      const store = await mountSurface('tray', dto)
      expect(
        frontCard(store).options.some((o) => o.id === 'open'),
        name
      ).toBe(true)
      // 「打开」在紧凑牌面上可能收在更多菜单里，所以走牌堆的出口；点击路径由 approve 的测试覆盖
      act(() => store.choose('open'))
      expect(ipc.invoke, name).toHaveBeenCalledTimes(1)
      const [channel, action] = ipc.invoke.mock.calls[0] as [string, Record<string, unknown>]
      expect(channel).toBe('tray:action')
      expect(action).toEqual({
        kind: 'openNotification',
        payload: { link: { type: 'matter', publicId: dto.answer_via.matter_public_id } }
      })
      expect('id' in action).toBe(false)
      cleanup()
    }
  })

  test('answer 卡没有「打开」，在牌面上作答', async () => {
    const store = await mountSurface('tray', answerDto)
    expect(frontCard(store).options.some((o) => o.role === 'open')).toBe(false)
  })

  test('新事项建议卡（没有所属事项）不出「打开」，只能在牌面上作答', async () => {
    const store = await mountSurface('tray', startMatterDto)
    expect(frontCard(store).options.some((o) => o.role === 'open')).toBe(false)
    expect(frontCard(store).options.some((o) => o.role === 'commit')).toBe(true)
  })
})
