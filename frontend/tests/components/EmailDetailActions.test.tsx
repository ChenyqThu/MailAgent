// @vitest-environment happy-dom
//
// 详情工具栏的写操作：归档能移回原文件夹，邮件源做不到归档时说明原因；旗标与 S 键同样
// 三态；自动标已读只在打开时判断一次。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, envGet } = vi.hoisted(() => ({
  envGet: vi.fn(),
  api: {
    email: {
      get: vi.fn(),
      aiFields: vi.fn(),
      listByThread: vi.fn(async () => []),
      listPinnedIds: vi.fn(async () => []),
      draftPlan: vi.fn(async () => ({})),
      flag: vi.fn(),
      archive: vi.fn(),
      move: vi.fn()
    },
    folder: { getWhitelist: vi.fn() },
    attachment: { list: vi.fn(async () => []), localPath: vi.fn() },
    ai: { getCached: vi.fn(async () => null), abortTranslate: vi.fn(), translateBatch: vi.fn() },
    calendar: { emailLink: vi.fn(async () => null) },
    settings: { get: vi.fn(async () => ({ userEmail: 'me@x.com' })) },
    llm: { run: vi.fn() }
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@shared/api/factory', () => ({ makeMailApi: () => ({ ...api, env: { get: envGet } }) }))

import i18n from '@shared/i18n'
import { EmailDetail } from '@shared/components/email/EmailDetail'
import { EMAIL_MOVE_HIDE_SCOPE } from '@shared/hooks/useArchiveEmail'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { isDeferredHidden, setDeferredHidden } from '@shared/lib/deferredCommit'
import { EMAIL_DRAFT_HIDE_SCOPE } from '@shared/components/email/compose/draftActions'
import {
  __resetComposeRecovery,
  forgetSavedReplyRow,
  rememberSavedReply
} from '@shared/state/compose-recovery'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { useComposeStore } from '@shared/state/compose'
import { useComposeNewStore } from '@shared/state/compose-new'
import { useCommandContext } from '@shared/state/command-context'
import { closeNewEvent, useNewEventStore } from '../../src/shared/state/new-event'
import { useEnvStore } from '@shared/state/env'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

/** 假服务端：flag 写到这里，重拉读到的是写后的值。 */
let server: Record<string, unknown>
const env = (backend?: string): unknown => ({
  path: '',
  exists: true,
  values: backend === undefined ? {} : { MAILAGENT_BACKEND: backend },
  managedKeys: [],
  secretKeys: []
})

async function open(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
): Promise<void> {
  render(
    <QueryClientProvider client={client}>
      <EmailDetail internalId={2} />
    </QueryClientProvider>
  )
  await waitFor(() => screen.getByRole('button', { name: '标记完成' }))
}
async function click(name: string | RegExp): Promise<void> {
  const button = await screen.findByRole('button', { name })
  await act(async () => {
    fireEvent.click(button)
  })
}
const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
/** 过了自动标已读的停留时间。 */
const dwell = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 1100)))
const active = (): number | null => useActiveEmail.getState().activeInternalId

