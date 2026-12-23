// 报告页专用的造数：列表和正文整个换掉，覆盖每一种内容块和每一种状态。
import type { Page } from '@playwright/test'

import type { ReportBlock, ReportDetail, ReportListItem } from '../../../src/shared/api/types'
import { APP_URL, NOW_MS } from './constants'
import { patch } from './patch'

const HOUR = 3600
const DAY = 24 * HOUR
const NOW = Math.floor(NOW_MS / 1000)
const DAILY = 'daily_email_digest'
const WEEKLY = 'weekly_email_digest'
const HELPER = 'release_helper'

export const REPORT_IDS = {
  daily: `${DAILY}:daily:2026-03-18`,
  generating: `${DAILY}:daily:2026-03-17`,
  failed: `${DAILY}:daily:2026-03-16`,
  empty: `${DAILY}:daily:2026-03-15`,
  unknown: `${DAILY}:daily:2026-03-14`,
  blank: `${DAILY}:daily:2026-03-13`,
  degraded: `${DAILY}:daily:2026-03-12`,
  weekly: `${WEEKLY}:weekly:2026-03-11`,
  monthly: 'monthly_email_digest:monthly:2026-02-01',
  custom: 'custom:release-note',
  long: 'custom:long-title'
} as const

const LONG_TITLE =
  'Spring release readiness review covering pricing, onboarding, partner briefing and every open dependency across the regional teams'
const LONG_TEXT =
  '这一段故意写得很长，用来看窄窗口下的换行。Pricing copy still needs a second pass, the onboarding checklist has three open items, and the partner briefing moves to Thursday. 供应商确认付款周期之后，法务还要再看一次赔偿条款。'

function email(
  id: number,
  subject: string,
  sender: string,
  extra: Record<string, unknown> = {}
): ReportBlock {
  return {
    type: 'email_item',
    internal_id: id,
    subject,
    sender_name: sender,
    sender_addr: 'sender@example.com',
    time: new Date(NOW_MS - 26 * HOUR * 1000).toISOString(),
    source: { notion_url: null, app_deeplink: `mailagent://email/${id}` },
    ...extra
  } as ReportBlock
}

const stat = (key: string, label: string, value: number, tone = 'neutral'): object => ({
  key,
  label,
  value,
  tone
})

