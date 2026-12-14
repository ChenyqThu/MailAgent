// @vitest-environment happy-dom

/**
 * 「全部确认 / 全部忽略」（0812 dogfood P0 第二条：「一大堆关联只能一个一个关联，没有批量
 * 接口么」）。逐条钮保留，这里盯整批口本身：只送**未确认**的那些 id、执行期间禁用、
 * 结果如实说出「成了几条 / 跳过几条」。
 */

import { afterEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

import type { Matter, MatterResourceListItem } from '../../src/shared/api/types/matter'
import i18n from '../../src/shared/i18n'
import { useMattersApi } from '../../src/shared/components/matters/hooks'
import {
  MatterSuggestedResourceActions,
  MatterSuggestedResourceBulkActions
} from '../../src/shared/components/matters/MatterSuggestedResourceActions'
import {
  SUGGESTION_HIDE_SCOPE,
  withoutRejectedSuggestions
} from '../../src/shared/components/matters/suggestionReject'
import {
  __resetDeferredCommits,
  flushDeferredCommits,
  useDeferredHidden
} from '../../src/shared/lib/deferredCommit'
import { qk } from '../../src/shared/lib/queryKeys'
import { __resetToastStore, undoLatestToast, useToastStore } from '../../src/shared/state/toast'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  vi.unstubAllGlobals()
})

function renderBulk(resources: MatterResourceListItem[], onChanged = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  return render(
    <QueryClientProvider client={client}>
      <MatterSuggestedResourceBulkActions
        matter={matter()}
        resources={resources}
        onChanged={onChanged}
      />
    </QueryClientProvider>
  )
}

