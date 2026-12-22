import { test } from '../lib/test'

test('contacts', async ({ app }) => {
  const { page } = app
  await app.open('contacts')
  await app.capture('list-detail', { narrow: true, tall: true })
  await app.menu('group-menu', page.getByRole('button', { name: '分组' }))
  await app.menu('sort-menu', page.getByRole('button', { name: '排序' }))
  // 页头和邮箱地址行各有一个「更多操作」。
  await app.menu('detail-more', page.getByRole('button', { name: '更多操作' }).first())
  await app.menu('email-more', page.getByRole('button', { name: '更多操作' }).last())
})

test('dialogs', async ({ app }) => {
  const { page } = app
  await app.open('contacts')
  await app.menu('governance', page.getByRole('button', { name: /^Agent/ }))
  await app.menu('pick-manager', page.getByRole('button', { name: '指定上级' }))
  await app.pop('edit-role', page.getByRole('button', { name: 'Engineer', exact: true }))
})
