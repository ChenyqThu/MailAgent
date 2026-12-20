// @vitest-environment happy-dom
//
// 产品牌堆实例（阶段 1B 契约 2.7）：StrictMode 下只有一个活着的实例；卸载时窗口里的作答只交出一次；
// 牌堆释放后的失败出全局提示；已交出、还没刷新的卡不进新牌堆。

import { StrictMode, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { withoutHandedOver } from '@shared/components/matters/decisions/decisionActions'
import { useProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionDeckStore, DecisionListData } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'

import { answerDto, listData, reminderDto, reviewDto } from '../../../shared/decisions/fixtures'

const { lifecycle } = vi.hoisted(() => ({
  lifecycle: { created: 0, disposed: 0 }
}))

vi.mock('@shared/decisions/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('@shared/decisions/store')>()
  return {
    ...real,
    createDecisionDeckStore: (...args: Parameters<typeof real.createDecisionDeckStore>) => {
      const store = real.createDecisionDeckStore(...args)
      lifecycle.created += 1
      const dispose = store.dispose
      return {
        ...store,
        dispose() {
          lifecycle.disposed += 1
          dispose()
        }
      }
    }
  }
})

await i18n.changeLanguage('zh-CN')

const fetchMock = vi.fn<typeof fetch>()
let decisions: DecisionListData
let acceptReply: () => Promise<Response>
/** 设了就让读模型的请求等它，回来时取当时的 decisions */
let holdDecisions: Promise<void> | null = null

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function acceptCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/updates/41/accept'))
    .length
}

function decisionCalls(): number {
  return fetchMock.mock.calls.filter(([input]) =>
    new URL(String(input)).pathname.endsWith('/decisions')
  ).length
}

