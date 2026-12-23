import type { Page } from '@playwright/test'

import { cookies, feedback, notifications, updater } from '../lib/global'
import { fail } from '../lib/patch'
import { expect, test, type App } from '../lib/test'

const BELL = /^通知中心/

async function openNotifications(app: App): Promise<void> {
  await app.open('today')
  await app.overlay(() => app.page.getByRole('button', { name: BELL }).click())
}

const noticeRow = (page: Page, title: string) =>
  page.locator('[data-notification-row]').filter({ hasText: title })

test('shell', async ({ app }) => {
  await app.open('today')
  await app.capture('shell', { shell: true })
})

test('search', async ({ app }) => {
  await app.open('today')
  await app.overlay(() => app.page.keyboard.press('Meta+k'))
  await app.capture('search')
})

test('search-query', async ({ app }) => {
  await app.open('today')
  await app.overlay(async () => {
    await app.page.keyboard.press('Meta+k')
    await app.page.keyboard.type('launch')
  })
  await app.capture('search-query')
})

test('search-tab', async ({ app }) => {
  await app.open('search')
  await app.capture('search-tab')
})

test('notifications', async ({ app }) => {
  await app.open('today')
  await app.overlay(() => app.page.getByRole('button', { name: /^通知中心/ }).click())
  await app.capture('notifications')
})

test('notifications-states', async ({ app }) => {
  const { page } = app
  await notifications(page)
  await openNotifications(app)
  await app.capture('notifications-states')
  const row = noticeRow(page, 'Mail sign-in needs attention')
  await row.hover()
  await row.getByRole('button', { name: '更多操作' }).click()
  await app.capture('notifications-row-menu')
  await page.getByRole('menuitem', { name: '稍后提醒' }).click()
  await app.settle()
  await app.capture('notifications-snooze')
})

test('notifications-history', async ({ app }) => {
  const { page } = app
  await notifications(page)
  await openNotifications(app)
  await app.click(page.getByRole('dialog').getByRole('button', { name: '更多', exact: true }))
  await app.capture('notifications-menu')
  await app.click(page.getByRole('menuitem', { name: '看已处理的' }))
  await app.capture('notifications-history')
})

test('notifications-empty', async ({ app }) => {
  await notifications(app.page, { empty: true })
  await openNotifications(app)
  await app.capture('notifications-empty')
})

test('notifications-failed', async ({ app }) => {
  await fail(app.page, '/api/notifications')
  await openNotifications(app)
  await app.capture('notifications-failed')
})

const openFeedback = async (app: App): Promise<void> => {
  await app.open('settings')
  await app.overlay(() => app.page.getByRole('button', { name: '发送反馈' }).click())
}

const IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

test('feedback', async ({ app }) => {
  const { page } = app
  await feedback(page)
  await openFeedback(app)
  await app.capture('feedback-form', { narrow: true })
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '标题' }).fill('列表滚动时跳了一下')
  await dialog
    .getByRole('textbox', { name: '详细说明' })
    .fill('打开收件箱，快速往下滚。\n第三屏开始跳。')
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: IMAGE })
  await app.settle()
  await app.capture('feedback-filled')
  const diagnostics = dialog.getByRole('checkbox')
  if ((await diagnostics.getAttribute('aria-checked')) !== 'true') await diagnostics.click()
  await app.click(dialog.getByRole('button', { name: '下一步' }))
  await app.capture('feedback-confirm')
  await app.click(dialog.getByRole('button', { name: '发送' }))
  await app.capture('feedback-done')
})

test('feedback-suggestion', async ({ app }) => {
  const { page } = app
  await feedback(page, { submit: 'FAIL', diagnostics: 'NEVER' })
  await openFeedback(app)
  const dialog = page.getByRole('dialog')
  await dialog.getByText('建议', { exact: true }).click()
  await dialog.getByRole('textbox', { name: '标题' }).fill('想要一个深色图标')
  const diagnostics = dialog.getByRole('checkbox')
  if ((await diagnostics.getAttribute('aria-checked')) === 'true') await diagnostics.click()
  await app.capture('feedback-suggestion')
  await app.click(dialog.getByRole('button', { name: '下一步' }))
  await app.click(dialog.getByRole('button', { name: '发送' }))
  await app.capture('feedback-failed')
  await app.click(dialog.getByRole('button', { name: '返回修改' }))
  await diagnostics.click()
  await dialog.getByRole('button', { name: '下一步' }).click()
  await app.capture('feedback-packing')
})

test('banner-update', async ({ app }) => {
  await updater(app.page, 'install')
  await app.open('contacts')
  await app.capture('banner-update', { narrow: true })
})

test('banner-download', async ({ app }) => {
  await updater(app.page, 'notify')
  await app.open('contacts')
  await app.capture('banner-download')
})

test('banner-backend', async ({ app }) => {
  const { page } = app
  await app.open('contacts')
  await page.route('**/api/**', (route) => route.abort())
  await app.click(page.getByRole('button', { name: BELL }))
  await page.keyboard.press('Escape')
  // 开窗后 30 秒内不出横幅。
  await page.getByTestId('backend-status-banner').waitFor({ timeout: 60_000 })
  await app.capture('banner-backend', { narrow: true })
})

test('crash', async ({ app }) => {
  const { page } = app
  await app.open('today')
  await page.route('**/api/contacts**', (route) =>
    route.fulfill({
      json: { status: 'success', schema_version: 1, data: { items: [null] }, error: null, meta: {} }
    })
  )
  await page.evaluate(() => {
    history.pushState({}, '', '/app/contacts')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await page.getByText('这里出了点问题').waitFor()
  await app.capture('crash')
})

const openCookies = async (app: App): Promise<void> => {
  const { page } = app
  await app.open('sessions')
  await app.click(page.getByRole('button', { name: '内置浏览器' }))
  await app.click(page.getByRole('button', { name: '更多操作' }).last())
  await app.click(page.getByRole('menuitem', { name: /Cookie|登录/ }))
  await expect(page.getByTestId('browser-cookie-manager')).toBeVisible()
}

test('cookies', async ({ app }) => {
  const { page } = app
  await cookies(page)
  await openCookies(app)
  await app.capture('cookies', { narrow: true })
  const panel = page.getByTestId('browser-cookie-manager')
  await app.overlay(() => panel.getByRole('button', { name: /docs\.example\.com/ }).click())
  await app.capture('cookies-clear')
  await app.dismiss()
  await app.click(panel.getByText('从 Chrome 导入', { exact: true }))
  await app.capture('cookies-import', { narrow: true })
})

test('cookies-empty', async ({ app }) => {
  await cookies(app.page, { stored: 'async () => ({ domains: [], total_cookies: 0 })' })
  await openCookies(app)
  await app.capture('cookies-empty')
})

test('cookies-failed', async ({ app }) => {
  await cookies(app.page, { stored: 'FAIL', importable: 'NEVER' })
  await openCookies(app)
  await app.capture('cookies-failed')
  await app.page
    .getByTestId('browser-cookie-manager')
    .getByText('从 Chrome 导入', { exact: true })
    .click()
  await app.capture('cookies-loading')
})

test('shortcuts-filter', async ({ app }) => {
  const { page } = app
  await app.open('today')
  await app.overlay(() => page.keyboard.press('?'))
  await page.keyboard.type('邮件')
  await app.capture('shortcuts-filter')
  await page.keyboard.type('没有这一条')
  await app.capture('shortcuts-none')
})

test('shortcuts', async ({ app }) => {
  await app.open('today')
  await app.overlay(() => app.page.keyboard.press('?'))
  await app.capture('shortcuts')
})
