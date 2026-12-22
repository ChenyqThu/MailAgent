// @vitest-environment happy-dom
//
// Thread attachment strip. Pins the product semantics + the codex review
// hardening:
//   - [collapse] expanded when the open message has its own attachments (this is
//     the only place they appear), collapsed when only earlier replies have any —
//     then the count row shows, the cards don't, and NO thumbnail read is issued
//     until expanded; the whole header row toggles; switching message re-applies
//     the default;
//   - [scope] aggregates the OPEN message + every thread member dated at or
//     before it; a later reply's attachments never appear (and are never even
//     fetched). Unknown-date edges: active date null → keep all (fallback);
//     sibling date null → excluded;
//   - [order] cards run newest message first → oldest last, attachment id
//     ascending within one message;
//   - [marker] the open message's own cards are visually distinguished; past
//     cards keep the neutral treatment;
//   - renders incrementally — the active message's attachments show before a
//     slow sibling's list resolves;
//   - image originals ≤ 1 MB get a real thumbnail; larger images / non-images
//     fall back to a type icon (no data-URL read);
//   - returns null when nothing is in scope;
//   - clicking any card opens the file; jumping to its message lives in 「更多」;
//   - [H1] "Download all" is disabled until every sibling list settles, then
//     downloads the COMPLETE in-scope set (not the click-moment snapshot); a
//     failed sibling list surfaces an explicit partial warning;
//   - [H2] oversized images warn instead of an unbounded full-file read;
//   - [M4] a failed thumbnail blocks preview; [M5] a null read falls to icon.
//
// NB: the strip may start collapsed, so any test asserting card content must
// `await expandBar()` first.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// 桌面端：附件能交给系统应用打开（caps.nativeFiles）。
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canInvokeElectronIpc: () => true
}))

const macLibrary = vi.hoisted(() => vi.fn(() => true))
vi.mock('@shared/navigation/useNavGates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/navigation/useNavGates')>()),
  desktopMacEnabled: macLibrary
}))

const {
  mockListByThread,
  mockAttList,
  mockReadDataUrl,
  mockDownload,
  mockOpen,
  mockReveal,
  mockKeep,
  mockToastError
} = vi.hoisted(() => ({
  mockListByThread: vi.fn(),
  mockAttList: vi.fn(),
  mockReadDataUrl: vi.fn(),
  mockDownload: vi.fn(),
  mockOpen: vi.fn(),
  mockReveal: vi.fn(),
  mockKeep: vi.fn(),
  mockToastError: vi.fn()
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: { listByThread: mockListByThread },
    attachment: {
      list: mockAttList,
      readDataUrl: mockReadDataUrl,
      download: mockDownload,
      open: mockOpen,
      reveal: mockReveal
    }
  })
}))

vi.mock('@shared/components/library/useLibraryFileActions', () => ({
  useLibraryFileActions: () => ({ keepAttachment: mockKeep, dialogs: null })
}))

vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastError: mockToastError
}))

import i18n from '@shared/i18n'
import { useActiveEmail } from '@shared/state/active-email'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { ThreadAttachmentBar } from '../../src/shared/components/email/ThreadAttachmentBar'

await i18n.changeLanguage('en-US')

const DATA_URL = 'data:image/png;base64,QUJD'
const MB = 1024 * 1024

function member(
  internal_id: number,
  name: string,
  date: string | null = '2026-07-01T00:00:00Z'
): Record<string, unknown> {
  return {
    internal_id,
    thread_id: 'T',
    subject: `msg ${internal_id}`,
    sender: `${name} <${name.toLowerCase()}@x.test>`,
    sender_name: name,
    date_received: date,
    mailbox: '收件箱',
    is_read: true,
    is_flagged: false
  }
}

// Minimal attachment rows; only the fields the strip reads matter.
function att(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 0,
    internal_id: 2,
    filename: 'file.bin',
    size_bytes: 100,
    content_type: 'application/octet-stream',
    is_inline: false,
    derived_from: null,
    ...over
  }
}

