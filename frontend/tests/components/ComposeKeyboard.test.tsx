// @vitest-environment happy-dom
//
// 撰写的键盘操作、焦点和回复方式切换：
//   - ⌘↩ 发送、⌘S 存草稿、Esc 关闭，只认给撰写面板的按键；
//   - 打开后焦点到该写字的地方，顺着列表翻到的草稿不抢；
//   - 换回复方式时带走写好的内容和自己加的人。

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
      uploadComposeAttachment: vi.fn(),
      aiRewrite: vi.fn()
    },
    settings: { get: vi.fn() },
    llm: { run: vi.fn() }
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

vi.mock('@shared/navigation/useNavGates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/navigation/useNavGates')>()),
  desktopMacEnabled: () => true
}))
vi.mock('@shared/components/library/LibraryFilePickerDialog', async () => {
  const { Dialog, DialogContent, DialogTitle } = await import('@shared/components/ui/dialog')
  return {
    LibraryFilePickerDialog: (props: { open: boolean; onOpenChange: (open: boolean) => void }) => (
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent dismiss="free" aria-describedby={undefined}>
          <DialogTitle>资料库</DialogTitle>
        </DialogContent>
      </Dialog>
    )
  }
})

import type { Editor } from '@tiptap/react'

import i18n from '@shared/i18n'
import { ComposeNewModal } from '@shared/components/email/compose/ComposeNewModal'
import { ComposePanel, ComposePanelInner } from '@shared/components/email/compose/ComposePanel'
import {
  readComposeTabDraft,
  type ComposeTabDraft
} from '@shared/components/email/compose/composeTabDraft'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { switchLiveComposer } from '@shared/components/email/compose/reopenCompose'
import type { ComposeMode } from '@shared/api/types'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { useCommandContext } from '@shared/state/command-context'
import { isComposerActive, useComposeStore } from '@shared/state/compose'
import { useComposeNewStore } from '@shared/state/compose-new'
import {
  __resetComposeRecovery,
  peekComposeHandoff,
  readRecoverySlot,
  stashComposeHandoff
} from '@shared/state/compose-recovery'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const A = 'alice@omadanetworks.com'
const B = 'bob@omadanetworks.com'
const C = 'carol@omadanetworks.com'
const ADDED = 'dave@omadanetworks.com'
const ORIGINAL = { id: 7, filename: '合同.pdf', size_bytes: 10, is_inline: false }

const plan = (mode: ComposeMode): Record<string, unknown> => ({
  internal_id: 42,
  mode,
  to: mode === 'forward' ? [] : [A],
  cc: mode === 'reply-all' ? [B, C] : [],
  bcc: [],
  subject: mode === 'forward' ? 'Fwd: 合同' : 'Re: 合同',
  reply_html: mode === 'forward' ? '' : '<p>AI 写的建议</p>',
  quote_html: '',
  forward_intro_html: '',
  attachments: 0,
  warnings: []
})

let qc: QueryClient
const mount = (node: React.ReactNode): ReturnType<typeof render> =>
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)

const subject = (): HTMLInputElement => screen.getByLabelText('主题')
const prose = (): HTMLElement => document.querySelector<HTMLElement>('.ProseMirror')!
const panel = (): Element | null => document.querySelector('[aria-label="撰写邮件"]')
const hasToast = (title: string): boolean =>
  useToastStore.getState().items.some((i) => i.title === title)
const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body): void =>
  void fireEvent.keyDown(target, { key, ...init })

/** 收件人各栏里的地址。 */
function recipients(label: '收件人' | '抄送'): string[] {
  const row = screen.getByLabelText(label).closest('.folder-field-row') as HTMLElement
  return within(row)
    .queryAllByRole('button', { name: /^移除 .+@/ })
    .map((b) => b.getAttribute('aria-label')!.slice('移除 '.length))
}
function addTo(label: '收件人' | '抄送', addr: string): void {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value: addr } })
  fireEvent.keyDown(field, { key: 'Enter' })
}

