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
    patchMount: vi.fn(),
    removeMount: vi.fn(),
    createTextFile: vi.fn(),
    uploadFile: vi.fn(),
    trashFile: vi.fn(),
    moveFile: vi.fn(),
    history: vi.fn(),
    createFolder: vi.fn(),
    renameFolder: vi.fn(),
    trashFolder: vi.fn()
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
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { LIBRARY_VERSION_CONFLICT } from '@shared/api/library'
import { useCommandContext } from '@shared/state/command-context'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { useLibraryDrafts } from '@shared/state/library-drafts'
import { resetLibraryTreeState, useLibraryTree } from '@shared/state/library-tree'
import { selectActiveId, useTabWorkspace } from '@shared/state/tab-workspace'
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
  __resetDeferredCommits()
  window.localStorage.clear()
  resetLibraryTreeState()
  __resetToastStore()
  useTabWorkspace.setState({ tabs: [], domain: 'library', selected: {}, closedStack: [] })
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

afterEach(async () => {
  cleanup()
  // 离开空的「未命名」时，移到废纸篓在下一拍发生。等它发生在这条测试里，不漏进下一条。
  await new Promise((resolve) => setTimeout(resolve, 0))
})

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
    await screen.findByRole('button', { name: i18n.t('library.actions.edit') })
    const back = await screen.findByTestId('library-preview-back')
    expect(back.getAttribute('aria-label')).toBe(
      i18n.t('library.search.backToResults', { q: '正文' })
    )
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

  test('从左栏速览浮层换文件夹（只改 store）：搜索结果也收起', async () => {
    renderPage()
    fireEvent.change(searchBox(), { target: { value: '正文' } })
    await screen.findAllByTestId('library-search-row')
    act(() => useLibraryTree.getState().revealPath('agent-docs'))
    expect(searchBox().value).toBe('')
    expect(screen.queryByTestId('library-search-row')).toBeNull()
  })

  test('从搜索结果打开文件：不因为跳到它所在的文件夹而丢掉搜索', async () => {
    renderPage()
    act(() => useLibraryTree.getState().revealPath('agent-docs'))
    fireEvent.change(searchBox(), { target: { value: '正文' } })
    fireEvent.click((await screen.findAllByTestId('library-search-row'))[0])
    const back = await screen.findByTestId('library-preview-back')
    expect(back.getAttribute('aria-label')).toBe(
      i18n.t('library.search.backToResults', { q: '正文' })
    )
  })
})