// baseProps' activeDate is LATER than member()'s default date, so the default
// fixture's siblings are all "past" (in scope).
const baseProps = {
  threadId: 'T',
  activeInternalId: 1,
  activeSenderName: 'Alice',
  activeSender: 'Alice <alice@x.test>',
  activeDate: '2026-07-02T00:00:00Z'
}

const ACTIVE_PDF = att({
  id: 10,
  internal_id: 1,
  filename: 'active.pdf',
  content_type: 'application/pdf'
})

// ── owner's dogfood thread (KL1PR04MB7243… "Omada app 官网 landing page 更新") ──
// Opening 52030 (Karol, 4/23, no attachments of its own) must surface exactly
// the 7 that already existed — 51003's 3 then 49179's 4 — and never the 9 from
// the two later replies.
const REAL_THREAD = [
  { id: 49179, name: 'Lexie', date: '2026-03-19T02:21:00Z', count: 4 },
  { id: 51003, name: 'Lexie', date: '2026-04-10T02:42:00Z', count: 3 },
  { id: 52030, name: 'Karol', date: '2026-04-23T06:09:00Z', count: 0 },
  { id: 53038, name: 'Lexie', date: '2026-05-09T06:11:00Z', count: 4 },
  { id: 54052, name: 'Lexie', date: '2026-05-21T06:31:00Z', count: 5 }
]

function realMembers(): Record<string, unknown>[] {
  return REAL_THREAD.map((m) => member(m.id, m.name, m.date))
}

function realAttsFor(id: number): Record<string, unknown>[] {
  const row = REAL_THREAD.find((m) => m.id === id)
  if (!row) return []
  return Array.from({ length: row.count }, (_, i) =>
    att({
      id: id * 100 + i,
      internal_id: id,
      filename: `m${id}-a${i}.pdf`,
      content_type: 'application/pdf'
    })
  )
}

const OPEN_52030 = {
  threadId: 'T',
  activeInternalId: 52030,
  activeSenderName: 'Karol',
  activeSender: 'Karol <karol@x.test>',
  activeDate: '2026-04-23T06:09:00Z',
  activeAttachments: []
}

function wrap(props: Record<string, unknown>, qc: QueryClient): React.ReactElement {
  return (
    <QueryClientProvider client={qc}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <ThreadAttachmentBar {...(props as any)} />
    </QueryClientProvider>
  )
}

function renderBar(props: Record<string, unknown>): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(wrap(props, qc))
}

function toggleButton(expanded: boolean): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(
    `button[aria-controls][aria-expanded="${String(expanded)}"]`
  )
  if (el === null) throw new Error(`no toggle with aria-expanded=${String(expanded)}`)
  return el
}

/** 折叠开关；卡片上的「更多」按钮也带 aria-expanded，用 aria-controls 区分。 */
async function expandBar(): Promise<void> {
  const toggle = await waitFor(() => {
    const el = document.querySelector('button[aria-controls]')
    if (el === null) throw new Error('strip not rendered')
    return el
  })
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
}

// 2026-07-20：折叠区改走 @shared/components/ui/collapsible 的统一原语（grid-rows
// 高度过渡），正文因此**恒挂载** —— 卸载的子树没法做退场动画。所以「已折叠」的
// 断言口径从「卡片不在 DOM 里」（实现细节）改成「区域被 inert 关掉」：inert 同时
// 管焦点、点击和辅助技术树，是真正的用户可见不变量。
//
// 🔴 折叠必须省下 IPC 而不只是像素 —— 这条不变量**没变**，仍由
// `mockReadDataUrl` / `mockAttList` 的断言各自独立守着，别把它跟这里混为一谈。
function collapsibleRegion(): HTMLElement {
  const id = toggleButton(false).getAttribute('aria-controls')
  const el = id ? document.getElementById(id) : null
  if (!el) throw new Error('collapsible region not found (aria-controls broken?)')
  return el
}

