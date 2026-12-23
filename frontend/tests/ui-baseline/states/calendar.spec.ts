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
import { expect, test, WIDE, type App } from '../lib/test'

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
  await app.menu('date-picker', main.getByRole('button', { name: /\d 日 – / }))
  await app.menu('info', main.getByRole('button', { name: '图例和同步详情' }))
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
  await app.click(page.getByRole('button', { name: '收起', exact: true }))
  // 11 点开始的五场里最先结束的那场收在「+3」里，选中它，色条画在「+3」上。
  await page.keyboard.press('j')
  await app.capture('crowd-selected')
  await app.pop('crowd-more', page.locator('.evt.is-fold.is-selected'))
  // 点一条：浮层收起，详情打开。
  await app.click(page.locator('.more-pop').getByRole('button', { name: /Support rota/ }))
  await expect(page.locator('.more-pop')).toHaveCount(0)
  await expect(detail(app, 'Support rota')).toBeVisible()
})

const NARROW = { width: 940, height: 900 }

/** 日、周视图里某一列某个时刻的位置；day 从 0 数，hour 可以带小数。 */
const slot = async (app: App, day: number, hour: number): Promise<{ x: number; y: number }> => {
  const box = await app.page.locator('.day-col').nth(day).boundingBox()
  if (!box) throw new Error(`第 ${day} 列不在页面上`)
  return { x: box.x + box.width / 2, y: box.y + (box.height * hour) / 24 }
}

/** 从 from 按住拖到 to，不松手。 */
const press = async (
  app: App,
  from: { x: number; y: number },
  to: { x: number; y: number }
): Promise<void> => {
  const { mouse } = app.page
  await mouse.move(from.x, from.y)
  await mouse.down()
  await mouse.move(to.x, to.y, { steps: 8 })
}

/** 在网格空白处拖出一段，不松手。 */
const drawRange = async (app: App, day: number, from: number, to: number): Promise<void> =>
  press(app, await slot(app, day, from + 0.05), await slot(app, day, to - 0.05))

/** 按住一张卡片拖过几列、几个小时，不松手。 */
const dragCard = async (app: App, name: string, days: number, hours: number): Promise<void> => {
  const card = await event(app, name).boundingBox()
  if (!card) throw new Error(`${name} 不在页面上`)
  const [a, b] = [await slot(app, 0, 0), await slot(app, 1, 1)]
  const from = { x: card.x + 12, y: card.y + 8 }
  await press(app, from, {
    x: from.x + (b.x - a.x) * days,
    y: from.y + (b.y - a.y) * hours
  })
}

const isEvents = (url: string): boolean => new URL(url).pathname === '/api/calendar/events'

/** 右边的日程详情。 */
const detail = (app: App, title?: string): Locator => {
  const panel = app.page.getByRole('complementary', { name: '日程详情' })
  return title ? panel.filter({ has: app.page.getByRole('heading', { name: title }) }) : panel
}
const quickCreate = (app: App): Locator => app.page.getByRole('dialog', { name: '新建日程' })
const toast = (app: App, text: string | RegExp): Locator =>
  app.page.locator('[data-toast-id]').filter({ hasText: text })

for (const [size, viewport] of [
  ['', WIDE],
  ['-narrow', NARROW]
] as const) {
  test(`draw${size}`, async ({ app }) => {
    const { page } = app
    await page.setViewportSize(viewport)
    await withBusyCalendar(page)
    await week(app)
    await drawRange(app, 1, 14, 15.5)
    await expect(page.locator('.evt-draft')).toHaveText('14:00 – 15:30')
    await app.capture(`draw${size}`, { dragging: true })
    await app.overlay(() => page.mouse.up())
    await app.capture(`quick-create${size}`)
  })

  test(`move${size}`, async ({ app }) => {
    const { page } = app
    await page.setViewportSize(viewport)
    await withBusyCalendar(page)
    await week(app)
    await dragCard(app, 'Roadmap draft', 0, -2.75)
    await expect(page.locator('.evt.is-moving')).toContainText('12:15 – 13:15')
    await app.capture(`move-time${size}`, { dragging: true })
    const to = await slot(app, 4, 18.4)
    await page.mouse.move(to.x, to.y, { steps: 8 })
    await expect(page.locator('.evt.is-moving')).toContainText('周五')
    await expect(page.locator('.evt.is-ghost')).toHaveCount(1)
    await app.capture(`move-day${size}`, { dragging: true })
    await page.mouse.up()
    await expectNoOverlap(app)
  })
}

