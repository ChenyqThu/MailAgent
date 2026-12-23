// 对话页专用的造数。
//
// 历史消息：整个换掉读取接口的响应，形状照库里的 ui_message_json。
// 进行中的一轮：网关不在隔离环境里，在页面内接管发送请求，按网关的分片流回给它。
// 🔴 待批卡只能从流里来：网关落库时会去掉等待审批的部分，历史里不会有。
import type { Page } from '@playwright/test'

import { APP_URL, NOW_MS } from './constants'
import { patch } from './patch'
import type { App } from './test'

const MIN = 60_000

const origin = new URL(APP_URL).origin
const at =
  (pathname: RegExp) =>
  (url: URL): boolean =>
    url.origin === origin && pathname.test(url.pathname)

const ok = (data: unknown): object => ({
  status: 'success',
  schema_version: 1,
  data,
  error: null,
  meta: {}
})

// ── 历史消息 ────────────────────────────────────────────────────────────────

type Part = Record<string, unknown>

interface Message {
  role: 'user' | 'assistant' | 'system'
  parts: Part[]
  metadata?: object
}

const text = (value: string): Part => ({ type: 'text', text: value })
const reasoning = (value: string): Part => ({ type: 'reasoning', text: value })

let calls = 0
const done = (tool: string, input: object, output: unknown = { ok: true }): Part => ({
  type: `tool-${tool}`,
  toolCallId: `done-${++calls}`,
  state: 'output-available',
  input,
  output
})
const failed = (tool: string, input: object, errorText: string): Part => ({
  type: `tool-${tool}`,
  toolCallId: `failed-${++calls}`,
  state: 'output-error',
  input,
  errorText
})
const denied = (tool: string, input: object, reason: string): Part => ({
  type: `tool-${tool}`,
  toolCallId: `denied-${++calls}`,
  state: 'output-denied',
  input,
  approval: { id: `denied-${calls}`, approved: false, reason }
})

/** 换掉所有会话的历史消息。在 open() 之前调。 */
export async function withConversation(page: Page, messages: Message[]): Promise<void> {
  await page.route(at(/^\/api\/chat\/sessions\/\d+\/messages$/), (route) => {
    const session = Number(new URL(route.request().url()).pathname.split('/')[4])
    const rows = messages.map((message, i) => {
      const createdAt = NOW_MS - (messages.length - i) * MIN
      return {
        id: 900 + i,
        session_id: session,
        role: message.role,
        content: message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
        thinking: null,
        model: message.role === 'assistant' ? 'sample-model' : null,
        tokens_input: null,
        tokens_output: null,
        status: 'complete',
        created_at: createdAt,
        updated_at: createdAt,
        ui_message_json: JSON.stringify({ id: `m${i}`, ...message })
      }
    })
    return route.fulfill({ json: ok(rows) })
  })
}

const PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABBUlEQVR42u3cMQ0AIAwEwLpECk5JGNmQgQeWpnDJG+jf/I3ZW0r2Gin57d4ADBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgw4OrAin77XsCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMuD6xo0xXAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAED9vFd0aYrgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBnyZA3TXk0wKDtvfAAAAAElFTkSuQmCC'

const LONG_LINK =
  'https://docs.example.com/launch/2026/q2/readiness/checklist-and-open-dependencies?owner=ada-lin&view=full&section=partner-briefing'

const ANSWER = `## 上线前还差什么

本周有两件事**必须**在周四前定下来，其余可以顺延。完整清单见 [上线就绪清单](${LONG_LINK})。

1. 合同续签：等法务确认赔偿条款
2. 价格页文案
   - 第二版已发给设计
   - 中文版还没有人认领

| 事项 | 负责人 | 截止 | 状态 | 备注 |
| --- | --- | --- | --- | --- |
| Vendor contract renewal | Ada Lin | 3月19日 | 等法务 | 赔偿条款要再看一次，付款周期已确认 |
| Demo lab budget | Ben Ortiz | 3月20日 | 进行中 | 超出原预算 8%，需要 Grace Osei 批准 |

> 供应商在周一的邮件里说，付款周期可以按季度走。

原始链接：${LONG_LINK}

\`\`\`bash
python3 scripts/export_report.py --month 2026-03 --include-open-items --output reports/2026-03/launch-readiness.md
\`\`\`
`