beforeEach(() => {
  __resetToastStore()
  vi.clearAllMocks()
  server = {
    internal_id: 2,
    message_id: '<2@x>',
    thread_id: null,
    subject: 's',
    sender: 'a@x.com',
    sender_name: 'A',
    to_addr: 'me@x.com',
    date_received: '2026-05-15T09:00:00+08:00',
    mailbox: '收件箱',
    is_read: true,
    is_flagged: false,
    is_important: false,
    sync_status: 'synced',
    notion_url: null,
    attachments: []
  }
  api.email.get.mockImplementation(async () => ({ ...server }))
  api.email.aiFields.mockImplementation(async () => ({
    internal_id: 2,
    processing_status: server.processing_status ?? null,
    is_read: server.is_read,
    is_flagged: server.is_flagged
  }))
  api.email.flag.mockImplementation(async (id: number, opts: Record<string, unknown>) => {
    if ('isRead' in opts) server.is_read = opts.isRead
    if ('isFlagged' in opts) server.is_flagged = opts.isFlagged
    if ('processingStatus' in opts) server.processing_status = opts.processingStatus
    return { updated_ids: [id] }
  })
  api.email.archive.mockResolvedValue({ from_mailbox: '收件箱', to_mailbox: '存档' })
  api.email.move.mockResolvedValue({ success: true })
  api.folder.getWhitelist.mockResolvedValue({ folders: ['Jira', '&UXZO1g-'] })
  envGet.mockResolvedValue(env('davmail'))
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: {} })
  }) as unknown as typeof fetch
  useEnvStore.setState({ state: { status: 'idle' } })
  useActiveEmail.setState({
    activeInternalId: 2,
    orderedIds: [3, 2, 1],
    visibleIds: [3, 2, 1],
    collapsedThreads: new Map(),
    navTargetId: null,
    activeSource: 'user'
  })
  useComposeStore.getState().closeCompose()
})
afterEach(cleanup)

describe('归档', () => {
  test('换到下一封并能撤销：移回收件箱，选中项换回来', async () => {
    await open()
    await click('归档')
    expect(active()).toBe(1)
    const [toast] = toasts()
    expect([toast.title, toast.action?.kind]).toEqual(['已归档', 'undo'])
    await act(async () => useToastStore.getState().runAction(toast.id))
    expect(api.email.move).toHaveBeenCalledWith(2, 'INBOX')
    expect(active()).toBe(2)
  })

  test('从自定义文件夹归档：移回那个文件夹的 IMAP 名', async () => {
    api.email.archive.mockResolvedValue({ from_mailbox: '其他' })
    api.folder.getWhitelist.mockResolvedValue({ folders: ['Jira', '&UXZO1g-'] })
    await open()
    await click('归档')
    await waitFor(() => expect(toasts()).toHaveLength(1))
    await act(async () => useToastStore.getState().runAction(toasts()[0].id))
    expect(api.email.move).toHaveBeenCalledWith(2, '&UXZO1g-')
  })

  test('对不上原文件夹：只报结果，不给「撤销」', async () => {
    api.email.archive.mockResolvedValue({ from_mailbox: '发件箱' })
    await open()
    await click('归档')
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()[0].action).toBeUndefined()
  })

  test('不等服务器：点下就换到下一封、这封从列表里拿掉，按钮不转圈', async () => {
    let finish!: (v: unknown) => void
    api.email.archive.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    await open()
    await click('归档')
    expect(active()).toBe(1)
    expect(isDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, 2)).toBe(true)
    expect(screen.getByRole('button', { name: '归档' }).getAttribute('aria-busy')).not.toBe('true')
    await act(async () => finish({ from_mailbox: '收件箱' }))
    await waitFor(() => expect(toasts()[0]?.title).toBe('已归档'))
    expect(isDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, 2)).toBe(false)
  })

  test('服务器回来前已经换到别的邮件：失败时放回列表，但不抢选中项', async () => {
    let fail!: (e: unknown) => void
    api.email.archive.mockImplementation(() => new Promise((_r, reject) => (fail = reject)))
    await open()
    await click('归档')
    act(() => useActiveEmail.getState().setActive(3, { mode: 'replace' }))
    await act(async () => fail(new Error('x')))
    expect(active()).toBe(3)
    expect(isDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, 2)).toBe(false)
  })

  test('⇧E 归档正在看的这封', async () => {
    await open()
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'E', shiftKey: true })
    })
    expect(api.email.archive).toHaveBeenCalledWith(2)
    expect(active()).toBe(1)
  })

  test('⇧E 在折叠的线程上：整条线程一起移走，跳过线程成员换到下一行；撤销一起移回', async () => {
    // 2 是折叠线程的母行，4 是线程里的旧邮件，没有自己的一行。
    useActiveEmail.setState({
      orderedIds: [3, 2, 4, 1],
      visibleIds: [3, 2, 1],
      collapsedThreads: new Map([
        [2, [2, 4]],
        [4, [2, 4]]
      ])
    })
    await open()
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'E', shiftKey: true })
    })
    expect(api.email.archive.mock.calls.map(([id]) => id).sort()).toEqual([2, 4])
    expect(active()).toBe(1)
    await waitFor(() => expect(toasts()[0]?.action?.kind).toBe('undo'))
    await act(async () => useToastStore.getState().runAction(toasts()[0].id))
    expect(api.email.move).toHaveBeenCalledWith(2, 'INBOX')
    expect(api.email.move).toHaveBeenCalledWith(4, 'INBOX')
    expect(active()).toBe(2)
  })

  test('失败：提示里没有错误码和环境变量名', async () => {
    api.email.archive.mockRejectedValue(
      Object.assign(new Error('需要 MAILAGENT_BACKEND=davmail'), { code: 'E_INVALID_ARG' })
    )
    await open()
    await click('归档')
    await waitFor(() => expect(toasts()[0]?.title).toBe('归档失败'))
    expect(toasts()[0].detail).not.toMatch(/E_INVALID_ARG|MAILAGENT_BACKEND/)
    // 放回原位：选中项换回来，行也回到列表里。
    expect(active()).toBe(2)
    expect(isDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, 2)).toBe(false)
  })

  test('邮件源是 Mail.app（含没配置）：按钮说明原因，点了不发请求，⌘K 里也没有', async () => {
    envGet.mockResolvedValue(env())
    await open()
    const name = /^归档 · 邮件源为 Mail\.app/
    await waitFor(() => screen.getByRole('button', { name }))
    await click(name)
    expect(api.email.archive).not.toHaveBeenCalled()
    const labels = useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands.map((c) => c.label))
    expect(labels).not.toContain('归档')
  })
})