function wrapper(client: QueryClient, strict = false) {
  return function Wrapper({ children }: { children: ReactNode }): React.JSX.Element {
    const tree = <QueryClientProvider client={client}>{children}</QueryClientProvider>
    return strict ? <StrictMode>{tree}</StrictMode> : tree
  }
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function mountDeck(client: QueryClient, strict = false) {
  return renderHook(() => useProductDeck({}, () => {}), { wrapper: wrapper(client, strict) })
}

function queueIds(store: DecisionDeckStore | null): string[] {
  return store?.getState().queue.map((e) => e.card.id) ?? []
}

beforeEach(() => {
  lifecycle.created = 0
  lifecycle.disposed = 0
  holdDecisions = null
  decisions = listData([reviewDto, reminderDto])
  acceptReply = () => Promise.resolve(json({ status: 'success', data: { matter: null } }))
  fetchMock.mockReset()
  fetchMock.mockImplementation((input) => {
    const url = String(input)
    if (new URL(url).pathname.endsWith('/decisions')) {
      return (holdDecisions ?? Promise.resolve()).then(() =>
        json({ status: 'success', data: decisions })
      )
    }
    if (url.endsWith('/accept')) return acceptReply()
    return Promise.resolve(json({ status: 'success', data: {} }))
  })
  vi.stubGlobal('fetch', fetchMock)
  useToastStore.setState({ items: [] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useProductDeck', () => {
  test('StrictMode 下挂载两次：只有一个活着的实例，窗口里的作答只交出一次', async () => {
    const { result, unmount } = mountDeck(newClient(), true)
    await waitFor(() =>
      expect(queueIds(result.current.store)).toEqual(['proposal:41', 'signal:77'])
    )
    expect(lifecycle.created - lifecycle.disposed).toBe(1)

    act(() => result.current.store!.choose('accept'))
    expect(queueIds(result.current.store)).toEqual(['signal:77'])
    // 撤销窗口还没过：没有交出
    expect(acceptCalls()).toBe(0)

    unmount()
    expect(lifecycle.created - lifecycle.disposed).toBe(0)
    await waitFor(() => expect(acceptCalls()).toBe(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(acceptCalls()).toBe(1)
  })

  test('牌堆释放后出口失败：出全局提示，文案沿用 failedMessage', async () => {
    acceptReply = () =>
      Promise.resolve(
        json({ status: 'error', error: { code: 'E_INTERNAL', message: 'boom' } }, 500)
      )
    const { result, unmount } = mountDeck(newClient())
    await waitFor(() => expect(queueIds(result.current.store)).toContain('proposal:41'))
    act(() => result.current.store!.choose('accept'))
    unmount()
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0]!.title).toMatch(
      /^「截止顺延到下周二，加上法务干系人」没有成功：/
    )
  })

  test('已交出、还没刷新的卡不进新牌堆；刷新后读模型里也没有了', async () => {
    let finish!: (r: Response) => void
    acceptReply = () => new Promise<Response>((r) => (finish = r))
    const client = newClient()
    const first = mountDeck(client)
    await waitFor(() => expect(queueIds(first.result.current.store)).toContain('proposal:41'))
    act(() => first.result.current.store!.choose('accept'))
    first.unmount()
    await waitFor(() => expect(acceptCalls()).toBe(1))

    // 换页：新牌堆拿到的读模型里还有这张卡（服务端还没处理完）
    const second = mountDeck(client)
    await waitFor(() => expect(queueIds(second.result.current.store)).toEqual(['signal:77']))

    decisions = listData([reminderDto])
    await act(async () => finish(json({ status: 'success', data: { matter: null } })))
    await waitFor(() =>
      expect(client.getQueryData<DecisionListData>(qk.decisions.list({}))?.items).toHaveLength(1)
    )
    await waitFor(() =>
      expect(withoutHandedOver([toDecisionCard(reviewDto, i18n.t)])).toHaveLength(1)
    )
    expect(queueIds(second.result.current.store)).toEqual(['signal:77'])
  })

  test('派发卡回答成功、刷新后读模型里没有它；之后同一个 dispatch:{id} 带着新问题回来：牌堆显示新问题', async () => {
    decisions = listData([answerDto, reminderDto])
    const { result } = mountDeck(newClient())
    await waitFor(() => expect(queueIds(result.current.store)).toEqual(['dispatch:5', 'signal:77']))
    const store = result.current.store!
    store.setTiming({ answerDelayMs: 0 })

    decisions = listData([reminderDto])
    act(() => store.choose('reply-0'))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).endsWith('/item-dispatches/5/answer')
        )
      ).toHaveLength(1)
    )
    await waitFor(() => expect(store.getState().pending.map((p) => p.phase)).toEqual(['done']))
    await waitFor(() => expect(result.current.queue.cards.map((c) => c.id)).toEqual(['signal:77']))

    decisions = listData([
      reminderDto,
      { ...answerDto, answer: { ...answerDto.answer!, question: '那周末的数据要不要单列' } }
    ])
    act(() => result.current.onRetry())
    await waitFor(() => expect(queueIds(store)).toEqual(['signal:77', 'dispatch:5']))
    expect(store.getState().queue[1]!.card.context).toEqual(['那周末的数据要不要单列'])
  })

  test('作答成功后读模型仍列着这张卡（后端还没变或刷新失败）：同一副牌里不重新出现', async () => {
    const withMatterTitle = (title: string): DecisionListData =>
      listData([reviewDto, { ...reminderDto, matter: { ...reminderDto.matter!, title } }])
    const client = newClient()
    const { result } = mountDeck(client)
    await waitFor(() => expect(queueIds(result.current.store)).toContain('proposal:41'))
    const store = result.current.store!
    store.setTiming({ answerDelayMs: 0 })

    // 作答后的那次读模型刷新先挂住
    let release!: () => void
    holdDecisions = new Promise<void>((r) => (release = r))
    const before = decisionCalls()
    act(() => store.choose('accept'))
    await waitFor(() => expect(store.getState().pending.map((p) => p.phase)).toEqual(['done']))
    await waitFor(() => expect(decisionCalls()).toBe(before + 1))

    // 刷新还没回来时，别的原因让查询结果变了一次（卡片仍在读模型里，但还处于「已交出」）
    act(() => client.setQueryData(qk.decisions.list({}), withMatterTitle('别处改了标题')))
    await waitFor(() =>
      expect(store.getState().queue.find((e) => e.card.id === 'signal:77')?.card.title).toBe(
        '别处改了标题'
      )
    )
    expect(withoutHandedOver([toDecisionCard(reviewDto, i18n.t)])).toHaveLength(0)
    expect(queueIds(store)).toEqual(['signal:77'])

    holdDecisions = null
    await act(async () => release())
    await waitFor(() =>
      expect(withoutHandedOver([toDecisionCard(reviewDto, i18n.t)])).toHaveLength(1)
    )

    // 已交出的标记放行之后，读模型仍列着这张卡
    decisions = withMatterTitle('再改一次')
    act(() => result.current.onRetry())
    await waitFor(() =>
      expect(store.getState().queue.find((e) => e.card.id === 'signal:77')?.card.title).toBe(
        '再改一次'
      )
    )
    expect(queueIds(store)).toEqual(['signal:77'])
  })

  test('第三个参数是 matter：牌面按事项页出选项；缺省是「今天」页', async () => {
    const onMatter = renderHook(() => useProductDeck({ matter: 'MAT-0031' }, () => {}, 'matter'), {
      wrapper: wrapper(newClient())
    })
    await waitFor(() => expect(queueIds(onMatter.result.current.store)).toContain('signal:77'))
    const reminder = onMatter.result.current
      .store!.getState()
      .queue.find((e) => e.card.id === 'signal:77')!
    expect(reminder.card.options.some((o) => o.role === 'open')).toBe(false)

    const today = mountDeck(newClient())
    await waitFor(() => expect(queueIds(today.result.current.store)).toContain('signal:77'))
    const same = today.result.current
      .store!.getState()
      .queue.find((e) => e.card.id === 'signal:77')!
    expect(same.card.options.some((o) => o.role === 'open')).toBe(true)
  })

  test('「重试」重新请求读模型', async () => {
    const { result } = mountDeck(newClient())
    await waitFor(() => expect(result.current.store).not.toBeNull())
    const before = fetchMock.mock.calls.length
    act(() => result.current.onRetry())
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(before + 1))
  })
})
