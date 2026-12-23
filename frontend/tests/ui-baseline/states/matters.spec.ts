import { test, type App } from '../lib/test'

const openDetail = async (app: App): Promise<void> => {
  await app.open('matters')
  await app.click(app.page.getByRole('button', { name: /^Launch v2 onboarding/ }))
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
  await app.capture('detail', { narrow: true, tall: true })
  const more = page.getByRole('article').getByRole('button', { name: '更多' })
  await app.menu('detail-more', more)
  await app.menu('detail-due', page.getByRole('button', { name: /^截止/ }))
  await app.menu('detail-waiting', page.getByRole('button', { name: /^在等/ }))
  // 标签那一层多按一次 Esc 才关得掉，放在最后。
  for (const [name, item] of [
    ['detail-status', /^状态/],
    ['detail-priority', /^优先级/],
    ['detail-type', /^类型/],
    ['detail-tags', /^标签/]
  ] as const) {
    await app.drill(name, more, page.getByRole('menuitem', { name: item }))
  }
})

const openTask = async (app: App): Promise<void> => {
  await openDetail(app)
  await app.click(
    app.page.getByRole('button', { name: 'Review with the design team', exact: true })
  )
}

test('task-open', async ({ app }) => {
  const { page } = app
  await openTask(app)
  await app.click(page.getByRole('button', { name: '已完成 1', exact: true }))
  await app.capture('task-open', { narrow: true, tall: true })
})

for (const [name, button] of [
  ['task-assign', '交给助手'],
  ['task-depends', '加前置任务'],
  ['task-move', '移到事项…']
] as const) {
  test(name, async ({ app }) => {
    await openTask(app)
    await app.pop(name, app.page.getByRole('button', { name: button }))
  })
}

test('task-list', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  await app.menu('task-new-type', page.getByRole('button', { name: '选择类型' }))
  await app.click(page.getByRole('button', { name: '多选' }))
  await app.capture('task-select')
})

test('panels', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  const panels = page.getByRole('navigation', { name: '事项资料' })
  for (const [name, button] of [
    ['panel-resources', /^资料/],
    ['panel-people', /^干系人/],
    ['panel-progress', /^进展/],
    ['panel-brief', '助手该知道什么'],
    ['panel-runs', /^运行记录/]
  ] as const) {
    await app.click(panels.getByRole('button', { name: button }))
    await app.capture(name, { tall: true })
  }
})

test('review', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  await app.click(page.getByRole('button', { name: '逐项看' }))
  await app.capture('review', { tall: true })
})

test('follow-up-rules', async ({ app }) => {
  const { page } = app
  await openDetail(app)
  await app.click(page.getByRole('article').getByRole('button', { name: '更多' }))
  await app.overlay(() => page.getByRole('menuitem', { name: /^跟进规则/ }).click())
  await app.capture('follow-up-rules')
  await app.sub('follow-up-schedule', page.getByRole('button', { name: /^定时/ }))
})
