// 团队页专用的造数：成员、运行记录、过程、周报、预处理，加到后端的响应上，不进数据库。
import type { Page } from '@playwright/test'

import type {
  AgentRunHistoryItem,
  AgentRunLogItem,
  AgentRunStep,
  ProjectProgressRunItem
} from '../../../src/shared/api/types'
import { withConversation } from './chat'
import { APP_URL, NOW_MS } from './constants'
import { patch } from './patch'
import { connectors, reply } from './settings-fixtures'
import type { App } from './test'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const HELPER = 'release_helper'
const WATCHER = 'spring_watcher'
const BRIEFER = 'meeting_briefer'
const GOVERNANCE = 'contact_governance_agent'
const PROFILE = 'contact_profile_agent'

const origin = new URL(APP_URL).origin
const ok = (data: unknown, meta: object = {}): object => ({
  status: 'success',
  schema_version: 1,
  data,
  error: null,
  meta
})

/** 每周五 17:00。 */
const RULE = {
  freq: 'weekly',
  interval: 1,
  weekdays: [5],
  monthMode: 'date',
  monthDay: 1,
  ordinal: 1,
  weekday: 5,
  hour: 17,
  minute: 0,
  clamp: true
}

const TRIGGER = {
  v: 2,
  triggers: [
    {
      id: 't1',
      enabled: true,
      kind: 'schedule',
      rule: RULE,
      anchor: '2026-03-02',
      timezone: 'America/Los_Angeles'
    }
  ]
}

// ── 运行记录 ────────────────────────────────────────────────────────────────

const run = (
  jobId: number,
  ago: number,
  extra: Partial<AgentRunHistoryItem>
): AgentRunHistoryItem => ({
  jobId,
  agentId: HELPER,
  state: 'completed',
  summary: null,
  sessionId: null,
  createdAt: Math.floor((NOW_MS - ago) / 1000),
  finishedAt: Math.floor((NOW_MS - ago + 48_000) / 1000),
  durationSeconds: 48,
  steps: 4,
  tokens: { input: 5200, output: 640 },
  triggerKind: 'schedule',
  triggerFiredAtIso: new Date(NOW_MS - ago).toISOString(),
  ...extra
})

const runLog = (
  runLogId: number,
  agentId: string,
  ago: number,
  extra: Partial<AgentRunLogItem>
): AgentRunLogItem => ({
  kind: 'run_log',
  runLogId,
  jobId: runLogId,
  agentId,
  state: 'completed',
  summary: null,
  createdAt: new Date(NOW_MS - ago).toISOString(),
  finishedAt: new Date(NOW_MS - ago + 36_000).toISOString(),
  steps: 3,
  tokens: { inputTokens: 4100, outputTokens: 520 },
  durationSeconds: 36,
  triggerKind: 'schedule',
  triggerFiredAtIso: new Date(NOW_MS - ago).toISOString(),
  model: 'sample-model',
  ...extra
})

const LONG_SUMMARY =
  'Collected the open release items across pricing, onboarding, partner briefing and every regional dependency, then drafted a note for the team'

const RUNS: (AgentRunHistoryItem | AgentRunLogItem)[] = [
  run(101, 18 * MIN, {
    state: 'paused_pending',
    summary: '写好了发布说明，等你批准',
    sessionId: 51
  }),
  run(102, 3 * HOUR, { state: 'completed', summary: LONG_SUMMARY, sessionId: 52 }),
  run(103, 5 * HOUR, {
    state: 'failed',
    error: 'E_GATEWAY_DOWN',
    errorMessage: 'connect ECONNREFUSED (sample)',
    sessionId: 53
  }),
  run(104, DAY + HOUR, { state: 'failed', error: 'E_RUN_TIMEOUT', sessionId: 54 }),
  run(105, DAY + 3 * HOUR, { state: 'completed', summary: '没有新的未完成项', sessionId: 55 }),
  run(106, 2 * DAY, { state: 'skipped', triggerKind: 'email_filter' }),
  run(107, 3 * DAY, { state: 'completed', summary: '手动试跑一次', triggerKind: 'manual' }),
  run(108, 4 * DAY, {
    state: 'failed',
    error: 'E_ORPHANED',
    errorMessage: 'worker restarted (sample)'
  }),
  run(201, 2 * MIN, {
    agentId: BRIEFER,
    state: 'running',
    durationSeconds: null,
    finishedAt: null,
    sessionId: 61
  }),
  run(301, 6 * HOUR, { agentId: WATCHER, state: 'failed', error: 'E_RUN_TIMEOUT', sessionId: 71 }),
  run(401, 8 * HOUR, { agentId: GOVERNANCE, summary: '合并了 2 组重复联系人', sessionId: 81 }),
  runLog(501, 'daily_email_digest', 2 * HOUR, {
    summary: '两封邮件要在今天回复',
    reportId: 'daily_email_digest:daily:2026-03-18'
  }),
  runLog(502, 'daily_email_digest', DAY + 2 * HOUR, {
    state: 'failed',
    error: 'E_LLM: sample failure'
  }),
  runLog(503, PROFILE, 7 * HOUR, { summary: '更新了 6 位联系人的画像' }),
  runLog(504, 'project_progress_sync', 9 * HOUR, {
    summary: '同步 12 个项目',
    triggerKind: 'email_filter',
    triggerDetail: 'Weekly sync notes',
    progressEmailId: 1004
  })
]

