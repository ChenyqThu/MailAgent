import { test } from '../lib/test'

test('browse', async ({ app }) => {
  const { page } = app
  await app.open('library')
  await app.capture('grid', { narrow: true })
  await app.menu('sort-menu', page.getByRole('button', { name: '排序方式' }))
  await app.menu('folder-actions', page.getByRole('button', { name: '这个文件夹的操作' }))
  await app.menu('file-menu', page.getByRole('button', { name: '打开「budget.csv」' }), 'right')
  await app.menu('tree-menu', page.getByRole('treeitem', { name: /^我的文档/ }), 'right')
  await app.click(page.getByRole('tab', { name: '列表' }))
  await app.capture('list')
})

test('file', async ({ app }) => {
  const { page } = app
  await app.open('library')
  await app.click(page.getByRole('button', { name: '打开「meeting-notes.md」' }))
  await app.capture('file', { narrow: true })
  await app.menu('file-more', page.getByRole('main').getByRole('button', { name: '更多' }))
  await app.click(page.getByRole('button', { name: '查看历史' }))
  await app.capture('file-history')
})
