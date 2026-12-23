// 回复进行中、排队、停止、出错，以及引擎连不上时的提示。
import {
  cardNamed,
  call,
  openSession,
  say,
  send,
  think,
  turn,
  unfinished,
  withReplies
} from '../lib/chat'
import { APP_URL, NOW_MS } from '../lib/constants'
import { patch } from '../lib/patch'
import { test, type App } from '../lib/test'

const SEARCH = { ...cardNamed('web-search'), tool: 'email_search', input: { query: 'launch' } }

const sendWith = async (app: App, ...replies: Parameters<typeof withReplies>[1]): Promise<void> => {
  await withReplies(app.page, replies)
  await openSession(app)
  await send(app)
}

const answer = async (app: App, pathname: string, json: object, status = 200): Promise<void> => {
  const origin = new URL(APP_URL).origin
  await app.page.route(
    (url) => url.origin === origin && url.pathname === pathname,
    (route) => route.fulfill({ status, json })
  )
}

test('waiting', async ({ app }) => {
  await sendWith(app, unfinished())
  await app.capture('waiting')
})

test('replying', async ({ app }) => {
  await sendWith(
    app,
    unfinished(
      think('先找和上线有关的邮件。'),
      call(SEARCH),
      say('找到了四封相关邮件，正在读合同那一封')
    )
  )
  await app.capture('replying', { narrow: true })
  await app.click(app.page.getByRole('button', { name: '停止回复' }))
  await app.capture('stopped')
})

test('queued', async ({ app }) => {
  await patch(app.page, '/api/chat/config', (config: { chatQueuedInputEnabled: boolean }) => {
    config.chatQueuedInputEnabled = true
  })
  const queued = (id: number, content: string, status: string): object => ({
    id,
    sessionId: 1,
    content,
    status,
    createdAt: NOW_MS - 60_000,
    updatedAt: NOW_MS - 60_000
  })
  await answer(app, '/api/ai/queued-input', {
    items: [
      queued(1, '顺便把价格页的改动也列出来。', 'queued'),
      queued(
        2,
        '再补一条很长的追问：如果周四前法务还没有回复，合同续签要不要先按去年的条款走，同时把风险写进给 Grace 的邮件里？',
        'queued'
      ),
      queued(3, '清单发给谁？', 'restored')
    ]
  })
  await sendWith(app, unfinished(say('正在整理清单')))
  // 排队的几条什么时候插进来，决定列表停在哪儿：拍之前都滚到底。点过「滚动到底部」焦点就离开
  // 输入框，没点过还在，所以统一移开。
  const toBottom = async (): Promise<void> => {
    await app.settle()
    const button = app.page.getByRole('button', { name: '滚动到底部' })
    if (await button.isVisible()) await app.click(button)
    await app.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  }
  await toBottom()
  await app.capture('queued')
  await app.page.setViewportSize({ width: 940, height: 900 })
  await toBottom()
  await app.capture('queued@940')
})

test('background-run', async ({ app }) => {
  await answer(app, '/api/ai/run/active', {
    active: true,
    runId: 'run-1',
    ageMs: 42_000,
    liveStage: { stage: 'calling-tool', toolName: 'email_search' }
  })
  await openSession(app)
  await app.capture('background-run')
})

for (const [name, status, error] of [
  ['error-auth', 401, 'invalid x-api-key'],
  ['error-quota', 429, 'rate_limit: sample failure'],
  ['error-network', 502, 'fetch failed'],
  ['error-unknown', 400, 'sample failure']
] as const) {
  test(name, async ({ app }) => {
    await sendWith(app, { status, error })
    await app.capture(name)
  })
}

test('error-midway', async ({ app }) => {
  await sendWith(
    app,
    turn(say('先说结论：合同条款还没定'), [{ type: 'error', errorText: 'fetch failed' }])
  )
  await app.capture('error-midway')
})

test('gateway-down', async ({ app }) => {
  await answer(app, '/health', { status: 'down' }, 500)
  await openSession(app)
  // 连不上的提示要等健康检查重试完才出来。
  await app.page.getByRole('button', { name: '重新检查连接' }).waitFor()
  await app.capture('gateway-down')
})

test('engine-unavailable', async ({ app }) => {
  await answer(app, '/health', { status: 'down' }, 500)
  await app.open('sessions')
  await app.page.getByRole('button', { name: '重新检查连接' }).waitFor()
  await app.capture('engine-unavailable')
})
