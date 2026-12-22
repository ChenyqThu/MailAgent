// @vitest-environment happy-dom
//
// 今日页的侧边：不离开今日页看信、回信、处理完接着看下一封。邮件详情和撰写面板都是真的，
// 邮件页选中的那封全程不能变。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider
} from '@tanstack/react-router'

import type { TodayReplyItem } from '@shared/api/types'

const { state, api, asked } = vi.hoisted(() => {
  const state = {
    reply: [] as Array<{ link: { internalId?: number } }>,
    teams: [] as unknown[],
    motion: false,
    width: 1200
  }
  /** 最近一次标为无需回复之前的列表，撤销时还原。 */
  let before = state.reply
  const mail = (id: number): Record<string, unknown> => ({
    internal_id: id,
    subject: `第 ${id} 封`,
    sender: 'a@example.com',
    to_addr: 'me@example.com',
    cc_addr: '',
    mailbox: '收件箱',
    thread_id: `t-${id}`,
    message_id: `<m-${id}@example.com>`,
    is_read: true,
    is_flagged: false,
    is_important: false,
    attachments: []
  })
  const named: Record<string, Record<string, unknown>> = {
    email: {
      get: vi.fn(async (id: number) => mail(id)),
      body: vi.fn(async () => ({ content: '<p>正文</p>', format: 'html' })),
      aiFields: vi.fn(async (id: number) => ({
        internal_id: id,
        llm_status: 'success',
        ai_review_status: 'reviewed',
        labels_raw: {}
      })),
      listByThread: vi.fn(async () => []),
      listMailboxes: vi.fn(async () => []),
      list: vi.fn(async () => []),
      flag: vi.fn(async () => ({})),
      archive: vi.fn(async () => ({ from_mailbox: 'INBOX' })),
      move: vi.fn(async () => ({ from_mailbox: 'Archive' })),
      draftPlan: vi.fn(async ({ internalId: id, mode }: { internalId: number; mode: string }) => ({
        internal_id: id,
        mode,
        to: ['a@omadanetworks.com'],
        cc: [],
        bcc: [],
        subject: `Re: 第 ${id} 封`,
        reply_html: '',
        quote_html: '',
        attachments: 0,
        warnings: []
      })),
      send: vi.fn(async () => ({ schedule_id: 's-1', status: 'pending' })),
      getScheduledSend: vi.fn(async () => ({ schedule_id: 's-1', status: 'pending' })),
      cancelScheduledSend: vi.fn(async () => ({ status: 'cancelled' }))
    },
    ai: { abortTranslate: vi.fn(), getCached: vi.fn(async () => null) },
    attachment: { list: vi.fn(async () => []) },
    settings: { get: vi.fn(async () => ({ userEmail: 'me@omadanetworks.com', signature: null })) },
    report: {
      listRuns: vi.fn(async () => ({ items: [], total: 0 })),
      list: vi.fn(async () => ({ items: [], total: 0 })),
      getConfig: vi.fn(async () => [])
    },
    today: {
      get: vi.fn(async () => ({
        reply: state.reply,
        teamsAttention: state.teams,
        nextHardPoint: null
      })),
      dismiss: vi.fn(async (ids: number[]) => {
        before = state.reply
        state.reply = before.filter((item) => !ids.includes(item.link.internalId ?? 0))
        return { operationId: 'op' }
      }),
      undo: vi.fn(async () => {
        state.reply = before
        return { operationId: 'op' }
      })
    }
  }
  const asked = named as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
  const offline = (): Promise<never> => Promise.reject(new Error('offline'))
  const space = (methods: Record<string, unknown>): unknown =>
    new Proxy(methods, { get: (target, key) => target[key as string] ?? offline })
  const spaces = Object.fromEntries(Object.entries(named).map(([key, fns]) => [key, space(fns)]))
  const rest = space({})
  return { state, asked, api: new Proxy(spaces, { get: (t, key) => t[key as string] ?? rest }) }
})

vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => !state.motion }))
vi.mock('@shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))
vi.mock('@shared/components/teams/TeamsConversationView', () => ({
  TeamsConversationView: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="teams-view">{conversationId}</div>
  )
}))

import i18n from '@shared/i18n'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { __resetReaderDrafts } from '@shared/components/today/readerDrafts'
import { TodaySurface } from '@shared/components/today/TodaySurface'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { useActiveEmail } from '@shared/state/active-email'
import { useComposeStore } from '@shared/state/compose'
import { __resetComposeRecovery } from '@shared/state/compose-recovery'
import { useCurrentEmailId } from '@shared/state/side-email'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { getObjectTab, openObjectTab, saveObjectTabDraft } from '@shared/state/tab-workspace-bridge'
import { __resetToastStore } from '@shared/state/toast'
import { ToastContainer } from '@shared/components/Toast'

/** 邮件页选中的那封：整个文件里都不该变，除非点「在邮件页打开」。 */
const MAIL_PAGE_ID = 900

function reply(id: number): TodayReplyItem {
  return {
    id: `mail:${id}`,
    source: 'mail',
    title: `第 ${id} 封`,
    action: '需要回复',
    why: '需要回复',
    meta: '对方',
    atIso: new Date(Date.now() - 3600_000 - id).toISOString(),
    waitedMs: 3600_000,
    actionable: true,
    link: { kind: 'mail', internalId: id }
  } as TodayReplyItem
}
const teams = {
  id: 3,
  accountId: 'acc',
  conversationId: 'conv-3',
  conversationDisplayName: '一个群聊',
  chatType: 'group',
  triggerMessageId: 30,
  triggerThreadRootId: null,
  triggerSenderMri: 'mri',
  triggerSenderName: '对方',
  triggerPreview: '一条 Teams 消息',
  triggerSentAtMs: Date.now() - 60_000,
  reason: 'mention',
  state: 'open',
  answeredByMessageId: null,
  snoozedUntilMs: null,
  updatedAtMs: Date.now(),
  teamsWebUrl: null
}

let router: { state: { location: { pathname: string } }; navigate: unknown }
/** AI 入口会带的那封（问 AI、⌘J、AI 起草回复都从这里取）。 */
let carried: number | null = null
function Carried(): null {
  carried = useCurrentEmailId()
  return null
}

async function mount(...rows: TodayReplyItem[]): Promise<void> {
  state.reply = rows as typeof state.reply
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Carried />
        <ToastContainer />
      </>
    )
  })
  const instance = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/today', component: TodaySurface }),
      ...['/', '/teams', '/matters', '/tasks'].map((path) =>
        createRoute({ getParentRoute: () => root, path, component: () => null })
      )
    ]),
    history: createMemoryHistory({ initialEntries: ['/today'] })
  })
  router = instance as unknown as typeof router
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={instance as any} />
    </QueryClientProvider>
  )
  await waitFor(() => expect(row(rows[0]!.id)).toBeTruthy())
}
const goTo = (to: string): Promise<void> =>
  act(async () => {
    await (router.navigate as (opts: { to: string }) => Promise<void>)({ to })
  })

