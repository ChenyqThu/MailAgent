// 事项页「助手正在做」的数据层（阶段 1B 契约 6.4、6.6）：步骤快照和 SSE `matter.run.step`
// 都转成共享步骤流的 ActivityRun、ActivityEvent，查询缓存里存的就是转好的运行。
//
// S5：工具名、工作说明来自模型，按纯文本原样搬运，不拼 HTML、不解析 Markdown、不生成链接。

import type { QueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import { reduceActivity } from '@shared/agent-activity/activity'
import type {
  ActivityEvent,
  ActivityLiveKind,
  ActivityPhase,
  ActivityRun,
  ActivityStep,
  ActivityStepStatus,
  ActivityToolCall,
  ActivityToolStatus
} from '@shared/agent-activity/types'
import { request } from '@shared/api/http_client'
import { toolTitle } from '@shared/components/chat/tool_steps'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { qk } from '@shared/lib/queryKeys'
import { runErrorText } from '@shared/lib/runErrorText'
import type {
  MatterRunPlanStepDto,
  MatterRunStepDto,
  MatterRunStepsData,
  MatterRunStepsSnapshotDto
} from '@shared/types/openapi.gen'

import { watchableLive } from '../assistant/liveWatch'

export type MatterRunOutcome = MatterRunStepsSnapshotDto['outcome']
export type MatterRunEndClass = NonNullable<MatterRunStepsSnapshotDto['end_class']>

/** 一个派发当前这一轮的步骤流 */
export interface MatterRunStepsEntry {
  run: ActivityRun
  dispatchId: number
  /** 这一轮的执行任务编号，对应执行记录会话的 agent_job_id */
  jobId: number
  itemId: number
  outcome: MatterRunOutcome
  errorCode: string | null
  /** 助手的计划目标，模型文字，只当纯文本显示 */
  planGoal: string | null
  /** 排队中的派发在等什么：同一事项里另一个任务还没跑完 */
  waitingOn: 'same_matter' | null
  /** 非正常结束的类别（阶段 3 契约 10.1），正常或还在跑时为空 */
  endClass: MatterRunEndClass | null
  /** 能不能发「继续」请求（只看状态，不看预算、确认和依赖，这三项由服务端 409 兜底）；缺省按不能 */
  resumable: boolean
  /** 这个派发冻结的每任务上限，空表示取设置 */
  budgetUsd: number | null
  /** 这个派发已花的费用 */
  spentUsd: number
  /** 所属事项的编号，发继续请求要用；快照本身不带，由取数处补上 */
  publicId: string | null
}

/** 失效这个键经这里，不在同一行写 qk.matters.（matterRefreshGate 的规则） */
export function matterRunStepsKey(publicId: string): readonly ['matters', 'run-steps', string] {
  return qk.matters.runSteps(publicId)
}

// ── 快照 ────────────────────────────────────────────────────────────────

const STEP_STATUS: Record<MatterRunStepDto['state'], ActivityStepStatus> = {
  running: 'running',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped'
}

/** 工具调用没有「停下」这一态：这一轮已收尾、调用没等到结束，按没成功显示，不显示「进行中」 */
const CALL_STATUS: Record<MatterRunStepDto['state'], ActivityToolStatus> = {
  running: 'running',
  done: 'done',
  failed: 'failed',
  stopped: 'failed'
}

/**
 * 整轮的结局只看派发状态（快照的 outcome），不按步骤推：这里一次工具调用就是一步，
 * 工具失败后助手通常接着做，失败的那一步自己显示失败，整轮仍在进行
 */
function phaseOf(dto: MatterRunStepsSnapshotDto): ActivityPhase {
  switch (dto.outcome) {
    case 'queued':
      return 'idle'
    case 'running':
      return 'running'
    case 'awaiting_input':
      // 有计划时不收起：让停在那里等回答的步骤露出来
      return dto.plan_steps?.length ? 'needs-me' : 'done'
    case 'completed':
      return 'done'
    case 'failed':
      return 'failed'
    case 'stopped':
      return 'stopped'
  }
}

function summaryOf(dto: MatterRunStepsSnapshotDto, t: TFunction): string | undefined {
  if (dto.outcome === 'queued' || dto.outcome === 'running') return undefined
  if (dto.outcome === 'failed' && dto.error_code) return runErrorText(dto.error_code, t)
  return t(`matters.dispatch.state.${dto.dispatch_state}`)
}

function callOf(s: MatterRunStepDto, label: string): ActivityToolCall {
  const live = watchableLive(s.live ?? undefined)
  return {
    id: s.call_id,
    name: s.tool_name,
    label,
    status: CALL_STATUS[s.state],
    startedAt: s.started_at_ms,
    durationMs: s.duration_ms ?? undefined,
    ...(live ? { live } : {})
  }
}

/** 计划步骤那一行「正在做什么」：取最近一次调用，有工作说明时带上，都是模型文字，只当纯文本 */
function callWork(tool: string, caption: string | null | undefined, t: TFunction): string {
  return caption ? t('assistant.task.callWork', { tool, work: caption }) : tool
}

function plannedStepOf(
  ps: MatterRunPlanStepDto,
  dto: MatterRunStepsSnapshotDto,
  t: TFunction
): ActivityStep {
  const own = dto.steps.filter((s) => s.step_id === ps.step_id)
  const calls = own.map((s) => callOf(s, toolTitle(s.tool_name, t).text))
  const latest = own.at(-1)
  return {
    id: ps.step_id,
    title: ps.title,
    status: ps.status,
    note: ps.note ?? undefined,
    work: latest ? callWork(toolTitle(latest.tool_name, t).text, latest.caption, t) : undefined,
    // 读模型里派发卡的编号（决策卡的 id），快照不带，用派发编号拼
    decisionId: ps.status === 'needs-me' ? `dispatch:${dto.dispatch_id}` : undefined,
    calls,
    outputIds: [],
    lastActivityAt: Math.max(dto.started_at_ms ?? 0, ...calls.map((c) => c.startedAt ?? 0)),
    planned: true
  }
}

export function snapshotToEntry(
  dto: MatterRunStepsSnapshotDto,
  t: TFunction,
  publicId: string | null = null
): MatterRunStepsEntry {
  const planSteps = dto.plan_steps ?? []
  const planIds = new Set(planSteps.map((ps) => ps.step_id))
  // 没归到计划步骤的调用按 1B 一调用一步；归步的折进计划步骤
  const looseSteps: ActivityStep[] = dto.steps
    .filter((s) => !s.step_id || !planIds.has(s.step_id))
    .map((s) => {
      const title = toolTitle(s.tool_name, t).text
      return {
        id: s.call_id,
        title,
        status: STEP_STATUS[s.state],
        work: s.caption ?? undefined,
        calls: [callOf(s, title)],
        outputIds: [],
        lastActivityAt: s.started_at_ms
      }
    })
  return {
    run: {
      id: dto.run_id,
      phase: phaseOf(dto),
      activity: 'running',
      steps: [...looseSteps, ...planSteps.map((ps) => plannedStepOf(ps, dto, t))],
      outputs: [],
      summary: summaryOf(dto, t),
      ...(dto.outcome === 'awaiting_input' ? { summaryIcon: 'waiting' as const } : {}),
      startedAt: dto.started_at_ms ?? undefined,
      endedAt: dto.ended_at_ms ?? undefined,
      seq: dto.seq
    },
    dispatchId: dto.dispatch_id,
    jobId: dto.job_id,
    itemId: dto.item_id,
    outcome: dto.outcome,
    errorCode: dto.error_code ?? null,
    planGoal: dto.plan_goal ?? null,
    waitingOn: dto.waiting_on ?? null,
    endClass: dto.end_class ?? null,
    resumable: dto.resumable ?? false,
    budgetUsd: dto.budget_usd ?? null,
    spentUsd: dto.spent_usd ?? 0,
    publicId
  }
}

export async function fetchMatterRunSteps(
  publicId: string,
  t: TFunction
): Promise<MatterRunStepsEntry[]> {
  const data = await request<MatterRunStepsData>(
    resolveApiBaseUrl(),
    'GET',
    `/matters/${encodeURIComponent(publicId)}/run-steps`
  )
  return data.items.map((dto) => snapshotToEntry(dto, t, publicId))
}

// ── SSE ─────────────────────────────────────────────────────────────────

/** 计划事件里的一个步骤：完整的显示块，title、note 是模型文字 */
export interface MatterRunWirePlanStep {
  step_id: string
  title: string
  status: MatterRunPlanStepDto['status']
  note?: string | null
}

/**
 * `matter.run.step` 载荷里的一条事件（1B 契约 6.4、阶段 3 契约 5.7；后端 src/matters/run_steps.py、run_plan.py）。
 * 归到计划步骤的调用只有 tool-start、tool-end，带 `step_id`；计划步骤的 step-start 只有 `step_id`。
 */
export type MatterRunStepWireEvent = { seq: number; at_ms: number } & (
  | { type: 'plan'; goal?: string | null; steps: MatterRunWirePlanStep[] }
  | { type: 'step-add'; call_id: string; tool_name: string }
  | { type: 'step-start'; call_id: string; step_id?: undefined; caption?: string | null }
  | { type: 'step-start'; step_id: string; call_id?: undefined; caption?: string | null }
  | {
      type: 'tool-start'
      call_id: string
      step_id?: string
      tool_name: string
      caption?: string | null
      parent_call_id?: string
      live?: ActivityLiveKind
    }
  | {
      type: 'tool-end'
      call_id: string
      step_id?: string
      ok: boolean
      duration_ms: number | null
    }
  | { type: 'step-done' | 'step-failed'; call_id: string }
)

export interface MatterRunStepMessage {
  public_id: string
  item_id: number
  dispatch_id: number
  run_id: string
  /** 一次写入产生一到五条，序号连续 */
  events: MatterRunStepWireEvent[]
}

export function wireEventToActivity(
  runId: string,
  ev: MatterRunStepWireEvent,
  t: TFunction
): ActivityEvent {
  const base = { runId, seq: ev.seq, at: ev.at_ms }
  switch (ev.type) {
    case 'plan':
      return {
        ...base,
        type: 'plan',
        steps: ev.steps.map((s) => ({
          id: s.step_id,
          title: s.title,
          status: s.status,
          note: s.note ?? undefined
        }))
      }
    case 'step-add':
      return {
        ...base,
        type: 'step-add',
        step: { id: ev.call_id, title: toolTitle(ev.tool_name, t).text }
      }
    case 'step-start':
      return {
        ...base,
        type: 'step-start',
        stepId: ev.step_id ?? ev.call_id,
        work: ev.caption ?? undefined,
        activity: 'running'
      }
    case 'tool-start': {
      const live = watchableLive(ev.live)
      const label = toolTitle(ev.tool_name, t).text
      return {
        ...base,
        type: 'tool-start',
        stepId: ev.step_id ?? ev.call_id,
        call: {
          id: ev.call_id,
          name: ev.tool_name,
          label,
          ...(live ? { live } : {})
        },
        ...(ev.step_id ? { work: callWork(label, ev.caption, t) } : {})
      }
    }
    case 'tool-end':
      return {
        ...base,
        type: 'tool-end',
        stepId: ev.step_id ?? ev.call_id,
        callId: ev.call_id,
        ok: ev.ok,
        durationMs: ev.duration_ms ?? undefined
      }
    case 'step-done':
    case 'step-failed':
      return { ...base, type: ev.type, stepId: ev.call_id }
  }
}

function asRunStepMessage(data: unknown): MatterRunStepMessage | null {
  const d = data as Partial<MatterRunStepMessage> | null
  return typeof d?.public_id === 'string' && typeof d.run_id === 'string' && Array.isArray(d.events)
    ? (d as MatterRunStepMessage)
    : null
}

/**
 * SSE `matter.run.step` 直接写步骤缓存，同步完成、不经防抖（契约 6.6）：
 * 事项页没开（缓存不存在）时忽略；缓存里没有这一轮、或序号断档时让这个键失效，整份重取。
 */
export function applyRunStepMessage(client: QueryClient, data: unknown, t: TFunction): void {
  const message = asRunStepMessage(data)
  if (!message) return
  const key = matterRunStepsKey(message.public_id)
  const entries = client.getQueryData<MatterRunStepsEntry[]>(key)
  if (!entries) return
  const index = entries.findIndex((e) => e.run.id === message.run_id)
  if (index < 0) {
    void client.invalidateQueries({ queryKey: key })
    return
  }
  let run = entries[index]!.run
  let planGoal = entries[index]!.planGoal ?? null
  for (const ev of message.events) {
    if (ev.type === 'plan') planGoal = ev.goal ?? null
    const result = reduceActivity(run, wireEventToActivity(message.run_id, ev, t))
    if (result.status === 'gap') {
      void client.invalidateQueries({ queryKey: key })
      return
    }
    run = result.run
  }
  if (run === entries[index]!.run) return
  // 共享归并函数见到失败的步骤会把整轮判成 failed；派发还在执行时整轮恒为 running（同 phaseOf）
  if (entries[index]!.outcome === 'running' && run.phase !== 'running') {
    run = { ...run, phase: 'running' }
  }
  client.setQueryData<MatterRunStepsEntry[]>(
    key,
    entries.map((e, i) => (i === index ? { ...e, run, planGoal } : e))
  )
  // 途中的那次重取发在这条事件之前，返回的快照不含这一步，落地时会整份盖掉刚写的缓存。
  // 再失效一次：默认 cancelRefetch 取消途中那次、重新发起，新请求一定含这一步
  if (client.getQueryState(key)?.fetchStatus === 'fetching') {
    void client.invalidateQueries({ queryKey: key })
  }
}