function expectCollapsed(): void {
  const region = collapsibleRegion()
  expect(region.hasAttribute('inert')).toBe(true)
  expect(region.className).toContain('grid-rows-[0fr]')
}

function cardTitlesInOrder(): string[] {
  return screen.queryAllByTestId('attachment-name').map((el) => el.textContent ?? '')
}

async function cardOf(filename: string): Promise<HTMLElement> {
  return (await screen.findByText(filename)).closest('[data-testid="attachment-card"]') as HTMLElement
}

// The "Download all" control has no aria-label (its accessible name comes from
// the label text, which flips between "Download all" and "Loading…"). Grab it
// by text so the query is stable across states.
function downloadAllButton(): HTMLButtonElement {
  const btn = screen
    .getAllByRole('button')
    .find((b) => /Download all|Loading/.test(b.textContent ?? ''))
  return btn as HTMLButtonElement
}

beforeEach(() => {
  macLibrary.mockReturnValue(true)
  vi.clearAllMocks()
  useActiveEmail.setState({ activeInternalId: 1, navTargetId: null })
  mockReadDataUrl.mockResolvedValue(DATA_URL)
  mockDownload.mockResolvedValue('/Users/me/Downloads/f')
  mockOpen.mockResolvedValue({ ok: true, filename: 'f', newlySaved: true })
  mockReveal.mockResolvedValue({ ok: true, filename: 'f', newlySaved: true })
  __resetToastStore()
})

afterEach(() => {
  cleanup()
})

describe('ThreadAttachmentBar — collapse', () => {
  test('[collapse] 打开的邮件自己带附件：默认展开', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice')])
    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    expect(toggleButton(true)).toBeTruthy()
    expect(await screen.findByText('active.pdf')).toBeTruthy()
  })

  test('[collapse] only earlier replies have files: count row shows, cards do not, no thumbnail read', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([
      att({ id: 20, filename: 'reply.png', size_bytes: 500, content_type: 'image/png' })
    ])

    renderBar({ ...baseProps, activeAttachments: [] })

    // The count survives collapse — that IS the discoverability signal. It also
    // proves attachment.list still runs while collapsed.
    await waitFor(() => expect(toggleButton(false).textContent).toContain('· 1'))
    expect(toggleButton(false).textContent).toContain('Thread attachments')
    expect(mockAttList).toHaveBeenCalledWith(2)

    // 卡片区被 inert 关掉，"Download all" 仍是条件渲染（不在折叠区里）。
    expectCollapsed()
    expect(downloadAllButton()).toBeUndefined()

    // Collapsed must save the IPC, not just the pixels: reply.png is a 500-byte
    // image that WOULD be thumbnailed if expanded.
    expect(mockReadDataUrl).not.toHaveBeenCalled()
  })

  test('[collapse] clicking the header row expands, and only then reads thumbnails', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([
      att({ id: 20, filename: 'reply.png', size_bytes: 500, content_type: 'image/png' })
    ])

    renderBar({ ...baseProps, activeAttachments: [] })

    await waitFor(() => expect(toggleButton(false).textContent).toContain('· 1'))
    expect(mockReadDataUrl).not.toHaveBeenCalled()

    await expandBar()

    expect(await screen.findByText('reply.png')).toBeTruthy()
    expect(toggleButton(true)).toBeTruthy()
    // "Download all" only appears once expanded.
    expect(downloadAllButton()).toBeTruthy()
    await waitFor(() => expect(mockReadDataUrl).toHaveBeenCalledWith(20))
  })

  test('[collapse] collapsing again hides the cards', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([])

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })

    await expandBar()
    expect(await screen.findByText('active.pdf')).toBeTruthy()

    fireEvent.click(toggleButton(true))
    expectCollapsed()
  })

  test('[collapse] switching to a message without its own files resets to collapsed', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockImplementation(async (id: number) =>
      id === 1 ? [att({ id: 30, internal_id: 1, filename: 'first.pdf' })] : []
    )

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    const { rerender } = render(wrap({ ...baseProps, activeAttachments: [ACTIVE_PDF] }, qc))

    await expandBar()
    expect(await screen.findByText('active.pdf')).toBeTruthy()

    rerender(
      wrap(
        {
          ...baseProps,
          activeInternalId: 2,
          activeDate: '2026-07-03T00:00:00Z',
          activeAttachments: []
        },
        qc
      )
    )

    await waitFor(() => expect(cardTitlesInOrder()).toEqual(['first.pdf']))
    expectCollapsed()
  })
})

