import {
  AGENT_CARDS,
  LONG_CONVERSATION,
  MAIL_RESULTS,
  REFUSED_CONVERSATION,
  SYSTEM_CARDS,
  manySessions,
  openSession,
  resultConversation,
  withCardFacts,
  withConversation,
  withSessions
} from '../lib/chat'
import { fail, patch } from '../lib/patch'
import { test } from '../lib/test'

test('sessions', async ({ app }) => {
  await app.open('sessions')
  await app.capture('new-chat')
})

test('session', async ({ app }) => {
  const { page } = app
  await openSession(app)
  await app.capture('conversation', { narrow: true })
  await app.click(page.getByRole('button', { name: /^已完成 1 步/ }))
  await app.capture('tool-steps')
  await page.getByText('Plan the launch week', { exact: true }).first().hover()
  await app.menu(
    'session-row-menu',
    page.locator('[data-nav-second]').getByRole('button', { name: '更多' })
  )
  await app.menu(
    'header-menu',
    page.locator('header:not(.h-titlebar)').getByRole('button', { name: '更多' })
  )
})

test('composer', async ({ app }) => {
  const { page } = app
  await openSession(app)
  for (const [name, button] of [
    ['add-menu', '添加'],
    ['quick-config', '快捷配置'],
    ['approval-mode', '授权模式'],
    ['thinking', '思考强度'],
    ['model-picker', '切换模型']
  ]) {
    await app.menu(name, page.getByRole('button', { name: button, exact: true }))
  }
  await app.overlay(async () => {
    await page.getByRole('textbox').last().click()
    await page.keyboard.type('/')
  })
  await app.capture('slash-commands')
})

test('long-conversation', async ({ app }) => {
  const { page } = app
  await withConversation(page, LONG_CONVERSATION)
  await openSession(app)
  await app.capture('long', { narrow: true, tall: true })
  await app.click(page.getByRole('button', { name: /^已压缩上下文/ }))
  await app.click(page.getByRole('button', { name: /^已完成 .*步/ }))
  await app.capture('long-expanded', { tall: true })
  await app.click(page.getByTestId('inspector-toggle-pill'))
  await app.capture('long-workspace-closed')
})

test('workspace', async ({ app }) => {
  const { page } = app
  await withConversation(page, LONG_CONVERSATION)
  await openSession(app)
  const pane = page.getByTestId('session-inspector-pane')
  await app.click(pane.getByRole('button', { name: /执行计划/ }))
  await app.capture('workspace-preview')
  // 窄窗放不下时浮在对话上，从操作条下面开始。
  await page.setViewportSize({ width: 940, height: 900 })
  await app.settle()
  await app.click(pane.getByRole('button', { name: '返回工作区' }))
  await app.capture('workspace-open@940')
})

for (const [name, messages] of [
  ['results-mail', MAIL_RESULTS],
  ['results-system', resultConversation(SYSTEM_CARDS)],
  ['results-agent', resultConversation(AGENT_CARDS)],
  ['results-refused', REFUSED_CONVERSATION]
] as const) {
  test(name, async ({ app }) => {
    await withCardFacts(app.page)
    await withConversation(app.page, messages)
    await openSession(app)
    // 连续的调用收在一个组里，展开才看得到卡。
    const group = app.page.getByRole('button', { name: /^使用了 \d+ 个工具/ })
    if ((await group.count()) && (await group.getAttribute('aria-expanded')) !== 'true') {
      await app.click(group)
    }
    // 图片加载完会把内容撑高，停在哪儿就不一定了：等图到齐再滚到底。
    await app.page.waitForFunction(() => [...document.images].every((image) => image.complete))
    await app.settle()
    const bottom = app.page.getByRole('button', { name: '滚动到底部' })
    if (await bottom.isVisible()) await app.click(bottom)
    await app.capture(name, { tall: true })
  })
}

// 50 条正好是一页，页头才有「加载更早」。
test('load-older', async ({ app }) => {
  await withConversation(
    app.page,
    Array.from({ length: 50 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      parts: [{ type: 'text', text: `第 ${i + 1} 条消息` }]
    }))
  )
  await openSession(app)
  const viewport = app.page.getByTestId('chat-load-older')
  await viewport.scrollIntoViewIfNeeded()
  await app.capture('load-older')
})

