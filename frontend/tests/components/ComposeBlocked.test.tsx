// @vitest-environment happy-dom
//
// 撰写里「为什么不能发、附件怎么了、刚才那下能不能撤回」：
//   - 附件传失败能重试，总量超限在添加时就拦，恢复时过期的附件指名道姓；
//   - 发送 / 保存草稿不可用时说明原因，漏填收件人或地址没写完就地提示；
//   - 清空抄送、@ 联系人加收件人可撤销；
//   - 存或发还没返回时离开又回来，不会再存一份、再发一次。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: {
    email: {
      draftPlan: vi.fn(),
      draft: vi.fn(),
      send: vi.fn(),
      get: vi.fn(),
      body: vi.fn(),
      contactSuggest: vi.fn(),
      uploadComposeAttachment: vi.fn(),
      getScheduledSend: vi.fn()
    },
    settings: { get: vi.fn() }
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
// @ 联系人的数据源不走 hook。
vi.mock('@shared/api/factory', () => ({ makeMailApi: () => api }))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

import i18n from '@shared/i18n'
import type { ComposeMode, ContactSuggestion } from '@shared/api/types'
import { ComposeNewModal } from '@shared/components/email/compose/ComposeNewModal'
import { ComposePanel, ComposePanelInner } from '@shared/components/email/compose/ComposePanel'
import type { ComposeTabDraft } from '@shared/components/email/compose/composeTabDraft'
import {
  __resetPendingSends,
  handleScheduledSendEvent
} from '@shared/components/email/compose/pendingSends'
import { useComposeStore } from '@shared/state/compose'
import { useComposeNewStore } from '@shared/state/compose-new'
import {
  __resetComposeRecovery,
  readRecoverySlot,
  writeRecoverySlot
} from '@shared/state/compose-recovery'
import { __resetToastStore, useToastStore, type Toast } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const A = 'alice@omadanetworks.com'
const B = 'bob@omadanetworks.com'
const C = 'carol@omadanetworks.com'
const HOUR = 3_600_000

let qc: QueryClient
const mount = (node: React.ReactNode): ReturnType<typeof render> =>
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)

const panel = (): HTMLElement | null => document.querySelector('main[aria-label="撰写邮件"]')
const subject = (): HTMLInputElement => screen.getByLabelText('主题')
const to = (): HTMLInputElement => screen.getByLabelText('收件人', { selector: 'input' })
const sendButton = (): HTMLElement => screen.getByRole('button', { name: /^发送$/ })
const saveButton = (): HTMLElement => screen.getByRole('button', { name: /^存草稿并关闭$/ })
const toast = (title: string | RegExp): Toast | undefined =>
  useToastStore
    .getState()
    .items.find((i) => (typeof title === 'string' ? i.title === title : title.test(i.title)))
const undo = (title: string | RegExp): Promise<void> =>
  act(async () => useToastStore.getState().runAction(toast(title)!.id))

/** 收件人芯片：完整地址在悬停提示里，按芯片上显示的文字找。 */
function chipOf(text: string): HTMLElement {
  const el = screen
    .getAllByText(text)
    .map((node) => node.closest<HTMLElement>('[data-recipient-chip]'))
    .find((node) => node !== null)
  if (!el) throw new Error(`no recipient chip shows ${text}`)
  return el
}

function addTo(field: HTMLElement, addr: string): void {
  fireEvent.change(field, { target: { value: addr } })
  fireEvent.keyDown(field, { key: 'Enter' })
}
function file(name: string, size = 3): File {
  const f = new File([new Uint8Array([1])], name, { type: 'application/pdf' })
  Object.defineProperty(f, 'size', { value: size })
  return f
}
function pick(...files: File[]): void {
  fireEvent.change(screen.getByLabelText('附件', { selector: 'input' }), { target: { files } })
}
function draftOf(over: Partial<ComposeTabDraft> = {}): ComposeTabDraft {
  return {
    kind: 'compose',
    mode: 'new',
    to: [A],
    cc: [],
    bcc: [],
    subject: '没写完的信',
    importance: 'normal',
    ccVisible: false,
    bccVisible: false,
    bodyHtml: '<p>x</p>',
    lineHeightChoice: '',
    attachments: [],
    fwdHydrated: true,
    dirty: true,
    savedAtMs: Date.now(),
    ...over
  }
}