const STEPS: AgentRunStep[] = [
  { seq: 1, kind: 'trig', name: 'schedule', detail: null },
  { seq: 2, kind: 'think', detail: '先读窗口内的邮件，再按优先级归类。' },
  {
    seq: 3,
    kind: 'tool',
    name: 'email_list',
    detail: '24 封邮件',
    payload: { input: { window_hours: 24 }, output: { total: 24 } },
    ok: true,
    ms: 820
  },
  {
    seq: 4,
    kind: 'tool',
    name: 'calendar_events_list',
    detail: '日历暂时读不到',
    ok: false,
    ms: 90
  },
  { seq: 5, kind: 'out', name: 'report', detail: '两封邮件要在今天回复。' }
]

/** 运行里的对话：第一条是几 KB 的触发指令，其后是思考、工具和回答。 */
const RUN_MESSAGES: Parameters<typeof withConversation>[1] = [
  {
    role: 'user',
    parts: [
      {
        type: 'text',
        text: `你是发布助理。\n${'读取本周和发布有关的邮件，列出还没有完成的事项，写明负责人和截止时间。\n'.repeat(8)}`
      }
    ]
  },
  {
    role: 'assistant',
    parts: [
      { type: 'reasoning', text: '先找邮件里还没定的事项，再写成说明。' },
      {
        type: 'tool-email_search',
        toolCallId: 'team-1',
        state: 'output-available',
        input: { query: 'release' },
        output: { items: [], total: 4 }
      },
      {
        type: 'tool-email_body',
        toolCallId: 'team-2',
        state: 'output-error',
        input: { internal_id: 1000 },
        errorText: 'E_INTERNAL: sample failure'
      },
      {
        type: 'text',
        text: '还有两件事没有完成：\n\n1. 法务确认赔偿条款，周四前\n2. 价格页中文文案，还没有人认领'
      }
    ]
  }
]

const PROGRESS: ProjectProgressRunItem[] = [
  {
    internalId: 1019,
    subject: 'Weekly sync notes',
    status: 'completed',
    startedAt: (NOW_MS - DAY) / 1000,
    completedAt: (NOW_MS - DAY + 21_000) / 1000,
    projectsTotal: 12,
    projectsCreated: 2,
    projectsUpdated: 9,
    projectsFailed: 1
  },
  {
    internalId: 1034,
    subject: 'Budget review for the demo lab',
    status: 'failed',
    startedAt: (NOW_MS - 8 * DAY) / 1000,
    completedAt: (NOW_MS - 8 * DAY + 4_000) / 1000,
    error: 'E_NO_ATTACHMENT: sample failure'
  }
]

export const FAILED_EMAIL = 1005
const PENDING_EMAIL = 1006

const LABELS = {
  ai_summary: '供应商把赔偿条款改了一处，需要法务确认后再回复。',
  urgency_reason: '对方要求在周四前答复，晚了会影响上线。',
  key_points: '• 赔偿上限改成合同总额\n• 付款周期不变\n• 周四前需要答复',
  mail_actions: ['reply'],
  recommended_actions: [
    { id: 'a1', title: '请法务看赔偿条款', detail: '附上改动前后的对比', confidence: 0.9 }
  ],
  reply_suggestion_md: '收到，我们周四前给你答复。'
}

type Row = Record<string, unknown>

