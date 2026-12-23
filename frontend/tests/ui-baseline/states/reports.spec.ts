import { fail } from '../lib/patch'
import { REPORT_IDS, withReports } from '../lib/reports'
import { test, type App } from '../lib/test'

const path = (id: string): string => `reports/${encodeURIComponent(id)}`

const openReport = async (app: App, id: string): Promise<void> => {
  await withReports(app.page)
  await app.open(path(id))
}

test('daily', async ({ app }) => {
  const { page } = app
  await openReport(app, REPORT_IDS.daily)
  await app.capture('daily', { narrow: true, tall: true })
  await app.menu('export', page.getByRole('button', { name: '导出到资料库' }))
  await app.menu('generate', page.getByRole('button', { name: '生成最新一期' }))
  await app.menu('more', page.getByRole('main').getByRole('button', { name: '更多', exact: true }))
})

test('row-menu', async ({ app }) => {
  await openReport(app, REPORT_IDS.daily)
  await app.menu('row-menu', app.page.locator(`[data-list-row="${REPORT_IDS.weekly}"]`), 'right')
})

test('sections', async ({ app }) => {
  const main = app.page.getByRole('main')
  await openReport(app, REPORT_IDS.daily)
  await app.click(main.getByRole('button', { name: /^已处理/ }))
  await app.capture('sections-open', { tall: true })
})

test('source', async ({ app }) => {
  const main = app.page.getByRole('main')
  await openReport(app, REPORT_IDS.daily)
  await app.pop('source', main.getByRole('button', { name: /Budget review for the demo lab/ }))
  await app.page.setViewportSize({ width: 940, height: 900 })
  await app.capture('source@940')
})

test('filter', async ({ app }) => {
  const { page } = app
  await openReport(app, REPORT_IDS.daily)
  await app.click(page.getByRole('tab', { name: '周报' }))
  await app.capture('weekly-filter')
})

for (const [name, id] of Object.entries({
  weekly: REPORT_IDS.weekly,
  monthly: REPORT_IDS.monthly,
  custom: REPORT_IDS.custom,
  failed: REPORT_IDS.failed,
  'no-content': REPORT_IDS.empty,
  generating: REPORT_IDS.generating,
  unknown: REPORT_IDS.unknown,
  blank: REPORT_IDS.blank,
  degraded: REPORT_IDS.degraded
})) {
  test(name, async ({ app }) => {
    await openReport(app, id)
    await app.capture(name, { tall: true })
  })
}

test('long', async ({ app }) => {
  await openReport(app, REPORT_IDS.long)
  await app.capture('long', { narrow: true, tall: true })
})

test('content-error', async ({ app }) => {
  await withReports(app.page)
  await fail(app.page, `/api/reports/${encodeURIComponent(REPORT_IDS.daily)}`)
  await app.open(path(REPORT_IDS.daily))
  await app.capture('content-error')
})

test('list-error', async ({ app }) => {
  await fail(app.page, '/api/reports')
  await app.open('reports')
  await app.capture('list-error')
})

test('list-empty', async ({ app }) => {
  await withReports(app.page, { empty: true })
  await app.open('reports')
  await app.capture('list-empty', { narrow: true })
})