function stubBulk(applied: number[], skipped: number): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          schema_version: 1,
          data: {
            matter: matter(),
            event_ids: applied.map((_, index) => index + 1),
            action: 'confirm',
            applied,
            skipped: [],
            counts: { applied: applied.length, skipped }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('MatterSuggestedResourceBulkActions', () => {
  test('没有建议时整条不渲染', () => {
    const view = renderBulk([resource(1, false), resource(2, false)])
    expect(view.queryByTestId('matter-resource-suggestion-bulk')).toBeNull()
  })

  test('「全部确认」只送未确认的 id，一次请求', async () => {
    const fetchMock = stubBulk([2, 3], 0)
    const onChanged = vi.fn()
    const view = renderBulk([resource(1, false), resource(2, true), resource(3, true)], onChanged)

    expect(view.getByText('2 条 Agent 建议待处置')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: /全部确认/ }))

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/matters/MAT-0042/resource-suggestions/bulk'
    )
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      action: 'confirm',
      resource_ids: [2, 3],
      mutation: { expected_version: 3 }
    })
  })

  test('「全部忽略」立刻消失、到期才提交，一次请求', async () => {
    const server = stubServer([resource(1, false), resource(2, true), resource(3, true)])
    const view = renderLive()
    await waitFor(() => expect(view.getAllByRole('button', { name: /不相关/ })).toHaveLength(2))

    fireEvent.click(view.getByRole('button', { name: /全部忽略/ }))
    expect(view.queryByTestId('matter-resource-suggestion-bulk')).toBeNull()
    expect(toasts()[0]).toMatchObject({ title: '已忽略 2 条建议', ttlMs: 8000 })
    expect(server.writes).toEqual([])

    act(() => flushDeferredCommits())
    await waitFor(() => expect(server.writes).toEqual([{ ids: [2, 3], version: 3 }]))
    await settle()
    expect(view.queryByTestId('matter-resource-suggestion-bulk')).toBeNull()
    expect(listed(view)).toEqual([1])
  })

  test('撤销：建议放回来，一个请求都不发', async () => {
    const server = stubServer([resource(2, true), resource(3, true)])
    const view = renderLive()
    await waitFor(() => expect(view.getAllByRole('button', { name: /不相关/ })).toHaveLength(2))

    fireEvent.click(view.getAllByRole('button', { name: /不相关/ })[0])
    expect(listed(view)).toEqual([3])
    expect(toasts()[0]).toMatchObject({ title: '已忽略这条建议', detail: 'Email 2' })
    act(() => void undoLatestToast())
    expect(listed(view)).toEqual([2, 3])
    act(() => flushDeferredCommits())
    await settle()
    expect(server.writes).toEqual([])
  })

  test('🔴 连着忽略几条之后关窗：合成一个请求，后面的不丢', async () => {
    const server = stubServer([resource(1, true), resource(2, true), resource(3, true)])
    const view = renderLive()
    await waitFor(() => expect(view.getAllByRole('button', { name: /不相关/ })).toHaveLength(3))
    fireEvent.click(view.getAllByRole('button', { name: /不相关/ })[0])
    fireEvent.click(view.getAllByRole('button', { name: /不相关/ })[0])
    act(() => flushDeferredCommits())
    await waitFor(() => expect(server.writes).toEqual([{ ids: [1, 2], version: 3 }]))
    expect(server.keepalive).toEqual([true])
    await settle()
    expect(listed(view)).toEqual([3])
  })

  test('窗口内又确认了关联：那条照常显示，到期说明没有忽略', async () => {
    const server = stubServer([resource(2, true)])
    const view = renderLive()
    await waitFor(() => expect(view.getByRole('button', { name: /不相关/ })).toBeTruthy())
    fireEvent.click(view.getByRole('button', { name: /不相关/ }))
    server.items = [resource(2, false)]
    await act(() => view.client.invalidateQueries())
    await waitFor(() => expect(listed(view)).toEqual([2]))
    act(() => flushDeferredCommits())
    await waitFor(() =>
      expect(toasts().map((toast) => toast.title)).toEqual(['有 1 条已经确认关联，没有忽略'])
    )
    expect(listed(view)).toEqual([2])
  })

  test('提交失败：建议放回来，说明原因', async () => {
    const server = stubServer([resource(2, true)])
    const view = renderLive()
    await waitFor(() => expect(view.getByRole('button', { name: /不相关/ })).toBeTruthy())
    fireEvent.click(view.getByRole('button', { name: /不相关/ }))
    server.offline = true
    act(() => flushDeferredCommits())
    await waitFor(() =>
      expect(toasts()[0]).toMatchObject({
        variant: 'error',
        title: '没能忽略资料建议 · 已放回列表',
        detail: i18n.t('errors.network')
      })
    )
    expect(listed(view)).toEqual([2])
  })

  test('忽略一条后焦点到相邻一条的同一个按钮', async () => {
    stubServer([resource(1, true), resource(2, true)])
    const view = renderLive()
    await waitFor(() => expect(view.getAllByRole('button', { name: /不相关/ })).toHaveLength(2))
    const [first, second] = view.getAllByRole('button', { name: /不相关/ })
    first.focus()
    fireEvent.click(first)
    expect(document.activeElement).toBe(second)
  })

  test('没有标题的建议：理由和忽略提示按类型说，不露内部编号', async () => {
    const untitled = resource(1, true)
    untitled.resource.title = ''
    stubServer([untitled])
    const view = renderLive()
    const ignore = await view.findByRole('button', { name: /不相关/ })
    expect(view.container.textContent).toContain('邮件（无标题）')
    expect(view.container.textContent).not.toContain('email:1')
    fireEvent.click(ignore)
    expect(toasts().at(-1)?.detail).toBe('邮件（无标题）')
  })
})

const toasts = () => useToastStore.getState().items

describe('MatterSuggestedResourceActions 的把握', () => {
  function renderOne(confidence: number) {
    const item = resource(7, true)
    item.link.confidence = confidence
    const client = new QueryClient()
    return render(
      <QueryClientProvider client={client}>
        <MatterSuggestedResourceActions matter={matter()} item={item} onChanged={vi.fn()} />
      </QueryClientProvider>
    )
  }

  test('和审阅同一个说法，低于 60% 用警示色', () => {
    const low = renderOne(0.42)
    const lowLabel = low.getByText(/把握 42%/)
    expect(lowLabel.className).toContain('text-warn')
    expect(low.queryByText(/置信度/)).toBeNull()
    low.unmount()

    const high = renderOne(0.82)
    expect(high.getByText(/把握 82%/).className).not.toContain('text-warn')
  })
})

/** 隐藏在提交结束后的下一个宏任务解除，等过它再断言「没有闪回来」。 */
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

