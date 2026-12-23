import {
  FAILED_EMAIL,
  MANY_TRIGGERS,
  RICH_POLICY,
  openMember,
  openRecord,
  openTab,
  selectMember,
  withCapabilities,
  withTeam
} from '../lib/agents'
import { LONG_CONVERSATION, cardNamed, withConversation, withPausedSession } from '../lib/chat'
import { fail, patch } from '../lib/patch'
import { withReports } from '../lib/reports'
import { NOW_S, reply } from '../lib/settings-fixtures'
import { test, type App } from '../lib/test'

const MATTER = 'matter_followup'

test('team', async ({ app }) => {
  const { page } = app
  await app.open('agents')
  await app.capture('general-settings', { narrow: true, tall: true })
  await app.menu('create-menu', page.getByRole('button', { name: '新建 Agent' }))
})

test('create-menu-search', async ({ app }) => {
  const { page } = app
  await patch(page, '/api/report-agents', (agents: { type: string }[]) => {
    agents.splice(0, agents.length, ...agents.filter((agent) => agent.type !== 'search'))
  })
  await app.open('agents')
  await app.menu('create-menu-search', page.getByRole('button', { name: '新建 Agent' }))
})

test('new-agent', async ({ app }) => {
  const { page } = app
  await app.open('agents')
  await app.overlay(async () => {
    await page.getByRole('button', { name: '新建 Agent' }).click()
    await page.getByRole('menuitem', { name: /^新建 Agent/ }).click()
  })
  await app.capture('new-agent')
  await app.menu('new-agent-capabilities', page.getByRole('combobox', { name: '邮件' }))
  await app.sub('new-agent-tools', page.getByText('高级：逐工具微调'))
})

test('custom-agent', async ({ app }) => {
  const { page } = app
  await app.open('agents')
  await app.click(page.getByRole('button', { name: /^Release helper/ }))
  await app.capture('agent-chat')
  await app.click(page.getByRole('tab', { name: '设置' }))
  await app.capture('agent-settings', { tall: true })
})

// 主助手设置页里复用设置页组件的部分是身份与记忆文档。
test('main-assistant', async ({ app, page }) => {
  await reply(page, '/api/agent/profile/history', {
    history: [1, 2].map((id) => ({
      id,
      docName: 'soul',
      oldHash: null,
      newHash: `sample-hash-${id}`,
      changedBy: 'user',
      sessionId: null,
      messageId: null,
      createdAt: NOW_S - id * 3600,
      content: 'Keep answers short and direct.'
    }))
  })
  await app.open('agents')
  const soul = page.getByRole('button', { name: /^SOUL/ })
  await app.click(soul)
  await app.capture('main-doc', { tall: true })
  await app.click(page.getByRole('button', { name: '版本历史' }))
  await app.capture('main-doc-history', { tall: true })
  await app.click(page.getByRole('button', { name: '编辑' }))
  await app.capture('main-doc-editing', { tall: true })
  await app.click(page.getByRole('button', { name: /^MEMORY/ }))
  await app.capture('main-memory-doc', { tall: true })
})

test('list', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await app.open('agents')
  // 待批、工作中、上次失败、停用、超长名字，再加一位有没保存的修改。
  await selectMember(app, 'invoice_sorter')
  await openTab(app, '设置')
  await page.getByRole('textbox').first().fill('Invoice sorter, revised')
  await selectMember(app, MATTER)
  await app.capture('list-states', { narrow: true })
  await app.click(page.getByRole('button', { name: /^内置/ }))
  await app.capture('list-collapsed')
})

test('member-menu', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await openMember(app, 'release_helper')
  const more = page.locator('[data-team-member-bar]').getByRole('button', { name: '更多' })
  await app.menu('member-menu-bar', more)
  for (const [name, id] of [
    ['custom', 'release_helper'],
    ['report', 'daily_email_digest'],
    ['preprocess', 'email_preprocess_agent'],
    ['search', 'email_search_agent']
  ] as const) {
    await app.menu(`member-menu-${name}`, page.locator(`[data-team-member$=":${id}"]`), 'right')
  }
})

test('peek', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await app.open('contacts')
  await app.click(page.getByRole('button', { name: '收起列表' }))
  await app.overlay(async () => {
    await page.locator('[data-nav-rail]').getByRole('button', { name: /^团队/ }).focus()
    await page.keyboard.press('ArrowRight')
    await page.locator('[data-nav-peek-list="agents"]').waitFor()
  })
  await app.capture('peek')
})