async function openOverlay(mode: ComposeMode = 'reply'): Promise<ReturnType<typeof render>> {
  act(() => useComposeStore.getState().openCompose(42, mode))
  const view = mount(<ComposePanel />)
  await waitFor(() => expect(subject().value).toBe(plan(mode).subject))
  return view
}
async function pickMode(name: string): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: /^回复方式/ }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name }))
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetToastStore()
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => plan(mode))
  api.email.draft.mockResolvedValue({ mirror_internal_id: 501 })
  api.email.send.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.get.mockImplementation(async (id: number) =>
    id === 99
      ? { internal_id: 99, subject: '草稿', to_addr: A, mailbox: '草稿箱', attachments: [] }
      : { internal_id: 42, attachments: [ORIGINAL] }
  )
  api.email.body.mockResolvedValue({ content: '<p>草稿正文</p>', format: 'html' })
  api.settings.get.mockResolvedValue({ userEmail: 'me@omadanetworks.com', signature: null })
  useComposeStore.setState({ open: false, internalId: null, mode: 'reply', passingBy: false })
  useComposeNewStore.setState({ open: false, session: 0, prefillTo: null, prefillCc: null })
  useActiveEmail.setState({ activeInternalId: 42, walked: false })
  useTabWorkspace.setState({ tabs: [], domain: 'today', selected: {}, closedStack: [] })
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('快捷键', () => {
  test('⌘↩ 在正文里也能发送，不会先插入一个换行', async () => {
    await openOverlay()
    press('Enter', { metaKey: true }, prose())
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0].bodyHtml).not.toContain('<br')
  })

  test('⌘↩ 时收件人框里打了一半的地址也算进去', async () => {
    await openOverlay()
    const field = screen.getByLabelText('收件人')
    act(() => field.focus())
    fireEvent.change(field, { target: { value: ADDED } })
    press('Enter', { metaKey: true }, field)
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0].to).toEqual([A, ADDED])
  })

  test('有外部收件人：第一次 ⌘↩ 打开确认框，按住不放不会发出，再按一次才发', async () => {
    await openOverlay()
    addTo('收件人', 'eve@outside.com')
    press('Enter', { metaKey: true })
    const dialog = await screen.findByRole('dialog')
    // 说清为什么要确认，以及点了之后还能撤销多久 (compose-n02)。
    expect(dialog.textContent).toContain('其中 1 位是公司外部的地址。')
    expect(dialog.textContent).toContain('点发送后 10 秒内仍可撤销。')
    press('Enter', { metaKey: true, repeat: true })
    expect(api.email.send).not.toHaveBeenCalled()
    press('Enter', { metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
  })

  test('⌘S 存完留在回复里接着写，显示已保存时间；再存替换同一封', async () => {
    await openOverlay()
    fireEvent.change(subject(), { target: { value: '改了' } })
    press('s', { metaKey: true }, subject())
    await waitFor(() => expect(api.email.draft).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText(/^已保存 /)).toBeTruthy())
    expect(panel()).toBeTruthy()
    fireEvent.change(subject(), { target: { value: '又改了' } })
    press('s', { metaKey: true }, subject())
    await waitFor(() => expect(api.email.draft).toHaveBeenCalledTimes(2))
    expect(api.email.draft.mock.calls[1][0]).toMatchObject({ sourceDraftId: 501 })
    expect(panel()).toBeTruthy()
  })

  test('⌘S 存完：标签不再显示改动点，恢复槽清掉', async () => {
    useTabWorkspace.getState().openTab('email', 42, '合同')
    const tabDraft = (): { dirty?: unknown } | undefined =>
      useTabWorkspace.getState().tabs.find((tab) => tab.id === 'email:42')?.draft as
        | { dirty?: unknown }
        | undefined
    await openOverlay()
    fireEvent.change(subject(), { target: { value: '改了' } })
    await waitFor(() => expect(tabDraft()?.dirty).toBe(true))
    expect(readRecoverySlot('reply:42')).not.toBeNull()
    press('s', { metaKey: true }, subject())
    await waitFor(() => expect(screen.getByText(/^已保存 /)).toBeTruthy())
    await waitFor(() => expect(tabDraft()?.dirty).toBe(false))
    expect(readRecoverySlot('reply:42')).toBeNull()
    expect(panel()).toBeTruthy()
  })

  test('「存草稿并关闭」按钮存完关闭', async () => {
    await openOverlay()
    fireEvent.click(screen.getByRole('button', { name: '存草稿并关闭' }))
    await waitFor(() => expect(panel()).toBeNull())
    expect(api.email.draft).toHaveBeenCalledTimes(1)
  })

  test('焦点在别处的输入框里：Esc、⌘↩、⌘S 都不归撰写', async () => {
    await openOverlay()
    const other = document.body.appendChild(document.createElement('textarea'))
    press('Escape', {}, other)
    press('Enter', { metaKey: true }, other)
    press('s', { metaKey: true }, other)
    const button = document.body.appendChild(document.createElement('button'))
    press('Enter', { metaKey: true }, button)
    expect(panel()).toBeTruthy()
    expect(api.email.send).not.toHaveBeenCalled()
    expect(api.email.draft).not.toHaveBeenCalled()
  })

  test('重要性菜单开着：Esc 只关菜单，再按一次才关回复', async () => {
    await openOverlay()
    const trigger = screen.getByRole('button', { name: /^重要性/ })
    act(() => trigger.focus())
    fireEvent.click(trigger)
    await screen.findByRole('menu', { name: '重要性' })
    press('Escape', {}, trigger)
    expect(panel()).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    press('Escape', {}, trigger)
    await waitFor(() => expect(panel()).toBeNull())
  })

  test('斜杠菜单、颜色弹层、资料库选择框开着：Esc 只关最上面那层', async () => {
    await openOverlay()
    const { editor } = prose() as unknown as { editor: Editor }
    act(() => void editor.chain().focus('end').insertContent(' /').run())
    await screen.findByText('大号章节标题')
    press('Escape', {}, prose())
    await waitFor(() => expect(screen.queryByText('大号章节标题')).toBeNull())
    expect(panel()).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '更多格式' }))
    const color = screen.getByRole('button', { name: '字体颜色' })
    fireEvent.click(color)
    await screen.findByRole('button', { name: '更多颜色' })
    press('Escape', {}, color)
    await waitFor(() => expect(screen.queryByRole('button', { name: '更多颜色' })).toBeNull())
    expect(panel()).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '从资料库选附件' }))
    await screen.findByRole('dialog')
    press('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(panel()).toBeTruthy()
    expect(api.email.draft).not.toHaveBeenCalled()
  })

  test('写新邮件的浮窗盖在回复上面：Esc 只关浮窗', async () => {
    await openOverlay()
    act(() => useComposeNewStore.getState().openCompose())
    mount(<ComposeNewModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    press('Escape')
    expect(useComposeNewStore.getState().open).toBe(false)
    expect(useComposeStore.getState().open).toBe(true)
  })
})

