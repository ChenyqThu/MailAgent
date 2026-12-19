// 「今天」页自己的假数据：早上的三张卡、按牌堆计数生成的简报、今天其余的会议和截止、
// 快速添加的拆解规则和运行脚本。共用的卡片、事项、晨报都从 fixtures/ 取，这里只做组合和补充。
// 人名、公司名、项目名都是虚构的。

import {
  MORNING_BRIEFING,
  RUN_REVIEW_PREP_ASK,
  TASKS,
  decisionById,
  matterById,
  type AssistantTask,
  type Briefing,
  type RunEvent,
  type RunOutput,
  type RunScript,
  type ToolName
} from '../../fixtures'
import { DECK_CARDS, type DeckCard, toDeckCard } from '../deck/api'
import type { RunVariant } from '../run/api'

// ── 早上的牌堆 ────────────────────────────────────────────────────────────

/** spec §6.7「早上」：客户回信后起草的回复、评审材料缺数据、一条建议 */
export const MORNING_CARD_IDS = ['dc-reply-lin', 'dc-missing-data', 'dc-start-quote'] as const

export const MORNING_CARDS: readonly DeckCard[] = MORNING_CARD_IDS.map(
  (id) => DECK_CARDS.find((c) => c.id === id)!
)

/** 运行中途问我的卡：来源写「刚刚」 */
export function runQuestionCard(decisionId: string): DeckCard | null {
  const card = decisionById(decisionId)
  if (!card) return null
  const deck = toDeckCard(card)
  return { ...deck, source: { ...deck.source, minutesAgo: 0 } }
}

export function isCloseCard(id: string): boolean {
  return id.startsWith('dc-close-')
}

export function closeCardId(taskId: string): string {
  return `dc-close-${taskId}`
}

/** 任务完成进入待审阅之后的「确认关闭」卡（spec §6.5 的 close 类型） */
export function closeCardFor(
  task: { id: string; title: string; matterId: string },
  summary: string,
  outputs: readonly RunOutput[]
): DeckCard {
  const matter = matterById(task.matterId)?.title ?? '零散'
  const names = outputs.map((o) => `「${o.title}」`).join('、')
  return {
    id: closeCardId(task.id),
    kind: 'close',
    matterId: task.matterId,
    source: { matter, via: '任务完成后', minutesAgo: 0 },
    question: `「${task.title}」可以关闭了吗`,
    context: [
      `${summary}。${outputs.length ? `产出是${names}，已放进「${matter}」。` : ''}`,
      '看过产出没有问题就关闭；步骤记录和产出都留在事项里。'
    ],
    links: outputs.slice(0, 2).map((o) => ({
      label: `Library · ${o.title}`,
      tool: 'Library' as const,
      href: `mailagent://library/output/${o.id}`
    })),
    recommended: { id: 'close', label: '关闭' },
    options: [{ id: 'keep', label: '再看看' }],
    outbound: false,
    why: '步骤都已完成，产出已经放进事项，之后没有新动静。',
    reply: '关闭后任务归入「已解决」，产出仍然可以从事项的资源里打开。'
  }
}

// ── 简报：计数从牌堆取 ────────────────────────────────────────────────────

const TOP = MORNING_BRIEFING.top
const TOP_THREE = [
  TOP.find((t) => t.decisionId === 'dc-reply-lin')!,
  TOP.find((t) => t.decisionId === 'dc-missing-data')!,
  {
    id: 'b-quote',
    matterId: 'm-store-net',
    title: '整理北辰电子的三版报价对比',
    why: '韩亦舟发了第三版报价，三版的差异散在三封邮件里。',
    nextStep: '决定要不要现在开始',
    decisionId: 'dc-start-quote'
  }
]

/**
 * 晨间简报。标题和「N 张决策卡在等回答」都用牌堆当前的张数，和顶部状态句、牌堆计数说同一个数。
 * 「昨天助手完成的事」去掉了「起草了给王立衡的催办邮件，等我决定」：那张卡不在今天的牌堆里。
 */
export function todayBriefing(waiting: number): Briefing {
  return {
    date: MORNING_BRIEFING.date,
    headline: waiting > 0 ? `今天有 ${waiting} 件事需要我` : '今天的事都处理完了',
    top: TOP_THREE,
    pendingDecisions: waiting,
    meetings: MORNING_BRIEFING.meetings,
    yesterday: MORNING_BRIEFING.yesterday.filter((y) => y.id !== 'y3')
  }
}

// ── 今天其余的会议和截止 ──────────────────────────────────────────────────

export type AgendaLink =
  | { kind: 'decision'; decisionId: string }
  | { kind: 'task'; title: string }
  | { kind: 'none' }

