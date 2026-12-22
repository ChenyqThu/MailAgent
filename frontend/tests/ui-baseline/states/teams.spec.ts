import type { Page, Route } from '@playwright/test'

import { NOW_MS } from '../lib/constants'
import { test, type App } from '../lib/test'

const ROOM = '19:room@thread.v2'
const MINUTE = 60_000

type Json = Record<string, unknown>

const ok = (data: unknown): Json => ({
  status: 'success',
  schema_version: 1,
  data,
  error: null,
  meta: {}
})

/** 取后端的真实响应，改掉几个字段再交给页面。 */
const patch = async (page: Page, path: RegExp, edit: (data: Json) => void): Promise<void> => {
  await page.route(path, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const body = (await response.json()) as { data: Json }
    edit(body.data)
    return route.fulfill({ response, json: body })
  })
}

const reply = async (page: Page, path: RegExp, data: unknown): Promise<void> => {
  await page.route(path, (route: Route) => route.fulfill({ json: ok(data) }))
}

/** Teams 连接状态有两个来源：桌面 preload 和后端接口，两边一起改。要在 app.open 之前调用。 */
const withStatus = async (page: Page, edit: Json): Promise<void> => {
  await page.addInitScript((changes) => {
    const { teams } = (window as unknown as { api: { teams: { status(): Promise<object> } } }).api
    const original = teams.status
    teams.status = () => original().then((status) => ({ ...status, ...changes }))
  }, edit)
  await patch(page, /\/api\/teams\/status(\?|$)/, (data) =>
    Object.assign(data, { connected: true }, edit)
  )
}

const attention = (id: number, messageId: number, reason: string, preview: string): Json => ({
  id,
  accountId: 'acc1',
  conversationId: ROOM,
  conversationDisplayName: 'Release room',
  chatType: 'group',
  triggerMessageId: messageId,
  triggerThreadRootId: null,
  triggerSenderMri: '8:orgid:grace.osei',
  triggerSenderName: 'Grace Osei',
  triggerPreview: preview,
  triggerSentAtMs: messageId,
  reason,
  state: 'open',
  answeredByMessageId: null,
  snoozedUntilMs: null,
  updatedAtMs: NOW_MS,
  teamsWebUrl: 'https://teams.example.com/l/message/1'
})

/** 待处理项放进数据库会改掉主导航和今日页的数字，所以只在这里给。 */
const withAttention = async (page: Page): Promise<void> => {
  const end = NOW_MS - 18 * 60 * MINUTE
  const items = [
    attention(1, end - 20 * MINUTE, 'mention', 'Could you confirm the freeze time before noon?'),
    attention(2, end - 10 * MINUTE, 'direct_question', '麻烦大家先按这个时间排后面的检查。')
  ]
  await patch(page, /\/api\/teams\/conversations(\?|$)/, (data) => {
    for (const row of data.items as Json[]) {
      if (row.conversationId === ROOM) row.openAttentionCount = items.length
    }
  })
  await page.route(/\/api\/teams\/attention(\?|$)/, (route: Route) => {
    const mine = route.request().url().includes(encodeURIComponent(ROOM))
    return route.fulfill({ json: ok({ items: mine ? items : [], total: mine ? items.length : 0 }) })
  })
}

/**
 * 虚拟列表只量滚到过的行，没量过的按估计值算，停下来的位置会差一两个像素。
 * 截图前从头滚到尾，每一行都量过之后停在最底下。
 */
const toEnd = async (app: App, row: string): Promise<void> => {
  const first = app.page.locator(row).first()
  if ((await first.count()) === 0) return
  await first.evaluate(async (node) => {
    let box = node.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    if (!box) return
    const pause = (): Promise<void> => new Promise((done) => setTimeout(done, 60))
    for (let top = 0; top < box.scrollHeight; top += box.clientHeight / 2) {
      box.scrollTo(0, top)
      await pause()
    }
    for (let i = 0; i < 3; i++) {
      box.scrollTo(0, box.scrollHeight)
      await pause()
    }
  })
  await app.settle()
}

/** 会话类型在下拉里，其余几项直接点。 */
const pickType = async (app: App, name: string): Promise<void> => {
  await app.click(app.page.getByTestId('teams-filter-type'))
  await app.click(app.page.getByRole('menuitemradio', { name, exact: true }))
}

