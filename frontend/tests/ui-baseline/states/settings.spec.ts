import { expect, type Locator } from '@playwright/test'

import type { App } from '../lib/test'
import { test } from '../lib/test'
import { fail, patch } from '../lib/patch'
import * as fx from '../lib/settings-fixtures'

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

/** 依次点开页面上的折叠区。 */
async function expand(app: App, ...names: RegExp[]): Promise<void> {
  for (const name of names) await app.click(app.page.getByRole('button', { name }))
}

const button = (app: App, name: string | RegExp): Locator =>
  app.page.getByRole('button', { name, exact: typeof name === 'string' })

for (const tab of TABS) {
  test(tab, async ({ app }) => {
    await app.open(`settings?tab=${tab}`)
    await app.capture(tab, { tall: true, narrow: true })
  })
}

test('search', async ({ app }) => {
  await app.open('settings?tab=general')
  const box = app.page.getByRole('combobox', { name: '全局搜索设置' })
  await app.overlay(async () => {
    await box.click()
    await app.page.keyboard.type('签名')
  })
  await app.capture('search')
  await box.fill('zzzz')
  await app.settle()
  await app.capture('search-empty')
})

/** 读取失败要等请求重试完才出现，拍之前先等到它。 */
async function loadFailed(app: App): Promise<void> {
  await expect(app.page.getByRole('button', { name: '重新加载' }).first()).toBeVisible()
}

test('env-failed', async ({ app }) => {
  await fail(app.page, '/api/env')
  await app.open('settings?tab=accounts')
  await loadFailed(app)
  await app.capture('env-failed')
})

test('accounts-expanded', async ({ app }) => {
  await app.open('settings?tab=accounts')
  await expand(app, /外部 DavMail 连接/, /Entra ID 参数/, /更多文件夹与发件设置/, /手动填写/)
  await app.capture('accounts-expanded', { tall: true })
  await app.menu('accounts-davmail-reauth', button(app, '重新认证'))
})

test('accounts-mailapp', async ({ app }) => {
  await fx.env(app.page, { MAILAGENT_BACKEND: 'applescript', MAIL_ACCOUNT_NAME: 'Work' })
  await app.open('settings?tab=accounts')
  await app.capture('accounts-mailapp', { tall: true })
})

test('accounts-davmail-managed', async ({ app }) => {
  await fx.env(app.page, { DAVMAIL_MANAGED: 'true' })
  await fx.ipc(app.page, { 'davmailManaged:status': fx.DAVMAIL_RUNNING })
  await app.open('settings?tab=accounts')
  await expand(app, /改用外部自建 DavMail/)
  await app.capture('accounts-davmail-managed', { tall: true })
})

test('accounts-connections', async ({ app }) => {
  const { page } = app
  await fx.env(page, fx.NOTION_CONNECTED)
  await fx.teamsStatus(page, fx.TEAMS_SIGNED_OUT)
  await patch(page, '/api/history-sync', (data) => {
    data.job = fx.historyRunning
  })
  await fail(page, '/api/folder/discover')
  await app.open('settings?tab=accounts')
  await app.capture('accounts-connections', { tall: true })
  await app.menu('accounts-notion-remove', button(app, /从本机移除连接/))
})

test('accounts-notion-select', async ({ app }) => {
  await fx.notionNeedsSelection(app.page)
  await app.open('settings?tab=accounts')
  await app.pop('accounts-notion-select', button(app, '连接 Notion'))
})

test('accounts-folders', async ({ app }) => {
  const { page } = app
  await fx.unsyncProjects(page)
  await app.open('settings?tab=accounts')
  // 前两行是系统文件夹，第三行是 Projects。
  const manage = button(app, '管理文件夹').nth(2)
  await app.menu('accounts-folder-menu', manage)
  await app.drill('accounts-folder-delete', manage, page.getByRole('menuitem', { name: /删除/ }))
  await app.menu('accounts-folder-icon', button(app, '更换「Projects」的图标'))
  await app.click(page.getByRole('checkbox', { name: 'Projects', exact: true }))
  await app.capture('accounts-unsaved')
  await app.click(button(app, '保存').last())
  // 「已保存」一秒半后淡出（元素还在，标成 aria-hidden），等它走了再拍。
  const saved = page.getByText('已保存', { exact: true })
  await expect(saved.and(page.locator('[aria-hidden="false"]'))).toHaveCount(0)
  await app.capture('accounts-restart')
  await app.click(button(app, '稍后提醒'))
  await app.capture('accounts-restart-later')
})

