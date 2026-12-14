// @vitest-environment happy-dom
//
// 预览面的分派与动作可见性（task 09-03 P1-L5；design §2.3 / §2.4，mockup C1 / C5-C8）。
// 钉住四组判据 —— 每一条错了在真 app 里都是「按钮在不该在的地方」或「面不对」：
//   · 动作条按 source / is_projection / status 分档（投影行没有编辑·移动·删除·历史）；
//   · `text_status` 三态各自的面（pending / failed / unsupported）；
//   · missing / trashed 的横幅与写动作收窄；
//   · F1 剥 frontmatter（只读面不能出现 `---` 与 `title:`）、F2「派生自 X」回链 chip。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    folder: vi.fn(),
    file: vi.fn(),
    text: vi.fn(),
    inlineUrl: vi.fn(() => 'http://127.0.0.1:8200/api/library/file/1/inline'),
    attachment: vi.fn(),
    attachmentText: vi.fn(),
    attachmentInlineUrl: vi.fn(() => 'http://127.0.0.1:8200/api/library/attachment/9/inline')
  }
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
const desktop = vi.hoisted(() => ({ value: true }))
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canInvokeElectronIpc: () => desktop.value
}))
// Streamdown 的真渲染对本文件的断言没有信息量，还会把 `---` 变成 <hr> 让「剥没剥掉」不可见。
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div data-testid="md">{text}</div>
}))

import i18n from '@shared/i18n'
import { FilePreview } from '@shared/components/library/FilePreview'
import { useLibraryDrafts } from '@shared/state/library-drafts'
import { useCommandContext } from '@shared/state/command-context'
import type { LibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import type { LibraryFileDetail } from '@shared/api/types/library'

await i18n.changeLanguage('en-US')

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
    size_bytes: 120,
    mtime: 1_756_000_000,
    content_hash: 'aaaaaaaa1111',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000,
    content: '# hello',
    ...over
  }
}

function stubActions(): LibraryFileActions {
  return {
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
}

let actions: LibraryFileActions
const onSelectFile = vi.fn()

function renderPreview(ref: { id: number } | { attachmentId: number } = { id: 1 }): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <FilePreview
        fileRef={ref}
        actions={actions}
        onBack={vi.fn()}
        backLabel="my-docs"
        onSelectFile={onSelectFile}
        onChat={vi.fn()}
      />
    </QueryClientProvider>
  )
}

/** 头部能做的全部动作：直接露出的按钮，加上「更多」里的。 */
async function actionLabels(): Promise<string[]> {
  const more = screen.queryByRole('button', { name: 'More' })
  if (more) {
    fireEvent.click(more)
    await screen.findByRole('menu')
  }
  // 菜单项只取名字那一段：后面可能跟着快捷键。
  return Array.from(document.querySelectorAll('header button, [role="menuitem"]')).map(
    (b) => (b.querySelector('[data-popmenu-label]') ?? b).textContent?.trim() ?? ''
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  desktop.value = true
  api.tree.mockResolvedValue({ folders: [], mounts: [], file_count: 0 })
  api.text.mockResolvedValue({
    file_id: 1,
    text_status: 'extracted',
    markdown: 'parsed body',
    extractor: 'anydoc',
    truncated: false,
    source_hash: 'aaaaaaaa1111',
    content_hash: 'aaaaaaaa1111',
    stale: false,
    hint: null
  })
})

afterEach(() => {
  cleanup()
})