async function openNew(): Promise<ReturnType<typeof render>> {
  act(() => useComposeNewStore.getState().openCompose())
  const view = mount(<ComposeNewModal />)
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy())
  return view
}
async function openReply(mode: ComposeMode = 'reply'): Promise<ReturnType<typeof render>> {
  act(() => useComposeStore.getState().openCompose(42, mode))
  const view = mount(<ComposePanel />)
  await waitFor(() => expect(subject().value).not.toBe(''))
  return view
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetToastStore()
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  useComposeStore.setState({ open: false, internalId: null, mode: 'reply', passingBy: false })
  useComposeNewStore.setState({ open: false, session: 0, prefillTo: null, prefillCc: null })
  api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => ({
    internal_id: 42,
    mode,
    to: [A],
    cc: mode === 'reply-all' ? [B, C] : [],
    bcc: [],
    subject: 'Re: 合同',
    reply_html: '',
    attachments: 0,
    warnings: []
  }))
  api.email.draft.mockResolvedValue({ mirror_internal_id: 501 })
  api.email.send.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.get.mockResolvedValue({ internal_id: 42, attachments: [] })
  api.email.body.mockResolvedValue({ content: '<p>正文</p>', format: 'html' })
  api.email.contactSuggest.mockResolvedValue([])
  api.email.uploadComposeAttachment.mockResolvedValue({ stage_id: 'st-1' })
  api.settings.get.mockResolvedValue({ userEmail: 'me@omadanetworks.com', signature: null })
})
afterEach(() => {
  cleanup()
  __resetPendingSends()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('附件没传上去 (compose-09)', () => {
  test('卡片写明失败，点「重试上传」用原文件再传，传好后随信发出', async () => {
    api.email.uploadComposeAttachment.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'E_NETWORK' })
    )
    await openNew()
    addTo(to(), A)
    pick(file('合同.pdf'))
    const retry = await screen.findByRole('button', { name: '重试上传「合同.pdf」' })
    expect(screen.getByText('上传失败')).toBeTruthy()
    expect(screen.getByText(/1 个失败/)).toBeTruthy()
    // 传不上去的原因写在提示里，不露错误码。
    expect(toast('「合同.pdf」没能上传')?.detail).not.toContain('E_NETWORK')

    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByText('上传失败')).toBeNull())
    expect(api.email.uploadComposeAttachment).toHaveBeenCalledTimes(2)
    await act(async () => {})
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0].attachments).toEqual([{ stage_id: 'st-1' }])
  })

  test('有失败的附件：保存草稿说明原因、不保存；发送先确认', async () => {
    api.email.uploadComposeAttachment.mockRejectedValue(new Error('x'))
    await openNew()
    addTo(to(), A)
    pick(file('合同.pdf'))
    await screen.findByText('上传失败')
    fireEvent.click(saveButton())
    expect(toast('有 1 个附件上传失败，请重试或移除')).toBeTruthy()
    expect(api.email.draft).not.toHaveBeenCalled()
    fireEvent.click(sendButton())
    expect(await screen.findByText(/1 个附件没有上传成功，不会随信发出/)).toBeTruthy()
    expect(api.email.send).not.toHaveBeenCalled()
  })

  test('失败后离开再回来：附件没有悄悄消失，提示重新添加；选了同名文件就补上', async () => {
    api.email.uploadComposeAttachment.mockRejectedValueOnce(new Error('x'))
    const first = await openNew()
    fireEvent.change(subject(), { target: { value: '带附件的信' } })
    pick(file('合同.pdf'))
    await screen.findByText('上传失败')
    first.unmount()
    useComposeNewStore.setState({ open: false })

    await openNew()
    await waitFor(() => expect(subject().value).toBe('带附件的信'))
    expect(screen.getByText('有附件没能保留下来，请重新添加：合同.pdf')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^重试上传/ })).toBeNull()
    pick(file('合同.pdf'))
    await waitFor(() => expect(screen.queryByText(/有附件没能保留下来/)).toBeNull())
    expect(screen.getAllByText('合同.pdf')).toHaveLength(1)
  })
})