describe('上一封 / 下一封', () => {
  test('正在看的邮件在折叠的日期组里：分别到这一组前后最近的行', async () => {
    // 3、2 在折叠的日期组里，没有自己一行。
    useActiveEmail.setState({ orderedIds: [4, 3, 2, 1], visibleIds: [4, 1] })
    await open()
    await click(/^上一封/)
    expect(active()).toBe(4)
  })

  test('正在看折叠线程里的旧邮件：从代表它的母行往上下走', async () => {
    // 5 是折叠线程的母行，2 是线程里的旧邮件。
    useActiveEmail.setState({
      orderedIds: [4, 5, 2, 1],
      visibleIds: [4, 5, 1],
      collapsedThreads: new Map([
        [5, [5, 2]],
        [2, [5, 2]]
      ])
    })
    await open()
    await click(/^上一封/)
    expect(active()).toBe(4)
  })
})

describe('useMailBackendKind', () => {
  test('读到之前和读取失败时未知；空值按默认的 Mail.app', async () => {
    envGet.mockRejectedValueOnce(new Error('web'))
    const { result } = renderHook(() => useMailBackendKind())
    expect(result.current).toBeNull()
    await waitFor(() => expect(useEnvStore.getState().state.status).toBe('error'))
    expect(result.current).toBeNull()

    envGet.mockResolvedValueOnce(env(''))
    await act(() => useEnvStore.getState().refresh())
    expect(result.current).toBe('applescript')
    envGet.mockResolvedValueOnce(env(' Outlook_COM '))
    await act(() => useEnvStore.getState().refresh())
    expect(result.current).toBe('outlook_com')
  })
})

