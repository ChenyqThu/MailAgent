// @vitest-environment happy-dom
//
// 关联事项浮层的候选列表重新加载失败：手里有上一次的候选时，列表照常显示，上方加「数据旧了」
// 的窄条；完全没有候选数据时才整块显示失败态。两者不能同时出现。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useRef } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'

const { mattersApi } = vi.hoisted(() => ({
  mattersApi: {
    lookupResourceLinks: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    linkResource: vi.fn(),
    unlinkResource: vi.fn(),
    patchResource: vi.fn()
  }
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApi,
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() })
}))

const { MatterLinkPopover } = await import('@shared/components/matters/MatterLinkPopover')

await i18n.changeLanguage('zh-CN')

function Host(): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={anchorRef} className="relative">
      <MatterLinkPopover
        open
        anchorRef={anchorRef}
        source={{
          internalId: 42,
          threadId: 'thread-9',
          subject: 'Vendor launch',
          sender: 'a@b.test',
          receivedAt: null,
          threadCount: 3
        }}
        onClose={vi.fn()}
      />
    </div>
  )
}

function renderHost(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={client}>
      <Host />
    </QueryClientProvider>
  )
  return client
}

const MATTER = { public_id: 'MAT-0007', title: '供应商上线', status: 'active' }

beforeEach(() => {
  vi.clearAllMocks()
  mattersApi.lookupResourceLinks.mockResolvedValue({ results: {} })
})

afterEach(cleanup)

describe('MatterLinkPopover — 候选列表加载失败', () => {
  test('已有候选时重新加载失败：旧列表照常显示，只加窄条，不出整块失败态', async () => {
    mattersApi.list.mockResolvedValueOnce({ items: [MATTER] })
    const client = renderHost()
    expect(await screen.findByText('供应商上线')).toBeTruthy()

    mattersApi.list.mockRejectedValue(new Error('boom'))
    await act(async () => {
      await client.refetchQueries({ queryKey: ['matters'] })
    })

    await waitFor(() => expect(screen.getByText(/刷新失败，显示的是/)).toBeTruthy())
    expect(screen.getByText('供应商上线')).toBeTruthy()
    expect(screen.queryByText('可添加的事项没能加载')).toBeNull()
  })

  test('没有候选数据时失败：显示失败态', async () => {
    mattersApi.list.mockRejectedValue(new Error('boom'))
    renderHost()
    expect(await screen.findByText('可添加的事项没能加载')).toBeTruthy()
    expect(screen.queryByText(/刷新失败，显示的是/)).toBeNull()
  })
})
