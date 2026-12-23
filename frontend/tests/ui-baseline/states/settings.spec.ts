import { expect, type Locator } from '@playwright/test'

import type { App } from '../lib/test'
import { test } from '../lib/test'
import { fail, patch } from '../lib/patch'
import * as fx from '../lib/settings-fixtures'

/** 与 src/shared/lib/settingsPages.ts 的 SETTINGS_PAGES 一致。 */
const PAGES = {
  general: ['appearance', 'body', 'tabs', 'about'],
  accounts: ['mail', 'folders', 'sync', 'teams', 'notion', 'signature'],
  phone: ['phone'],
  ai: ['models', 'providers', 'privacy', 'rules', 'skills', 'memory', 'capabilities', 'feishu'],
  connectors: ['connectors', 'tools', 'mcp'],
  matters: ['autonomy', 'proactive', 'routines', 'shared'],
  notifications: ['system', 'scenarios', 'feishu'],
  integrations: ['kos', 'attachments'],
  realtime: ['library', 'live', 'remote'],
  labs: ['labs']
}

/** 打开一个子页，写法与应用里的页标识一致，例如 `ai/rules`。 */
async function openPage(app: App, page: string): Promise<void> {
  const [tab, section] = page.split('/')
  const to = `settings?tab=${tab}&section=${section}`
  // 已经在设置里时，重新加载会停在设置而不是首页，app.open 等不到首页，所以在应用内跳。
  if (!app.page.url().includes('/app/settings')) return app.open(to)
  await app.page.evaluate((path) => {
    history.pushState({}, '', `/app/${path}`)
    dispatchEvent(new PopStateEvent('popstate'))
  }, to)
  await app.settle()
}

/** 依次点开页面上的折叠区。 */
async function expand(app: App, ...names: RegExp[]): Promise<void> {
  for (const name of names) await app.click(app.page.getByRole('button', { name }))
}

const button = (app: App, name: string | RegExp): Locator =>
  app.page.getByRole('button', { name, exact: typeof name === 'string' })

for (const [tab, sections] of Object.entries(PAGES)) {
  for (const section of sections) {
    test(`${tab}/${section}`, async ({ app }) => {
      await openPage(app, `${tab}/${section}`)
      await app.capture(`${tab}-${section}`, { tall: true, narrow: true })
    })
  }
}

test('search', async ({ app }) => {
  await app.open('settings?tab=general')
  const box = app.page.getByRole('combobox', { name: '全局搜索设置' })
  await box.fill('通知')
  await app.settle()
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
  await openPage(app, 'accounts/mail')
  await loadFailed(app)
  await app.capture('env-failed')
})

test('accounts-expanded', async ({ app }) => {
  await openPage(app, 'accounts/mail')
  await expand(app, /外部 DavMail 连接/, /Entra ID 参数/)
  await app.capture('accounts-mail-expanded', { tall: true })
  await app.menu('accounts-davmail-reauth', button(app, '重新认证'))
  await openPage(app, 'accounts/folders')
  await expand(app, /更多文件夹与发件设置/)
  await app.capture('accounts-folders-expanded', { tall: true })
  await openPage(app, 'accounts/notion')
  await expand(app, /手动填写/)
  await app.capture('accounts-notion-expanded', { tall: true })
})

test('accounts-mailapp', async ({ app }) => {
  await fx.env(app.page, { MAILAGENT_BACKEND: 'applescript', MAIL_ACCOUNT_NAME: 'Work' })
  await openPage(app, 'accounts/mail')
  await app.capture('accounts-mailapp', { tall: true })
  await openPage(app, 'accounts/sync')
  await app.capture('accounts-mailapp-sync', { tall: true })
})

test('accounts-davmail-managed', async ({ app }) => {
  await fx.env(app.page, { DAVMAIL_MANAGED: 'true' })
  await fx.ipc(app.page, { 'davmailManaged:status': fx.DAVMAIL_RUNNING })
  await openPage(app, 'accounts/mail')
  await expand(app, /改用外部自建 DavMail/)
  await app.capture('accounts-davmail-managed', { tall: true })
  await openPage(app, 'accounts/folders')
  await app.capture('accounts-davmail-managed-folders', { tall: true })
})

