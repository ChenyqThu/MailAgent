// 设置页和运维页的状态造数：造数脚本造不出、只能在浏览器里改响应或改桌面桩的那部分。
// 全部内容都是虚构的。改响应用的函数要在 open() 之前调。
/* eslint-disable @typescript-eslint/no-explicit-any -- 页面里的桩和各接口的响应形状不同 */
import type { Page } from '@playwright/test'

import { APP_URL, NOW_MS } from './constants'
import { patch } from './patch'

export const NOW_S = Math.floor(NOW_MS / 1000)
export const HOUR_MS = 3_600_000
export const DAY_S = 86_400

/** 某个接口（某个方法）直接给一份响应，不问后端。 */
export async function reply(
  page: Page,
  path: string,
  data: unknown,
  method = 'GET'
): Promise<void> {
  await page.route(
    (url) => url.origin === new URL(APP_URL).origin && url.pathname === path,
    (route) =>
      route.request().method() === method
        ? route.fulfill({
            json: { status: 'success', schema_version: 1, data, error: null, meta: {} }
          })
        : route.fallback()
  )
}

/** 改 .env 快照里的几项。同一个接口只认最后一次改写，要改的键一次给全。 */
export async function env(page: Page, values: Record<string, string>): Promise<void> {
  await patch(page, '/api/env', (data) => Object.assign(data.values, values))
}

/** 打开 /chat/config 里的几个功能开关。 */
export async function chatFlags(page: Page, ...flags: string[]): Promise<void> {
  await patch(page, '/api/chat/config', (data) => {
    for (const flag of flags) data[flag] = true
  })
}

/** 假桌面环境的 IPC：给指定通道固定的回答。 */
export async function ipc(page: Page, replies: Record<string, unknown>): Promise<void> {
  await page.addInitScript((map) => {
    const bridge = (window as any).electron.ipcRenderer
    const invoke = bridge.invoke
    bridge.invoke = (channel: string, ...args: unknown[]) =>
      channel in map ? Promise.resolve(map[channel]) : invoke(channel, ...args)
  }, replies)
}

/** Teams 连接状态：桌面桩和接口一起改。 */
export async function teamsStatus(page: Page, over: Record<string, unknown>): Promise<void> {
  await page.addInitScript((value) => {
    const teams = (window as any).api.teams
    const status = teams.status
    teams.status = async () => ({ ...(await status()), ...value })
  }, over)
  // 这条改写盖过 network.ts 里的那条，连接状态要在这里补上。
  await patch(page, '/api/teams/status', (data) => Object.assign(data, { connected: true }, over))
}

export const TEAMS_SIGNED_OUT = {
  connected: false,
  hasSession: false,
  account: null,
  authState: 'AUTH_REQUIRED'
}

/** 内置托管的 DavMail 在正常运行。 */
export const DAVMAIL_RUNNING = {
  managed: true,
  running: true,
  installed: true,
  version: '7.1.0',
  rootDir: '/Users/example/davmail',
  java: { found: true, version: '21.0.4', major: 21, source: 'managed' },
  config: {
    authPreset: 'official_oidc',
    imapPort: 1143,
    smtpPort: 1025,
    caldavPort: 1080,
    hasToken: true
  },
  ports: {
    host: '127.0.0.1',
    imapPort: 1143,
    smtpPort: 1025,
    caldavPort: 1080,
    imapReachable: true,
    smtpReachable: true
  },
  externalBridgeUp: false,
  verifiedAccount: 'me@example.com',
  verifiedConfigFingerprint: JSON.stringify([
    'official_oidc',
    'facd6cff-a294-4415-b59f-c5b01937d7bd',
    'common',
    'https://login.microsoftonline.com/common/oauth2/nativeclient',
    ''
  ])
}

export const NOTION_CONNECTED = {
  NOTION_TOKEN: '***',
  NOTION_WORKSPACE_ID: 'ws-demo',
  NOTION_WORKSPACE_NAME: 'Demo Workspace',
  EMAIL_DATABASE_ID: 'db-mail-demo',
  CALENDAR_DATABASE_ID: 'db-calendar-demo'
}

const database = (
  id: string,
  title: string,
  role: string,
  missing: string[] = []
): Record<string, unknown> => ({
  id,
  title,
  role,
  valid: missing.length === 0,
  missing,
  warnings: []
})