describe('次要操作的键位和 ⌘K', () => {
  test('⇧⌘C / ⌥⌘B 显示抄送、密送并把光标放进去；⇧⌘A 打开选附件', async () => {
    await openOverlay()
    expect(screen.queryByLabelText('抄送')).toBeNull()
    act(() => press('C', { metaKey: true, shiftKey: true }, prose()))
    expect(document.activeElement).toBe(screen.getByLabelText('抄送'))
    act(() => press('b', { metaKey: true, altKey: true }, prose()))
    expect(document.activeElement).toBe(screen.getByLabelText('密送'))
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const click = vi.spyOn(picker, 'click').mockImplementation(() => {})
    act(() => press('A', { metaKey: true, shiftKey: true }, prose()))
    expect(click).toHaveBeenCalledTimes(1)
  })

  test('抄送、密送、附件的悬停提示带键位；没有签名时「签名」仍可聚焦并说明去哪添加（compose-n07）', async () => {
    await openOverlay()
    const tipOf = (el: HTMLElement): string => {
      fireEvent.focus(el)
      const text = document.querySelector('[role="tooltip"]')?.textContent ?? ''
      fireEvent.blur(el)
      return text
    }
    expect(tipOf(screen.getByRole('button', { name: '抄送' }))).toMatch(/^显示抄送⇧⌘C$/)
    expect(tipOf(screen.getByRole('button', { name: '附件' }))).toMatch(/^附件⇧⌘A$/)
    const signature = screen.getByRole('button', { name: '签名' })
    expect(signature.getAttribute('aria-disabled')).toBe('true')
    expect((signature as HTMLButtonElement).disabled).toBe(false)
    expect(tipOf(signature)).toContain('设置 → 账户与同步')
    expect(tipOf(screen.getByRole('button', { name: '丢弃' }))).toContain('8 秒内可撤销')
  })

  test('⌘K 里有撰写自己的操作，排在最前；显示过的抄送不再列出', async () => {
    await openOverlay()
    const ids = (): string[] =>
      useCommandContext.getState().registrations[0]!.commands.map((c) => c.id)
    expect(useCommandContext.getState().registrations[0]!.title).toBe('正在写的邮件 · Re: 合同')
    expect(ids()).toEqual(
      expect.arrayContaining(['send', 'saveDraft', 'discard', 'attach', 'showCc', 'showBcc'])
    )
    act(() => press('C', { metaKey: true, shiftKey: true }, prose()))
    await waitFor(() => expect(ids()).not.toContain('showCc'))
  })
})

async function clickRedraft(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'AI 起草与改写' }))
  const item = await screen.findByRole('menuitem', { name: /重新起草回复/ })
  await act(async () => {
    fireEvent.click(item)
  })
}

describe('AI 重新起草', () => {
  test('换成新起草的回复，能撤销回原来的正文', async () => {
    await openOverlay()
    // 回复全部早先备好的内容是按旧建议生成的。
    qc.setQueryData(qk.compose.planMode(42, 'reply-all'), plan('reply-all'))
    api.llm.run.mockResolvedValue({})
    api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => ({
      ...plan(mode),
      reply_html: '<p>新的建议</p>'
    }))
    act(() => {
      ;(prose() as unknown as { editor: Editor }).editor.commands.setContent('<p>我自己写的</p>', {
        emitUpdate: true
      })
    })
    await clickRedraft()
    await waitFor(() => expect(prose().textContent).toBe('新的建议'))
    expect(api.llm.run).toHaveBeenCalledWith(42, { force: true })
    expect(qc.getQueryData(qk.compose.planMode(42, 'reply-all'))).toBeUndefined()
    expect(screen.getByText('以下是 AI 建议的回复，发送前请核对')).toBeTruthy()
    const toast = useToastStore.getState().items.find((i) => i.action?.kind === 'undo')!
    expect(toast.title).toBe('已换成 AI 新起草的回复')
    await act(async () => useToastStore.getState().runAction(toast.id))
    expect(prose().textContent).toBe('我自己写的')
  })

  test('没同步到 Notion：说明原因，正文不动', async () => {
    await openOverlay()
    api.llm.run.mockRejectedValue(Object.assign(new Error('nf'), { code: 'E_NOT_FOUND' }))
    await clickRedraft()
    const failed = useToastStore.getState().items.find((i) => i.title === 'AI 没能起草回复')
    expect(failed?.detail).toBe('这封邮件还没写入 Notion，写入后再试。')
    expect(prose().textContent).toBe('AI 写的建议')
  })

  test('转发没有这个入口', async () => {
    await openOverlay('forward')
    fireEvent.click(screen.getByRole('button', { name: 'AI 改写' }))
    await screen.findByRole('menuitem', { name: '润色' })
    expect(screen.queryByRole('menuitem', { name: /重新起草回复/ })).toBeNull()
  })
})

