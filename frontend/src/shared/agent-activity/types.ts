// 步骤流和助手标记的共享类型。契约：docs/plans/matters-assistant/shared-layer-contract.md 第 2 节。
// 三个生产者（原型模拟器、聊天适配层、以后的事项运行 SSE）都把数据整理成 ActivityRun 再交给组件；
// 组件不认识生产者。本文件只放类型和字面量联合，归并函数、派生函数和组件在 1A-1 实现。

import type { ReactNode } from 'react'

import type { BotLook } from '@shared/bot-avatar/types'
import type { MOTION_TOKENS } from '@shared/lib/motion-tokens'

/** 助手的八种状态。和聊天侧 TurnStage 的对应见契约 2.6 */
export type AssistantState =
  | 'resting'
  | 'checking'
  | 'running'
  | 'drafting'
  | 'waiting'
  | 'done'
  | 'stuck'
  | 'error'

/** 步骤图标的七种状态 */
export type StepIconState = 'todo' | 'running' | 'stuck' | 'done' | 'waiting' | 'stopped' | 'failed'

/** 步骤状态，和 StepIconState 一一对应（契约 2.2） */
export type ActivityStepStatus =
  | 'pending'
  | 'running'
  | 'needs-me'
  | 'stalled'
  | 'stopped'
  | 'failed'
  | 'done'

/** 运行的整体阶段 */
export type ActivityPhase =
  | 'idle'
  | 'running'
  | 'needs-me'
  | 'stalled'
  | 'stopped'
  | 'failed'
  | 'done'

/** 运行中正在做的事属于哪一类，决定标记是 checking、running 还是 drafting */
export type ActivityKind = 'checking' | 'running' | 'drafting'

export type ActivityToolStatus = 'running' | 'done' | 'failed'

/** 可以「实时观看」的工具类别 */
export type ActivityLiveKind = 'browser' | 'computer'

export interface ActivityToolCall {
  id: string
  /** 工具的机器名，例如 email_search */
  name: string
  /** 显示名，由生产者按界面语言给出 */
  label: string
  /** 一句动作说明，纯文本 */
  detail?: string
  status: ActivityToolStatus
  /** 开始时刻（毫秒时间戳）；生产者拿不到就不填 */
  startedAt?: number
  /** 耗时（毫秒）；结束后才有 */
  durationMs?: number
  /** 一句结果，纯文本 */
  result?: string
  /** 有值时这一调用提供「实时观看」入口 */
  live?: ActivityLiveKind
}

export type ActivityOutputKind = 'doc' | 'table' | 'draft' | 'list'

export interface ActivityOutput {
  id: string
  kind: ActivityOutputKind
  title: string
  /** 一句补充说明，例如「3 页」 */
  meta?: string
}

export interface ActivityStep {
  id: string
  title: string
  status: ActivityStepStatus
  /** 正在做什么，一句纯文本；running 时显示在流光行 */
  work?: string
  /** 同一 lane 的步骤并行执行；不填表示串行 */
  lane?: string
  calls: ActivityToolCall[]
  /** 本步产出，元素是 ActivityRun.outputs 里的 id */
  outputIds: string[]
  /** stalled、stopped、failed 的说明，纯文本 */
  note?: string
  /** needs-me 时等待的决策卡 id（读模型的 DecisionItemDto.id） */
  decisionId?: string
  /** 最近一次有动静的时刻（毫秒时间戳），用来挑焦点步骤 */
  lastActivityAt: number
  /** 来自计划的步骤：`plan` 事件按编号整体合并它们，不动其余步骤 */
  planned?: boolean
}

/** 运行快照：组件唯一的输入。也是查询缓存里存的值 */
export interface ActivityRun {
  id: string
  phase: ActivityPhase
  /** phase 为 running 时当前在做的事的类别；其余阶段忽略 */
  activity: ActivityKind
  /** 运行级的一句当前说明，纯文本；不填时组件取焦点步骤的 work */
  headline?: string
  steps: ActivityStep[]
  outputs: ActivityOutput[]
  /** 完成后的一句总结，纯文本 */
  summary?: string
  /** 开始和结束时刻（毫秒时间戳）；聊天适配层不填，计时只在 TurnPresence */
  startedAt?: number
  endedAt?: number
  /** 已归并的最后一个事件序号；整份快照来自 REST 时由后端给出 */
  seq: number
}

interface ActivityEventBase {
  runId: string
  /** 每个运行内严格递增 */
  seq: number
  /** 事件时刻（毫秒时间戳） */
  at: number
}