/** 与 MatterDetail 同样的数据流：列表查询 → 过滤掉撤销窗口内的建议 → 渲染。 */
function Live(): React.ReactElement {
  const api = useMattersApi()
  const resources = useQuery({
    queryKey: qk.matters.resources('MAT-0042'),
    queryFn: () => api.listResources('MAT-0042')
  })
  const items = withoutRejectedSuggestions(
    resources.data ?? [],
    useDeferredHidden(SUGGESTION_HIDE_SCOPE)
  )
  return (
    <>
      <MatterSuggestedResourceBulkActions matter={matter()} resources={items} onChanged={vi.fn()} />
      {items.map((item) => (
        <div key={item.link.id} data-testid="row" data-id={item.resource.id}>
          <MatterSuggestedResourceActions matter={matter()} item={item} onChanged={vi.fn()} />
        </div>
      ))}
    </>
  )
}

function renderLive() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const view = render(
    <QueryClientProvider client={client}>
      <Live />
    </QueryClientProvider>
  )
  return Object.assign(view, { client })
}

const listed = (view: { queryAllByTestId(id: string): HTMLElement[] }): number[] =>
  view.queryAllByTestId('row').map((row) => Number(row.dataset.id))

function stubServer(items: MatterResourceListItem[]) {
  const server = {
    items,
    offline: false,
    writes: [] as Array<{ ids: number[]; version: number }>,
    keepalive: [] as Array<boolean | undefined>
  }
  const ok = (data: unknown): Response =>
    new Response(JSON.stringify({ status: 'success', schema_version: 1, data }), { status: 200 })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      if (!String(input).includes('/resource-suggestions/bulk')) {
        return ok({ items: server.items })
      }
      if (server.offline) throw new TypeError('fetch failed')
      const body = JSON.parse(String(init?.body)) as {
        resource_ids: number[]
        mutation: { expected_version: number }
      }
      server.writes.push({ ids: body.resource_ids, version: body.mutation.expected_version })
      server.keepalive.push(init?.keepalive)
      const open = new Set(
        server.items.filter((item) => item.link.confirmed_at === null).map((i) => i.resource.id)
      )
      const applied = body.resource_ids.filter((id) => open.has(id))
      const skipped = body.resource_ids
        .filter((id) => !open.has(id))
        .map((id) => ({ resource_id: id, reason: 'already_confirmed' }))
      server.items = server.items.filter((item) => !applied.includes(item.resource.id))
      return ok({
        matter: { ...matter(), version: 4 },
        event_ids: [1],
        action: 'reject',
        applied,
        skipped,
        counts: { applied: applied.length, skipped: skipped.length }
      })
    })
  )
  return server
}

function matter(): Matter {
  return {
    id: 42,
    public_id: 'MAT-0042',
    title: 'Vendor launch',
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p1',
    owner_id: null,
    source: 'desktop_ui',
    due_at: null,
    waiting_context: null,
    next_attention_at: null,
    attention_reason: null,
    last_activity_at: null,
    latest_accepted_update_id: null,
    current_summary: null,
    summary_at: null,
    summary_by_kind: null,
    summary_by_id: null,
    version: 3,
    archived_at: null,
    archived_by_kind: null,
    archived_by_id: null,
    deleted_at: null,
    deleted_by_kind: null,
    deleted_by_id: null,
    purge_after: null,
    created_at: 1,
    updated_at: 1
  }
}

function resource(id: number, suggested: boolean): MatterResourceListItem {
  return {
    resource: {
      id,
      kind: 'email',
      provider: 'mailagent',
      external_key: `email:${id}`,
      canonical_url: null,
      title: `Email ${id}`,
      metadata: {},
      revision: null,
      content_hash: null,
      permission_state: null,
      sync_state: null,
      access_policy: 'allowed',
      last_checked_at: null,
      created_at: 1,
      updated_at: 1,
      available: true
    },
    link: {
      id,
      matter_id: 42,
      resource_id: id,
      relation_type: null,
      pinned: false,
      added_by_kind: suggested ? 'agent' : 'user',
      added_by_id: null,
      confidence: suggested ? 0.7 : null,
      provenance: {},
      confirmed_at: suggested ? null : 1,
      sub_state: 'none',
      deleted_at: null,
      created_at: 1,
      updated_at: 1
    }
  }
}
