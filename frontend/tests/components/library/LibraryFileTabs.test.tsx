// @vitest-environment happy-dom
//
// 资料库的文件标签：怎么开出来、什么时候复用、什么不占标签、改名和删除之后标签怎么跟。
// 渲染整页，只把 API 换成内存里的一份。
import { StrictMode, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, route } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    folder: vi.fn(),
    file: vi.fn(),
    text: vi.fn(),
    search: vi.fn(),
    writeFile: vi.fn(),
    trashFile: vi.fn(),
    restoreFile: vi.fn(),
    moveFile: vi.fn(),
    history: vi.fn(),
    attachmentText: vi.fn()
  },
  route: { href: '/library', navigate: vi.fn() }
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
  useRouterState: ({ select }: { select(s: unknown): unknown }) =>
    select({ location: { href: route.href } }),
  useNavigate: () => route.navigate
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
import { reopenClosedTab } from '@shared/state/tab-commands'
import { selectActiveId, useTabWorkspace } from '@shared/state/tab-workspace'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { useLibraryDrafts } from '@shared/state/library-drafts'
import { resetLibraryTreeState, useLibraryTree } from '@shared/state/library-tree'
import type { LibraryFileDetail } from '@shared/api/types/library'

await i18n.changeLanguage('zh-CN')

