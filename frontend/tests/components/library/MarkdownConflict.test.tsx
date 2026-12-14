// @vitest-environment happy-dom
//
// markdown 编辑保存的 CAS 冲突态（design §4；P1 验收第 1 条：「两处并发改同一文件时后保存者
// 看到冲突态而非覆盖」）。三件事一件都不能少：
//   ① 提示「已被改动」；
//   ② 显示磁盘上的当前版本 —— 🔴 靠**重拉** `GET /library/file/{id}`，409 的 body 在
//      `http_client` 那层被 ApiError 吃掉（只留 code/message/hint），到不了 UI；
//   ③ 我的文本不丢 —— 编辑框里还是我敲的那份，「用我的覆盖」拿新 hash 再写一次。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    file: vi.fn(),
    text: vi.fn(),
    writeFile: vi.fn(),
    inlineUrl: vi.fn(() => ''),
    attachment: vi.fn(),
    attachmentText: vi.fn(),
    attachmentInlineUrl: vi.fn(() => '')
  }
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div data-testid="md">{text}</div>
}))

import i18n from '@shared/i18n'
import { LIBRARY_VERSION_CONFLICT } from '@shared/api/library'
import { invalidateLibraryChange } from '@shared/components/library/hooks'
import { FilePreview } from '@shared/components/library/FilePreview'
import { useLibraryDrafts } from '@shared/state/library-drafts'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { LibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import type { LibraryFileDetail } from '@shared/api/types/library'

await i18n.changeLanguage('en-US')

const MINE = '# 我改的版本\n\n第二段'
const THEIRS = '# agent 改的版本\n\n它写的那段'

function detail(over: Partial<LibraryFileDetail>): LibraryFileDetail {
  return {
    id: 1,
    mount_id: 0,
    rel_path: 'note.md',
    path: 'my-docs/note.md',
    parent_path: 'my-docs',
    filename: 'note.md',
    kind: 'markdown',
    mime: 'text/markdown',
    size_bytes: 20,
    mtime: 1_756_000_000,
    content_hash: 'oldhash0000',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000,
    content: '# 原始内容',
    ...over
  }
}

const actions: LibraryFileActions = {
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
  restoringIds: new Set(),
  dialogs: null
}

function conflictError(): Error {
  return Object.assign(new Error('version conflict'), { code: LIBRARY_VERSION_CONFLICT })
}

function renderPreview(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <FilePreview
        fileRef={{ id: 1 }}
        actions={actions}
        onBack={vi.fn()}
        backLabel="my-docs"
        onSelectFile={vi.fn()}
        onChat={vi.fn()}
      />
    </QueryClientProvider>
  )
  return qc
}

/** 进编辑态、把正文换成 `MINE`、点保存。 */
async function editAndSave(): Promise<HTMLTextAreaElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  const box = (await screen.findByRole('textbox', { name: 'Edit' })) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: MINE } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  return box
}

beforeEach(() => {
  vi.clearAllMocks()
  useLibraryDrafts.setState({ drafts: {} })
  __resetToastStore()
  api.tree.mockResolvedValue({ folders: [], mounts: [], file_count: 0 })
})

afterEach(() => {
  cleanup()
})

describe('markdown 保存冲突（409）', () => {
  test('提示已被改动 / 显示当前版本 / 我的文本不丢', async () => {
    // 打开时读到 oldhash；保存时服务端说已经变成 newhash 了。
    api.file
      .mockResolvedValueOnce(detail({}))
      .mockResolvedValue(detail({ content: THEIRS, content_hash: 'newhash1111' }))
    api.writeFile.mockRejectedValue(conflictError())
    renderPreview()

    const box = await editAndSave()

    expect(await screen.findByText('File was changed')).toBeTruthy()
    // 当前版本来自**重拉**，不是 409 的 body。
    await waitFor(() => expect(api.file).toHaveBeenCalledTimes(2))
    const current = screen.getByTestId('library-conflict-current')
    expect(current.textContent).toContain('agent 改的版本')
    // 🔴 验收第 1 条的核心：我的文本原样留在编辑框里。
    expect(box.value).toBe(MINE)
  })

  test('「用我的覆盖」拿重拉回来的新 hash 再写一次（不是重发旧 hash）', async () => {
    api.file
      .mockResolvedValueOnce(detail({}))
      .mockResolvedValue(detail({ content: THEIRS, content_hash: 'newhash1111' }))
    api.writeFile.mockRejectedValueOnce(conflictError()).mockResolvedValue(detail({}))
    renderPreview()

    await editAndSave()
    await screen.findByText('File was changed')
    expect(api.writeFile).toHaveBeenNthCalledWith(
      1,
      1,
      expect.objectContaining({ expected_hash: 'oldhash0000', content: MINE })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Overwrite with mine' }))
    await waitFor(() => expect(api.writeFile).toHaveBeenCalledTimes(2))
    expect(api.writeFile).toHaveBeenNthCalledWith(
      2,
      1,
      expect.objectContaining({ expected_hash: 'newhash1111', content: MINE })
    )
  })

  test('没撞冲突时正常保存：带打开时读到的 hash，存完留在编辑里', async () => {
    api.file.mockResolvedValue(detail({}))
    api.writeFile.mockResolvedValue(detail({ content: MINE, content_hash: 'newhash2222' }))
    renderPreview()

    await editAndSave()

    await waitFor(() =>
      expect(api.writeFile).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ expected_hash: 'oldhash0000', content: MINE })
      )
    )
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())
    expect(screen.getByRole('textbox', { name: 'Edit' })).toBeTruthy()
    expect(screen.queryByText('File was changed')).toBeNull()
  })
})

