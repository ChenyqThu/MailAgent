// 多步任务的运行脚本：「准备周四的方案评审」（spec §6.7 第四个场景）。
// 脚本是数据：按时间偏移排列的事件序列。另附一个纯函数 reducer，场景可以按事件推进状态，
// 也可以用 runStateAt(script, ms) 直接取某一时刻的快照。
//
// 时间轴按原型压缩过（全程约 13 秒），完成摘要里写的是产品里的真实耗时「3 分钟」。
// 每个工具调用至少 400 ms（spec §8.5：避免闪烁）。

import type { RunEvent, RunOutput, RunScript, RunStepDef, ToolName } from './types'

const STEPS: RunStepDef[] = [
  { id: 's1', title: '汇总相关邮件', work: '正在读相关邮件', tool: '邮件', lane: 'a' },
  {
    id: 's2',
    title: '读 Notion 上的方案',
    work: '正在读 Notion 上的方案',
    tool: 'Notion',
    lane: 'a'
  },
  {
    id: 's3',
    title: '查 KOS 里的历史决策',
    work: '正在查 KOS 里的历史决策',
    tool: 'KOS',
    lane: 'a'
  },
  { id: 's4', title: '用 Browser Use 取看板数据', work: '正在打开周报看板', tool: 'Browser Use' },
  { id: 's5', title: '写议程和待决问题', work: '正在找上次评审的议程模板', tool: 'Library' }
]

const OUT_DIFF: RunOutput = {
  id: 'o-diff',
  kind: 'doc',
  title: '方案差异摘要',
  meta: 'v2 → v3 · 2 处改动 · 3 处待定'
}
const OUT_BOARD: RunOutput = {
  id: 'o-board',
  kind: 'table',
  title: '看板数据 · 客流与故障',
  meta: '12 家门店 · 上周'
}
const OUT_AGENDA: RunOutput = {
  id: 'o-agenda',
  kind: 'doc',
  title: '周四评审议程',
  meta: '6 项议程 · 3 个待决问题'
}

function tool(at: number, step: string, call: string, t: ToolName, action: string): RunEvent {
  return { at, type: 'tool-start', step, call, tool: t, action }
}
function toolEnd(at: number, step: string, call: string, ms: number, result: string): RunEvent {
  return { at, type: 'tool-end', step, call, ms, result }
}

/** 前三步并行（0.6 s 起），第 4 步取看板，第 5 步写议程。 */
const PARALLEL: RunEvent[] = [
  { at: 0, type: 'plan' },
  { at: 600, type: 'step-start', step: 's1' },
  { at: 600, type: 'step-start', step: 's2' },
  { at: 600, type: 'step-start', step: 's3' },
  tool(700, 's1', 'c1', '邮件', '搜索「季度方案评审」相关邮件'),
  tool(800, 's2', 'c4', 'Notion', '打开「季度方案 v3」'),
  tool(900, 's3', 'c7', 'KOS', '检索「门店网络」相关的历史决策'),
  toolEnd(1900, 's1', 'c1', 1200, '找到 14 封，其中 5 封和评审有关'),
  { at: 2000, type: 'step-work', step: 's1', work: '正在提炼邮件里待回应的问题' },
  tool(2000, 's1', 'c2', '邮件', '读取 5 封邮件正文'),
  toolEnd(2300, 's2', 'c4', 1500, '共 12 页，3 处标了待定'),
  { at: 2400, type: 'step-work', step: 's2', work: '正在比对 v2 和 v3 的差异' },
  tool(2500, 's2', 'c5', 'Notion', '读取 v2 历史版本'),
  toolEnd(2600, 's3', 'c7', 1700, '找到 4 条相关决策'),
  { at: 2700, type: 'step-work', step: 's3', work: '正在核对去年第三季度的评审纪要' },
  tool(2800, 's3', 'c8', 'KOS', '读取 2025 年第三季度评审纪要'),
  toolEnd(3600, 's1', 'c2', 1600, '提炼出 3 个待回应的问题'),
  { at: 3700, type: 'step-done', step: 's1' },
  toolEnd(4200, 's2', 'c5', 1700, 'v3 改了第 4 页和第 9 页'),
  { at: 4300, type: 'output', step: 's2', output: OUT_DIFF },
  { at: 4400, type: 'step-done', step: 's2' },
  toolEnd(4500, 's3', 'c8', 1700, '去年否决过分批采购的方案'),
  { at: 4600, type: 'step-done', step: 's3' },
  { at: 4800, type: 'step-start', step: 's4' },
  tool(4900, 's4', 'c10', 'Browser Use', '打开「门店网络升级 · 周报看板」'),
  toolEnd(6300, 's4', 'c10', 1400, '页面已加载')
]