describe('AI 改写', () => {
  const editorOf = (): Editor => (prose() as unknown as { editor: Editor }).editor
  const runCommand = (id: string): void => {
    const command = useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands)
      .find((c) => c.id === id)!
    act(() => command.run())
  }

  test('没选中文字：改写整封正文，有提示条，撤销换回原文', async () => {
    await openOverlay()
    api.email.aiRewrite.mockResolvedValue({ text: '润色过的回复' })
    fireEvent.click(screen.getByRole('button', { name: 'AI 起草与改写' }))
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: '润色' }))
    })
    await waitFor(() => expect(prose().textContent).toBe('润色过的回复'))
    expect(api.email.aiRewrite).toHaveBeenCalledWith('AI 写的建议', 'polish')
    expect(screen.getByText('正文里有 AI 改写的内容，发送前请核对')).toBeTruthy()
    const toast = useToastStore.getState().items.find((i) => i.action?.kind === 'undo')!
    expect(toast.title).toBe('已用 AI 改写正文')
    await act(async () => useToastStore.getState().runAction(toast.id))
    expect(prose().textContent).toBe('AI 写的建议')
    expect(screen.queryByText('正文里有 AI 改写的内容，发送前请核对')).toBeNull()
  })

  test('选中了文字：⌘K 里只改选中的那一段', async () => {
    await openOverlay()
    act(() => {
      editorOf().commands.setContent('<p>第一句。第二句很长很长。</p>', { emitUpdate: true })
    })
    act(() => {
      editorOf().commands.setTextSelection({ from: 5, to: 13 })
    })
    api.email.aiRewrite.mockResolvedValue({ text: '第二句。' })
    runCommand('aiRewriteShorten')
    await waitFor(() => expect(prose().textContent).toBe('第一句。第二句。'))
    expect(api.email.aiRewrite).toHaveBeenCalledWith('第二句很长很长。', 'shorten')
    expect(hasToast('已用 AI 改写选中的文字')).toBe(true)
    act(() => {
      editorOf().commands.undo()
    })
    expect(prose().textContent).toBe('第一句。第二句很长很长。')
  })

  test('改写之后又接着写：撤销提示收起，不会把后来写的一起换掉', async () => {
    await openOverlay()
    api.email.aiRewrite.mockResolvedValue({ text: '润色过的回复' })
    runCommand('aiRewritePolish')
    await waitFor(() => expect(prose().textContent).toBe('润色过的回复'))
    expect(hasToast('已用 AI 改写正文')).toBe(true)
    act(() => {
      editorOf().commands.setContent('<p>润色过的回复，再补一句</p>', { emitUpdate: true })
    })
    expect(hasToast('已用 AI 改写正文')).toBe(false)
    expect(prose().textContent).toBe('润色过的回复，再补一句')
  })

  test('等结果期间又改了正文：不替换，说明原因', async () => {
    await openOverlay()
    let finish!: (v: unknown) => void
    api.email.aiRewrite.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    runCommand('aiRewriteFormal')
    act(() => {
      editorOf().commands.setContent('<p>我又改了</p>', { emitUpdate: true })
    })
    await act(async () => finish({ text: '正式的版本' }))
    expect(prose().textContent).toBe('我又改了')
    expect(hasToast('改写期间正文又改过，这次没有替换')).toBe(true)
  })

  test('没配模型：说明原因，正文不动', async () => {
    await openOverlay()
    api.email.aiRewrite.mockResolvedValue({ text: '', error: 'E_NO_LLM_KEY' })
    runCommand('aiRewriteTranslate')
    await waitFor(() => expect(hasToast('AI 没能改写')).toBe(true))
    const failed = useToastStore.getState().items.find((i) => i.title === 'AI 没能改写')
    expect(failed?.detail).toBe('还没有配置 AI 模型，到设置里配好后再试。')
    expect(prose().textContent).toBe('AI 写的建议')
  })
})