/** 点「连接 Notion」后停在选数据库这一步。 */
export async function notionNeedsSelection(page: Page): Promise<void> {
  const candidates = [
    database('db-mail', 'Mail archive', 'email'),
    database('db-mail-old', 'Mail archive (old)', 'email', ['Message ID']),
    database('db-calendar', 'Team calendar', 'calendar'),
    database('db-other', 'Reading list', 'unknown')
  ]
  await page.addInitScript((list) => {
    const bridge = (window as any).electron.ipcRenderer
    const invoke = bridge.invoke
    const listeners: ((...args: unknown[]) => void)[] = []
    bridge.on = (channel: string, listener: (...args: unknown[]) => void) => {
      if (channel === 'notionOauth:status') listeners.push(listener)
      return () => undefined
    }
    bridge.invoke = (channel: string, ...args: unknown[]) => {
      if (channel === 'notionOauth:start') {
        setTimeout(() => {
          for (const send of listeners) send({}, { attemptId: 'a1', phase: 'need_selection' })
        }, 100)
        return Promise.resolve({ ok: true, attemptId: 'a1' })
      }
      if (channel === 'notionOauth:listDatabases') return Promise.resolve(list)
      return invoke(channel, ...args)
    }
  }, candidates)
}

export const historyRunning = {
  job_id: 'job-demo',
  status: 'running',
  phase: 'syncing',
  since: '2026-03-04',
  until: '2026-03-18',
  counts: {
    scanned: 320,
    existing: 180,
    added: 96,
    processed: 140,
    notion_synced: 60,
    local_only: 36,
    failed: 2,
    empty_msgid: 0
  },
  progress_done: 140,
  progress_total: 320,
  complete: false,
  covered_from: null,
  cancel_requested: false,
  started_at: NOW_S - 600,
  finished_at: null,
  updated_at: NOW_S - 5,
  last_error: null
}

/** 模型服务商：默认的那个换成示例地址，另加两个，其中一个测试失败。 */
export async function providers(page: Page): Promise<void> {
  await patch(page, '/api/llm/providers', (data) => {
    const first = data.providers[0]
    first.baseUrl = 'https://llm.example.com'
    const tested = (ok: boolean, error: string | null): Record<string, unknown> => ({
      ok,
      error,
      testedAt: NOW_MS - HOUR_MS,
      stale: false
    })
    data.providers.push(
      {
        ...first,
        id: 'lab-gateway',
        protocol: 'openai',
        displayName: 'Lab gateway',
        baseUrl: 'https://lab.example.com/v1',
        isDefault: false,
        sortOrder: 1,
        privacyMaskEnabled: true,
        keyCount: 2,
        keyLast4: '9f2e',
        extraKeyLast4s: ['7a1c'],
        headerNames: ['x-team'],
        enabledModelCount: 2,
        totalModelCount: 3,
        lastTest: tested(false, '401 invalid api key')
      },
      {
        ...first,
        id: 'spare-gateway',
        protocol: 'openai',
        displayName: 'Spare gateway',
        baseUrl: 'https://spare.example.com/v1',
        isDefault: false,
        enabled: false,
        sortOrder: 2,
        lastTest: tested(true, null)
      }
    )
  })
  const model = (id: string, enabled: boolean, source = 'fetched'): Record<string, unknown> => ({
    id,
    displayName: null,
    groupName: null,
    enabled,
    capabilities: { tools: true, vision: enabled, reasoning: enabled },
    maxOutput: 64_000,
    contextWindow: 1_000_000,
    source,
    fetchedAt: NOW_MS - HOUR_MS
  })
  await reply(page, '/api/llm/providers/lab-gateway/models', {
    provider: 'lab-gateway',
    models: [
      model('lab-large', true),
      model('lab-small', true),
      model('lab-preview', false, 'manual')
    ],
    fetchedNew: 0,
    error: null
  })
}

export async function privacyRules(
  page: Page,
  builtIn: Record<string, boolean> = {}
): Promise<void> {
  await patch(page, '/api/llm/providers/privacy-config', (data) => {
    Object.assign(data.config.builtIn, builtIn)
    data.config.customRules = [
      { id: 'r1', name: 'Employee id', pattern: 'EMP-\\d{6}', tag: 'EMPLOYEE_ID', enabled: true },
      { id: 'r2', name: 'Ticket id', pattern: 'TCK-\\d{4}', tag: 'TICKET_ID', enabled: false }
    ]
    const hit = (category: string, count: number): Record<string, unknown> => ({
      category,
      count,
      updatedAt: NOW_MS
    })
    data.hits = { total: 17, byCategory: [hit('email', 11), hit('phone', 4), hit('secret', 2)] }
  })
}

