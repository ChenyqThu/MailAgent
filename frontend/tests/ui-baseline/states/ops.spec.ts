import { expect } from '@playwright/test'

import * as fx from '../lib/ops-fixtures'
import { fail } from '../lib/patch'
import { reply } from '../lib/settings-fixtures'
import { test } from '../lib/test'

for (const [name, path] of [
  ['sync-status', 'admin/kanban'],
  ['ai-usage', 'admin/llm']
]) {
  test(name, async ({ app }) => {
    await app.open(path)
    await app.capture(name, { narrow: true, tall: true })
  })
}

test('sync-trouble', async ({ app, page }) => {
  await fx.syncTrouble(page)
  await app.open('admin/kanban')
  await app.capture('sync-trouble', { narrow: true, tall: true })
  await app.pop('sync-teams-reauth', page.getByRole('button', { name: '重新登录授权' }))
  await app.dismiss()
  await app.click(page.getByRole('button', { name: '展开明细' }))
  await page.getByRole('button', { name: '删除' }).last().scrollIntoViewIfNeeded()
  await app.capture('sync-dead-letter', { narrow: true })
  await app.pop('sync-dead-letter-delete', page.getByRole('button', { name: '删除' }).first())
})

for (const [name, health] of Object.entries(fx.DAVMAIL_STATES)) {
  test(name, async ({ app, page }) => {
    await fx.usesDavMail(page)
    await fx.teamsHealthy(page)
    await reply(page, '/api/admin/davmail-health', health)
    await app.open('admin/kanban')
    await app.capture(name)
  })
}

test('sync-unreachable', async ({ app, page }) => {
  await fx.usesDavMail(page)
  await fail(
    page,
    '/api/admin/health',
    '/api/admin/stats',
    '/api/admin/dead-letter',
    '/api/admin/davmail-health',
    '/api/admin/system-alerts'
  )
  await app.open('admin/kanban')
  await expect(page.getByRole('button', { name: '重新加载' })).toHaveCount(4)
  await app.capture('sync-unreachable', { tall: true })
})

test('sync-partial-failed', async ({ app, page }) => {
  await fail(page, '/api/admin/dead-letter')
  await app.open('admin/kanban')
  await expect(page.getByRole('button', { name: '重新加载' })).toHaveCount(1)
  await app.capture('sync-partial-failed', { tall: true })
})

test('ai-usage-trouble', async ({ app, page }) => {
  await fx.usageTrouble(page)
  let selftest = fx.selftest(['LLM_API_KEY is empty', 'LLM_API_BASE is empty'])
  await page.route('**/api/llm/selftest', (route) =>
    route.fulfill({ json: { status: 'success', schema_version: 1, data: selftest, meta: {} } })
  )
  await app.open('admin/llm')
  await app.capture('ai-usage-trouble', { narrow: true, tall: true })
  // 提示条几秒后自己消失，等它走了再拍，页面上的检查结果会一直留着。
  const check = page.getByRole('button', { name: '检查配置' })
  const toasts = page.getByRole('button', { name: '关闭提示' })
  await app.click(check)
  await expect(toasts).toHaveCount(0, { timeout: 10_000 })
  await app.capture('ai-selftest-missing')
  selftest = fx.selftest([])
  await app.click(check)
  await expect(toasts).toHaveCount(0, { timeout: 10_000 })
  await app.capture('ai-selftest-ok')
})

test('ai-usage-kos-missing', async ({ app, page }) => {
  await reply(page, '/api/kos/stats', fx.KOS_MISSING)
  await app.open('admin/llm')
  await app.capture('ai-usage-kos-missing', { tall: true })
})

test('ai-usage-failed', async ({ app, page }) => {
  await fail(page, '/api/llm/stats', '/api/llm/providers/usage', '/api/kos/stats')
  await app.open('admin/llm')
  await expect(page.getByRole('button', { name: '重新加载' }).first()).toBeVisible()
  // 页顶状态行里知识库那一格最后才出现。
  await expect(page.getByRole('button', { name: /^知识大脑入库需处理/ })).toBeVisible()
  await app.capture('ai-usage-failed', { tall: true })
})