const DAILY_BLOCKS = [
  {
    type: 'header',
    title: '邮件日报',
    subtitle: '2026年3月18日 · 过去 24 小时',
    date_label: '周三'
  },
  {
    type: 'overview',
    text: '两封邮件要在今天回复，合同续签今天到期。价格页文案还在等法务确认。'
  },
  {
    type: 'stat_row',
    stats: [
      stat('total', '总邮件', 18),
      stat('unread', '未读', 6, 'info'),
      stat('urgent', '紧急', 2, 'critical'),
      stat('replied', '已回复', 5, 'success'),
      stat('matters_attention', '需你决策', 2, 'warn')
    ]
  },
  {
    type: 'callout',
    tone: 'warn',
    title: '今天要处理',
    body: '合同续签今天到期，付款周期还没有确认。'
  },
  {
    type: 'key_points',
    title: '你必须知道的关键信息',
    items: [
      '发布范围已经锁定，**周四前**要给出清单。',
      '供应商接受赔偿上限，只剩付款周期。',
      '演示间预算第二版等你确认。'
    ]
  },
  { type: 'section', id: 'matters', title: '事项进展', icon: 'star', intro: '两件事项需要推动' },
  {
    type: 'matter_item',
    public_id: 'MAT-0001',
    title: 'Launch v2 onboarding',
    status: 'active',
    health: 'at_risk',
    priority: 'p0',
    deeplink: 'mailagent://matter/MAT-0001',
    due_at: NOW_MS + 2 * DAY * 1000,
    summary: 'Plan signed off',
    progress: { done: 2, total: 5 },
    next_action: 'Draft the outline',
    signal_count: 3
  },
  {
    type: 'matter_item',
    public_id: 'MAT-0002',
    title: 'Vendor contract renewal',
    status: 'waiting',
    health: 'on_track',
    priority: 'p2',
    deeplink: 'mailagent://matter/MAT-0002',
    waiting_on: ['Dev Rao'],
    summary: 'Legal asked for one change'
  },
  { type: 'section', id: 'teams', title: 'Teams 动态', icon: 'fyi', intro: '三个会话有新内容' },
  {
    type: 'callout',
    tone: 'warn',
    title: 'Teams 待关注（1）',
    body: 'Ada Lin 在等你回复。',
    items: [
      {
        kind: 'attention',
        conversation_id: 'conv-ada',
        title: 'Ada Lin',
        sender_name: 'Ada Lin',
        preview: '清单发你邮箱了，两处等你定'
      }
    ]
  },
  {
    type: 'key_points',
    title: 'Teams 重点动态',
    items: ['设计周会已归档逐字稿。'],
    teams_items: [
      {
        kind: 'meeting',
        conversation_id: 'conv-design',
        title: 'Design weekly',
        transcript_id: 7,
        entry_count: 42
      },
      {
        kind: 'digest',
        conversation_id: 'conv-launch',
        title: 'Launch crew',
        summary: '定了周四发清单。',
        message_count: 18
      }
    ]
  },
  {
    type: 'section',
    id: 'attention',
    title: '需要你亲自关注',
    icon: 'alert',
    summary:
      '先回 [清单确认](#email-1000)，再看 [预算第二版](#email-1001)。**付款周期**一条今天要定。'
  },
  email(1000, 'Q2 launch checklist', 'Ada Lin', {
    priority: '🔴 紧急',
    category: '发布',
    ai_summary: '周四前确认发布清单。',
    ai_action: '需要回复',
    badge_keys: ['flagged']
  }),
  email(1001, 'Budget review for the demo lab', 'Ben Ortiz', {
    priority: '🟡 重要',
    ai_summary: '第二版预算明细待确认。',
    source: {
      notion_url: 'https://www.notion.so/sample',
      app_deeplink: 'mailagent://email/1001'
    }
  }),
  {
    type: 'action_suggestion',
    id: 'a1',
    title: '给供应商发一封付款周期的确认邮件',
    detail: '对方周五前要答复。',
    internal_ids: [1001],
    action_type: 'reply',
    enabled: false
  },
  {
    type: 'action_suggestion',
    id: 'a2',
    title: '把发布清单发给设计评审',
    internal_ids: [],
    action_type: 'forward',
    enabled: false
  },
  { type: 'section', id: 'handled', title: '已处理', icon: 'check', summary: '两封已经回复。' },
  email(1002, 'Weekly sync notes', 'Chloe Park', { badge_keys: ['replied'] }),
  email(1003, 'Vendor contract redlines', 'Dev Rao', { badge_keys: ['replied', 'pinned'] }),
  { type: 'divider' },
  {
    type: 'kos_context',
    entity_slug: 'person/ada-lin',
    title: 'Ada Lin',
    snippet: '上一轮发布由 Ada Lin 负责清单，习惯周四定稿。',
    source: 'KOS'
  },
  { type: 'section', id: 'fyi', title: '知悉即可', icon: 'inbox' },
  email(1004, 'Travel booking confirmation', 'Emma Novak')
] as unknown as ReportBlock[]

const WEEKLY_BLOCKS = [
  { type: 'overview', text: '五件事项里两件需要你推进，合同续签今天到期。' },
  {
    type: 'trend',
    metric: '每日收件量',
    variant: 'bar',
    points: ['周一', '周二', '周三', '周四', '周五'].map((label, i) => ({
      label,
      value: [18, 26, 21, 31, 14][i]
    })),
    compare: { label: '较上周', delta: 12 }
  },
  {
    type: 'trend',
    metric: '未处理邮件',
    variant: 'line',
    points: ['周一', '周二', '周三', '周四', '周五'].map((label, i) => ({
      label,
      value: [12, 9, 11, 7, 4][i]
    })),
    compare: { label: '较上周', delta: -5 }
  },
  {
    type: 'trend',
    metric: '回复耗时（小时）',
    variant: 'area',
    points: ['周一', '周二', '周三', '周四', '周五'].map((label, i) => ({
      label,
      value: [6, 4, 7, 3, 5][i]
    }))
  },
  { type: 'metric_delta', label: '已回复', value: '41', delta: 8, deltaLabel: '较上周' },
  { type: 'metric_delta', label: '紧急邮件', value: '6', delta: -2, tone: 'success' },
  {
    type: 'progress',
    label: '发布清单完成度',
    value: 7,
    max: 12,
    caption: '还剩五项，两项在等外部回复'
  },
  { type: 'progress', label: '预算已用', value: 92, max: 100, tone: 'critical' },
  {
    type: 'timeline',
    title: '本周节点',
    events: [
      { time: '周一', title: '范围锁定', detail: 'Plan signed off', tone: 'success' },
      { time: '周三', title: '法务反馈', detail: 'Legal asked for one change', tone: 'warn' },
      { time: '周五', title: '清单发布' }
    ]
  },
  {
    type: 'checklist',
    title: '下周要做',
    items: [
      { text: '确认付款周期', done: false, tone: 'critical' },
      { text: '发布清单定稿', done: false },
      { text: '约设计评审', done: true }
    ]
  },
  {
    type: 'quote',
    text: '付款周期这一条，我们希望改成 30 天。',
    cite: 'Dev Rao',
    url: 'https://example.com/thread'
  },
  {
    type: 'markdown',
    title: '备注',
    text: '- 价格页英文版是否等法务\n- 演示间预算第二版\n\n`MAT-0002` 见事项页。'
  },
  {
    type: 'image',
    src: `data:image/svg+xml;utf8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="220"><rect width="640" height="220" fill="#8a94a6"/><rect x="48" y="80" width="120" height="100" fill="#c5ccd8"/><rect x="216" y="40" width="120" height="140" fill="#c5ccd8"/></svg>'
    )}`,
    alt: '各组进度',
    caption: '图 1：各组进度'
  }
] as unknown as ReportBlock[]