/** 规则、免审批记录、本任务授权各给一些。 */
export async function standingRules(page: Page): Promise<void> {
  const rule = {
    id: 7,
    action_class: 'mail_send_internal',
    level: 'allow_if',
    scope_kind: 'global',
    scope_matter_id: null,
    scope_matter_public_id: null,
    scope_agent_id: null,
    recipients: ['team@example.com'],
    created_via: 'settings',
    hit_count: 3,
    last_hit_at: NOW_MS - 2 * HOUR_MS,
    created_at: NOW_MS - 120 * HOUR_MS,
    revoked_at: null
  }
  await reply(page, '/api/standing-rules', {
    items: [
      rule,
      { ...rule, id: 8, level: 'deny', recipients: null, hit_count: 0, last_hit_at: null }
    ],
    revoked: [{ ...rule, id: 5, revoked_at: NOW_MS - 24 * HOUR_MS }]
  })
  await reply(
    page,
    '/api/standing-rules/preview',
    {
      action_class: 'mail_send_internal',
      levels: ['ask', 'allow_if'],
      scopes: [
        {
          scope_kind: 'global',
          scope_matter_id: null,
          scope_matter_public_id: null,
          scope_agent_id: null
        }
      ],
      suggested_recipients: [],
      floors: []
    },
    'POST'
  )
  await reply(page, '/api/standing-rules/hits', {
    has_more: true,
    next_cursor: 'next',
    total: 12,
    items: [
      {
        id: 1,
        basis: 'rule',
        rule_id: 7,
        grant_id: null,
        outcome: 'allowed',
        floor_code: null,
        action_class: 'mail_send_internal',
        tool_name: 'email_send',
        context_mode: 'manual_chat',
        session_id: null,
        agent_id: null,
        job_id: null,
        tool_call_id: 'call-1',
        recipients: ['team@example.com'],
        consumed_at: NOW_MS - 2 * HOUR_MS,
        schedule_id: null,
        created_at: NOW_MS - 2 * HOUR_MS,
        send_status: 'sent',
        cancel_reason: null,
        send_at: NOW_MS - 2 * HOUR_MS + 100_000
      }
    ]
  })
  await reply(page, '/api/standing-rules/task-grants', {
    items: [
      {
        id: 3,
        session_id: 'session-demo',
        action_class: 'mail_send_internal',
        recipients: ['team@example.com'],
        source_tool_call_id: 'call-2',
        created_at: NOW_MS - HOUR_MS,
        expires_at: NOW_MS + HOUR_MS,
        use_count: 1,
        last_used_at: NOW_MS - HOUR_MS / 2,
        revoked_at: null
      }
    ]
  })
}

/** 技能、技能草稿、命令白名单、飞书绑定，都给上内容。 */
export async function agentAbilities(page: Page): Promise<void> {
  await chatFlags(
    page,
    'execPolicyEnabled',
    'skillInstallEnabled',
    'skillCreatorEnabled',
    'agentPluginsEnabled'
  )
  await patch(page, '/api/agent/skills', (data) => {
    data.skills.push({
      name: 'release-notes',
      title: 'Release notes',
      description: 'Draft release notes from recent messages.',
      defaultEnabled: true,
      enabled: true,
      overridden: false,
      available: true,
      unavailableReason: null,
      toolCount: 1,
      scopes: [],
      sourceType: 'skill_pack',
      version: '1.2.0',
      sourceUri: 'https://example.com/release-notes.zip',
      installDir: '/Users/example/skills/release-notes',
      trustState: 'untrusted',
      lastError: 'tampered:scripts/run.py'
    })
  })
  await reply(page, '/api/agent/skills/release-notes/config', {
    name: 'release-notes',
    config: { language: 'en', maxItems: 20 }
  })
  await reply(page, '/api/agent/skills/release-notes/secrets', {
    secrets: [{ name: 'RELEASE_TOKEN', updatedAt: '2026-03-10T09:00:00Z' }]
  })
  await reply(page, '/api/agent/skills/drafts/draft-1', {
    id: 'draft-1',
    name: 'meeting-summary',
    status: 'valid',
    manifest: null,
    validation: { errors: [] },
    files: [{ path: 'SKILL.md', bytes: 420 }],
    createdAt: NOW_S - DAY_S,
    updatedAt: NOW_S - 3600
  })
  await reply(page, '/api/agent/skills/drafts/draft-1/file', {
    content: '# Meeting summary\n\nSummarize decisions and open questions.'
  })
  await reply(page, '/api/agent/skills/drafts', {
    drafts: [
      {
        id: 'draft-1',
        name: 'meeting-summary',
        status: 'valid',
        manifest: null,
        validation: { errors: [] },
        files: [{ path: 'SKILL.md', bytes: 420 }],
        createdAt: NOW_S - DAY_S,
        updatedAt: NOW_S - 3600
      }
    ]
  })
  const rule = {
    id: 1,
    capability: 'fs.read',
    matcher: { realpath_prefix: '/Users/example/Documents' },
    contextMode: 'manual_chat',
    agentId: null,
    enabled: true,
    note: null,
    createdAt: '2026-03-10T09:00:00Z',
    lastUsedAt: '2026-03-17T09:00:00Z',
    useCount: 4,
    dangerous: false
  }
  await reply(page, '/api/agent/policy/rules', {
    rules: [
      rule,
      {
        ...rule,
        id: 2,
        capability: 'net.fetch',
        matcher: { origin: 'https://docs.example.com' },
        enabled: false,
        dangerous: true,
        lastUsedAt: null,
        useCount: 0
      }
    ]
  })
  await patch(page, '/api/im/status', (data) =>
    Object.assign(data, {
      enabled: true,
      connection_status: 'connected',
      connected_at: NOW_MS - HOUR_MS,
      last_event_at: NOW_MS - 60_000,
      bound_open_id: 'ou_demo',
      bound_at: NOW_MS - 24 * HOUR_MS,
      bot_app_name: 'Demo bot',
      bot_app_id: 'cli_demo',
      credential_present: true,
      credential_updated_at: NOW_S - DAY_S
    })
  )
}