test('ai-dialogs', async ({ app }) => {
  const { page } = app
  await app.open('settings?tab=ai')
  await app.menu('ai-add-provider', button(app, '添加'))
  await app.menu('ai-provider-config', button(app, '配置 Default'))
  await app.pop('ai-default-model', page.getByRole('combobox', { name: '全局默认模型' }))
})

test('ai-providers', async ({ app }) => {
  const { page } = app
  await fx.providers(page)
  await app.open('settings?tab=ai')
  await app.capture('ai-providers')

  await app.pop('ai-provider-detail', button(app, '配置 Lab gateway'))
  await app.click(page.getByRole('tab', { name: '连接与安全' }))
  await expand(app, /备用 API Key/, /自定义请求头/)
  await app.capture('ai-provider-advanced', { tall: true })
  await app.click(button(app, '更换服务商图标'))
  await app.capture('ai-provider-icons')
  await app.dismiss(2)
})

test('ai-providers-failed', async ({ app }) => {
  await fail(app.page, '/api/llm/providers')
  await app.open('settings?tab=ai')
  await loadFailed(app)
  await app.capture('ai-providers-failed')
})

test('ai-rules', async ({ app }) => {
  const { page } = app
  await fx.privacyRules(page)
  await fx.standingRules(page)
  await app.open('settings?tab=ai')
  await app.click(button(app, 'Agent 与能力'))
  await app.capture('ai-agent-rules', { tall: true })
  // 这一页比长图的上限高，下半截用页顶的分节导航滚过去再拍。
  await app.click(button(app, '自动化策略'))
  await app.capture('ai-standing-rules')
  await page.getByText('放行窗口', { exact: true }).scrollIntoViewIfNeeded()
  await app.capture('ai-rule-hits')
  await app.menu('ai-rule-revoke', button(app, '撤销规则 7'))
  await app.click(button(app, '新建规则'))
  await app.capture('ai-rule-new')
  await app.click(button(app, '模型与路由'))
  await app.capture('ai-privacy', { tall: true })
})

test('ai-abilities', async ({ app }) => {
  const { page } = app
  await fx.agentAbilities(page)
  await app.open('settings?tab=ai')
  await app.click(button(app, 'Agent 与能力'))
  await app.capture('ai-abilities', { tall: true })
  for (const [name, section] of [
    ['ai-feishu', '飞书对话'],
    ['ai-command-rules', '自动化策略']
  ]) {
    await app.click(button(app, section))
    await app.capture(name)
  }

  // 页顶的分节导航里也有一个同名按钮，取后面那个。
  await app.menu('ai-skill-install', button(app, '安装技能').last())
  await app.click(button(app, '配置「Release notes」'))
  await app.capture('ai-skill-config')
  await app.click(button(app, '卸载「Release notes」'))
  await app.capture('ai-skill-uninstall')
  await app.click(button(app, '取消'))
  await app.click(button(app, /meeting-summary/))
  await app.capture('ai-skill-draft')
  await app.click(button(app, /^Release notes/))
  await app.capture('ai-skill-trust')
  await app.click(button(app, /Notion Agent/))
  await app.capture('ai-skill-notion')
  await app.click(button(app, /SOUL/i))
  await app.capture('ai-identity-doc')
  await app.click(button(app, '编辑'))
  await app.capture('ai-identity-editing')
})

test('connector-dialogs', async ({ app }) => {
  const { page } = app
  await app.open('settings?tab=connectors')
  await app.menu('connectors-add-mcp', button(app, '添加自定义 MCP'))
  await app.click(page.getByRole('tab', { name: '对外 MCP 服务' }))
  await app.capture('connectors-mcp-service', { tall: true })
  await app.menu('mcp-key-create', button(app, '新建密钥'))
})

test('connector-details', async ({ app }) => {
  const { page } = app
  await fx.connectors(page)
  await app.open('settings?tab=connectors&item=connector:notion')
  await expand(app, /^只读 2/)
  await app.capture('connector-connected', { tall: true })
  await app.menu('connector-bulk', button(app, /^批量/))
  await app.menu('connector-disconnect', button(app, '断开'))
  for (const [name, row] of [
    ['connector-reauth', /Linear/],
    ['connector-browser-use', /Browser Use/],
    ['connector-desktop-use', /Desktop Use/],
    ['connector-catalog', /GitHub/]
  ] as const) {
    await app.click(page.getByRole('option', { name: row }))
    await app.capture(name, { tall: true })
  }
})

