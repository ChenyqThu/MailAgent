// @vitest-environment happy-dom
//
// 文件夹视图的加载、失败、空态与文件菜单。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({ api: { folder: vi.fn(), tree: vi.fn() } }))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))

import i18n from '@shared/i18n'
import { FolderView } from '@shared/components/library/FolderView'
import { resetLibraryTreeState, useLibraryTree } from '@shared/state/library-tree'
import type { LibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import type { LibraryFile } from '@shared/api/types/library'

await i18n.changeLanguage('zh-CN')

function file(id: number, filename: string): LibraryFile {
  return {
    id,
    mount_id: 0,
    rel_path: filename,
    path: `my-docs/${filename}`,
    parent_path: 'my-docs',
    filename,
    kind: 'markdown',
    mime: 'text/markdown',
    size_bytes: 10,
    mtime: 1_756_000_000,
    content_hash: 'h',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000
  }
}

const page = (files: LibraryFile[], has_more = false): unknown => ({
  path: 'my-docs',
  folders: [],
  files,
  total: files.length + (has_more ? 1 : 0),
  offset: 0,
  limit: 200,
  has_more
})

const actions = { restoringIds: new Set(), dialogs: null } as unknown as LibraryFileActions
const onSearchLibrary = vi.fn()
const onOpenFile = vi.fn()

function renderView(path = 'my-docs', readonly = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (p: string) => (
    <QueryClientProvider client={qc}>
      <FolderView
        path={p}
        readonly={readonly}
        trash={false}
        actions={actions}
        onOpenFile={onOpenFile}
        onOpenInNewTab={vi.fn()}
        onOpenFolder={vi.fn()}
        onDropFiles={vi.fn()}
        onNewMarkdown={vi.fn()}
        onFolderMenu={vi.fn()}
        onImport={vi.fn()}
        onSearchLibrary={onSearchLibrary}
      />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(path))
  return { qc, go: (p: string) => rerender(ui(p)) }
}

const setFilter = (value: string): void => {
  fireEvent.change(screen.getByPlaceholderText(i18n.t('library.folder.filterPlaceholder')), {
    target: { value }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  resetLibraryTreeState()
})
afterEach(cleanup)

describe('空态', () => {
  test('过滤后没有结果：说明是过滤的缘故，给「清除过滤」和「搜整个资料库」', async () => {
    api.folder.mockImplementation(async (_path: string, { q }: { q?: string }) => page(q ? [] : [file(1, 'a.md')]))
    renderView()
    await screen.findByText('a.md')
    setFilter('定价')
    expect(
      await screen.findByText(i18n.t('library.empty.filteredTitle', { q: '定价' }))
    ).toBeTruthy()
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('library.empty.searchAll', { q: '定价' }) })
    )
    expect(onSearchLibrary).toHaveBeenCalledWith('定价')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.empty.clearFilter') }))
    expect(await screen.findByText('a.md')).toBeTruthy()
  })

  test('只读文件夹是空的：不叫人拖文件进来', async () => {
    api.folder.mockResolvedValue(page([]))
    renderView('@W', true)
    expect(await screen.findByText(i18n.t('library.empty.readonlyHint'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('library.empty.folderHint'))).toBeNull()
  })
})

