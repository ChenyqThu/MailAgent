// @vitest-environment happy-dom
//
// 资料库写操作的反馈（移动 / 上传 / 另存解析版）：界面先生效，失败放回并说清原因，
// 重名时自动换一个名字。列表隐藏、确认框这类界面判据在 MountDelete / TrashView 里。

import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ReactNode } from 'react'

const { api } = vi.hoisted(() => ({
  api: {
    moveFile: vi.fn(),
    trashFile: vi.fn(),
    uploadFile: vi.fn(),
    createTextFile: vi.fn()
  }
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
// 选目录的对话框换成一个把回调露出来的替身：这里验的是选完之后发生什么。
const { picker } = vi.hoisted(() => ({
  picker: { current: null as null | { onConfirm(path: string): void } }
}))
vi.mock('@shared/components/library/FolderPickerDialog', () => ({
  FolderPickerDialog: (props: { onConfirm(path: string): void }) => {
    picker.current = props
    return null
  }
}))

import i18n from '@shared/i18n'
import { LIBRARY_VERSION_CONFLICT } from '@shared/api/library'
import { useLibraryUpload, useWithoutPendingTrash } from '@shared/components/library/hooks'
import {
  useLibraryFileActions,
  type LibraryFileActions
} from '@shared/components/library/useLibraryFileActions'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { LibraryFile, LibraryFolderPage } from '@shared/api/types/library'

await i18n.changeLanguage('en-US')

const FOLDER_KEY = ['library', 'folder', 'my-docs', '', 'name', 'asc']

function file(over: Partial<LibraryFile> = {}): LibraryFile {
  return {
    id: 1,
    mount_id: 0,
    rel_path: 'a.pdf',
    path: 'my-docs/a.pdf',
    parent_path: 'my-docs',
    filename: 'a.pdf',
    kind: 'pdf',
    mime: 'application/pdf',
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
    ...over
  }
}

let qc: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
)
const lastToast = () => useToastStore.getState().items.at(-1)
const listed = () =>
  qc
    .getQueryData<InfiniteData<LibraryFolderPage>>(FOLDER_KEY)!
    .pages.flatMap((p) => p.files.map((f) => f.id))

beforeEach(() => {
  vi.clearAllMocks()
  __resetDeferredCommits()
  __resetToastStore()
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData<InfiniteData<LibraryFolderPage>>(FOLDER_KEY, {
    pageParams: [0],
    pages: [
      {
        path: 'my-docs',
        folders: [],
        files: [file(), file({ id: 2, filename: 'b.pdf' })],
        total: 2,
        limit: 200,
        offset: 0,
        has_more: false
      }
    ]
  })
})
afterEach(cleanup)

describe('移动', () => {
  function renderActions(onMoved = vi.fn()) {
    const actions: { current: LibraryFileActions | null } = { current: null }
    const Harness = () => {
      actions.current = useLibraryFileActions({ onMoved })
      return <>{actions.current.dialogs}</>
    }
    render(<Harness />, { wrapper })
    const pick = (path: string): void => {
      act(() => actions.current!.move(file()))
      act(() => picker.current!.onConfirm(path))
    }
    return { pick, onMoved }
  }

  test('选完目录立即从原文件夹消失；成功后给撤销，撤销移回原文件夹', async () => {
    let finish: (moved: LibraryFile) => void = () => undefined
    api.moveFile.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const { pick, onMoved } = renderActions()
    pick('my-docs/合同')
    await waitFor(() => expect(listed()).toEqual([2]))

    const moved = file({ parent_path: 'my-docs/合同', path: 'my-docs/合同/a.pdf' })
    await act(async () => finish(moved))
    await waitFor(() => expect(lastToast()?.action?.kind).toBe('undo'))
    expect(lastToast()?.title).toContain('My docs / 合同')
    expect(onMoved).toHaveBeenCalledWith(moved)

    api.moveFile.mockResolvedValueOnce(file())
    await act(async () => lastToast()!.action!.onClick())
    await waitFor(() => expect(api.moveFile).toHaveBeenLastCalledWith(1, 'my-docs'))
  })

  test('目标有同名文件：放回原处，说的是重名，不是「内容被改过」', async () => {
    api.moveFile.mockRejectedValue(
      Object.assign(new Error('target already exists: my-docs/合同/a.pdf'), {
        code: 'E_INVALID_STATE'
      })
    )
    const { pick, onMoved } = renderActions()
    pick('my-docs/合同')
    await waitFor(() => expect(lastToast()?.variant).toBe('error'))
    expect(lastToast()?.detail).toBe(i18n.t('library.error.targetExists'))
    expect(listed()).toEqual([1, 2])
    expect(onMoved).not.toHaveBeenCalled()
  })

  test('文件已经不在磁盘上：同一个错误码，但不说成重名', async () => {
    api.moveFile.mockRejectedValue(
      Object.assign(new Error('file 1 is missing'), { code: 'E_INVALID_STATE' })
    )
    const { pick } = renderActions()
    pick('my-docs/合同')
    await waitFor(() => expect(lastToast()?.variant).toBe('error'))
    expect(lastToast()?.detail).not.toBe(i18n.t('library.error.targetExists'))
  })
})

describe('移到废纸篓的撤销窗口', () => {
  test('窗口内列表滤掉这个文件；往同一个位置传文件前先真正移走它', async () => {
    api.trashFile.mockResolvedValue(file({ status: 'trashed' }))
    api.uploadFile.mockResolvedValue(file({ id: 9 }))
    const { result } = renderHook(
      () => ({
        actions: useLibraryFileActions(),
        upload: useLibraryUpload(),
        visible: useWithoutPendingTrash([file(), file({ id: 2 })])
      }),
      { wrapper }
    )
    act(() => result.current.actions.trash(file()))
    expect(result.current.visible.map((f) => f.id)).toEqual([2])
    expect(api.trashFile).not.toHaveBeenCalled()

    // 大小写不同在 macOS 上也是同一个位置。
    await act(() =>
      result.current.upload('my-docs', [new File(['x'], 'A.PDF')]).then(() => undefined)
    )
    expect(api.trashFile).toHaveBeenCalledWith(1)
    expect(api.trashFile.mock.invocationCallOrder[0]).toBeLessThan(
      api.uploadFile.mock.invocationCallOrder[0]!
    )
  })
})

describe('写入之后', () => {
  test('⌘K 的资料搜索缓存也作废，再搜不会还列出已删的文件', async () => {
    const paletteKey = ['library', 'palette-search', 'a', 8, 'fts']
    qc.setQueryData(paletteKey, { hits: [] })
    api.trashFile.mockResolvedValue(file({ status: 'trashed' }))
    const { result } = renderHook(() => useLibraryFileActions(), { wrapper })
    act(() => result.current.trash(file()))
    flushDeferredCommits()
    await waitFor(() => expect(qc.getQueryState(paletteKey)?.isInvalidated).toBe(true))
  })
})

describe('上传', () => {
  test('最多同时传 3 个；一个失败不影响其余，汇总说的是成功的个数和去处', async () => {
    let inFlight = 0
    let peak = 0
    api.uploadFile.mockImplementation(async ({ filename }: { filename: string }) => {
      peak = Math.max(peak, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      if (filename === 'f2') throw new Error('boom')
      return file({ filename })
    })
    const { result } = renderHook(() => useLibraryUpload(), { wrapper })
    const files = Array.from({ length: 7 }, (_, i) => new File(['x'], `f${i}`))
    await act(() => result.current('my-docs', files).then(() => undefined))

    expect(api.uploadFile).toHaveBeenCalledTimes(7)
    expect(peak).toBe(3)
    const titles = useToastStore.getState().items.map((item) => item.title)
    expect(titles).toContain('Saved 6 files to “My docs”')
    expect(titles.some((title) => title.includes('f2'))).toBe(true)
    expect(titles.some((title) => title.startsWith('Importing'))).toBe(false)
  })
})

describe('另存解析版', () => {
  test('重名时换「(parsed 2)」，带 .md 扩展名', async () => {
    api.createTextFile
      .mockRejectedValueOnce(Object.assign(new Error('exists'), { code: LIBRARY_VERSION_CONFLICT }))
      .mockImplementation(async ({ filename }: { filename: string }) => file({ id: 5, filename }))
    const { result } = renderHook(() => useLibraryFileActions(), { wrapper })
    act(() => result.current.saveParsedMarkdown(file(), '# x'))
    await waitFor(() => expect(lastToast()?.title).toContain('a (parsed 2).md'))
    expect(api.createTextFile.mock.calls.map(([body]) => body.filename)).toEqual([
      'a (parsed).md',
      'a (parsed 2).md'
    ])
  })
})