describe('恢复时附件已经过期', () => {
  const staged = (name: string, stageId: string, stagedAtMs?: number) => ({
    filename: name,
    size: 1,
    stageId,
    ...(stagedAtMs === undefined ? {} : { stagedAtMs })
  })

  test('超过一天的指名要求重新添加，其余照常发出', async () => {
    writeRecoverySlot(
      'new:x',
      draftOf({
        attachments: [
          staged('旧.pdf', 'old', Date.now() - 25 * HOUR),
          staged('新.pdf', 'fresh', Date.now() - HOUR)
        ]
      })
    )
    await openNew()
    expect(await screen.findByText('有附件没能保留下来，请重新添加：旧.pdf')).toBeTruthy()
    fireEvent.click(sendButton())
    fireEvent.click(await screen.findByRole('button', { name: /^发送给/ }))
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0].attachments).toEqual([{ stage_id: 'fresh' }])
  })

  test('没记上传时间的旧内容，按保存时间判断', async () => {
    writeRecoverySlot(
      'new:x',
      draftOf({ savedAtMs: Date.now() - 30 * HOUR, attachments: [staged('旧.pdf', 'old')] })
    )
    await openNew()
    expect(await screen.findByText(/请重新添加：旧\.pdf/)).toBeTruthy()
  })

  test('撰写一直开着、附件快过期：用手里的文件自动再传一次', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openNew()
    addTo(to(), A)
    pick(file('合同.pdf'))
    await waitFor(() => expect(api.email.uploadComposeAttachment).toHaveBeenCalledTimes(1))
    api.email.uploadComposeAttachment.mockResolvedValue({ stage_id: 'st-2' })
    // 提前 10 分钟就重传。
    await act(async () => void (await vi.advanceTimersByTimeAsync(24 * HOUR - 9.5 * 60_000)))
    await waitFor(() => expect(api.email.uploadComposeAttachment).toHaveBeenCalledTimes(2))
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0].attachments).toEqual([{ stage_id: 'st-2' }])
  })
})

describe('需要重新添加的附件', () => {
  test('两个同名的只补上一个：另一个仍然提示，不会悄悄少掉', async () => {
    const lost = { filename: 'image.png', size: 1 }
    writeRecoverySlot('new:x', draftOf({ attachments: [lost, lost] }))
    await openNew()
    await screen.findByText('有附件没能保留下来，请重新添加：image.png、image.png')
    pick(file('image.png'))
    expect(await screen.findByText('有附件没能保留下来，请重新添加：image.png')).toBeTruthy()
  })

  test('电脑睡了一夜再醒：计时器没走，附件照样重新上传', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openNew()
    addTo(to(), A)
    pick(file('合同.pdf'))
    await waitFor(() => expect(api.email.uploadComposeAttachment).toHaveBeenCalledTimes(1))
    await act(async () => {})
    vi.setSystemTime(Date.now() + 25 * HOUR)
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
    expect(api.email.uploadComposeAttachment).toHaveBeenCalledTimes(2)
  })
})

describe('附件总量 (compose-10)', () => {
  const MB = 1024 * 1024
  test('加起来超过 20 MB 的那个当场拒收，汇总行写明用量', async () => {
    await openNew()
    pick(file('a.pdf', 8 * MB), file('b.pdf', 9 * MB), file('c.pdf', 8 * MB))
    expect(toast('附件总大小不能超过 20 MB，加上「c.pdf」就会超出')).toBeTruthy()
    await waitFor(() => expect(api.email.uploadComposeAttachment).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('c.pdf')).toBeNull()
    expect(screen.getByText(/2 个附件 · 17 MB \/ 20 MB/).className).toContain('text-warn')
  })

  test('转发带来的原附件已经超限：发送和保存都说明原因', async () => {
    api.email.get.mockResolvedValue({
      internal_id: 42,
      attachments: [{ id: 1, filename: '大.zip', size_bytes: 25 * MB, is_inline: false }]
    })
    await openReply('forward')
    await screen.findByText('大.zip')
    fireEvent.click(sendButton())
    expect(toast('附件总大小超过 20 MB，请先移除一些')).toBeTruthy()
    expect(api.email.send).not.toHaveBeenCalled()
    expect(saveButton().getAttribute('aria-disabled')).toBe('true')
  })
})