describe('加载与失败', () => {
  test('上一个过滤词没有结果、新词还在取：不先说新词也没有', async () => {
    api.folder.mockImplementation(async (_path: string, { q }: { q?: string }) =>
      q === 'a' ? new Promise(() => undefined) : page(q ? [] : [file(1, 'a.md')])
    )
    renderView()
    await screen.findByText('a.md')
    setFilter('ab')
    await screen.findByText(i18n.t('library.empty.filteredTitle', { q: 'ab' }))
    setFilter('a')
    expect(await screen.findByTestId('library-folder-loading')).toBeTruthy()
    expect(screen.queryByText(i18n.t('library.empty.filteredTitle', { q: 'a' }))).toBeNull()
  })

  test('🔴 换文件夹时不留着上一个文件夹的文件；同一文件夹换过滤词则留着', async () => {
    api.folder.mockResolvedValueOnce(page([file(1, 'a.md')]))
    api.folder.mockReturnValue(new Promise(() => undefined))
    const { go } = renderView()
    await screen.findByText('a.md')
    setFilter('b')
    await waitFor(() => expect(api.folder).toHaveBeenCalledTimes(2))
    expect(screen.getByText('a.md')).toBeTruthy()

    go('agent-docs')
    expect(screen.queryByText('a.md')).toBeNull()
    expect(screen.getByTestId('library-folder-loading')).toBeTruthy()
    // 新文件夹不带着旧的过滤词去取。
    expect(api.folder.mock.lastCall?.[0]).toBe('agent-docs')
    expect(api.folder.mock.lastCall?.[1].q).toBeUndefined()
  })

  test('第一次就失败：给重试；已有内容时刷新失败：内容留着', async () => {
    api.folder.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    api.folder.mockResolvedValueOnce(page([file(1, 'a.md')]))
    const { qc } = renderView()
    expect(await screen.findByText(i18n.t('library.folder.loadFailed'))).toBeTruthy()
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    await screen.findByText('a.md')

    api.folder.mockRejectedValue(new Error('down'))
    await act(() => qc.invalidateQueries({ queryKey: ['library'] }))
    expect(await screen.findByRole('button', { name: i18n.t('common.reload') })).toBeTruthy()
    expect(screen.getByText('a.md')).toBeTruthy()
  })

  test('下一页失败：前面的还在，就地说明', async () => {
    api.folder.mockResolvedValueOnce(page([file(1, 'a.md')], true))
    api.folder.mockRejectedValue(new Error('down'))
    renderView()
    await screen.findByText('a.md')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.folder.loadMore') }))
    expect(await screen.findByText(i18n.t('library.folder.loadMoreFailed'))).toBeTruthy()
    expect(screen.getByText('a.md')).toBeTruthy()
  })
})

describe('文件菜单', () => {
  test.each(['grid', 'list'] as const)('%s：右键与「…」是同一份，第一项是「打开」', async (view) => {
    useLibraryTree.getState().setView(view)
    api.folder.mockResolvedValue(page([file(1, 'a.md')]))
    renderView()
    const name = await screen.findByText('a.md')
    const labels = (): string[] =>
      screen.getAllByRole('menuitem').map((el) => el.textContent?.trim() ?? '')

    fireEvent.contextMenu(name)
    await screen.findByRole('menu')
    const byCursor = labels()
    expect(byCursor[0]).toBe('打开')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('library.folder.moreAria') })
    )
    await screen.findByRole('menu')
    expect(labels()).toEqual(byCursor)
    fireEvent.click(screen.getAllByRole('menuitem')[0])
    expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
  })
})

describe('列名排序', () => {
  const header = (name: string): HTMLElement =>
    screen.getByRole('button', { name: new RegExp(`^按${name}排序`) })

  test('点列名按它排，再点一次换方向；按服务端排，不在本页里排', async () => {
    api.folder.mockResolvedValue(page([file(1, 'a.md')]))
    act(() => useLibraryTree.getState().setView('list'))
    renderView()
    await screen.findByText('a.md')

    fireEvent.click(header('名称'))
    await waitFor(() =>
      expect(api.folder).toHaveBeenLastCalledWith(
        'my-docs',
        expect.objectContaining({ sort: 'name', dir: 'asc' })
      )
    )
    expect(header('名称').getAttribute('aria-label')).toBe('按名称排序，现在是升序')

    fireEvent.click(header('名称'))
    await waitFor(() =>
      expect(api.folder).toHaveBeenLastCalledWith(
        'my-docs',
        expect.objectContaining({ sort: 'name', dir: 'desc' })
      )
    )
    expect(header('大小').getAttribute('aria-label')).toBe('按大小排序')
  })

  test.each(['mail-attachments', 'mail-attachments/2026-03'])('%s 的顺序固定，列名不能点', async (path) => {
    api.folder.mockResolvedValue(page([file(1, 'a.md')]))
    act(() => useLibraryTree.getState().setView('list'))
    renderView(path)
    await screen.findByText('修改时间')
    expect(screen.queryByRole('button', { name: /排序/ })).toBeNull()
  })
})
