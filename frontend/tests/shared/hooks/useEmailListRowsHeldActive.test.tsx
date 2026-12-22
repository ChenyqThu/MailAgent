// @vitest-environment happy-dom
//
// 「未读」筛选下的自动标已读连锁：打开一封未读 → 自动标已读（乐观改写列表缓存）→ 这封被
// 未读筛选滤掉 → 选中重置到下一封未读 → 它又被自动标已读……整列未读被静默标成已读。
// 不变量：正在看的那封因自身状态变化不再满足筛选时，留在列表里，直到换选别的邮件或改筛选。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type { EnrichedEmailMeta } from '@shared/api/types'
import { EMAIL_DRAFT_HIDE_SCOPE } from '@shared/components/email/compose/draftActions'
import { setDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'

function email(id: number, isRead: boolean): EnrichedEmailMeta {
  return {
    internal_id: id,
    message_id: `<msg-${id}@example.com>`,
    thread_id: `thread-${id}`,
    subject: `subject ${id}`,
    sender: 'alice@example.com',
    sender_name: 'Alice',
    date_received: `2026-05-1${id}T09:00:00+08:00`,
    mailbox: '收件箱',
    is_read: isRead,
    is_flagged: false,
    sync_status: 'synced',
    notion_page_id: null,
    notion_url: null,
    snippet: '',
    lang: 'zh',
    ai_priority: null,
    ai_action: null,
    attach_count: 0,
    is_important: false
  } as EnrichedEmailMeta
}

/** 假服务端：标已读同时落到这里，之后的列表请求（含 300ms 后的预取）读到的是已读。 */
let serverRows: EnrichedEmailMeta[] = []

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: {
      listEnriched: async () => serverRows.map((e) => ({ ...e })),
      listByThreads: async () => ({}),
      listPinnedIds: async () => []
    },
    settings: { get: async () => ({ userEmail: 'me@example.com' }) }
  })
}))

const { useEmailListRows } = await import('@shared/hooks/useEmailListRows')
const { useActiveEmail } = await import('@shared/state/active-email')
const { useBatch } = await import('@shared/state/batch')
const { useEmailFilter } = await import('@shared/state/email-filter')

await i18n.changeLanguage('zh-CN')

let client: QueryClient

function renderRows() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(() => useEmailListRows(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  })
}

/** 同自动标已读：乐观改写所有列表缓存（useEmailDetailActions.optimisticDetail），服务端也落已读。 */
function markRead(id: number): void {
  serverRows = serverRows.map((e) => (e.internal_id === id ? { ...e, is_read: true } : e))
  client.setQueriesData({ queryKey: qk.emails.all() }, (old: unknown) =>
    Array.isArray(old)
      ? old.map((e: EnrichedEmailMeta) => (e.internal_id === id ? { ...e, is_read: true } : e))
      : old
  )
}

beforeEach(() => {
  serverRows = [email(3, false), email(2, false), email(1, false)]
  useEmailFilter.setState({ view: 'all', customMailbox: null, unread: true })
  useActiveEmail.setState({
    activeInternalId: 3,
    activeSource: 'user',
    navTargetId: null,
    orderedIds: [],
    visibleIds: []
  })
})
afterEach(() => {
  cleanup()
  useBatch.getState().exit()
  useEmailFilter.setState({ unread: false })
})

describe('useEmailListRows — 正在看的邮件被标已读后留在「未读」筛选里', () => {
  test('标已读后仍在列表里，选中不跳到下一封', async () => {
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))

    act(() => markRead(3))
    // 等过列表 300ms 后的静默预取（换 fetchLimit = 换 key 重新请求），确认重拉后仍成立。
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))

    expect(result.current.orderedIds).toEqual([3, 2, 1])
    expect(useActiveEmail.getState().activeInternalId).toBe(3)
  })

  test('换选别的邮件后，已读的那封才离开列表', async () => {
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    act(() => markRead(3))
    // 等过列表 300ms 后的静默预取（换 fetchLimit = 换 key 重新请求），确认重拉后仍成立。
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))

    act(() => useActiveEmail.setState({ activeInternalId: 2 }))
    await waitFor(() => expect(result.current.orderedIds).toEqual([2, 1]))
    expect(useActiveEmail.getState().activeInternalId).toBe(2)
  })

  test('批量勾选的已读邮件也留在列表里，取消勾选后才离开', async () => {
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    act(() => useBatch.getState().toggle(3))
    act(() => markRead(3))
    act(() => useActiveEmail.setState({ activeInternalId: 2 }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    expect(result.current.orderedIds).toEqual([3, 2, 1])

    act(() => useBatch.getState().clear())
    await waitFor(() => expect(result.current.orderedIds).toEqual([2, 1]))
  })
})

