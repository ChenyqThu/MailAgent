import { test, type App } from '../lib/test'

const openSession = async (app: App): Promise<void> => {
  await app.open('sessions')
  await app.click(app.page.getByText('Plan the launch week', { exact: true }))
}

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
    page.getByRole('complementary').getByRole('button', { name: '更多' })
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
