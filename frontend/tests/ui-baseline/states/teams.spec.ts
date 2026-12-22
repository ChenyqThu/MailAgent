import { test, type App } from '../lib/test'

const openChat = async (app: App): Promise<void> => {
  await app.open('teams')
  await app.click(app.page.getByText('Ada Lin', { exact: true }))
}

test('list', async ({ app }) => {
  const { page } = app
  await app.open('teams')
  await app.capture('list', { narrow: true })
  await app.pop('channels', page.getByRole('button', { name: '频道管理' }))
  await app.click(page.getByRole('button', { name: '关闭', exact: true }))
  await app.dismiss()
  await app.click(page.getByRole('tab', { name: '待处理' }))
  await app.capture('filter-attention')
  await app.click(page.getByRole('tab', { name: '全部' }))
  await page.getByRole('searchbox', { name: /^搜索本地/ }).fill('review')
  await app.settle()
  await app.capture('search')
})

test('conversation', async ({ app }) => {
  const { page } = app
  await openChat(app)
  await app.capture('conversation', { narrow: true })
  await app.menu('members', page.getByRole('button', { name: '会话成员' }))
  await app.menu('find-in-chat', page.getByRole('button', { name: '搜索本会话消息' }))
  await app.menu('format', page.getByRole('button', { name: '格式工具栏' }))
  await app.menu('emoji', page.getByRole('button', { name: '表情符号' }))
  await app.pop('ai-write', page.getByRole('button', { name: 'AI 帮写' }))
})
