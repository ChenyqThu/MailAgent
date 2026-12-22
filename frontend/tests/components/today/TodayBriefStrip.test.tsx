// @vitest-environment happy-dom
//
// 「今天」页的简报条（阶段 2 契约 10.4、10.8）：六种情形、计数和「已并入」、三种状态说明、
// 收起和展开、「打开」三种类型的动作、不抢焦点、减少动效、来自接口的文字按纯文本。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { BriefData, BriefEntryDto, ProactiveStatusData } from '@shared/api/assistant'
import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'

const { getBrief, getProactiveStatus, markBriefSeen, toastFailure, toastInfo, motionState } =
  vi.hoisted(() => ({
    getBrief: vi.fn(),
    getProactiveStatus: vi.fn(),
    markBriefSeen: vi.fn(),
    toastFailure: vi.fn(),
    toastInfo: vi.fn(),
    motionState: { reduce: true }
  }))

vi.mock('@shared/api/assistant', () => ({ getBrief, getProactiveStatus, markBriefSeen }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastInfo
}))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => motionState.reduce }))

const { TodayBriefStrip } = await import('@shared/components/today/assistant/TodayBriefStrip')

await i18n.changeLanguage('zh-CN')

function status(patch: Partial<ProactiveStatusData> = {}): ProactiveStatusData {
  return {
    paused: false,
    timezone: 'America/Los_Angeles',
    local_day: '2026-12-21',
    zone: 'work',
    budget: { limit_usd: 20, spent_usd: 1.2, blocked: false, fallback_charged_calls: 0 },
    notifications: { limit: 6, sent: 1 },
    triage: {
      queued: 0,
      failed_today: 0,
      last_run_at_ms: null,
      last_status: null,
      last_error_code: null
    },
    brief: { run_id: null, generated_at_ms: null },
    next_check_in_at_ms: null,
    task_budget: { limit_usd: 30, spent_usd: 0 },
    ...patch
  }
}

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