const PLAN = {
  goal: '把上线前的未决事项整理成一页清单',
  steps: [
    { id: '1', title: '找出相关邮件', status: 'done' },
    { id: '2', title: '读合同往来', status: 'done' },
    { id: '3', title: '核对日程', status: 'blocked', note: '日历暂时读不到' },
    { id: '4', title: '汇总成清单', status: 'in_progress' },
    { id: '5', title: '发给相关同事', status: 'pending' },
    { id: '6', title: '同步到 Notion', status: 'unavailable', note: '没有连接 Notion' }
  ]
}

/** 一段长对话：用户消息、思考、多步工具（含失败）、计划、富文本、来源、附件、压缩提示。 */
export const LONG_CONVERSATION: Message[] = [
  {
    role: 'system',
    parts: [{ type: 'data-compact', data: { summary: '此前讨论了上线范围和合同续签的时间表。' } }],
    metadata: {
      kind: 'compact',
      version: 1,
      compactedThroughMessageId: 812,
      firstKeptMessageId: 813,
      tokensBefore: 164_300,
      estimatedTokensAfter: 21_800,
      model: 'sample-model',
      reason: 'threshold',
      valid: true,
      createdAt: NOW_MS - 60 * MIN
    }
  },
  {
    role: 'user',
    parts: [
      text(
        '帮我把上线前还没定的事情整理一下。我附了白板照片和上次的清单，资料库里那份就绪说明也看一下。\n重点是合同和价格页，其余可以简单带过。'
      ),
      { type: 'file', mediaType: 'image/png', filename: 'screens.png', url: PICTURE },
      {
        type: 'file',
        mediaType: 'application/pdf',
        filename: 'launch-outline-with-a-very-long-file-name-for-wrapping-2026-q2.pdf',
        url: 'data:application/pdf;base64,JVBERi0xLjQ='
      },
      // 上传时顺手存资料库的结果：一个存上了，一个没存上。
      {
        type: 'data-library',
        data: { name: 'screens.png', archived: true, fileId: 1, path: 'chat/screens.png' }
      },
      { type: 'data-library', data: { name: 'launch-outline.pdf', archived: false } }
    ]
  },
  {
    role: 'assistant',
    parts: [
      reasoning(
        '先找邮件里和上线有关的往来，再看合同的最新一封，最后核对这周的日程有没有冲突。\n\n合同和价格页是重点。'
      ),
      done('email_search', { query: 'launch checklist' }, { items: [], total: 4 }),
      done('email_body', { internal_id: 1000 }, { body_markdown: 'Draft checklist.' }),
      failed(
        'calendar_events_list',
        { start: '2026-03-18' },
        'E_CALENDAR_UNAVAILABLE: sample failure'
      ),
      done('library_search', { query: '就绪说明' }, { items: [], total: 1 }),
      done('plan_update', PLAN, PLAN),
      text(ANSWER),
      { type: 'source-url', sourceId: 's1', url: LONG_LINK, title: '上线就绪清单' },
      {
        type: 'source-url',
        sourceId: 's2',
        url: 'https://www.example.org/procurement/payment-terms',
        title: 'Quarterly payment terms for regional partners and resellers (2026 revision)'
      },
      { type: 'source-url', sourceId: 's3', url: 'https://status.example.com/history' }
    ]
  },
  { role: 'user', parts: [text('价格页那条单独展开说说。')] },
  {
    role: 'assistant',
    parts: [
      reasoning('只回答价格页。'),
      text(
        '价格页卡在中文文案：第二版已经发给设计，但没有人认领中文版。建议今天指给 赵清，周四前给初稿。'
      ),
      done(
        'suggest_followups',
        { prompts: ['给赵清起草一封邮件', '列出价格页的全部改动', '把清单发给 Ada Lin'] },
        { ok: true }
      )
    ]
  }
]

// ── 工具卡 ──────────────────────────────────────────────────────────────────

export interface Card {
  name: string
  tool: string
  input: object
  output: object
}

const BODY =
  'Ada，\n\n上线清单里还有两项没定：\n\n- 合同赔偿条款，等法务回复\n- 价格页中文文案\n\n周四前能给个答复吗？\n\n谢谢'
const TEAMS_CONVERSATION = '19:conv1@thread.v2'
const LONG_PATH =
  '/Users/sample/Projects/launch-readiness/reports/2026-03/regional-partner-briefing-and-open-dependencies.md'
const DOC = '# 上线清单\n\n## 本周\n\n- 合同续签\n- 价格页文案\n\n## 之后\n\n- 客户访谈安排\n'

const card = (name: string, tool: string, input: object, output: object = { ok: true }): Card => ({
  name,
  tool,
  input,
  output
})