describe('资料库：按键', () => {
  test('↩ 进入编辑，Esc 收起编辑并留下草稿，再按 Esc 才返回', async () => {
    renderPage()
    await openFile(1)
    press('Enter')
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
    press('Enter')
    const box = await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })
    box.focus()
    expect(press('s', { metaKey: true })).toBe(false)
    expect(api.writeFile).not.toHaveBeenCalled()

    api.writeFile.mockResolvedValue({ ...FILES[0], content_hash: 'h2' })
    fireEvent.change(box, { target: { value: '改过' } })
    press('s', { metaKey: true })
    press('s', { metaKey: true })
    await waitFor(() => expect(useLibraryDrafts.getState().drafts[1]).toBeUndefined())
    expect(api.writeFile).toHaveBeenCalledTimes(1)
    expect(api.writeFile).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ content: '改过', expected_hash: 'h1' })
    )
    // 存完留在编辑里，焦点还在编辑框：接着打字不会触发资料库的单键命令。
    expect(box.isConnected).toBe(true)
    expect(document.activeElement).toBe(box)
    press('n')
    press('h')
    expect(box.isConnected).toBe(true)
    expect(document.activeElement).toBe(box)
  })

  test('保存中按钮写「正在保存…」；存好不弹提示，保存按钮旁短暂写「已保存」', async () => {
    renderPage()
    await openFile(1)
    press('Enter')
    const box = await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })
    let finish!: (v: unknown) => void
    api.writeFile.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    fireEvent.change(box, { target: { value: '改过' } })
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.save') }))
    const saving = await screen.findByRole('button', { name: i18n.t('library.preview.saving') })
    expect(saving.getAttribute('aria-busy')).toBe('true')
    await act(async () => finish({ ...FILES[0], content_hash: 'h2' }))
    await waitFor(() =>
      expect(screen.getByText(i18n.t('library.preview.savedInline'))).toBeTruthy()
    )
    // 点按钮存的也留在编辑里，焦点交还编辑框。
    expect(box.isConnected).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(useToastStore.getState().items).toEqual([])
  })

  test('/ 聚焦搜索框；焦点在资料库以外（例如对话面板）时 ↩ / Esc 不接', async () => {
    renderPage()
    await openFile(1)
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    press('Enter')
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

describe('资料库：新建和导入', () => {
  test('🔴 「新建 Markdown」重名时换个序号，建好直接进编辑，光标在正文里', async () => {
    const created = { ...file(3, '未命名 2.md'), content: '' }
    api.createTextFile
      .mockRejectedValueOnce(Object.assign(new Error('exists'), { code: LIBRARY_VERSION_CONFLICT }))
      .mockResolvedValue(created)
    api.file.mockResolvedValue(created)
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.newMarkdown') }))

    const box = await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(api.createTextFile.mock.calls.map(([body]) => body)).toEqual([
      { parent_path: 'my-docs', filename: '未命名.md', content: '' },
      { parent_path: 'my-docs', filename: '未命名 2.md', content: '' }
    ])
  })

  test('新建之后再从搜索打开同一个文件：先看，不直接进编辑', async () => {
    const created = { ...file(3, '未命名.md'), content: '' }
    api.createTextFile.mockResolvedValue(created)
    api.file.mockResolvedValue(created)
    api.search.mockResolvedValue({
      hits: [{ ...created, snippet: '', rank: -1, match: 'filename', lane: 'fts' }],
      total: 1,
      warnings: [],
      search_mode: 'fts',
      semantic: { available: true, model: 'm', chunks: 1 }
    })
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.newMarkdown') }))
    await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })

    fireEvent.change(searchBox(), { target: { value: '未命名' } })
    fireEvent.click(await screen.findByTestId('library-search-row'))
    await screen.findByRole('button', { name: i18n.t('library.actions.edit') })
    expect(screen.queryByRole('textbox', { name: i18n.t('library.actions.edit') })).toBeNull()
  })

  test('新建失败：说清没建成和原因，不再说成「文件夹没能加载」', async () => {
    api.createTextFile.mockRejectedValue(
      Object.assign(new Error('denied'), { code: 'E_AUTH_FAILED', data: { reason: 'read_only' } })
    )
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.newMarkdown') }))
    await waitFor(() => expect(useToastStore.getState().items.at(-1)?.variant).toBe('error'))
    const toast = useToastStore.getState().items.at(-1)
    expect(toast?.title).toBe(i18n.t('library.toast.createFailed'))
    expect(toast?.detail).toBe(i18n.t('library.error.readOnly'))
  })

  test('「导入文件…」把选的文件传进当前文件夹', async () => {
    api.uploadFile.mockResolvedValue(file(9, 'c.md'))
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.importFile') }))
    fireEvent.change(screen.getByTestId('library-import-input'), {
      target: { files: [new File(['x'], 'c.md')] }
    })
    await waitFor(() =>
      expect(api.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          parent_path: 'my-docs',
          filename: 'c.md',
          on_conflict: 'rename'
        })
      )
    )
  })

  test('⌘K 里有「搜索资料库」，打开可编辑的文件时多一个「编辑」', async () => {
    const commandIds = (): string[] =>
      useCommandContext
        .getState()
        .registrations.flatMap((group) => group.commands.map((command) => command.id))
    renderPage()
    await openFile(1)
    expect(commandIds()).toEqual(expect.arrayContaining(['search', 'edit']))
    press('Escape')
    await waitFor(() => expect(commandIds()).not.toContain('edit'))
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
  fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.saveLabel') }))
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
    api.file.mockImplementation(async () => ({
      ...FILES[0],
      parent_path: api.patchMount.mock.calls.length > 0 ? '@New' : '@W'
    }))
    useLibraryTree.getState().selectFolder('@W')
    useTabWorkspace.getState().openTab('file', 1)
    renderPage()
    await screen.findByTestId('library-preview-back')
    await renameMountTo('New')
    await waitFor(() => expect(useLibraryTree.getState().selectedPath).toBe('@New'))
    expect(selectActiveId(useTabWorkspace.getState())).toBe('file:1')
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
    expect(screen.queryByPlaceholderText(i18n.t('library.folder.filterPlaceholder'))).toBeNull()
    expect(useLibraryTree.getState().selectedPath).toBe('@W')

    api.tree.mockResolvedValue(treeWith([MOUNT]))
    await act(() => qc.invalidateQueries({ queryKey: ['library'] }))
    await waitFor(() => expect(filterBox()).toBeTruthy())
  })
})

