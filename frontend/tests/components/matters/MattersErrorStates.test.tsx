// @vitest-environment happy-dom
//
// 请求失败不许伪装成空态：清单说「没有事项」、看板说「没有待关注信号」、总闸失败整页白屏，
// 三处都会被读成「你没有数据 / 一切正常」。失败时必须说没加载出来，并给「重新加载」。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'

await i18n.changeLanguage('zh-CN')

const { state } = vi.hoisted(() => ({
  state: {
    flags: {
      mattersEnabled: true,
      matterAgentEnabled: false,
      flagsPending: false,
      flagsError: false,
      refetchFlags: (): void => {}
    },
    listFails: false,
    archivedFails: false
  }
}))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    matterLiveListOptions: actual.matterLiveListOptions,
    matterScopeListOptions: actual.matterScopeListOptions,
    useMatterChatApi: actual.useMatterChatApi,
    useMattersApi: () => ({
      list: async (options: { view?: string } = {}) => {
        if (state.listFails) throw new Error('backend down')
        if (options.view === 'archived' && state.archivedFails) throw new Error('backend down')
        return { items: [], total: 0 }
      }
    }),
    useMatterFlags: () => state.flags,
    usePendingMatterUpdates: () => ({ data: undefined, isError: false }),
    useGlobalAttention: () => ({ data: { items: [] }, isError: false }),
    useAttentionAction: () => ({ mutate: vi.fn() })
  }
})
vi.mock('@shared/components/matters/MatterList', () => ({
  MatterList: () => <div data-testid="matter-list" />
}))
vi.mock('@shared/components/matters/MatterCreateDialog', () => ({
  MatterCreateDialog: () => null
}))
vi.mock('@shared/components/matters/MatterTagManagerModal', () => ({
  MatterTagManagerModal: () => null
}))

const { MattersWorkspace } = await import('@shared/components/matters/MattersWorkspace')
const { MatterFocus } = await import('@shared/components/matters/MatterFocus')
const { resetMatterWorkspace } = await import('@shared/components/matters/matterWorkspaceStore')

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

  test('看板：列表请求失败 → 说没加载出来，不出全 0 的看板', async () => {
    state.listFails = true
    renderWorkspace()

    expect(await screen.findByText('事项列表没有加载出来')).toBeTruthy()
    expect(screen.queryByText('没有需关注信号')).toBeNull()
  })
})

test('看板：没有进行中的事项、查已归档又失败 → 不说「还没有事项」，给重新加载和查看已归档', async () => {
  state.archivedFails = true
  renderWorkspace()

  expect(await screen.findByText('没有进行中的事项')).toBeTruthy()
  expect(screen.getByText(/没能确认是否有已归档的事项/)).toBeTruthy()
  expect(screen.queryByText('还没有事项')).toBeNull()
  expect(screen.getByRole('button', { name: '查看已归档' })).toBeTruthy()

  state.archivedFails = false
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
  expect(await screen.findByText('还没有事项')).toBeTruthy()
})

describe('MatterFocus 需关注信号失败', () => {
  test('计数显示「—」，关注区出重新加载，不说「没有待关注信号」', () => {
    const onRetryAttention = vi.fn()
    render(
      <MatterFocus
        matters={[]}
        signals={[]}
        updates={new Map()}
        now={Date.now()}
        onSelect={vi.fn()}
        onReview={vi.fn()}
        onSignal={vi.fn()}
        onJump={vi.fn()}
        onRetryAttention={onRetryAttention}
      />
    )

    expect(screen.getByText('需关注信号没有加载出来')).toBeTruthy()
    expect(screen.queryByText('没有需关注信号')).toBeNull()
    const tile = screen.getByRole('button', { name: /需关注/ })
    expect(tile.textContent).toContain('—')
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(onRetryAttention).toHaveBeenCalledTimes(1)
  })
})
