// @vitest-environment happy-dom
//
// 预览面「添加到事项…」（r2-library-n04）：
//   · 选择器：没有搜索词时是最近更新的事项，搜索走 `matters.list({q})`；已挂着这份资料的事项
//     标「已在这个事项里」、选不了；↑↓ 在可选项之间移动，回车选中；
//   · 选中后按 `kind='file'` 挂进去：库内文件是 `library:{id}`，邮件附件是 `attachment:{id}`；
//     事项版本旧了取一次最新的再写；
//   · 挂好之后预览面的「关联事项」立刻出现这个事项（反查缓存失效重取）；
//   · 没挂上：提示说清是哪个事项，选择器不关，可以换一个或再试。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'

const { api, mattersApi } = vi.hoisted(() => ({
  api: { file: vi.fn(), attachment: vi.fn() },
  mattersApi: {
    list: vi.fn(),
    get: vi.fn(),
    linkResource: vi.fn(),
    lookupResourceLinks: vi.fn()
  }
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApi,
  useMattersEnabled: () => true,
  useMatterChatApi: () => ({ applyUndo: vi.fn() })
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

import i18n from '@shared/i18n'
import type { LibraryFileDetail } from '@shared/api/types/library'
import { FileRelations } from '@shared/components/library/FileRelations'
import { MatterPickerDialog } from '@shared/components/matters/MatterPickerDialog'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function detail(over: Partial<LibraryFileDetail> = {}): LibraryFileDetail {
  return {
    id: 5,
    mount_id: 0,
    rel_path: 'note.md',
    path: 'my-docs/note.md',
    parent_path: 'my-docs',
    filename: 'note.md',
    kind: 'markdown',
    mime: 'text/markdown',
    size_bytes: 120,
    mtime: 1_756_000_000,
    content_hash: 'aaaaaaaa1111',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000,
    content: '',
    ...over
  }
}

function matter(publicId: string, title: string, over: Record<string, unknown> = {}) {
  return { public_id: publicId, title, status: 'active', version: 3, ...over }
}

function hit(publicId: string, title: string) {
  return {
    public_id: publicId,
    title,
    status: 'active',
    health: 'ok',
    priority: 'normal',
    link_id: 1,
    resource_id: 1,
    pinned: false,
    sub_state: 'none',
    archived_at: null,
    available: true
  }
}

const onOpenChange = vi.fn()

function Harness({ file, externalKey }: { file: LibraryFileDetail; externalKey: string }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <FileRelations file={file} onSelectFile={vi.fn()} />
      <MatterPickerDialog
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next)
          setOpen(next)
        }}
        resource={{ externalKey, title: file.filename }}
      />
    </>
  )
}

function renderPicker(file = detail(), externalKey = 'library:5'): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <Harness file={file} externalKey={externalKey} />
    </QueryClientProvider>
  )
}

const input = (): HTMLElement => screen.getByRole('combobox')
const lastToast = () => useToastStore.getState().items.at(-1)

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  mattersApi.lookupResourceLinks.mockResolvedValue({
    results: { 'library:5': [hit('mt-1', '已挂着的事项')] }
  })
  mattersApi.list.mockImplementation(({ q }: { q?: string }) =>
    Promise.resolve({
      items: q
        ? [matter('mt-9', '续约谈判')]
        : [
            matter('mt-1', '已挂着的事项'),
            matter('mt-2', '定价方案评审'),
            matter('mt-3', '年度预算'),
            matter('mt-4', '已结束的', { status: 'done' })
          ]
    })
  )
  mattersApi.linkResource.mockResolvedValue({ matter: { version: 4 } })
})
afterEach(cleanup)