describe('AI 菜单的边界 (compose-n02/n03/n04/n09)', () => {
  const editorOf = (): Editor => (prose() as unknown as { editor: Editor }).editor
  const commandIds = (): string[] =>
    useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands)
      .map((c) => c.id)

  test('起草期间接着写了：不整段换掉，提示条可以替换正文或插到末尾', async () => {
    await openOverlay()
    let finish!: (v: unknown) => void
    api.llm.run.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => ({
      ...plan(mode),
      reply_html: '<p>新的建议</p>'
    }))
    await clickRedraft()
    act(() => {
      editorOf().commands.setContent('<p>等的时候我写的</p>', { emitUpdate: true })
    })
    await act(async () => finish({}))
    await screen.findByText('AI 新起草的回复好了。你在等待期间改过正文，所以没有替换。')
    expect(prose().textContent).toBe('等的时候我写的')
    fireEvent.click(screen.getByRole('button', { name: '插到末尾' }))
    expect(prose().textContent).toBe('等的时候我写的新的建议')
    expect(screen.queryByText('AI 新起草的回复好了。你在等待期间改过正文，所以没有替换。')).toBeNull()
  })

  test('起草期间改过正文后选「替换正文」：换上新回复，撤销能找回自己写的', async () => {
    await openOverlay()
    let finish!: (v: unknown) => void
    api.llm.run.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => ({
      ...plan(mode),
      reply_html: '<p>新的建议</p>'
    }))
    await clickRedraft()
    act(() => {
      editorOf().commands.setContent('<p>我写的</p>', { emitUpdate: true })
    })
    await act(async () => finish({}))
    fireEvent.click(await screen.findByRole('button', { name: '替换正文' }))
    expect(prose().textContent).toBe('新的建议')
    const toast = useToastStore.getState().items.find((i) => i.action?.kind === 'undo')!
    await act(async () => useToastStore.getState().runAction(toast.id))
    expect(prose().textContent).toBe('我写的')
  })

  test('整封改写不动签名，也不把签名送给模型', async () => {
    api.settings.get.mockResolvedValue({
      userEmail: 'me@omadanetworks.com',
      signature: 'Best\nAlice'
    })
    await openOverlay()
    act(() => {
      editorOf().commands.setContent('<p>我写的回复</p><p>Best<br>Alice</p>', { emitUpdate: true })
    })
    await waitFor(() => expect(commandIds()).toContain('aiRewritePolish'))
    api.email.aiRewrite.mockResolvedValue({ text: '润色过的回复' })
    const command = useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands)
      .find((c) => c.id === 'aiRewritePolish')!
    act(() => command.run())
    await waitFor(() => expect(prose().textContent).toBe('润色过的回复BestAlice'))
    expect(api.email.aiRewrite).toHaveBeenCalledWith('我写的回复', 'polish')
  })

  test('正文里有链接：整封改写置灰并说明，选中文字后照常可用', async () => {
    await openOverlay()
    act(() => {
      editorOf().commands.setContent('<p>看这里 <a href="https://x.test">链接</a></p>', {
        emitUpdate: true
      })
    })
    await waitFor(() => expect(commandIds()).not.toContain('aiRewritePolish'))
    fireEvent.click(screen.getByRole('button', { name: 'AI 起草与改写' }))
    const polish = await screen.findByRole('menuitem', { name: '润色' })
    expect(polish.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('正文里有链接、图片或表格，请先选中要改写的文字')).toBeTruthy()
    press('Escape', {}, polish)
    act(() => {
      editorOf().commands.setTextSelection({ from: 1, to: 4 })
    })
    await waitFor(() => expect(commandIds()).toContain('aiRewritePolish'))
  })

  test('远程 web 版：改写置灰并说明只能在桌面端用，⌘K 里也没有', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    try {
      await openOverlay('forward')
      const trigger = screen.getByRole('button', { name: 'AI 改写' })
      expect(trigger.getAttribute('aria-disabled')).toBe('true')
      expect(trigger.getAttribute('aria-description')).toBe('AI 改写只能在桌面端用。')
      fireEvent.click(trigger)
      expect(screen.queryByRole('menu')).toBeNull()
      expect(commandIds()).not.toContain('aiRewritePolish')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  test('头部放不下时签名、附件收进「更多」，回复方式和发送、存草稿、丢弃仍在', async () => {
    let width = 600
    const proto = HTMLElement.prototype
    const owns = (el: HTMLElement): boolean => el.tagName === 'HEADER'
    const clientWidth = Object.getOwnPropertyDescriptor(proto, 'clientWidth')
    const scrollWidth = Object.getOwnPropertyDescriptor(proto, 'scrollWidth')
    Object.defineProperty(proto, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return owns(this) ? width : 0
      }
    })
    Object.defineProperty(proto, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (!owns(this)) return 0
        const crowded = [...this.querySelectorAll('button')].some((b) => b.textContent === '签名')
        return crowded ? 900 : 560
      }
    })
    try {
      await openOverlay()
      await waitFor(() => expect(screen.queryByRole('button', { name: '更多' })).not.toBeNull())
      expect(screen.queryByRole('button', { name: /^签名/ })).toBeNull()
      for (const name of [/^发送/, /^存草稿并关闭/, /^丢弃/, /^回复方式/]) {
        expect(screen.getByRole('button', { name })).toBeTruthy()
      }
      fireEvent.click(screen.getByRole('button', { name: '更多' }))
      expect(await screen.findByRole('menuitem', { name: /^附件/ })).toBeTruthy()
      press('Escape', {}, screen.getByRole('menuitem', { name: /^附件/ }))
      // 宽度够了（任何一次重绘时量到）就展开回来。
      width = 1200
      fireEvent.change(subject(), { target: { value: 'Re: 合同 2' } })
      await waitFor(() => expect(screen.queryByRole('button', { name: '更多' })).toBeNull())
      expect(screen.getByRole('button', { name: /^签名/ })).toBeTruthy()
    } finally {
      if (clientWidth) Object.defineProperty(proto, 'clientWidth', clientWidth)
      else delete (proto as unknown as Record<string, unknown>).clientWidth
      if (scrollWidth) Object.defineProperty(proto, 'scrollWidth', scrollWidth)
      else delete (proto as unknown as Record<string, unknown>).scrollWidth
    }
  })
})

