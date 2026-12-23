import type { Locator } from '@playwright/test'

import { NOW_MS } from '../lib/constants'
import { fail, patch } from '../lib/patch'
import { test, type App } from '../lib/test'

const TASKS = '/api/matters/tasks'

const list = (app: App): Locator => app.page.getByRole('list', { name: '任务' })
/** 清单里一行的标题。勾选框的名字里也有标题，要整个对上。 */
const row = (app: App, title: string): Locator =>
  list(app).getByRole('button', { name: title, exact: true })
const detail = (app: App): Locator => app.page.getByRole('region', { name: '任务详情' })

/** 按标题点名打开一条任务。清单只画看得见的行，不能靠滚动去找。 */
const openTask = async (app: App, title: string): Promise<void> => {
  await app.open('today')
  const id = await app.page.evaluate(
    async ([path, wanted]) => {
      const body = await (await fetch(path!)).json()
      return body.data.items.find((item: { title: string }) => item.title === wanted).id
    },
    [TASKS, title]
  )
  await app.open(`tasks?item=${id}`)
}

test('list', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  await app.capture('list', { narrow: true })

  await app.click(page.getByRole('button', { name: /^换谁来做/ }))
  await page.getByRole('textbox', { name: '写一件事，回车加上' }).fill('Sample errand')
  await app.capture('add-mine')
})

test('list-bottom', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  const scroll = async (): Promise<void> => {
    await list(app).evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await app.settle()
  }
  await scroll()
  await app.click(page.getByRole('button', { name: /^已完成 \d+$/ }))
  await scroll()
  await app.capture('list-bottom')
})

test('grouping', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  const trigger = page.getByRole('button', { name: /^分组方式/ })
  await app.menu('grouping-menu', trigger)
  for (const [name, item] of [
    ['group-matter', '按事项'],
    ['group-source', '按来源']
  ] as const) {
    await app.click(trigger)
    await app.click(page.getByRole('menuitemradio', { name: item }))
    await app.capture(name)
  }
})

test('filter', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  for (const [name, tab] of [
    ['filter-mine', '我的'],
    ['filter-assistant', '助手的']
  ] as const) {
    await app.click(page.getByRole('tab', { name: tab }))
    await app.capture(name)
  }
})

test('row', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  const mine = row(app, 'Approve the cover image')
  await app.menu('row-menu', mine, 'right')
  await app.menu('row-menu-blocked', row(app, 'Choose the send time'), 'right')
  await mine.click({ button: 'right' })
  await app.click(page.getByRole('menuitem', { name: '编辑标题' }))
  await app.capture('row-rename')
})

test('select', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  await app.click(page.getByRole('button', { name: /^分组方式/ }))
  await app.click(page.getByRole('menuitem', { name: '多选' }))
  await app.click(row(app, 'Approve the cover image'))
  await app.capture('select')
  // 滚到底时最后一行要能露在操作条上面。
  await list(app).evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await app.settle()
  await app.capture('select-bottom')
  await app.pop('select-move', page.getByRole('button', { name: '移到事项…' }))
})

// 列表已经读到了，之后重新读取失败：旧内容留着，上面加一行说明。
test('stale', async ({ app }) => {
  const { page } = app
  const rail = page.locator('[data-nav-rail]')
  await app.open('tasks')
  await app.click(rail.getByRole('button', { name: /^今日/ }))
  await fail(page, TASKS)
  await page.clock.setFixedTime(NOW_MS + 10 * 60_000)
  await app.click(rail.getByRole('button', { name: /^任务/ }))
  await page.getByText(/^刷新失败/).waitFor()
  await app.capture('stale', { narrow: true })
})

// 需要我决定的几条：每种卡片的按钮不同。
for (const [name, title] of [
  ['decide-answer', 'Choose the send time'],
  ['decide-reminder', '事项将在 2 天后到期'],
  ['decide-start', 'Send Leo the venue shortlist'],
  ['decide-send', 'Reply to Hiro about the rate limit'],
  ['decide-review', 'Tidy the contributor list'],
  ['decide-close', 'Collect the photo credits']
] as const) {
  test(name, async ({ app }) => {
    await app.open('tasks')
    await app.click(row(app, title))
    await app.capture(name, { tall: true })
  })
}