const MONTHLY_BLOCKS = [
  { type: 'overview', text: LONG_TEXT },
  { type: 'section', id: 'attention', title: '本月邮件', icon: 'alert' },
  ...Array.from({ length: 24 }, (_, i) =>
    email(1100 + i, i === 0 ? LONG_TITLE : `Release update ${i + 1}`, 'Grace Osei', {
      priority: i % 7 === 0 ? '🔴 紧急' : undefined,
      ai_summary: i % 3 === 0 ? LONG_TEXT : undefined
    })
  )
] as unknown as ReportBlock[]

const CUSTOM_BLOCKS = [
  { type: 'overview', text: '初稿按「新手引导、价格页、修复」三段写，第二段的数据待确认。' },
  {
    type: 'markdown',
    text: '## 新手引导\n\n首次打开时多一步邮箱检查。\n\n## 价格页\n\n英文版等法务确认后上线。\n\n## 修复\n\n- 附件重名\n- 日历时区'
  }
] as unknown as ReportBlock[]

const LONG_BLOCKS = [
  { type: 'overview', text: LONG_TEXT },
  { type: 'key_points', title: LONG_TITLE, items: [LONG_TEXT, LONG_TITLE] },
  { type: 'callout', tone: 'critical', title: LONG_TITLE, body: LONG_TEXT },
  {
    type: 'matter_item',
    public_id: 'MAT-0003',
    title: LONG_TITLE,
    status: 'blocked',
    health: 'off_track',
    priority: 'p1',
    deeplink: 'mailagent://matter/MAT-0003',
    due_at: NOW_MS - 3 * DAY * 1000,
    summary: LONG_TEXT,
    waiting_on: ['Ada Lin', 'Ben Ortiz', 'Chloe Park'],
    next_action: LONG_TEXT
  },
  {
    type: 'action_suggestion',
    id: 'a1',
    title: LONG_TITLE,
    detail: LONG_TEXT,
    internal_ids: [1],
    action_type: 'reply',
    enabled: false
  }
] as unknown as ReportBlock[]

const UNKNOWN_BLOCKS = [
  { type: 'overview', text: '_AI 摘要没有生成，以下是按规则整理的基础统计。_' },
  { type: 'stat_row', stats: [stat('total', '总邮件', 7), stat('unread', '未读', 3, 'info')] },
  { type: 'fancy_chart', title: '季度图' },
  { type: 'callout', tone: 'warn', title: 'Heads up' }
] as unknown as ReportBlock[]

interface Entry {
  item: ReportListItem
  blocks: ReportBlock[] | null
}

function entry(
  id: string,
  options: {
    ageSeconds: number
    blocks?: ReportBlock[] | null
    headline?: string
    status?: ReportListItem['status']
    counts?: Record<string, number>
    error?: string
    model?: string
  }
): Entry {
  const custom = id.startsWith('custom:')
  const [agent, cadence, date] = custom ? [HELPER, 'custom', '2026-03-18'] : id.split(':')
  const at = NOW - options.ageSeconds
  return {
    item: {
      id,
      agent_id: agent,
      cadence: cadence as ReportListItem['cadence'],
      report_date: date,
      window_start: new Date((at - DAY) * 1000).toISOString(),
      window_end: new Date(at * 1000).toISOString(),
      status: options.status ?? 'ready',
      counts: options.counts ?? {},
      headline: options.headline ?? '',
      model: options.model ?? 'sample-model',
      input_tokens: 4000,
      output_tokens: 600,
      cost_usd: 0.02,
      error: options.error ?? null,
      created_at: at - 40,
      generated_at: options.status === 'generating' ? null : at
    } as ReportListItem,
    blocks: options.blocks === undefined ? null : options.blocks
  }
}