describe('存草稿的同时又改了内容，再按 Esc', () => {
  async function saveThenTypeThenEsc(): Promise<{
    onClose: ReturnType<typeof vi.fn>
    finish: (v: unknown) => Promise<void>
  }> {
    const ATT = { ...ORIGINAL, derived_from: null }
    api.email.get.mockResolvedValue({
      internal_id: 99,
      subject: '草稿',
      to_addr: A,
      mailbox: '草稿箱',
      attachments: [ATT]
    })
    useTabWorkspace.getState().openTab('email', 99, '草稿')
    let resolve!: (v: unknown) => void
    api.email.draft.mockImplementationOnce(() => new Promise((r) => (resolve = r)))
    const onClose = vi.fn()
    mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={onClose} />)
    await waitFor(() => expect(subject().value).toBe('草稿'))
    press('s', { metaKey: true })
    await waitFor(() => expect(api.email.draft).toHaveBeenCalledTimes(1))
    fireEvent.change(subject(), { target: { value: '存的时候又改了' } })
    press('Escape')
    return { onClose, finish: (v) => act(async () => resolve(v)) }
  }
  const FIRST = { mirror_internal_id: 501, mirror_attachment_ids: { '合同.pdf': 70 } }

  test('一次 Esc 就关掉，最后的改动也存进草稿', async () => {
    api.email.draft.mockResolvedValue({ mirror_internal_id: 502, mirror_attachment_ids: {} })
    const { onClose, finish } = await saveThenTypeThenEsc()
    await finish(FIRST)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.email.draft).toHaveBeenCalledTimes(2)
    expect(api.email.draft.mock.calls[1][0]).toMatchObject({
      sourceDraftId: 501,
      subject: '存的时候又改了',
      attachments: [{ attachment_id: 70 }]
    })
    expect(useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual(['email:502'])
  })

  test('第二次没存成：照样关掉，提示能重新打开，标签指向第一次存成的草稿', async () => {
    api.email.draft.mockRejectedValue(new Error('boom'))
    const { onClose, finish } = await saveThenTypeThenEsc()
    await finish(FIRST)
    await waitFor(() => expect(hasToast('草稿没能保存，内容已保留')).toBe(true))
    expect(onClose).toHaveBeenCalledTimes(1)
    const failed = useToastStore.getState().items.find((i) => i.title === '草稿没能保存，内容已保留')
    expect(failed?.action?.label).toBe('重新打开')
    expect(useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual(['email:501'])
  })
})

