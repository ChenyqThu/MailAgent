// 审批卡的后续状态：填拒绝理由、已批准、已拒绝、过期或失效，以及回到会话时的待批卡。
import {
  ask,
  cardNamed,
  openSession,
  ran,
  refused,
  say,
  send,
  turn,
  withCardFacts,
  withPausedSession,
  withReplies,
  withSendGate,
  type Card
} from '../lib/chat'
import { NOW_MS } from '../lib/constants'
import { expect, test, type App } from '../lib/test'

const pendingTurn = async (app: App, card: Card, ...after: ReturnType<typeof turn>[]) => {
  await withCardFacts(app.page)
  await withReplies(app.page, [turn(ask(card)), ...after])
  await openSession(app)
  await send(app)
}

/** 停在对话最下面，别让输入框盖住刚展开的部分。 */
const toBottom = async (app: App): Promise<void> => {
  const button = app.page.getByRole('button', { name: '滚动到底部' })
  if (await button.isVisible()) await app.click(button)
}

for (const name of [
  'send-mail',
  'send-teams',
  'calendar-reschedule',
  'run-command',
  'library-write'
]) {
  const card = cardNamed(name)

  test(`${name}-approve`, async ({ app }) => {
    await pendingTurn(app, card, turn(ran(card), say('已经处理好了。')))
    // 批准按钮出现 400ms 内的点击不算数，页面时钟是停住的，拨过去。
    await app.page.clock.setFixedTime(NOW_MS + 1000)
    await app.click(app.page.locator('[data-approval-approve]'))
    await expect(app.page.locator('[data-approval-approve]')).toHaveCount(0)
    await app.capture(`${name}-approved`)
  })

  test(`${name}-reject`, async ({ app }) => {
    await pendingTurn(app, card, turn(refused(), say('好的，先不执行。')))
    const reject = app.page.locator('[data-approval-reject]')
    await app.click(reject)
    await app.page.keyboard.type('收件人和时间还要再确认一下。')
    await toBottom(app)
    await app.capture(`${name}-reject-reason`)
    await app.click(reject)
    await app.capture(`${name}-rejected`)
  })
}

test('send-mail-edited', async ({ app }) => {
  await pendingTurn(app, cardNamed('send-mail'))
  await app.page
    .locator('[data-approval-card]')
    .locator('input[type="text"], input:not([type])')
    .last()
    .fill('Q2 launch checklist (updated)')
  await app.capture('send-mail-edited')
})

for (const [name, grantable, expiresInMs] of [
  ['countdown', true, 120_000],
  ['expired', false, 0]
] as const) {
  test(`send-mail-${name}`, async ({ app }) => {
    await withSendGate(app.page, grantable, expiresInMs)
    await pendingTurn(app, cardNamed('send-mail'))
    await app.capture(`send-mail-${name}`)
  })
}

test('deck', async ({ app }) => {
  await withCardFacts(app.page)
  await withReplies(app.page, [
    turn(
      ask(cardNamed('send-mail'), 1),
      ask(cardNamed('calendar-reschedule'), 2),
      ask(cardNamed('library-write'), 3)
    )
  ])
  await openSession(app)
  await send(app)
  await app.capture('deck', { narrow: true })
  await app.click(app.page.getByTestId('inspector-toggle-pill'))
  await app.capture('deck-workspace-closed', { narrow: true })
})

test('record', async ({ app }) => {
  const { page } = app
  await withPausedSession(page, cardNamed('send-mail'))
  await openSession(app)
  await app.capture('record-pending', { narrow: true, tall: true })
  await app.click(page.getByRole('button', { name: '编辑参数' }))
  await app.capture('record-edit', { tall: true })
  await app.click(page.locator('[data-approval-reject]'))
  await toBottom(app)
  await app.capture('record-reject-reason')
})

for (const [name, pending] of [
  ['record-expired', null],
  ['record-check-failed', 'error']
] as const) {
  test(name, async ({ app }) => {
    await withPausedSession(app.page, pending)
    await openSession(app)
    await app.capture(name)
  })
}