describe('编辑途中文件被改动', () => {
  test('还没按保存就提示冲突，我的文本不丢', async () => {
    api.file
      .mockResolvedValueOnce(detail({}))
      .mockResolvedValue(detail({ content: THEIRS, content_hash: 'newhash1111' }))
    const qc = renderPreview()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const box = (await screen.findByRole('textbox', { name: 'Edit' })) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: MINE } })
    await act(() => invalidateLibraryChange(qc, { folders: ['my-docs'], fileIds: [1] }))

    expect(await screen.findByText('File was changed')).toBeTruthy()
    expect(box.value).toBe(MINE)
    expect(api.writeFile).not.toHaveBeenCalled()
  })
})

describe('🔴 不是 UTF-8 的文件', () => {
  test('只能看：没有「编辑」，按 E 也不进编辑，说明原因', async () => {
    api.file.mockResolvedValue(detail({ content: '\ufffd\ufffd', is_utf8: false }))
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.notUtf8'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'e' })
    expect(screen.queryByRole('textbox', { name: 'Edit' })).toBeNull()
  })

  test('编辑途中被换成别的编码：保存被拒并说明，界面改成只读，草稿还在', async () => {
    api.file
      .mockResolvedValueOnce(detail({}))
      .mockResolvedValue(detail({ content: '\ufffd', content_hash: 'gbk', is_utf8: false }))
    api.writeFile.mockRejectedValue(
      Object.assign(new Error('not utf-8'), {
        code: 'E_INVALID_STATE',
        data: { reason: 'not_utf8' }
      })
    )
    renderPreview()
    await editAndSave()
    expect(await screen.findByText(i18n.t('library.preview.notUtf8'))).toBeTruthy()
    expect(useToastStore.getState().items.at(-1)?.detail).toBe(i18n.t('library.error.notUtf8'))
    expect(useLibraryDrafts.getState().drafts[1]?.text).toBe(MINE)
  })
})

describe('没保存的草稿不丢', () => {
  /** 进编辑态写下 `MINE`，不保存。 */
  async function editWithoutSaving(): Promise<void> {
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Edit' }), {
      target: { value: MINE }
    })
  }

  test('预览卸载再打开：标出未保存，「继续编辑」接着原来的文本', async () => {
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    await editWithoutSaving()
    cleanup()

    renderPreview()
    expect(await screen.findByText('This file has unsaved changes')).toBeTruthy()
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect((screen.getByRole('textbox', { name: 'Edit' }) as HTMLTextAreaElement).value).toBe(MINE)
  })

  test('离开期间文件被改过：再进编辑直接进冲突界面，不会悄悄覆盖', async () => {
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    await editWithoutSaving()
    cleanup()

    api.file.mockResolvedValue(detail({ content: THEIRS, content_hash: 'newhash1111' }))
    renderPreview()
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }))
    expect(screen.getByText('File was changed')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('textbox', { name: 'Edit' }) as HTMLTextAreaElement).value).toBe(MINE)
  })

  test('「放弃修改」立即退出，撤销把草稿和编辑态都带回来', async () => {
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    await editWithoutSaving()
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByRole('textbox', { name: 'Edit' })).toBeNull()
    expect(screen.queryByText('Unsaved changes')).toBeNull()

    act(() => useToastStore.getState().items.at(-1)!.action!.onClick())
    const box = (await screen.findByRole('textbox', { name: 'Edit' })) as HTMLTextAreaElement
    expect(box.value).toBe(MINE)
  })

  test('放弃之后又写了新内容：撤销不覆盖新的那份', async () => {
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    await editWithoutSaving()
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    const undo = useToastStore.getState().items.at(-1)!.action!.onClick

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit' }), { target: { value: '新的' } })
    act(() => undo())
    await waitFor(() => expect(useToastStore.getState().items.at(-1)?.variant).toBe('error'))
    expect(useLibraryDrafts.getState().drafts[1]?.text).toBe('新的')
  })

  test('保存途中又敲的字留在编辑框里，接着新版本改', async () => {
    let finish: (file: LibraryFileDetail) => void = () => undefined
    api.file
      .mockResolvedValueOnce(detail({}))
      .mockResolvedValue(detail({ content: MINE, content_hash: 'newhash2222' }))
    api.writeFile.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderPreview()
    const box = await editAndSave()
    fireEvent.change(box, { target: { value: `${MINE}!` } })
    finish(detail({ content_hash: 'newhash2222' }))

    await waitFor(() =>
      expect(useLibraryDrafts.getState().drafts[1]).toEqual({
        text: `${MINE}!`,
        note: '',
        baseHash: 'newhash2222'
      })
    )
    expect((screen.getByRole('textbox', { name: 'Edit' }) as HTMLTextAreaElement).value).toBe(
      `${MINE}!`
    )
    expect(screen.queryByText('File was changed')).toBeNull()
  })
})
