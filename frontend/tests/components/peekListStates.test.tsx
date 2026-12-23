// @vitest-environment happy-dom
//
// 导航速览浮层（shell-04）：
//   · 列表读失败时说「没加载出来」并给「重新加载」，不再显示成空列表；
//   · 报告速览不露垃圾桶（浮层里删除是空操作，点了 ✓ 报告还在）；
//   · 事项速览空态不给「新建事项」（浮层里新建是空操作）；
//   · 对话速览不显示正在撤销窗口里、待删除的对话（groups_reports-01）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider
} from '@tanstack/react-router'

import type { ReportListItem } from '@shared/api/types'

const { listAllSessions } = vi.hoisted(() => ({ listAllSessions: vi.fn() }))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions } })
}))

vi.mock('@shared/components/agents/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/agents/hooks')>()
  return {
    ...actual,
    useReportList: () => ({
      items: [
        {
          id: 'daily-2026-12-08',
          agent_id: 'daily',
          cadence: 'daily',
          report_date: '2026-12-08',
          status: 'ready',
          headline: '昨天 8 封需要回',
          counts: { total: 8 }
        }
      ] as unknown as ReportListItem[],
      total: 1,
      isLoading: false,
      hasMore: false,
      isFetchingMore: false,
      fetchMore: vi.fn()
    }),
    useReportConfig: () => ({ agents: [], isLoading: false })
  }
})

const { matterState } = vi.hoisted(() => ({
  matterState: { items: [] as unknown[], signals: [] as unknown[] }
}))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    ...actual,
    useMattersApi: () => ({
      list: async () => ({
        items: matterState.items,
        next_cursor: null,
        total: matterState.items.length
      }),
      listTags: async () => ({ items: [] })
    }),
    useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: false }),
    useGlobalAttention: () => ({ data: { items: matterState.signals }, isError: false })
  }
})

import i18n from '../../src/shared/i18n'
import GroupsPeekList from '../../src/shared/components/layout/peek/GroupsPeekList'
import ChatsPeekList from '../../src/shared/components/layout/peek/ChatsPeekList'
import ReportsPeekList from '../../src/shared/components/layout/peek/ReportsPeekList'
import MattersPeekList from '../../src/shared/components/layout/peek/MattersPeekList'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '../../src/shared/components/matters/matterWorkspaceStore'
import { __resetDeferredCommits, deferCommit } from '../../src/shared/lib/deferredCommit'
import { CHAT_SESSION_HIDE_SCOPE } from '../../src/shared/state/active-chat'
import { __resetToastStore, undoLatestToast } from '../../src/shared/state/toast'

const noop = (): void => {}

const PEEK_MATTER = {
  background: '',
  goal: '',
  current_summary: null,
  matter_type: null,
  tags: [],
  status: 'active',
  health: 'on_track',
  priority: 'p1',
  due_at: null,
  archived_at: null,
  deleted_at: null,
  created_at: 1,
  updated_at: 1
}

function renderInRouter(node: React.ReactElement): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null })
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] })
  })
  render(
    <QueryClientProvider client={queryClient}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>
  )
}

beforeEach(async () => {
  listAllSessions.mockReset()
  matterState.items = []
  matterState.signals = []
  resetMatterWorkspace()
  await i18n.changeLanguage('zh-CN')
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
})

describe('速览列表读失败', () => {
  test('群聊：失败显示「没加载出来」+ 重新加载，不显示空列表；重新加载成功后才落空态', async () => {
    listAllSessions.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'E_NETWORK' }))
    listAllSessions.mockResolvedValueOnce([])
    renderInRouter(<GroupsPeekList onNavigate={noop} />)

    await waitFor(() => expect(screen.getByText(i18n.t('nav.peekError'))).toBeTruthy())
    expect(screen.queryByText(i18n.t('groupChat.emptyList'))).toBeNull()

    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    await waitFor(() => expect(screen.getByText(i18n.t('groupChat.emptyList'))).toBeTruthy())
    expect(listAllSessions).toHaveBeenCalledTimes(2)
  })

  test('对话：失败同样不伪装成空', async () => {
    listAllSessions.mockRejectedValue(Object.assign(new Error('down'), { code: 'E_NETWORK' }))
    renderInRouter(<ChatsPeekList onNavigate={noop} />)
    await waitFor(() => expect(screen.getByText(i18n.t('nav.peekError'))).toBeTruthy())
    expect(screen.queryByText(i18n.t('agentView.emptyHistory'))).toBeNull()
  })
})

describe('速览里不放空操作', () => {
  test('报告速览：行上没有删除按钮', async () => {
    renderInRouter(<ReportsPeekList onNavigate={noop} />)
    await waitFor(() => expect(screen.getAllByText(/日报$/).length).toBeGreaterThan(0))
    expect(screen.queryByLabelText(/删除|delete/i)).toBeNull()
  })

  test('事项速览：「新建事项」去事项页打开新建弹窗，浮层随之关闭', async () => {
    const onNavigate = vi.fn()
    renderInRouter(<MattersPeekList onNavigate={onNavigate} />)

    fireEvent.click(await screen.findByText(i18n.t('matters.create.submit')))
    expect(useMatterWorkspace.getState().dialog).toBe('create')
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })
})

describe('事项速览与工作台同一份结果', () => {
  test('「需关注」筛选认得全局信号，不再恒为空', async () => {
    matterState.items = [
      { ...PEEK_MATTER, id: 1, public_id: 'MAT-0001', title: '续约谈判' },
      { ...PEEK_MATTER, id: 2, public_id: 'MAT-0002', title: '搬办公室' }
    ]
    matterState.signals = [
      {
        id: 9,
        kind: 'run_failed',
        state: 'open',
        severity: 'critical',
        why: '跟进失败',
        matter: { public_id: 'MAT-0002' }
      }
    ]
    useMatterWorkspace.getState().applyQuickFilter('attn')
    renderInRouter(<MattersPeekList onNavigate={noop} />)

    await waitFor(() => expect(screen.getByText('搬办公室')).toBeTruthy())
    expect(screen.queryByText('续约谈判')).toBeNull()
  })
})

describe('对话速览 —— 待删除的对话', () => {
  test('撤销窗口内不显示；撤销后回到列表', async () => {
    listAllSessions.mockResolvedValue([
      { id: 7, title: '周报整理', archived: false, updated_at: 1_765_000_000_000 },
      { id: 8, title: '合同条款', archived: false, updated_at: 1_765_000_000_000 }
    ])
    renderInRouter(<ChatsPeekList onNavigate={noop} />)
    await waitFor(() => expect(screen.getByText('周报整理')).toBeTruthy())

    act(() => {
      deferCommit({
        title: '已删除对话',
        hide: { scope: CHAT_SESSION_HIDE_SCOPE, ids: [7] },
        commit: () => {}
      })
    })
    expect(screen.queryByText('周报整理')).toBeNull()
    expect(screen.getByText('合同条款')).toBeTruthy()

    act(() => {
      undoLatestToast()
    })
    expect(screen.getByText('周报整理')).toBeTruthy()
  })
})
