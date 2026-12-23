import { emit, reply, returns } from '../lib/desktop'
import {
  davmailStatus,
  detected,
  fillConfig,
  next,
  nextBlocked,
  openOnboarding,
  toConfig,
  toDavmailConfig
} from '../lib/onboarding'
import { test } from '../lib/test'

test('steps', async ({ app }) => {
  const { page } = app
  await openOnboarding(app)
  await app.capture('welcome')
  await next(app)
  await app.capture('backend')
  await next(app)
  await app.capture('env')
  await next(app)
  await app.capture('config', { tall: true })
  await fillConfig(app)
  await next(app)
  await app.capture('sync-ready')
  await next(app)
  await app.capture('model')
  await page.getByRole('combobox', { name: '服务商' }).selectOption({ index: 1 })
  await page.getByLabel(/API 密钥/).fill('sample-key')
  await app.click(page.getByRole('button', { name: '保存并测试连接' }))
  await app.capture('model-saved', { tall: true })
  await next(app)
  await app.capture('features')
  await next(app)
  await app.capture('done', { tall: true })
  await app.click(page.getByRole('button', { name: '进入主窗口' }))
  await app.capture('launching')
})

test('welcome-returning', async ({ app }) => {
  await openOnboarding(app, {
    'onboarding:status': returns({ state: 'config-incomplete', missing: ['USER_EMAIL'] }),
    'onboarding:detectLegacy': returns({ found: true, emailCount: 5310 })
  })
  await app.capture('welcome-returning', { tall: true })
})

test('env-problems', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'onboarding:checkEnv': returns({
      os: 'pass',
      pythonRuntime: 'pass',
      dataWritable: 'pass',
      fda: 'fail',
      automation: 'warn'
    })
  })
  await next(app)
  await next(app)
  await app.capture('env-permission', { tall: true })
  await reply(
    page,
    'onboarding:checkEnv',
    returns({ os: 'fail', pythonRuntime: 'fail', dataWritable: 'pass', fda: 'pass' })
  )
  await app.click(page.getByRole('button', { name: '重新检测' }))
  await app.capture('env-blocked', { tall: true })
  await reply(page, 'onboarding:checkEnv', 'NEVER')
  await page.getByRole('button', { name: '重新检测' }).click()
  await app.capture('env-checking')
})

test('config-errors', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'onboarding:listMailAccounts': returns({ accounts: [], mailboxes: [] }),
    'onboarding:commitConfig': returns({
      ok: false,
      error: { code: 'E_BACKEND_FAILED', message: '后台服务没有启动成功，请重试。' }
    })
  })
  await toConfig(app)
  await page.getByLabel(/^Notion 密钥/).fill('sample')
  await nextBlocked(app)
  await app.capture('config-errors', { tall: true })
  await page.getByRole('textbox', { name: /Mail.app 账户名/ }).fill('Sample Mail')
  await page.getByRole('textbox', { name: /用户邮箱/ }).fill('me@example.com')
  await next(app)
  await app.capture('config-failed', { tall: true })
})

test('config-notion', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'notionOauth:start': returns({ ok: true, attemptId: 'a1' }),
    'notionOauth:listDatabases': returns([
      { id: 'd1', title: 'Sample mail', role: 'email', valid: true, missing: [], warnings: [] },
      {
        id: 'd2',
        title: 'Sample calendar',
        role: 'calendar',
        valid: true,
        missing: [],
        warnings: ['Location']
      }
    ])
  })
  await toConfig(app)
  await app.click(page.getByRole('button', { name: '连接 Notion', exact: true }))
  await app.capture('notion-waiting', { tall: true })
  await emit(page, 'notionOauth:status', { attemptId: 'a1', phase: 'need_selection' })
  await app.settle()
  await app.capture('notion-choose', { tall: true })
  await emit(page, 'notionOauth:status', {
    attemptId: 'a1',
    phase: 'done',
    workspaceName: 'Sample space',
    emailDbTitle: 'Sample mail',
    calendarDbTitle: 'Sample calendar'
  })
  await app.settle()
  await app.capture('notion-done', { tall: true })
})

test('davmail-install', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'onboarding:detectDavmail': detected(false),
    'davmailManaged:status': returns(davmailStatus()),
    'davmailManaged:setup': returns({
      ok: false,
      error: { code: 'E', message: '没能下载 DavMail，请检查网络后重试。', detail: 'sample' }
    })
  })
  await next(app)
  await app.click(page.getByRole('radio', { name: /DavMail/ }))
  await app.capture('backend-davmail', { tall: true })
  await nextBlocked(app)
  await app.capture('backend-ack')
  await app.click(page.getByRole('checkbox'))
  await next(app)
  await next(app)
  await app.capture('davmail', { tall: true })
  await app.click(page.getByRole('button', { name: /Entra ID/ }))
  await page.getByRole('button', { name: /一键部署并启动/ }).click()
  await nextBlocked(app)
  await app.capture('davmail-failed', { tall: true })
})

