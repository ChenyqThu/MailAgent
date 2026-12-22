import type { Page } from '@playwright/test'

import { NOW_MS } from '../lib/constants'
import { fail, patch } from '../lib/patch'
import { test } from '../lib/test'

const DECISIONS = '/api/decisions'
const HOUR_MS = 3_600_000

/** 牌堆最前面只留这一种卡。 */
const only = (page: Page, kind: string): Promise<void> =>
  patch(page, DECISIONS, (data) => {
    data.items = data.items.filter((item: { kind: string }) => item.kind === kind)
  })

/** 一条等批准的动作。真的要有一次停在审批上的运行，造数里没有。 */
const approval = (data: { items: Record<string, unknown>[] }, expired: boolean): void => {
  data.items = [
    {
      ...data.items[0],
      id: 'agent_run:1',
      kind: 'approve',
      bucket: expired ? 'expired' : 'waiting',
      urgency: 'warn',
      waiting_since_ms: NOW_MS - 2 * HOUR_MS,
      answerable: expired ? 'no' : 'yes',
      answerable_reason: expired ? 'approval_expired' : null,
      matter: null,
      answer: null,
      review: null,
      reminder: null,
      start: null,
      close: null,
      send: null,
      approve: {
        approval_source: 'agent_run',
        session_id: 1,
        tool_name: 'email_archive',
        destructive: true,
        paused_at_ms: NOW_MS - 2 * HOUR_MS,
        job_id: 1,
        agent_id: 'release_helper',
        agent_title: 'Release helper',
        run_state: expired ? 'paused_expired' : 'paused_pending',
        trigger_kind: 'cron',
        trigger_fired_at_iso: null,
        session_title: null,
        session_origin: null
      }
    }
  ]
}

// 「等了多久」由后端按走着的时钟算，靠近整点的几封会随运行快慢差一小时。
test.beforeEach(({ app }) =>
  patch(app.page, '/api/today', (data) => {
    for (const thread of data.reply) thread.waitedMs = NOW_MS - Date.parse(thread.oldestAtIso)
  })
)

test('today', async ({ app }) => {
  const main = app.page.getByRole('main')
  await app.open('today')
  await app.capture('today', { narrow: true, tall: true })
  await app.menu(
    'mail-reader',
    main.locator('[data-section="reply"]').getByTestId('today-section-item').first()
  )
  await app.pop('quick-add', main.getByRole('button', { name: '快速添加' }))
})

test('sections', async ({ app }) => {
  const main = app.page.getByRole('main')
  await app.open('today')
  await app.click(main.getByRole('button', { name: '看了什么' }))
  await app.capture('looked')
  await app.click(main.getByRole('button', { name: '看了什么' }))
  await app.click(main.getByRole('button', { name: /封待回邮件$/ }))
  await app.capture('reply-messages', { tall: true })
  await app.click(main.getByRole('button', { name: /^今天 \d+ 件/ }))
  await app.capture('done', { tall: true })
})

for (const kind of ['answer', 'reminder', 'start', 'send', 'review', 'close']) {
  test(`deck-${kind}`, async ({ app }) => {
    await only(app.page, kind)
    await app.open('today')
    await app.capture(`deck-${kind}`)
  })
}

test('deck-send-edit', async ({ app }) => {
  await only(app.page, 'send')
  await app.open('today')
  await app.click(app.page.getByRole('main').getByRole('button', { name: '改一下' }))
  await app.capture('deck-send-edit')
})

test('deck-approve', async ({ app }) => {
  await patch(app.page, DECISIONS, (data) => approval(data, false))
  await app.open('today')
  await app.capture('deck-approve')
})

test('expired', async ({ app }) => {
  await patch(app.page, DECISIONS, (data) => approval(data, true))
  await app.open('today')
  await app.capture('expired')
})