const row = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-today-row="${id}"]`)
const rowOf = (id: number): HTMLElement => row(`mail:${id}`)!
const reader = (): HTMLElement => screen.getByTestId('today-reader')
const button = (name: RegExp): HTMLElement => within(reader()).getByRole('button', { name })
const showing = (id: number): Promise<void> =>
  waitFor(() => {
    expect(carried).toBe(id)
    expect(within(reader()).getAllByText(`第 ${id} 封`).length).toBeGreaterThan(0)
  })
const closed = (): Promise<void> =>
  waitFor(() => expect(screen.queryByTestId('today-reader')).toBeNull())
const undo = async (): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name: /^撤销/ }))
}
const subject = (): Promise<HTMLInputElement> => screen.findByLabelText<HTMLInputElement>('主题')
async function write(id: number, text: string): Promise<void> {
  const field = await subject()
  await waitFor(() => expect(field.value).toBe(`Re: 第 ${id} 封`))
  fireEvent.change(field, { target: { value: text } })
}
/** 从行上的「去回复」进入回复。 */
function replyFromRow(id: number): void {
  const item = rowOf(id).closest<HTMLElement>('[data-testid="today-section-item"]')!
  fireEvent.click(within(item).getByRole('button', { name: i18n.t('today.action.reply') }))
}

// 整页加真的撰写面板，机器忙时一秒不够。
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30_000 })

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  vi.clearAllMocks()
  Object.assign(state, { reply: [], teams: [], motion: false, width: 1200 })
  __resetReaderDrafts()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetDeferredCommits()
  __resetToastStore()
  __resetShortcutBus()
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => state.width)
  useTabWorkspace.setState({ tabs: [] })
  useComposeStore.getState().closeCompose()
  useActiveEmail.setState({ activeInternalId: MAIL_PAGE_ID })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const mailPageUntouched = (): void => {
  expect(useActiveEmail.getState().activeInternalId).toBe(MAIL_PAGE_ID)
  expect(router.state.location.pathname).toBe('/today')
}

describe('打开和换信', () => {
  test('点一行在侧边打开：不跳转、不开标签、不改邮件页选中的那封，这一行有选中样式', async () => {
    await mount(reply(1), reply(2))
    expect(carried).toBe(MAIL_PAGE_ID)
    fireEvent.click(rowOf(1))
    await showing(1)
    expect(useComposeStore.getState().open).toBe(false)
    expect(document.querySelectorAll('[data-selected="true"], [aria-current="true"]').length).toBe(
      1
    )
    expect(getObjectTab('email', 1)).toBeFalsy()
    mailPageUntouched()
  })

  test('「去回复」打开后直接进入回复', async () => {
    await mount(reply(1))
    replyFromRow(1)
    await subject()
    expect(useComposeStore.getState()).toMatchObject({ open: true, internalId: 1, mode: 'reply' })
    mailPageUntouched()
  })

  test('J / K 换行时侧边跟着换；没开侧边时只移动焦点', async () => {
    await mount(reply(1), reply(2))
    rowOf(1).focus()
    fireEvent.keyDown(rowOf(1), { key: 'j', code: 'KeyJ' })
    expect(document.activeElement).toBe(rowOf(2))
    expect(screen.queryByTestId('today-reader')).toBeNull()
    fireEvent.click(rowOf(2))
    await showing(2)
    rowOf(2).focus()
    fireEvent.keyDown(rowOf(2), { key: 'k', code: 'KeyK' })
    await showing(1)
  })

  test('上一条、下一条走列表顺序，到头时说明原因', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(1))
    await showing(1)
    expect(button(/^上一条/).getAttribute('aria-disabled')).toBe('true')
    expect(button(/^上一条/).getAttribute('aria-label')).toContain('已经是第一条')
    fireEvent.click(button(/^下一条/))
    await showing(2)
    expect(button(/^下一条/).getAttribute('aria-disabled')).toBe('true')
  })

  test('Teams 消息走同一个侧边，AI 入口不带侧边之前那封信', async () => {
    state.teams = [teams]
    await mount(reply(1))
    fireEvent.click(rowOf(1))
    await showing(1)
    fireEvent.click(row('teams:3')!)
    await waitFor(() => expect(within(reader()).getByTestId('teams-view')).toBeTruthy())
    expect(screen.getAllByTestId('today-reader')).toHaveLength(1)
    expect(within(reader()).queryByRole('button', { name: /在邮件页打开/ })).toBeNull()
    expect(carried).toBe(MAIL_PAGE_ID)
  })
})

describe('摆放', () => {
  test('够宽时并排，不够宽时盖在右侧，点左边留出的一条回到列表', async () => {
    await mount(reply(1))
    fireEvent.click(rowOf(1))
    await showing(1)
    expect(reader().dataset['overlay']).toBe('false')
    expect(screen.queryByTestId('today-reader-backdrop')).toBeNull()
    cleanup()

    state.width = 720
    await mount(reply(1))
    fireEvent.click(rowOf(1))
    await showing(1)
    expect(reader().dataset['overlay']).toBe('true')
    const inner = reader().firstElementChild as HTMLElement
    expect(parseFloat(inner.style.width)).toBe(640)
    fireEvent.click(screen.getByTestId('today-reader-backdrop'))
    await closed()
    expect(document.activeElement).toBe(rowOf(1))
  })

  test('减少动效时直接是最终宽度；否则从 0 滑出', async () => {
    await mount(reply(1))
    fireEvent.click(rowOf(1))
    await showing(1)
    expect(reader().style.width).toBe('640px')
    cleanup()

    state.motion = true
    await mount(reply(1))
    fireEvent.click(rowOf(1))
    expect(parseFloat(screen.getByTestId('today-reader').style.width)).toBeLessThan(640)
  })
})

describe('Esc', () => {
  test('关侧边，焦点回到原来那一行，AI 入口回到邮件页那封', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(2))
    await showing(2)
    const close = button(/^关闭/)
    close.focus()
    fireEvent.keyDown(close, { key: 'Escape' })
    await closed()
    expect(document.activeElement).toBe(rowOf(2))
    expect(carried).toBe(MAIL_PAGE_ID)
  })

  test('正在回复时先收回复，不关侧边；菜单里的 Esc 也不关', async () => {
    await mount(reply(1))
    replyFromRow(1)
    const field = await subject()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.getByTestId('today-reader')).toBeTruthy()
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    expect(carried).toBe(1)

    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    menu.tabIndex = -1
    reader().appendChild(menu)
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(carried).toBe(1)
    menu.remove()
  })
})

describe('写了一半的回复', () => {
  test('换一封再回来还在', async () => {
    await mount(reply(1), reply(2))
    replyFromRow(1)
    await write(1, '写了一半')
    fireEvent.click(rowOf(2))
    await showing(2)
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    fireEvent.click(rowOf(1))
    await showing(1)
    await screen.findByDisplayValue('写了一半')
  })

  test('邮件页标签里有写了一半的「回复全部」：「去回复」接着写它，不换成「回复」', async () => {
    openObjectTab('email', 1)
    saveObjectTabDraft('email', 1, {
      kind: 'compose',
      mode: 'reply-all',
      to: ['a@omadanetworks.com'],
      cc: [],
      bcc: [],
      subject: '全部回复写了一半',
      bodyHtml: '<p>写了一半</p>',
      dirty: true
    })
    await mount(reply(1))
    replyFromRow(1)
    await screen.findByDisplayValue('全部回复写了一半')
    expect(useComposeStore.getState().mode).toBe('reply-all')
  })

  test('关侧边再打开还在', async () => {
    await mount(reply(1))
    replyFromRow(1)
    await write(1, '写了一半')
    fireEvent.click(button(/^关闭/))
    await closed()
    expect(useComposeStore.getState().open).toBe(false)
    fireEvent.click(rowOf(1))
    await screen.findByDisplayValue('写了一半')
  })

  test('离开今日页再回来还在；离开后 AI 入口回到邮件页那封', async () => {
    await mount(reply(1))
    replyFromRow(1)
    await write(1, '写了一半')
    await goTo('/matters')
    expect(carried).toBe(MAIL_PAGE_ID)
    await waitFor(() => expect(useComposeStore.getState().open).toBe(false))
    await goTo('/today')
    await waitFor(() => expect(row('mail:1')).toBeTruthy())
    fireEvent.click(rowOf(1))
    await screen.findByDisplayValue('写了一半')
  })

  test('「在邮件页打开」：带着写了一半的内容过去', async () => {
    await mount(reply(1))
    replyFromRow(1)
    await write(1, '写了一半')
    fireEvent.click(button(/在邮件页打开/))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
    expect(getObjectTab('email', 1)?.draft).toMatchObject({ subject: '写了一半', dirty: true })
    expect(useComposeStore.getState().open).toBe(false)
  })
})

describe('处理完接着看下一封', () => {
  test('标记完成：写入两处，换到下一封；撤销后那一行回来', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(1))
    await showing(1)
    const done = within(reader()).getAllByRole('button', { name: /标记完成/ })[0]!
    fireEvent.click(done)
    await showing(2)
    await waitFor(() => expect(row('mail:1')).toBeNull())
    await waitFor(() => expect(asked['email']!['flag']).toHaveBeenCalled())
    expect(asked['today']!['dismiss']).toHaveBeenCalledWith([1])
    await undo()
    await waitFor(() => expect(row('mail:1')).toBeTruthy())
    mailPageUntouched()
  })

  test('E 键：焦点在侧边里时作用于正开着的那封', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(1))
    await showing(1)
    const close = button(/^关闭/)
    close.focus()
    fireEvent.keyDown(close, { key: 'e', code: 'KeyE' })
    await showing(2)
    await waitFor(() => expect(asked['today']!['dismiss']).toHaveBeenCalledWith([1]))
  })

  test('无需回复：换到下一封', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(1))
    await showing(1)
    fireEvent.click(button(new RegExp(i18n.t('today.replyDismissOne'))))
    await showing(2)
    await waitFor(() => expect(asked['today']!['dismiss']).toHaveBeenCalledWith([1]))
    expect(asked['email']!['flag']).not.toHaveBeenCalled()
  })

  test('归档：换到下一封；撤销后移回收件箱，那一行回来，邮件页选中的那封不变', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(1))
    await showing(1)
    asked['email']!['archive']!.mockImplementationOnce(async () => {
      state.reply = [reply(2)] as typeof state.reply
      return { from_mailbox: 'INBOX' }
    })
    asked['email']!['move']!.mockImplementationOnce(async () => {
      state.reply = [reply(1), reply(2)] as typeof state.reply
      return {}
    })
    fireEvent.click(within(reader()).getAllByRole('button', { name: /^归档/ })[0]!)
    await showing(2)
    expect(asked['email']!['archive']).toHaveBeenCalledWith(1)
    await waitFor(() => expect(row('mail:1')).toBeNull())
    mailPageUntouched()
    await undo()
    await waitFor(() => expect(asked['email']!['move']).toHaveBeenCalledWith(1, 'INBOX'))
    await waitFor(() => expect(row('mail:1')).toBeTruthy())
    mailPageUntouched()
  })

  test('归档失败：那一行留在列表里', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(1))
    await showing(1)
    asked['email']!['archive']!.mockRejectedValueOnce(new Error('down'))
    fireEvent.click(within(reader()).getAllByRole('button', { name: /^归档/ })[0]!)
    await screen.findByText(i18n.t('toolbarToast.archiveFail'))
    expect(row('mail:1')).toBeTruthy()
  })

  test('发出回复：换到下一封；撤销发送在侧边里就地打开原来那封', async () => {
    await mount(reply(1), reply(2))
    replyFromRow(1)
    await write(1, '写好了')
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
    await showing(2)
    expect(row('mail:1')).toBeNull()
    await undo()
    await showing(1)
    await waitFor(() => expect(row('mail:1')).toBeTruthy())
    await screen.findByDisplayValue('写好了')
    mailPageUntouched()
  })

  test('发出最后一封：侧边关掉，AI 入口回到邮件页那封', async () => {
    await mount(reply(1))
    replyFromRow(1)
    await write(1, '写好了')
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
    await closed()
    expect(carried).toBe(MAIL_PAGE_ID)
    expect(row('mail:1')).toBeNull()
  })

  test('处理完最后一封：侧边关掉，焦点给相邻的一行', async () => {
    await mount(reply(1), reply(2))
    fireEvent.click(rowOf(2))
    await showing(2)
    fireEvent.click(button(new RegExp(i18n.t('today.replyDismissOne'))))
    await closed()
    await waitFor(() => expect(document.activeElement).toBe(rowOf(1)))
  })
})