describe('FilePreview 动作可见性', () => {
  test('库内 markdown：编辑 / 移动 / 删除 / 历史都在，没有「存到资料库」', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({}))
    renderPreview()

    await screen.findByText('note.md')
    const labels = await actionLabels()
    expect(labels).toContain('Edit')
    expect(labels).toContain('Reveal in Finder')
    expect(labels).toContain('Move to…')
    expect(labels).toContain('Move to Trash')
    expect(labels).toContain('View history')
    expect(labels).not.toContain('Save to Library')
  })

  test('投影行（id 为 null）：只剩另存 / 打开，没有编辑·移动·删除·历史·访达', async () => {
    actions = stubActions()
    api.attachment.mockResolvedValue(
      detail({
        id: null,
        is_projection: true,
        attachment_id: 9,
        kind: 'office',
        filename: '合同.docx',
        path: 'mail-attachments/2026-07/合同.docx',
        parent_path: 'mail-attachments/2026-07',
        source: 'mail',
        content: null
      })
    )
    api.attachmentText.mockResolvedValue({
      file_id: null,
      attachment_id: 9,
      text_status: 'extracted',
      markdown: 'contract text',
      extractor: 'anydoc',
      truncated: false,
      source_hash: null,
      content_hash: null,
      stale: false,
      hint: null
    })
    renderPreview({ attachmentId: 9 })

    await screen.findByText('合同.docx')
    const labels = await actionLabels()
    expect(labels).toContain('Save to Library')
    expect(labels).not.toContain('Edit')
    expect(labels).not.toContain('Move to…')
    expect(labels).not.toContain('Move to Trash')
    expect(labels).not.toContain('View history')
    expect(labels).not.toContain('Reveal in Finder')
    // 端点选择只在 hooks 层做一次：投影行恒走 attachment 兄弟端点，不碰 /file/{id}。
    expect(api.file).not.toHaveBeenCalled()
    expect(api.attachment).toHaveBeenCalledWith(9)
  })

  test('非 markdown 且已解析：出「把解析出的文字存为 Markdown」，点了带原文（未剥 frontmatter）', async () => {
    actions = stubActions()
    const office = detail({ kind: 'office', filename: 'a.docx', content: null })
    api.file.mockResolvedValue(office)
    api.text.mockResolvedValue({
      file_id: 1,
      text_status: 'extracted',
      markdown: '---\ntitle: A\n---\n\nbody',
      extractor: 'anydoc',
      truncated: false,
      source_hash: 'aaaaaaaa1111',
      content_hash: 'aaaaaaaa1111',
      stale: false,
      hint: null
    })
    renderPreview()

    // 正文到了，「另存解析版」才出现在菜单里。
    await screen.findByTestId('md')
    await actionLabels()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save extracted text as Markdown' }))
    expect(actions.saveParsedMarkdown).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      '---\ntitle: A\n---\n\nbody'
    )
  })
})