const ENTRIES: Entry[] = [
  entry(REPORT_IDS.daily, {
    ageSeconds: 2 * HOUR,
    headline: '两封邮件要在今天回复',
    counts: { total: 18, urgent: 2, replied: 5 },
    blocks: DAILY_BLOCKS
  }),
  entry(REPORT_IDS.generating, { ageSeconds: 20, status: 'generating' }),
  entry(REPORT_IDS.failed, { ageSeconds: 2 * DAY, status: 'failed', error: 'LLM timeout' }),
  entry(REPORT_IDS.empty, {
    ageSeconds: 3 * DAY,
    status: 'empty',
    headline: '这段时间没有新邮件'
  }),
  entry(REPORT_IDS.unknown, {
    ageSeconds: 4 * DAY,
    headline: '基础统计',
    counts: { total: 7 },
    blocks: UNKNOWN_BLOCKS
  }),
  entry(REPORT_IDS.blank, { ageSeconds: 5 * DAY, counts: { total: 2 } }),
  entry(REPORT_IDS.degraded, {
    ageSeconds: 6 * DAY,
    headline: '过去共 7 封邮件，重点 2 封',
    counts: { total: 7, urgent: 2 },
    error: 'summarize_failed: Request timed out after 120s',
    blocks: UNKNOWN_BLOCKS
  }),
  entry(REPORT_IDS.weekly, {
    ageSeconds: 2 * DAY + HOUR,
    headline: '两件事项需要你推进',
    counts: { total: 96, urgent: 6, replied: 41 },
    blocks: WEEKLY_BLOCKS
  }),
  entry(REPORT_IDS.monthly, {
    ageSeconds: 17 * DAY,
    headline: '二月回顾',
    counts: { total: 412, urgent: 11, replied: 180 },
    blocks: MONTHLY_BLOCKS
  }),
  entry(REPORT_IDS.custom, {
    ageSeconds: 3 * HOUR,
    headline: 'Q1 发布公告初稿',
    counts: { total: 2 },
    blocks: CUSTOM_BLOCKS
  }),
  entry(REPORT_IDS.long, {
    ageSeconds: DAY,
    headline: LONG_TITLE,
    counts: { total: 5 },
    blocks: LONG_BLOCKS
  })
]

function detail({ item, blocks }: Entry): ReportDetail {
  return {
    ...item,
    doc: blocks && {
      version: 1,
      agent_id: item.agent_id,
      cadence: item.cadence,
      report_date: item.report_date,
      window: { start: item.window_start, end: item.window_end },
      generated_at: new Date((item.generated_at ?? NOW) * 1000).toISOString(),
      model: item.model,
      blocks
    }
  } as ReportDetail
}

const ok = (data: unknown, meta: object = {}): object => ({
  status: 'success',
  schema_version: 1,
  data,
  error: null,
  meta
})

/** 在 open() 之前调。empty：一份报告也没有。 */
export async function withReports(page: Page, options: { empty?: boolean } = {}): Promise<void> {
  const entries = options.empty ? [] : ENTRIES
  // 样本库里写报告的 Agent 是停用的；启用后清单标题行才有「生成最新一期」。
  await patch(page, '/api/report-agents', (agents: { type: string; enabled: boolean }[]) => {
    for (const agent of agents) if (agent.type === 'report') agent.enabled = true
  })
  const origin = new URL(APP_URL).origin
  await page.route(
    (url) => url.origin === origin && /^\/api\/reports(\/[^/]+)?$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const url = new URL(route.request().url())
      const id = decodeURIComponent(url.pathname.split('/')[3] ?? '')
      if (id) {
        const found = entries.find((e) => e.item.id === id)
        return route.fulfill({ json: ok(found ? detail(found) : null) })
      }
      const cadence = url.searchParams.get('cadence')
      const agentId = url.searchParams.get('agentId')
      const items = entries
        .map((e) => e.item)
        .filter((it) => !cadence || it.cadence === cadence)
        .filter((it) => !agentId || it.agent_id === agentId)
      return route.fulfill({ json: ok(items, { total: items.length }) })
    }
  )
}
