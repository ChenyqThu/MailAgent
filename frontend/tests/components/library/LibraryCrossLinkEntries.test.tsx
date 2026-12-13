// @vitest-environment happy-dom
//
// 预览面的两个跨对象入口（r2-library-n04）：「更多」菜单和 ⌘K 的「这个文件」一组里都有
// 「添加到事项…」「用邮件发送」。
//   · 用邮件发送：打开写新邮件并带上这个文件；库内文件给 libraryFileId，邮件附件给 attachmentId；
//   · 添加到事项：打开事项选择器；事项功能没开时菜单项置灰并说明原因，⌘K 里不出现。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, matters } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    file: vi.fn(),
    text: vi.fn(),
    inlineUrl: vi.fn(() => 'http://127.0.0.1:8200/api/library/file/1/inline'),
    attachment: vi.fn(),
    attachmentText: vi.fn(),
    attachmentInlineUrl: vi.fn(() => 'http://127.0.0.1:8200/api/library/attachment/9/inline')
  },
  matters: {
    enabled: true,
    api: {
      list: vi.fn(() => Promise.resolve({ items: [] })),
      lookupResourceLinks: vi.fn(() => Promise.resolve({ results: {} }))
    }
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
  useMattersApi: () => matters.api,
  useMattersEnabled: () => matters.enabled,
  useMatterChatApi: () => ({ applyUndo: vi.fn() })
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div>{text}</div>
}))

import i18n from '@shared/i18n'
import type { LibraryFileDetail } from '@shared/api/types/library'
import { FilePreview } from '@shared/components/library/FilePreview'
import type { LibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import { useCommandContext } from '@shared/state/command-context'
import { closeNewCompose, useComposeNewStore } from '@shared/state/compose-new'

await i18n.changeLanguage('zh-CN')

function detail(over: Partial<LibraryFileDetail> = {}): LibraryFileDetail {
  return {
    id: 1,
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
    content: '# hello',
    ...over
  }
}

const actions = {
  open: vi.fn(),
  reveal: vi.fn(),
  keep: vi.fn(),
  keepAttachment: vi.fn(),
  move: vi.fn(),
  moveMany: vi.fn(),
  rename: vi.fn(),
  renameTo: vi.fn(() => Promise.resolve()),
  trash: vi.fn(),
  trashMany: vi.fn(),
  restore: vi.fn(),
  purge: vi.fn(),
  saveParsedMarkdown: vi.fn(),
  restoringIds: new Set<number>(),
  dialogs: null
} satisfies LibraryFileActions

function renderPreview(ref: { id: number } | { attachmentId: number } = { id: 1 }): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <FilePreview
        fileRef={ref}
        actions={actions}
        onBack={vi.fn()}
        backLabel="my-docs"
        onSelectFile={vi.fn()}
        onChat={vi.fn()}
      />
    </QueryClientProvider>
  )
}

function paletteCommand(id: string) {
  return useCommandContext
    .getState()
    .registrations.filter((group) => group.key.startsWith('library-file:'))
    .flatMap((group) => group.commands)
    .find((command) => command.id === id)
}

async function openMore(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '更多' }))
  await screen.findByRole('menu')
}

beforeEach(() => {
  vi.clearAllMocks()
  matters.enabled = true
  closeNewCompose()
  api.tree.mockResolvedValue({ folders: [], mounts: [], file_count: 0 })
  api.text.mockResolvedValue({
    file_id: 1,
    text_status: 'extracted',
    markdown: 'parsed',
    extractor: 'anydoc',
    truncated: false,
    source_hash: 'aaaaaaaa1111',
    content_hash: 'aaaaaaaa1111',
    stale: false,
    hint: null
  })
})
afterEach(() => {
  cleanup()
  closeNewCompose()
})

describe('预览面的跨对象入口', () => {
  test('「用邮件发送」：库内文件带着 libraryFileId 打开写新邮件', async () => {
    api.file.mockResolvedValue(detail())
    renderPreview()
    await screen.findByText('note.md')
    await openMore()
    fireEvent.click(screen.getByRole('menuitem', { name: /用邮件发送/ }))
    const state = useComposeNewStore.getState()
    expect(state.open).toBe(true)
    expect(state.prefillAttachments).toEqual([{ filename: 'note.md', size: 120, libraryFileId: 1 }])
  })

  test('「用邮件发送」：邮件附件的投影行带 attachmentId（⌘K 同一条）', async () => {
    api.attachment.mockResolvedValue(
      detail({ id: null, is_projection: true, attachment_id: 9, filename: 'scan.png' })
    )
    api.attachmentText.mockResolvedValue({ text_status: 'unsupported', markdown: null })
    renderPreview({ attachmentId: 9 })
    await screen.findByText('scan.png')
    await waitFor(() => expect(paletteCommand('sendByEmail')).toBeDefined())
    act(() => void paletteCommand('sendByEmail')!.run())
    expect(useComposeNewStore.getState().prefillAttachments).toEqual([
      { filename: 'scan.png', size: 120, attachmentId: 9 }
    ])
  })

  test('「添加到事项…」打开事项选择器', async () => {
    api.file.mockResolvedValue(detail())
    renderPreview()
    await screen.findByText('note.md')
    await openMore()
    fireEvent.click(screen.getByRole('menuitem', { name: /添加到事项/ }))
    expect(await screen.findByRole('dialog', { name: '添加到事项' })).toBeTruthy()
    expect(screen.getByText('选一个事项，把「note.md」作为资料加进去。')).toBeTruthy()
  })

  test('事项功能没开：菜单项置灰并说明原因，⌘K 里不出现', async () => {
    matters.enabled = false
    api.file.mockResolvedValue(detail())
    renderPreview()
    await screen.findByText('note.md')
    await waitFor(() => expect(paletteCommand('sendByEmail')).toBeDefined())
    expect(paletteCommand('addToMatter')).toBeUndefined()
    await openMore()
    const item = screen.getByRole('menuitem', { name: /添加到事项/ })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(item.textContent).toContain('事项功能没有开启')
  })

  test('文件在废纸篓里：两个入口都不在菜单和 ⌘K 里', async () => {
    api.file.mockResolvedValue(detail({ status: 'trashed' }))
    renderPreview()
    await screen.findByText('note.md')
    await waitFor(() => expect(paletteCommand('history')).toBeDefined())
    expect(paletteCommand('addToMatter')).toBeUndefined()
    expect(paletteCommand('sendByEmail')).toBeUndefined()
    const more = screen.queryByRole('button', { name: '更多' })
    if (more !== null) {
      fireEvent.click(more)
      await screen.findByRole('menu')
    }
    expect(screen.queryByRole('menuitem', { name: /添加到事项|用邮件发送/ })).toBeNull()
  })
})