describe('不能发送时说明原因 (compose-12)', () => {
  test('上传中：按钮可聚焦、悬停写明原因，旁边显示还剩几个；⌘↩ 也给出原因', async () => {
    api.email.uploadComposeAttachment.mockImplementation(() => new Promise(() => {}))
    await openNew()
    addTo(to(), A)
    pick(file('a.pdf'), file('b.pdf'))
    const reason = '还有 2 个附件在上传，传完才能发送'
    await waitFor(() => expect(sendButton().getAttribute('aria-disabled')).toBe('true'))
    expect((sendButton() as HTMLButtonElement).disabled).toBe(false)
    fireEvent.mouseEnter(sendButton().parentElement!)
    expect((await screen.findByRole('tooltip')).textContent).toBe(reason)
    expect(screen.getByText('等待 2 个附件上传')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true })
    expect(toast(reason)).toBeTruthy()
    expect(api.email.send).not.toHaveBeenCalled()
  })

  test('没填收件人：焦点到收件人框，字段下方提示，填了就消失', async () => {
    await openNew()
    fireEvent.click(sendButton())
    expect(screen.getByRole('alert').textContent).toBe('请至少填写一个收件人')
    expect(document.activeElement).toBe(to())
    expect(to().getAttribute('aria-invalid')).toBe('true')
    addTo(to(), A)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('新邮件只填抄送也能发 (compose-n04)', async () => {
    await openNew()
    fireEvent.click(screen.getByRole('button', { name: /^抄送/ }))
    addTo(screen.getByLabelText('抄送', { selector: 'input' }), B)
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0]).toMatchObject({ to: [], cc: [B] })
  })

  test('回复只剩抄送：说明是「收件人」一栏不能为空 (compose-n04)', async () => {
    await openReply('reply-all')
    fireEvent.click(screen.getByLabelText(`移除 ${A}`))
    fireEvent.click(sendButton())
    expect(api.email.send).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('「收件人」一栏不能为空')
    expect(document.activeElement).toBe(to())
  })

  test('chip 改成不完整的地址后按 ⌘↩：拦下，不按原来的地址发出去 (compose-n05)', async () => {
    await openReply()
    fireEvent.click(within(chipOf(A)).getByText(A))
    fireEvent.click(within(await screen.findByRole('dialog')).getByText('编辑'))
    const edit = (await screen.findByLabelText(`编辑 ${A}`)) as HTMLInputElement
    fireEvent.change(edit, { target: { value: 'alice@' } })
    fireEvent.keyDown(edit, { key: 'Enter', metaKey: true })
    await act(async () => {})
    expect(api.email.send).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('「alice@」不是完整的邮箱地址')
  })

  test('收件人框里留着没写完的地址：拦下并指出是哪一段', async () => {
    await openReply('reply-all')
    const cc = screen.getByLabelText('抄送')
    act(() => cc.focus())
    fireEvent.change(cc, { target: { value: 'dave' } })
    fireEvent.keyDown(cc, { key: 'Enter', metaKey: true })
    expect(api.email.send).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('「dave」')
    fireEvent.change(cc, { target: { value: '' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.keyDown(cc, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
  })

  test('一段里有完整地址、另一段没写完：只收完整的，没写完的留在框里', async () => {
    await openNew()
    act(() => to().focus())
    fireEvent.change(to(), { target: { value: `dave, ${B}` } })
    act(() => to().blur())
    expect(screen.getByText(B)).toBeTruthy()
    expect(to().value).toBe('dave')
    fireEvent.click(sendButton())
    expect(api.email.send).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('「dave」')
  })
})

describe('粘贴地址', () => {
  test('框里已经打的字不会被粘贴的地址顶掉', async () => {
    await openNew()
    fireEvent.change(to(), { target: { value: 'dave' } })
    fireEvent.paste(to(), { clipboardData: { getData: () => `${A}, ${B}` } })
    expect(screen.getByText(A)).toBeTruthy()
    expect(screen.getByText(B)).toBeTruthy()
    expect(to().value).toBe('dave')
  })
})

describe('联系人下拉开着时按 ⌘↩', () => {
  const DAVE = { email: 'dave@omadanetworks.com', name: 'Dave' } as ContactSuggestion
  test('第一次只确认联系人，再按一次才发送', async () => {
    api.email.contactSuggest.mockResolvedValue([DAVE])
    await openReply()
    act(() => to().focus())
    fireEvent.change(to(), { target: { value: 'dav' } })
    await screen.findByRole('option')
    fireEvent.keyDown(to(), { key: 'Enter', metaKey: true })
    expect(within(panel()!).getByLabelText(`移除 ${DAVE.email}`)).toBeTruthy()
    await act(async () => {})
    expect(api.email.send).not.toHaveBeenCalled()
    fireEvent.keyDown(to(), { key: 'Enter', metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0].to).toEqual([A, DAVE.email])
  })
})

describe('失败说明 (compose-13)', () => {
  test.each([
    ['E_AUTH_FAILED', /身份校验失败/],
    ['E_AUTH', /身份校验失败/],
    ['E_UPSTREAM', /连不上邮件服务器/],
    ['E_INVALID_ARG', /检查收件人和附件/]
  ])('%s → 说清原因，不露错误码，内容还在', async (code, reason) => {
    api.email.send.mockRejectedValue(Object.assign(new Error('raw text'), { code }))
    await openReply()
    fireEvent.click(sendButton())
    await waitFor(() => expect(toast('没能发送，邮件内容已保留')).toBeTruthy())
    const { detail } = toast('没能发送，邮件内容已保留')!
    expect(detail).toMatch(reason)
    expect(detail).not.toMatch(/E_|raw text/)
    expect(panel()).toBeTruthy()
  })

  test('预填失败：告诉用户可以自己填，不提后端服务', async () => {
    api.email.draftPlan.mockRejectedValue(new Error('boom'))
    act(() => useComposeStore.getState().openCompose(42, 'reply'))
    mount(<ComposePanel />)
    expect(await screen.findByText('可以自己填写收件人后照常发送，或点「重新加载」。')).toBeTruthy()
  })
})

describe('清空抄送 (compose-14)', () => {
  test('有人时按钮写明会移除全部，撤销后原样放回', async () => {
    await openReply('reply-all')
    expect(screen.queryByLabelText('收起抄送')).toBeNull()
    fireEvent.click(screen.getByLabelText('移除全部抄送人'))
    expect(screen.queryByLabelText('抄送')).toBeNull()
    expect(toast('已移除 2 位抄送人')?.action?.kind).toBe('undo')
    await undo('已移除 2 位抄送人')
    expect(screen.getByLabelText(`移除 ${B}`)).toBeTruthy()
    expect(screen.getByLabelText(`移除 ${C}`)).toBeTruthy()
  })

  test('空的一行只是收起，不弹提示；面板关掉后撤销提示也收掉', async () => {
    const view = await openReply('reply-all')
    fireEvent.click(screen.getByRole('button', { name: '密送' }))
    fireEvent.click(screen.getByLabelText('收起密送'))
    expect(useToastStore.getState().items).toHaveLength(0)
    fireEvent.click(screen.getByLabelText('移除全部抄送人'))
    expect(useToastStore.getState().items).toHaveLength(1)
    view.unmount()
    expect(useToastStore.getState().items).toHaveLength(0)
  })
})

describe('正文里 @ 联系人 (compose-15)', () => {
  interface MentionStorage {
    editor: {
      chain: () => { focus: (p: string) => { insertContent: (s: string) => { run(): void } } }
    }
  }
  async function mention(contact: Partial<ContactSuggestion>): Promise<void> {
    api.email.contactSuggest.mockResolvedValue([contact])
    const dom = document.querySelector('.ProseMirror') as unknown as MentionStorage
    act(() => dom.editor.chain().focus('end').insertContent(' @').run())
    fireEvent.click(await screen.findByText(contact.name!))
  }

  test('说明加到了收件人；连着 @ 两个人合并成一条，撤销一起移除', async () => {
    await openReply()
    await mention({ email: B, name: 'Bob' })
    expect(await screen.findByLabelText(`移除 ${B}`)).toBeTruthy()
    expect(toast('已把「Bob」加到收件人')).toBeTruthy()
    await mention({ email: C, name: 'Carol' })
    await waitFor(() => expect(toast('已把 2 人加到收件人')).toBeTruthy())
    expect(toast('已把「Bob」加到收件人')).toBeUndefined()
    await undo('已把 2 人加到收件人')
    expect(screen.queryByLabelText(`移除 ${B}`)).toBeNull()
    expect(screen.queryByLabelText(`移除 ${C}`)).toBeNull()
    expect(screen.getByLabelText(`移除 ${A}`)).toBeTruthy()
  })
})

describe('排队后没发出去', () => {
  test('收件人或附件不合规：告诉用户检查哪里', async () => {
    await openNew()
    addTo(to(), A)
    fireEvent.click(sendButton())
    await waitFor(() => expect(toast(/秒后发给/)).toBeTruthy())
    act(() =>
      handleScheduledSendEvent({
        event_type: 'email.send.failed',
        ts: 0,
        internal_id: null,
        source: 'test',
        data: { schedule_id: 's-1', error_code: 'E_INVALID_ARG', error_message: 'raw' }
      })
    )
    expect(toast(/^给 .* 的邮件没有发出$/)?.detail).toBe(
      '请检查收件人和附件后重试。关掉也不会丢，下次在这里写信时会接着写。'
    )
  })
})

describe('发送结果未知', () => {
  test('恢复和重新打开时都说「可能已经发出」，不说没发出', async () => {
    await openNew()
    addTo(to(), A)
    fireEvent.change(subject(), { target: { value: '不确定的信' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(toast(/秒后发给/)).toBeTruthy())
    act(() =>
      handleScheduledSendEvent({
        event_type: 'email.send.failed',
        ts: 0,
        internal_id: null,
        source: 'test',
        data: { schedule_id: 's-1', error_code: 'E_SEND_RESULT_UNKNOWN', error_message: '' }
      })
    )
    await undo(/^不确定「不确定的信」有没有发给/)
    await waitFor(() => expect(subject().value).toBe('不确定的信'))
    expect(screen.getByText(/这封邮件可能已经发出/)).toBeTruthy()
    cleanup()
    useComposeNewStore.setState({ open: false })
    await openNew()
    await waitFor(() => expect(subject().value).toBe('不确定的信'))
    expect(screen.getByText(/这封邮件可能已经发出/)).toBeTruthy()
    expect(screen.queryByText(/没发出的内容/)).toBeNull()
  })
})

describe('还没返回就离开，又回到同一封', () => {
  const deferred = (): {
    promise: Promise<unknown>
    resolve: (v: unknown) => void
    reject: (e: unknown) => void
  } => {
    let resolve!: (v: unknown) => void
    let reject!: (e: unknown) => void
    const promise = new Promise((a, b) => ([resolve, reject] = [a, b]))
    return { promise, resolve, reject }
  }

  test('发送：回来时锁住，排上队后关掉，不会再发一次', async () => {
    const send = deferred()
    api.email.send.mockReturnValue(send.promise)
    const first = await openReply()
    fireEvent.change(subject(), { target: { value: '改了' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    first.unmount()
    mount(<ComposePanel />)
    await waitFor(() => expect(subject().closest('[inert]')).toBeTruthy())
    fireEvent.click(sendButton())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await act(async () => send.resolve({ schedule_id: 's-1', status: 'pending' }))
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    cleanup()
    expect(api.email.send).toHaveBeenCalledTimes(1)
    expect(api.email.draft).not.toHaveBeenCalled()
    expect(readRecoverySlot('reply:42')).toBeNull()
  })

  test('存草稿：点了就关，回来时等那次保存；存好不会多存一封，没存成就放开，内容还在', async () => {
    const failing = deferred()
    api.email.draft.mockReturnValueOnce(failing.promise)
    const first = await openReply()
    fireEvent.change(subject(), { target: { value: '改了' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    expect(api.email.draft).toHaveBeenCalledTimes(1)
    first.unmount()
    act(() => useComposeStore.getState().openCompose(42, 'reply'))
    const second = mount(<ComposePanel />)
    await waitFor(() => expect(subject().closest('[inert]')).toBeTruthy())
    await act(async () => failing.reject(new Error('x')))
    await waitFor(() => expect(subject().value).toBe('改了'))
    expect(subject().closest('[inert]')).toBeNull()

    const ok = deferred()
    api.email.draft.mockReturnValueOnce(ok.promise)
    fireEvent.click(saveButton())
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    expect(api.email.draft).toHaveBeenCalledTimes(2)
    second.unmount()
    act(() => useComposeStore.getState().openCompose(42, 'reply'))
    mount(<ComposePanel />)
    await act(async () => ok.resolve({ mirror_internal_id: 501 }))
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    expect(api.email.draft).toHaveBeenCalledTimes(2)
  })

  test('编辑草稿时发送：排上队后收掉这封草稿的标签', async () => {
    const send = deferred()
    api.email.send.mockReturnValue(send.promise)
    api.email.get.mockResolvedValue({
      internal_id: 99,
      subject: '草稿',
      to_addr: A,
      attachments: []
    })
    const open = (onClose: () => void): ReturnType<typeof render> =>
      mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={onClose} />)
    const first = open(vi.fn())
    await waitFor(() => expect(subject().value).toBe('草稿'))
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    first.unmount()
    const onClose = vi.fn()
    open(onClose)
    await act(async () => send.resolve({ schedule_id: 's-1', status: 'pending' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledWith('sent'))
  })
})