test('decide-more', async ({ app }) => {
  const { page } = app
  await app.open('tasks')
  await app.click(row(app, 'Reply to Hiro about the rate limit'))
  await app.menu('decide-task-more', detail(app).getByRole('button', { name: '更多' }))
  await app.click(detail(app).getByRole('button', { name: '改一下' }))
  await app.capture('decide-send-edit')
  await app.click(row(app, 'Tidy the contributor list'))
  await app.pop('review-dialog', page.getByRole('button', { name: '逐项看' }))
})

for (const [name, title] of [
  ['task-mine', 'Approve the cover image'],
  ['task-added', 'Answer Grace about the print run'],
  ['task-waiting', '等法务确认措辞'],
  ['task-running', 'Draft the opening paragraph'],
  ['task-blocked', 'Send the preview to the team'],
  ['task-failed', 'Export the subscriber list'],
  ['task-delivered', 'Rename the archive folder']
] as const) {
  test(name, async ({ app }) => {
    await openTask(app, title)
    await app.capture(name, { narrow: name === 'task-mine', tall: true })
  })
}

test('task-actions', async ({ app }) => {
  const pane = detail(app)
  await openTask(app, 'Approve the cover image')
  await app.pop('move-picker', pane.getByRole('button', { name: '移到事项…' }))
  await app.sub('move-new', app.page.getByRole('option', { name: '新建事项' }))
  await app.dismiss(2)
  await app.pop('handoff', pane.getByRole('button', { name: '交给助手' }))
  await app.sub('handoff-executor', app.page.getByRole('combobox', { name: '由谁来做' }))
  await app.page.keyboard.press('Escape')
  await app.settle()
  await app.sub('handoff-profile', app.page.getByRole('combobox', { name: '怎么做' }))
  await app.dismiss(2)
  await app.pop('depends', pane.getByRole('button', { name: '加前置任务' }))
  await app.dismiss()
})

test('task-edit', async ({ app }) => {
  const pane = detail(app)
  await openTask(app, 'Approve the cover image')
  await app.click(pane.getByRole('button', { name: '改说明' }))
  await app.capture('edit-description')
  await app.dismiss()
  await app.click(pane.getByRole('button', { name: '编辑标题' }))
  await app.capture('edit-title')
  await app.dismiss()
  await app.page.getByRole('textbox', { name: '和它说一句' }).fill('Use the blue one')
  await app.capture('say')
})

test('task-history', async ({ app }) => {
  await openTask(app, 'Export the subscriber list')
  await app.click(detail(app).getByRole('button', { name: /^执行历史/ }))
  await app.capture('history')
})

test('task-steps', async ({ app }) => {
  await openTask(app, 'Draft the opening paragraph')
  await app.click(detail(app).getByRole('button', { name: /次工具调用/ }))
  await app.capture('steps')
})

test('later', async ({ app }) => {
  await app.open('tasks')
  await list(app).evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await app.settle()
  await app.click(row(app, 'Plan the reader survey'))
  await app.capture('later')
})

test('dock', async ({ app }) => {
  await openTask(app, 'Approve the cover image')
  await app.click(app.page.getByRole('button', { name: /问 AI/ }))
  await app.capture('dock', { narrow: true })
})

test('stacked', async ({ app }) => {
  await openTask(app, 'Approve the cover image')
  // 窄于 880 时列表和详情叠成一栏。
  await app.page.setViewportSize({ width: 860, height: 900 })
  await app.settle()
  await app.capture('stacked')
})

test('empty', async ({ app }) => {
  const { page } = app
  await patch(page, TASKS, (data) => Object.assign(data, { items: [], later: [] }))
  await patch(page, '/api/decisions', (data) => (data.items = []))
  await app.open('tasks')
  await app.capture('empty', { narrow: true })
  for (const [name, tab] of [
    ['empty-mine', '我的'],
    ['empty-assistant', '助手的']
  ] as const) {
    await app.click(page.getByRole('tab', { name: tab }))
    await app.capture(name)
  }
})

test('error', async ({ app }) => {
  await fail(app.page, TASKS)
  await app.open('tasks')
  await app.capture('error', { narrow: true })
})

test('decisions-error', async ({ app }) => {
  await fail(app.page, '/api/decisions')
  await app.open('tasks')
  await app.capture('decisions-error')
})

test('truncated', async ({ app }) => {
  await patch(app.page, TASKS, (data) => (data.truncated = true))
  await app.open('tasks')
  await app.capture('truncated')
})

test('not-found', async ({ app }) => {
  await app.open('tasks?item=99999')
  await app.capture('not-found')
})