describe('FilePreview 状态面', () => {
  test('missing：横幅在，打开被禁用，解析文本仍然读得出来', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ kind: 'office', status: 'missing', content: null }))
    renderPreview()

    // 头部徽标与横幅同文案：按 role=alert 定位横幅本身，才不是「徽标在就算过」。
    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain('File is no longer on disk')
    // missing 的解析文本还在索引里 —— 面不能空。
    expect(await screen.findByTestId('md')).toBeTruthy()
    // 头部和文本预览区各有一个打开按钮，都要禁用。
    const opens = screen.getAllByRole('button', { name: 'Open with system app' })
    expect(opens.every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true)
  })

  test('文件不在原位置：打开、改名、用邮件发送置灰并说明原因，点了不执行', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ kind: 'office', status: 'missing', content: null }))
    renderPreview()
    await screen.findByRole('alert')

    const reason = i18n.t('library.preview.blocked.missing')
    const [headerOpen] = screen.getAllByRole('button', { name: 'Open with system app' })
    expect(headerOpen.getAttribute('aria-disabled')).toBe('true')
    fireEvent.mouseEnter(headerOpen)
    expect((await screen.findByRole('tooltip')).textContent).toBe(reason)
    fireEvent.click(headerOpen)
    expect(actions.open).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    for (const name of [/Rename/, /Send by email/]) {
      const item = await screen.findByRole('menuitem', { name })
      expect(item.getAttribute('aria-disabled')).toBe('true')
      expect(item.textContent).toContain(reason)
    }
  })

  test('所在文件夹读不到：打开和用邮件发送说的是文件夹的原因', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ kind: 'office', mount_id: 3, content: null }))
    api.tree.mockResolvedValue({
      folders: [],
      mounts: [
        { id: 3, label: 'Ext', path: '@Ext', mode: 'rw', status: 'unavailable', file_count: 1 }
      ],
      file_count: 0
    })
    renderPreview()

    const reason = i18n.t('library.preview.blocked.mountOffline')
    // 挂载状态跟着目录树一起到：等它到了按钮才置灰（按钮会换一个节点，每次重新取）。
    const headerOpen = (): HTMLElement =>
      screen.getByRole('button', { name: 'Open with system app' })
    await waitFor(() => expect(headerOpen().getAttribute('aria-disabled')).toBe('true'))
    fireEvent.mouseEnter(headerOpen())
    expect((await screen.findByRole('tooltip')).textContent).toBe(reason)

    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    const item = await screen.findByRole('menuitem', { name: /Send by email/ })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(item.textContent).toContain(reason)
  })

  test('不能内联预览的文件不在原位置：打开和访达都禁用', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(
      detail({
        kind: 'other',
        mime: 'video/mp4',
        filename: 'a.mp4',
        status: 'missing',
        content: null
      })
    )
    renderPreview()
    await screen.findByRole('alert')
    const body = await screen.findByText(i18n.t('library.preview.noInline'))
    const buttons = Array.from(
      (body.parentElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button')
    )
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      'Open with Player',
      'Reveal in Finder'
    ])
    expect(buttons.every((b) => b.disabled || b.getAttribute('aria-disabled') === 'true')).toBe(
      true
    )
  })

  test('网页文件不在原位置、也没有解析文字：说明原因，不放一个空网页框', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(
      detail({
        kind: 'html',
        mime: 'text/html',
        filename: 'a.html',
        status: 'missing',
        content: null
      })
    )
    api.text.mockResolvedValue({
      file_id: 1,
      text_status: 'extracted',
      markdown: '',
      extractor: 'html',
      truncated: false,
      source_hash: null,
      content_hash: null,
      stale: false,
      hint: null
    })
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.imageMissing'))).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()
  })

  test.each([
    ['有解析文字：显示解析出的正文', 'page text', null],
    ['没有解析文字：说明网页版看不了，给「下载原件」', '', 'library.preview.htmlWebOnly']
  ])('网页版打开网页文件（%s），不放一个白框', async (_name, markdown, notice) => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    desktop.value = false
    actions = stubActions()
    api.file.mockResolvedValue(
      detail({ kind: 'html', mime: 'text/html', filename: 'a.html', content: null })
    )
    api.text.mockResolvedValue({
      file_id: 1,
      text_status: 'extracted',
      markdown,
      extractor: 'html',
      truncated: false,
      source_hash: null,
      content_hash: null,
      stale: false,
      hint: null
    })
    renderPreview()
    if (notice === null) expect(await screen.findByText('page text')).toBeTruthy()
    else {
      const text = await screen.findByText(i18n.t(notice))
      const download = Array.from(
        (text.parentElement as HTMLElement).querySelectorAll('button')
      ).map((b) => b.textContent?.trim())
      expect(download).toEqual(['Download original'])
    }
    expect(document.querySelector('iframe')).toBeNull()
    vi.unstubAllEnvs()
  })

  test('网页版：「打开」换成「下载原件」，访达禁用并说明只有桌面应用能做', async () => {
    desktop.value = false
    actions = stubActions()
    api.file.mockResolvedValue(detail({ kind: 'office', filename: 'a.docx', content: null }))
    renderPreview()
    await screen.findByText('a.docx')
    const labels = await actionLabels()
    expect(labels).toContain('Download original')
    expect(labels).not.toContain('Open with system app')
    const reveal = screen.getByRole('menuitem', { name: /^Reveal in Finder/ })
    expect(reveal.getAttribute('aria-disabled')).toBe('true')
    expect(reveal.textContent).toContain(i18n.t('library.error.desktopOnly'))
  })

  test('OCR 解析的文字标一句可能有错字；不再显示解析器名字', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ kind: 'pdf', filename: 'scan.pdf', content: null }))
    api.text.mockResolvedValue({
      file_id: 1,
      text_status: 'extracted',
      markdown: 'scanned text',
      extractor: 'anydoc-ocr',
      truncated: false,
      source_hash: null,
      content_hash: null,
      stale: false,
      hint: null
    })
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.ocrBadge'))).toBeTruthy()
    expect(document.body.textContent).not.toContain('anydoc')
  })

  test('编辑时头部直接改文件名：扩展名不动，回车加失焦只提交一次；重名说清楚', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const input = await screen.findByLabelText<HTMLInputElement>(i18n.t('library.rename.label'))
    expect(input.value).toBe('note')
    fireEvent.change(input, { target: { value: '周报' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    fireEvent.blur(input)
    await waitFor(() => expect(actions.renameTo).toHaveBeenCalledTimes(1))
    expect(actions.renameTo).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), '周报.md')

    vi.mocked(actions.renameTo).mockRejectedValueOnce(
      Object.assign(new Error('exists'), {
        code: 'E_INVALID_STATE',
        data: { reason: 'name_taken' }
      })
    )
    fireEvent.change(input, { target: { value: '月报' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('library.rename.taken'))
  })

  test('文件名框里按 Esc：改了一半的名字还原、不提交，仍在编辑；没改动时 Esc 收起编辑', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    // 工作区里预览外面包着内容区，资料库的单键只在内容区里生效。
    document.body.firstElementChild!.setAttribute('data-library-content', '')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const input = await screen.findByLabelText<HTMLInputElement>(i18n.t('library.rename.label'))
    act(() => input.focus())
    fireEvent.change(input, { target: { value: '周' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('note')
    expect(document.activeElement).not.toBe(input)
    expect(screen.getByLabelText(i18n.t('library.rename.label'))).toBe(input)
    await act(async () => {})
    expect(actions.renameTo).not.toHaveBeenCalled()

    act(() => input.focus())
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByLabelText(i18n.t('library.rename.label'))).toBeNull())
    expect(actions.renameTo).not.toHaveBeenCalled()
  })

  test('F2 改名、H 看历史、⌘⌫ 删除；⌘K 里列出这个文件能做的事', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({}))
    renderPreview()
    await screen.findByText('note.md')
    fireEvent.keyDown(document.body, { key: 'F2' })
    expect(actions.rename).toHaveBeenCalledTimes(1)
    // 裸 Delete 只作用于聚焦的文件行；看着打开的文件时按 Delete 不能把它移进废纸篓。
    fireEvent.keyDown(document.body, { key: 'Delete' })
    expect(actions.trash).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Backspace', metaKey: true })
    expect(actions.trash).toHaveBeenCalledTimes(1)
    const ids = useCommandContext
      .getState()
      .registrations.flatMap((group) => group.commands.map((command) => command.id))
    expect(ids).toEqual(
      expect.arrayContaining([
        'edit',
        'chat',
        'open',
        'reveal',
        'history',
        'rename',
        'move',
        'trash'
      ])
    )
  })

  test('trashed：出恢复按钮，写动作（移动 / 删除）收掉', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ status: 'trashed' }))
    renderPreview()

    const restore = await screen.findByRole('button', { name: 'Restore' })
    fireEvent.click(restore)
    expect(actions.restore).toHaveBeenCalledTimes(1)
    const labels = await actionLabels()
    expect(labels).not.toContain('Move to…')
    expect(labels).not.toContain('Move to Trash')
  })

  test.each([
    ['pending', 'Parsing…'],
    ['failed', 'Parsing failed'],
    ['unsupported', "Parsing isn't supported for this type yet"]
  ])('text_status = %s 出对应的面', async (status, expected) => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ kind: 'office', content: null }))
    api.text.mockResolvedValue({
      file_id: 1,
      text_status: status,
      markdown: null,
      extractor: null,
      truncated: false,
      source_hash: null,
      content_hash: 'aaaaaaaa1111',
      stale: false,
      // 🔴 hint 是自由文本、不是枚举：面必须由 text_status 决定，被它带偏就说明分支写错了。
      hint: '一句服务端自由文本'
    })
    renderPreview()

    // 头部的状态徽标与正文区用同一份状态。
    expect((await screen.findAllByText(expected)).length).toBeGreaterThan(0)
    expect(screen.queryByText('一句服务端自由文本')).toBeNull()
  })
})

