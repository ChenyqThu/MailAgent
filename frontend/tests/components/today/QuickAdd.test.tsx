// @vitest-environment happy-dom
//
// 「今天」页的快速添加（阶段 2 契约 10.6、10.7、10.8）：按钮开合面板、提交和等待态、结果行的
// 「开始」、「全部开始」的汇总、回落提示、⌘↩ 和 Esc、焦点、键盘让路、减少动效、纯文本标题。

import { createRef, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { QuickAddData } from '@shared/api/assistant'
import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import type { DecisionItemDto } from '@shared/decisions/types'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { useTodaySection } from '@shared/state/today-section'

import { startMatterDto, startTaskDto } from '../../shared/decisions/fixtures'

const { quickAdd, startSuggestion, refreshMatter, toastFailure, toastSuccess, motionState } =
  vi.hoisted(() => ({
    quickAdd: vi.fn(),
    startSuggestion: vi.fn(),
    refreshMatter: vi.fn(),
    toastFailure: vi.fn(),
    toastSuccess: vi.fn(),
    motionState: { reduce: false }
  }))

vi.mock('@shared/api/assistant', () => ({ quickAdd, startSuggestion }))
vi.mock('@shared/components/matters/matterMutation', () => ({ refreshMatter }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastSuccess
}))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => motionState.reduce }))

const { QuickAddButton } = await import('@shared/components/today/assistant/QuickAddButton')
const { QuickAddPanel } = await import('@shared/components/today/assistant/QuickAddPanel')
const { useQuickAdd } = await import('@shared/components/today/assistant/quickAddStore')
const { useTodayShortcuts } = await import('@shared/components/today/useTodayShortcuts')
const { TodayNeedsMe } = await import('@shared/components/today/workbench/TodayNeedsMe')

await i18n.changeLanguage('zh-CN')

/** 快速添加建出的建议卡：来源都是快速添加，缺省落在已有事项、推荐「我来做」 */
function quickDto(id: number, patch: Partial<NonNullable<DecisionItemDto['start']>> = {}) {
  const base = patch.suggestion_kind === 'matter' ? startMatterDto : startTaskDto
  return {
    ...base,
    id: `suggestion:${id}`,
    answer_via: { ...base.answer_via, suggestion_id: id },
    source_ref: { table: 'matter_suggestion' as const, row_id: id },
    start: {
      ...base.start!,
      suggestion_id: id,
      found_by: 'quick_add' as const,
      source_kind: 'quick_add' as const,
      source_resource: null,
      why: null,
      next_step: null,
      urgency: 'later' as const,
      proposed_owner: 'me' as const,
      ...patch
    }
  } satisfies DecisionItemDto
}

