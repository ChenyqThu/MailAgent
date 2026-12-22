// @vitest-environment happy-dom
//
// 「看了什么」展开的内容：三行来源说明，和今天的简报（阶段 2 契约 10.4、10.8）—— 计数和「已并入」、
// 展开就算看过、「打开」三种类型的动作、不抢焦点、来自接口的文字按纯文本。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { BriefData, BriefEntryDto } from '@shared/api/assistant'
import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'

const { getBrief, markBriefSeen, toastInfo } = vi.hoisted(() => ({
  getBrief: vi.fn(),
  markBriefSeen: vi.fn(),
  toastInfo: vi.fn()
}))

vi.mock('@shared/api/assistant', () => ({ getBrief, markBriefSeen }))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastInfo
}))

const { TodayLooked } = await import('@shared/components/today/assistant/TodayLooked')

await i18n.changeLanguage('zh-CN')

const SUGGESTION: BriefEntryDto = {
  type: 'suggestion',
  ref: 'suggestion:21',
  title: '确认交换机到货时间',
  next_step: '回信问能否提前到周一',
  matter_public_id: 'MAT-0012',
  matter_title: '机房改造',
  matter_builtin: null,
  due_at_ms: null,
  urgency: 'now'
}
const DECISION: BriefEntryDto = {
  type: 'decision',
  ref: 'proposal:77',
  title: '补充验收人名单',
  next_step: null,
  matter_public_id: 'MAT-0012',
  matter_title: '机房改造',
  matter_builtin: null,
  due_at_ms: null,
  urgency: null
}
const DUE: BriefEntryDto = {
  type: 'due',
  ref: 'item:MAT-0003:5',
  title: '提交采购申请',
  next_step: null,
  matter_public_id: 'MAT-0003',
  matter_title: '办公室搬迁',
  matter_builtin: null,
  due_at_ms: 1_766_000_000_000,
  urgency: null
}

function brief(patch: Partial<BriefData> = {}): BriefData {
  return {
    local_day: '2026-12-21',
    run_id: 5,
    generated_at_ms: 1_766_000_000_000,
    seen_at_ms: null,
    counts: {
      decisions_waiting: 3,
      suggestions_open: 4,
      due_today: 2,
      overdue: 1,
      deferred: 0
    },
    top: [SUGGESTION, DECISION, DUE],
    ...patch
  }
}

function fakeDeck(cardIds: string[], inQueue = cardIds) {
  const promote = vi.fn()
  const deck = {
    store: {
      promote,
      getState: () => ({ queue: inQueue.map((id) => ({ card: { id } })) })
    },
    queue: { cards: cardIds.map((id) => ({ id })) },
    onOpen: vi.fn(),
    onRetry: vi.fn()
  } as unknown as ProductDeck
  return { deck, promote }
}

const LOOKED = {
  sinceMs: 0,
  email: { seen: 31, tasks: 3, attached: 9 },
  teams: { seen: 8, tasks: 0, attached: 0 }
}

let client: QueryClient
const onOpenMatter = vi.fn()

function mount(
  options: Partial<Pick<Parameters<typeof TodayLooked>[0], 'deck' | 'looked' | 'meetings'>> = {}
) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const deckRoot = { current: null as HTMLDivElement | null }
  return render(
    <QueryClientProvider client={client}>
      <button type="button" data-testid="outside">
        外面
      </button>
      <TodayLooked
        looked={LOOKED}
        meetings={{ total: 4, left: 3 }}
        deck={fakeDeck(['suggestion:21', 'proposal:77']).deck}
        deckRootRef={deckRoot}
        onOpenMatter={onOpenMatter}
        {...options}
      />
      <div
        ref={(el) => {
          deckRoot.current = el
        }}
      >
        <div data-deck="" tabIndex={-1} data-testid="deck" />
      </div>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  markBriefSeen.mockResolvedValue({ seen_at_ms: 1_766_000_200_000 })
})
afterEach(cleanup)