describe('添加到事项', () => {
  test('最近的事项：已挂着的标出来选不了，已结束的不列', async () => {
    renderPicker()
    await screen.findByText('定价方案评审')
    expect(mattersApi.list).toHaveBeenCalledWith({ q: undefined, limit: 12 })
    const linked = screen.getByRole('option', { name: /已挂着的事项/ })
    await waitFor(() => expect(linked.getAttribute('aria-disabled')).toBe('true'))
    expect(linked.textContent).toContain('已在这个事项里')
    expect(screen.queryByText('已结束的')).toBeNull()

    fireEvent.click(linked)
    expect(mattersApi.linkResource).not.toHaveBeenCalled()
  })

  test('↑↓ 跳过选不了的那一项，回车挂进去；预览面的「关联事项」立刻出现它', async () => {
    renderPicker()
    await screen.findByText('定价方案评审')
    await waitFor(() =>
      expect(
        screen.getByRole('option', { name: /已挂着的事项/ }).getAttribute('aria-disabled')
      ).toBe('true')
    )
    // 默认高亮第一项可选的（定价方案评审），↓ 到年度预算，再 ↓ 回绕到定价方案评审，↑ 回年度预算。
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'ArrowUp' })
    expect(screen.getByRole('option', { name: /年度预算/ }).getAttribute('aria-selected')).toBe(
      'true'
    )

    mattersApi.lookupResourceLinks.mockResolvedValue({
      results: { 'library:5': [hit('mt-1', '已挂着的事项'), hit('mt-3', '年度预算')] }
    })
    fireEvent.keyDown(input(), { key: 'Enter' })

    await waitFor(() => expect(mattersApi.linkResource).toHaveBeenCalledTimes(1))
    expect(mattersApi.linkResource).toHaveBeenCalledWith(
      'mt-3',
      {
        provider: 'mailagent',
        kind: 'file',
        external_key: 'library:5',
        title: 'note.md',
        confirmed: true
      },
      { expectedVersion: 3, reason: 'user_linked_library_file_from_preview' }
    )
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(lastToast()?.title).toBe('已添加到事项「年度预算」')
    await waitFor(() =>
      expect(
        screen.getAllByTestId('library-relation-matter').map((chip) => chip.textContent)
      ).toEqual(['已挂着的事项', '年度预算'])
    )
  })

  test('搜索走 matters.list({q})', async () => {
    renderPicker()
    await screen.findByText('定价方案评审')
    fireEvent.change(input(), { target: { value: '续约' } })
    await screen.findByText('续约谈判')
    expect(mattersApi.list).toHaveBeenCalledWith({ q: '续约', limit: 20 })
    expect(screen.getByText('搜索结果')).toBeTruthy()
  })

  test('邮件附件的投影行按 attachment:{id} 挂', async () => {
    mattersApi.lookupResourceLinks.mockResolvedValue({ results: {} })
    renderPicker(
      detail({ id: null, is_projection: true, attachment_id: 9, internal_id: 501 }),
      'attachment:9'
    )
    fireEvent.click(await screen.findByText('定价方案评审'))
    await waitFor(() => expect(mattersApi.linkResource).toHaveBeenCalledTimes(1))
    expect(mattersApi.linkResource.mock.calls[0][1]).toMatchObject({
      kind: 'file',
      external_key: 'attachment:9'
    })
    expect(mattersApi.linkResource.mock.calls[0][2].reason).toBe(
      'user_linked_attachment_from_preview'
    )
  })

  test('事项版本旧了：取一次最新版本再写', async () => {
    mattersApi.linkResource
      .mockRejectedValueOnce(Object.assign(new Error('stale'), { code: 'E_VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ matter: { version: 8 } })
    mattersApi.get.mockResolvedValue({ matter: { version: 7 } })
    renderPicker()
    fireEvent.click(await screen.findByText('定价方案评审'))
    await waitFor(() => expect(mattersApi.linkResource).toHaveBeenCalledTimes(2))
    expect(mattersApi.linkResource.mock.calls[1][2].expectedVersion).toBe(7)
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  test('没挂上：提示说清是哪个事项，选择器不关', async () => {
    mattersApi.linkResource.mockRejectedValue(new Error('offline'))
    renderPicker()
    fireEvent.click(await screen.findByText('定价方案评审'))
    await waitFor(() => expect(lastToast()?.title).toBe('没能添加到事项「定价方案评审」'))
    expect(lastToast()?.variant).toBe('error')
    expect(onOpenChange).not.toHaveBeenCalled()
    await act(async () => undefined)
    expect(screen.getByRole('combobox')).toBeTruthy()
  })
})
