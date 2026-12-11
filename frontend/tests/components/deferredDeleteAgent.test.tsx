// @vitest-environment happy-dom
//
// 删除自定义 Agent 的延迟提交：同名重建的先后次序，以及展开栏里「待你批准」的落点。
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, navigate, calls } = vi.hoisted(() => {
  const calls: string[] = []
  return {
    calls,
    navigate: vi.fn(),
    api: {
      chat: {},
      report: {
        getConfig: vi.fn(),
        listRuns: vi.fn(async () => ({ items: [], total: 0 })),
        pendingCount: vi.fn(async () => ({ total: 1, byAgent: { helper: 1 } })),
        deleteAgent: vi.fn(async (id: string) => {
          await Promise.resolve()
          calls.push(`delete:${id}`)
          return { deleted: id }
        }),
        createAgent: vi.fn(async (input: { id: string }) => {
          calls.push(`create:${input.id}`)
          return input
        })
      }
    }
  }
})
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate
}))

import i18n from '@shared/i18n'
import type { ReportAgentCreateInput } from '@shared/api/types'
import { __resetDeferredCommits, commitDeferredFor } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'
import TeamPeekList from '@shared/components/layout/peek/TeamPeekList'
import { useMatterAgentProfiles } from '@shared/components/matters/hooks'
import { AGENT_HIDE_SCOPE } from '../../src/shared/components/agents/hideScope'
import { useCreateAgent } from '../../src/shared/components/agents/hooks'
import {
  EARLIEST_PENDING_RECORD,
  useAgentsNavigation
} from '../../src/shared/components/agents/navigation'
import { useDeferredDeleteAgent } from '../../src/shared/components/agents/useDeferredDeleteAgent'

await i18n.changeLanguage('zh-CN')

const wrapper = ({ children }: { children: React.ReactNode }): React.ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
)

let origFetch: typeof globalThis.fetch
beforeEach(() => {
  origFetch = globalThis.fetch
  globalThis.fetch = vi.fn(async () =>
    Response.json({ data: { customAgentsEnabled: true } })
  ) as unknown as typeof fetch
  calls.length = 0
  api.report.getConfig.mockResolvedValue([
    { id: 'helper', type: 'custom', title: '审批助手', enabled: true, schedule: null }
  ])
  __resetDeferredCommits()
  useToastStore.getState().clear()
  useAgentsNavigation.getState().clear()
})
afterEach(() => {
  cleanup()
  globalThis.fetch = origFetch
})

test('🔴 刚删掉就重建同名的 → 先把删除提交完再新建，新建的不会被到期的删除带走', async () => {
  const { result } = renderHook(
    () => ({ remove: useDeferredDeleteAgent(), create: useCreateAgent().create }),
    { wrapper }
  )
  act(() => result.current.remove({ id: 'helper', title: '审批助手' }))
  expect(calls).toEqual([])
  await act(() => result.current.create({ id: 'helper' } as ReportAgentCreateInput))
  expect(calls).toEqual(['delete:helper', 'create:helper'])
})

test('删掉的 Agent 在事项的候选里也立刻消失，真正删除后不会从旧缓存里冒回来', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
  const { result } = renderHook(
    () => ({ remove: useDeferredDeleteAgent(), profiles: useMatterAgentProfiles().data }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
    }
  )
  await waitFor(() => expect(result.current.profiles).toHaveLength(1))
  act(() => result.current.remove({ id: 'helper', title: '审批助手' }))
  expect(result.current.profiles).toEqual([])
  expect(calls).toEqual([])
  api.report.getConfig.mockResolvedValue([])
  await act(async () => {
    await commitDeferredFor(AGENT_HIDE_SCOPE, 'helper')
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
  expect(calls).toEqual(['delete:helper'])
  expect(result.current.profiles).toEqual([])
})

test('展开栏：有运行在等批准的成员点下去直达等得最久的那条，其余打开设置', async () => {
  render(<TeamPeekList onNavigate={vi.fn()} />, { wrapper })
  fireEvent.click(await screen.findByText('待你批准 1'))
  expect(useAgentsNavigation.getState()).toMatchObject({
    targetAgentId: 'helper',
    targetRecordKey: EARLIEST_PENDING_RECORD
  })
  expect(navigate).toHaveBeenCalledWith({ to: '/agents' })
})