/** 团队页的全部造数。在 open() 之前调。 */
export async function withTeam(
  page: Page,
  options: {
    runsTotal?: number
    steps?: 'fail'
    /** 改 Release helper 这一行。每次读取都会调，传函数可以让前后两次读到的不一样。 */
    helper?: () => Row
  } = {}
): Promise<void> {
  await patch(page, '/api/report-agents', (agents: Row[]) => {
    for (const agent of agents) {
      if (
        ['report', 'contact_profile', 'contact_governance', 'project_progress'].includes(
          String(agent.type)
        )
      )
        agent.enabled = true
      if (agent.id === HELPER) agent.trigger = TRIGGER
    }
    const helper = agents.find((agent) => agent.id === HELPER)
    if (!helper) return
    agents.push(
      { ...helper, id: BRIEFER, title: 'Meeting briefer', description: '每场会前整理一页背景。' },
      {
        ...helper,
        id: WATCHER,
        title: 'Spring launch watcher for every regional partner and open dependency',
        description: null
      }
    )
    if (options.helper) Object.assign(helper, options.helper())
  })
  await patch(page, '/api/agent-runs/pending-count', (data: Row) => {
    data.total = 1
    data.byAgent = { [HELPER]: 1 }
  })
  await page.route(
    (url) => url.origin === origin && url.pathname === '/api/agent-runs',
    (route) => {
      const query = new URL(route.request().url()).searchParams
      const agentId = query.get('agentId')
      const state = query.get('state')
      const offset = Number(query.get('offset') ?? 0)
      const all = RUNS.filter(
        (item) => (!agentId || item.agentId === agentId) && (!state || item.state === state)
      )
      const items = all.slice(offset, offset + Number(query.get('limit') ?? 20))
      return route.fulfill({
        json: ok(items, {
          total: agentId === HELPER ? (options.runsTotal ?? all.length) : all.length
        })
      })
    }
  )
  await page.route(
    (url) => url.origin === origin && /^\/api\/agent-runs\/run-log\/\d+\/steps$/.test(url.pathname),
    (route) =>
      options.steps === 'fail'
        ? route.fulfill({
            status: 500,
            json: {
              ...ok(null),
              status: 'error',
              error: { code: 'E_INTERNAL', message: 'sample failure' }
            }
          })
        : route.fulfill({ json: ok({ steps: STEPS }) })
  )
  await page.route(
    (url) => url.origin === origin && url.pathname === '/api/project-progress/runs',
    (route) => route.fulfill({ json: ok(PROGRESS) })
  )
  await patch(page, '/api/email/list-enriched', (rows: Row[]) => {
    for (const row of rows) {
      if (row.internal_id === FAILED_EMAIL) row.llm_status = 'failed'
      if (row.internal_id === PENDING_EMAIL) row.llm_status = 'pending'
    }
  })
  await page.route(
    (url) => url.origin === origin && url.pathname === '/api/email/ai-fields',
    async (route) => {
      const { internalIds } = route.request().postDataJSON() as { internalIds: number[] }
      return route.fulfill({
        json: ok(
          Object.fromEntries(
            internalIds.map((id) => {
              const failed = id === FAILED_EMAIL
              return [
                id,
                {
                  internal_id: id,
                  ai_model: 'sample-model',
                  llm_status: failed ? 'failed' : 'success',
                  latency_ms: 3200,
                  input_tokens: 2100,
                  output_tokens: 310,
                  retry_count: failed ? 3 : 0,
                  last_error: failed ? 'E_LLM: sample failure' : null,
                  labels_raw: failed ? null : LABELS
                }
              ]
            })
          )
        )
      })
    }
  )
  // 样本库里没有这位成员名下的会话。别的筛选条件照常问后端。
  await page.route(
    (url) =>
      url.origin === origin &&
      url.pathname === '/api/chat/sessions/all' &&
      ['agent', 'team'].includes(url.searchParams.get('origin') ?? ''),
    (route) => {
      const from = new URL(route.request().url()).searchParams.get('origin')
      return route.fulfill({ json: ok(TEAM_SESSIONS.filter((session) => session.origin === from)) })
    }
  )
  await withConversation(page, RUN_MESSAGES)
}

// ── 自定义成员的设置 ──────────────────────────────────────────────────────

const entry = (id: string, enabled: boolean, fields: Row): Row => ({ id, enabled, ...fields })

/** 四种触发条件都有，第一条在编辑。 */
export const MANY_TRIGGERS = {
  v: 2,
  triggers: [
    TRIGGER.triggers[0],
    entry('t2', true, {
      kind: 'email_filter',
      sender_pattern: 'vendor@',
      subject_pattern: '^Weekly',
      folders: ['INBOX', 'Projects'],
      thread_ids: ['sample-thread-1']
    }),
    entry('t3', false, {
      kind: 'calendar_before_start',
      lead_seconds: 7200,
      title_pattern: 'Design review'
    }),
    entry('t4', false, { kind: 'cron', cron: '0 9 * * 1-5', timezone: 'America/Los_Angeles' })
  ]
}

