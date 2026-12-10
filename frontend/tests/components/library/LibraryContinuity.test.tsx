// @vitest-environment happy-dom
//
// 资料库页面的键盘与连续性：整页渲染，断言的是「打开再返回，原来的样子还在」和「按键归谁」。

import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    folder: vi.fn(),
    file: vi.fn(),
    text: vi.fn(),
    search: vi.fn(),
    writeFile: vi.fn(),
    patchMount: vi.fn()
  }
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ settings: { pickFolder: vi.fn() } })
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRouterState: () => '/library',
  useNavigate: () => vi.fn()
}))
vi.mock('@shared/assistant/modal/AssistantChatDock', () => ({ AssistantChatDock: () => null }))
vi.mock('@shared/components/layout/PageFrame', () => ({
  PageFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))
vi.mock('@shared/components/library/FileRelations', () => ({ FileRelations: () => null }))
vi.mock('@shared/components/agents/MarkdownMessage', () => ({
  MarkdownMessage: ({ text }: { text: string }) => <div data-testid="md">{text}</div>
}))

import i18n from '@shared/i18n'
import { LibraryWorkspace } from '@shared/components/library/LibraryWorkspace'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { useLibraryDrafts } from '@shared/state/library-drafts'
import { resetLibraryTreeState, useLibraryTree } from '@shared/state/library-tree'
import type { LibraryFileDetail } from '@shared/api/types/library'

await i18n.changeLanguage('zh-CN')

function file(id: number, filename: string): LibraryFileDetail {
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
    content_hash: 'h1',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000,
    content: '正文'
  }
}

const FILES = [file(1, 'a.md'), file(2, 'b.md')]
const MOUNT = { id: 7, label: 'W', path: '@W', mode: 'rw', status: 'ok', file_count: 0 }

function treeWith(mounts: unknown[]): unknown {
  return {
    folders: [
      { path: 'my-docs', parent_path: '', name: 'my-docs', mount_id: 0, file_count: 2 },
      ...(mounts.length > 0
        ? [{ path: '@W', parent_path: '', name: '@W', mount_id: 7, file_count: 0 }]
        : [])
    ],
    mounts,
    file_count: 2
  }
}

function renderPage(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <LibraryWorkspace />
    </QueryClientProvider>
  )
  return qc
}

const opener = (id: number): HTMLElement =>
  document.querySelector(`[data-file-key="f:${id}"]`) as HTMLElement
const content = (): HTMLElement => document.querySelector('[data-library-content]') as HTMLElement
const filterBox = (): HTMLInputElement =>
  screen.getByPlaceholderText<HTMLInputElement>(i18n.t('library.folder.filterPlaceholder'))
const searchBox = (): HTMLInputElement =>
  screen.getByTestId<HTMLInputElement>('library-search-input')
const press = (key: string, init: object = {}): boolean =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init })

async function openFile(id: number): Promise<void> {
  await waitFor(() => expect(opener(id)).toBeTruthy())
  opener(id).focus()
  fireEvent.click(opener(id))
  await screen.findByRole('button', { name: i18n.t('library.actions.edit') })
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  window.localStorage.clear()
  resetLibraryTreeState()
  useLibraryDrafts.setState({ drafts: {} })
  api.tree.mockResolvedValue(treeWith([]))
  api.folder.mockImplementation(async (path: string, { q }: { q?: string }) => {
    const files = path === 'my-docs' ? FILES.filter((f) => !q || f.filename.includes(q)) : []
    return { path, folders: [], files, total: files.length, offset: 0, limit: 200, has_more: false }
  })
  api.file.mockImplementation(async (id: number) => FILES.find((f) => f.id === id))
  api.search.mockImplementation(async (_q: string, _l: number, mode?: string) => ({
    hits: FILES.map((f) => ({ ...f, snippet: '正文', rank: -1, match: 'text', lane: 'fts' })),
    total: 2,
    warnings: [],
    search_mode: mode ?? 'fts',
    semantic: { available: true, model: 'm', chunks: 1 }
  }))
})