describe('挂载的文件夹读不到', () => {
  test('说清原因，给「从资料库移除」，不显示加载失败和重试', async () => {
    api.tree.mockResolvedValue(treeWith([{ ...MOUNT, status: 'unavailable' }]))
    api.removeMount.mockResolvedValue({ ...MOUNT, status: 'unmounted', abs_path: '/x' })
    useLibraryTree.getState().selectFolder('@W')
    renderPage()
    expect(await screen.findByText(i18n.t('library.empty.mountOfflineTitle'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('library.folder.loadFailed'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.unmount') }))
    await waitFor(() => expect(api.removeMount).toHaveBeenCalledWith(7))
  })
})

describe('资料库：文件的键位', () => {
  test('F2 改名、⌘⌫ 移到废纸篓（可撤销）；编辑框里的 ⌘⌫ 不删文件', async () => {
    renderPage()
    await openFile(1)
    content().focus()
    press('F2')
    expect(await screen.findByRole('dialog')).toBeTruthy()
    press('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    press('Enter')
    const box = await screen.findByRole('textbox', { name: i18n.t('library.actions.edit') })
    box.focus()
    press('Backspace', { metaKey: true })
    expect(useToastStore.getState().items).toHaveLength(0)

    press('Escape')
    content().focus()
    press('Backspace', { metaKey: true })
    const toast = useToastStore.getState().items.at(-1)
    expect(toast?.title).toBe(i18n.t('library.trash.deletedToastLibrary', { name: 'a.md' }))
    expect(toast?.action).toBeDefined()
    expect(api.trashFile).not.toHaveBeenCalled()
  })

  test('焦点在按钮上时 ↩ 按的是按钮，不进编辑', async () => {
    renderPage()
    await openFile(1)
    const back = screen.getByTestId('library-preview-back')
    back.focus()
    fireEvent.keyDown(back, { key: 'Enter' })
    expect(screen.queryByRole('textbox', { name: i18n.t('library.actions.edit') })).toBeNull()
  })

  test('H 打开历史版本，再按一次收起；开着时 Esc 先收起它，文件还在', async () => {
    api.history.mockResolvedValue([])
    renderPage()
    await openFile(1)
    content().focus()
    press('h')
    expect(await screen.findByTestId('library-history-panel')).toBeTruthy()
    press('h')
    expect(screen.queryByTestId('library-history-panel')).toBeNull()
    press('h')
    press('Escape')
    expect(screen.queryByTestId('library-history-panel')).toBeNull()
    expect(screen.getByTestId('library-preview-back')).toBeTruthy()
  })
})

describe('资料库：新建的「未命名」', () => {
  async function createUntitled(): Promise<HTMLTextAreaElement> {
    const created = { ...file(3, '未命名.md'), content: '' }
    api.createTextFile.mockResolvedValue(created)
    api.file.mockImplementation(async (id: number) =>
      id === 3 ? created : FILES.find((f) => f.id === id)
    )
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.newMarkdown') }))
    return screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: i18n.t('library.actions.edit')
    })
  }

  test('第一次保存时按一级标题起名，回执里可撤销', async () => {
    api.writeFile.mockResolvedValue({ ...file(3, '未命名.md'), content_hash: 'h2' })
    api.moveFile.mockResolvedValue({ ...file(3, '周报.md') })
    const box = await createUntitled()
    box.focus()
    fireEvent.change(box, { target: { value: '# 周报\n\n本周进展' } })
    press('s', { metaKey: true })
    await waitFor(() =>
      expect(api.moveFile).toHaveBeenCalledWith(3, 'my-docs/周报.md', { exact: true })
    )
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)?.title).toBe(
        i18n.t('library.toast.renamedTo', { name: '周报.md' })
      )
    )
    expect(useToastStore.getState().items.at(-1)?.action).toBeDefined()
  })

  test('什么都没写就离开：移到废纸篓，可撤销', async () => {
    await createUntitled()
    fireEvent.click(screen.getByTestId('library-preview-back'))
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)?.title).toBe(
        i18n.t('library.trash.deletedToastLibrary', { name: '未命名.md' })
      )
    )
    expect(useToastStore.getState().items.at(-1)?.action).toBeDefined()
  })

  test('自己删了它再离开：不再删第二遍', async () => {
    await createUntitled()
    content().focus()
    press('Escape')
    content().focus()
    press('Backspace', { metaKey: true })
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    const titles = useToastStore.getState().items.map((item) => item.title)
    expect(titles).toEqual([i18n.t('library.trash.deletedToastLibrary', { name: '未命名.md' })])
  })

  test('🔴 没离开、只是从搜索结果再打开同一个文件：不删', async () => {
    api.search.mockResolvedValue({
      hits: [
        {
          ...file(3, '未命名.md'),
          content: '',
          snippet: '',
          rank: -1,
          match: 'filename',
          lane: 'fts'
        }
      ],
      total: 1,
      warnings: [],
      search_mode: 'fts',
      semantic: { available: true, model: 'm', chunks: 1 }
    })
    await createUntitled()
    fireEvent.change(searchBox(), { target: { value: '未命名' } })
    fireEvent.click(await screen.findByTestId('library-search-row'))
    await screen.findByRole('button', { name: i18n.t('library.actions.edit') })
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(useToastStore.getState().items).toHaveLength(0)
  })

  test('🔴 已在文件名框里改过名：保存时不再按标题改回去', async () => {
    api.writeFile.mockResolvedValue({ ...file(3, '未命名.md'), content_hash: 'h2' })
    api.moveFile.mockResolvedValue({ ...file(3, '我的笔记.md') })
    const box = await createUntitled()
    const nameField = screen.getByRole<HTMLInputElement>('textbox', {
      name: i18n.t('library.rename.label')
    })
    fireEvent.change(nameField, { target: { value: '我的笔记' } })
    fireEvent.submit(nameField.form as HTMLFormElement)
    await waitFor(() => expect(api.moveFile).toHaveBeenCalledTimes(1))
    // 改名的结果还没刷新回来，这一刻文件名看起来仍是「未命名」。
    box.focus()
    fireEvent.change(box, { target: { value: '# 周报\n\n本周进展' } })
    press('s', { metaKey: true })
    await waitFor(() => expect(api.writeFile).toHaveBeenCalled())
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(api.moveFile.mock.calls.map(([, to]) => to)).toEqual(['my-docs/我的笔记.md'])
  })

  test('写了没保存就离开：留着（草稿还在）', async () => {
    const box = await createUntitled()
    fireEvent.change(box, { target: { value: '还没存' } })
    fireEvent.click(screen.getByTestId('library-preview-back'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(useToastStore.getState().items).toHaveLength(0)
  })
})

