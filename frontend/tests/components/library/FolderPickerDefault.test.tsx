// @vitest-environment happy-dom
//
// 选文件夹的对话框打开时停在哪：存进来 = 上次存的文件夹，移动 = 文件现在的位置（只定位不选中）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({ api: { tree: vi.fn(), createFolder: vi.fn() } }))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))

import i18n from '@shared/i18n'
import {
  FolderPickerDialog,
  type FolderPickerMode
} from '@shared/components/library/FolderPickerDialog'
import { resetLibraryTreeState, useLibraryTree } from '@shared/state/library-tree'

await i18n.changeLanguage('zh-CN')

const folder = (path: string) => ({
  path,
  parent_path: path.split('/').slice(0, -1).join('/'),
  name: path.split('/').at(-1),
  mount_id: 0,
  file_count: 0
})

function renderPicker(mode: FolderPickerMode, onConfirm = vi.fn()) {
  const from = { filename: 'a.md', path: 'my-docs/合同/a.md', parentPath: 'my-docs/合同' }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FolderPickerDialog
        open
        onOpenChange={vi.fn()}
        mode={mode}
        file={mode === 'move' ? from : { filename: 'a.md' }}
        disabledPaths={mode === 'move' ? [from.parentPath] : []}
        onConfirm={onConfirm}
      />
    </QueryClientProvider>
  )
  return onConfirm
}
const confirmButton = (key: 'confirmKeep' | 'confirmMove') =>
  screen.getByRole<HTMLButtonElement>('button', { name: i18n.t(`library.picker.${key}`) })

beforeEach(() => {
  window.localStorage.clear()
  resetLibraryTreeState()
  api.tree.mockResolvedValue({
    folders: [folder('my-docs'), folder('my-docs/合同'), folder('my-docs/合同/2026')],
    mounts: [],
    file_count: 0
  })
})
afterEach(cleanup)

describe('存到资料库', () => {
  test('记住上次的文件夹，下次默认选中', async () => {
    const first = renderPicker('keep')
    fireEvent.click(await screen.findByText(i18n.t('library.tree.roots.my-docs')))
    fireEvent.click(confirmButton('confirmKeep'))
    expect(first).toHaveBeenCalledWith('my-docs')
    cleanup()

    const second = renderPicker('keep')
    expect(await screen.findByText('我的文档 / a.md')).toBeTruthy()
    fireEvent.click(confirmButton('confirmKeep'))
    expect(second).toHaveBeenCalledWith('my-docs')
  })

  test('上次的文件夹已经没了：不默认选任何文件夹', async () => {
    useLibraryTree.getState().setLastKeepFolder('my-docs/已删除')
    renderPicker('keep')
    await screen.findByText(i18n.t('library.tree.roots.my-docs'))
    expect(confirmButton('confirmKeep').disabled).toBe(true)
  })
})

describe('移动', () => {
  test('展开到文件现在的文件夹并标明，不预先选中任何一个', async () => {
    renderPicker('move')
    expect((await screen.findByText(i18n.t('library.picker.currentFolder'))).closest('button')
      ?.textContent).toContain('合同')
    expect(screen.getByText('2026')).toBeTruthy()
    expect(screen.getByText('我的文档 / 合同 / a.md')).toBeTruthy()
    expect(confirmButton('confirmMove').disabled).toBe(true)
  })
})

describe('选择器里新建文件夹', () => {
  test('建在选中的文件夹里，建好就选中它', async () => {
    api.createFolder.mockResolvedValue(folder('my-docs/新项目'))
    const onConfirm = renderPicker('keep')
    fireEvent.click(await screen.findByText(i18n.t('library.tree.roots.my-docs')))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('library.tree.menu.newFolder') }))
    const input = (await screen.findByLabelText(
      i18n.t('library.folderName.label')
    )) as HTMLInputElement
    fireEvent.change(input, { target: { value: '新项目' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await waitFor(() => expect(api.createFolder).toHaveBeenCalledWith('my-docs', '新项目'))
    await waitFor(() => expect(screen.queryByLabelText(i18n.t('library.folderName.label'))).toBeNull())
    fireEvent.click(confirmButton('confirmKeep'))
    expect(onConfirm).toHaveBeenCalledWith('my-docs/新项目')
  })

  test('还没选文件夹时不能新建', async () => {
    renderPicker('keep')
    await screen.findByText(i18n.t('library.tree.roots.my-docs'))
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: i18n.t('library.tree.menu.newFolder') })
        .disabled
    ).toBe(true)
  })
})

describe('读不到文件夹树', () => {
  test('说没读到并给「重新加载」，不当成没有文件夹', async () => {
    api.tree.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FolderPickerDialog
          open
          onOpenChange={vi.fn()}
          mode="keep"
          file={{ filename: 'a.md' }}
          onConfirm={vi.fn()}
        />
      </QueryClientProvider>
    )
    expect(await screen.findByText(i18n.t('library.tree.loadFailed'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByRole('tree')).toBeTruthy()
  })
})
