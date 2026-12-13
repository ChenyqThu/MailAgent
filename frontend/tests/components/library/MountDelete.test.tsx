// @vitest-environment happy-dom
//
// 挂载区删除走系统废纸篓（F12 / design §8.2；task 09-03）。
//
// 🔴 服务端对挂载区文件的 `DELETE /library/file/{id}` **恒拒** `E_AUTH_FAILED` —— 那不是缺陷，
// 是「我们不接管用户自己目录里的文件」。所以 renderer 这一侧必须按 `mount_id` 分流：
//   · `mount_id > 0` → 主进程 `shell.trashItem`（`trashLibraryTarget`），**一次 `trashFile` 都不发**，
//     删完让那个挂载对账一次（否则那行会以 present 的样子留在列表里）；
//   · `mount_id === 0` → 库内 `.trash`（`DELETE /library/file/{id}`），IPC 一次都不调。
// 文案同样在菜单层就分开（F12）：挂载区那条是「移到系统废纸篓」，别让用户以为进的是库内废纸篓。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, trashLibraryTarget } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    file: vi.fn(),
    text: vi.fn(),
    trashFile: vi.fn(),
    rescan: vi.fn(),
    inlineUrl: vi.fn(() => ''),
    attachment: vi.fn(),
    attachmentText: vi.fn(),
    attachmentInlineUrl: vi.fn(() => '')
  },
  trashLibraryTarget: vi.fn()
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
// `openTargetOf` 用真的（它就是「file id 还是 attachment id」那条判据），只替身掉 IPC 本身。
// 移到系统废纸篓只有桌面应用做得到：这里按桌面端测。
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canInvokeElectronIpc: () => true
}))
vi.mock('@shared/components/library/libraryIpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trashLibraryTarget
}))
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div data-testid="md">{text}</div>
}))

import i18n from '@shared/i18n'
import { FilePreview } from '@shared/components/library/FilePreview'
import { useLibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import { LIBRARY_TRASH_HIDE_SCOPE } from '@shared/components/library/fileMeta'
import {
  __resetDeferredCommits,
  flushDeferredCommits,
  isDeferredHidden
} from '@shared/lib/deferredCommit'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { LibraryFileDetail } from '@shared/api/types/library'

await i18n.changeLanguage('en-US')

const MOUNT_ID = 7

function detail(mountId: number): LibraryFileDetail {
  return {
    id: 1,
    mount_id: mountId,
    rel_path: 'note.md',
    path: mountId > 0 ? '@工作区/note.md' : 'my-docs/note.md',
    parent_path: mountId > 0 ? '@工作区' : 'my-docs',
    filename: 'note.md',
    kind: 'markdown',
    mime: 'text/markdown',
    size_bytes: 12,
    mtime: 1_756_000_000,
    content_hash: 'h',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000,
    content: 'body'
  }
}

function treeWithMount() {
  return {
    folders: [],
    mounts: [
      {
        id: MOUNT_ID,
        label: '工作区',
        path: '@工作区',
        mode: 'rw' as const,
        status: 'ok' as const,
        file_count: 1
      }
    ],
    file_count: 1
  }
}

const handlers = { onTrashed: vi.fn(), onRestored: vi.fn() }

/** 确认框写明是哪个文件，按钮说的也是「移到系统废纸篓」。 */
async function confirmInDialog(): Promise<void> {
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('note.md')
  fireEvent.click(
    within(dialog).getByRole('button', { name: i18n.t('library.trash.moveToSystemTrash') })
  )
}

function Harness(): React.JSX.Element {
  const actions = useLibraryFileActions(handlers)
  return (
    <>
      <FilePreview
        fileRef={{ id: 1 }}
        actions={actions}
        onBack={vi.fn()}
        backLabel="my-docs"
        onSelectFile={vi.fn()}
        onChat={vi.fn()}
      />
      {actions.dialogs}
    </>
  )
}

/** 打开预览头部的「更多」，取其中一项。 */
async function menuItem(name: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: i18n.t('common.more') }))
  // 名字后面可能跟着快捷键。
  return screen.findByRole('menuitem', { name: new RegExp(`^${name}`) })
}