const openChat = async (app: App, name = 'Ada Lin', filter?: string): Promise<void> => {
  const { page } = app
  await app.open('teams')
  if (filter) await pickType(app, filter)
  await app.click(page.locator('[data-teams-conv-id]').filter({ hasText: name }))
  await toEnd(app, '[data-teams-message-id]')
}

/** 工具条悬停或聚焦时出现；capture() 会把指针挪走，所以用聚焦。 */
const focusToolbar = async (app: App, text: string, button: string): Promise<void> => {
  const message = app.page.locator('[data-teams-message-id]').filter({ hasText: text }).first()
  await message.scrollIntoViewIfNeeded()
  await message.getByTestId(button).focus()
  await app.settle()
}

test('list', async ({ app }) => {
  const { page } = app
  await app.open('teams')
  await app.capture('list', { narrow: true })
  await app.pop('channels', page.getByRole('button', { name: '频道管理' }))
  await app.click(page.getByRole('button', { name: '关闭', exact: true }))
  await app.dismiss()
  await app.click(page.getByRole('tab', { name: '待处理' }))
  await app.capture('filter-attention')
  await app.click(page.getByRole('tab', { name: '全部' }))
  await page.getByRole('searchbox', { name: /^搜索本地/ }).fill('review')
  await app.settle()
  await app.capture('search')
})

test('list-filters', async ({ app }) => {
  const { page } = app
  await withAttention(page)
  await app.open('teams')
  for (const [name, label] of [
    ['filter-group', '群聊'],
    ['filter-channel', '频道'],
    ['filter-meeting', '会议']
  ]) {
    await pickType(app, label)
    await app.capture(name)
  }
  await pickType(app, '全部类型')
  for (const [name, label] of [
    ['filter-mentions', '提及我'],
    ['filter-unread', '未读']
  ]) {
    await app.click(page.getByRole('tab', { name: label, exact: true }))
    await app.capture(name)
  }
})

test('list-search', async ({ app }) => {
  const { page } = app
  await app.open('teams')
  const box = page.getByRole('searchbox', { name: /^搜索本地/ })
  await box.fill('zzzz')
  await app.settle()
  await app.capture('search-empty')
  await patch(page, /\/api\/teams\/search/, (data) => {
    data.warnings = ['cjk_too_short:译']
  })
  await box.fill('译')
  await app.settle()
  await app.capture('search-too-short')
  await page.route(/\/api\/teams\/search/, (route) => route.fulfill({ status: 500, json: {} }))
  await box.fill('freeze')
  await page.getByText('搜索失败', { exact: true }).waitFor({ timeout: 30_000 })
  await app.settle()
  await app.capture('search-error')
})

test('list-syncing', async ({ app }) => {
  await withStatus(app.page, {
    syncProgress: {
      phase: 'syncing_messages',
      startedAtMs: NOW_MS - MINUTE,
      updatedAtMs: NOW_MS,
      conversationsTotal: 40,
      conversationsSynced: 14,
      messagesSynced: 326,
      currentConversation: 'Design weekly',
      error: null
    }
  })
  await app.open('teams')
  await app.capture('list-syncing')
})

test('list-paused', async ({ app }) => {
  await withStatus(app.page, { syncPaused: true, lastSyncAtMs: NOW_MS - 42 * MINUTE })
  await openChat(app)
  await app.capture('list-paused')
})

test('list-empty', async ({ app }) => {
  await reply(app.page, /\/api\/teams\/conversations(\?|$)/, { items: [], nextCursor: null })
  await app.open('teams')
  await app.capture('list-empty')
})

test('list-error', async ({ app }) => {
  await app.page.route(/\/api\/teams\/conversations(\?|$)/, (route) =>
    route.fulfill({ status: 500, json: {} })
  )
  await app.open('teams')
  await app.page.getByText('无法加载 Teams 会话').waitFor({ timeout: 30_000 })
  await app.capture('list-error')
})

test('not-enabled', async ({ app }) => {
  await withStatus(app.page, { enabled: false })
  await app.open('teams')
  await app.capture('not-enabled')
})

test('login-expired', async ({ app }) => {
  const { page } = app
  await withStatus(page, {
    authState: 'REAUTH_REQUIRED',
    authDaysLeft: 0,
    authExpiresAtMs: NOW_MS - 60 * MINUTE,
    lastRefreshAtMs: NOW_MS - 26 * 60 * MINUTE
  })
  await openChat(app)
  await app.capture('login-expired')
  await app.menu('login-dialog', page.getByRole('button', { name: '重新登录授权' }))
})

