// @vitest-environment happy-dom
//
// 文件夹视图的多选与批量动作（r2-library-n03）。
//
// 判据：
//   ① ⌘ 点击切换、⇧ 点击连选、空格切换聚焦的那一项、⌘A 全选（输入框里不抢）、Esc 取消；
//   ② 只选库内文件：子文件夹不进选择，只读文件夹不出多选；
//   ③ 批量移动、批量移到废纸篓各是一个撤销窗口：一次撤销全部回来，窗口结束才真正写；
//   ④ 一批里有几个没做成：提示说清几个，没做成的回到原位。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { api } = vi.hoisted(() => ({
  api: { folder: vi.fn(), tree: vi.fn(), moveFile: vi.fn(), trashFile: vi.fn() }
}))
vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
// 选目录的对话框换成把回调和数量露出来的替身：这里验的是选完之后发生什么。
const { picker } = vi.hoisted(() => ({
  picker: {
    current: null as null | {
      open: boolean
      count?: number
      disabledPaths?: readonly string[]
      onConfirm(path: string): void
    }
  }
}))
vi.mock('@shared/components/library/FolderPickerDialog', () => ({
  FolderPickerDialog: (props: NonNullable<typeof picker.current>) => {
    picker.current = props
    return null
  }
}))

import i18n from '@shared/i18n'
import type { LibraryFile, LibraryFolderPage } from '@shared/api/types/library'
import { FolderView } from '@shared/components/library/FolderView'
import { useLibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { selectPaletteGroups, useCommandContext } from '@shared/state/command-context'
import { useLibraryTree } from '@shared/state/library-tree'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function file(id: number, over: Partial<LibraryFile> = {}): LibraryFile {
  const filename = `f${id}.pdf`
  return {
    id,
    mount_id: 0,
    rel_path: filename,
    path: `my-docs/${filename}`,
    parent_path: 'my-docs',
    filename,
    kind: 'pdf',
    mime: 'application/pdf',
    size_bytes: 12,
    mtime: 1_756_000_000,
    content_hash: `h${id}`,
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

function page(files: LibraryFile[]): LibraryFolderPage {
  return {
    path: 'my-docs',
    folders: [{ name: 'plans', path: 'my-docs/plans', file_count: 1 }],
    files,
    total: files.length,
    limit: 200,
    offset: 0,
    has_more: false
  }
}

let folderFiles: LibraryFile[]
const onOpenFile = vi.fn()

function Harness({ readonly = false }: { readonly?: boolean }) {
  const actions = useLibraryFileActions()
  return (
    <>
      <FolderView
        path="my-docs"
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
        onSearchLibrary={vi.fn()}
      />
      {actions.dialogs}
    </>
  )
}

async function renderView(readonly = false): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <Harness readonly={readonly} />
    </QueryClientProvider>
  )
  await screen.findByLabelText('打开「f1.pdf」')
}

const fileButton = (id: number): HTMLElement => screen.getByLabelText(`打开「f${id}.pdf」`)
const selectedIds = (): number[] =>
  [...document.querySelectorAll('[data-selected]')].map((el) =>
    Number(/f(\d+)\.pdf/.exec(el.textContent ?? '')?.[1])
  )
const bar = (): HTMLElement | null => screen.queryByTestId('library-selection-bar')
const lastToast = () => useToastStore.getState().items.at(-1)
const shownIds = (): number[] =>
  screen
    .queryAllByLabelText(/^打开「f\d+\.pdf」$/)
    .map((el) => Number(/f(\d+)/.exec(el.getAttribute('aria-label') ?? '')?.[1]))

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  __resetDeferredCommits()
  __resetToastStore()
  useLibraryTree.setState({ view: 'grid' })
  folderFiles = [file(1), file(2), file(3), file(4)]
  api.folder.mockImplementation(() => Promise.resolve(page(folderFiles)))
  api.tree.mockResolvedValue({ folders: [], mounts: [], file_count: 0 })
})
afterEach(cleanup)