test('davmail-login', async ({ app }) => {
  await openOnboarding(app, {
    'onboarding:detectDavmail': detected(false),
    'davmailManaged:status': returns(
      davmailStatus({
        installed: true,
        running: true,
        java: { found: true, version: '17.0.9', source: 'managed' },
        config: { authPreset: 'official_oidc', hasToken: false }
      })
    )
  })
  await toDavmailConfig(app)
  await app.capture('davmail-login', { tall: true })
})

test('davmail-external', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'onboarding:detectDavmail': detected(true),
    'davmailManaged:status': 'FAIL'
  })
  await toDavmailConfig(app)
  await app.click(page.getByRole('switch', { name: '使用内置共享密钥' }))
  await app.click(page.getByRole('button', { name: /高级连接设置/ }))
  await app.capture('davmail-external', { tall: true })
})

test('folders', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'onboarding:detectDavmail': detected(true),
    'davmailManaged:status': 'FAIL'
  })
  await toDavmailConfig(app)
  await page.getByRole('textbox', { name: /用户邮箱/ }).fill('me@example.com')
  await next(app)
  await app.click(page.getByRole('checkbox', { name: 'Projects' }))
  await app.capture('folders')
})

test('folders-failed', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    'onboarding:detectDavmail': detected(true),
    'davmailManaged:status': 'FAIL'
  })
  await page.route('**/api/folder/**', (route) => route.abort())
  await toDavmailConfig(app)
  await page.getByRole('textbox', { name: /用户邮箱/ }).fill('me@example.com')
  await next(app)
  await page.getByRole('button', { name: '重新获取列表' }).waitFor()
  await app.capture('folders-failed')
})

test('sync-waiting', async ({ app }) => {
  await openOnboarding(app, {
    'onboarding:syncProgress': returns({
      exists: false,
      total: 0,
      byStatus: {},
      synced: 0,
      dbVersion: null,
      ready: false
    })
  })
  await toConfig(app)
  await fillConfig(app)
  await next(app)
  await app.capture('sync-waiting')
})

const LEGACY = {
  'onboarding:detectLegacy': returns({
    found: true,
    oldDataPath: '~/Documents/Sample',
    emailCount: 5310
  })
}

test('import', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    ...LEGACY,
    'onboarding:legacyInherit': returns({ ok: true }),
    'onboarding:legacyMigrate': returns({
      ok: false,
      error: { code: 'E_NOT_READY', message: '旧数据还在升级，数据较多时需要几分钟。' }
    }),
    'onboarding:legacyVerify': returns({
      verified: true,
      checks: [
        { key: 'version', label: '数据库版本正确', pass: true },
        { key: 'rows', label: '邮件数量一致', pass: true }
      ]
    })
  })
  await app.click(page.getByRole('button', { name: /从旧目录导入/ }))
  await app.capture('import')
  await app.click(page.getByRole('button', { name: '安全复制并迁移' }))
  await app.capture('import-upgrading')
  await app.click(page.getByRole('button', { name: '重新检查' }))
  await app.capture('import-checked')
  await app.click(page.getByRole('button', { name: '查看补全建议' }))
  await app.capture('import-backfill', { tall: true })
})

test('import-problems', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    ...LEGACY,
    'onboarding:legacyInherit': returns({
      ok: false,
      error: { code: 'E_DOUBLE_WRITER', message: '旧数据刚刚还在被写入。请先退出旧版，再重试。' }
    })
  })
  await app.click(page.getByRole('button', { name: /从旧目录导入/ }))
  await app.click(page.getByRole('button', { name: '安全复制并迁移' }))
  await app.capture('import-running')
})

test('import-rolled-back', async ({ app }) => {
  const { page } = app
  await openOnboarding(app, {
    ...LEGACY,
    'onboarding:legacyInherit': returns({ ok: true }),
    'onboarding:legacyMigrate': returns({
      ok: false,
      error: { code: 'E_SCHEMA', message: '迁移失败。' }
    }),
    'onboarding:legacyRollback': returns({ ok: true })
  })
  await app.click(page.getByRole('button', { name: /从旧目录导入/ }))
  await app.click(page.getByRole('button', { name: '安全复制并迁移' }))
  await app.capture('import-rolled-back')
})