describe('ThreadAttachmentBar — scope + order', () => {
  test('[scope+order] opening a mid-thread message shows only its own + earlier attachments, newest first', async () => {
    mockListByThread.mockResolvedValue(realMembers())
    mockAttList.mockImplementation((id: number) => Promise.resolve(realAttsFor(id)))

    renderBar(OPEN_52030)
    await expandBar()

    // 51003's 3 + 49179's 4 = 7 — NOT 16. The two later replies contribute none.
    await waitFor(() => expect(cardTitlesInOrder()).toHaveLength(7))
    // Newest in-scope message (4/10) leftmost, oldest (3/19) rightmost; within a
    // message, attachment id ascending.
    expect(cardTitlesInOrder()).toEqual([
      'm51003-a0.pdf',
      'm51003-a1.pdf',
      'm51003-a2.pdf',
      'm49179-a0.pdf',
      'm49179-a1.pdf',
      'm49179-a2.pdf',
      'm49179-a3.pdf'
    ])
    // Future replies are filtered at the id level — never even probed.
    expect(mockAttList).not.toHaveBeenCalledWith(53038)
    expect(mockAttList).not.toHaveBeenCalledWith(54052)
  })

  test('[scope] download-all saves only the open message + earlier attachments', async () => {
    mockListByThread.mockResolvedValue(realMembers())
    mockAttList.mockImplementation((id: number) => Promise.resolve(realAttsFor(id)))

    renderBar(OPEN_52030)
    await expandBar()

    await waitFor(() => expect(cardTitlesInOrder()).toHaveLength(7))
    await waitFor(() => expect(downloadAllButton().disabled).toBe(false))
    fireEvent.click(downloadAllButton())

    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(7))
    const saved = (mockDownload.mock.calls.map((c) => c[0]) as number[]).sort((a, b) => a - b)
    // 49179's 4 + 51003's 3 only — nothing from 53038 / 54052.
    expect(saved).toEqual([4917900, 4917901, 4917902, 4917903, 5100300, 5100301, 5100302])
  })

  test('[scope] a sibling with no date is excluded (cannot be placed in time)', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob', null)])
    mockAttList.mockResolvedValue([att({ id: 20, filename: 'undated.pdf' })])

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    await expandBar()

    await screen.findByText('active.pdf')
    expect(screen.queryByText('undated.pdf')).toBeNull()
    expect(mockAttList).not.toHaveBeenCalledWith(2)
  })

  test('[scope] unknown active date keeps every sibling (fallback)', async () => {
    // Bob is dated far in the future; with no active date we cannot order the
    // thread at all, so we keep everything rather than blank the strip.
    mockListByThread.mockResolvedValue([
      member(1, 'Alice'),
      member(2, 'Bob', '2027-01-01T00:00:00Z')
    ])
    mockAttList.mockResolvedValue([
      att({ id: 20, filename: 'future.pdf', content_type: 'application/pdf' })
    ])

    renderBar({ ...baseProps, activeDate: null, activeAttachments: [] })
    await expandBar()

    expect(await screen.findByText('future.pdf')).toBeTruthy()
  })

  test("[marker] the open message's own cards are distinguished; past cards are not", async () => {
    mockListByThread.mockResolvedValue([
      member(1, 'Alice', '2026-04-23T06:09:00Z'),
      member(2, 'Bob', '2026-03-19T02:21:00Z')
    ])
    mockAttList.mockResolvedValue([
      att({ id: 20, filename: 'old.pdf', content_type: 'application/pdf' })
    ])

    renderBar({
      ...baseProps,
      activeDate: '2026-04-23T06:09:00Z',
      activeAttachments: [ACTIVE_PDF]
    })
    await expandBar()

    const mine = await cardOf('active.pdf')
    const old = await cardOf('old.pdf')

    // Marker label rides only the open message's card; the past card labels its own source.
    expect(within(mine).getByText('This message')).toBeTruthy()
    expect(within(old).queryByText('This message')).toBeNull()
    expect(within(old).getByText(/Bob/)).toBeTruthy()
  })
})