describe('读不出正文的大文件', () => {
  const big = (): LibraryFileDetail =>
    detail({ kind: 'markdown', content: null, size_bytes: 3 * 1024 * 1024 })

  test('🔴 content 为 null 时不给「编辑」，说明文件太大；E 也进不了编辑', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(big())
    renderPreview()

    expect(await screen.findByText(/too large to view or edit/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'e' })
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  test('🔴 手里有旧草稿也不能接着改：一保存就会盖掉整份原文', async () => {
    actions = stubActions()
    useLibraryDrafts.setState({
      drafts: { 1: { text: 'few words', note: '', baseHash: 'aaaaaaaa1111' } }
    })
    api.file.mockResolvedValue(big())
    renderPreview()

    await screen.findByText(/too large to view or edit/)
    expect(screen.queryByRole('button', { name: 'Keep editing' })).toBeNull()
    expect(useLibraryDrafts.getState().drafts[1]?.text).toBe('few words')
    useLibraryDrafts.setState({ drafts: {} })
  })

  test('空文件（content 为空串）照常可以编辑', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ content: '', size_bytes: 0 }))
    renderPreview()
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy()
  })
})

describe('预览不出来时说对原因', () => {
  const image = (over: Partial<LibraryFileDetail>): LibraryFileDetail =>
    detail({ kind: 'image', filename: 'p.png', mime: 'image/png', content: null, ...over })
  /** 只管取原图的请求；头部其他组件的请求一律落空。 */
  const fetchImage = vi.fn()

  beforeEach(() => {
    actions = stubActions()
    fetchImage.mockReset()
    vi.stubGlobal('fetch', (url: unknown) =>
      String(url).endsWith('/inline') ? fetchImage() : Promise.reject(new Error('offline'))
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  test('图片太大 / 已不在原位置：两种说法，后一种不给打开按钮', async () => {
    api.file.mockResolvedValue(image({ size_bytes: 60 * 1024 * 1024 }))
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.imageTooLarge'))).toBeTruthy()
    cleanup()

    api.file.mockResolvedValue(image({ status: 'missing' }))
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.imageMissing'))).toBeTruthy()
    // 只剩头部那个（禁用的）。
    const opens = screen.getAllByRole('button', { name: 'Open with system app' })
    expect(opens.map((b) => b.getAttribute('aria-disabled'))).toEqual(['true'])
    expect(fetchImage).not.toHaveBeenCalled()
  })

  test('图片加载失败：说没加载出来，「重新加载」后显示', async () => {
    api.file.mockResolvedValue(image({ size_bytes: 10 }))
    fetchImage.mockResolvedValueOnce({ ok: false, status: 500 })
    fetchImage.mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['x']) })
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.imageLoadFailed'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    const img = await screen.findByAltText('p.png')
    // 取到了但解不开，也算没加载出来。
    fireEvent.error(img)
    expect(await screen.findByText(i18n.t('library.preview.imageLoadFailed'))).toBeTruthy()
  })

  test('还在解析：不给重试，解析好了自己显示，头部状态一起更新', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const parsed = await api.text()
      api.file.mockResolvedValue(detail({ kind: 'office', content: null, text_status: 'pending' }))
      api.text.mockResolvedValueOnce({ ...parsed, text_status: 'pending', markdown: null })
      renderPreview()
      expect(await screen.findByText(i18n.t('library.preview.pendingHint'))).toBeTruthy()
      expect(screen.queryByRole('button', { name: i18n.t('common.retry') })).toBeNull()
      await vi.advanceTimersByTimeAsync(3100)
      expect((await screen.findByTestId('md')).textContent).toBe('parsed body')
      expect(screen.queryByText('Parsing…')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('解析完是空的：说没有内容，不说还在解析；也没有「原件」页签', async () => {
    const parsed = await api.text()
    api.file.mockResolvedValue(detail({ kind: 'pdf', filename: 'a.pdf', content: null }))
    api.text.mockResolvedValue({ ...parsed, markdown: '' })
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.noContent'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('library.preview.pendingHint'))).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })
})

describe('FilePreview F1 / F2', () => {
  test('F1：只读面剥掉 YAML frontmatter，title 上到正文之上的元信息行', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(
      detail({ content: '---\ntitle: 季度计划\ntags: [a, b]\n---\n\n正文第一行' })
    )
    renderPreview()

    const body = await screen.findByTestId('md')
    expect(body.textContent).toBe('正文第一行')
    expect(body.textContent).not.toContain('---')
    expect(body.textContent).not.toContain('title:')
    expect(screen.getByText('季度计划')).toBeTruthy()
    expect(screen.getByText('a')).toBeTruthy()
  })

  test('F2：派生文件顶部出「派生自 X」回链，点击选中原文件', async () => {
    actions = stubActions()
    api.file.mockImplementation(async (id: number) =>
      id === 7
        ? detail({ id: 7, filename: '服务协议.pdf', kind: 'pdf' })
        : detail({ id: 2, filename: '服务协议（解析版）.md', source: 'derived', source_ref: '7' })
    )
    renderPreview({ id: 2 })

    const chip = await screen.findByRole('button', { name: 'Derived from “服务协议.pdf”' })
    fireEvent.click(chip)
    expect(onSelectFile).toHaveBeenCalledWith({ id: 7 })
  })

  test('F2：非派生文件不渲回链', async () => {
    actions = stubActions()
    api.file.mockResolvedValue(detail({ source: 'user', source_ref: null }))
    renderPreview()

    await screen.findByText('note.md')
    await waitFor(() => expect(screen.queryByText(/Derived from/)).toBeNull())
  })
})

describe('加载与解析', () => {
  test('文件没加载出来：说明原因，「重试」后显示', async () => {
    api.file.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(detail({}))
    renderPreview()
    expect(await screen.findByText(i18n.t('library.preview.loadFailed'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByText('note.md')).toBeTruthy()
  })

  test('解析 2 分钟还没好：停止自动刷新，手动刷新后接着等', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const pending = { text_status: 'pending', markdown: null, stale: false }
      api.file.mockResolvedValue(detail({ kind: 'pdf', filename: 'a.pdf', content: null }))
      api.text.mockResolvedValue(pending)
      renderPreview()
      await screen.findByText(i18n.t('library.preview.pending'))
      await act(() => vi.advanceTimersByTimeAsync(125_000))
      expect(screen.getByText(i18n.t('library.preview.pendingStalled'))).toBeTruthy()
      const calls = api.text.mock.calls.length
      await act(() => vi.advanceTimersByTimeAsync(30_000))
      expect(api.text.mock.calls.length).toBe(calls)

      fireEvent.click(screen.getByRole('button', { name: i18n.t('library.preview.refresh') }))
      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(api.text.mock.calls.length).toBeGreaterThan(calls + 1)
    } finally {
      vi.useRealTimers()
    }
  })
})
