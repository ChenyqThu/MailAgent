// @vitest-environment happy-dom
//
// 一次关联几份资料，其中有的没成功：成功的从选择里拿掉，失败的留着并标出来，可以只重试它们。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { Matter } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

const { mattersApi, mailApi, onChanged, onOpenChange } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    listResourceCandidates: vi.fn(),
    listResourceAttachments: vi.fn(),
    linkResource: vi.fn()
  },
  mailApi: { email: { list: vi.fn(), search: vi.fn() } },
  onChanged: vi.fn(),
  onOpenChange: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApi,
  useMatterChatApi: () => ({ applyUndo: vi.fn() })
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/hooks/useConnectorQuickRows', () => ({
  useConnectorQuickRows: () => ({ rows: [], available: false, anyActive: false })
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  fetchConnectorToolsEnabled: vi.fn(async () => false),
  resolveApiBaseUrl: () => 'http://127.0.0.1:8765/api'
}))
vi.mock('@shared/api/library', () => ({ createLibraryApi: () => ({ search: vi.fn() }) }))

const { MatterLinkResourceModal } =
  await import('@shared/components/matters/MatterLinkResourceModal')

await i18n.changeLanguage('zh-CN')

const matter = { public_id: 'MAT-0001', version: 3, title: 'Ours' } as unknown as Matter
const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
const submitButton = (name: string): HTMLElement => screen.getByRole('button', { name })
const codeError = (code: string): Error => Object.assign(new Error('backend text'), { code })
/** 每次写入发出去的「资料 → 版本」。 */
const writes = (): Array<[string | number, number]> =>
  mattersApi.linkResource.mock.calls.map(([, input, options]) => [
    input.external_key ?? input.source_resource.internal_id,
    options.expectedVersion
  ])

function renderModal(initialTab: 'mail' | 'link'): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={client}>
      <MatterLinkResourceModal
        matter={matter}
        resources={[]}
        open
        initialTab={initialTab}
        onOpenChange={onOpenChange}
        onChanged={onChanged}
      />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  mattersApi.get.mockResolvedValue({ matter: { ...matter, version: 8 } })
  mattersApi.listResourceCandidates.mockResolvedValue({ items: [], local_candidate_count: 0 })
  mattersApi.listResourceAttachments.mockResolvedValue([])
  mailApi.email.list.mockResolvedValue(
    [1, 2, 3].map((id) => ({ internal_id: id, subject: `邮件 ${id}`, sender: 'a@b.test' }))
  )
})

afterEach(cleanup)

describe('关联资料部分失败', () => {
  test('说清几份成功几份失败；弹窗留着，只重试失败的', async () => {
    let version = 3
    mattersApi.linkResource.mockImplementation(async (_id, input) => {
      if (input.source_resource.internal_id === 2) throw codeError('E_INTERNAL')
      version += 1
      return { matter: { version } }
    })
    renderModal('mail')
    for (const id of [1, 2, 3]) fireEvent.click(await screen.findByText(`邮件 ${id}`))
    fireEvent.click(submitButton('关联'))

    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()[0]!.title).toBe('已关联 2 份，1 份没有成功')
    expect(toasts()[0]!.detail).not.toContain('backend text')
    // 失败的那份没有推进版本。
    expect(writes()).toEqual([
      [1, 3],
      [2, 4],
      [3, 4]
    ])
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getAllByText('没有关联上')).toHaveLength(1)

    mattersApi.linkResource.mockResolvedValue({ matter: { version: 6 } })
    fireEvent.click(submitButton('重试 1 份'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(
      writes()
        .slice(3)
        .map(([id]) => id)
    ).toEqual([2])
  })

  test('事项刚被别处改过：取最新版本再试，不算失败', async () => {
    mattersApi.linkResource
      .mockRejectedValueOnce(codeError('E_VERSION_CONFLICT'))
      .mockResolvedValueOnce({ matter: { version: 9 } })
    renderModal('mail')
    fireEvent.click(await screen.findByText('邮件 1'))
    fireEvent.click(submitButton('关联'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(writes()).toEqual([
      [1, 3],
      [1, 8]
    ])
    expect(toasts().map((item) => item.variant)).toEqual(['success'])
  })

  test('粘贴的链接：成功的从文本里去掉，失败的留着', async () => {
    mattersApi.linkResource.mockImplementation(async (_id, input) => {
      if (input.external_key.includes('bad')) throw codeError('E_INTERNAL')
      return { matter: { version: 4 } }
    })
    renderModal('link')
    const box = screen.getByPlaceholderText<HTMLTextAreaElement>(
      i18n.t('matters.linkResource.linkPlaceholder')
    )
    fireEvent.change(box, { target: { value: 'https://ok.test/a\nhttps://bad.test/b' } })
    fireEvent.click(submitButton('关联'))
    await waitFor(() => expect(box.value).toBe('https://bad.test/b'))
    expect(screen.getByText('没有关联上')).toBeTruthy()
  })

  test('一份都没成功：标题不说「已关联 0 份」', async () => {
    mattersApi.linkResource.mockRejectedValue(codeError('E_INTERNAL'))
    renderModal('mail')
    fireEvent.click(await screen.findByText('邮件 1'))
    fireEvent.click(submitButton('关联'))
    await waitFor(() => expect(toasts()[0]?.title).toBe('资料没有关联成功'))
  })
})
