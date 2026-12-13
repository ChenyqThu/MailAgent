// @vitest-environment happy-dom
//
// 邮件侧「加入已有事项」给成功反馈并能撤销；「解除」涉及几份资料时，撤销要把每一份都还原。

import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import i18n from '@shared/i18n'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

const { mattersApi, applyUndo } = vi.hoisted(() => ({
  mattersApi: {
    lookupResourceLinks: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    linkResource: vi.fn(),
    unlinkResource: vi.fn()
  },
  applyUndo: vi.fn()
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApi,
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo })
}))

const { MatterLinkPopover } = await import('@shared/components/matters/MatterLinkPopover')

await i18n.changeLanguage('zh-CN')

const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items

const undoOf = (operation: string, resourceId: number): object => ({
  tool: 'matter_resource_mutate',
  label: '撤销',
  input: { public_id: 'MAT-0042', operation, resource_id: resourceId }
})

function Host(): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={anchorRef}>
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

function renderPopover(): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={client}>
      <Host />
    </QueryClientProvider>
  )
}

const hit = (resourceId: number): object => ({
  resource_id: resourceId,
  matter_id: 42,
  public_id: 'MAT-0042',
  title: 'Vendor launch',
  status: 'active',
  sub_state: 'none'
})

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  applyUndo.mockResolvedValue({})
  mattersApi.lookupResourceLinks.mockResolvedValue({ results: {} })
  mattersApi.list.mockResolvedValue({ items: [] })
  mattersApi.get.mockResolvedValue({ matter: { public_id: 'MAT-0042', version: 7 } })
})

afterEach(cleanup)

describe('MatterLinkPopover 的反馈与撤销', () => {
  test('加入已有事项：报结果，可以撤销', async () => {
    mattersApi.list.mockResolvedValue({
      items: [{ public_id: 'MAT-0042', title: 'Vendor launch', status: 'active', version: 7 }]
    })
    const undo = undoOf('unlink', 9)
    mattersApi.linkResource.mockResolvedValue({ matter: { version: 8 }, undo })
    renderPopover()
    fireEvent.click(await screen.findByText('Vendor launch'))
    await waitFor(() =>
      expect(toasts().map((item) => item.title)).toEqual([
        i18n.t('matters.capture.addedToast', { title: 'Vendor launch' })
      ])
    )
    undoLatestToast()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledWith(undo, { reason: '撤销' }))
  })

  test('解除整条会话的几份资料：撤销把每一份都还原', async () => {
    mattersApi.lookupResourceLinks.mockResolvedValue({
      results: { 'email:42': [hit(1)], 'thread:thread-9': [hit(2)] }
    })
    mattersApi.unlinkResource.mockImplementation(async (_id: string, resourceId: number) => ({
      matter: { version: 7 + resourceId },
      undo: undoOf('restore', resourceId)
    }))
    renderPopover()
    fireEvent.click(await screen.findByText(i18n.t('matters.capture.unlink')))
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(mattersApi.unlinkResource).toHaveBeenCalledTimes(2)
    undoLatestToast()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledTimes(2))
  })

  test('解除关联进行中：按钮标忙，再点不会重复发', async () => {
    mattersApi.lookupResourceLinks.mockResolvedValue({ results: { 'email:42': [hit(1)] } })
    mattersApi.unlinkResource.mockImplementation(() => new Promise(() => {}))
    renderPopover()
    const button = (await screen.findByText(i18n.t('matters.capture.unlink'))).closest('button')!
    fireEvent.click(button)
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'))
    fireEvent.click(button)
    await waitFor(() => expect(mattersApi.unlinkResource).toHaveBeenCalledTimes(1))
    expect(mattersApi.get).toHaveBeenCalledTimes(1)
  })

  test('面板右上角的关闭按钮有名称', async () => {
    renderPopover()
    const panel = await screen.findByRole('dialog')
    expect(within(panel).getByRole('button', { name: i18n.t('common.close') })).toBeTruthy()
  })
})
