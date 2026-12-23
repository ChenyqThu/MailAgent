import type { Page } from '@playwright/test'

import {
  BUSY,
  EMPTY,
  OFFLINE,
  SHARED,
  startIn,
  withDraft,
  withLibrary,
  withRelations,
  withSearch,
  withTeamsSource
} from '../lib/library'
import { fail } from '../lib/patch'
import { test, type App } from '../lib/test'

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

/** 停在造出来的某个文件夹里。 */
async function openFolder(app: App, folder: string, view: 'grid' | 'list' = 'list'): Promise<void> {
  await withLibrary(app.page)
  await startIn(app.page, folder, view)
  await app.open('library')
}

/** 直接打开造出来的某个文件。 */
async function openFile(app: App, id: number): Promise<void> {
  await withLibrary(app.page)
  await startIn(app.page, BUSY)
  await app.open(`library?file=${id}`)
}

const content = (page: Page): ReturnType<Page['locator']> => page.locator('[data-library-content]')

/** 提示条停留时长不固定，截图前先关掉。 */
async function clearToasts(app: App): Promise<void> {
  const close = app.page.locator('[data-toast-id]').getByRole('button', { name: '关闭提示' })
  while (await close.count()) await close.first().click()
  await app.settle()
}

// 类型、来源、创建者、超长名字、解析中、解析失败、不在原位的文件都在这两张里。
for (const view of ['list', 'grid'] as const) {
  test(`busy-${view}`, async ({ app }) => {
    await withDraft(app.page)
    await openFolder(app, BUSY, view)
    await app.capture(`busy-${view}`, { narrow: true })
    const files = content(app.page).locator('[data-file-key]')
    await files.nth(1).click({ modifiers: ['Meta'] })
    await files.nth(3).click({ modifiers: ['Meta'] })
    await app.capture(`selected-${view}`, { narrow: true })
  })
}

for (const [name, folder] of [
  ['empty', EMPTY],
  ['readonly-mount', SHARED],
  ['offline-mount', OFFLINE],
  ['mail-attachments', 'mail-attachments/2026-03'],
  ['trash', '.trash']
]) {
  test(name, async ({ app }) => {
    await openFolder(app, folder)
    await app.capture(name, { narrow: name === 'trash' || name === 'mail-attachments' })
  })
}

test('trash-empty', async ({ app }) => {
  await startIn(app.page, '.trash')
  await app.open('library')
  await app.capture('trash-empty')
})

test('filter', async ({ app }) => {
  await openFolder(app, BUSY)
  await app.page.getByPlaceholder('在当前文件夹中过滤').fill('nothing')
  await app.page.waitForTimeout(400)
  await app.capture('filter-none')
})

test('load-failed', async ({ app }) => {
  await fail(app.page, '/api/library/tree', '/api/library/folder')
  await app.open('library')
  // 失败后会自动重试，等它停下来。
  await app.page.getByRole('button', { name: '重新加载' }).nth(1).waitFor({ timeout: 60_000 })
  await app.capture('load-failed')
})

test('mount-menu', async ({ app }) => {
  await openFolder(app, BUSY)
  await app.menu('mount-menu', app.page.getByRole('treeitem', { name: /team-share/ }), 'right')
  await app.menu('subfolder-menu', app.page.getByRole('treeitem', { name: /^handbook/ }), 'right')
})

test('dialogs', async ({ app }) => {
  const { page } = app
  await openFolder(app, BUSY)
  const row = page.locator('[data-file-key="f:9001"]')
  await app.drill('rename', row, page.getByRole('menuitem', { name: /^重命名/ }), 'right')
  await app.drill('move', row, page.getByRole('menuitem', { name: /^移到/ }), 'right')
})

test('new-folder', async ({ app }) => {
  await openFolder(app, BUSY)
  await app.drill(
    'new-folder',
    app.page.getByRole('treeitem', { name: /^handbook/ }),
    app.page.getByRole('menuitem', { name: '新建文件夹' }),
    'right'
  )
})