export const MAIL_CARDS: Card[] = [
  card(
    'send-mail',
    'email_prepare_send',
    {
      internal_id: 1000,
      to: ['ada.lin@example.com', 'ben.ortiz@example.com'],
      cc: ['grace.osei@example.com'],
      subject: 'Q2 launch checklist',
      body_markdown: BODY
    },
    { sent: true, message_id: '<sample@example.com>', archived_to_sent: true }
  ),
  card(
    'send-teams',
    'teams_prepare_send',
    {
      conversation_id: TEAMS_CONVERSATION,
      conversation_name: 'General 1',
      chat_type: 'group',
      member_count: 14,
      has_external_members: true,
      body_markdown: '上线清单更新了，合同条款周四前要定。@Ada Lin 麻烦跟一下法务。',
      mentions: [{ mri: '8:orgid:ada', display_name: 'Ada Lin' }]
    },
    { sent: true, outbound_id: 'ob-1' }
  ),
  card(
    'draft-reply',
    'email_draft_reply',
    {
      internal_id: 1000,
      mode: 'reply',
      to: ['ada.lin@example.com'],
      cc: [],
      body_markdown: BODY
    },
    { internal_id: 1000, draft_id: 'draft-1', mailbox: 'Drafts', account_name: 'me@example.com' }
  ),
  card(
    'draft-compose',
    'email_draft_compose',
    {
      mode: 'new',
      to: ['hiro.tanaka@example.com'],
      subject: 'API rate limit question',
      body_markdown: BODY
    },
    { drafts_folder: 'Drafts', appended_uid: 12, warnings: [] }
  ),
  card(
    'mail-action',
    'email_flag',
    { internal_id: 1001, is_read: true, is_flagged: true },
    { internal_id: 1001, ok: true }
  ),
  card(
    'notion-sync',
    'email_resync',
    { internal_id: 1002 },
    { internal_id: 1002, old_page_id: 'page-old', new_page_id: 'page-new', action: 'updated' }
  )
]

export const SYSTEM_CARDS: Card[] = [
  card(
    'calendar-reschedule',
    'calendar_event_reschedule',
    {
      event_id: 'ev1@example.com',
      scope: 'series',
      new_start: '2026-03-19T14:00:00-07:00',
      new_end: '2026-03-19T15:00:00-07:00',
      timezone: 'America/Los_Angeles'
    },
    { rescheduled: true }
  ),
  card(
    'calendar-rsvp',
    'calendar_event_rsvp',
    { event_id: 'ev2@example.com', response: 'tentative' },
    { rsvp_sent: true }
  ),
  card(
    'calendar-delete',
    'calendar_event_delete',
    { event_id: 'ev3@example.com', calendar_name: 'Work' },
    { deleted: true }
  ),
  card(
    'run-command',
    'run_command',
    {
      argv: ['python3', 'scripts/export_report.py', '--month', '2026-03', '--output', LONG_PATH],
      cwd: '/Users/sample/Projects/launch-readiness'
    },
    { exit_code: 0, stdout: 'exported', first_run_recorded: ['python3'] }
  ),
  card(
    'file-write',
    'file_write',
    { path: LONG_PATH, content: DOC, mode: 'overwrite' },
    { bytes_written: 128 }
  ),
  card(
    'system-doc',
    'update_system_md',
    { doc_name: 'rules', content: '- 回复默认用中文\n- 外发邮件前先给我看\n' },
    { content_hash: 'abc123' }
  ),
  card(
    'skill-toggle',
    'set_skill_enabled',
    { skill_name: 'release-notes', enabled: true },
    { enabled: true }
  ),
  card(
    'computer-use',
    'computer_use_run',
    {
      goal: '在样例站点填好报名表，停在提交之前',
      target_hint: 'browser',
      allowed_domains: ['forms.example.com'],
      allowed_apps: [],
      stop_before_submit: true,
      max_steps: 20
    },
    {
      status: 'awaiting_confirmation',
      pending_action: '提交报名表',
      current_url_or_app: 'https://forms.example.com/signup',
      filled_fields: ['姓名', '邮箱']
    }
  )
]