describe('旗标与已读', () => {
  test('旗标按钮三态，与 S 键相同；成功不弹提示', async () => {
    await open()
    await click('标旗')
    await click('已标旗 · 标记完成')
    await click('已完成 · 取消完成')
    expect(api.email.flag.mock.calls.map(([, opts]) => opts)).toEqual([
      { isFlagged: true },
      { isFlagged: false, processingStatus: '已完成' },
      { isFlagged: false, processingStatus: '已同步' }
    ])
    expect(toasts()).toEqual([])
  })

  test('折叠的线程：旗标按整条线程显示，点了整条办完、其余成员一并摘旗', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(qk.emails.list('inbox', null, '收件箱', 100, 'date', 'desc'), [
      { internal_id: 2, is_read: true, is_flagged: false, processing_status: null },
      { internal_id: 4, is_read: true, is_flagged: true, processing_status: null }
    ])
    useActiveEmail.setState({
      collapsedThreads: new Map([
        [2, [2, 4]],
        [4, [2, 4]]
      ])
    })
    await open(client)
    await click('已标旗 · 标记完成')
    expect(api.email.flag).toHaveBeenCalledWith(2, {
      isFlagged: false,
      processingStatus: '已完成',
      cascadeThread: true
    })
    await waitFor(() => expect(toasts()[0]?.action?.kind).toBe('undo'))
  })

  test('AI 字段读取失败：原位说明并能重试；旗标按列表里的真实状态显示，点了取消完成', async () => {
    server.processing_status = '已完成'
    api.email.aiFields.mockRejectedValueOnce(new Error('boom'))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(qk.emails.list('inbox', null, '收件箱', 100, 'date', 'desc'), [
      { internal_id: 2, is_read: true, is_flagged: false, processing_status: '已完成' }
    ])
    await open(client)
    await screen.findByText('AI 分析没能读取')
    await click('已完成 · 取消完成')
    expect(api.email.flag).toHaveBeenCalledWith(2, {
      isFlagged: false,
      processingStatus: '已同步'
    })
    const strip = screen.getByText('AI 分析没能读取').parentElement!
    await act(async () => {
      fireEvent.click(within(strip).getByRole('button', { name: '重试' }))
    })
    await waitFor(() => expect(screen.queryByText('AI 分析没能读取')).toBeNull())
  })

  test('哪里都读不到是否已完成：旗标按钮不可用并说明原因', async () => {
    api.email.aiFields.mockRejectedValue(new Error('boom'))
    await open()
    await screen.findByText('AI 分析没能读取')
    const flag = screen.getByRole('button', { name: /标旗 · / })
    expect(flag.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      fireEvent.click(flag)
    })
    expect(api.email.flag).not.toHaveBeenCalled()
  })

  test('「标记完成」换到下一封，提示「已标记完成」', async () => {
    await open()
    await click('标记完成')
    expect(active()).toBe(1)
    expect(toasts()[0].title).toBe('已标记完成')
  })

  test('打开未读邮件自动标已读；手动标回未读后不会又被改成已读', async () => {
    server.is_read = false
    await open()
    await dwell()
    expect(server.is_read).toBe(true)
    await click('标为未读')
    await dwell()
    expect(server.is_read).toBe(false)
    expect(api.email.flag).toHaveBeenCalledTimes(2)
  })

  test('没停留够就走开：不标已读', async () => {
    server.is_read = false
    await open()
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    cleanup()
    await dwell()
    expect(api.email.flag).not.toHaveBeenCalled()
  })

  test('列表替用户补选的未读邮件：不动它就一直未读，在详情里滚动后才开始计时', async () => {
    server.is_read = false
    useActiveEmail.setState({ activeSource: 'auto' })
    await open()
    await dwell()
    expect(api.email.flag).not.toHaveBeenCalled()
    fireEvent.wheel(document.querySelector('.email-detail-scroll') as HTMLElement)
    await dwell()
    expect(api.email.flag.mock.calls).toEqual([[2, { isRead: true }]])
  })

  test('打开已读邮件再标为未读：保持未读', async () => {
    await open()
    await click('标为未读')
    await dwell()
    expect(api.email.flag.mock.calls).toEqual([[2, { isRead: false }]])
  })
})