/** 连接器：一个已连接、一个授权失效、两个本机托管。 */
export async function connectors(page: Page): Promise<void> {
  // 系统授权读的是跑测试那台机器的真实状态，固定下来。
  const permissions = {
    platform: 'darwin',
    accessibility: 'granted',
    screen_recording: 'denied',
    source: 'backend'
  }
  await reply(page, '/api/connector/system-permissions', permissions)
  await ipc(page, { 'systemPermissions:check': permissions })
  const row = (
    id: string,
    name: string,
    over: Record<string, unknown> = {}
  ): Record<string, unknown> => ({
    connector_id: id,
    display_name: name,
    status: 'connected',
    enabled: true,
    preprocess_enabled: false,
    scopes: null,
    last_error: null,
    last_synced_at: NOW_S - 3600,
    source: 'direct',
    credential: {
      has_tokens: true,
      has_client_info: true,
      expires_at: null,
      scope: null,
      updated_at: NOW_S - DAY_S
    },
    flow: null,
    server_url: `https://${id}.example.com/mcp`,
    transport: 'http',
    superseded_by_catalog: false,
    ...over
  })
  const managed = (
    mode: string,
    modes: string[],
    permissions: string[] = []
  ): Record<string, unknown> => ({
    source: 'managed_local',
    transport: 'stdio',
    server_url: '',
    runtime_installed: true,
    runtime_version: '1.0.0',
    runtime_mode: mode,
    supported_modes: modes,
    requires_permissions: permissions,
    platform_supported: true,
    runtime_config: {}
  })
  const rows = [
    row('notion', 'Notion'),
    row('linear', 'Linear', { status: 'needs_reauth', last_error: 'token expired' }),
    row('browser_use', 'Browser Use', managed('headless', ['headless', 'headed', 'attach'])),
    row(
      'desktop_use',
      'Desktop Use',
      managed('observe', ['observe', 'control'], ['accessibility', 'screen_recording'])
    )
  ]
  const ids = rows.map((r) => r.connector_id)
  await patch(page, '/api/connector', (data) => {
    data.connectors = rows
  })
  await patch(page, '/api/connector/catalog', (data) => {
    for (const entry of data.entries) entry.configured = ids.includes(entry.connector_id)
  })
  const tool = (
    name: string,
    crud: string,
    mode: string,
    destructive = false
  ): Record<string, unknown> => ({
    name,
    description: `Sample tool ${name}.`,
    input_schema_json: null,
    output_schema_json: null,
    crud_type: crud,
    destructive,
    mode_override: null,
    effective_mode: mode,
    orphan: false,
    first_seen_at: NOW_S - DAY_S,
    last_seen_at: NOW_S - 3600
  })
  for (const id of ids) {
    await reply(page, `/api/connector/${id}/tools`, {
      tools: [
        tool('search_pages', 'read', 'auto'),
        tool('get_page', 'read', 'auto'),
        tool('update_page', 'update', 'ask'),
        tool('delete_page', 'write', 'ask', true)
      ]
    })
  }
}