describe('资料库：文件夹', () => {
  const SUB = {
    path: 'my-docs/sub',
    parent_path: 'my-docs',
    name: 'sub',
    mount_id: 0,
    file_count: 0
  }

  test('内容区的「这个文件夹的操作」打开和左树右键同一份菜单', async () => {
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByTestId('library-folder-menu'))
    const names = screen.getAllByRole('menuitem').map((item) => item.textContent)
    expect(names.some((name) => name?.includes(i18n.t('library.tree.menu.newFolder')))).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: i18n.t('library.tree.menu.newFolder') }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  test('左栏「新建」里的「新建文件夹」：建在当前文件夹，建好就进去', async () => {
    api.createFolder.mockResolvedValue({ ...SUB, path: 'my-docs/合同', name: '合同' })
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByTestId('library-tree-create'))
    fireEvent.click(screen.getByRole('menuitem', { name: i18n.t('library.tree.menu.newFolder') }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(dialog.querySelector('input') as HTMLInputElement, {
      target: { value: '合同' }
    })
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement)
    await waitFor(() => expect(api.createFolder).toHaveBeenCalledWith('my-docs', '合同'))
    await waitFor(() => expect(useLibraryTree.getState().selectedPath).toBe('my-docs/合同'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('重名：对话框留着，说清楚', async () => {
    api.createFolder.mockRejectedValue(
      Object.assign(new Error('exists'), {
        code: 'E_INVALID_STATE',
        data: { reason: 'name_taken' }
      })
    )
    renderPage()
    await waitFor(() => expect(opener(1)).toBeTruthy())
    fireEvent.click(screen.getByTestId('library-tree-create'))
    fireEvent.click(screen.getByRole('menuitem', { name: i18n.t('library.tree.menu.newFolder') }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement)
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('library.folderName.taken'))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('左树里删文件夹：先藏起来给撤销，到期才真的移到废纸篓', async () => {
    api.tree.mockResolvedValue({
      ...(treeWith([]) as object),
      folders: [
        { path: 'my-docs', parent_path: '', name: 'my-docs', mount_id: 0, file_count: 2 },
        SUB
      ]
    })
    api.trashFolder.mockResolvedValue({ path: 'my-docs/sub', trashed: 0, removed: true })
    useLibraryTree.getState().revealPath('my-docs/sub')
    renderPage()
    const row = await waitFor(() => {
      const found = screen.getAllByRole('treeitem').find((el) => el.textContent === 'sub')
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    fireEvent.contextMenu(row)
    fireEvent.click(
      await screen.findByRole('menuitem', {
        name: new RegExp(`^${i18n.t('library.tree.menu.trashFolder')}`)
      })
    )
    const toast = useToastStore.getState().items.at(-1)
    expect(toast?.title).toBe(i18n.t('library.folderName.trashedToast', { name: 'sub' }))
    expect(toast?.action).toBeDefined()
    await waitFor(() =>
      expect(screen.getAllByRole('treeitem').some((el) => el.textContent === 'sub')).toBe(false)
    )
    expect(api.trashFolder).not.toHaveBeenCalled()

    await act(async () => flushDeferredCommits())
    await waitFor(() => expect(api.trashFolder).toHaveBeenCalledWith('my-docs/sub'))
  })
})

describe('资料库：文件列表的键盘', () => {
  test('只有一个 Tab 停靠；↑↓ 在文件之间走，Delete 移到废纸篓', async () => {
    useLibraryTree.getState().setView('list')
    renderPage()
    await waitFor(() => expect(opener(2)).toBeTruthy())
    expect(opener(1).tabIndex).toBe(0)
    expect(opener(2).tabIndex).toBe(-1)

    opener(1).focus()
    fireEvent.keyDown(opener(1), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(opener(2))
    await waitFor(() => expect(opener(2).tabIndex).toBe(0))
    expect(opener(1).tabIndex).toBe(-1)

    fireEvent.keyDown(opener(2), { key: 'Delete' })
    expect(useToastStore.getState().items.at(-1)?.title).toBe(
      i18n.t('library.trash.deletedToastLibrary', { name: 'b.md' })
    )
  })

  test('网格里 ←→ 走一格', async () => {
    useLibraryTree.getState().setView('grid')
    renderPage()
    await waitFor(() => expect(opener(2)).toBeTruthy())
    opener(1).focus()
    fireEvent.keyDown(opener(1), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(opener(2))
  })
})

describe('资料库：没保存的修改', () => {
  test('列表里标出来；左栏入口列出这些文件，点一下打开', async () => {
    useLibraryDrafts.setState({ drafts: { 2: { text: '没存', note: '', baseHash: 'h1' } } })
    renderPage()
    await waitFor(() => expect(opener(2)).toBeTruthy())
    expect(screen.getAllByText(i18n.t('library.preview.unsavedPill')).length).toBeGreaterThan(0)

    const entry = await screen.findByTestId('library-drafts-entry')
    expect(entry.getAttribute('aria-label')).toBe(i18n.t('library.tree.drafts', { n: 1 }))
    fireEvent.click(entry)
    fireEvent.click(await screen.findByRole('menuitem', { name: /b\.md/ }))
    await waitFor(() => expect(selectActiveId(useTabWorkspace.getState())).toBe('file:2'))
  })

  test('只是一时读不到（后台服务没连上）：不当成已删除，草稿不丢，点一下照常去打开', async () => {
    const draft = { text: '没存', note: '', baseHash: 'h1' }
    useLibraryDrafts.setState({ drafts: { 405: draft } })
    api.file.mockImplementation(async (id: number) => {
      if (id === 405) throw Object.assign(new Error('offline'), { code: 'E_NETWORK' })
      return FILES.find((f) => f.id === id)
    })
    renderPage()
    fireEvent.click(await screen.findByTestId('library-drafts-entry'))
    const item = await screen.findByRole('menuitem', {
      name: new RegExp(i18n.t('library.tree.draftUnreadable'))
    })
    expect(item.textContent).not.toContain(i18n.t('library.tree.draftGone'))
    expect(item.textContent).not.toContain(i18n.t('library.tree.draftDiscard'))
    const reads = api.file.mock.calls.filter(([id]) => id === 405).length
    fireEvent.click(item)
    expect(useLibraryDrafts.getState().drafts[405]).toEqual(draft)
    // 照常去打开这个文件（这次还是读不到，由打开那一步说明原因）。
    await waitFor(() =>
      expect(api.file.mock.calls.filter(([id]) => id === 405).length).toBe(reads + 1)
    )
  })

  test('文件读不到了：不显示内部编号，写「已删除的文件」，点一下丢弃这份草稿，可撤销', async () => {
    const draft = { text: '没存', note: '', baseHash: 'h1' }
    useLibraryDrafts.setState({ drafts: { 404: draft } })
    api.file.mockImplementation(async (id: number) => {
      if (id === 404) throw Object.assign(new Error('gone'), { code: 'E_NOT_FOUND' })
      return FILES.find((f) => f.id === id)
    })
    renderPage()
    const entry = await screen.findByTestId('library-drafts-entry')
    fireEvent.click(entry)
    const item = await screen.findByRole('menuitem', { name: /已删除的文件/ })
    expect(item.textContent).toContain('丢弃这份草稿')
    expect(item.textContent).not.toContain('#404')
    fireEvent.click(item)
    expect(useLibraryDrafts.getState().drafts[404]).toBeUndefined()
    const toast = useToastStore.getState().items.at(-1)
    expect(toast?.action?.kind).toBe('undo')
    act(() => useToastStore.getState().runAction(toast!.id))
    expect(useLibraryDrafts.getState().drafts[404]).toEqual(draft)
  })
})
