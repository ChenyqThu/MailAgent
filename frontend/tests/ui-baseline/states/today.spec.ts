import { test } from '../lib/test'

test('today', async ({ app }) => {
  const main = app.page.getByRole('main')
  await app.open('today')
  await app.capture('today', { narrow: true, tall: true })
  await app.menu('reply-row-menu', main.getByRole('button', { name: '待回邮件操作' }))
  await app.pop('quick-add', main.getByRole('button', { name: '快速添加' }))
})
