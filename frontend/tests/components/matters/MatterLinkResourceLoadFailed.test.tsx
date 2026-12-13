// @vitest-environment happy-dom
//
// 「关联资料」弹窗三个页签的读取失败态（D10：界面要区分「没有」和「没读到」）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { Matter, MatterResourceListItem } from '@shared/api/types/matter'

const { mattersApi, mailApi, librarySearch, toastSuccess } = vi.hoisted(() => ({
  mattersApi: {
    listResourceCandidates: vi.fn(),
    listResourceAttachments: vi.fn(),
    linkResource: vi.fn()
  },
  mailApi: { email: { list: vi.fn(), search: vi.fn() } },
  librarySearch: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', () => ({ useMattersApi: () => mattersApi }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/hooks/useConnectorQuickRows', () => ({
  useConnectorQuickRows: () => ({ rows: [], available: false, anyActive: false })
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  fetchConnectorToolsEnabled: vi.fn(async () => false),
  resolveApiBaseUrl: () => 'http://127.0.0.1:8765/api'
}))
vi.mock('@shared/api/library', () => ({ createLibraryApi: () => ({ search: librarySearch }) }))
vi.mock('@shared/components/matters/useMatterUndoToast', () => ({
  useMatterUndoToast: () => vi.fn()
}))
vi.mock('@shared/state/toast', () => ({
  toastSuccess,
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  useToastStore: { getState: () => ({ push: vi.fn(), dismiss: vi.fn() }) }
}))

const { MatterLinkResourceModal } =
  await import('@shared/components/matters/MatterLinkResourceModal')

await i18n.changeLanguage('zh-CN')

const matter = { public_id: 'MAT-0001', version: 3, title: 'Ours' } as unknown as Matter

function renderModal(initialTab: 'mail' | 'file' | 'library'): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={client}>
      <MatterLinkResourceModal
        matter={matter}
        resources={[] as MatterResourceListItem[]}
        open
        initialTab={initialTab}
        onOpenChange={vi.fn()}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>
  )
}

const offline = (): Promise<never> => Promise.reject(new TypeError('Failed to fetch'))

beforeEach(() => {
  vi.clearAllMocks()
  mattersApi.listResourceCandidates.mockResolvedValue({ items: [], local_candidate_count: 0 })
  mattersApi.listResourceAttachments.mockResolvedValue([])
  mailApi.email.list.mockResolvedValue([])
  mailApi.email.search.mockResolvedValue({ items: [], total_indexed: 0 })
  librarySearch.mockResolvedValue({ hits: [], warnings: [] })
})

afterEach(cleanup)

describe('关联资料弹窗：读不到时说没读到，不说「没有」', () => {
  test('邮件读不到 → 「没能读取邮件」+ 重试，不叫人换关键词', async () => {
    mailApi.email.list.mockImplementation(offline)
    renderModal('mail')
    expect(await screen.findByText('没能读取邮件')).toBeTruthy()
    expect(screen.queryByText('没有可关联的邮件')).toBeNull()

    mailApi.email.list.mockResolvedValue([])
    fireEvent.click(screen.getByRole('button', { name: /重新加载/ }))
    expect(await screen.findByText('没有可关联的邮件')).toBeTruthy()
  })

  test('附件读不到 → 「没能读取附件」，不说本事项没有附件', async () => {
    mattersApi.listResourceAttachments.mockImplementation(offline)
    renderModal('file')
    expect(await screen.findByText('没能读取附件')).toBeTruthy()
    expect(screen.queryByText('本事项的邮件里没有附件')).toBeNull()
  })

  test('资料库搜不了 → 「没能搜索资料库」，不说没有匹配的文件', async () => {
    librarySearch.mockImplementation(offline)
    renderModal('library')
    fireEvent.change(screen.getByPlaceholderText('搜索文件名与正文'), { target: { value: '定价' } })
    expect(await screen.findByText('没能搜索资料库')).toBeTruthy()
    expect(screen.queryByText('没有匹配的文件')).toBeNull()
  })
})