describe('离开之后才发送成功', () => {
  test('回来不会看到一张空的回复；已经打开的另一封不受影响', async () => {
    let resolve!: (v: unknown) => void
    api.email.send.mockImplementation(() => new Promise((r) => (resolve = r)))
    const first = await openOverlay()
    press('Enter', { metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    first.unmount()
    expect(useComposeStore.getState().open).toBe(true)
    await act(async () => resolve({ schedule_id: 's-1', status: 'pending' }))
    expect(useComposeStore.getState().open).toBe(false)

    const second = await openOverlay()
    press('Enter', { metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(2))
    second.unmount()
    act(() => useComposeStore.getState().openCompose(43, 'reply'))
    await act(async () => resolve({ schedule_id: 's-2', status: 'pending' }))
    expect(useComposeStore.getState()).toMatchObject({ open: true, internalId: 43 })
  })

  test('离开之后才存成草稿：同样不留空的回复', async () => {
    let resolve!: (v: unknown) => void
    api.email.draft.mockImplementation(() => new Promise((r) => (resolve = r)))
    const view = await openOverlay()
    fireEvent.change(subject(), { target: { value: '改了' } })
    press('s', { metaKey: true })
    await waitFor(() => expect(api.email.draft).toHaveBeenCalledTimes(1))
    view.unmount()
    await act(async () => resolve({ mirror_internal_id: 501 }))
    expect(useComposeStore.getState().open).toBe(false)
  })
})

test('交接的内容还没放回表单就丢弃：下次打开不会再冒出来', async () => {
  api.email.draftPlan.mockImplementation(() => new Promise(() => {}))
  const place = { mode: 'reply' as const, internalId: 42 }
  const draft: ComposeTabDraft = {
    kind: 'compose',
    mode: 'reply',
    to: [A],
    cc: [],
    bcc: [],
    subject: '交接的主题',
    importance: 'normal',
    ccVisible: false,
    bccVisible: false,
    bodyHtml: '<p>x</p>',
    lineHeightChoice: '',
    attachments: [],
    fwdHydrated: true,
    dirty: true
  }
  stashComposeHandoff(place, { draft })
  act(() => useComposeStore.getState().openCompose(42, 'reply'))
  mount(<ComposePanel />)
  fireEvent.click(await screen.findByRole('button', { name: '丢弃' }))
  await waitFor(() => expect(panel()).toBeNull())
  expect(peekComposeHandoff(place)).toBeNull()
})

describe('打开后的焦点', () => {
  test('回复 → 正文；转发 → 收件人', async () => {
    const view = await openOverlay('reply')
    await waitFor(() => expect(document.activeElement).toBe(prose()))
    view.unmount()
    await openOverlay('forward')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('收件人')))
  })

  test('点开的草稿 → 正文；J/K 翻到的草稿不抢焦点', async () => {
    const openDraft = async (walked: boolean): Promise<ReturnType<typeof render>> => {
      useActiveEmail.setState({ activeInternalId: 99, walked })
      const view = mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} />)
      await waitFor(() => expect(subject().value).toBe('草稿'))
      await act(() => new Promise<void>((r) => setTimeout(r, 60)))
      return view
    }
    const view = await openDraft(true)
    expect(panel()?.contains(document.activeElement)).toBe(false)
    view.unmount()
    await openDraft(false)
    expect(document.activeElement).toBe(prose())
  })

  test('J/K 翻到一封有未保存改动的草稿：还没碰过时可以接着翻，⌘↩ 不会发出', async () => {
    useTabWorkspace.getState().openTab('email', 99, '草稿')
    const open = (): ReturnType<typeof render> =>
      mount(
        <ComposePanelInner
          internalId={99}
          mode="draft-edit"
          onClose={() => {}}
          initialTabDraft={readComposeTabDraft(
            useTabWorkspace.getState().tabs.find((tab) => tab.id === 'email:99')?.draft
          )}
        />
      )
    const first = open()
    await waitFor(() => expect(subject().value).toBe('草稿'))
    fireEvent.change(subject(), { target: { value: '改了' } })
    first.unmount()

    useActiveEmail.setState({ activeInternalId: 99, walked: true })
    open()
    await waitFor(() => expect(subject().value).toBe('改了'))
    expect(isComposerActive()).toBe(true)
    expect(isComposerActive({ walking: true })).toBe(false)
    press('Enter', { metaKey: true })
    expect(api.email.send).not.toHaveBeenCalled()

    act(() => subject().focus())
    act(() => subject().blur())
    expect(isComposerActive({ walking: true })).toBe(true)
    press('Enter', { metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
  })

  test('⌘S 存草稿、标签换到新的一行后，焦点还在原来的输入框', async () => {
    useActiveEmail.setState({ activeInternalId: 99 })
    useTabWorkspace.getState().openTab('email', 99, '草稿')
    const view = mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} />)
    await waitFor(() => expect(document.activeElement).toBe(prose()))
    act(() => subject().focus())
    fireEvent.change(subject(), { target: { value: '改了' } })
    press('s', { metaKey: true }, subject())
    await waitFor(() =>
      expect(useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual(['email:501'])
    )
    view.unmount()
    mount(<ComposePanelInner internalId={501} mode="draft-edit" onClose={() => {}} />)
    await waitFor(() => expect(document.activeElement).toBe(subject()))
    expect(subject().value).toBe('改了')
  })

  test('内容到达之前用户已经在别处打字：不抢', async () => {
    const other = document.body.appendChild(document.createElement('textarea'))
    other.focus()
    await openOverlay('reply')
    await act(() => new Promise<void>((r) => setTimeout(r, 60)))
    expect(document.activeElement).toBe(other)
  })
})