export const AGENT_CARDS: Card[] = [
  card(
    'library-write',
    'library_write',
    { path: 'notes/launch-plan.md', mode: 'create_new', content: DOC, change_note: '整理上线清单' },
    { file_id: 1, path: 'notes/launch-plan.md' }
  ),
  card(
    'artifact',
    'artifact_write',
    {
      slug: 'launch-dashboard',
      title: 'Launch dashboard',
      artifact_type: 'dashboard',
      html: '<!doctype html><title>Launch dashboard</title><h1>Launch dashboard</h1>',
      change_note: '第一版'
    },
    {
      ok: true,
      slug: 'launch-dashboard',
      title: 'Launch dashboard',
      artifact_type: 'dashboard',
      version: 1,
      file_id: 1,
      path: 'artifacts/launch-dashboard/index.html'
    }
  ),
  card(
    'skill-install',
    'skill_install',
    { source_url: 'https://skills.example.com/release-notes.zip' },
    { quarantine_id: 'q-1', package_hash: '0123456789abcdef', files: { 'SKILL.md': '' } }
  ),
  card(
    'skill-confirm',
    'skill_install_confirm',
    { quarantine_id: 'q-1' },
    { installed: true, name: 'release-notes' }
  ),
  card(
    'skill-uninstall',
    'skill_uninstall',
    { name: 'release-notes' },
    { removed: true, removed_secrets: 1 }
  ),
  card('skill-publish', 'skill_draft_publish', { draftId: 'draft-1', enabled: true }),
  card(
    'agent-create',
    'custom_agent_create',
    {
      id: 'contract_watcher',
      title: '合同到期提醒',
      prompt: '每个工作日检查三十天内到期的合同，列出负责人和下一步。',
      model: 'sample-model',
      enabled: true,
      trigger: { kind: 'cron', cron: '0 9 * * 1-5', timezone: 'America/Los_Angeles' },
      capabilities: { email: 'organize', calendar: 'read', web: 'gated', files: 'off' },
      skills: ['release-notes']
    },
    { created: true }
  ),
  card(
    'agent-call',
    'custom_agent_call',
    {
      agent_id: 'release_helper',
      instruction: '列出本周还没关闭的发布事项。',
      email_internal_ids: [1000]
    },
    {
      status: 'completed',
      agent_id: 'release_helper',
      agent_title: 'Release helper',
      job_id: 1,
      session_id: 6,
      final_answer: '还有两项没关闭：合同续签、价格页文案。',
      duration_ms: 42_000
    }
  ),
  card(
    'group-create',
    'group_create',
    {
      title: '上线讨论组',
      member_agent_ids: ['release_helper', 'invoice_sorter'],
      opening_text: '各自报一下本周的未决事项。'
    },
    { title: '上线讨论组', woke: ['release_helper'] }
  ),
  card('group-post', 'group_post', { session_id: 5, text: '合同条款周四前定。' }),
  card('web-fetch', 'web_fetch', { url: LONG_LINK }),
  card('web-search', 'web_search', { query: 'quarterly payment terms reseller contract' }),
  card('memory-update', 'agent_memory_update', {
    content: '用户偏好季度付款，合同提前三十天提醒。'
  }),
  card('mcp', 'mcp__notion__create_page', {
    title: '上线清单',
    parent: 'Launch v2 onboarding',
    content: DOC
  }),
  card('matter', 'matter_create', { title: 'Launch v2 onboarding', summary: '上线前的未决事项' }),
  card('feedback', 'submit_feedback', {
    kind: '问题',
    title: '日历读取偶尔失败',
    detail: '整理清单时读日历报错，重试后恢复。',
    freq: '偶尔',
    email: 'me@example.com',
    attach_diagnostics: true
  }),
  card(
    'image',
    'generate_image',
    { prompt: '一张上线倒计时海报，暖色，留出标题位置', size: '1024x1024' },
    { images: [{ file_id: 'img-1', url: '/api/ai/generated/img-1.png', width: 160, height: 100 }] }
  )
]

export const CARDS = [...MAIL_CARDS, ...SYSTEM_CARDS, ...AGENT_CARDS]

export const cardNamed = (name: string): Card => {
  const found = CARDS.find((c) => c.name === name)
  if (!found) throw new Error(`没有这张卡：${name}`)
  return found
}

/** 只读草稿卡：Teams 回复提议。 */
const TEAMS_PROPOSAL = done(
  'teams_reply_propose',
  {
    conversation_id: TEAMS_CONVERSATION,
    body_markdown: '收到，我下午把新版清单发出来。',
    reply_root_id: 1773000000000
  },
  { outbound_id: 'ob-2' }
)