test('list-load-failed', async ({ app }) => {
  const { page } = app
  await fail(page, '/api/report-agents')
  await app.open('agents')
  // 失败态要等几次自动重试之后才出来，页面静下来不代表到了。
  await page.locator('[data-member-load-failed]').waitFor()
  await app.capture('list-load-failed')
})

test('import-notice', async ({ app }) => {
  const { page } = app
  await page.route('**/api/report-agents/import', (route) =>
    route.fulfill({
      json: {
        status: 'success',
        schema_version: 1,
        data: {
          agent: { id: 'release_helper', title: 'Release helper' },
          unmet_dependencies: [
            { type: 'connector', ref: 'sample-tracker' },
            { type: 'skill', ref: 'release-notes' }
          ]
        },
        error: null,
        meta: {}
      }
    })
  )
  await app.open('agents')
  await app.click(page.getByRole('button', { name: '新建 Agent' }))
  await app.click(page.getByRole('menuitem', { name: /^邮件摘要/ }))
  await page.locator('[data-team-import-notice]').waitFor()
  await app.capture('import-notice')
})

test('chat', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await openMember(app, 'release_helper')
  await openTab(app, '对话')
  await app.click(page.locator('[data-record-new]'))
  await app.capture('chat-new')
  await app.click(page.locator('[data-record-row="session:91"]'))
  await app.capture('chat-session', { narrow: true })
})

test('chat-workspace', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await withConversation(page, LONG_CONVERSATION)
  await openMember(app, 'release_helper')
  await openTab(app, '对话')
  await app.click(page.locator('[data-record-row="session:91"]'))
  await app.capture('chat-workspace')
})

test('run', async ({ app }) => {
  await withTeam(app.page)
  await openMember(app, 'release_helper')
  for (const [name, key] of [
    ['run-completed', 'run:102'],
    ['run-failed', 'run:103'],
    ['run-timeout', 'run:104'],
    ['run-skipped', 'run:106'],
    ['run-stats', 'run:107'],
    ['run-stats-failed', 'run:108'],
    ['run-session', 'session:93']
  ] as const) {
    await openRecord(app, key)
    await app.capture(name, { narrow: key === 'run:102', tall: key === 'run:102' })
  }
})

test('run-prompt', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await openMember(app, 'release_helper')
  await openRecord(app, 'run:102')
  await app.click(page.locator('[data-run-raw-prompt] button').first())
  await app.capture('run-prompt')
})

test('run-pending', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await withPausedSession(page, cardNamed('library-write'))
  // 有待批的成员，点它直接落到等得最久的那一次。
  await openMember(app, 'release_helper')
  await app.capture('run-pending', { tall: true })
  // 已经打开的消息列在变窄时，停在底部还是原处不一定，窄窗单独打开一次。
  await page.setViewportSize({ width: 940, height: 900 })
  await selectMember(app, 'daily_email_digest')
  await selectMember(app, 'release_helper')
  await app.capture('run-pending@940')
})

test('run-pending-expired', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await withPausedSession(page, null)
  await openMember(app, 'release_helper')
  await app.capture('run-pending-expired')
})

test('run-live', async ({ app }) => {
  await withTeam(app.page)
  await openMember(app, 'meeting_briefer')
  await openRecord(app, 'run:201')
  await app.capture('run-live')
})

test('run-last-failed', async ({ app }) => {
  await withTeam(app.page)
  // 上次失败的成员，点它直接落到失败的那一次。
  await openMember(app, 'spring_watcher')
  await app.capture('run-last-failed', { narrow: true })
})

test('run-empty', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await withConversation(page, [{ role: 'user', parts: [{ type: 'text', text: '触发指令。' }] }])
  await openMember(app, 'release_helper')
  await openRecord(app, 'run:103')
  await app.capture('run-no-output')
  await selectMember(app, 'invoice_sorter')
  await openTab(app, '执行')
  await app.capture('run-none')
})

test('run-load-more', async ({ app }) => {
  const { page } = app
  await withTeam(page, { runsTotal: 60 })
  await openMember(app, 'release_helper')
  await openTab(app, '执行')
  await app.capture('run-load-more')
})

test('run-errors', async ({ app }) => {
  const { page } = app
  await withTeam(page, { steps: 'fail' })
  await openMember(app, 'contact_profile_agent')
  await openRecord(app, 'runlog:503')
  await page.getByRole('button', { name: '重新加载' }).first().waitFor()
  await app.capture('run-transcript-failed')
})

test('run-list-failed', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await fail(page, '/api/agent-runs')
  await openMember(app, 'release_helper')
  await openTab(app, '执行')
  await page.locator('[data-record-load-failed]').waitFor()
  await app.capture('run-list-failed')
})