function data(items: DecisionItemDto[], fallback = false): QuickAddData {
  return {
    run_id: 9,
    fallback,
    fallback_reason: fallback ? 'model_failed' : null,
    items
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let client: QueryClient

function mount() {
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <QuickAddButton />
      <QuickAddPanel />
    </QueryClientProvider>
  )
}

const toggle = () => screen.getByRole('button', { name: '快速添加' })
const input = () => screen.getByRole('textbox', { name: '要添加的事' }) as HTMLTextAreaElement
const submitButton = () => screen.getByRole('button', { name: /拆成任务|正在拆分/ })

function openPanel() {
  fireEvent.click(toggle())
  return input()
}

async function submitWith(text: string, result: QuickAddData) {
  quickAdd.mockResolvedValueOnce(result)
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.click(submitButton())
  await screen.findByTestId('quick-add-result')
}

beforeEach(() => {
  vi.clearAllMocks()
  motionState.reduce = true
  useQuickAdd.setState({ open: false, focusInput: false })
  refreshMatter.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('开合', () => {
  test('按钮打开面板、焦点进输入框，再点收起', async () => {
    mount()
    expect(screen.queryByTestId('quick-add-panel')).toBeNull()
    expect(toggle().getAttribute('aria-expanded')).toBe('false')

    const box = openPanel()
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(box.placeholder).toBe('一行一件事，或者直接写一段话')
    expect(document.activeElement).toBe(box)

    fireEvent.click(toggle())
    await waitFor(() => expect(screen.queryByTestId('quick-add-panel')).toBeNull())
  })

  test('面板已经开着时重新挂载（离开页面再回来）不抢焦点', () => {
    const first = mount()
    openPanel()
    first.unmount()
    mount()
    expect(screen.getByTestId('quick-add-panel')).toBeTruthy()
    expect(document.activeElement).not.toBe(input())
  })

  test('Esc 在输入框里收起面板，焦点回到按钮', async () => {
    mount()
    const box = openPanel()
    fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('quick-add-panel')).toBeNull())
    expect(document.activeElement).toBe(toggle())
  })
})

describe('提交', () => {
  test('等待时按钮进行中、输入框只读；返回后清空并出结果，刷新决策队列', async () => {
    mount()
    openPanel()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const pending = deferred<QuickAddData>()
    quickAdd.mockReturnValueOnce(pending.promise)

    fireEvent.change(input(), { target: { value: '跟进报价\n预约体检' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(quickAdd).toHaveBeenCalledTimes(1))
    expect(quickAdd.mock.calls[0]![0]).toBe('跟进报价\n预约体检')
    await waitFor(() => expect(submitButton().getAttribute('aria-busy')).toBe('true'))
    expect(submitButton().textContent).toContain('正在拆分')
    expect(input().readOnly).toBe(true)
    // 进行中再点不会再发一次。
    fireEvent.click(submitButton())
    expect(quickAdd).toHaveBeenCalledTimes(1)

    await act(async () => pending.resolve(data([quickDto(31), quickDto(32)])))

    await screen.findByTestId('quick-add-result')
    expect(input().value).toBe('')
    expect(input().readOnly).toBe(false)
    expect(screen.getAllByTestId('quick-add-row')).toHaveLength(2)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.decisions.all() })
  })

  test('空白内容不能提交', () => {
    mount()
    openPanel()
    fireEvent.change(input(), { target: { value: '   \n ' } })
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(input(), { key: 'Enter', metaKey: true })
    expect(quickAdd).not.toHaveBeenCalled()
  })

  test('⌘↩ 在输入框里提交，结果到达时焦点留在输入框', async () => {
    mount()
    const box = openPanel()
    quickAdd.mockResolvedValueOnce(data([quickDto(31)]))
    fireEvent.change(box, { target: { value: '跟进报价' } })

    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })

    await waitFor(() => expect(quickAdd).toHaveBeenCalledTimes(1))
    await screen.findByTestId('quick-add-result')
    expect(document.activeElement).toBe(box)
  })

  test('点按钮提交时焦点留在按钮上', async () => {
    mount()
    openPanel()
    quickAdd.mockResolvedValueOnce(data([quickDto(31)]))
    fireEvent.change(input(), { target: { value: '跟进报价' } })
    submitButton().focus()

    fireEvent.click(submitButton())
    await screen.findByTestId('quick-add-result')

    expect(document.activeElement).toBe(submitButton())
  })

  test('请求失败：提示失败，写好的内容还在，没有结果区', async () => {
    mount()
    openPanel()
    quickAdd.mockRejectedValueOnce(new Error('boom'))
    fireEvent.change(input(), { target: { value: '跟进报价' } })

    fireEvent.click(submitButton())

    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能拆成任务，写好的内容还在')
    expect(input().value).toBe('跟进报价')
    expect(screen.queryByTestId('quick-add-result')).toBeNull()
  })
})