let dayCounter = 0
/** 每个用例用不同的本地日：「同一天只播一次」的记录是模块级的，不能串到别的用例 */
function brief(patch: Partial<BriefData> = {}): BriefData {
  dayCounter += 1
  return {
    local_day: `2026-12-${String(dayCounter).padStart(2, '0')}`,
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

const NO_BRIEF: Partial<BriefData> = {
  run_id: null,
  generated_at_ms: null,
  counts: null,
  top: []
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

let client: QueryClient
const onOpenMatter = vi.fn()
const onOpenSettings = vi.fn()

function mount(options: { deck?: ProductDeck; withDeckRoot?: boolean } = {}) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const deckRoot = { current: null as HTMLDivElement | null }
  const deck = options.deck ?? fakeDeck(['suggestion:21', 'proposal:77']).deck
  const view = render(
    <QueryClientProvider client={client}>
      <button type="button" data-testid="outside">
        外面
      </button>
      <TodayBriefStrip
        deck={deck}
        deckRootRef={deckRoot}
        onOpenMatter={onOpenMatter}
        onOpenSettings={onOpenSettings}
      />
      <div
        data-testid="deck-root"
        ref={(el) => {
          deckRoot.current = el
        }}
      >
        <div data-deck="" tabIndex={-1} data-testid="deck" />
      </div>
    </QueryClientProvider>
  )
  return view
}

const strip = () => screen.queryByTestId('today-brief-strip')
const settled = () => waitFor(() => expect(client.isFetching()).toBe(0))

beforeEach(() => {
  vi.clearAllMocks()
  motionState.reduce = true
  getProactiveStatus.mockResolvedValue(status())
})
afterEach(cleanup)

describe('六种情形', () => {
  test('暂停：一行说明和「去设置」，即使今天有简报', async () => {
    getProactiveStatus.mockResolvedValue(status({ paused: true }))
    getBrief.mockResolvedValue(brief())
    mount()
    expect(await screen.findByText('助手主动功能已暂停')).toBeTruthy()
    expect(screen.queryByText('今天的简报')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '去设置' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  test('今天还没有简报、没有状态问题：不显示', async () => {
    getBrief.mockResolvedValue(brief(NO_BRIEF))
    mount()
    await settled()
    expect(getBrief).toHaveBeenCalled()
    expect(strip()).toBeNull()
  })

  test('今天还没有简报、有状态问题：一行状态说明带「去设置」', async () => {
    getBrief.mockResolvedValue(brief(NO_BRIEF))
    getProactiveStatus.mockResolvedValue(
      status({
        budget: { limit_usd: 20, spent_usd: 20, blocked: true, fallback_charged_calls: 0 },
        triage: {
          queued: 7,
          failed_today: 0,
          last_run_at_ms: null,
          last_status: 'blocked',
          last_error_code: null
        }
      })
    )
    mount()
    expect(await screen.findByText('今天的主动预算已用完（$20.00），7 条消息明天继续')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '去设置' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  test('有简报、没收起：标题、计数、最多三行重点和「收起」', async () => {
    getBrief.mockResolvedValue(brief({ top: [SUGGESTION, DECISION, DUE, { ...DUE, ref: 'x' }] }))
    mount()
    expect(await screen.findByText('今天的简报')).toBeTruthy()
    expect(screen.getByText('需要我 3 件 · 助手建议 4 条 · 今天到期 2 件')).toBeTruthy()
    const rows = screen.getAllByTestId('brief-row')
    expect(rows).toHaveLength(3)
    expect(within(rows[0]!).getByText('确认交换机到货时间')).toBeTruthy()
    expect(within(rows[0]!).getByText(/回信问能否提前到周一/)).toBeTruthy()
    expect(within(rows[0]!).getByRole('button', { name: '打开' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
  })

  test('有简报、已收起：一行摘要，点击展开且不发请求', async () => {
    getBrief.mockResolvedValue(brief({ seen_at_ms: 1_766_000_100_000 }))
    mount()
    const summary = await screen.findByRole('button', {
      name: /今天的简报：需要我 3 件 · 助手建议 4 条 · 今天到期 2 件/
    })
    expect(screen.queryByTestId('brief-row')).toBeNull()
    const briefCalls = getBrief.mock.calls.length

    fireEvent.click(summary)
    expect(await screen.findAllByTestId('brief-row')).toHaveLength(3)
    expect(getBrief).toHaveBeenCalledTimes(briefCalls)
    expect(markBriefSeen).not.toHaveBeenCalled()
  })

  test('读取失败：不显示', async () => {
    getBrief.mockRejectedValue(new Error('down'))
    mount()
    await settled()
    expect(strip()).toBeNull()
  })

  test('状态读不出来时简报照常显示', async () => {
    getProactiveStatus.mockRejectedValue(new Error('down'))
    getBrief.mockResolvedValue(brief())
    mount()
    expect(await screen.findByText('今天的简报')).toBeTruthy()
  })
})

describe('计数行和状态说明', () => {
  test('延后数大于 0 才出「已并入」', async () => {
    getBrief.mockResolvedValue(
      brief({
        counts: {
          decisions_waiting: 1,
          suggestions_open: 0,
          due_today: 0,
          overdue: 0,
          deferred: 2
        }
      })
    )
    mount()
    expect(await screen.findByText('另有 2 件提醒没有单独通知，已并入')).toBeTruthy()
  })

  test('延后数为 0 时没有「已并入」', async () => {
    getBrief.mockResolvedValue(brief())
    mount()
    await screen.findByText('今天的简报')
    expect(screen.queryByText(/已并入/)).toBeNull()
  })

  test('分诊失败：说明失败次数，错误码按纯文本、等宽小字附在后面', async () => {
    getBrief.mockResolvedValue(brief(NO_BRIEF))
    getProactiveStatus.mockResolvedValue(
      status({
        triage: {
          queued: 2,
          failed_today: 3,
          last_run_at_ms: 1,
          last_status: 'failed',
          last_error_code: 'E_UPSTREAM'
        }
      })
    )
    mount()
    const line = await screen.findByText(/分诊失败 3 次，稍后重试/)
    const code = within(line).getByText('E_UPSTREAM')
    expect(code.tagName).toBe('CODE')
    expect(code.className).toContain('font-mono')
  })

  test('分诊失败但最近一次不是失败：不附错误码', async () => {
    getBrief.mockResolvedValue(brief(NO_BRIEF))
    getProactiveStatus.mockResolvedValue(
      status({
        triage: {
          queued: 0,
          failed_today: 1,
          last_run_at_ms: 1,
          last_status: 'ok',
          last_error_code: 'E_OLD'
        }
      })
    )
    mount()
    await screen.findByText(/分诊失败 1 次，稍后重试/)
    expect(screen.queryByText('E_OLD')).toBeNull()
  })

  test('有简报时状态说明放在计数下面，没有「去设置」按钮', async () => {
    getBrief.mockResolvedValue(brief())
    getProactiveStatus.mockResolvedValue(
      status({
        budget: { limit_usd: 20, spent_usd: 20, blocked: true, fallback_charged_calls: 0 },
        triage: {
          queued: 4,
          failed_today: 0,
          last_run_at_ms: null,
          last_status: null,
          last_error_code: null
        }
      })
    )
    mount()
    await screen.findByText('今天的简报')
    expect(await screen.findByTestId('brief-issues')).toBeTruthy()
    expect(screen.getByText('今天的主动预算已用完（$20.00），4 条消息明天继续')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '去设置' })).toBeNull()
  })
})

describe('收起', () => {
  test('调 markBriefSeen 带这份简报的编号，成功后变成摘要，同一天不再自动展开', async () => {
    getBrief.mockResolvedValue(brief())
    markBriefSeen.mockResolvedValue({ seen_at_ms: 1_766_000_200_000 })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '收起' }))
    await waitFor(() => expect(markBriefSeen).toHaveBeenCalledTimes(1))
    expect(markBriefSeen.mock.calls[0]![0]).toBe(5)

    await screen.findByRole('button', { name: /今天的简报：需要我/ })
    expect(screen.queryByTestId('brief-row')).toBeNull()
    expect(client.getQueryData<BriefData>(qk.assistant.brief())?.seen_at_ms).toBe(1_766_000_200_000)

    // 窗口聚焦等原因重新读到同一份已收起的简报：仍是摘要
    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.assistant.brief() })
    })
    expect(screen.queryByTestId('brief-row')).toBeNull()
  })

  test('收起失败时仍是展开，并提示失败', async () => {
    getBrief.mockResolvedValue(brief())
    markBriefSeen.mockRejectedValue(new Error('boom'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '收起' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能收起简报')
    expect(screen.getAllByTestId('brief-row')).toHaveLength(3)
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

describe('焦点和动效', () => {
  test('数据到达不移动焦点', async () => {
    getBrief.mockResolvedValue(brief())
    mount()
    const outside = screen.getByTestId('outside')
    outside.focus()
    await screen.findByText('今天的简报')
    expect(document.activeElement).toBe(outside)

    // 轮询或聚焦重取到新内容时也一样
    getBrief.mockResolvedValue(brief({ top: [DUE] }))
    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.assistant.brief() })
    })
    expect(document.activeElement).toBe(outside)
  })

  test('减少动效：重点行没有位移', async () => {
    motionState.reduce = true
    getBrief.mockResolvedValue(brief())
    mount()
    const rows = await screen.findAllByTestId('brief-row')
    for (const row of rows) expect(row.style.transform).not.toMatch(/translate/)
  })

  test('有动效：重点行第一次出现时带上移，同一天再次出现不再播', async () => {
    motionState.reduce = false
    getBrief.mockResolvedValue(brief())
    // 行一挂上就带着起始位移，动画几帧内就会改掉它，所以边挂边记
    const risen = (): { stop: () => boolean } => {
      let seen = false
      const check = (): void => {
        for (const row of document.querySelectorAll<HTMLElement>('[data-testid=brief-row]')) {
          if (/translateY\(4px\)/.test(row.style.transform)) seen = true
        }
      }
      const observer = new MutationObserver(check)
      observer.observe(document.body, { subtree: true, childList: true, attributes: true })
      return {
        stop: () => {
          check()
          observer.disconnect()
          return seen
        }
      }
    }

    const first = risen()
    const view = mount()
    await screen.findAllByTestId('brief-row')
    expect(first.stop()).toBe(true)
    view.unmount()

    const second = risen()
    mount()
    await screen.findAllByTestId('brief-row')
    expect(second.stop()).toBe(false)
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