test('draw-day', async ({ app }) => {
  await withBusyCalendar(app.page)
  await app.open('admin/calendar?view=today')
  const { x, y } = await slot(app, 0, 19.2)
  await app.overlay(() => app.page.mouse.dblclick(x, y))
  await expect(app.page.locator('.evt-draft')).toHaveText('19:00 – 20:00')
  await app.capture('quick-create-day')
})

test('draw-month', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await app.open('admin/calendar?view=month')
  const cell = async (i: number): Promise<{ x: number; y: number }> => {
    const box = await page.locator('.m-cell').nth(i).boundingBox()
    if (!box) throw new Error(`第 ${i} 格不在页面上`)
    return { x: box.x + box.width / 2, y: box.y + box.height - 12 }
  }
  await press(app, await cell(11), await cell(15))
  await app.capture('draw-month', { dragging: true })
  await app.overlay(() => page.mouse.up())
  await app.capture('quick-create-month')
  const created = page.waitForRequest((r) => r.method() === 'POST' && isEvents(r.url()))
  await quickCreate(app).getByRole('textbox', { name: '标题' }).fill('Offsite week')
  await page.keyboard.press('Enter')
  expect((await created).postDataJSON()).toMatchObject({
    summary: 'Offsite week',
    startIso: '2026-03-06T00:00:00Z',
    endIso: '2026-03-11T00:00:00Z',
    isAllDay: true
  })
})

test('拖出一段再创建', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  await drawRange(app, 1, 14, 15.5)
  await page.mouse.up()
  const card = quickCreate(app)
  await expect(card).toContainText('3 月 17 日 周二 14:00 – 15:30')
  await expect(card.getByRole('button', { name: '创建' })).toBeDisabled()
  const created = page.waitForRequest((r) => r.method() === 'POST' && isEvents(r.url()))
  await page.keyboard.type('Launch dry run')
  await page.keyboard.press('Enter')
  expect((await created).postDataJSON()).toMatchObject({
    summary: 'Launch dry run',
    startIso: '2026-03-17T14:00:00-07:00',
    endIso: '2026-03-17T15:30:00-07:00'
  })
  await expect(card).toHaveCount(0)
  await expect(page.locator('.evt-draft')).toHaveCount(0)
  await expect(toast(app, '已创建「Launch dry run」')).toBeVisible()
  await expect(event(app, 'Launch dry run')).toBeVisible()
})

test('新建失败时小卡片留着', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  await page.route(
    (url) => isEvents(url.href),
    (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 500,
            json: {
              status: 'error',
              schema_version: 1,
              data: null,
              error: { code: 'E_INTERNAL', message: 'sample failure' },
              meta: {}
            }
          })
        : route.fallback()
  )
  await drawRange(app, 1, 14, 15.5)
  await page.mouse.up()
  await page.keyboard.type('Launch dry run')
  await page.keyboard.press('Enter')
  await expect(toast(app, '没能创建「Launch dry run」')).toBeVisible()
  await expect(quickCreate(app).getByRole('textbox', { name: '标题' })).toHaveValue(
    'Launch dry run'
  )
})

test('放弃小卡片，写过标题就存草稿', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  // 没写标题：点别处直接收起，不留草稿。
  await drawRange(app, 1, 14, 15.5)
  await page.mouse.up()
  await expect(quickCreate(app)).toBeVisible()
  const empty = await slot(app, 6, 20)
  await page.mouse.click(empty.x, empty.y)
  await expect(quickCreate(app)).toHaveCount(0)
  await expect(page.locator('[data-toast-id]')).toHaveCount(0)

  await drawRange(app, 1, 14, 15.5)
  await page.mouse.up()
  await page.keyboard.type('Launch dry run')
  await page.keyboard.press('Escape')
  await expect(page.locator('.evt-draft')).toHaveCount(0)
  await page.locator('[data-toast-id]').getByRole('button', { name: '继续编辑' }).click()
  const form = page.getByRole('dialog', { name: '新建日程' })
  await expect(form.getByRole('textbox', { name: '标题' })).toHaveValue('Launch dry run')
  await expect(form.getByLabel('结束时间')).toHaveValue('2026-03-17T15:30')
})

test('更多选项带着已填内容打开完整表单', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  await drawRange(app, 1, 14, 15.5)
  await page.mouse.up()
  await page.keyboard.type('Launch dry run')
  await page.getByRole('button', { name: '更多选项' }).click()
  const form = page.getByRole('dialog', { name: '新建日程' })
  await expect(form.getByRole('textbox', { name: '标题' })).toHaveValue('Launch dry run')
  await expect(form.getByLabel('开始时间')).toHaveValue('2026-03-17T14:00')
  await expect(form.getByLabel('结束时间')).toHaveValue('2026-03-17T15:30')
})

