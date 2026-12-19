// 共用假数据的类型。所有场景都从 fixtures/ 取数据，不各自编。
// 人名、公司名、项目名全部虚构。

import type { AssistantState } from '../parts/AssistantMark'

// ── 人与事项 ─────────────────────────────────────────────────────────────

export interface Person {
  id: string
  name: string
  role: string
  org: string
  /** 外部联系人（发给首次出现的外部收件人时，批准卡不提供「以后都这样」） */
  external: boolean
}

export type Priority = 'high' | 'normal' | 'low'

export interface Matter {
  id: string
  title: string
  /** 一句话现状（事项详情概览第一行） */
  status: string
  priority: Priority
  /** 干系人 id */
  people: string[]
  /** 截止或下一个节点，人话 */
  due?: string
  /** 是否内置「零散」事项 */
  loose?: boolean
}

// ── 来源与渠道 ───────────────────────────────────────────────────────────

/** MailAgent 真实接入的工具与渠道 */
export type ToolName =
  | '邮件'
  | 'Teams'
  | 'Notion'
  | 'KOS'
  | 'Library'
  | 'Browser Use'
  | 'Computer Use'

export interface SourceLink {
  label: string
  tool: ToolName | '日历'
  /** 假链接，只做展示 */
  href: string
}

// ── 决策卡（spec §6.5） ──────────────────────────────────────────────────

export type DecisionKind = 'review' | 'answer' | 'approve' | 'send' | 'start' | 'reminder' | 'close'

export interface DecisionOption {
  id: string
  label: string
  /** 选项下的一句补充，例如规则的适用范围 */
  hint?: string
  /** 破坏性或「不」类选项 */
  tone?: 'default' | 'quiet' | 'danger'
}

/** 对外动作的草稿 */
export interface OutboundDraft {
  id: string
  channel: '邮件' | 'Teams'
  /** 收件人姓名（显示用） */
  to: string[]
  cc?: string[]
  /** 邮件主题；Teams 为空 */
  subject?: string
  /** Teams 的会话名，例如群聊名 */
  conversation?: string
  body: string
}

export interface FieldChange {
  field: string
  from: string
  to: string
}

export interface DecisionCard {
  id: string
  kind: DecisionKind
  matterId: string
  /** 来源行：哪个事项、怎么发现的、多久之前 */
  source: {
    matter: string
    via: string
    minutesAgo: number
  }
  /** 问题标题 */
  question: string
  /** 两三行背景 */
  context: string[]
  links: SourceLink[]
  recommended: DecisionOption
  /** 其余选项（不含推荐项） */
  options: DecisionOption[]
  /** 对外动作：作答多一拍「待确认」，之后有撤销倒计时 */
  outbound: boolean
  /** 对外动作的草稿；批量发送时多封 */
  drafts?: OutboundDraft[]
  /** 过期卡：生成之后依据变了 */
  stale?: {
    reason: string
    /** 依据变化的具体说明 */
    basis: string
  }
  /** 审阅改动卡：助手提议的字段改动 */
  changes?: FieldChange[]
  /** 批准动作卡：「以后都这样」生成的规则的适用范围 */
  ruleScope?: string
}

// ── 任务与生命线（spec §6.3） ────────────────────────────────────────────

export type TaskStatus =
  | 'suggested' // 建议
  | 'later' // 稍后
  | 'running' // 进行中
  | 'needs-me' // 需要我
  | 'waiting-others' // 等待他人
  | 'blocked' // 受阻或暂停
  | 'review' // 待审阅
  | 'resolved' // 已解决

export interface AssistantTask {
  id: string
  title: string
  matterId: string
  owner: 'assistant' | 'me'
  status: TaskStatus
  /** 任务行上的说明（spec §6.3 表的第三列） */
  line: string
  /** 任务行上助手标记的状态 */
  mark: AssistantState
  /** 进行中：当前第几步 / 共几步 */
  step?: { index: number; total: number }
  /** 需要我：对应的决策卡 */
  decisionId?: string
  /** 待审阅：产出数 */
  outputs?: number
  /** 多久之前进入当前状态 */
  minutesAgo: number
}

// ── 多步任务运行脚本（spec §6.7 第四个场景） ─────────────────────────────

export interface RunStepDef {
  id: string
  title: string
  /** 刚开始时的工作说明 */
  work: string
  tool: ToolName
  /** 并行组：同组的步骤同时开始 */
  lane?: string
}

export interface RunOutput {
  id: string
  kind: 'doc' | 'table' | 'draft' | 'list'
  title: string
  meta: string
}

export type RunEvent =
  | { at: number; type: 'plan' }
  | { at: number; type: 'step-start'; step: string }
  | { at: number; type: 'step-work'; step: string; work: string }
  | { at: number; type: 'tool-start'; step: string; call: string; tool: ToolName; action: string }
  | { at: number; type: 'tool-end'; step: string; call: string; ms: number; result: string }
  | { at: number; type: 'output'; step: string; output: RunOutput }
  | { at: number; type: 'step-done'; step: string }
  | { at: number; type: 'step-needs-me'; step: string; decisionId: string }
  | { at: number; type: 'step-stalled'; step: string; note: string }
  | { at: number; type: 'step-blocked'; step: string; reason: string }
  | { at: number; type: 'run-done'; summary: string }

export interface RunScript {
  id: string
  /** 任务标题，例如「准备周四的方案评审」 */
  title: string
  matterId: string
  steps: RunStepDef[]
  /** 事件按 at（毫秒，1× 速度下相对开始的偏移）排序 */
  events: RunEvent[]
  /**
   * 「需要我」变体：作答之后继续的事件，at 相对作答时刻。
   * 没有这一段的脚本一口气跑完（或停在受阻）。
   */
  resume?: RunEvent[]
}

// ── 简报与补课（spec §6.6） ──────────────────────────────────────────────

export interface BriefingItem {
  id: string
  matterId: string
  title: string
  why: string
  nextStep: string
  decisionId?: string
}

export interface MeetingPrep {
  id: string
  time: string
  title: string
  prep: string
  state: 'ready' | 'preparing' | 'missing'
  matterId?: string
}

export interface Briefing {
  /** 例如「周三 · 12 月 16 日」 */
  date: string
  headline: string
  top: BriefingItem[]
  pendingDecisions: number
  meetings: MeetingPrep[]
  yesterday: Array<{ id: string; text: string; matterId?: string }>
}

export interface CatchUpItem {
  id: string
  kind: 'decision' | 'update' | 'done' | 'message'
  title: string
  detail: string
  matterId: string
  minutesAgo: number
  decisionId?: string
}

export interface CatchUp {
  /** 例如「离开 2 小时 10 分钟」 */
  away: string
  items: CatchUpItem[]
}