export interface AgendaItem {
  id: string
  time: string
  kind: 'meeting' | 'deadline'
  title: string
  matterId?: string
  /** 会议：准备情况（会议本身的状态不随页面变化） */
  prep?: string
  prepState?: 'ready' | 'preparing' | 'missing'
  link: AgendaLink
}

const MEETINGS: AgendaItem[] = MORNING_BRIEFING.meetings.map((mt) => ({
  id: mt.id,
  time: mt.time,
  kind: 'meeting',
  title: mt.title,
  matterId: mt.matterId,
  prep: mt.prep,
  prepState: mt.state,
  link: { kind: 'none' }
}))

const DEADLINES: AgendaItem[] = [
  {
    id: 'dl-lin',
    time: '17:00',
    kind: 'deadline',
    title: '回复林若溪的采购细节',
    matterId: 'm-store-net',
    link: { kind: 'decision', decisionId: 'dc-reply-lin' }
  },
  {
    id: 'dl-review',
    time: '18:00',
    kind: 'deadline',
    title: '周四评审的材料定稿',
    matterId: 'm-q-review',
    link: { kind: 'task', title: RUN_REVIEW_PREP_ASK.title }
  }
]

export const AGENDA: readonly AgendaItem[] = [...MEETINGS, ...DEADLINES].sort((a, b) =>
  a.time.localeCompare(b.time)
)

// ── 「助手正在做」里一开始就有的任务 ─────────────────────────────────────

/** 一开始就在列表里的两件：等待他人、待审阅（都不在跑，所以顶部不算「正在做」） */
export const INITIAL_STATIC_TASKS: readonly AssistantTask[] = ['t-wait-wang', 't-pilot-check']
  .map((id) => TASKS.find((t) => t.id === id))
  .filter((t): t is AssistantTask => t !== undefined)

// ── 运行脚本 ──────────────────────────────────────────────────────────────

function tool(at: number, step: string, call: string, t: ToolName, action: string): RunEvent {
  return { at, type: 'tool-start', step, call, tool: t, action }
}
function toolEnd(at: number, step: string, call: string, ms: number, result: string): RunEvent {
  return { at, type: 'tool-end', step, call, ms, result }
}

function variantOf(script: RunScript, hint: string, id: RunVariant['id'] = 'normal'): RunVariant {
  return { id, label: script.title, hint, script }
}

/** 「让助手去 Notion 里找」之后的任务：两步，约 5 秒 */
export function findDataVariant(taskId: string): RunVariant {
  const out: RunOutput = {
    id: `o-${taskId}-flow`,
    kind: 'table',
    title: '门店流量数据页',
    meta: '试点 3 家门店 · 按周汇总'
  }
  const script: RunScript = {
    id: `run-${taskId}`,
    title: '补齐评审材料的门店流量数据',
    matterId: 'm-q-review',
    steps: [
      {
        id: 's1',
        title: '在 Notion 里找门店流量数据',
        work: '正在搜索「华东区试点周报」',
        tool: 'Notion'
      },
      { id: 's2', title: '放进评审材料草稿', work: '正在把数据页放进材料草稿', tool: 'Library' }
    ],
    events: [
      { at: 0, type: 'plan' },
      { at: 300, type: 'step-start', step: 's1' },
      tool(500, 's1', 'c1', 'Notion', '搜索「门店客流」'),
      toolEnd(2200, 's1', 'c1', 1700, '在「华东区试点周报」里找到 3 家门店的客流'),
      { at: 2400, type: 'step-work', step: 's1', work: '正在核对口径是否和第 4 页一致' },
      tool(2600, 's1', 'c2', 'Notion', '读取周报第 2 节'),
      toolEnd(4400, 's1', 'c2', 1800, '按周汇总，和方案第 4 页一致'),
      { at: 4500, type: 'output', step: 's1', output: out },
      { at: 4600, type: 'step-done', step: 's1' },
      { at: 4900, type: 'step-start', step: 's2' },
      tool(5100, 's2', 'c3', 'Library', '打开「季度方案 v3」材料草稿'),
      toolEnd(6400, 's2', 'c3', 1300, '数据页放在第 4 页之后'),
      { at: 6500, type: 'step-done', step: 's2' },
      { at: 7000, type: 'run-done', summary: '2 步 · 1 分钟 · 1 份产出' }
    ]
  }
  return variantOf(script, '在 Notion 里找门店流量数据，放进材料草稿。')
}