describe('结果区', () => {
  test('每行一个标题和按推荐归属的「开始」；回落时顶部提示，平时没有', async () => {
    mount()
    openPanel()
    await submitWith(
      '两件事',
      data([
        quickDto(31, { title: '确认报价单' }),
        quickDto(32, {
          suggestion_kind: 'matter',
          title: '预订差旅',
          new_matter_title: '示例市出差',
          proposed_owner: 'agent'
        })
      ])
    )

    expect(screen.queryByTestId('quick-add-fallback')).toBeNull()
    const rows = screen.getAllByTestId('quick-add-row')
    expect(rows[0]!.textContent).toContain('确认报价单')
    expect(rows[0]!.textContent).toContain('门店网络升级')
    expect(rows[0]!.querySelector('button')!.textContent).toBe('我来做')
    expect(rows[1]!.textContent).toContain('新事项')
    expect(rows[1]!.textContent).toContain('示例市出差')
    expect(rows[1]!.querySelector('button')!.textContent).toBe('交给助手')

    await submitWith('整理发票', data([quickDto(33, { suggestion_kind: 'matter' })], true))
    expect(screen.getByTestId('quick-add-fallback').textContent).toBe('助手没能拆分，已按行拆开')
  })

  test('「开始」按推荐归属调接口，成功后变成「已开始」并禁用，刷新落点事项和主动状态', async () => {
    mount()
    openPanel()
    await submitWith('两件事', data([quickDto(31), quickDto(32, { proposed_owner: 'agent' })]))
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    startSuggestion.mockResolvedValue({ suggestion: { started_matter_public_id: 'MAT-0012' } })

    const [first, second] = screen.getAllByTestId('quick-add-row')
    fireEvent.click(second!.querySelector('button')!)

    await waitFor(() => expect(second!.querySelector('button')!.textContent).toBe('已开始'))
    expect(startSuggestion).toHaveBeenCalledWith(32, 'agent')
    expect((second!.querySelector('button') as HTMLButtonElement).disabled).toBe(true)
    expect((first!.querySelector('button') as HTMLButtonElement).disabled).toBe(false)
    expect(refreshMatter).toHaveBeenCalledWith(client, 'MAT-0012')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.assistant.status() })

    // 点过的行再点不会再发。
    fireEvent.click(second!.querySelector('button')!)
    expect(startSuggestion).toHaveBeenCalledTimes(1)
  })

  test('「开始」失败：提示失败，这一行还能再点', async () => {
    mount()
    openPanel()
    await submitWith('一件事', data([quickDto(31)]))
    startSuggestion.mockRejectedValueOnce(new Error('boom'))

    const button = screen.getByTestId('quick-add-row').querySelector('button')!
    fireEvent.click(button)

    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能开始这一件')
    expect(button.textContent).toBe('我来做')
    expect((button as HTMLButtonElement).disabled).toBe(false)
  })

  test('「全部开始」依次开始，一条失败不停，结束后汇总成功和失败的条数', async () => {
    mount()
    openPanel()
    await submitWith('三件事', data([quickDto(31), quickDto(32), quickDto(33)]))
    startSuggestion
      .mockResolvedValueOnce({ suggestion: { started_matter_public_id: 'MAT-0012' } })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ suggestion: { started_matter_public_id: 'MAT-0012' } })

    fireEvent.click(screen.getByRole('button', { name: '全部开始' }))

    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(startSuggestion.mock.calls.map((call) => call[0])).toEqual([31, 32, 33])
    expect(toastFailure.mock.calls[0]![0]).toMatchObject({
      title: '已开始 2 件，1 件没能开始',
      error: null
    })
    expect(toastSuccess).not.toHaveBeenCalled()
    const labels = screen
      .getAllByTestId('quick-add-row')
      .map((row) => row.querySelector('button')!.textContent)
    expect(labels).toEqual(['已开始', '我来做', '已开始'])
  })

  test('「全部开始」跳过已经开始的行，全部成功时提示开始了几件', async () => {
    mount()
    openPanel()
    await submitWith('三件事', data([quickDto(31), quickDto(32), quickDto(33)]))
    startSuggestion.mockResolvedValue({ suggestion: { started_matter_public_id: 'MAT-0012' } })
    fireEvent.click(screen.getAllByTestId('quick-add-row')[0]!.querySelector('button')!)
    await waitFor(() => expect(startSuggestion).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getAllByTestId('quick-add-row')[0]!.querySelector('button')!.textContent).toBe(
        '已开始'
      )
    )

    fireEvent.click(screen.getByRole('button', { name: '全部开始' }))

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('已开始 2 件'))
    expect(startSuggestion.mock.calls.map((call) => call[0])).toEqual([31, 32, 33])
    expect((screen.getByRole('button', { name: '全部开始' }) as HTMLButtonElement).disabled).toBe(
      true
    )
  })

  test('「完成」收起面板', async () => {
    mount()
    openPanel()
    await submitWith('一件事', data([quickDto(31)]))

    fireEvent.click(screen.getByRole('button', { name: '完成' }))

    await waitFor(() => expect(screen.queryByTestId('quick-add-panel')).toBeNull())
    expect(useQuickAdd.getState().open).toBe(false)
  })

  test('标题里带 <a href> 按文字显示，不生成链接', async () => {
    mount()
    openPanel()
    const title = '<a href="https://example.test/x">点这里</a> 确认报价'
    await submitWith('一件事', data([quickDto(31, { title })]))

    const row = screen.getByTestId('quick-add-row')
    expect(row.querySelector('a')).toBeNull()
    expect(row.textContent).toContain(title)
  })
})

/** 内联 transform 里的纵向位移（像素）；没有位移为 0 */
function offsetY(el: HTMLElement): number {
  const match = /translateY\((-?[\d.]+)px\)/.exec(el.style.transform)
  return match ? Number(match[1]) : 0
}