describe('勾选框', () => {
  test.each(['grid', 'list'] as const)(
    '%s：点勾选框选中，不打开文件；⇧ 点击连着选',
    async (view) => {
      await renderView()
      act(() => useLibraryTree.setState({ view }))
      const box = (id: number): HTMLElement =>
        screen.getByRole('checkbox', { name: new RegExp(`f${id}\\.pdf`) })
      fireEvent.click(box(1))
      expect(selectedIds()).toEqual([1])
      fireEvent.click(box(3), { shiftKey: true })
      expect(selectedIds()).toEqual([1, 2, 3])
      fireEvent.click(box(2))
      expect(selectedIds()).toEqual([1, 3])
      expect(onOpenFile).not.toHaveBeenCalled()
    }
  )

  test('只读文件夹不能多选，没有勾选框', async () => {
    await renderView(true)
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})

describe('多选', () => {
  test('普通点击照常打开；⌘ 点击切换选中，不打开', async () => {
    await renderView()
    fireEvent.click(fileButton(1))
    expect(onOpenFile).toHaveBeenCalledTimes(1)
    expect(bar()).toBeNull()

    fireEvent.click(fileButton(2), { metaKey: true })
    fireEvent.click(fileButton(4), { metaKey: true })
    expect(onOpenFile).toHaveBeenCalledTimes(1)
    expect(selectedIds()).toEqual([2, 4])
    expect(within(bar()!).getByText('已选 2 个')).toBeTruthy()

    fireEvent.click(fileButton(2), { metaKey: true })
    expect(selectedIds()).toEqual([4])
  })

  test('⇧ 点击从上一次点选的那一项连到这一项', async () => {
    await renderView()
    fireEvent.click(fileButton(1), { metaKey: true })
    fireEvent.click(fileButton(3), { shiftKey: true })
    expect(selectedIds()).toEqual([1, 2, 3])
    expect(onOpenFile).not.toHaveBeenCalled()
  })

  test('空格切换聚焦的那一项；⌘A 全选文件（子文件夹不算）；Esc 取消', async () => {
    await renderView()
    const second = fileButton(2)
    second.focus()
    fireEvent.keyDown(second, { key: ' ' })
    expect(selectedIds()).toEqual([2])
    fireEvent.keyDown(second, { key: ' ' })
    expect(selectedIds()).toEqual([])

    fireEvent.keyDown(second, { key: 'a', metaKey: true })
    expect(selectedIds()).toEqual([1, 2, 3, 4])
    expect(screen.getByTestId('library-folder-tile').hasAttribute('data-selected')).toBe(false)
    expect(within(bar()!).getByText('已选 4 个')).toBeTruthy()

    fireEvent.keyDown(second, { key: 'Escape' })
    expect(selectedIds()).toEqual([])
    expect(bar()).toBeNull()
  })

  test('点「取消选择」：工具条收起，焦点回到列表，不掉到 body 上', async () => {
    await renderView()
    fireEvent.click(fileButton(2), { metaKey: true })
    const clear = within(bar()!).getByRole('button', { name: '取消选择' })
    clear.focus()
    fireEvent.click(clear)
    expect(bar()).toBeNull()
    expect(document.activeElement?.hasAttribute('data-nav-item')).toBe(true)
  })

  test('⌘A 在过滤框里是全选文字，不选文件', async () => {
    await renderView()
    const input = screen.getByLabelText('在当前文件夹中过滤')
    input.focus()
    fireEvent.keyDown(input, { key: 'a', metaKey: true })
    expect(selectedIds()).toEqual([])
  })

  test('有选择时过滤框还在：列表正按过滤词筛着，用户要看得见', async () => {
    await renderView()
    const input = screen.getByLabelText('在当前文件夹中过滤') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'f' } })
    fireEvent.click(fileButton(2), { metaKey: true })
    expect(bar()).not.toBeNull()
    expect((screen.getByLabelText('在当前文件夹中过滤') as HTMLInputElement).value).toBe('f')
  })

  test('只读文件夹没有多选：⌘ 点击照常打开', async () => {
    await renderView(true)
    fireEvent.click(fileButton(1), { metaKey: true })
    expect(onOpenFile).toHaveBeenCalledTimes(1)
    expect(selectedIds()).toEqual([])
  })

  test('有选择时 ⌘K 出现「已选的 N 个文件」一组', async () => {
    await renderView()
    fireEvent.click(fileButton(1), { metaKey: true })
    fireEvent.click(fileButton(2), { metaKey: true })
    const groups = selectPaletteGroups(useCommandContext.getState().registrations)
    const group = groups.find((g) => g.title === '已选的 2 个文件')
    expect(group?.commands.map((c) => c.id)).toEqual(
      expect.arrayContaining(['move-selected', 'trash-selected', 'clear-selection'])
    )
  })
})