function renderPreview(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <Harness />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetDeferredCommits()
  __resetToastStore()
  api.tree.mockResolvedValue(treeWithMount())
  api.text.mockResolvedValue({ file_id: 1, markdown: 'body', text_status: 'extracted' })
  api.trashFile.mockResolvedValue(detail(0))
  api.rescan.mockResolvedValue({ scanned: 1, added: 0, updated: 0, missing: 1, elapsed_ms: 3 })
  trashLibraryTarget.mockResolvedValue({ ok: true })
})

afterEach(cleanup)

describe('挂载区删除（F12）', () => {
  test('🔴 挂载区：走系统废纸篓 + 对账，一次 trashFile 都不发', async () => {
    api.file.mockResolvedValue(detail(MOUNT_ID))
    renderPreview()

    // 菜单文案在这一层就分开了。
    const del = await menuItem(i18n.t('library.trash.moveToSystemTrash'))
    fireEvent.click(del)
    await confirmInDialog()

    await waitFor(() =>
      expect(trashLibraryTarget).toHaveBeenCalledWith({ kind: 'file', fileId: 1 })
    )
    expect(api.trashFile).not.toHaveBeenCalled()
    await waitFor(() => expect(api.rescan).toHaveBeenCalledWith(MOUNT_ID))
  })

  test('库内：不弹确认，立即离开预览；窗口结束才调 trashFile，IPC 一次都不调', async () => {
    api.file.mockResolvedValue(detail(0))
    renderPreview()

    fireEvent.click(
      await menuItem(i18n.t('library.actions.moveToTrash'))
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(handlers.onTrashed).toHaveBeenCalled()
    expect(api.trashFile).not.toHaveBeenCalled()

    flushDeferredCommits()
    await waitFor(() => expect(api.trashFile).toHaveBeenCalledWith(1))
    expect(trashLibraryTarget).not.toHaveBeenCalled()
    expect(api.rescan).not.toHaveBeenCalled()
  })

  test('库内：撤销就不写盘，并把用户带回这个文件', async () => {
    api.file.mockResolvedValue(detail(0))
    renderPreview()
    fireEvent.click(
      await menuItem(i18n.t('library.actions.moveToTrash'))
    )
    expect(isDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE, 1)).toBe(true)

    useToastStore.getState().items.at(-1)!.action!.onClick()
    flushDeferredCommits()
    expect(api.trashFile).not.toHaveBeenCalled()
    expect(isDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE, 1)).toBe(false)
    expect(handlers.onRestored).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
  })

  test('库内：提交失败把文件放回列表，并说清没成', async () => {
    api.file.mockResolvedValue(detail(0))
    api.trashFile.mockRejectedValue(new Error('boom'))
    renderPreview()
    fireEvent.click(
      await menuItem(i18n.t('library.actions.moveToTrash'))
    )
    flushDeferredCommits()
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)?.title).toBe(
        i18n.t('library.trash.trashFailed')
      )
    )
    expect(isDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE, 1)).toBe(false)
  })

  test('系统废纸篓失败 → 不谎报成功（不发对账、确认框留着）', async () => {
    api.file.mockResolvedValue(detail(MOUNT_ID))
    trashLibraryTarget.mockResolvedValue({ ok: false, code: 'E_INTERNAL', message: 'denied' })
    renderPreview()

    fireEvent.click(
      await menuItem(i18n.t('library.trash.moveToSystemTrash'))
    )
    await confirmInDialog()

    await waitFor(() => expect(trashLibraryTarget).toHaveBeenCalled())
    expect(api.rescan).not.toHaveBeenCalled()
    expect(api.trashFile).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
  })
})