test('quick-add-result', async ({ app }) => {
  const { page } = app
  // 拆出来的几件就是决策队列里的「开始」卡。
  await page.route(
    (url) => url.pathname === '/api/assistant/quick-add',
    async (route) => {
      const response = await route.fetch({
        url: new URL(DECISIONS, route.request().url()).href,
        method: 'GET'
      })
      const { data } = await response.json()
      const items = data.items.filter((item: { kind: string }) => item.kind === 'start')
      await route.fulfill({
        json: {
          status: 'success',
          schema_version: 1,
          data: { run_id: null, fallback: true, fallback_reason: 'model_failed', items },
          error: null,
          meta: {}
        }
      })
    }
  )
  await app.open('today')
  await app.click(page.getByRole('button', { name: '快速添加' }))
  await page.getByRole('textbox', { name: '要添加的事' }).fill('Sample errand')
  await app.click(page.getByRole('button', { name: '拆成任务' }))
  await app.capture('quick-add-result')
})

test('notices', async ({ app }) => {
  const { page } = app
  await patch(page, '/api/assistant/ambient', (data) => {
    data.catch_up = { from_ms: NOW_MS - 5 * HOUR_MS, to_ms: NOW_MS - HOUR_MS, new_count: 4 }
  })
  await patch(page, '/api/assistant/status', (data) => {
    data.budget.blocked = true
    data.triage = {
      ...data.triage,
      queued: 12,
      failed_today: 2,
      last_status: 'failed',
      last_error_code: 'E_LLM'
    }
  })
  await app.open('today')
  await app.capture('notices')
})

test('paused', async ({ app }) => {
  await patch(app.page, '/api/assistant/status', (data) => (data.paused = true))
  await app.open('today')
  await app.capture('paused')
})

test('teams', async ({ app }) => {
  const { page } = app
  await patch(page, '/api/today', (data) => {
    data.reply = []
    data.teamsAttention = [
      {
        id: 1,
        accountId: 'acc1',
        conversationId: '19:conv1@thread.v2',
        conversationDisplayName: 'General 1',
        chatType: 'group',
        triggerMessageId: NOW_MS - 60_000 - 600_000 - 5_400_000,
        triggerSenderName: 'Ada Lin',
        triggerPreview: 'Can we move the review to 3pm?',
        triggerSentAtMs: NOW_MS - 60_000 - 600_000 - 5_400_000,
        reason: 'mention',
        state: 'open',
        updatedAtMs: NOW_MS
      }
    ]
  })
  await app.open('today')
  await app.capture('teams-reply')
  await app.pop(
    'teams-drawer',
    page.locator('[data-section="reply"]').getByRole('button', { name: /General 1/ })
  )
})

test('empty', async ({ app }) => {
  const { page } = app
  const none = (data: unknown[] | { items: unknown[] }): void => {
    if (Array.isArray(data)) data.length = 0
    else data.items = []
  }
  await patch(page, '/api/today', (data) => Object.assign(data, { reply: [], nextHardPoint: null }))
  for (const path of [
    DECISIONS,
    '/api/agent-runs',
    '/api/matters/item-dispatches',
    '/api/reports',
    '/api/calendar/agenda'
  ]) {
    await patch(page, path, none)
  }
  await patch(page, '/api/assistant/activity', (data) => {
    const zero = { seen: 0, tasks: 0, attached: 0 }
    Object.assign(data, { done: [], looked: { email: zero, teams: zero } })
  })
  await app.open('today')
  await app.capture('empty', { narrow: true })
})

test('partial-error', async ({ app }) => {
  await fail(app.page, '/api/agent-runs', '/api/assistant/activity', DECISIONS)
  await app.open('today')
  await app.capture('partial-error', { tall: true })
})

test('decisions-partial', async ({ app }) => {
  await patch(app.page, DECISIONS, (data) => {
    data.sources = data.sources.map((source: object, index: number) =>
      index === 0 ? { ...source, status: 'failed' } : source
    )
  })
  await app.open('today')
  await app.capture('decisions-partial')
})

test('error', async ({ app }) => {
  await fail(
    app.page,
    '/api/today',
    '/api/agent-runs',
    '/api/assistant/activity',
    '/api/calendar/agenda',
    '/api/matters/item-dispatches',
    '/api/reports',
    DECISIONS
  )
  await app.open('today')
  await app.capture('error', { narrow: true })
})