/** 第 4 步读数据之后的部分，at 相对 0；正常版从 6400 接上，「需要我」版从作答时刻接上。 */
const AFTER_BOARD_OPEN: RunEvent[] = [
  { at: 0, type: 'step-work', step: 's4', work: '正在读上周的客流和故障数据' },
  tool(100, 's4', 'c11', 'Browser Use', '读取客流图表'),
  toolEnd(1500, 's4', 'c11', 1400, '12 家门店，客流环比增加 6%'),
  tool(1600, 's4', 'c12', 'Browser Use', '读取故障工单统计'),
  toolEnd(2600, 's4', 'c12', 1000, '故障 9 起，比前一周少 4 起'),
  { at: 2700, type: 'output', step: 's4', output: OUT_BOARD },
  { at: 2800, type: 'step-done', step: 's4' },
  { at: 3000, type: 'step-start', step: 's5' },
  tool(3100, 's5', 'c13', 'Library', '读取上次评审的议程模板'),
  toolEnd(3700, 's5', 'c13', 600, '沿用「季度评审」模板'),
  { at: 3800, type: 'step-work', step: 's5', work: '正在写议程和待决问题' },
  tool(3900, 's5', 'c14', 'Library', '生成议程草稿'),
  toolEnd(5900, 's5', 'c14', 2000, '议程 6 项，待决问题 3 个'),
  { at: 6000, type: 'output', step: 's5', output: OUT_AGENDA },
  { at: 6100, type: 'step-done', step: 's5' },
  { at: 6500, type: 'run-done', summary: '5 步 · 3 分钟 · 3 份产出' }
]

/** 把一段事件整体平移（例如把 resume 接到作答时刻之后）。 */
export function shiftEvents(events: readonly RunEvent[], by: number): RunEvent[] {
  return events.map((e) => ({ ...e, at: e.at + by }))
}

/** 正常跑完。 */
export const RUN_REVIEW_PREP: RunScript = {
  id: 'run-review-prep',
  title: '准备周四的方案评审',
  matterId: 'm-q-review',
  steps: STEPS,
  events: [...PARALLEL, ...shiftEvents(AFTER_BOARD_OPEN, 6400)]
}

/** 变体：第 4 步打开看板后要问人（进入「需要我」，对应决策卡 dc-run-board）。作答后接 resume。 */
export const RUN_REVIEW_PREP_ASK: RunScript = {
  id: 'run-review-prep-ask',
  title: '准备周四的方案评审',
  matterId: 'm-q-review',
  steps: STEPS,
  events: [
    ...PARALLEL,
    { at: 6400, type: 'step-needs-me', step: 's4', decisionId: 'dc-run-board' }
  ],
  resume: shiftEvents(AFTER_BOARD_OPEN, 200)
}

/** 变体：第 4 步读客流图表时卡住（先「这一步比预期久」，再受阻）。不会跑完。 */
export const RUN_REVIEW_PREP_STUCK: RunScript = {
  id: 'run-review-prep-stuck',
  title: '准备周四的方案评审',
  matterId: 'm-q-review',
  steps: STEPS,
  events: [
    ...PARALLEL,
    { at: 6400, type: 'step-work', step: 's4', work: '正在读上周的客流和故障数据' },
    tool(6500, 's4', 'c11', 'Browser Use', '读取客流图表'),
    { at: 10500, type: 'step-stalled', step: 's4', note: '这一步比预期久' },
    {
      at: 15500,
      type: 'step-blocked',
      step: 's4',
      reason: '受阻：看板页面一直在加载，内网登录可能已过期'
    }
  ]
}

export const RUN_SCRIPTS = {
  normal: RUN_REVIEW_PREP,
  ask: RUN_REVIEW_PREP_ASK,
  stuck: RUN_REVIEW_PREP_STUCK
} as const

// ── 纯函数 reducer ──────────────────────────────────────────────────────

export type RunStepStatus = 'pending' | 'running' | 'needs-me' | 'stalled' | 'blocked' | 'done'

