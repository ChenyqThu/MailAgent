import type { Page } from '@playwright/test'

import { desktop, emit, value } from '../lib/desktop'
import { notifications } from '../lib/global'
import { NOW_MS } from '../lib/constants'
import { fail, patch } from '../lib/patch'
import { test, type App } from '../lib/test'

/** electron/main/tray.ts 开的窗口就是这么大。 */
const TRAY = { width: 368, height: 468 }

const openTray = (app: App): Promise<void> => app.openWindow('tray=1', TRAY)

async function openFeed(app: App, name: '待回复邮件' | '未读通知'): Promise<void> {
  await openTray(app)
  await app.click(app.page.getByRole('tab', { name: '动态' }))
  await app.click(app.page.getByRole('tab', { name: new RegExp(name) }))
}

const health = (page: Page, level: string): Promise<void> =>
  patch(page, '/api/admin/davmail-health', (data) => Object.assign(data, { enabled: true, level }))

test('tray', async ({ app }) => {
  await openTray(app)
  await app.capture('tray')
})

test('tray-replies', async ({ app }) => {
  const { page } = app
  await health(page, 'ok')
  await patch(page, '/api/today', (data) => {
    data.nextHardPoint = {
      ...data.nextHardPoint,
      title: 'Design review with the regional teams and the partner desk',
      allDay: false,
      startIso: new Date(NOW_MS + 95 * 60_000).toISOString()
    }
  })
  await openFeed(app, '待回复邮件')
  await app.capture('tray-replies')
})

test('tray-notifications', async ({ app }) => {
  const { page } = app
  await health(page, 'critical')
  await notifications(page)
  await openFeed(app, '未读通知')
  await app.capture('tray-notifications')
  await page.getByRole('button', { name: '1 小时后提醒' }).click()
  await app.capture('tray-snoozed')
})

test('tray-empty', async ({ app }) => {
  const { page } = app
  await notifications(page, { empty: true })
  await patch(page, '/api/today', (data) => Object.assign(data, { reply: [], nextHardPoint: null }))
  await openFeed(app, '未读通知')
  await app.capture('tray-empty')
})

test('tray-failed', async ({ app }) => {
  await fail(
    app.page,
    '/api/today',
    '/api/notifications',
    '/api/decisions',
    '/api/admin/davmail-health'
  )
  await openTray(app)
  await app.capture('tray-failed')
  await app.click(app.page.getByRole('tab', { name: '动态' }))
  await app.capture('tray-feed-failed')
})

const OVERLAY = { width: 1440, height: 900 }
const activity = {
  active: true,
  runId: 'run-1',
  surface: 'desktop',
  actionLabel: '点击「发送」',
  currentTarget: 'Sample Notes',
  stepCount: 4,
  startedAt: NOW_MS
}

test('overlay', async ({ app }) => {
  const { page } = app
  await desktop(page, {
    ipc: { 'computer-use:get-state': value(activity), 'computer-use:stop-active': 'NEVER' }
  })
  await app.openWindow('cuOverlay=1', OVERLAY)
  await app.capture('overlay')
  await emit(page, 'computer-use:activity-changed', {
    ...activity,
    currentTarget:
      'Quarterly planning notes for the regional launch and every partner briefing — Sample Notes',
    stepCount: 27
  })
  await app.capture('overlay-long')
  await page.getByRole('button').click()
  await app.capture('overlay-stopping')
})
