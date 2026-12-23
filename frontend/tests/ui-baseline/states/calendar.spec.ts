import type { Locator } from '@playwright/test'

import {
  RECURRING,
  withBusyCalendar,
  withCrowdedCalendar,
  withEmptyCalendar,
  withInvite,
  withRecurring,
  withSync
} from '../lib/calendar'
import { fail } from '../lib/patch'
import { expect, test, type App } from '../lib/test'

const week = async (app: App): Promise<void> => app.open('admin/calendar?view=week')

for (const [name, view] of [
  ['day', 'today'],
  ['week', 'week'],
  ['month', 'month']
]) {
  test(name, async ({ app }) => {
    await app.open(`admin/calendar?view=${view}`)
    await app.capture(name, { narrow: true })
  })
}

test('agenda', async ({ app }) => {
  await app.open('admin/calendar?view=agenda')
  await app.capture('agenda')
})

test('recurring', async ({ app }) => {
  await app.open('admin/calendar?view=recurring')
  // 扫描走桌面 IPC，不算网络请求，要另外等它停在失败。
  await app.page.getByRole('button', { name: '重新加载' }).waitFor()
  await app.capture('recurring')
})

test('toolbar', async ({ app }) => {
  const { page } = app
  const main = page.getByRole('main')
  await week(app)
  await app.menu('view-menu', main.getByRole('button', { name: '周', exact: true }))
  await app.menu('calendar-filter', main.getByRole('button', { name: '全部日历' }))
  await app.menu('more-menu', main.getByRole('button', { name: '更多', exact: true }))
  await app.menu('date-picker', main.getByRole('button', { name: /\d\/\d+ – \d\/\d+/ }))
  await app.menu('sync-details', main.getByRole('button', { name: '同步详情' }))
})

test('new', async ({ app }) => {
  await week(app)
  await app.pop('new', app.page.getByRole('button', { name: '新建日程' }))
})

test('event', async ({ app }) => {
  await week(app)
  await app.pop('event', app.page.getByRole('button', { name: /^1:1 with Ada/ }))
})

const event = (app: App, name: string): Locator =>
  app.page.getByRole('main').getByRole('button', { name }).first()

const openEvent = async (app: App, name: string, state: string, view = 'week'): Promise<void> => {
  await withBusyCalendar(app.page)
  await app.open(`admin/calendar?view=${view}`)
  await app.pop(state, event(app, name))
}

/** 日、周视图里任何两张卡片都不重叠；页面里量真实的矩形。 */
const expectNoOverlap = async (app: App): Promise<void> => {
  const overlaps = await app.page.evaluate(() =>
    Array.from(document.querySelectorAll('.day-col')).flatMap((col) => {
      const cards = Array.from(col.querySelectorAll('.evt'), (el) => ({
        name: el.getAttribute('aria-label'),
        box: el.getBoundingClientRect()
      }))
      return cards.flatMap((a, i) =>
        cards
          .slice(i + 1)
          .filter(
            (b) =>
              a.box.left < b.box.right - 0.5 &&
              b.box.left < a.box.right - 0.5 &&
              a.box.top < b.box.bottom - 0.5 &&
              b.box.top < a.box.bottom - 0.5
          )
          .map((b) => `${a.name} × ${b.name}`)
      )
    })
  )
  expect(overlaps).toEqual([])
}

/** 提示条停留时长不固定，截图前先关掉。 */
const clearToasts = async (app: App): Promise<void> => {
  const close = app.page.locator('[data-toast-id]').getByRole('button', { name: '关闭提示' })
  while (await close.count()) await close.first().click()
  await app.settle()
}

// 全天、跨天、暂定、已拒绝、已取消、重点、重叠、Agent 排程都在这几张里。
for (const [name, view] of [
  ['busy-day', 'today'],
  ['busy-week', 'week'],
  ['busy-month', 'month'],
  ['busy-agenda', 'agenda']
]) {
  test(name, async ({ app }) => {
    await withBusyCalendar(app.page)
    await withSync(app.page, null)
    await app.open(`admin/calendar?view=${view}`)
    await expectNoOverlap(app)
    await app.capture(name, { narrow: true })
  })
}