test('connector-preset', async ({ app }) => {
  const { page } = app
  let preset = ''
  await patch(page, '/api/connector/catalog', (data) => {
    preset = data.self_hosted_presets[0].display_name
  })
  await app.open('settings?tab=connectors')
  await app.click(page.getByRole('option', { name: preset }))
  await app.capture('connector-preset', { tall: true })
})

test('connectors-failed', async ({ app }) => {
  await fail(app.page, '/api/connector')
  await app.open('settings?tab=connectors')
  await loadFailed(app)
  await app.capture('connectors-failed')
})

test('mcp-keys', async ({ app }) => {
  const { page } = app
  await fx.mcpKeys(page)
  await app.open('settings?tab=connectors')
  await app.click(page.getByRole('tab', { name: '对外 MCP 服务' }))
  await app.capture('mcp-keys', { tall: true })
  await app.menu('mcp-key-scopes', button(app, /修改权限/))
  await app.menu('mcp-key-rotate', button(app, '轮换'))
  await app.menu('mcp-key-revoke', button(app, '吊销'))
})

test('matter-dialogs', async ({ app }) => {
  await app.open('settings?tab=matters')
  await app.pop('matters-tags', button(app, '管理标签'))
})

test('matters-activity', async ({ app }) => {
  const { page } = app
  await patch(page, '/api/assistant/status', (data) => {
    data.budget = { ...data.budget, spent_usd: 20, blocked: true, fallback_charged_calls: 2 }
    data.notifications.sent = 6
    data.triage = { ...data.triage, queued: 4, failed_today: 1, last_status: 'failed' }
    data.task_budget.spent_usd = 12.5
  })
  await patch(page, '/api/assistant/metrics', (data) => {
    data.window = { adoption_rate: 0.4, started: 4, declined: 6 }
    data.days.forEach((day: Record<string, number>, i: number) => {
      Object.assign(day, {
        notifications_sent: i % 4,
        proactive_cost_usd: (i % 3) * 1.25,
        fallback_charged_calls: i === 0 ? 2 : 0,
        quick_add_cost_usd: 0.05 * i,
        suggestions_created: 5 - (i % 3),
        suggestions_started: i % 2,
        suggestions_declined: i % 3,
        check_ins: 3,
        check_ins_skipped_no_change: i % 3
      })
    })
  })
  await app.open('settings?tab=matters')
  await app.capture('matters-activity', { tall: true })
})

test('matters-failed', async ({ app }) => {
  await fail(
    app.page,
    '/api/assistant/settings',
    '/api/assistant/status',
    '/api/assistant/metrics',
    '/api/matters/tags'
  )
  await app.open('settings?tab=matters')
  await loadFailed(app)
  await app.capture('matters-failed', { tall: true })
})

test('integrations-expanded', async ({ app }) => {
  await fx.env(app.page, { MAILAGENT_KOS_CONSUMER_ENABLED: 'true' })
  await app.open('settings?tab=integrations')
  await expand(app, /^高级/)
  await app.capture('integrations-expanded', { tall: true })
})

test('realtime-expanded', async ({ app }) => {
  const { page } = app
  const mount = (
    id: number,
    label: string,
    over: Record<string, unknown>
  ): Record<string, unknown> => ({
    id,
    label,
    abs_path: `/Users/example/${label}`,
    mode: 'ro',
    status: 'ok',
    file_count: 128,
    added_at: fx.NOW_S - fx.DAY_S,
    ...over
  })
  await fx.reply(page, '/api/library/mounts', [
    mount(1, 'Documents', {}),
    mount(2, 'Archive', { mode: 'rw', status: 'missing', file_count: 0 })
  ])
  await app.open('settings?tab=realtime')
  await expand(app, /展开高级设置/)
  await app.capture('realtime-expanded', { tall: true })
  await app.menu('realtime-api-off', page.getByRole('switch', { name: '启用本机 API 服务' }))
})

test('realtime-api-failed', async ({ app }) => {
  await fail(app.page, '/api/health', '/api/library/mounts')
  await app.open('settings?tab=realtime')
  await loadFailed(app)
  await app.capture('realtime-api-failed', { tall: true })
})

test('labs-expanded', async ({ app }) => {
  await app.open('settings?tab=labs')
  await expand(app, /高级实验/)
  await app.capture('labs-expanded', { tall: true })
})