afterEach(cleanup)

describe('资料库：打开再返回', () => {
  test('🔴 返回后过滤词还在，焦点回到刚才打开的文件', async () => {
    renderPage()
    await waitFor(() => expect(opener(2)).toBeTruthy())
    fireEvent.change(filterBox(), { target: { value: 'b' } })
    await waitFor(() => expect(opener(1)).toBeNull())
    await openFile(2)
    expect(document.activeElement).toBe(content())

    fireEvent.click(screen.getByTestId('library-preview-back'))
    expect(filterBox().value).toBe('b')
    expect(document.activeElement).toBe(opener(2))
  })

  test('从搜索结果打开：返回写明是哪次搜索，回到同一份结果', async () => {
    renderPage()
    fireEvent.change(searchBox(), { target: { value: '正文' } })
    const rows = await screen.findAllByTestId('library-search-row')
    rows[1].focus()
    fireEvent.click(rows[1])
    const back = await screen.findByTestId('library-preview-back')
    expect(back.textContent).toBe(i18n.t('library.search.backToResults', { q: '正文' }))
    expect(searchBox().value).toBe('正文')

    fireEvent.click(back)
    expect(screen.queryByTestId('library-preview-back')).toBeNull()
    // 同一个节点：结果面没有卸载重来，滚动位置因此还在。
    expect(screen.getAllByTestId('library-search-row')[1]).toBe(rows[1])
    expect(document.activeElement).toBe(rows[1])
  })

  test('看着搜索打开的文件时改词：露出新的结果', async () => {
    renderPage()
    fireEvent.change(searchBox(), { target: { value: '正文' } })
    fireEvent.click((await screen.findAllByTestId('library-search-row'))[0])
    await screen.findByTestId('library-preview-back')
    fireEvent.change(searchBox(), { target: { value: '正' } })
    expect(screen.queryByTestId('library-preview-back')).toBeNull()
  })

  test('点左树的文件夹：清掉搜索词，不让结果继续盖着', async () => {
    renderPage()
    fireEvent.change(searchBox(), { target: { value: '正文' } })
    await screen.findAllByTestId('library-search-row')
    fireEvent.click(screen.getByText(i18n.t('library.tree.roots.agent-docs')))
    expect(searchBox().value).toBe('')
    expect(screen.queryByTestId('library-search-row')).toBeNull()
  })
})

describe('资料库：按键', () => {
  test('E 进入编辑，Esc 收起编辑并留下草稿，再按 Esc 才返回', async () => {
    renderPage()
    await openFile(1)
    press('e')
    const box = await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })
    box.focus()
    fireEvent.change(box, { target: { value: '改过' } })
    press('Escape', { isComposing: true })
    expect(box.isConnected).toBe(true)
    press('Escape')
    expect(box.isConnected).toBe(false)
    expect(useLibraryDrafts.getState().drafts[1]?.text).toBe('改过')
    expect(document.activeElement).toBe(content())

    press('Escape')
    expect(screen.queryByTestId('library-preview-back')).toBeNull()
    expect(document.activeElement).toBe(opener(1))
  })

  test('⌘S 保存一次；没有改动时只拦下浏览器的保存，不发请求', async () => {
    renderPage()
    await openFile(1)
    press('e')
    const box = await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })
    box.focus()
    expect(press('s', { metaKey: true })).toBe(false)
    expect(api.writeFile).not.toHaveBeenCalled()

    api.writeFile.mockResolvedValue({ ...FILES[0], content_hash: 'h2' })
    fireEvent.change(box, { target: { value: '改过' } })
    press('s', { metaKey: true })
    press('s', { metaKey: true })
    await waitFor(() => expect(box.isConnected).toBe(false))
    expect(api.writeFile).toHaveBeenCalledTimes(1)
    expect(api.writeFile).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ content: '改过', expected_hash: 'h1' })
    )
  })

  test('/ 聚焦搜索框；焦点在资料库以外（例如对话面板）时 E / Esc 不接', async () => {
    renderPage()
    await openFile(1)
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    press('e')
    press('Escape')
    press('/')
    expect(screen.queryByRole('textbox', { name: i18n.t('library.actions.edit') })).toBeNull()
    expect(screen.getByTestId('library-preview-back')).toBeTruthy()

    content().focus()
    press('/')
    await waitFor(() => expect(document.activeElement).toBe(searchBox()))
    outside.remove()
  })

  test('搜索框 ↓ 进入结果，↑↓ 在结果之间移动', async () => {
    renderPage()
    searchBox().focus()
    fireEvent.change(searchBox(), { target: { value: '正文' } })
    const rows = await screen.findAllByTestId('library-search-row')
    press('ArrowDown')
    await waitFor(() => expect(document.activeElement).toBe(rows[0]))
    press('ArrowDown')
    expect(document.activeElement).toBe(rows[1])
  })
})