for (const [name, fields] of [
  ['legacy', { backend_kind: 'custom-api' }],
  ['agent-record', { origin: 'agent', agent_id: 'release_helper' }],
  ['matter-unresolved', { anchor_type: 'matter', anchor_id: 999 }]
] as const) {
  test(name, async ({ app }) => {
    // 别处也读这个接口（别的筛选条件），那些结果里没有这个会话。
    await withSessions(app.page, (rows) => {
      const row = rows.find((r) => r.title === 'Plan the launch week')
      if (row) Object.assign(row, fields)
    })
    await openSession(app)
    await app.capture(name)
  })
}

test('messages-error', async ({ app }) => {
  await fail(app.page, '/api/chat/sessions/1/messages')
  await openSession(app)
  // 失败态要等几次自动重试之后才出来，页面静下来不代表到了。
  await app.page.getByRole('button', { name: '重新加载' }).waitFor()
  await app.capture('messages-error')
})

test('need-key', async ({ app }) => {
  await patch(app.page, '/api/settings/secrets-status', (status: { llmApiKey: boolean }) => {
    status.llmApiKey = false
  })
  await patch(app.page, '/api/llm/providers', (data: { providers: unknown[] }) => {
    data.providers = []
  })
  await app.open('sessions')
  await app.capture('need-key')
})

test('session-list-many', async ({ app }) => {
  const { page } = app
  await withSessions(page, manySessions)
  await app.open('sessions')
  await app.capture('list-many', { narrow: true, tall: true })
  const list = page.locator('[data-nav-second]')
  await list.getByRole('button', { name: /^归档/ }).scrollIntoViewIfNeeded()
  await app.click(list.getByRole('button', { name: /^归档/ }))
  await list.getByRole('button', { name: /^归档/ }).scrollIntoViewIfNeeded()
  await app.capture('list-archived')
})

test('session-filter', async ({ app }) => {
  const { page } = app
  await app.open('sessions')
  await app.menu('list-filter', page.getByRole('button', { name: '筛选对话' }))
})

test('session-search', async ({ app }) => {
  const { page } = app
  await app.open('sessions')
  const box = page.getByRole('searchbox', { name: '搜索对话…' })
  await box.fill('launch')
  await app.capture('list-search')
  await box.fill('zzzz')
  await app.capture('list-no-match')
})

test('session-list-empty', async ({ app }) => {
  await withSessions(app.page, (rows) => rows.splice(0))
  await app.open('sessions')
  await app.capture('list-empty')
})

test('session-list-error', async ({ app }) => {
  await fail(app.page, '/api/chat/sessions/all', '/api/chat/sessions/general')
  await app.open('sessions')
  // 失败态要等几次自动重试之后才出来，页面静下来不代表到了。
  await app.page.locator('[data-nav-second]').getByRole('button', { name: '重新加载' }).waitFor()
  await app.capture('list-error')
})

test('rename', async ({ app }) => {
  const { page } = app
  await openSession(app)
  await page.getByText('Weekly summary draft', { exact: true }).hover()
  await app.click(page.locator('[data-nav-second]').getByRole('button', { name: '更多' }).first())
  await app.click(page.getByRole('menuitem', { name: /^重命名/ }))
  await app.capture('rename')
})

test('composer-long', async ({ app }) => {
  const { page } = app
  await openSession(app)
  await page.getByRole('textbox').last().click()
  for (let i = 1; i <= 14; i++) {
    await page.keyboard.type(`第 ${i} 项：把合同条款、价格页文案和客户访谈安排放在一起核对。`)
    await page.keyboard.press('Shift+Enter')
  }
  await app.capture('composer-long', { narrow: true })
})

test('composer-email', async ({ app }) => {
  await openSession(app, 'About the launch checklist')
  await app.capture('composer-email')
})

test('composer-attachment', async ({ app }) => {
  const { page } = app
  await openSession(app)
  await app.click(page.getByRole('button', { name: '添加', exact: true }))
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '添加附件' }).click()
  await (
    await chooser
  ).setFiles([
    {
      name: 'launch-outline.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 sample')
    },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') }
  ])
  await app.settle()
  await app.capture('composer-attachment')
})

test('composer-mention', async ({ app }) => {
  const { page } = app
  await openSession(app)
  await app.overlay(async () => {
    await page.getByRole('textbox').last().click()
    await page.keyboard.type('@')
  })
  await app.capture('mention')
})

test('browser-pane', async ({ app }) => {
  const { page } = app
  await openSession(app)
  await app.click(page.getByRole('button', { name: '内置浏览器' }))
  await app.capture('browser-pane', { narrow: true })
})