test('record-column', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await openMember(app, 'meeting_briefer')
  await openRecord(app, 'run:201')
  await app.click(page.getByRole('button', { name: '收起记录列' }))
  await app.capture('record-collapsed')
  await page.setViewportSize({ width: 940, height: 900 })
  await app.settle()
  await app.click(page.locator('[data-record-col-handle]'))
  await app.capture('record-overlay@940')
})

test('report-member', async ({ app }) => {
  const { page } = app
  await withReports(page)
  await withTeam(page)
  await openMember(app, 'daily_email_digest')
  await openRecord(app, 'runlog:501')
  await app.capture('report-run', { narrow: true })
  await app.click(page.locator('[data-run-report-full] button').first())
  await app.capture('report-run-full', { tall: true })
  await openRecord(app, 'runlog:502')
  await app.capture('report-run-failed')
  await openRecord(app, 'report:daily_email_digest:daily:2026-03-16')
  await app.capture('report-failed')
  await openRecord(app, 'report:daily_email_digest:daily:2026-03-12')
  await app.capture('report-degraded')
})

test('progress-member', async ({ app }) => {
  await withTeam(app.page)
  await openMember(app, 'project_progress_sync')
  await openRecord(app, 'progress:1019')
  await app.capture('progress-done', { narrow: true })
  await openRecord(app, 'progress:1034')
  await app.capture('progress-failed')
})

test('preprocess-member', async ({ app }) => {
  await withTeam(app.page)
  await openMember(app, 'email_preprocess_agent')
  await openRecord(app, 'email:1004')
  await app.capture('preprocess-done', { narrow: true })
  await openRecord(app, `email:${FAILED_EMAIL}`)
  await app.capture('preprocess-failed')
})

test('governance-member', async ({ app }) => {
  await withTeam(app.page)
  await openMember(app, 'contact_governance_agent')
  await openRecord(app, 'run:401')
  await app.capture('governance-run')
})

test('matter-member', async ({ app }) => {
  await withTeam(app.page)
  await openMember(app, MATTER)
  await app.capture('matter-conversations')
})

for (const [name, id] of [
  ['matter', MATTER],
  ['daily', 'daily_email_digest'],
  ['weekly', 'weekly_email_digest'],
  ['preprocess', 'email_preprocess_agent'],
  ['progress', 'project_progress_sync'],
  ['profile', 'contact_profile_agent'],
  ['governance', 'contact_governance_agent'],
  ['search', 'email_search_agent']
] as const) {
  test(`settings-${name}`, async ({ app }) => {
    await withTeam(app.page)
    await openMember(app, id)
    await openTab(app, '设置')
    await app.capture(`settings-${name}`, { tall: true })
  })
}

test('settings-custom', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await openMember(app, 'release_helper')
  await openTab(app, '设置')
  await app.capture('settings-custom', { narrow: true })
  await page.getByRole('textbox').first().fill('Release helper, revised')
  await app.capture('settings-unsaved')
})

test('settings-manual', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  // 「不定时」的成员没有立即运行，顶部条和菜单里都没有。
  await patch(page, '/api/report-agents', (agents: { id: string; trigger: unknown }[]) => {
    for (const agent of agents) if (agent.id === 'release_helper') agent.trigger = null
  })
  await openMember(app, 'release_helper')
  await openTab(app, '设置')
  await app.capture('settings-manual')
})

const HELPER = 'release_helper'

/** 打开 Release helper 的设置，各项开关、外部服务、规则都有。`helper` 改它这一行。 */
async function openHelperSettings(app: App, helper: () => Record<string, unknown>): Promise<void> {
  await withTeam(app.page, { helper })
  await withCapabilities(app.page)
  await openMember(app, HELPER)
  await openTab(app, '设置')
}

test('settings-full', async ({ app }) => {
  await openHelperSettings(app, () => ({ trigger: MANY_TRIGGERS, tool_policy: RICH_POLICY }))
  await app.capture('settings-full', { narrow: true, tall: true })
})

test('trigger', async ({ app }) => {
  const { page } = app
  await openHelperSettings(app, () => ({ trigger: MANY_TRIGGERS }))
  const rows = page.locator('[data-trigger-row]')
  for (const [name, index] of [
    ['trigger-email', 1],
    ['trigger-calendar', 2],
    ['trigger-legacy-cron', 3]
  ] as const) {
    await app.click(rows.nth(index).getByRole('button', { name: '编辑' }))
    await app.capture(name, { tall: true })
  }
  await app.click(page.getByRole('button', { name: /^不定时/ }))
  await app.capture('trigger-off', { tall: true })
})

