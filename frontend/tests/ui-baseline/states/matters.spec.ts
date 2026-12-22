import { test, type App } from '../lib/test'

const openDetail = async (app: App): Promise<void> => {
  await app.open('matters')
  await app.click(app.page.getByRole('button', { name: /^Launch v2 onboarding/ }))
  // 页签下划线在页签切过一次后才一定量得到，首次打开时偶尔缺失。
  await app.click(app.page.getByRole('tab', { name: '进展' }))
  await app.click(app.page.getByRole('tab', { name: '状态' }))
}

test('list', async ({ app }) => {
  const { page } = app
  await app.open('matters')
  await app.capture('dashboard', { narrow: true })
  const row = page.getByText('Vendor contract renewal', { exact: true })
  await app.menu('row-menu', row, 'right')
  await app.drill('row-status', row, page.getByRole('menuitem', { name: /^改状态/ }), 'right')
  const filter = page.getByRole('button', { name: '筛选' })
  await app.menu('filter-menu', filter)
  for (const [name, item] of [
    ['filter-status', /^状态/],
    ['filter-priority', /^优先级/],
    ['filter-tags', /^标签/],
    ['filter-scope', /^范围/],
    ['filter-view', /^显示方式/]
  ] as const) {
    await app.drill(name, filter, page.getByRole('menuitem', { name: item }))
  }
})

test('new', async ({ app }) => {
  const { page } = app
  await app.open('matters')
  await app.pop('new', page.getByRole('button', { name: '新建事项' }))
  await app.sub('new-type', page.getByRole('combobox', { name: '类型' }))
})

test('detail', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  await app.capture('detail-status', { narrow: true, tall: true })
  for (const [name, button] of [
    ['detail-more', '更多'],
    ['detail-type', '事项类型'],
    ['detail-state', '事项状态'],
    ['detail-health', '事项健康度'],
    ['detail-priority', '事项优先级'],
    ['detail-due', /^截止/],
    ['detail-waiting', /^等待 /],
    ['detail-agent', /^跟进 Agent/],
    ['detail-add-tag', '标签'],
    ['item-assign', '派给 Agent'],
    ['item-depends', /^前置任务/]
  ] as const) {
    await app.menu(name, page.getByRole('button', { name: button, exact: true }))
  }
})

test('detail-tabs', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  await app.click(page.getByRole('tab', { name: /^上下文/ }))
  await app.capture('detail-context', { tall: true })
  await app.click(page.getByRole('tab', { name: '进展' }))
  await app.capture('detail-progress', { tall: true })
  await app.click(page.getByRole('tab', { name: /^运行/ }))
  await app.capture('detail-runs', { tall: true })
})

test('review', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  await app.click(page.getByRole('button', { name: '逐项看' }))
  await app.capture('review', { tall: true })
})
