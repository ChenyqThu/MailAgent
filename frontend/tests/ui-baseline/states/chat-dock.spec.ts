// 邮件页的对话侧栏与浮窗，事项页、任务页的右栏。
import {
  LONG_CONVERSATION,
  cardNamed,
  ask,
  send,
  turn,
  withCardFacts,
  withConversation,
  withReplies
} from '../lib/chat'
import { test, type App } from '../lib/test'

const openDock = async (app: App, mode: 'floating' | 'sidebar'): Promise<void> => {
  await app.page.addInitScript(
    (value) => localStorage.setItem('mailagent.chat.dockMode', value),
    mode
  )
  await app.open('?view=inbox')
  await app.click(app.page.locator('[data-ask-ai]'))
}

const dock = (app: App): ReturnType<App['page']['locator']> => app.page.locator('[data-chat-dock]')

const pickSession = async (app: App): Promise<void> => {
  await app.click(dock(app).getByRole('button', { name: '历史对话' }))
  await app.click(app.page.getByText('Plan the launch week', { exact: true }).last())
}

for (const mode of ['sidebar', 'floating'] as const) {
  test(`${mode}-empty`, async ({ app }) => {
    await openDock(app, mode)
    await app.capture(`${mode}-empty`, { narrow: true })
  })

  test(`${mode}-conversation`, async ({ app }) => {
    await withConversation(app.page, LONG_CONVERSATION)
    await openDock(app, mode)
    await pickSession(app)
    await app.capture(`${mode}-conversation`, { narrow: true })
  })

  test(`${mode}-approval`, async ({ app }) => {
    const card = cardNamed('send-mail')
    await withCardFacts(app.page)
    await withReplies(app.page, [turn(ask(card))])
    await openDock(app, mode)
    await pickSession(app)
    await send(app)
    await app.capture(`${mode}-approval`, { narrow: true })
  })
}

test('sidebar-menus', async ({ app }) => {
  await openDock(app, 'sidebar')
  await app.overlay(() => dock(app).getByRole('button', { name: '历史对话' }).click())
  await app.capture('history')
  await app.dismiss(1)
  await app.overlay(() => dock(app).getByRole('button', { name: '切换显示模式' }).click())
  await app.capture('mode-menu')
})

test('matters-column', async ({ app }) => {
  const { page } = app
  await app.open('matters')
  await app.click(page.getByRole('button', { name: /^Launch v2 onboarding/ }))
  if (!(await dock(app).isVisible())) await app.click(page.locator('[data-ask-ai]'))
  await app.capture('matters-column', { narrow: true })
  // 窄窗默认收起右栏，点开是盖在正文上的。
  await page.setViewportSize({ width: 940, height: 900 })
  await app.settle()
  await app.click(page.locator('[data-ask-ai]'))
  await app.capture('matters-column-open@940')
})

test('tasks-column', async ({ app }) => {
  await app.open('tasks')
  if (!(await dock(app).isVisible())) await app.click(app.page.locator('[data-ask-ai]'))
  await app.capture('tasks-column', { narrow: true })
})