test('login-expiring', async ({ app }) => {
  await withStatus(app.page, { authState: 'OK', authDaysLeft: 2 })
  await app.open('teams')
  await app.capture('login-expiring')
})

test('peek', async ({ app }) => {
  const { page } = app
  await app.open('contacts')
  await app.click(page.getByRole('button', { name: '收起列表' }))
  await app.overlay(async () => {
    await page.locator('[data-nav-rail]').getByRole('button', { name: /^Teams/ }).focus()
    await page.keyboard.press('ArrowRight')
    await page.locator('[data-nav-peek-list="teams"]').waitFor()
  })
  await app.capture('peek')
})

test('conversation', async ({ app }) => {
  const { page } = app
  await openChat(app)
  await app.capture('conversation', { narrow: true })
  await app.menu('members', page.getByRole('button', { name: '会话成员' }))
  await app.menu('find-in-chat', page.getByRole('button', { name: '搜索本会话消息' }))
  await app.menu('format', page.getByRole('button', { name: '格式工具栏' }))
  await app.menu('emoji', page.getByRole('button', { name: '表情符号' }))
  await app.pop('ai-write', page.getByRole('button', { name: 'AI 帮写' }))
})

test('group', async ({ app }) => {
  const { page } = app
  await withAttention(page)
  await openChat(app, 'Release room', '群聊')
  await app.capture('group', { narrow: true, tall: true })
})

// 不和长图放在一起：拍长图会改视口高度，虚拟列表保留的消息行数随之变化。
test('insights', async ({ app }) => {
  const { page } = app
  await withAttention(page)
  await openChat(app, 'Release room', '群聊')
  const insights = page.getByTestId('teams-ai-sidebar')
  await app.click(insights.getByTestId('teams-ai-link-matter'))
  await app.capture('insights-link-matter')
  await app.click(insights.getByRole('button', { name: '关闭', exact: true }).last())
  await insights.getByTestId('teams-sidebar-attention-item').first().scrollIntoViewIfNeeded()
  await app.capture('insights-attention')
  await insights.getByTestId('teams-digest-card').last().scrollIntoViewIfNeeded()
  await app.capture('insights-digest')
  await insights.getByTestId('teams-proposal-insert-btn').first().scrollIntoViewIfNeeded()
  await app.click(insights.getByTestId('teams-proposal-insert-btn'))
  await page.getByText('已将建议草稿填入输入框', { exact: true }).waitFor({ state: 'hidden' })
  await app.capture('insights-inserted')
})

test('messages', async ({ app }) => {
  const { page } = app
  await openChat(app, 'Release room', '群聊')
  await page.getByText('Plan for this week:').scrollIntoViewIfNeeded()
  await app.capture('messages-top', { narrow: true })
  await app.click(page.getByRole('button', { name: '回到底部' }))
  await focusToolbar(app, 'Sounds like a plan', 'teams-msg-quote-btn')
  await app.capture('message-toolbar')
  await app.click(page.getByTestId('teams-msg-quote-btn').last())
  await app.capture('composer-quote')
  await focusToolbar(app, 'I will check the numbers', 'teams-msg-recall-btn')
  await app.capture('message-toolbar-own')
  await app.overlay(() => page.keyboard.press('Enter'))
  await app.capture('recall')
  await app.dismiss()
  await app.pop('image-preview', page.getByTestId('teams-img-preview-btn'))
  await app.dismiss()
  await page.getByRole('button', { name: '搜索本会话消息' }).click()
  await page.getByTestId('teams-conv-search-input').fill('freeze')
  await app.settle()
  await app.capture('find-in-chat-hits')
})

test('message-matter', async ({ app }) => {
  const { page } = app
  await page.route(/duplicate-candidates/, (route) => route.fulfill({ json: ok({ items: [] }) }))
  await openChat(app, 'Release room', '群聊')
  await focusToolbar(app, 'Sounds like a plan', 'teams-msg-create-matter-btn')
  await app.overlay(() => page.keyboard.press('Enter'))
  await app.capture('message-create-matter')
  await app.dismiss()
  await focusToolbar(app, 'Sounds like a plan', 'teams-msg-link-matter-btn')
  await app.overlay(() => page.keyboard.press('Enter'))
  await app.capture('message-link-matter')
})