describe('来源说明', () => {
  const lines = (): string[] =>
    [...document.querySelectorAll('dl > div')].map((el) => el.textContent ?? '')

  test('邮件、Teams、日程各一行', () => {
    getBrief.mockReturnValue(new Promise(() => undefined))
    mount()
    expect(lines()).toEqual([
      '邮件3 件成了任务，9 件归进事项，其余 19 件不用管',
      'Teams8 件都不用管',
      '日程1 场开完了，还剩 3 场'
    ])
  })

  test('没读出来的那几行说没有读出来，不说成 0', () => {
    getBrief.mockReturnValue(new Promise(() => undefined))
    mount({ looked: null, meetings: null })
    expect(lines()).toEqual(['邮件没有读出来', 'Teams没有读出来', '日程没有读出来'])
  })
})

describe('今天的简报', () => {
  test('标题、计数、最多三行重点', async () => {
    getBrief.mockResolvedValue(brief({ top: [SUGGESTION, DECISION, DUE, { ...DUE, ref: 'x' }] }))
    mount()
    expect(await screen.findByText('今天的简报')).toBeTruthy()
    expect(screen.getByText('需要我 3 件 · 助手建议 4 条 · 今天到期 2 件')).toBeTruthy()
    expect(screen.queryByText(/已并入/)).toBeNull()
    const rows = screen.getAllByTestId('brief-row')
    expect(rows).toHaveLength(3)
    expect(within(rows[0]!).getByText('确认交换机到货时间')).toBeTruthy()
    expect(within(rows[0]!).getByText(/回信问能否提前到周一/)).toBeTruthy()
  })

  test('延后数大于 0 才出「已并入」', async () => {
    getBrief.mockResolvedValue(brief({ counts: { ...brief().counts!, deferred: 2 } }))
    mount()
    expect(await screen.findByText('另有 2 件提醒没有单独通知，已并入')).toBeTruthy()
  })

  test('今天还没有简报、或者读不出来：只有三行来源说明', async () => {
    getBrief.mockResolvedValue(brief({ run_id: null, counts: null, top: [] }))
    mount()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.queryByTestId('today-brief')).toBeNull()
    expect(markBriefSeen).not.toHaveBeenCalled()
    cleanup()
    getBrief.mockRejectedValue(new Error('down'))
    mount()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.queryByTestId('today-brief')).toBeNull()
  })

  test('展开就记为看过：带这份简报的编号，只记一次', async () => {
    getBrief.mockResolvedValue(brief())
    mount()
    await waitFor(() => expect(markBriefSeen).toHaveBeenCalledTimes(1))
    expect(markBriefSeen.mock.calls[0]![0]).toBe(5)
    await waitFor(() =>
      expect(client.getQueryData<BriefData>(qk.assistant.brief())?.seen_at_ms).toBe(
        1_766_000_200_000
      )
    )
    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.assistant.brief() })
    })
    expect(markBriefSeen).toHaveBeenCalledTimes(1)
  })

  test('看过的不再记；没记上时内容照常显示', async () => {
    getBrief.mockResolvedValue(brief({ seen_at_ms: 1 }))
    mount()
    await screen.findByText('今天的简报')
    expect(markBriefSeen).not.toHaveBeenCalled()
    cleanup()
    getBrief.mockResolvedValue(brief())
    markBriefSeen.mockRejectedValue(new Error('boom'))
    mount()
    await waitFor(() => expect(markBriefSeen).toHaveBeenCalledTimes(1))
    expect(screen.getAllByTestId('brief-row')).toHaveLength(3)
  })

  test('数据到达不移动焦点', async () => {
    getBrief.mockResolvedValue(brief())
    mount()
    screen.getByTestId('outside').focus()
    await screen.findByText('今天的简报')
    expect(document.activeElement).toBe(screen.getByTestId('outside'))
  })
})