describe('ThreadAttachmentBar', () => {
  test('aggregates the open message + earlier replies, filters inline + derived, thumbnails small images', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([
      att({ id: 20, filename: 'reply.png', size_bytes: 500, content_type: 'image/png' }),
      att({ id: 21, filename: 'signature.png', is_inline: true, content_type: 'image/png' }),
      att({ id: 22, filename: 'sheet.csv', derived_from: 20, content_type: 'text/csv' })
    ])

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    await expandBar()

    expect(await screen.findByText('active.pdf')).toBeTruthy()
    expect(await screen.findByText('reply.png')).toBeTruthy()
    expect(screen.queryByText('signature.png')).toBeNull()
    expect(screen.queryByText('sheet.csv')).toBeNull()

    await waitFor(() => {
      const img = document.querySelector('img')
      expect(img?.getAttribute('src')).toBe(DATA_URL)
    })
    expect(mockReadDataUrl).toHaveBeenCalledWith(20)
    expect(mockReadDataUrl).not.toHaveBeenCalledWith(10)
  })

  test('renders the active attachment before a slow sibling list resolves', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockReturnValue(new Promise(() => {}))

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    await expandBar()

    expect(await screen.findByText('active.pdf')).toBeTruthy()
  })

  test('large image falls back to a type icon (no thumbnail read)', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([
      att({ id: 30, filename: 'huge.png', size_bytes: 3 * MB, content_type: 'image/png' })
    ])

    renderBar({ ...baseProps, activeAttachments: [] })
    await expandBar()

    expect(await screen.findByText('huge.png')).toBeTruthy()
    expect(mockReadDataUrl).not.toHaveBeenCalled()
    expect(document.querySelector('img')).toBeNull()
  })

  test('returns null when nothing is in scope', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([])

    const { container } = renderBar({ ...baseProps, activeAttachments: [] })

    await waitFor(() => expect(mockAttList).toHaveBeenCalled())
    expect(container.querySelector('section[aria-label="Thread attachments"]')).toBeNull()
  })

  /** 列表缓存里的线程成员行（带附件数），和邮件列表那份缓存同形。 */
  function seedListCache(qc: QueryClient, rows: Array<{ id: number; attach: number }>): void {
    qc.setQueryData(
      ['emails', 'thread-enriched', rows.map((r) => r.id)],
      rows.map((r) => ({ ...member(r.id, `M${r.id}`), attach_count: r.attach }))
    )
  }

  test('列表缓存说较早回复有附件：线程列表还没读回来就先占住位置', async () => {
    mockListByThread.mockReturnValue(new Promise(() => {}))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    seedListCache(qc, [
      { id: 1, attach: 0 },
      { id: 2, attach: 1 }
    ])
    render(wrap({ ...baseProps, activeAttachments: [] }, qc))
    expect(screen.getByTestId('attachment-bar-placeholder')).toBeTruthy()
  })

  test('有较早回复、列表缓存说都没有附件：从头到尾不占位，正文不跳', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    let resolveList!: (v: unknown[]) => void
    mockAttList.mockReturnValue(new Promise((r) => (resolveList = r)))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    seedListCache(qc, [
      { id: 1, attach: 0 },
      { id: 2, attach: 0 }
    ])
    render(wrap({ ...baseProps, activeAttachments: [] }, qc))
    expect(screen.queryByTestId('attachment-bar-placeholder')).toBeNull()
    await waitFor(() => expect(mockAttList).toHaveBeenCalled())
    expect(screen.queryByTestId('attachment-bar-placeholder')).toBeNull()
    await act(async () => resolveList([]))
    expect(screen.queryByTestId('attachment-bar-placeholder')).toBeNull()
  })

  test('占位只到附件读完为止：较早回复的附件到了就换成附件栏', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    let resolveList!: (v: unknown[]) => void
    mockAttList.mockReturnValue(new Promise((r) => (resolveList = r)))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    seedListCache(qc, [{ id: 2, attach: 1 }])
    render(wrap({ ...baseProps, activeAttachments: [] }, qc))
    expect(screen.getByTestId('attachment-bar-placeholder')).toBeTruthy()
    await act(async () => resolveList([att({ id: 20, internal_id: 2, filename: 'reply.docx' })]))
    await waitFor(() => expect(screen.queryByTestId('attachment-bar-placeholder')).toBeNull())
    expect(document.querySelector('section[aria-label="Thread attachments"]')).not.toBeNull()
  })

  test('点较早回复的附件卡片也是打开文件；跳到那封邮件放在「更多」里', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([att({ id: 20, internal_id: 2, filename: 'reply.docx' })])

    renderBar({ ...baseProps, activeAttachments: [] })
    await expandBar()

    const card = await screen.findByText('reply.docx')
    fireEvent.mouseEnter(card.closest('button')?.parentElement as HTMLElement)
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('From Bob')
    fireEvent.click(card)
    await waitFor(() => expect(mockOpen).toHaveBeenCalledWith(20))
    expect(useActiveEmail.getState().navTargetId).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'More actions for reply.docx' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Go to this email' }))
    expect(useActiveEmail.getState().activeInternalId).toBe(2)
    expect(useActiveEmail.getState().navTargetId).toBe(2)
  })

  test('传了 onJump：跳到那封邮件交给外层，不改邮件页选中的', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([att({ id: 20, internal_id: 2, filename: 'reply.docx' })])
    useActiveEmail.setState({ activeInternalId: 1 })
    const onJump = vi.fn()
    renderBar({ ...baseProps, activeAttachments: [], onJump })
    await expandBar()
    await screen.findByText('reply.docx')
    fireEvent.click(screen.getByRole('button', { name: 'More actions for reply.docx' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Go to this email' }))
    expect(onJump).toHaveBeenCalledWith(2)
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
  })

  test('[H1] download-all stays disabled until every sibling list settles', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockReturnValue(new Promise(() => {})) // never settles

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    await expandBar()

    await screen.findByText('active.pdf')
    expect(downloadAllButton().disabled).toBe(true)
  })

  test('[H1] download-all downloads active + every in-scope sibling attachment', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockResolvedValue([
      att({ id: 20, filename: 'reply.png', size_bytes: 500, content_type: 'image/png' })
    ])

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    await expandBar()

    await screen.findByText('reply.png')
    await waitFor(() => expect(downloadAllButton().disabled).toBe(false))
    fireEvent.click(downloadAllButton())

    await waitFor(() => {
      expect(mockDownload).toHaveBeenCalledWith(10)
      expect(mockDownload).toHaveBeenCalledWith(20)
    })
  })

  test('[H1] a failed sibling list surfaces a partial warning', async () => {
    mockListByThread.mockResolvedValue([member(1, 'Alice'), member(2, 'Bob')])
    mockAttList.mockRejectedValue(new Error('boom'))

    renderBar({ ...baseProps, activeAttachments: [ACTIVE_PDF] })
    await expandBar()

    await screen.findByText('active.pdf')
    await waitFor(() => expect(downloadAllButton().disabled).toBe(false))
    fireEvent.click(downloadAllButton())

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Some attachments couldn't be loaded.")
    )
    // Active attachment still downloaded — incomplete isn't dropped silently.
    expect(mockDownload).toHaveBeenCalledWith(10)
  })

  test('[H2] preview of an oversized image warns instead of reading it', async () => {
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: [
        att({
          id: 10,
          internal_id: 1,
          filename: 'raw.png',
          size_bytes: 30 * MB,
          content_type: 'image/png'
        })
      ]
    })
    await expandBar()

    const preview = await screen.findByRole('button', { name: 'Preview' })
    fireEvent.click(preview)

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith('File too large to preview — download instead.')
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mockReadDataUrl).not.toHaveBeenCalled()
  })

  test('[M4] a thumbnail that fails to decode blocks preview', async () => {
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: [
        att({
          id: 10,
          internal_id: 1,
          filename: 'bad.png',
          size_bytes: 400,
          content_type: 'image/png'
        })
      ]
    })
    await expandBar()

    // Decorative thumbnails use alt="" (role presentation), so query the DOM.
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull())
    fireEvent.error(document.querySelector('img') as HTMLImageElement)

    const preview = await screen.findByRole('button', { name: 'Preview' })
    fireEvent.click(preview)

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith("Couldn't load preview."))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('[M5] readDataUrl null falls back to the icon without crashing', async () => {
    mockReadDataUrl.mockResolvedValue(null)
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: [
        att({
          id: 10,
          internal_id: 1,
          filename: 'ghost.png',
          size_bytes: 400,
          content_type: 'image/png'
        })
      ]
    })
    await expandBar()

    expect(await screen.findByText('ghost.png')).toBeTruthy()
    await waitFor(() => expect(mockReadDataUrl).toHaveBeenCalledWith(10))
    expect(document.querySelector('img')).toBeNull()
  })
})