describe('回复快捷键', () => {
  const press = (key: string, init: KeyboardEventInit = {}): boolean =>
    fireEvent.keyDown(document.body, { key, ...init })
  const composing = (): unknown => {
    const { open: isOpen, mode } = useComposeStore.getState()
    return isOpen ? mode : null
  }

  test.each([
    ['r', {}, 'reply'],
    ['R', { shiftKey: true }, 'reply-all'],
    ['f', {}, 'forward']
  ] as const)('%s %o → %s，这个字母不会打进编辑器', async (key, init, mode) => {
    await open()
    let notPrevented = true
    act(() => {
      notPrevented = press(key, init)
    })
    expect(composing()).toBe(mode)
    expect(notPrevented).toBe(false)
  })

  test('写新邮件的浮窗开着：不打开回复', async () => {
    await open()
    act(() => useComposeNewStore.getState().openCompose())
    act(() => void press('r'))
    expect(composing()).toBeNull()
    act(() => useComposeNewStore.getState().close())
  })

  test('回复盖着时后面的工具栏不能聚焦；关掉后焦点回到打开它的按钮', async () => {
    await open()
    const reply = screen.getByRole('button', { name: '回复' })
    act(() => reply.focus())
    fireEvent.click(reply)
    await waitFor(() => expect(reply.closest('[inert]')).toBeTruthy())
    // 浏览器里控件变成 inert 就会失焦。
    act(() => (document.activeElement as HTMLElement).blur())
    act(() => useComposeStore.getState().closeCompose())
    await waitFor(() => expect(document.activeElement).toBe(reply))
    expect(reply.closest('[inert]')).toBeNull()
  })

  test('写信面板已经开着：不换模式', async () => {
    await open()
    act(() => void press('r'))
    act(() => void press('f'))
    expect(composing()).toBe('reply')
  })
})

describe('存过的回复草稿', () => {
  const draft = { bodyHtml: null } as unknown as Parameters<typeof rememberSavedReply>[2]
  beforeEach(() => __resetComposeRecovery())

  test('回复按钮上有标记；草稿等着删除时不显示，发出或删掉后去掉', async () => {
    await open()
    expect(screen.getByRole('button', { name: '回复' })).toBeTruthy()
    act(() => rememberSavedReply({ mode: 'reply', internalId: 2 }, 99, draft))
    expect(screen.getByRole('button', { name: '回复 · 有一封没发的草稿，接着写' })).toBeTruthy()
    act(() => setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [99], true))
    expect(screen.getByRole('button', { name: '回复' })).toBeTruthy()
    act(() => setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [99], false))
    expect(screen.getByRole('button', { name: /有一封没发的草稿/ })).toBeTruthy()
    act(() => forgetSavedReplyRow(99))
    expect(screen.getByRole('button', { name: '回复' })).toBeTruthy()
  })

  test('转发存过草稿：菜单里这一项标出「有草稿」，回复按钮不标', async () => {
    rememberSavedReply({ mode: 'forward', internalId: 2 }, 98, draft)
    await open()
    expect(screen.getByRole('button', { name: '回复' })).toBeTruthy()
    await click('选择回复方式')
    expect(screen.getByRole('menuitem', { name: /转发.*有草稿/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /^回复全部/ }).textContent).not.toContain('有草稿')
  })
})

describe('⌥T', () => {
  const press = (): void =>
    void fireEvent.keyDown(document.body, { key: 't', code: 'KeyT', altKey: true })

  test('没有译文：开始翻译；翻译中再按不重复发起', async () => {
    api.ai.translateBatch.mockReturnValue(new Promise(() => {}))
    await open()
    await act(async () => press())
    await waitFor(() => expect(api.ai.translateBatch).toHaveBeenCalledTimes(1))
    await act(async () => press())
    expect(api.ai.translateBatch).toHaveBeenCalledTimes(1)
  })

  test('草稿：不发起翻译（译文没有地方显示）', async () => {
    api.email.get.mockResolvedValue({ ...server, mailbox: '草稿箱' })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EmailDetail internalId={2} />
      </QueryClientProvider>
    )
    await waitFor(() => expect(client.getQueryData(qk.email.detail(2))).toBeTruthy())
    await act(async () => press())
    expect(api.ai.translateBatch).not.toHaveBeenCalled()
  })

  test('中文邮件：不发起翻译', async () => {
    api.email.aiFields.mockResolvedValue({ internal_id: 2, labels_raw: { language: '中文' } })
    await open()
    await waitFor(() => expect(screen.queryByRole('button', { name: '翻译' })).toBeNull())
    await act(async () => press())
    expect(api.ai.translateBatch).not.toHaveBeenCalled()
  })
})

