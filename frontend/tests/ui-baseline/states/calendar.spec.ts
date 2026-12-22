import { test, type App } from '../lib/test'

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

for (const view of ['agenda', 'recurring']) {
  test(view, async ({ app }) => {
    await app.open(`admin/calendar?view=${view}`)
    await app.capture(view)
  })
}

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