/** 「准备周四的方案评审」：5 步，前三步并行，第 4 步问我 */
export function reviewPrepVariant(taskId: string): RunVariant {
  return variantOf(
    { ...RUN_REVIEW_PREP_ASK, id: `run-${taskId}` },
    '5 步，前三步并行；第 4 步取看板数据前会问一次口径。',
    'ask'
  )
}

/** 其余输入：读邮件和资料（并行），再写一份草稿。约 6 秒 */
export function genericVariant(taskId: string, title: string, salt: number): RunVariant {
  // 每件错开一点，几件一起开始时不会同一帧换字
  const d = (salt % 3) * 250
  const out: RunOutput = {
    id: `o-${taskId}`,
    kind: title.includes('对比') || title.includes('整理') ? 'table' : 'draft',
    title: shortTitle(title),
    meta: '1 份 · 等我看'
  }
  const script: RunScript = {
    id: `run-${taskId}`,
    title,
    matterId: guessMatter(title),
    steps: [
      { id: 's1', title: '读相关邮件和消息', work: '正在读相关邮件', tool: '邮件', lane: 'a' },
      {
        id: 's2',
        title: '查 Library 里的资料',
        work: '正在查 Library 里的资料',
        tool: 'Library',
        lane: 'a'
      },
      { id: 's3', title: '写一份草稿', work: '正在写草稿', tool: 'Library' }
    ],
    events: [
      { at: 0, type: 'plan' },
      { at: 500, type: 'step-start', step: 's1' },
      { at: 500, type: 'step-start', step: 's2' },
      tool(600 + d, 's1', 'c1', '邮件', `搜索「${shortTitle(title, 8)}」相关邮件`),
      tool(700 + d, 's2', 'c2', 'Library', '检索相关文档'),
      toolEnd(1800 + d, 's1', 'c1', 1200, '找到 6 封相关邮件'),
      { at: 1900 + d, type: 'step-work', step: 's1', work: '正在提炼邮件里的要点' },
      tool(2000 + d, 's1', 'c3', '邮件', '读取 3 封邮件正文'),
      toolEnd(2300 + d, 's2', 'c2', 1600, '找到 2 份相关文档'),
      { at: 2400 + d, type: 'step-done', step: 's2' },
      toolEnd(3300 + d, 's1', 'c3', 1300, '提炼出 4 个要点'),
      { at: 3400 + d, type: 'step-done', step: 's1' },
      { at: 3600 + d, type: 'step-start', step: 's3' },
      tool(3700 + d, 's3', 'c4', 'Library', '生成草稿'),
      toolEnd(5600 + d, 's3', 'c4', 1900, '草稿 1 份'),
      { at: 5700 + d, type: 'output', step: 's3', output: out },
      { at: 5800 + d, type: 'step-done', step: 's3' },
      { at: 6200 + d, type: 'run-done', summary: '3 步 · 2 分钟 · 1 份产出' }
    ]
  }
  return variantOf(script, '读邮件和资料（并行），再写一份草稿。')
}

function shortTitle(title: string, max = 14): string {
  return title.length > max ? `${title.slice(0, max)}…` : title
}

// ── 快速添加：一次写几件事，拆成任务 ──────────────────────────────────────

const MATTER_RULES: ReadonlyArray<[RegExp, string]> = [
  [/评审|方案|议程|纪要/, 'm-q-review'],
  [/报价|北辰|林若溪|韩亦舟|交换机|门店网络/, 'm-store-net'],
  [/合同|青禾|王立衡|顾清和|第 ?7 ?条/, 'm-contract'],
  [/试点|上线|设备清单/, 'm-pilot'],
  [/预算|成本|陈书瑶/, 'm-budget']
]

export function guessMatter(title: string): string {
  return MATTER_RULES.find(([re]) => re.test(title))?.[1] ?? 'm-loose'
}

/** 换行、分号、句号都算分隔；去掉开头的序号和项目符号 */
export function splitInput(text: string): string[] {
  return text
    .split(/[\n；;。]+/)
    .map((s) =>
      s
        .replace(/^\s*(?:[-*•·]|\d+[.、)）])\s*/, '')
        .replace(/[，,\s]+$/, '')
        .trim()
    )
    .filter((s) => s.length > 0)
    .slice(0, 6)
}

/** 认得出来的那一件：用现成的多步脚本 */
export function isReviewPrep(title: string): boolean {
  return /方案评审/.test(title) && /准备/.test(title)
}

/** 自动演示和「快速添加」占位用的示例 */
export const QUICK_ADD_DEMO = '准备周四的方案评审'
export const QUICK_ADD_EXAMPLE =
  '准备周四的方案评审；把上月差旅发票整理给财务；约顾清和过一下合同第 7 条'