async function renameMountTo(label: string): Promise<void> {
  await waitFor(() => expect(screen.getAllByRole('treeitem').length).toBeGreaterThan(4))
  const row = screen.getAllByRole('treeitem').find((el) => el.textContent?.includes('W'))
  fireEvent.contextMenu(row as HTMLElement)
  fireEvent.click(
    await screen.findByRole('menuitem', { name: i18n.t('library.tree.menu.renameLabel') })
  )
  const box = await screen.findByDisplayValue('W')
  fireEvent.change(box, { target: { value: label } })
  api.patchMount.mockImplementation(async () => {
    api.tree.mockResolvedValue(treeWith([{ ...MOUNT, label, path: `@${label}` }]))
    return { ...MOUNT, label }
  })
  fireEvent.click(screen.getByRole('button', { name: i18n.t('library.actions.confirm') }))
}

describe('停在刚被移除的文件夹里', () => {
  test('改了显示名不算移除：选中项跟到新名字', async () => {
    api.tree.mockResolvedValue(treeWith([MOUNT]))
    useLibraryTree.getState().selectFolder('@W')
    renderPage()
    await renameMountTo('New')
    await waitFor(() => expect(useLibraryTree.getState().selectedPath).toBe('@New'))
    expect(screen.queryByText(i18n.t('library.empty.mountRemovedTitle'))).toBeNull()
  })

  test('改显示名时正开着里面的文件：文件还开着', async () => {
    api.tree.mockResolvedValue(treeWith([MOUNT]))
    useLibraryTree.getState().selectFolder('@W')
    useLibraryTree.getState().selectFile(1)
    renderPage()
    await screen.findByTestId('library-preview-back')
    await renameMountTo('New')
    await waitFor(() => expect(useLibraryTree.getState().selectedPath).toBe('@New'))
    expect(useLibraryTree.getState().selectedFileId).toBe(1)
    expect(await screen.findByTestId('library-preview-back')).toBeTruthy()
  })

  test('🔴 显示说明而不是旧内容；加回来之后内容自己回来', async () => {
    api.tree.mockResolvedValue(treeWith([MOUNT]))
    useLibraryTree.getState().selectFolder('@W')
    const qc = renderPage()
    await waitFor(() => expect(filterBox()).toBeTruthy())
    await waitFor(() => expect(screen.getAllByRole('treeitem').length).toBeGreaterThan(4))

    api.tree.mockResolvedValue(treeWith([]))
    await act(() => qc.invalidateQueries({ queryKey: ['library'] }))
    expect(await screen.findByText(i18n.t('library.empty.mountRemovedTitle'))).toBeTruthy()
    expect(
      screen.queryByPlaceholderText(i18n.t('library.folder.filterPlaceholder'))
    ).toBeNull()
    expect(useLibraryTree.getState().selectedPath).toBe('@W')

    api.tree.mockResolvedValue(treeWith([MOUNT]))
    await act(() => qc.invalidateQueries({ queryKey: ['library'] }))
    await waitFor(() => expect(filterBox()).toBeTruthy())
  })
})
