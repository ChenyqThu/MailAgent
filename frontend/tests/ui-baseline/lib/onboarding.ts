// 首次引导的造数。主进程通道全是编造的回应：不写本机配置，不开系统授权，不起后台服务。
import { desktop, returns } from './desktop'
import type { App } from './test'

/** electron/main/lib/window-config.ts 的 ONBOARDING_WINDOW。 */
const SIZE = { width: 768, height: 640 }

const DEFAULTS: Record<string, string> = {
  'onboarding:status': returns({ state: 'new', missing: [] }),
  'onboarding:detectLegacy': returns({ found: false }),
  'onboarding:checkEnv': returns({
    os: 'pass',
    pythonRuntime: 'pass',
    dataWritable: 'pass',
    fda: 'pass',
    automation: 'warn'
  }),
  'onboarding:listMailAccounts': returns({
    accounts: ['Sample Mail', 'Work'],
    mailboxes: ['收件箱', '发件箱', '归档', 'Projects', 'Receipts']
  }),
  'onboarding:commitConfig': returns({ ok: true, ready: true, notionEnabled: false }),
  'onboarding:syncProgress': returns({
    exists: true,
    total: 4200,
    byStatus: {},
    synced: 1260,
    dbVersion: 87,
    ready: true
  }),
  'onboarding:llmProviderStatus': returns({ enabled: true }),
  'onboarding:llmProviderSave': returns({ ok: true }),
  'onboarding:llmProviderTest': returns({ ok: true, latencyMs: 412 }),
  'onboarding:finalize': 'NEVER',
  'onboarding:bootBackend': 'NEVER'
}

export async function openOnboarding(app: App, ipc: Record<string, string> = {}): Promise<void> {
  await desktop(app.page, { ipc: { ...DEFAULTS, ...ipc } })
  await app.openWindow('onboarding=1', SIZE)
}

/** 点主按钮；到第几步由界面自己决定。 */
export const next = (app: App): Promise<void> =>
  app.click(app.page.locator('button[type="submit"]'))

/** 没填全时主按钮看着是禁用的，但点了会把缺的那几项标出来。 */
export async function nextBlocked(app: App): Promise<void> {
  await app.page.locator('button[type="submit"]').click({ force: true })
  await app.settle()
}

/** 用 Mail.app 收信，一直走到「连接 Notion 与邮箱」。 */
export async function toConfig(app: App): Promise<void> {
  for (let i = 0; i < 3; i++) await next(app)
}

export async function fillConfig(app: App): Promise<void> {
  const { page } = app
  await page.getByRole('combobox', { name: 'Mail.app 账户名' }).selectOption('Sample Mail')
  await page.getByRole('textbox', { name: /用户邮箱/ }).fill('me@example.com')
}

/** 走到「连接 Notion 与邮箱」，邮件源选 DavMail。 */
export async function toDavmailConfig(app: App): Promise<void> {
  const { page } = app
  await next(app)
  await app.click(page.getByRole('radio', { name: /DavMail/ }))
  await app.click(page.getByRole('checkbox'))
  await next(app)
  await next(app)
}

export const davmailStatus = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  managed: true,
  running: false,
  installed: false,
  version: '7.1.0',
  rootDir: '/tmp/sample',
  java: { found: false },
  config: { hasToken: false },
  ports: {
    host: '127.0.0.1',
    imapPort: 1143,
    smtpPort: 1025,
    caldavPort: 1081,
    imapReachable: false,
    smtpReachable: false
  },
  externalBridgeUp: false,
  ...extra
})

export const detected = (up: boolean): string =>
  returns({
    bridgeUp: up,
    imapReachable: up,
    smtpReachable: up,
    host: '127.0.0.1',
    imapPort: 1143,
    smtpPort: 1025,
    detected: {}
  })
