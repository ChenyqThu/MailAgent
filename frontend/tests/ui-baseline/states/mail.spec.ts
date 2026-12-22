import { test, type App } from '../lib/test'

const inbox = async (app: App): Promise<void> => app.open('?view=inbox')

const openThread = async (app: App): Promise<void> => {
  await inbox(app)
  await app.click(app.page.getByText('Q2 launch checklist', { exact: true }))
}

test('list', async ({ app }) => {
  const { page } = app
  await inbox(app)
  await app.capture('list', { narrow: true })
  await app.menu('folder-menu', page.getByRole('button', { name: /切换文件夹/ }))
  await app.click(page.getByRole('tab', { name: '其他' }))
  await app.capture('list-other')
})

test('filter-menu', async ({ app }) => {
  const { page } = app
  await inbox(app)
  const filter = page.getByRole('button', { name: '筛选邮件' })
  await app.menu('filter-menu', filter)
  for (const [name, item] of [
    ['filter-flag', '旗标'],
    ['filter-priority', '优先级'],
    ['filter-category', '类别']
  ]) {
    await app.drill(name, filter, page.getByRole('menuitem', { name: item }))
  }
})

test('row-menu', async ({ app }) => {
  const { page } = app
  await inbox(app)
  const row = page.getByText('Weekly sync notes', { exact: true })
  await app.menu('row-menu', row, 'right')
  await app.drill('row-move', row, page.getByRole('menuitem', { name: '移到…' }), 'right')
})

test('batch', async ({ app }) => {
  const { page } = app
  await inbox(app)
  await app.click(page.getByRole('button', { name: '进入批量模式' }))
  await app.click(page.getByText('Weekly sync notes', { exact: true }))
  await app.click(page.getByText('API rate limit question', { exact: true }))
  await app.capture('batch', { narrow: true })
  await app.menu('batch-more', page.getByRole('button', { name: '更多', exact: true }))
  await app.click(page.getByRole('button', { name: /^选择已加载的/ }))
  await app.pop('batch-move', page.getByRole('button', { name: '移到…' }))
})

test('detail', async ({ app }) => {
  const { page } = app
  const main = page.getByRole('main')
  await openThread(app)
  await app.capture('detail', { narrow: true, tall: true })
  await app.menu('detail-more', main.getByRole('button', { name: '更多', exact: true }))
  await app.menu('detail-reply-menu', main.getByRole('button', { name: '选择回复方式' }))
  await app.menu('attachment-menu', main.getByRole('button', { name: 'budget.csv 的更多操作' }))
  await app.click(main.getByRole('button', { name: /^更多属性/ }))
  await app.capture('detail-properties')
})

test('reply', async ({ app }) => {
  const { page } = app
  await openThread(app)
  await app.click(page.getByRole('main').getByRole('button', { name: '回复', exact: true }))
  await app.capture('reply', { narrow: true })
  await app.menu('reply-mode', page.getByRole('button', { name: /^回复方式/ }))
})

test('compose', async ({ app }) => {
  const { page } = app
  await inbox(app)
  await app.pop('compose', page.getByRole('button', { name: '写邮件' }))
  // 写信窗口里用点「主题」框收起菜单；按 Esc 会把整个窗口关掉。
  const subject = page.getByRole('textbox', { name: '主题' })
  await app.sub('compose-format', page.getByRole('button', { name: '更多格式' }))
  await app.click(subject)
  await app.sub('compose-importance', page.getByRole('button', { name: /^重要性/ }))
  await app.click(subject)
  await app.click(page.getByRole('button', { name: '抄送' }))
  await app.click(page.getByRole('button', { name: '密送' }))
  await app.capture('compose-cc-bcc', { narrow: true })
  await app.sub('compose-library', page.getByRole('button', { name: '从资料库选附件' }))
})

for (const view of ['drafts', 'outbox', 'flagged', 'all']) {
  test(`view-${view}`, async ({ app }) => {
    await app.open(`?view=${view}`)
    await app.capture(`view-${view}`)
  })
}