/** 历史里做完的卡；前面各留一句话，卡与卡分得开。 */
export const resultConversation = (cards: Card[], extra: Part[] = []): Message[] => [
  { role: 'user', parts: [text('按清单处理一下。')] },
  {
    role: 'assistant',
    parts: [...cards.map((c) => done(c.tool, c.input, c.output)), ...extra, text('处理完了。')]
  }
]

export const MAIL_RESULTS = resultConversation(MAIL_CARDS, [TEAMS_PROPOSAL])

/** 历史里被拒绝和执行失败的卡。 */
export const REFUSED_CONVERSATION: Message[] = [
  { role: 'user', parts: [text('把清单发出去。')] },
  {
    role: 'assistant',
    parts: [
      denied('email_prepare_send', cardNamed('send-mail').input, '收件人里少了 Grace Osei'),
      denied('teams_prepare_send', cardNamed('send-teams').input, '先别发群里'),
      denied('calendar_event_reschedule', cardNamed('calendar-reschedule').input, '那天我不在'),
      denied('run_command', cardNamed('run-command').input, ''),
      denied('library_write', cardNamed('library-write').input, '换个文件名'),
      failed('email_prepare_send', cardNamed('send-mail').input, 'E_SEND_FAILED: sample failure'),
      failed('run_command', cardNamed('run-command').input, 'exit 2: sample failure'),
      failed('library_write', cardNamed('library-write').input, 'E_CONFLICT: sample failure'),
      text('按你的意见都没有执行。')
    ]
  }
]

// ── 进行中的一轮 ────────────────────────────────────────────────────────────

export type Chunk = Record<string, unknown>

export interface Reply {
  chunks?: Chunk[]
  /** 流不结束，停在回复中。 */
  hold?: boolean
  /** 不给流，直接回这个状态码。 */
  status?: number
  error?: string
}

export const say = (value: string): Chunk[] => [
  { type: 'text-start', id: 't1' },
  { type: 'text-delta', id: 't1', delta: value },
  { type: 'text-end', id: 't1' }
]

export const think = (value: string): Chunk[] => [
  { type: 'reasoning-start', id: 'r1' },
  { type: 'reasoning-delta', id: 'r1', delta: value },
  { type: 'reasoning-end', id: 'r1' }
]

export const call = (card: Card, i = 1): Chunk[] => [
  { type: 'tool-input-available', toolCallId: `live-${i}`, toolName: card.tool, input: card.input }
]

export const ask = (card: Card, i = 1): Chunk[] => [
  ...call(card, i),
  { type: 'tool-approval-request', approvalId: `approval-${i}`, toolCallId: `live-${i}` }
]

export const ran = (card: Card, i = 1): Chunk[] => [
  { type: 'tool-output-available', toolCallId: `live-${i}`, output: card.output }
]

export const refused = (i = 1): Chunk[] => [{ type: 'tool-output-denied', toolCallId: `live-${i}` }]

export const turn = (...groups: Chunk[][]): Reply => ({
  chunks: [
    { type: 'start' },
    { type: 'start-step' },
    ...groups.flat(),
    { type: 'finish-step' },
    { type: 'finish' }
  ]
})

export const unfinished = (...groups: Chunk[][]): Reply => ({
  chunks: [{ type: 'start' }, { type: 'start-step' }, ...groups.flat()],
  hold: true
})

/** 依次作答每一次发送。流在页面里造，才能停在半路。在 open() 之前调。 */
export async function withReplies(page: Page, replies: Reply[]): Promise<void> {
  await page.addInitScript((queue: Reply[]) => {
    const real = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      if (url.pathname !== '/api/ai/chat' || init?.method !== 'POST') return real(input, init)
      const reply = queue.shift() ?? { status: 500, error: 'no more replies' }
      if (reply.status) {
        return new Response(JSON.stringify({ error: reply.error }), { status: reply.status })
      }
      const encoder = new TextEncoder()
      const body = new ReadableStream({
        start(controller) {
          const send = (data: string): void =>
            controller.enqueue(encoder.encode(`data: ${data}\n\n`))
          for (const chunk of reply.chunks ?? []) send(JSON.stringify(chunk))
          if (reply.hold) {
            init.signal?.addEventListener('abort', () =>
              controller.error(new DOMException('aborted', 'AbortError'))
            )
            return
          }
          send('[DONE]')
          controller.close()
        }
      })
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }
      })
    }
  }, replies)
}

// ── 网关与卡片用到的其它读取 ────────────────────────────────────────────────