for (const view of ['week', 'month', 'agenda']) {
  test(`selected-${view}`, async ({ app }) => {
    await withBusyCalendar(app.page)
    await app.open(`admin/calendar?view=${view}`)
    await app.page.keyboard.press('j')
    await app.capture(`selected-${view}`)
  })
}

test('month-more', async ({ app }) => {
  await withBusyCalendar(app.page)
  await app.open('admin/calendar?view=month')
  await app.pop('month-more', app.page.getByRole('button', { name: /^还有 \d+ 项$/ }))
})

for (const [name, view] of [
  ['crowd-day', 'today'],
  ['crowd-week', 'week'],
  ['crowd-month', 'month']
]) {
  test(name, async ({ app }) => {
    await withCrowdedCalendar(app.page)
    await app.open(`admin/calendar?view=${view}`)
    await expectNoOverlap(app)
    await app.capture(name, { narrow: true })
    await app.page.setViewportSize({ width: 940, height: 900 })
    await app.settle()
    await expectNoOverlap(app)
  })
}

test('crowd-more', async ({ app }) => {
  const { page } = app
  await withCrowdedCalendar(page)
  await week(app)
  await app.click(page.getByRole('main').getByRole('button', { name: '还有 3 项' }))
  await app.capture('crowd-all-day')
  await app.click(page.getByRole('button', { name: '收起' }))
  // 11 点开始的五场里最先结束的那场收在「+4」里，选中它，色条画在「+4」上。
  await page.keyboard.press('j')
  await app.capture('crowd-selected')
  await app.pop('crowd-more', page.locator('.evt.is-fold.is-selected'))
  // 点一条：浮层收起，详情打开。
  await app.click(page.locator('.more-pop').getByRole('button', { name: /Support rota/ }))
  await expect(page.locator('.more-pop')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Support rota' })).toBeVisible()
})

test('legend', async ({ app }) => {
  await week(app)
  await app.page.getByRole('button', { name: '日程状态图例' }).focus()
  // 基准环境藏起了所有悬停提示，图例单独放出来。
  await app.page
    .locator('[role="tooltip"]')
    .filter({ hasText: '空心描边' })
    .evaluate((tip: HTMLElement) => tip.style.setProperty('display', 'block', 'important'))
  await app.capture('legend')
})

test('hidden', async ({ app }) => {
  await week(app)
  for (const name of [/^邮箱日历/, /^事项日历/, /^Agent 日历/]) {
    await app.click(app.page.getByRole('checkbox', { name }))
  }
  await app.capture('hidden', { narrow: true })
})

for (const view of ['week', 'month', 'agenda']) {
  test(`empty-${view}`, async ({ app }) => {
    await withEmptyCalendar(app.page)
    await withSync(app.page, null)
    await app.open(`admin/calendar?view=${view}`)
    await app.capture(`empty-${view}`)
  })
}

for (const [name, error] of [
  ['sync-failed', 'connection refused'],
  ['sync-auth', '401 Unauthorized']
] as const) {
  test(name, async ({ app }) => {
    await withEmptyCalendar(app.page)
    await withSync(app.page, error)
    await week(app)
    await app.capture(name, { narrow: true })
    await app.click(app.page.getByRole('button', { name: '同步详情' }))
    await app.capture(`${name}-details`)
  })
}

test('never-synced', async ({ app }) => {
  await withEmptyCalendar(app.page)
  await week(app)
  await app.capture('never-synced')
})

for (const view of ['week', 'agenda']) {
  test(`load-failed-${view}`, async ({ app }) => {
    await fail(app.page, '/api/calendar/agenda', '/api/calendar/events', '/api/calendar/names')
    await app.open(`admin/calendar?view=${view}`)
    await app.page.getByText('日历数据加载失败').first().waitFor()
    await app.capture(`load-failed-${view}`)
  })
}

test('stale', async ({ app }) => {
  await week(app)
  await fail(app.page, '/api/calendar/agenda')
  await app.page.getByRole('main').getByRole('button', { name: '同步', exact: true }).click()
  await app.page.getByText(/刷新失败/).waitFor()
  await clearToasts(app)
  await app.capture('stale')
})

test('recurring-list', async ({ app }) => {
  await withRecurring(app.page, RECURRING)
  await app.open('admin/calendar?view=recurring')
  await app.capture('recurring-list', { narrow: true })
})

test('recurring-empty', async ({ app }) => {
  await withRecurring(app.page, [])
  await app.open('admin/calendar?view=recurring')
  await app.capture('recurring-empty')
})

for (const [state, name] of [
  ['event-own', 'Roadmap draft'],
  ['event-series', 'Weekly planning'],
  ['event-tentative', 'Vendor demo'],
  ['event-declined', 'Pricing review'],
  ['event-all-day', 'Design sprint'],
  ['event-multi-day', 'Partner visit'],
  ['event-agent', 'Release helper'],
  ['event-matter', 'Demo lab budget']
]) {
  test(state, async ({ app }) => {
    await openEvent(app, name, state)
  })
}

test('event-needs-reply', async ({ app }) => {
  await openEvent(app, 'Launch sync', 'event-needs-reply')
  await app.sub(
    'event-details',
    app.page.getByRole('dialog').getByRole('button', { name: '技术详情' })
  )
})

test('event-narrow', async ({ app }) => {
  await withBusyCalendar(app.page)
  await week(app)
  await app.overlay(() => event(app, 'Vendor demo').click())
  await app.capture('event-narrow', { narrow: true })
})

test('event-failed', async ({ app }) => {
  await fail(app.page, '/api/calendar/events/by-uid')
  await week(app)
  await app.overlay(() => event(app, '1:1 with Ada').click())
  await app.page.getByText('没读到描述和重复规则').waitFor()
  await app.capture('event-failed')
})

test('event-teams', async ({ app }) => {
  await week(app)
  await app.pop('event-teams', event(app, 'Lab tour'))
  await app.sub('event-teams-chat', app.page.getByRole('button', { name: '打开会议聊天' }))
})

test('event-teams-link', async ({ app }) => {
  await week(app)
  await app.overlay(() => event(app, '1:1 with Ada').click())
  await app.sub('event-teams-link', app.page.getByRole('button', { name: '关联 Teams 聊天' }))
})

test('scope', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  await app.overlay(() => event(app, 'Weekly planning').click())
  await app.sub('scope-delete', page.getByRole('button', { name: '删除…' }))
  await page.keyboard.press('Escape')
  await app.settle()
  await app.sub('edit-series', page.getByRole('button', { name: '编辑' }))
  await page.getByRole('textbox', { name: '标题' }).fill('Weekly planning (new)')
  await app.sub('scope-save', page.getByRole('button', { name: '保存', exact: true }))
})