function file(id: number, filename: string, parent = 'my-docs'): LibraryFileDetail {
  return {
    id,
    mount_id: 0,
    rel_path: filename,
    path: `${parent}/${filename}`,
    parent_path: parent,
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

const ATTACHMENT = {
  ...file(0, 'quote.pdf', 'mail-attachments'),
  id: null,
  attachment_id: 77,
  is_projection: true,
  kind: 'pdf',
  mime: 'application/pdf'
} as unknown as LibraryFileDetail

/** 服务端此刻的样子；用例按需改。 */
let files: LibraryFileDetail[]

function renderPage(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // 两个入口都包 StrictMode：每个 effect 会先跑一遍再清掉重跑。
  render(
    <StrictMode>
      <QueryClientProvider client={qc}>
        <LibraryWorkspace />
      </QueryClientProvider>
    </StrictMode>
  )
  return qc
}

const opener = (key: number | string): HTMLElement =>
  document.querySelector(
    `[data-file-key="${typeof key === 'number' ? `f:${key}` : key}"]`
  ) as HTMLElement
const tabs = (): string[] => useTabWorkspace.getState().tabs.map((tab) => tab.id)
const titleOf = (id: string): string | undefined =>
  useTabWorkspace.getState().tabs.find((tab) => tab.id === id)?.title
const active = (): string | null => selectActiveId(useTabWorkspace.getState())
const middleClick = (el: HTMLElement): boolean =>
  fireEvent(el, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
const preview = (): HTMLElement | null => screen.queryByTestId('library-preview-back')

async function listed(id: number): Promise<HTMLElement> {
  await waitFor(() => expect(opener(id)).toBeTruthy())
  return opener(id)
}

/** 点开并等内容读出来。 */
async function openAndLoad(id: number): Promise<void> {
  fireEvent.click(await listed(id))
  await screen.findByRole('button', { name: i18n.t('library.actions.edit') })
}

async function openInNewTabFromMenu(el: HTMLElement): Promise<void> {
  fireEvent.contextMenu(el)
  fireEvent.click(await screen.findByRole('menuitem', { name: i18n.t('tabs.openInNewTab') }))
}

async function searchRows(): Promise<HTMLElement[]> {
  fireEvent.change(screen.getByTestId('library-search-input'), { target: { value: '正文' } })
  return screen.findAllByTestId('library-search-row')
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  __resetDeferredCommits()
  window.localStorage.clear()
  resetLibraryTreeState()
  __resetToastStore()
  useLibraryDrafts.setState({ drafts: {} })
  useTabWorkspace.setState({
    tabs: [],
    domain: 'library',
    selected: {},
    maxTabs: 8,
    closedStack: []
  })
  route.href = '/library'
  files = [file(1, 'a.md'), file(2, 'b.md'), file(3, 'c.md'), file(4, 'd.md', 'agent-docs')]
  api.tree.mockResolvedValue({
    folders: ['my-docs', 'agent-docs'].map((path) => ({
      path,
      parent_path: '',
      name: path,
      mount_id: 0,
      file_count: 3
    })),
    mounts: [],
    file_count: 4
  })
  api.folder.mockImplementation(async (path: string) => {
    const rows =
      path === 'mail-attachments'
        ? [ATTACHMENT]
        : files.filter((f) =>
            path === '.trash'
              ? f.status === 'trashed'
              : f.parent_path === path && f.status !== 'trashed'
          )
    return {
      path,
      folders: [],
      files: rows,
      total: rows.length,
      offset: 0,
      limit: 200,
      has_more: false
    }
  })
  api.file.mockImplementation(async (id: number) => {
    const found = files.find((f) => f.id === id)
    if (found === undefined) throw Object.assign(new Error('gone'), { code: 'E_NOT_FOUND' })
    return found
  })
  api.search.mockImplementation(async (_q: string, _l: number, mode?: string) => ({
    hits: files.map((f) => ({ ...f, snippet: '正文', rank: -1, match: 'text', lane: 'fts' })),
    total: files.length,
    warnings: [],
    search_mode: mode ?? 'fts',
    semantic: { available: true, model: 'm', chunks: 1 }
  }))
})

afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('点开文件', () => {
  test('接着点别的文件：还是那一个标签；保留之后再点才新开', async () => {
    renderPage()
    fireEvent.click(await listed(1))
    expect(tabs()).toEqual(['file:1'])
    expect(titleOf('file:1')).toBe('a.md')
    fireEvent.click(opener(2))
    expect(tabs()).toEqual(['file:2'])

    act(() => useTabWorkspace.getState().updateTab('file:2', { pinned: true }))
    fireEvent.click(opener(3))
    expect(tabs()).toEqual(['file:2', 'file:3'])
    expect(active()).toBe('file:3')
  })

  test('有没保存草稿的文件标签不会被换掉', async () => {
    renderPage()
    fireEvent.click(await listed(1))
    act(() => useLibraryDrafts.getState().set(1, { text: '写到一半', note: '', baseHash: 'h1' }))
    fireEvent.click(opener(2))
    expect(tabs()).toEqual(['file:1', 'file:2'])
  })

  test('右键「在新标签页打开」和中键点击：另开一个，原来的留着', async () => {
    renderPage()
    fireEvent.click(await listed(1))
    await openInNewTabFromMenu(opener(2))
    expect(tabs()).toEqual(['file:1', 'file:2'])
    middleClick(opener(3))
    expect(tabs()).toEqual(['file:1', 'file:2', 'file:3'])
    expect(active()).toBe('file:3')
  })

  test('文件夹里 ⌘ 点击是多选，不开标签', async () => {
    renderPage()
    fireEvent.click(await listed(1), { metaKey: true })
    expect(tabs()).toEqual([])
    expect(preview()).toBeNull()
  })

  test('搜索结果里：点击换掉当前标签；⌘ 点击、中键、右键菜单另开', async () => {
    renderPage()
    let rows = await searchRows()
    fireEvent.click(rows[0])
    fireEvent.click(rows[1])
    expect(tabs()).toEqual(['file:2'])
    fireEvent.click(rows[2], { metaKey: true })
    expect(tabs()).toEqual(['file:2', 'file:3'])
    middleClick(rows[3])
    expect(tabs()).toEqual(['file:2', 'file:3', 'file:4'])
    fireEvent.click(await screen.findByTestId('library-preview-back'))
    rows = screen.getAllByTestId('library-search-row')
    await openInNewTabFromMenu(rows[0])
    expect(tabs()).toEqual(['file:2', 'file:3', 'file:4', 'file:1'])
  })
})

describe('文件夹和标签', () => {
  test('点树里的文件夹回到文件夹视图：标签留着，没有高亮；点标签又回到文件', async () => {
    renderPage()
    fireEvent.click(await listed(1))
    await waitFor(() => expect(preview()).not.toBeNull())
    fireEvent.click(screen.getByText(i18n.t('library.tree.roots.agent-docs')))
    expect(preview()).toBeNull()
    expect(tabs()).toEqual(['file:1'])
    expect(active()).toBeNull()

    act(() => useTabWorkspace.getState().activateTab('file:1'))
    await waitFor(() => expect(preview()).not.toBeNull())
    // 左树跟到这个文件所在的文件夹，「返回」也回到那里。
    await waitFor(() => expect(useLibraryTree.getState().selectedPath).toBe('my-docs'))
  })

  test('关掉正看着的文件标签：接着看最近用过的那个；关光了回到文件夹', async () => {
    renderPage()
    fireEvent.click(await listed(1))
    middleClick(opener(2))
    act(() => useTabWorkspace.getState().closeTab('file:2'))
    expect(active()).toBe('file:1')
    act(() => useTabWorkspace.getState().closeTab('file:1'))
    expect(preview()).toBeNull()
    expect(opener(1)).toBeTruthy()
  })
})

describe('不占标签的文件', () => {
  test('邮件附件：没有资料库编号，直接预览，不开标签；右键菜单里没有「在新标签页打开」', async () => {
    renderPage()
    act(() => useLibraryTree.getState().selectFolder('mail-attachments'))
    await waitFor(() => expect(opener('a:77')).toBeTruthy())
    fireEvent.contextMenu(opener('a:77'))
    await screen.findByRole('menuitem', { name: i18n.t('library.folder.menuOpen') })
    expect(screen.queryByRole('menuitem', { name: i18n.t('tabs.openInNewTab') })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: i18n.t('library.folder.menuOpen') }))
    await waitFor(() => expect(preview()).not.toBeNull())
    expect(tabs()).toEqual([])
  })

  test('废纸篓里的文件：直接预览，不开标签；恢复之后再点才开', async () => {
    files[0] = { ...files[0], status: 'trashed' }
    const qc = renderPage()
    act(() => useLibraryTree.getState().selectFolder('.trash'))
    fireEvent.click(await listed(1))
    await waitFor(() => expect(preview()).not.toBeNull())
    expect(tabs()).toEqual([])

    files[0] = file(1, 'a.md')
    await act(async () => void (await qc.invalidateQueries()))
    act(() => useLibraryTree.getState().selectFolder('my-docs'))
    fireEvent.click(await listed(1))
    expect(tabs()).toEqual(['file:1'])
  })
})