test('capability', async ({ app }) => {
  const { page } = app
  await openHelperSettings(app, () => ({ tool_policy: { ...RICH_POLICY, grant_exec: false } }))
  await app.click(page.getByRole('combobox', { name: '命令与本机文件' }))
  await app.click(page.getByRole('option', { name: '开启' }))
  await app.click(page.getByRole('button', { name: /^工具白名单：已选/ }))
  await app.capture('capability-confirm', { tall: true })
})

test('capability-unavailable', async ({ app }) => {
  const { page } = app
  await withTeam(page)
  await patch(page, '/api/chat/config', (data) => {
    data.webToolsEnabled = false
    data.execPolicyEnabled = false
    data.connectorToolsEnabled = false
  })
  await fail(page, '/api/agent-runs/tool-options')
  await openMember(app, HELPER)
  await openTab(app, '设置')
  await app.capture('capability-unavailable', { tall: true })
})

test('rule', async ({ app }) => {
  const { page } = app
  await openHelperSettings(app, () => ({ tool_policy: RICH_POLICY }))
  await app.click(page.getByRole('button', { name: '新建规则' }))
  await app.capture('rule-tool', { tall: true })
  await app.click(page.getByRole('tab', { name: '自动运行技能脚本' }))
  await app.click(page.getByRole('combobox', { name: '技能' }))
  await app.click(page.getByRole('option', { name: 'release-notes' }))
  await app.click(page.getByRole('button', { name: '添加参数' }))
  await app.capture('rule-exec', { tall: true })
  await app.click(page.getByRole('button', { name: '创建', exact: true }))
  await app.capture('rule-invalid', { tall: true })
  await app.click(page.getByRole('tab', { name: '访问联网域名免审批' }))
  await page.getByPlaceholder(/^域名或完整 URL/).fill('docs.example.com')
  await app.click(page.getByRole('button', { name: '创建', exact: true }))
  await app.capture('rule-confirm', { tall: true })
})

test('avatar', async ({ app }) => {
  const { page } = app
  await openHelperSettings(app, () => ({}))
  await app.click(page.getByRole('button', { name: '换头像' }))
  await app.capture('avatar')
  await app.click(page.getByTestId('avatar-customize'))
  await app.capture('avatar-customize')
  await page
    .getByTestId('avatar-upload-input')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') })
  await app.settle()
  await app.capture('avatar-upload-failed')
})

test('settings-errors', async ({ app }) => {
  const { page } = app
  await openHelperSettings(app, () => ({ trigger: MANY_TRIGGERS }))
  const title = page.getByPlaceholder('如 DMS 审批助手')
  const save = page.getByRole('button', { name: '保存', exact: true })
  await title.fill('')
  await app.click(save)
  await app.capture('settings-invalid')
  await title.fill('Release helper, revised')
  await app.click(page.locator('[data-trigger-row]').nth(1).getByRole('button', { name: '编辑' }))
  await page.getByRole('textbox', { name: '主题' }).fill('(')
  await app.click(save)
  await app.capture('settings-invalid-trigger')
  await page.getByRole('textbox', { name: '主题' }).fill('^Weekly')
  await page.route('**/api/report-agents/**', (route) =>
    route.request().method() === 'GET'
      ? route.fallback()
      : route.fulfill({
          status: 500,
          json: {
            status: 'error',
            schema_version: 1,
            data: null,
            error: { code: 'E_INTERNAL', message: 'sample failure' },
            meta: {}
          }
        })
  )
  await app.click(save)
  await page.getByText('没保存上', { exact: false }).first().waitFor()
  // 报错行一出一进，滚动锚定停的位置不固定。
  await page
    .locator('[data-trigger-row]')
    .nth(1)
    .evaluate((row) => row.scrollIntoView({ block: 'center' }))
  await app.capture('settings-save-failed')
})

test('settings-draft', async ({ app }) => {
  const { page } = app
  let description = 'Collects open release items.'
  await openHelperSettings(app, () => ({ description }))
  await page.getByPlaceholder('如 DMS 审批助手').fill('Release helper, revised')
  await selectMember(app, 'daily_email_digest')
  await selectMember(app, HELPER)
  await openTab(app, '设置')
  await app.capture('draft-restored')
  await selectMember(app, 'daily_email_digest')
  // 别处改了这位成员：启停另一位会让列表重新读取，读到的是新的说明。
  description = 'Collects open release items and drafts a note.'
  await app.click(page.getByRole('switch', { name: '启用此 Agent' }))
  await selectMember(app, HELPER)
  await openTab(app, '设置')
  await app.capture('draft-conflict')
})
