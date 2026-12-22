// @vitest-environment happy-dom
//
// 请求失败不许伪装成空态：清单说「没有事项」、按「需关注」筛出一片空白、总闸失败整页白屏，
// 三处都会被读成「你没有数据 / 一切正常」。失败时必须说没加载出来，并给「重新加载」。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'

await i18n.changeLanguage('zh-CN')

const { state, refetchAttention } = vi.hoisted(() => ({
  refetchAttention: vi.fn(),
  state: {
    flags: {
      mattersEnabled: true,
      matterAgentEnabled: false,
      flagsPending: false,
      flagsError: false,
      refetchFlags: (): void => {}
    },
    listFails: false,
    archivedFails: false,
    attentionFails: false
  }
}))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    matterLiveListOptions: actual.matterLiveListOptions,
    matterScopeListOptions: actual.matterScopeListOptions,
    useMatterChatApi: actual.useMatterChatApi,
    useRunningItemDispatches: () => ({ data: undefined }),
    useMattersApi: () => ({
      list: async (options: { view?: string } = {}) => {
        if (state.listFails) throw new Error('backend down')
        if (options.view === 'archived' && state.archivedFails) throw new Error('backend down')
        return { items: [], total: 0 }
      }
    }),
    useMatterFlags: () => state.flags,
    usePendingMatterUpdates: () => ({ data: undefined, isError: false }),
    useGlobalAttention: () =>
      state.attentionFails
        ? { data: undefined, isError: true, isLoading: false, refetch: refetchAttention }
        : { data: { items: [] }, isError: false }
  }
})
vi.mock('@shared/components/matters/MatterCreateDialog', () => ({
  MatterCreateDialog: () => null
}))
vi.mock('@shared/components/matters/MatterTagManagerModal', () => ({
  MatterTagManagerModal: () => null
}))

const { MattersWorkspace } = await import('@shared/components/matters/MattersWorkspace')
const { resetMatterWorkspace, useMatterWorkspace } =
  await import('@shared/components/matters/matterWorkspaceStore')

function renderWorkspace(): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MattersWorkspace />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  resetMatterWorkspace()
  state.flags = {
    mattersEnabled: true,
    matterAgentEnabled: false,
    flagsPending: false,
    flagsError: false,
    refetchFlags: () => {}
  }
  state.listFails = false
  state.archivedFails = false
  state.attentionFails = false
  refetchAttention.mockClear()
})
afterEach(cleanup)

describe('事项页请求失败', () => {
  test('总闸请求失败 → 说没加载出来并可重新加载，不是白屏', () => {
    const refetchFlags = vi.fn()
    state.flags = { ...state.flags, mattersEnabled: false, flagsError: true, refetchFlags }
    renderWorkspace()

    expect(screen.getByText('事项页没有加载出来')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(refetchFlags).toHaveBeenCalledTimes(1)
  })

  test('事项确定关着 → 仍然不渲染任何东西', () => {
    state.flags = { ...state.flags, mattersEnabled: false }
    const { container } = renderWorkspace()
    expect(container.textContent).toBe('')
  })

  test('列表请求失败 → 清单和详情区都说没加载出来，不当成一件都没有', async () => {
    state.listFails = true
    renderWorkspace()

    expect((await screen.findAllByText('事项列表没有加载出来')).length).toBeGreaterThan(0)
    expect(screen.queryByText('还没有事项')).toBeNull()
  })
})

test('没有进行中的事项、查已归档又失败 → 不说「还没有事项」，给重新加载和查看已归档', async () => {
  state.archivedFails = true
  renderWorkspace()

  // 清单里一句，详情区是说明和按钮。
  expect(await screen.findAllByText('没有进行中的事项')).toHaveLength(2)
  expect(screen.getByText(/没能确认是否有已归档的事项/)).toBeTruthy()
  expect(screen.queryByText('还没有事项')).toBeNull()
  expect(screen.getByRole('button', { name: '查看已归档' })).toBeTruthy()

  state.archivedFails = false
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
  expect(await screen.findAllByText('还没有事项')).toHaveLength(2)
})

test('按「需关注」筛选而信号没读出来：说没加载出来并可重试，不说没有匹配', async () => {
  state.attentionFails = true
  useMatterWorkspace.getState().applyQuickFilter('attn')
  renderWorkspace()

  expect(await screen.findByText('需关注信号没有加载出来')).toBeTruthy()
  expect(screen.queryByText(/没有匹配/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
  expect(refetchAttention).toHaveBeenCalledTimes(1)
})
