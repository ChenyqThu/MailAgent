import { test } from '../lib/test'

/** 与 src/shared/lib/settingsTabs.ts 的 SETTINGS_TABS 一致。 */
const TABS = [
  'general',
  'accounts',
  'ai',
  'connectors',
  'matters',
  'notifications',
  'integrations',
  'realtime',
  'labs'
]

for (const tab of TABS) {
  test(tab, async ({ app }) => {
    await app.open(`settings?tab=${tab}`)
    await app.capture(tab, { tall: true })
  })
}

test('search', async ({ app }) => {
  await app.open('settings?tab=general')
  await app.overlay(async () => {
    await app.page.getByRole('combobox', { name: '全局搜索设置' }).click()
    await app.page.keyboard.type('签名')
  })
  await app.capture('search')
})

test('ai-dialogs', async ({ app }) => {
  const { page } = app
  await app.open('settings?tab=ai')
  await app.menu('ai-add-provider', page.getByRole('button', { name: '添加', exact: true }))
  await app.menu('ai-provider-config', page.getByRole('button', { name: '配置 Default' }))
  await app.pop('ai-default-model', page.getByRole('combobox', { name: '全局默认模型' }))
})

test('connector-dialogs', async ({ app }) => {
  const { page } = app
  await app.open('settings?tab=connectors')
  await app.menu('connectors-add-mcp', page.getByRole('button', { name: '添加自定义 MCP' }))
  await app.click(page.getByRole('tab', { name: '对外 MCP 服务' }))
  await app.capture('connectors-mcp-service', { tall: true })
})

test('matter-dialogs', async ({ app }) => {
  const { page } = app
  await app.open('settings?tab=matters')
  await app.pop('matters-tags', page.getByRole('button', { name: '管理标签' }))
})