test('拖动中按 Esc 什么都不变', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  await drawRange(app, 1, 14, 15.5)
  await page.keyboard.press('Escape')
  await expect(page.locator('.evt-draft')).toHaveCount(0)
  await page.mouse.up()
  await expect(quickCreate(app)).toHaveCount(0)

  const before = await event(app, 'Roadmap draft').boundingBox()
  await dragCard(app, 'Roadmap draft', 1, 1)
  await expect(page.locator('.evt.is-moving')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.evt.is-moving')).toHaveCount(0)
  expect(await event(app, 'Roadmap draft').boundingBox()).toEqual(before)
  await expect(page.locator('[data-toast-id]')).toHaveCount(0)
  await expect(detail(app)).toHaveCount(0)
})

test('详情开着时拖出新建，Esc 先关小卡片', async ({ app }) => {
  await withBusyCalendar(app.page)
  await week(app)
  await event(app, 'Roadmap draft').click()
  await expect(detail(app, 'Roadmap draft')).toBeVisible()
  await drawRange(app, 1, 18, 19)
  await app.page.mouse.up()
  await expect(quickCreate(app)).toBeVisible()
  await app.page.keyboard.press('Escape')
  await expect(quickCreate(app)).toHaveCount(0)
  await expect(detail(app, 'Roadmap draft')).toBeVisible()
  await app.page.keyboard.press('Escape')
  await expect(detail(app)).toHaveCount(0)
})

test('改期后可以撤销', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  const card = event(app, 'Roadmap draft')
  const before = await card.boundingBox()
  await dragCard(app, 'Roadmap draft', 0, -2.75)
  await page.mouse.up()
  const undo = toast(app, '已改期「Roadmap draft」')
  await expect(undo).toContainText('12:15 – 13:15')
  await expect(card).toHaveAccessibleName(/12:15/)
  await undo.getByRole('button', { name: /撤销/ }).click()
  await expect.poll(() => card.boundingBox()).toEqual(before)
  await expect(detail(app)).toHaveCount(0)
})

test('拖到另一天改期', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  await dragCard(app, 'Roadmap draft', 1, 3)
  await page.mouse.up()
  await expect(toast(app, '已改期「Roadmap draft」')).toContainText('3/19 周四 18:00 – 19:00')
  await expect(
    page
      .locator('.day-col')
      .nth(3)
      .getByRole('button', { name: /^Roadmap draft/ })
  ).toBeVisible()
  await expect(
    page
      .locator('.day-col')
      .nth(2)
      .getByRole('button', { name: /^Roadmap draft/ })
  ).toHaveCount(0)
})

test('别人组织的日程拖不动，说明原因', async ({ app }) => {
  const { page } = app
  await withBusyCalendar(page)
  await week(app)
  const before = await event(app, 'Vendor demo').boundingBox()
  await dragCard(app, 'Vendor demo', 1, 1)
  await expect(page.locator('.evt.is-moving')).toHaveCount(0)
  await page.mouse.up()
  await expect(toast(app, '只能由组织者修改')).toBeVisible()
  await expect(toast(app, '已改期')).toHaveCount(0)
  expect(await event(app, 'Vendor demo').boundingBox()).toEqual(before)
  await expect(detail(app)).toHaveCount(0)
  // 单纯点一下照常打开详情。
  await event(app, 'Vendor demo').click()
  await expect(detail(app, 'Vendor demo')).toBeVisible()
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
    await app.click(app.page.getByRole('button', { name: '图例和同步详情' }))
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

// 事项和 Agent 条目打开后，四个视图里都画成选中；收在「还有 N 项」里时标在它上面。
for (const [view, selector] of [
  ['today', '.evt'],
  ['week', '.evt'],
  ['month', '.m-evt'],
  ['agenda', '.ag-row']
]) {
  test(`打开事项和 Agent 条目后选中 ${view}`, async ({ app }) => {
    const { page } = app
    await withBusyCalendar(page)
    await app.open(`admin/calendar?view=${view}`)
    for (const src of ['matter', 'agent']) {
      const card = page.locator(`${selector}[data-src="${src}"]`).first()
      const name = await card.textContent()
      await card.click()
      await expect(page.locator('.is-selected')).toHaveCount(1)
      await expect(page.locator('.is-selected')).toHaveText(name ?? '')
      await page.keyboard.press('Escape')
      await expect(page.locator('.is-selected')).toHaveCount(0)
    }
  })
}

test('event-needs-reply', async ({ app }) => {
  await openEvent(app, 'Launch sync', 'event-needs-reply')
  await app.sub(
    'event-details',
    app.page.getByTestId('event-detail-panel').getByRole('button', { name: '技术详情' })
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