export type ActivityEvent = ActivityEventBase &
  (
    | {
        type: 'plan'
        steps: {
          id: string
          title: string
          lane?: string
          /** 不给就保留已有步骤的状态，新步骤为 pending */
          status?: ActivityStepStatus
          note?: string
        }[]
      }
    /** 追加一个步骤；同 id 的步骤已存在时只推进序号。一次一步的运行用它，事先有计划的用 plan */
    | { type: 'step-add'; step: { id: string; title: string; lane?: string } }
    | { type: 'step-start'; stepId: string; work?: string; activity?: ActivityKind }
    | { type: 'step-work'; stepId: string; work: string; activity?: ActivityKind }
    | {
        type: 'tool-start'
        stepId: string
        call: Pick<ActivityToolCall, 'id' | 'name' | 'label' | 'detail' | 'live'>
        /** 带了就同时写到步骤的 work；不带保持原值 */
        work?: string
      }
    | {
        type: 'tool-end'
        stepId: string
        callId: string
        ok: boolean
        durationMs?: number
        result?: string
      }
    | { type: 'output'; stepId?: string; output: ActivityOutput }
    | { type: 'step-done'; stepId: string }
    | { type: 'step-needs-me'; stepId: string; decisionId: string }
    | { type: 'step-resume'; stepId: string }
    | { type: 'step-stalled'; stepId: string; note?: string }
    | { type: 'step-stopped'; stepId: string; note?: string }
    | { type: 'step-failed'; stepId: string; note?: string }
    | { type: 'run-done'; summary?: string }
  )

export type ActivityEventType = ActivityEvent['type']

/** 全页只有一处流光：认领成功返回 true。key 形如 `${runId}:${stepId}` */
export type UseShimmerClaim = (key: string, wanted: boolean) => boolean

/** 全页只有一个循环中的助手标记：认领成功返回 true，失败的标记按 still 渲染 */
export type UseMarkLoopClaim = (key: string, wanted: boolean) => boolean

export interface AssistantMarkProps {
  state: AssistantState
  /** 标记边长（px）。几何由 mark-geometry 按它算出 */
  size: number
  /** 头像的外观；不传用主助手当前的头像 */
  look?: BotLook
  /** 标记旁的状态文字，同时作无障碍名称；不传就不显示文字，无障碍名称用状态名 */
  label?: string
  /** waiting 时的待处理数，角标显示 */
  count?: number
  /** 静帧：不循环。认领循环失败时组件自己也会按静帧渲染 */
  still?: boolean
  /**
   * 让头像自己动起来（待机动画，会眨眼）。默认 false，头像静态。
   * 一页里只给代表助手本人的那一个标记；新增位点要过性能评估（BotAvatar 的 animated 本来就有这条要求）。
   */
  alive?: boolean
  /** done 停留后自动回到 resting */
  autoRest?: boolean
  onRest?: () => void
  className?: string
}

export interface StepIconProps {
  state: StepIconState
  className?: string
}

export interface ActivityStepListProps {
  run: ActivityRun
  /** 认领流光和循环用的前缀；同屏多个列表时必须不同 */
  claimKey: string
  /** 步骤停在 needs-me 时点「去回答」 */
  onGoAnswer?: (decisionId: string, stepId: string) => void
  /** 点「实时观看」 */
  onWatchLive?: (stepId: string, callId: string, kind: ActivityLiveKind) => void
  onOpenOutput?: (output: ActivityOutput) => void
  /** 完成后收成一行摘要；默认 true */
  collapseWhenDone?: boolean
  /** 单个步骤下面插入的内容（例如原型里的回答预览） */
  renderStepExtra?: (step: ActivityStep) => ReactNode
  /**
   * 外面已经算好的焦点步骤（例如同一页别处还要显示「第 n 步」，两处要是同一步）。
   * 传了就用它；不传由组件自己按 run.focusDwell 派生；null 表示现在没有焦点步骤。
   */
  focusStepId?: string | null
  className?: string
}

// ── 动效环境（契约 4.1） ────────────────────────────────────────────────

/** 12 个核心令牌的取值，形状同 MOTION_TOKENS，数值可被实验台改写 */
export type MotionTokenValues = {
  [K in keyof typeof MOTION_TOKENS]: { [P in keyof (typeof MOTION_TOKENS)[K]]: number }
}

/** 助手标记的非核心参数（毫秒或倍数），缺省值是 motion-tokens.ts 的另外导出 */
export interface AssistantMarkTuning {
  spinPeriod: number
  breathePeriod: number
  writePeriod: number
  writeAmp: number
  popScale: number
  doneHold: number
}

export interface StepIconTuning {
  spinPeriod: number
}

/** 步骤流的非核心参数（毫秒） */
export interface ActivityRunTuning {
  focusDwell: number
  toolMin: number
  doneHold: number
  outputLead: number
}

/**
 * 共享组件读取的动效环境。产品里不挂提供者，组件用缺省值：
 * reduced 取系统设置，speed 为 1，其余取 motion-tokens.ts。
 * 原型由实验台提供：reduced 取外壳的三档开关，speed 取慢放，令牌和旋钮取调参面板。
 */
export interface SharedMotionEnv {
  reduced: boolean
  /** 慢放倍数：1 正常，0.25 为四分之一速 */
  speed: number
  tokens: MotionTokenValues
  mark: AssistantMarkTuning
  stepIcon: StepIconTuning
  run: ActivityRunTuning
  /**
   * 助手标记怎么决定循环，缺省 claim。
   * claim：全页只让最晚认领的一个标记循环（产品缺省）。
   * manual：不认领；没传 still、没有减少动效、状态是查看中/执行中/写稿中的标记都循环，
   * 由调用方自己用 still 管「同一时刻只有一处在动」，给原型和演示页用。
   */
  markLoop?: 'claim' | 'manual'
}