describe('改名、移动、删除', () => {
  test('在别处改了名：标签标题跟着变，没停在它上面也一样', async () => {
    const qc = renderPage()
    await openAndLoad(1)
    middleClick(opener(2))
    await waitFor(() => expect(api.file).toHaveBeenCalledWith(2))
    files[0] = file(1, '新名字.md')
    await act(async () => void (await qc.invalidateQueries()))
    await waitFor(() => expect(titleOf('file:1')).toBe('新名字.md'))
    expect(active()).toBe('file:2')
  })

  test('删除正看着的文件：标签关掉、回到文件夹；⌘⇧T 找不回它，点「撤销」重新打开', async () => {
    renderPage()
    await openAndLoad(1)
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('common.more') }))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: i18n.t('library.actions.moveToTrash') })
    )
    expect(tabs()).toEqual([])
    expect(preview()).toBeNull()
    act(() => void reopenClosedTab())
    expect(tabs()).toEqual([])

    const toast = useToastStore.getState().items.at(-1)
    act(() => toast?.action?.onClick())
    await waitFor(() => expect(tabs()).toEqual(['file:1']))
    await waitFor(() => expect(preview()).not.toBeNull())
    expect(api.trashFile).not.toHaveBeenCalled()
  })

  test('没停在它上面的标签：在列表里删掉文件，标签也关掉', async () => {
    renderPage()
    await openAndLoad(1)
    fireEvent.click(screen.getByTestId('library-preview-back'))
    expect(tabs()).toEqual(['file:1'])
    fireEvent.keyDown(opener(1), { key: 'Delete' })
    await waitFor(() => expect(tabs()).toEqual([]))
    await act(async () => void (await flushDeferredCommits()))
  })

  test('后台那边文件没了：只关掉它的标签，正看着的不动', async () => {
    const qc = renderPage()
    await openAndLoad(1)
    middleClick(opener(2))
    await waitFor(() => expect(titleOf('file:2')).toBe('b.md'))
    files = files.filter((f) => f.id !== 1)
    await act(async () => void (await qc.invalidateQueries()))
    await waitFor(() => expect(tabs()).toEqual(['file:2']))
    expect(active()).toBe('file:2')
    expect(preview()).not.toBeNull()
  })

  test('只是一时读不到：标签留着', async () => {
    const qc = renderPage()
    await openAndLoad(1)
    api.file.mockRejectedValue(Object.assign(new Error('offline'), { code: 'E_NETWORK' }))
    await act(async () => void (await qc.invalidateQueries()))
    expect(tabs()).toEqual(['file:1'])
  })
})

describe('从链接打开（/library?file=）', () => {
  test('和点文件一样：复用没保留的标签，左树到它的文件夹，用完把参数去掉', async () => {
    useTabWorkspace.getState().browseTab('file', 1, 'a.md')
    route.href = '/library?file=4'
    renderPage()
    await waitFor(() => expect(tabs()).toEqual(['file:4']))
    expect(titleOf('file:4')).toBe('d.md')
    expect(useLibraryTree.getState().selectedPath).toBe('agent-docs')
    await waitFor(() =>
      expect(route.navigate).toHaveBeenCalledWith({ to: '/library', search: {}, replace: true })
    )
  })

  test('文件已经没了：说明一声，不留下空标签', async () => {
    route.href = '/library?file=99'
    renderPage()
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)?.title).toBe(
        i18n.t('library.deeplink.missingToast')
      )
    )
    expect(tabs()).toEqual([])
  })
})