describe('⌘K 认识当前这封邮件', () => {
  const command = (id: string): { label: string; enabled?: boolean; run(): unknown } | undefined =>
    useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands)
      .find((c) => c.id === id)

  test('标记完成、置顶、翻译都在；写信时「标记完成」不可用', async () => {
    await open()
    expect(command('markDone')?.label).toBe('标记完成')
    expect(command('togglePin')?.label).toBe('置顶')
    expect(command('translate')?.label).toBe('翻译')
    act(() => useComposeStore.getState().openCompose(2, 'reply'))
    expect(command('markDone')?.enabled ?? false).toBe(false)
  })

  test('为这封邮件新建日程：打开新建表单，预填主题、对方和来源说明（不带内部链接）', async () => {
    await open()
    expect(command('newEvent')?.label).toBe('为这封邮件新建日程')
    await act(async () => {
      await command('newEvent')!.run()
    })
    const request = useNewEventStore.getState().request!
    expect(request.summary).toBe('s')
    expect(request.attendees).toEqual([{ email: 'a@x.com' }])
    expect(request.description).toBe('相关邮件：「s」')
    act(() => closeNewEvent())
  })

  test('中文邮件没有翻译入口；还没分析出语言的保留', async () => {
    await open()
    expect(screen.getByRole('button', { name: '翻译' })).toBeTruthy()
    cleanup()
    api.email.aiFields.mockResolvedValue({ internal_id: 2, labels_raw: { language: '中文' } })
    await open()
    await waitFor(() => expect(screen.queryByRole('button', { name: '翻译' })).toBeNull())
  })
})

describe('重新分析', () => {
  async function openUnanalyzed(): Promise<QueryClient> {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EmailDetail internalId={2} />
      </QueryClientProvider>
    )
    await screen.findByText('还没有 AI 分析')
    return client
  }

  test('失败后卡片马上换成失败说明，不停在「还没有 AI 分析」', async () => {
    await openUnanalyzed()
    api.llm.run.mockImplementation(async () => {
      api.email.aiFields.mockResolvedValue({ internal_id: 2, llm_status: 'failed' })
      throw Object.assign(new Error('gateway 502'), { code: 'E_LLM_FAILED' })
    })
    await click('开始分析')
    await screen.findByText('分析失败，稍后会自动重试')
    expect(toasts()[0].title).toBe('没能分析这封邮件')
  })

  test('还没同步到 Notion：说明要等同步，不说邮件不在了', async () => {
    await openUnanalyzed()
    api.llm.run.mockRejectedValue(
      Object.assign(new Error('email not synced to Notion yet'), { code: 'E_NOT_FOUND' })
    )
    await click('开始分析')
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()[0].detail).toBe('这封邮件还没有同步到 Notion，等同步完成后再试。')
  })

  test('成功后丢掉按旧建议备好的回复内容', async () => {
    const client = await openUnanalyzed()
    client.setQueryData(qk.compose.planMode(2, 'reply'), { body: '旧建议' })
    api.llm.run.mockResolvedValue({})
    await click('开始分析')
    await waitFor(() => expect(toasts()[0]?.title).toBe('分析完成'))
    expect(client.getQueryData(qk.compose.planMode(2, 'reply'))).toBeUndefined()
  })
})

describe('打不开时', () => {
  test('说明原因、能重试、能返回列表，原始报错不进正文', async () => {
    api.email.get.mockRejectedValueOnce(new Error('E_DB boom'))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EmailDetail internalId={2} />
      </QueryClientProvider>
    )
    await screen.findByText('这封邮件没能打开')
    expect(document.body.textContent).not.toContain('boom')
    expect(screen.getByRole('button', { name: '返回列表' })).toBeTruthy()
    await click('重新加载')
    await screen.findByRole('button', { name: '标记完成' })
  })
})
