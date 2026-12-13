// @vitest-environment happy-dom
//
// 资料库左树的加载态与失败态（library-07）：
//   · 读失败时树顶说「文件夹列表没能加载出来」并给「重新加载」，不画成几个空根目录了事；
//   · 加载中挂载分组的位置先用骨架占住，不先露出废纸篓再被挤下去；
//   · 不可用的挂载根，警告图标悬停说明原因。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: { tree: vi.fn(), mounts: vi.fn() }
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

import i18n from '@shared/i18n'
import { LibraryTreePanel } from '@shared/components/library/LibraryTreePanel'
import { MOUNTS_GROUP_PATH } from '@shared/components/library/tree'
import { resetLibraryTreeState } from '@shared/state/library-tree'
import type { LibraryTreeResponse } from '@shared/api/types/library'

const FOLDER_ACTIONS = { create: vi.fn(), rename: vi.fn(), trash: vi.fn(), dialog: null }

await i18n.changeLanguage('zh-CN')

const TREE: LibraryTreeResponse = {
  folders: [
    { path: 'my-docs', parent_path: '', name: 'my-docs', mount_id: 0, file_count: 2 },
    { path: '@工作区', parent_path: '', name: '@工作区', mount_id: 7, file_count: 0 }
  ],
  mounts: [
    {
      id: 7,
      label: '工作区',
      path: '@工作区',
      mode: 'rw',
      status: 'unavailable',
      file_count: 0
    }
  ],
  file_count: 2
} as LibraryTreeResponse

function renderTree(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <LibraryTreePanel
        selectedPath="my-docs"
        expanded={new Set<string>([MOUNTS_GROUP_PATH])}
        searchQuery=""
        onSearchChange={vi.fn()}
        onSelectFolder={vi.fn()}
        onExpandedChange={vi.fn()}
        onNewMarkdown={vi.fn()}
        onImport={vi.fn()}
        onReveal={vi.fn()}
        onOpenDraft={vi.fn()}
        folderActions={FOLDER_ACTIONS}
      />
    </QueryClientProvider>
  )
}

function rowLabels(): string[] {
  return Array.from(document.querySelectorAll('[role="treeitem"]')).map(
    (el) => el.textContent?.trim() ?? ''
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.removeItem('mailagent.library.tree.v1')
  resetLibraryTreeState()
})

afterEach(() => cleanup())

describe('资料库左树：加载中 / 读失败', () => {
  test('读失败 → 树顶说「没能加载出来」+ 重新加载；读到后提示消失', async () => {
    api.tree.mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' }))
    api.tree.mockResolvedValueOnce(TREE)
    renderTree()

    await waitFor(() => expect(screen.getByText(i18n.t('library.tree.loadFailed'))).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    await waitFor(() => expect(screen.queryByText(i18n.t('library.tree.loadFailed'))).toBeNull())
    expect(api.tree).toHaveBeenCalledTimes(2)
  })

  test('加载中 → 挂载分组的位置是骨架，废纸篓先不出', () => {
    api.tree.mockReturnValue(new Promise(() => {}))
    renderTree()

    expect(screen.getByTestId('library-tree-loading')).toBeTruthy()
    expect(rowLabels()).not.toContain(i18n.t('library.tree.roots.trash'))
    // 内置根照常可点（目录尚未建 ≠ 不能点）。
    expect(rowLabels()).toContain(i18n.t('library.tree.roots.my-docs'))
  })
})

describe('不可用的挂载根', () => {
  test('警告图标悬停说明原因', async () => {
    api.tree.mockResolvedValue(TREE)
    renderTree()

    const icon = await waitFor(() => {
      const el = document.querySelector('[data-library-mount-warning]')
      expect(el).toBeTruthy()
      return el as HTMLElement
    })
    fireEvent.mouseEnter(icon)
    await waitFor(() =>
      expect(screen.getByText(i18n.t('library.tree.mountUnavailable'))).toBeTruthy()
    )
  })
})