test('accounts-connections', async ({ app }) => {
  const { page } = app
  await fx.env(page, fx.NOTION_CONNECTED)
  await fx.teamsStatus(page, fx.TEAMS_SIGNED_OUT)
  await patch(page, '/api/history-sync', (data) => {
    data.job = fx.historyRunning
  })
  await fail(page, '/api/folder/discover')
  await openPage(app, 'accounts/folders')
  await app.capture('accounts-folders-failed', { tall: true })
  await openPage(app, 'accounts/sync')
  await app.capture('accounts-history-running', { tall: true })
  await openPage(app, 'accounts/teams')
  await app.capture('accounts-teams-signed-out', { tall: true })
  await openPage(app, 'accounts/notion')
  await app.capture('accounts-notion-connected', { tall: true })
  await app.menu('accounts-notion-remove', button(app, /从本机移除连接/))
})

test('accounts-notion-select', async ({ app }) => {
  await fx.notionNeedsSelection(app.page)
  await openPage(app, 'accounts/notion')
  await app.pop('accounts-notion-select', button(app, '连接 Notion'))
})

test('accounts-folders', async ({ app }) => {
  const { page } = app
  await fx.unsyncProjects(page)
  await openPage(app, 'accounts/folders')
  // 前两行是系统文件夹，第三行是 Projects。
  const manage = button(app, '管理文件夹').nth(2)
  await app.menu('accounts-folder-menu', manage)
  await app.drill('accounts-folder-delete', manage, page.getByRole('menuitem', { name: /删除/ }))
  await app.menu('accounts-folder-icon', button(app, '更换「Projects」的图标'))
  await app.click(page.getByRole('checkbox', { name: 'Projects', exact: true }))
  await app.capture('accounts-unsaved')
  // 离开这一页改动还在，左列用圆点提醒；大类收起后圆点移到大类上。
  await app.click(button(app, '通用与外观'))
  await app.capture('accounts-unsaved-elsewhere', { shell: true })
  await app.click(button(app, /^账户与同步/))
  await app.click(button(app, /^文件夹/))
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
  await openPage(app, 'ai/providers')
  await app.menu('ai-add-provider', button(app, '添加'))
  await app.menu('ai-provider-config', button(app, '配置 Default'))
  await openPage(app, 'ai/models')
  await app.pop('ai-default-model', page.getByRole('combobox', { name: '全局默认模型' }))
})

test('ai-providers', async ({ app }) => {
  const { page } = app
  await fx.providers(page)
  await openPage(app, 'ai/models')
  await app.capture('ai-models-providers', { tall: true })
  await openPage(app, 'ai/providers')
  await app.capture('ai-providers-list', { tall: true })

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
  await openPage(app, 'ai/providers')
  await loadFailed(app)
  await app.capture('ai-providers-failed')
})

test('ai-rules', async ({ app }) => {
  const { page } = app
  await fx.privacyRules(page)
  await fx.standingRules(page)
  await openPage(app, 'ai/rules')
  await app.capture('ai-agent-rules', { tall: true })
  await page.getByText('发出前等待', { exact: true }).scrollIntoViewIfNeeded()
  await app.capture('ai-rule-hits')
  await app.menu('ai-rule-revoke', button(app, '撤销规则 7'))
  await app.click(button(app, '新建规则'))
  await app.capture('ai-rule-new')
  await openPage(app, 'ai/privacy')
  await app.capture('ai-privacy-rules', { tall: true })
  // 写请求被拦下，读到的还是旧值，所以先换成关掉之后的样子。
  await fx.privacyRules(page, { phone: false })
  await app.click(page.getByRole('switch', { name: '手机号码' }))
  await app.capture('ai-privacy-undo')
})

test('ai-abilities', async ({ app }) => {
  const { page } = app
  await fx.agentAbilities(page)
  for (const [name, section] of [
    ['ai-feishu-bound', 'feishu'],
    ['ai-command-rules', 'rules'],
    ['ai-abilities', 'capabilities'],
    ['ai-memory-docs', 'memory'],
    ['ai-skills-installed', 'skills']
  ]) {
    await openPage(app, `ai/${section}`)
    await app.capture(name, { tall: true })
  }

  await app.menu('ai-skill-install', button(app, '安装技能'))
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
  await openPage(app, 'ai/memory')
  await app.click(button(app, /SOUL/i))
  await app.capture('ai-identity-doc')
  await app.click(button(app, '编辑'))
  await app.capture('ai-identity-editing')
})