for (const [name, kind, words] of [
  ['search', 'mixed', 'release'],
  ['search-keyword-only', 'keyword-only', 'release'],
  ['search-too-short', 'too-short', '约'],
  ['search-none', 'none', 'nothing']
] as const) {
  test(name, async ({ app }) => {
    await withLibrary(app.page)
    await withSearch(app.page, kind)
    await startIn(app.page, BUSY)
    await app.open('library')
    await app.page.getByTestId('library-search-input').fill(words)
    await app.page.waitForTimeout(400)
    await app.capture(name, { narrow: name === 'search' })
  })
}

test('search-failed', async ({ app }) => {
  await fail(app.page, '/api/library/search')
  await app.open('library')
  await app.page.getByTestId('library-search-input').fill('release')
  await content(app.page).getByRole('button', { name: '重新加载' }).waitFor({ timeout: 60_000 })
  await app.capture('search-failed')
})

for (const [name, id, narrow] of [
  ['md', 9001, true],
  ['md-long-name', 9002, true],
  ['md-too-large', 9013, false],
  ['md-not-utf8', 9012, false],
  ['md-missing', 9011, false],
  ['md-derived', 9015, false],
  ['pdf', 9003, true],
  ['office', 9004, true],
  ['parsing', 9005, false],
  ['parse-failed', 9006, false],
  ['image', 9007, true],
  ['html', 9008, false],
  ['video', 9009, false],
  ['icloud', 9014, false],
  ['stale-text', 9017, false],
  ['readonly-file', 9031, false],
  ['trashed-file', 9040, false]
] as const) {
  test(`file-${name}`, async ({ app }) => {
    await withRelations(app.page)
    await openFile(app, id)
    await clearToasts(app)
    await app.capture(`file-${name}`, { narrow })
  })
}

test('file-teams', async ({ app }) => {
  await withTeamsSource(app.page)
  await openFile(app, 9016)
  await app.capture('file-teams')
})

test('file-attachment', async ({ app }) => {
  await openFolder(app, 'mail-attachments/2026-03')
  await app.click(content(app.page).locator('[data-file-key]'))
  await app.capture('file-attachment')
})

test('file-failed', async ({ app }) => {
  await withLibrary(app.page)
  await startIn(app.page, BUSY)
  await fail(app.page, '/api/library/file/9001')
  await app.open('library')
  await app.page.locator('[data-file-key="f:9001"]').click()
  await content(app.page).getByRole('button', { name: '重新加载' }).waitFor({ timeout: 60_000 })
  await app.capture('file-failed')
})

test('image-text', async ({ app }) => {
  await openFile(app, 9007)
  await app.click(app.page.getByRole('tab', { name: '文字' }))
  await app.capture('image-text')
})

test('editor', async ({ app }) => {
  const { page } = app
  await withRelations(page)
  await openFile(app, 9001)
  await app.click(page.getByRole('main').getByRole('button', { name: '编辑' }))
  await app.capture('editor', { narrow: true })
})

test('drafts', async ({ app }) => {
  const { page } = app
  await withDraft(page)
  await openFile(app, 9001)
  await app.capture('unsaved')
  await app.menu('drafts-menu', page.getByTestId('library-drafts-entry'))
})

test('conflict', async ({ app }) => {
  const { page } = app
  await withDraft(page, true)
  await openFile(app, 9001)
  await app.click(content(page).getByRole('button', { name: '继续编辑' }))
  await app.capture('conflict', { narrow: true })
})

test('history', async ({ app }) => {
  const { page } = app
  await openFile(app, 9001)
  await app.click(page.getByRole('button', { name: '查看历史' }))
  await app.capture('history', { narrow: true })
  await app.click(page.getByTestId('library-history-view').nth(1))
  await app.capture('history-version', { narrow: true })
})

test('history-failed', async ({ app }) => {
  await withLibrary(app.page)
  await startIn(app.page, BUSY)
  await fail(app.page, '/api/library/file/9001/history')
  await app.open('library?file=9001')
  await app.click(app.page.getByRole('button', { name: '查看历史' }))
  await app.page.getByText('历史没能加载出来').waitFor({ timeout: 60_000 })
  await app.capture('history-failed')
})