test('layout-left', async ({ app }) => {
  await patch(app.page, /\/api\/teams\/status(\?|$)/, (data) =>
    Object.assign(data, { connected: true, messageLayout: 'left' })
  )
  await openChat(app, 'Release room', '群聊')
  await app.capture('layout-left', { tall: true })
})

test('composer', async ({ app }) => {
  const { page } = app
  await page.route(/\/api\/teams\/attachments\/stage$/, (route) =>
    route.fulfill({
      json: ok({
        stageId: 'st9',
        filename: 'agenda.pdf',
        size: 20_480,
        mime: 'application/pdf',
        sha256: 'f'.repeat(64)
      })
    })
  )
  await openChat(app, 'Release room', '群聊')
  await app.pop('composer-mention', page.getByRole('button', { name: '插入 @ 提及' }))
  await app.dismiss()
  await page
    .getByTestId('teams-composer-file-input')
    .setInputFiles({ name: 'agenda.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') })
  await app.settle()
  await app.capture('composer-attachment')
  await app.click(page.getByRole('button', { name: '格式工具栏' }))
  await app.capture('composer-preview')
})

test('members', async ({ app }) => {
  const { page } = app
  await reply(page, /\/api\/teams\/people\/search/, {
    items: [
      { mri: '8:orgid:ada.lin', displayName: 'Ada Lin', email: 'ada.lin@example.com' },
      { mri: '8:orgid:me', displayName: 'Me', email: 'me@example.com' }
    ],
    remoteIncluded: true
  })
  await openChat(app, 'Release room', '群聊')
  await app.pop('members-group', page.getByRole('button', { name: '会话成员' }))
  await app.sub('members-add', page.getByTestId('teams-members-add-toggle'))
  await page.getByTestId('teams-members-add-search-input').fill('a')
  await page.getByTestId('teams-members-person-candidate').first().click()
  await app.settle()
  await app.capture('members-add-picked')
})

test('channel', async ({ app }) => {
  const { page } = app
  await openChat(app, 'Product roadmap', '频道')
  await app.capture('channel', { narrow: true, tall: true })
  await app.click(page.getByTestId('teams-channel-replies-toggle'))
  await app.capture('channel-replies-toggled', { tall: true })
  await focusToolbar(app, 'The draft for the next quarter', 'teams-msg-thread-reply-btn')
  await page.keyboard.press('Enter')
  await app.settle()
  await app.capture('composer-thread-reply')
})

test('meeting', async ({ app }) => {
  const { page } = app
  await openChat(app, 'Lab tour', '会议')
  await app.capture('meeting', { narrow: true })
  await app.pop('transcript', page.getByTestId('teams-meeting-view-transcript-btn'))
  await app.sub('transcript-speaker', page.getByTestId('teams-transcript-speaker-chip').first())
  await app.sub('transcript-active', page.getByTestId('teams-transcript-timestamp-btn').first())
})

test('outbound', async ({ app }) => {
  await openChat(app, 'Kira Vance', '单聊')
  await app.capture('outbound', { narrow: true, tall: true })
})

test('odd-conversations', async ({ app }) => {
  const { page } = app
  await openChat(app, 'Spring release planning', '群聊')
  await app.capture('long-name', { narrow: true })
  await app.click(page.locator('[data-teams-conv-id="19:quiet@thread.v2"]'))
  await app.capture('no-messages')
  await pickType(app, '会议')
  await app.click(page.locator('[data-teams-conv-id="19:partner@thread.v2"]'))
  await app.capture('no-access')
  await pickType(app, '全部类型')
  await toEnd(app, '[data-teams-conv-id]')
  await app.click(page.locator('[data-teams-conv-id="48:notes"]'))
  await app.capture('notes')
})

test('conversation-error', async ({ app }) => {
  await app.page.route(/\/api\/teams\/conversations\/[^/]+\/messages/, (route) =>
    route.fulfill({ status: 500, json: {} })
  )
  await openChat(app)
  await app.page.getByText('消息流加载失败').waitFor({ timeout: 30_000 })
  await app.capture('conversation-error')
})

test('drawer', async ({ app }) => {
  const { page } = app
  await app.open('admin/calendar?view=week')
  await app.click(page.getByRole('button', { name: /^Lab tour/ }))
  await app.click(page.getByRole('button', { name: '打开会议聊天' }))
  await app.capture('drawer')
  await app.click(page.getByTestId('teams-ai-sidebar-toggle'))
  await app.capture('drawer-insights')
})