/** 每一项能力都开到会出说明的那一档；邮件和日历是「部分」。 */
export const RICH_POLICY = {
  v: 1,
  allowed_tools: [
    'email_list_filter',
    'email_get',
    'email_archive',
    'calendar_events_list',
    'calendar_event_reschedule',
    'report_get',
    'report_list',
    'report_write'
  ],
  grant_exec: true,
  grant_web: 'open',
  grant_sessions: 'all',
  skills: ['email', 'release-notes'],
  grant_connectors: { notion: 'write', linear: 'read' },
  grant_connector_tools: { notion: ['search_pages', 'update_page'] },
  grant_computer_use: {
    enabled: true,
    submit_mode: 'allow_submit',
    allowed_domains: ['docs.example.com', 'example.org'],
    allowed_apps: ['Notes']
  }
}

const RULES: Row[] = [
  {
    id: 1,
    capability: 'domain_write',
    matcher: { v: 1, tool: 'email_archive' },
    contextMode: 'cron_headless',
    enabled: true,
    useCount: 12,
    lastUsedAt: new Date(NOW_MS - 3 * HOUR).toISOString()
  },
  {
    id: 2,
    capability: 'exec',
    matcher: {
      v: 1,
      argv0_realpath: '/usr/bin/python3',
      argv_template: [
        { pin: '/Users/example/skills/release-notes/scripts/run.py' },
        { arg: { kind: 'path_within', prefix: '/Users/example/reports' } }
      ],
      cwd_scope: '/Users/example/skills/release-notes'
    },
    contextMode: 'untrusted_trigger',
    enabled: true,
    useCount: 3,
    lastUsedAt: new Date(NOW_MS - 2 * DAY).toISOString()
  },
  {
    id: 3,
    capability: 'web',
    matcher: { v: 1, origin: 'https://docs.example.com:443' },
    contextMode: 'untrusted_trigger',
    enabled: false,
    useCount: 0,
    lastUsedAt: null
  }
].map((rule) => ({
  agentId: HELPER,
  note: null,
  createdAt: new Date(NOW_MS - 9 * DAY).toISOString(),
  dangerous: true,
  ...rule
}))

/** 能力和自动化策略用到的开关、外部服务、规则、技能。在 open() 之前调。 */
export async function withCapabilities(page: Page): Promise<void> {
  await patch(page, '/api/chat/config', (data: Row) => {
    for (const flag of [
      'triggerV2Enabled',
      'calendarTriggerEnabled',
      'agentPluginsEnabled',
      'webToolsEnabled',
      'execPolicyEnabled',
      'connectorToolsEnabled'
    ]) {
      data[flag] = true
    }
  })
  await connectors(page)
  await reply(page, '/api/agent/policy/rules', { rules: RULES })
  await reply(page, '/api/agent/skills/entrypoints', {
    skills: [
      {
        name: 'release-notes',
        dir: '/Users/example/skills/release-notes',
        files: ['scripts/run.py', 'scripts/check.py']
      }
    ]
  })
}

const session = (id: number, from: string, title: string, ago: number): Row => ({
  id,
  origin: from,
  agent_id: HELPER,
  title,
  anchor_type: 'general',
  anchor_id: null,
  backend_kind: 'ai-sdk',
  created_at: NOW_MS - ago,
  updated_at: NOW_MS - ago,
  last_read_at: NOW_MS,
  pinned_at: null,
  starred: false,
  archived: false,
  message_count: 2,
  first_user_message: null,
  email_subject: null
})

const TEAM_SESSIONS: Row[] = [
  session(91, 'team', '发布说明再短一点', 40 * MIN),
  session(
    92,
    'team',
    'A very long conversation title about pricing, onboarding, partner briefing and every open dependency',
    2 * DAY
  ),
  session(93, 'agent', '还没进台账的一次执行', 5 * DAY)
]

// ── 页面操作 ────────────────────────────────────────────────────────────────

/** 成员用 id 点名；事项跟进是 'matter_followup'。 */
export async function openMember(app: App, id: string): Promise<void> {
  await app.open('agents')
  await selectMember(app, id)
}

export async function selectMember(app: App, id: string): Promise<void> {
  await app.click(app.page.locator(`[data-team-member$=":${id}"]`))
}

/** 切到设置、执行等视图档；没有这一档就不动。 */
export async function openTab(app: App, name: string): Promise<void> {
  const tab = app.page.getByRole('tab', { name, exact: true })
  if (await tab.count()) await app.click(tab)
}

/** 选中一条执行记录。 */
export async function openRecord(app: App, key: string): Promise<void> {
  await openTab(app, '执行')
  await app.click(app.page.locator(`[data-record-row="${key}"]`))
}