describe('ThreadAttachmentBar — 打开、下载、更多', () => {
  const own = (over: Record<string, unknown>): Record<string, unknown> => ({
    ...baseProps,
    threadId: null,
    activeAttachments: [att({ id: 10, internal_id: 1, ...over })]
  })
  const toasts = (): string[] => useToastStore.getState().items.map((item) => item.title)

  test('「打开」：新存了一份就说明存在哪', async () => {
    mockOpen.mockResolvedValue({ ok: true, filename: 'plan_1.docx', newlySaved: true })
    renderBar(own({ filename: 'plan.docx' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }))
    await waitFor(() => expect(toasts()).toEqual(['Saved to Downloads: plan_1.docx']))
    expect(mockOpen).toHaveBeenCalledWith(10)
  })

  test('点本封邮件的附件卡片就是打开它', async () => {
    renderBar(own({ filename: 'plan.docx' }))
    fireEvent.click(await screen.findByText('plan.docx'))
    await waitFor(() => expect(mockOpen).toHaveBeenCalledTimes(1))
    expect(useActiveEmail.getState().navTargetId).toBeNull()
  })

  test('连点两次只打开一次', async () => {
    mockOpen.mockReturnValue(new Promise(() => {}))
    renderBar(own({ filename: 'plan.docx' }))
    const button = await screen.findByRole('button', { name: 'Open' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(mockOpen).toHaveBeenCalledTimes(1)
  })

  test('被挡的类型、文件缺失、打开失败各说各的，不露原始报错', async () => {
    renderBar(own({ filename: 'plan.docx' }))
    const button = await screen.findByRole('button', { name: 'Open' })
    mockOpen.mockResolvedValueOnce({ ok: false, code: 'E_BLOCKED_TYPE', message: 'x' })
    fireEvent.click(button)
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        expect.stringContaining("can't be opened directly")
      )
    )
    mockOpen.mockResolvedValueOnce({ ok: false, code: 'E_NOT_FOUND', message: 'x' })
    fireEvent.click(button)
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith('Attachment file is missing on disk.')
    )
    mockOpen.mockResolvedValueOnce({ ok: false, code: 'E_INTERNAL', message: 'raw boom' })
    fireEvent.click(button)
    await waitFor(() => expect(toasts()).toEqual(["Couldn't open “plan.docx”"]))
    expect(useToastStore.getState().items[0].detail).not.toContain('raw boom')
  })

  test('下载完成的提示带「打开」；不许打开的类型换成「在文件夹中显示」', async () => {
    mockDownload.mockResolvedValue('/Users/me/Downloads/plan.docx')
    mockOpen.mockResolvedValue({ ok: true, filename: 'plan.docx', newlySaved: false })
    const first = renderBar(own({ filename: 'plan.docx' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    await waitFor(() => expect(toasts()).toEqual(['Saved to Downloads: plan.docx']))
    const toast = useToastStore.getState().items[0]
    expect(toast.action?.label).toBe('Open')
    useToastStore.getState().runAction(toast.id)
    expect(mockOpen).toHaveBeenCalledWith(10)
    first.unmount()

    __resetToastStore()
    renderBar(own({ filename: 'setup.dmg' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    await waitFor(() =>
      expect(useToastStore.getState().items[0]?.action?.label).toBe('Show in folder')
    )
  })

  test('「更多」：在文件夹中显示、转换后的版本、存到资料库', async () => {
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: [
        att({ id: 10, filename: 'plan.docx' }),
        att({ id: 11, filename: 'plan.pdf', derived_from: 10, derived_format: 'pdf' })
      ]
    })
    const pick = async (name: RegExp | string): Promise<void> => {
      fireEvent.click(await screen.findByRole('button', { name: 'More actions for plan.docx' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    await pick('Show in folder')
    await waitFor(() => expect(mockReveal).toHaveBeenCalledWith(10))
    await pick(/Download converted PDF/)
    await waitFor(() => expect(mockDownload).toHaveBeenCalledWith(11))
    await pick(i18n.t('library.actions.keepToLibrary'))
    expect(mockKeep).toHaveBeenCalledWith({ attachmentId: 10, filename: 'plan.docx' })
  })

  test('没有资料库的平台，「更多」里不出现「存到资料库」', async () => {
    macLibrary.mockReturnValue(false)
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: [att({ id: 10, filename: 'plan.docx' })]
    })
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for plan.docx' }))
    expect(screen.getByRole('menuitem', { name: 'Show in folder' })).toBeTruthy()
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('library.actions.keepToLibrary') })
    ).toBeNull()
  })

  test('悬停显示全名和看得懂的类型，不显示 MIME', async () => {
    renderBar(
      own({
        filename: 'a very long report name for the third quarter.xlsx',
        content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
    )
    const name = await screen.findByText(/a very long report/)
    expect(screen.getByText('Excel spreadsheet')).toBeTruthy()
    expect(screen.queryByText(/openxmlformats/)).toBeNull()
    fireEvent.mouseEnter(name.closest('button')?.parentElement as HTMLElement)
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('quarter.xlsx')
  })

  test('全部下载时个别文件失败：说清几个没下来，不逐个弹', async () => {
    mockDownload.mockImplementation(async (id: number) => (id === 10 ? null : '/d/x'))
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: [att({ id: 10, filename: 'a.pdf' }), att({ id: 11, filename: 'b.pdf' })]
    })
    fireEvent.click(await screen.findByText('Download all'))
    await waitFor(() =>
      expect(mockToastError.mock.calls).toEqual([["1 attachment couldn't be downloaded"]])
    )
  })

  test('[M3] caps eager thumbnail reads at the render limit', async () => {
    renderBar({
      ...baseProps,
      threadId: null,
      activeAttachments: Array.from({ length: 15 }, (_, i) =>
        att({ id: 100 + i, filename: `img${i}.png`, size_bytes: 400, content_type: 'image/png' })
      )
    })
    expect(await screen.findByText('img14.png')).toBeTruthy()
    await waitFor(() => expect(mockReadDataUrl.mock.calls.length).toBe(12))
  })

  test('预览打开大图；解码失败时说明', async () => {
    renderBar(own({ filename: 'shot.png', size_bytes: 400, content_type: 'image/png' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.error(dialog.querySelector('img') as HTMLImageElement)
    expect(await screen.findByText("Couldn't load image.")).toBeTruthy()
  })
})