test('edit-locked-rule', async ({ app }) => {
  await withBusyCalendar(app.page)
  await week(app)
  await app.overlay(() => event(app, 'Metrics review').click())
  await app.sub('edit-locked-rule', app.page.getByRole('button', { name: '编辑' }))
})

test('form', async ({ app }) => {
  const { page } = app
  const form = page.getByRole('dialog', { name: '新建日程' })
  const open = (): Promise<void> => app.page.getByRole('button', { name: '新建日程' }).click()
  await week(app)
  await app.overlay(open)
  await app.click(form.getByRole('button', { name: '创建' }))
  await app.capture('form-invalid')
  await form.getByRole('textbox', { name: '标题' }).fill('Launch dry run')
  for (const [name, option] of [
    ['重复', '周'],
    ['结束方式', '次数后结束']
  ]) {
    await app.click(form.getByRole('combobox', { name }))
    await app.click(page.getByRole('option', { name: option }))
  }
  await form.getByRole('textbox', { name: '地点' }).fill('Room 2')
  const people = form.getByRole('combobox', { name: '与会者' })
  await people.fill('ada')
  await app.settle()
  await app.capture('form-suggest')
  await people.press('Enter')
  await people.fill('guest@example.com')
  await people.press('Enter')
  await form.getByRole('textbox', { name: '描述' }).fill('Bring the checklist.')
  await app.settle()
  await app.capture('form-filled', { narrow: true })
  await app.dismiss()
  await clearToasts(app)
  await app.overlay(open)
  await app.capture('form-draft')
  await app.click(form.getByRole('checkbox', { name: '全天' }))
  await app.capture('form-all-day')
})

/** 邮件详情里的会议邀请卡片。 */
test('invite', async ({ app }) => {
  await withInvite(app.page)
  await app.open('?view=inbox')
  await app.click(app.page.getByText('Q2 launch checklist', { exact: true }))
  await app.capture('invite', { narrow: true })
})