describe('打开', () => {
  test('建议：把那张卡提到牌堆最前（带队列里的那张作 fallback），焦点进牌堆', async () => {
    const { deck, promote } = fakeDeck(['suggestion:21', 'proposal:77'])
    getBrief.mockResolvedValue(brief())
    mount({ deck })
    const rows = await screen.findAllByTestId('brief-row')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: '打开' }))
    expect(promote).toHaveBeenCalledTimes(1)
    expect(promote.mock.calls[0]![0]).toBe('suggestion:21')
    expect(promote.mock.calls[0]![1]).toBe(deck.queue.cards[0])
    expect(document.activeElement).toBe(screen.getByTestId('deck'))
    expect(toastInfo).not.toHaveBeenCalled()
  })

  test('决策卡：同样提到牌堆最前', async () => {
    const { deck, promote } = fakeDeck(['suggestion:21', 'proposal:77'])
    getBrief.mockResolvedValue(brief())
    mount({ deck })
    const rows = await screen.findAllByTestId('brief-row')
    fireEvent.click(within(rows[1]!).getByRole('button', { name: '打开' }))
    expect(promote).toHaveBeenCalledWith('proposal:77', deck.queue.cards[1])
    expect(document.activeElement).toBe(screen.getByTestId('deck'))
  })

  test('队列缓存里没有这张卡：不调 promote，提示已经处理或放到了稍后，焦点不动', async () => {
    const { deck, promote } = fakeDeck(['proposal:77'])
    getBrief.mockResolvedValue(brief())
    mount({ deck })
    const rows = await screen.findAllByTestId('brief-row')
    screen.getByTestId('outside').focus()
    fireEvent.click(within(rows[0]!).getByRole('button', { name: '打开' }))
    expect(promote).not.toHaveBeenCalled()
    expect(toastInfo).toHaveBeenCalledWith('这条已经处理或放到了稍后')
    expect(document.activeElement).toBe(screen.getByTestId('outside'))
  })

  test('牌堆没有接下这张卡时同样提示，不移焦点', async () => {
    const { deck, promote } = fakeDeck(['suggestion:21'], [])
    getBrief.mockResolvedValue(brief())
    mount({ deck })
    const rows = await screen.findAllByTestId('brief-row')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: '打开' }))
    expect(promote).toHaveBeenCalledTimes(1)
    expect(toastInfo).toHaveBeenCalledWith('这条已经处理或放到了稍后')
    expect(document.activeElement).not.toBe(screen.getByTestId('deck'))
  })

  test('到期：打开对应的事项，不碰牌堆', async () => {
    const { deck, promote } = fakeDeck(['suggestion:21', 'proposal:77'])
    getBrief.mockResolvedValue(brief())
    mount({ deck })
    const rows = await screen.findAllByTestId('brief-row')
    fireEvent.click(within(rows[2]!).getByRole('button', { name: '打开' }))
    expect(onOpenMatter).toHaveBeenCalledWith('MAT-0003')
    expect(promote).not.toHaveBeenCalled()
  })
})

test('收集箱里的条目，事项名用本地化的名字', async () => {
  getBrief.mockResolvedValue(
    brief({ top: [{ ...SUGGESTION, matter_title: 'Inbox', matter_builtin: 'inbox' }] })
  )
  mount()
  expect((await screen.findByTestId('brief-row')).textContent).toContain('收集箱 · 下一步')
})

describe('纯文本', () => {
  test('标题、下一步、事项名里的标签按文字显示，不渲染成链接', async () => {
    getBrief.mockResolvedValue(
      brief({
        top: [
          {
            ...SUGGESTION,
            title: '<a href="https://example.test/x">点我</a>',
            next_step: '<b>加粗</b>',
            matter_title: '<img src=x>'
          }
        ]
      })
    )
    mount()
    const row = await screen.findByTestId('brief-row')
    expect(row.textContent).toContain('<a href="https://example.test/x">点我</a>')
    expect(row.textContent).toContain('<img src=x> · 下一步：<b>加粗</b>')
    expect(row.querySelector('a, b, img')).toBeNull()
  })
})