describe('useEmailListRows — 选中项离开列表', () => {
  /** 服务端的列表里少了这一封（归档、被别处移走）。 */
  function remove(id: number): void {
    serverRows = serverRows.filter((e) => e.internal_id !== id)
    client.setQueriesData({ queryKey: qk.emails.all() }, (old: unknown) =>
      Array.isArray(old) ? old.filter((e: EnrichedEmailMeta) => e.internal_id !== id) : old
    )
  }

  test('换到相邻的一封，不跳回第一封；是列表补选的，不算用户选的', async () => {
    useActiveEmail.setState({ activeInternalId: 2 })
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    act(() => remove(2))
    await waitFor(() => expect(useActiveEmail.getState().activeInternalId).toBe(1))
    expect(useActiveEmail.getState().activeSource).toBe('auto')
  })

  test('改筛选后当前这封不在了：选第一封，同样算补选', async () => {
    serverRows = [email(3, false), email(2, false), email(1, true)]
    useEmailFilter.setState({ unread: false })
    useActiveEmail.setState({ activeInternalId: 1 })
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    // 停在已读的 1 上切到「未读」：它作为正在看的那封留着；换文件夹才会真正离开。
    serverRows = [email(5, false), email(4, false)]
    act(() => useEmailFilter.getState().setCustomMailbox('Jira'))
    await waitFor(() => expect(useActiveEmail.getState().activeInternalId).toBe(5))
    expect(useActiveEmail.getState().activeSource).toBe('auto')
  })

  test('没有选中任何邮件（窄屏返回列表）：不补选', async () => {
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    act(() => useActiveEmail.getState().setActive(null))
    act(() => remove(1))
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2]))
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
  })

  test('换选中项后把那一行滚进视口；列表刷新不再滚', async () => {
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    const scrollToRow = vi.fn()
    result.current.listRef.current = { scrollToRow, element: null, scrollToOffset: vi.fn() } as never
    act(() => useActiveEmail.getState().setActive(1, { mode: 'replace' }))
    const index = result.current.rows.findIndex(
      (r) => r.type === 'email' && r.email.internal_id === 1
    )
    expect(scrollToRow.mock.calls).toEqual([[{ index, align: 'auto' }]])
    act(() => markRead(2))
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    expect(scrollToRow).toHaveBeenCalledTimes(1)
  })
})

describe('useEmailListRows — 等待删除或排队发送的草稿', () => {
  test('隐藏期间重拉也不出现，放开后原样回来', async () => {
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2, 1]))
    act(() => setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [2], true))
    expect(result.current.orderedIds).toEqual([3, 1])
    await act(() => client.invalidateQueries({ queryKey: qk.emails.all() }))
    expect(result.current.orderedIds).toEqual([3, 1])
    act(() => setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [2], false))
    expect(result.current.orderedIds).toEqual([3, 2, 1])
  })
})

describe('useEmailListRows — 重名的发件人', () => {
  const setRows = (rows: EnrichedEmailMeta[]): void => {
    serverRows = rows
    client.setQueriesData({ queryKey: qk.emails.all() }, (old: unknown) =>
      Array.isArray(old) ? rows : old
    )
  }
  const other = { ...email(1, false), sender: 'alice@other.example.com' }

  test('翻页带来同名的另一位才标出来；之后那一位被挤出列表也不变回去；换视图重新算', async () => {
    useEmailFilter.setState({ unread: false })
    serverRows = [email(3, false), email(2, false)]
    const { result } = renderRows()
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2]))
    expect(result.current.ambiguousNames.has('alice')).toBe(false)

    act(() => setRows([email(3, false), email(2, false), other]))
    await waitFor(() => expect(result.current.ambiguousNames.has('alice')).toBe(true))
    const names = result.current.ambiguousNames

    act(() => setRows([email(3, false), email(2, false)]))
    await waitFor(() => expect(result.current.orderedIds).toEqual([3, 2]))
    expect(result.current.ambiguousNames).toBe(names)

    act(() => useEmailFilter.getState().setCustomMailbox('Jira'))
    await waitFor(() => expect(result.current.ambiguousNames.has('alice')).toBe(false))
  })
})

describe('useEmailListRows — 空列表', () => {
  test('首屏已经确认是空的：后台补拉更多时不退回加载态', async () => {
    serverRows = []
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const loading: boolean[] = []
    renderHook(() => loading.push(useEmailListRows().isLoading), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
    })
    await waitFor(() => expect(loading.at(-1)).toBe(false))
    const settledAt = loading.indexOf(false)
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    expect(loading.slice(settledAt)).not.toContain(true)
  })

  test('从空文件夹换到别的视图：新数据没到之前是加载中，不说那里是空的', async () => {
    serverRows = []
    const { result } = renderRows()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    serverRows = [email(3, false)]
    act(() => useEmailFilter.getState().setCustomMailbox('Jira'))
    expect(result.current.isLoading).toBe(true)
    await waitFor(() => expect(result.current.orderedIds).toEqual([3]))
    expect(result.current.isLoading).toBe(false)
  })
})