test('connector-dialogs', async ({ app }) => {
  await openPage(app, 'connectors/connectors')
  await app.menu('connectors-add-mcp', button(app, '添加自定义 MCP'))
  await openPage(app, 'connectors/mcp')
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
  await openPage(app, 'connectors/connectors')
  await app.click(page.getByRole('option', { name: preset }))
  await app.capture('connector-preset', { tall: true })
})

test('phone-list', async ({ app }) => {
  const { page } = app
  await fx.phones(page)
  await openPage(app, 'phone/phone')
  await expand(app, /^高级/)
  await app.capture('phone-list', { tall: true, narrow: true })
  await app.menu('phone-disconnect', button(app, '断开「我的 iPhone」'))
  await app.click(button(app, '给「我的 iPhone」改名'))
  await app.capture('phone-rename')
})

test('phone-problems', async ({ app }) => {
  const { page } = app
  await fx.phones(page, {
    relay_connected: false,
    settings: { relay: 'https://relay.example.com', keep_awake: null }
  })
  await openPage(app, 'phone/phone')
  await expand(app, /^高级/)
  await expect(page.getByText('连不上中继服务器')).toBeVisible()
  await app.capture('phone-relay-down', { tall: true })
  await fx.phones(page, { supported: false, phones: [] })
  await openPage(app, 'labs/labs')
  await openPage(app, 'phone/phone')
  await expect(page.getByText('这台 Mac 不能和手机直连')).toBeVisible()
  await app.capture('phone-unsupported')
})

test('phone-failed', async ({ app }) => {
  await fail(app.page, '/api/phones')
  await openPage(app, 'phone/phone')
  await loadFailed(app)
  await app.capture('phone-failed')
})

for (const [state, name] of Object.entries({
  waiting: 'scan',
  asking: 'ask',
  expired: 'expired',
  cancelled: 'cancelled',
  allowed: 'done'
})) {
  test(`phone-add-${name}`, async ({ app }) => {
    await fx.phones(app.page, { invite: state })
    await openPage(app, 'phone/phone')
    await app.pop(`phone-add-${name}`, button(app, '添加手机'))
  })
}

test('connectors-failed', async ({ app }) => {
  await fail(app.page, '/api/connector')
  await openPage(app, 'connectors/connectors')
  await loadFailed(app)
  await app.capture('connectors-failed')
})

test('mcp-keys', async ({ app }) => {
  const { page } = app
  await fx.mcpKeys(page)
  await openPage(app, 'connectors/mcp')
  await app.capture('mcp-keys', { tall: true })
  await app.menu('mcp-key-scopes', button(app, /修改权限/))
  await app.menu('mcp-key-rotate', button(app, '轮换'))
  await app.menu('mcp-key-revoke', button(app, '吊销'))
})

test('matter-dialogs', async ({ app }) => {
  await openPage(app, 'matters/shared')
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
  await openPage(app, 'matters/proactive')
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
  for (const section of ['autonomy', 'proactive', 'shared']) {
    await openPage(app, `matters/${section}`)
    await loadFailed(app)
    await app.capture(`matters-${section}-failed`, { tall: true })
  }
})

test('integrations-expanded', async ({ app }) => {
  await fx.env(app.page, {
    MAILAGENT_KOS_CONSUMER_ENABLED: 'true',
    KOS_REQUIRE_LABELED: 'true',
    LLM_AGENT_ENABLED: 'false'
  })
  await openPage(app, 'integrations/kos')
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
  await openPage(app, 'realtime/library')
  await app.capture('realtime-mounts', { tall: true })
  await openPage(app, 'realtime/live')
  await expand(app, /展开高级设置/)
  await app.capture('realtime-expanded', { tall: true })
  await openPage(app, 'realtime/remote')
  await app.menu('realtime-api-off', page.getByRole('switch', { name: '运行本机 API 服务' }))
})

test('realtime-api-failed', async ({ app }) => {
  await fail(app.page, '/api/health', '/api/library/mounts')
  await openPage(app, 'realtime/library')
  await loadFailed(app)
  await app.capture('realtime-mounts-failed', { tall: true })
  await openPage(app, 'realtime/remote')
  await app.capture('realtime-api-failed', { tall: true })
})

test('labs-expanded', async ({ app }) => {
  await openPage(app, 'labs/labs')
  await expand(app, /高级实验/)
  await app.capture('labs-expanded', { tall: true })
})
