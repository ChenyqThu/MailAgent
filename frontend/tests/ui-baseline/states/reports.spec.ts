import { test } from '../lib/test'

test('reports', async ({ app }) => {
  const { page } = app
  await app.open('reports')
  await app.capture('daily', { narrow: true })
  await app.menu('export', page.getByRole('button', { name: '导出到资料库' }))
  await app.click(page.getByRole('tab', { name: '周报' }))
  await app.capture('weekly-filter')
})