export interface RunToolCall {
  id: string
  tool: ToolName
  action: string
  status: 'running' | 'done'
  ms?: number
  result?: string
}

export interface RunStepState {
  id: string
  title: string
  status: RunStepStatus
  /** 当前工作说明 */
  work: string
  calls: RunToolCall[]
  outputs: RunOutput[]
  /** 卡住 / 受阻的说明，或等我的决策卡 id */
  note?: string
  decisionId?: string
  /** 最近一次有输出的时间（流光只给最近有输出的那一步） */
  lastActivity: number
}

export interface RunState {
  planned: boolean
  steps: RunStepState[]
  outputs: RunOutput[]
  done: boolean
  summary?: string
  /** 当前停在「需要我」的决策卡 */
  needsMe?: string
  blocked?: string
}

export function initialRunState(script: RunScript): RunState {
  return {
    planned: false,
    steps: script.steps.map((s) => ({
      id: s.id,
      title: s.title,
      status: 'pending',
      work: s.work,
      calls: [],
      outputs: [],
      lastActivity: -1
    })),
    outputs: [],
    done: false
  }
}

function patchStep(state: RunState, id: string, f: (s: RunStepState) => RunStepState): RunState {
  return { ...state, steps: state.steps.map((s) => (s.id === id ? f(s) : s)) }
}

export function reduceRun(state: RunState, e: RunEvent): RunState {
  switch (e.type) {
    case 'plan':
      return { ...state, planned: true }
    case 'step-start':
      return patchStep(state, e.step, (s) => ({ ...s, status: 'running', lastActivity: e.at }))
    case 'step-work':
      return patchStep(state, e.step, (s) => ({
        ...s,
        status: s.status === 'needs-me' ? 'running' : s.status,
        work: e.work,
        lastActivity: e.at
      }))
    case 'tool-start':
      return patchStep(state, e.step, (s) => ({
        ...s,
        calls: [...s.calls, { id: e.call, tool: e.tool, action: e.action, status: 'running' }],
        lastActivity: e.at
      }))
    case 'tool-end':
      return patchStep(state, e.step, (s) => ({
        ...s,
        calls: s.calls.map((c) =>
          c.id === e.call ? { ...c, status: 'done', ms: e.ms, result: e.result } : c
        ),
        lastActivity: e.at
      }))
    case 'output':
      return {
        ...patchStep(state, e.step, (s) => ({
          ...s,
          outputs: [...s.outputs, e.output],
          lastActivity: e.at
        })),
        outputs: [...state.outputs, e.output]
      }
    case 'step-done':
      return patchStep(state, e.step, (s) => ({ ...s, status: 'done', note: undefined }))
    case 'step-needs-me':
      return {
        ...patchStep(state, e.step, (s) => ({
          ...s,
          status: 'needs-me',
          decisionId: e.decisionId
        })),
        needsMe: e.decisionId
      }
    case 'step-stalled':
      return patchStep(state, e.step, (s) => ({ ...s, status: 'stalled', note: e.note }))
    case 'step-blocked':
      return {
        ...patchStep(state, e.step, (s) => ({ ...s, status: 'blocked', note: e.reason })),
        blocked: e.reason
      }
    case 'run-done':
      return { ...state, done: true, summary: e.summary }
  }
}

/** 作答后清掉「需要我」，让 resume 事件接着推进。 */
export function answerRun(state: RunState): RunState {
  return {
    ...state,
    needsMe: undefined,
    steps: state.steps.map((s) =>
      s.status === 'needs-me' ? { ...s, status: 'running', decisionId: undefined } : s
    )
  }
}

/** 脚本在 ms 时刻（1× 速度）的快照，只含 events，不含 resume。 */
export function runStateAt(script: RunScript, ms: number): RunState {
  return script.events.filter((e) => e.at <= ms).reduce(reduceRun, initialRunState(script))
}

/** 任务行上显示的那一步：最近有输出的进行中步骤（并行时取最近活动的那个）。 */
export function focusStep(state: RunState): { step: RunStepState; index: number } | undefined {
  let best: { step: RunStepState; index: number } | undefined
  state.steps.forEach((step, index) => {
    if (step.status === 'pending' || step.status === 'done') return
    if (!best || step.lastActivity > best.step.lastActivity) best = { step, index }
  })
  return best
}