const mcpKey = (
  id: string,
  label: string,
  over: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id,
  label,
  key_prefix: `mak_${id}`,
  scopes: ['email:read'],
  preset: 'readonly',
  base: 'readonly',
  extra: [],
  custom: false,
  created_at: NOW_S - 9 * DAY_S,
  last_used_at: NOW_S - 3600,
  expires_at: null,
  revoked_at: null,
  active: true,
  ...over
})

export async function mcpKeys(page: Page): Promise<void> {
  await patch(page, '/api/mcp-service/status', (data) => {
    data.active_key_count = 2
  })
  await reply(page, '/api/mcp-service/keys', {
    keys: [
      mcpKey('a1b2', 'Laptop agent'),
      mcpKey('c3d4', 'Script key', { custom: true, base: null, preset: null, last_used_at: null }),
      mcpKey('e5f6', 'Old key', { active: false, revoked_at: NOW_S - DAY_S })
    ]
  })
}

const PHONE_INVITE = {
  state: 'waiting',
  expires_in: 120,
  name: 'iPhone 15 Pro',
  model: 'iPhone 15 Pro',
  digits: '482160',
  phone_id: null
}

/** 「手机」页的状态。`invite` 是正在添加的那一台走到了哪一步。 */
export async function phones(
  page: Page,
  { invite, ...over }: { invite?: string } & Record<string, unknown> = {}
): Promise<void> {
  const phone = { model: 'iPhone 15 Pro', added_at: NOW_S - 9 * DAY_S, delay_ms: null }
  await reply(page, '/api/phones', {
    supported: true,
    error_code: null,
    relay_connected: true,
    phones: [
      { ...phone, id: 'a', name: '我的 iPhone', last_seen_at: NOW_S, connection: 'direct' },
      {
        ...phone,
        id: 'b',
        name: '放在公司抽屉里专门用来测试新版本的那台旧手机',
        model: 'iPhone 13 mini',
        last_seen_at: NOW_S - 9 * DAY_S,
        connection: null
      }
    ],
    invite: invite ? { ...PHONE_INVITE, state: invite, phone_id: 'a' } : null,
    settings: { relay: '', keep_awake: true },
    ...over
  })
  // 二维码是编造的图案，不能用来配对。
  const path = Array.from({ length: 33 * 33 }, (_, i) => i)
    .filter((i) => (i * 7 + (i % 33) * (i % 5)) % 3 === 0)
    .map((i) => `M${i % 33} ${Math.floor(i / 33)}h1v1h-1z`)
    .join('')
  await reply(
    page,
    '/api/phones/invite',
    { url: 'mailagent://pair?sample', qr: { size: 33, path }, expires_in: 120 },
    'POST'
  )
}

/** 保存文件夹名单后，Projects 不再同步（保存会要求重启，并问要不要清理本地副本）。 */
export async function unsyncProjects(page: Page): Promise<void> {
  const folders = (
    [
      ['INBOX', '\\Inbox', 60],
      ['Sent', '\\Sent', 6],
      ['Projects', null, 5],
      ['Receipts', null, 3],
      ['Archive', null, 0]
    ] as const
  ).map(([name, system, count]) => ({
    imap_name: name,
    display_name: name,
    delimiter: '/',
    special_use: system,
    is_system: system !== null,
    has_children: false,
    parent: null,
    message_count: count,
    is_synced: name === 'Receipts'
  }))
  let saved = false
  await page.route(
    (url) => url.origin === new URL(APP_URL).origin && url.pathname.startsWith('/api/folder/'),
    (route) => {
      const { pathname } = new URL(route.request().url())
      const fulfill = (data: unknown): Promise<void> =>
        route.fulfill({
          json: { status: 'success', schema_version: 1, data, error: null, meta: {} }
        })
      if (pathname === '/api/folder/whitelist' && route.request().method() === 'PUT') {
        saved = true
        return fulfill({ folders: ['Receipts'], restart_required: true })
      }
      // 页面保存后会重新读文件夹列表，之后的结果里要去掉 Projects。
      if (pathname === '/api/folder/discover' && saved)
        return fulfill({
          folders,
          tree: folders.map((f) => ({ ...f, children: [] })),
          whitelist: ['Receipts']
        })
      return route.fallback()
    }
  )
}