describe('动效', () => {
  test('减少动效时面板和结果行没有位移', async () => {
    motionState.reduce = true
    mount()
    openPanel()
    await submitWith('一件事', data([quickDto(31)]))

    expect(offsetY(screen.getByTestId('quick-add-panel'))).toBe(0)
    expect(offsetY(screen.getByTestId('quick-add-row'))).toBe(0)
  })

  test('平时结果行从下方进入（对照）', async () => {
    motionState.reduce = false
    mount()
    openPanel()
    await submitWith('一件事', data([quickDto(31)]))
    // 进入动画在 happy-dom 里会跑起来一点，只认「有向下的位移」
    expect(offsetY(screen.getByTestId('quick-add-row'))).toBeGreaterThan(0)
  })

  // happy-dom 不算布局，证不了高度真的在过渡；这里钉的是面板挂在折叠区里：收起时先留在
  // 不可交互的折叠区里走完过渡再卸载，牌堆跟着平移而不是跳位
  test('收起时面板留在折叠区里走完过渡再卸载，期间不可交互', async () => {
    motionState.reduce = false
    mount()
    openPanel()
    const region = () => screen.getByTestId('quick-add-panel').closest('[inert]')
    expect(region()).toBeNull()

    fireEvent.click(toggle())

    expect(screen.getByTestId('quick-add-panel')).toBeTruthy()
    expect(region()).not.toBeNull()
    await waitFor(() => expect(screen.queryByTestId('quick-add-panel')).toBeNull())
  })

  test('减少动效时收起直接卸载', () => {
    motionState.reduce = true
    mount()
    openPanel()
    fireEvent.click(toggle())
    expect(screen.queryByTestId('quick-add-panel')).toBeNull()
  })
})

describe('键盘让路', () => {
  const deck = { next: vi.fn(() => true), prev: vi.fn(() => true), pick: vi.fn(() => true) }

  function TodayKeys({ root }: { root: React.RefObject<HTMLDivElement | null> }): null {
    useTodayShortcuts({
      rootRef: root,
      openRowId: null,
      isWriting: () => false,
      onMove: vi.fn(),
      isReplyRow: () => false,
      onReplyDone: vi.fn()
    })
    return null
  }

  /** 牌堆的 J、K、数字键，绑在牌堆自己的区域上；和真实页面一样比「今天」的键晚注册 */
  function DeckKeys({ root }: { root: React.RefObject<HTMLDivElement | null> }): null {
    useKeymapShortcut('decisionsNext', deck.next, { root })
    useKeymapShortcut('decisionsPrev', deck.prev, { root })
    useKeymapShortcut('decisionsPick', deck.pick, { root })
    return null
  }

  function Page(): React.JSX.Element {
    const rootRef = useRef<HTMLDivElement>(null)
    const deckRef = useRef<HTMLDivElement>(null)
    return (
      <div ref={rootRef}>
        <TodayKeys root={rootRef} />
        <DeckKeys root={deckRef} />
        <section data-section="decide">
          <QuickAddButton />
          <QuickAddPanel />
          <div ref={deckRef}>
            <button type="button">牌</button>
          </div>
          <button type="button" data-today-row="row-1">
            行
          </button>
        </section>
      </div>
    )
  }

  beforeEach(() => {
    __resetShortcutBus()
    useTodaySection.setState({ section: 'decide', nonce: 0 })
  })

  test('焦点在输入框里按 J、K、数字键：牌堆和「今天」都不响应，焦点不动', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>
    )
    const box = openPanel()
    expect(document.activeElement).toBe(box)

    for (const key of ['j', 'k', '1', '2']) fireEvent.keyDown(box, { key })

    expect(deck.next).not.toHaveBeenCalled()
    expect(deck.prev).not.toHaveBeenCalled()
    expect(deck.pick).not.toHaveBeenCalled()
    expect(useTodaySection.getState().nonce).toBe(0)
    expect(document.activeElement).toBe(box)
  })

  test('对照：焦点在牌堆里按 J 归牌堆，在页面别处按数字键切节', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>
    )
    const card = screen.getByText('牌')
    card.focus()
    fireEvent.keyDown(card, { key: 'j' })
    expect(deck.next).toHaveBeenCalledTimes(1)

    const row = screen.getByText('行')
    row.focus()
    fireEvent.keyDown(row, { key: '2' })
    expect(useTodaySection.getState().nonce).toBe(1)
  })
})

describe('决策队列读不出来时', () => {
  test('整个读取失败且没有缓存：面板照样能展开、能提交', async () => {
    const deck = {
      store: null,
      queue: { isError: true, data: undefined, partial: false },
      onOpen: vi.fn(),
      onRetry: vi.fn()
    } as unknown as ProductDeck
    client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <QuickAddButton />
        <TodayNeedsMe deck={deck} deckRootRef={createRef<HTMLDivElement>()} nowMs={0} />
      </QueryClientProvider>
    )
    // 读取失败的提示还在，牌堆不在。
    expect(screen.getByText('需要你处理的事没有读出来')).toBeTruthy()
    expect(screen.queryByTestId('today-deck')).toBeNull()

    openPanel()
    await submitWith('跟进报价', data([quickDto(31)]))

    expect(quickAdd).toHaveBeenCalledTimes(1)
    expect(screen.getAllByTestId('quick-add-row')).toHaveLength(1)
  })
})