describe('回复方式', () => {
  test('回复时原文默认展开，转发时收着 (compose-n06)', async () => {
    api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => ({
      ...plan(mode),
      quote_html: '<blockquote>原文</blockquote>'
    }))
    const view = await openOverlay('reply')
    expect(await screen.findByRole('button', { name: '引用原文', expanded: true })).toBeTruthy()
    view.unmount()
    act(() => useComposeStore.getState().closeCompose())
    await openOverlay('forward')
    expect(screen.getByRole('button', { name: '转发内容', expanded: false })).toBeTruthy()
  })

  test('从菜单换方式：光标回到正文里原来的位置 (compose-n08)', async () => {
    await openOverlay('reply')
    fireEvent.change(subject(), { target: { value: '自己的主题' } })
    const { editor } = prose() as unknown as { editor: Editor }
    act(() => {
      editor.commands.focus()
      editor.commands.setTextSelection(3)
    })
    await pickMode('回复全部')
    await waitFor(() => expect(recipients('抄送')).toEqual([B, C]))
    await waitFor(() => expect(document.activeElement).toBe(prose()))
    const next = (prose() as unknown as { editor: Editor }).editor
    expect(next.state.selection.from).toBe(3)
  })

  test('显示现在是哪一种', async () => {
    await openOverlay('reply-all')
    expect(screen.getByRole('button', { name: '回复方式: 回复全部' })).toBeTruthy()
  })

  test('回复全部换成回复：自动加的人去掉，自己加的人、正文和主题留下', async () => {
    await openOverlay('reply-all')
    expect(recipients('抄送')).toEqual([B, C])
    addTo('抄送', ADDED)
    fireEvent.change(subject(), { target: { value: '自己的主题' } })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '清空建议' }))
    })
    await pickMode('回复')
    await waitFor(() => expect(useComposeStore.getState().mode).toBe('reply'))
    await waitFor(() => expect(recipients('收件人')).toEqual([A]))
    expect(recipients('抄送')).toEqual([ADDED])
    expect(subject().value).toBe('自己的主题')
    // 建议已经清空过，换方式不能又填回来。
    expect(prose().textContent).toBe('')
    expect(screen.queryByText(/AI 建议的回复|建议的回复已准备好/)).toBeNull()
  })

  test('回复换成回复全部：补上新方式的抄送，已经在别的栏里的不重复', async () => {
    await openOverlay('reply')
    addTo('收件人', B)
    await pickMode('回复全部')
    await waitFor(() => expect(recipients('抄送')).toEqual([C]))
    expect(recipients('收件人')).toEqual([B, A])
    expect(subject().value).toBe('Re: 合同')
  })

  test('自己加的抄送恰好也在回复全部里：换过去再换回来，这个人还在', async () => {
    await openOverlay('reply')
    fireEvent.click(screen.getByRole('button', { name: '抄送' }))
    addTo('抄送', B)
    act(() => void switchLiveComposer(42, 'reply-all'))
    await waitFor(() => expect(recipients('抄送')).toEqual([B, C]))
    act(() => void switchLiveComposer(42, 'reply'))
    await waitFor(() => expect(recipients('收件人')).toEqual([A]))
    expect(recipients('抄送')).toEqual([B])
  })

  test('回复里自己选了原邮件的附件：换成回复全部不会丢', async () => {
    qc.setQueryData(qk.email.detail(42), { internal_id: 42, attachments: [ORIGINAL] })
    stashComposeHandoff(
      { mode: 'reply', internalId: 42 },
      {
        draft: {
          kind: 'compose',
          mode: 'reply',
          to: [A],
          cc: [],
          bcc: [],
          subject: 'Re: 合同',
          importance: 'normal',
          ccVisible: false,
          bccVisible: false,
          bodyHtml: '<p>x</p>',
          lineHeightChoice: '',
          attachments: [{ filename: '合同.pdf', size: 10, attachmentId: 7 }],
          fwdHydrated: true,
          dirty: true
        }
      }
    )
    await openOverlay('reply')
    await screen.findByText('合同.pdf')
    act(() => void switchLiveComposer(42, 'reply-all'))
    await waitFor(() => expect(recipients('抄送')).toEqual([B, C]))
    expect(screen.getByText('合同.pdf')).toBeTruthy()
  })

  test('换成转发带上原附件，再换回回复时去掉', async () => {
    await openOverlay('reply')
    addTo('收件人', ADDED)
    act(() => void switchLiveComposer(42, 'forward'))
    await waitFor(() => expect(subject().value).toBe('Fwd: 合同'))
    expect(recipients('收件人')).toEqual([ADDED])
    await waitFor(() => expect(screen.getAllByText('合同.pdf')).toHaveLength(1))
    act(() => void switchLiveComposer(42, 'reply'))
    await waitFor(() => expect(subject().value).toBe('Re: 合同'))
    expect(recipients('收件人')).toEqual([ADDED, A])
    expect(screen.queryByText('合同.pdf')).toBeNull()
  })

  test('没改过：直接换，不算有改动', async () => {
    await openOverlay('reply')
    act(() => void switchLiveComposer(42, 'reply-all'))
    await waitFor(() => expect(recipients('抄送')).toEqual([B, C]))
    press('Escape')
    await waitFor(() => expect(panel()).toBeNull())
    expect(api.email.draft).not.toHaveBeenCalled()
  })

  test('附件还在上传：不换，说明原因', async () => {
    api.email.uploadComposeAttachment.mockImplementation(() => new Promise(() => {}))
    await openOverlay('reply')
    const input = document.querySelector('input[type="file"][multiple]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt')] } })
    act(() => void switchLiveComposer(42, 'forward'))
    expect(hasToast('附件还在上传，传完再切换')).toBe(true)
    expect(useComposeStore.getState().mode).toBe('reply')
  })
})

test('面板重新渲染不会重设编辑器', async () => {
  await openOverlay()
  const { editor } = prose() as unknown as { editor: Editor }
  const setOptions = vi.spyOn(editor, 'setOptions')
  fireEvent.change(subject(), { target: { value: '改一次' } })
  fireEvent.change(subject(), { target: { value: '改两次' } })
  expect(setOptions).not.toHaveBeenCalled()
})

describe('自动填入的 AI 建议', () => {
  const NOTICE = '以下是 AI 建议的回复，发送前请核对'
  test('有说明；清空后正文为空并算作改动', async () => {
    await openOverlay('reply')
    expect(screen.getByText(NOTICE)).toBeTruthy()
    expect(prose().textContent).toBe('AI 写的建议')
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '清空建议' }))
    })
    expect(prose().textContent).toBe('')
    expect(screen.queryByText(NOTICE)).toBeNull()
  })

  test('没有建议时不显示', async () => {
    await openOverlay('forward')
    expect(screen.queryByText(NOTICE)).toBeNull()
  })
})

test('重要性菜单选完，焦点回到按钮', async () => {
  await openOverlay()
  const trigger = screen.getByRole('button', { name: '重要性: 普通' })
  act(() => trigger.focus())
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('menuitemradio', { name: '高' }))
  expect(screen.getByRole('button', { name: '重要性: 高' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '重要性: 高' }))
})