const gateway = async (page: Page, pathname: string, json: object, status = 200): Promise<void> => {
  await page.route(
    (url) => url.origin === origin && url.pathname === pathname,
    (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status, json }) : route.fallback()
  )
}

/** 发邮件卡问「这次批准还剩多久」。0 = 已过期。 */
export const withSendGate = (page: Page, grantable: boolean, expiresInMs: number): Promise<void> =>
  gateway(page, '/api/ai/approval/grant-intent', { grantable, expiresInMs })

/** 网关重启或别处操作后回到会话时的待批卡。null：网关里已经没有了；'error'：查不到。 */
export async function withPausedSession(page: Page, pending: Card | null | 'error'): Promise<void> {
  await patch(page, '/api/chat/sessions/all', (rows: Array<Record<string, unknown>>) => {
    for (const row of rows) {
      if (row.title === 'Plan the launch week') row.paused_marker_json = '{"toolName":"sample"}'
    }
  })
  const path = '/api/ai/approval/pending'
  if (pending === 'error') return gateway(page, path, { error: 'E_INTERNAL' }, 500)
  if (pending === null) return gateway(page, path, {}, 404)
  return gateway(page, path, {
    pending: true,
    approvalId: 'approval-1',
    toolName: pending.tool,
    inputPreview: pending.tool,
    agentId: null,
    jobId: null,
    ageMs: 4 * MIN,
    destructive: false,
    input: pending.input,
    editableFields: ['to', 'cc', 'subject', 'body_markdown'],
    contextMode: 'manual_chat'
  })
}

/** 工具卡自己去读的校验信息和图片。 */
export async function withCardFacts(page: Page): Promise<void> {
  await gateway(
    page,
    '/api/agent/skills/quarantine/q-1',
    ok({
      quarantineId: 'q-1',
      sourceUri: 'https://skills.example.com/release-notes.zip',
      packageHash: '0123456789abcdef0123456789abcdef',
      files: { 'SKILL.md': 'a', 'scripts/collect.py': 'b', 'references/template.md': 'c' },
      manifest: {
        name: 'release-notes',
        type: 'skill',
        version: '1.2.0',
        title: '发布说明',
        description: '从合并记录整理发布说明。',
        entryHint: null
      },
      secretNames: ['RELEASE_TOKEN'],
      skillMdExcerpt: '# 发布说明\n\n收集本周合并的改动，按模块分组。'
    })
  )
  await gateway(
    page,
    '/api/agent/skills/drafts/draft-1',
    ok({
      name: 'release-notes',
      files: [
        { path: 'SKILL.md', bytes: 2048 },
        { path: 'scripts/collect.py', bytes: 812 }
      ],
      validation: {
        package_hash: '0123456789abcdef',
        scripts: {},
        tests: { 'collects merged changes': true }
      },
      replacesInstalled: true
    })
  )
  await page.route(at(/^\/api\/ai\/generated\//), (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(PICTURE.split(',')[1]!, 'base64')
    })
  )
}

// ── 会话清单 ────────────────────────────────────────────────────────────────

type Row = Record<string, unknown> & { id: number; title: string; updated_at: number }

export async function withSessions(page: Page, edit: (rows: Row[]) => void): Promise<void> {
  await patch(page, '/api/chat/sessions/all', edit)
}

/** 清单很长：多出几十个会话，含超长标题和已归档。 */
export function manySessions(rows: Row[]): void {
  const base = rows.find((r) => r.title === 'Plan the launch week')
  if (!base) return
  const titles = [
    'Release notes draft',
    '整理客户访谈记录',
    'A very long conversation title about pricing, onboarding, partner briefing and every open dependency',
    'Budget follow-up',
    '周报素材'
  ]
  for (let i = 0; i < 30; i++) {
    const age = (i + 1) * 7 * 60 * MIN
    rows.push({
      ...base,
      id: 1000 + i,
      title: titles[i % titles.length]!,
      updated_at: base.updated_at - age,
      archived: i % 10 === 9
    })
  }
}

// ── 页面操作 ────────────────────────────────────────────────────────────────

export async function openSession(app: App, title = 'Plan the launch week'): Promise<void> {
  await app.open('sessions')
  await app.click(app.page.getByRole('complementary').getByText(title, { exact: true }))
}

/** 在最后一个输入框里发一句。 */
export async function send(app: App, message = '按清单处理一下。'): Promise<void> {
  await app.page.getByRole('textbox').last().click()
  await app.page.keyboard.type(message)
  await app.page.keyboard.press('Enter')
  await app.settle()
}
