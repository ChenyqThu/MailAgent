// 事项页「助手正在做」的数据层（阶段 1B 契约 6.4、6.6）：步骤快照和 SSE `matter.run.step`
// 都转成共享步骤流的 ActivityRun、ActivityEvent，查询缓存里存的就是转好的运行。
//
// S5：工具名、工作说明来自模型，按纯文本原样搬运，不拼 HTML、不解析 Markdown、不生成链接。

import type { QueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import { reduceActivity } from '@shared/agent-activity/activity'
import type {
  ActivityEvent,
  ActivityPhase,
  ActivityRun,
  ActivityStepStatus,
  ActivityToolStatus
} from '@shared/agent-activity/types'
import { request } from '@shared/api/http_client'
import { toolTitle } from '@shared/components/chat/tool_steps'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { qk } from '@shared/lib/queryKeys'
import { runErrorText } from '@shared/lib/runErrorText'
import type {
  MatterRunStepDto,
  MatterRunStepsData,
  MatterRunStepsSnapshotDto
} from '@shared/types/openapi.gen'

export type MatterRunOutcome = MatterRunStepsSnapshotDto['outcome']

/** 一个派发当前这一轮的步骤流 */
export interface MatterRunStepsEntry {
  run: ActivityRun
  dispatchId: number
  itemId: number
  outcome: MatterRunOutcome
  errorCode: string | null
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
    case 'completed':
    case 'awaiting_input':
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

export function snapshotToEntry(dto: MatterRunStepsSnapshotDto, t: TFunction): MatterRunStepsEntry {
  return {
    run: {
      id: dto.run_id,
      phase: phaseOf(dto),
      activity: 'running',
      steps: dto.steps.map((s) => {
        const title = toolTitle(s.tool_name, t).text
        return {
          id: s.call_id,
          title,
          status: STEP_STATUS[s.state],
          work: s.caption ?? undefined,
          calls: [
            {
              id: s.call_id,
              name: s.tool_name,
              label: title,
              status: CALL_STATUS[s.state],
              startedAt: s.started_at_ms,
              durationMs: s.duration_ms ?? undefined
            }
          ],
          outputIds: [],
          lastActivityAt: s.started_at_ms
        }
      }),
      outputs: [],
      summary: summaryOf(dto, t),
      startedAt: dto.started_at_ms ?? undefined,
      endedAt: dto.ended_at_ms ?? undefined,
      seq: dto.seq
    },
    dispatchId: dto.dispatch_id,
    itemId: dto.item_id,
    outcome: dto.outcome,
    errorCode: dto.error_code ?? null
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
  return data.items.map((dto) => snapshotToEntry(dto, t))
}

// ── SSE ─────────────────────────────────────────────────────────────────

/** `matter.run.step` 载荷里的一条事件（契约 6.4；后端 src/matters/run_steps.py 的 record_step） */
export type MatterRunStepWireEvent = { seq: number; at_ms: number; call_id: string } & (
  | { type: 'step-add' | 'tool-start'; tool_name: string }
  | { type: 'step-start'; caption: string | null }
  | { type: 'tool-end'; ok: boolean; duration_ms: number | null }
  | { type: 'step-done' | 'step-failed' }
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
        stepId: ev.call_id,
        work: ev.caption ?? undefined,
        activity: 'running'
      }
    case 'tool-start':
      return {
        ...base,
        type: 'tool-start',
        stepId: ev.call_id,
        call: { id: ev.call_id, name: ev.tool_name, label: toolTitle(ev.tool_name, t).text }
      }
    case 'tool-end':
      return {
        ...base,
        type: 'tool-end',
        stepId: ev.call_id,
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
  for (const ev of message.events) {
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
    entries.map((e, i) => (i === index ? { ...e, run } : e))
  )
  // 途中的那次重取发在这条事件之前，返回的快照不含这一步，落地时会整份盖掉刚写的缓存。
  // 再失效一次：默认 cancelRefetch 取消途中那次、重新发起，新请求一定含这一步
  if (client.getQueryState(key)?.fetchStatus === 'fetching') {
    void client.invalidateQueries({ queryKey: key })
  }
}