describe('批量动作', () => {
  async function selectFirstThree(): Promise<void> {
    await renderView()
    fireEvent.click(fileButton(1), { metaKey: true })
    fireEvent.click(fileButton(3), { shiftKey: true })
  }

  test('批量移动：一个撤销窗口，撤销后全部回来，什么都没写', async () => {
    await selectFirstThree()
    fireEvent.click(within(bar()!).getByRole('button', { name: /移到…/ }))
    expect(picker.current?.count).toBe(3)
    expect(picker.current?.disabledPaths).toEqual(['my-docs'])
    act(() => picker.current!.onConfirm('my-docs/plans'))

    await waitFor(() => expect(shownIds()).toEqual([4]))
    expect(bar()).toBeNull()
    const toast = lastToast()!
    expect(toast.title).toBe('已把 3 个文件移到「我的文档 / plans」')
    expect(toast.action?.kind).toBe('undo')

    act(() => toast.action!.onClick())
    await waitFor(() => expect(shownIds()).toEqual([1, 2, 3, 4]))
    expect(api.moveFile).not.toHaveBeenCalled()
  })

  test('批量移动：窗口结束才逐个移动；有一个没移成，提示说清数量，它回到原位', async () => {
    await selectFirstThree()
    fireEvent.click(within(bar()!).getByRole('button', { name: /移到…/ }))
    act(() => picker.current!.onConfirm('my-docs/plans'))
    await waitFor(() => expect(shownIds()).toEqual([4]))

    api.moveFile.mockImplementation((id: number) =>
      id === 2
        ? Promise.reject(Object.assign(new Error('boom'), { code: 'E_INTERNAL' }))
        : Promise.resolve(file(id, { parent_path: 'my-docs/plans' }))
    )
    folderFiles = [file(2), file(4)]
    await act(async () => flushDeferredCommits())

    await waitFor(() => expect(lastToast()?.variant).toBe('error'))
    expect(api.moveFile.mock.calls.map(([id, to]) => [id, to])).toEqual([
      [1, 'my-docs/plans'],
      [2, 'my-docs/plans'],
      [3, 'my-docs/plans']
    ])
    expect(lastToast()?.title).toBe('有 1 个文件没能移动')
    await waitFor(() => expect(shownIds()).toEqual([2, 4]))
  })

  test('批量移到废纸篓：一条撤销；撤销后全部回来，没调删除', async () => {
    await selectFirstThree()
    fireEvent.click(within(bar()!).getByRole('button', { name: '移到废纸篓' }))
    await waitFor(() => expect(shownIds()).toEqual([4]))
    const toast = lastToast()!
    expect(toast.title).toBe('已把 3 个文件移到废纸篓')
    act(() => toast.action!.onClick())
    await waitFor(() => expect(shownIds()).toEqual([1, 2, 3, 4]))
    expect(api.trashFile).not.toHaveBeenCalled()
  })

  test('批量移到废纸篓：两个失败，提示说「有 2 个」，它们回到原位', async () => {
    await selectFirstThree()
    fireEvent.click(within(bar()!).getByRole('button', { name: '移到废纸篓' }))
    await waitFor(() => expect(shownIds()).toEqual([4]))

    api.trashFile.mockImplementation((id: number) =>
      id === 1 ? Promise.resolve() : Promise.reject(new Error('offline'))
    )
    folderFiles = [file(2), file(3), file(4)]
    await act(async () => flushDeferredCommits())

    await waitFor(() => expect(lastToast()?.title).toBe('有 2 个文件没能移到废纸篓'))
    expect(api.trashFile).toHaveBeenCalledTimes(3)
    await waitFor(() => expect(shownIds()).toEqual([2, 3, 4]))
  })

  test('批量移到废纸篓：同时在路上的请求最多 6 个，全部做完，失败照样逐个报', async () => {
    folderFiles = Array.from({ length: 10 }, (_, i) => file(i + 1))
    await renderView()
    fireEvent.click(fileButton(1), { metaKey: true })
    fireEvent.click(fileButton(10), { shiftKey: true })
    fireEvent.click(within(bar()!).getByRole('button', { name: '移到废纸篓' }))
    await waitFor(() => expect(shownIds()).toEqual([]))

    let inFlight = 0
    let peak = 0
    api.trashFile.mockImplementation(async (id: number) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      if (id === 9) throw new Error('offline')
    })
    folderFiles = [file(9)]
    await act(async () => useToastStore.getState().dismiss(lastToast()!.id))

    await waitFor(() => expect(lastToast()?.title).toBe('有 1 个文件没能移到废纸篓'))
    expect(api.trashFile).toHaveBeenCalledTimes(10)
    expect(peak).toBe(6)
    await waitFor(() => expect(shownIds()).toEqual([9]))
  })

  test('撤销窗口里关窗：10 个请求当场全部发出，不排队等页面卸载后才发', async () => {
    folderFiles = Array.from({ length: 10 }, (_, i) => file(i + 1))
    await renderView()
    fireEvent.click(fileButton(1), { metaKey: true })
    fireEvent.click(fileButton(10), { shiftKey: true })
    fireEvent.click(within(bar()!).getByRole('button', { name: '移到废纸篓' }))
    await waitFor(() => expect(shownIds()).toEqual([]))

    api.trashFile.mockImplementation(() => new Promise(() => {}))
    flushDeferredCommits()
    await Promise.resolve()
    expect(api.trashFile).toHaveBeenCalledTimes(10)
  })

  test('本机文件夹（挂载区）的文件不进批量废纸篓，按钮说明原因', async () => {
    folderFiles = [file(1, { mount_id: 7 }), file(2, { mount_id: 7 })]
    await renderView()
    fireEvent.click(fileButton(1), { metaKey: true })
    fireEvent.click(fileButton(2), { metaKey: true })
    const trashButton = within(bar()!).getByRole('button', { name: '移到废纸篓' })
    expect(trashButton.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(trashButton)
    expect(lastToast()).toBeUndefined()
  })
})
