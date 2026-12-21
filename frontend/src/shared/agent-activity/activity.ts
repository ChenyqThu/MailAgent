// 步骤流的纯函数：事件归并、助手状态派生、焦点步骤、步骤状态到图标状态的对应。
// 归并结果就是查询缓存里的快照（契约 2.3）；这里不碰 React、不碰时钟。

import type {
  ActivityEvent,
  ActivityPhase,
  ActivityRun,
  ActivityStep,
  ActivityStepStatus,
  AssistantState,
  StepIconState
} from './types'

// ── 步骤状态 → 图标状态 ─────────────────────────────────────────────────

const STEP_ICON_OF: Record<ActivityStepStatus, StepIconState> = {
  pending: 'todo',
  running: 'running',
  'needs-me': 'waiting',
  stalled: 'stuck',
  stopped: 'stopped',
  failed: 'failed',
  done: 'done'
}

export function stepIconState(status: ActivityStepStatus): StepIconState {
  return STEP_ICON_OF[status]
}

// ── 事件归并 ────────────────────────────────────────────────────────────

/**
 * applied：已归并，run 是新快照。
 * duplicate：序号不大于 run.seq，丢弃，run 原样返回。
 * gap：序号跳过了中间的事件，没有归并；调用方应让这条查询失效，重新取整份快照。
 * foreign：事件属于另一个运行，没有归并。
 */
export type ReduceActivityResult =
  | { status: 'applied'; run: ActivityRun }
  | { status: 'duplicate' | 'gap' | 'foreign'; run: ActivityRun }

function patchStep(
  run: ActivityRun,
  stepId: string,
  patch: (step: ActivityStep) => ActivityStep
): ActivityRun {
  return { ...run, steps: run.steps.map((s) => (s.id === stepId ? patch(s) : s)) }
}

/** 完成之外的阶段由步骤状态决定，优先级和原型一致：失败、受阻、等我、卡住、进行中 */
function derivePhase(run: ActivityRun): ActivityPhase {
  if (run.phase === 'done') return 'done'
  if (run.steps.some((s) => s.status === 'failed')) return 'failed'
  if (run.steps.some((s) => s.status === 'stopped')) return 'stopped'
  if (run.steps.some((s) => s.status === 'needs-me')) return 'needs-me'
  if (run.steps.some((s) => s.status === 'stalled')) return 'stalled'
  return 'running'
}

function applyEvent(run: ActivityRun, e: ActivityEvent): ActivityRun {
  switch (e.type) {
    case 'plan': {
      const existing = new Map(run.steps.map((s) => [s.id, s]))
      const planIds = new Set(e.steps.map((s) => s.id))
      const planned: ActivityStep[] = e.steps.map((s) => {
        const old = existing.get(s.id)
        const status = s.status ?? old?.status ?? 'pending'
        return {
          id: s.id,
          title: s.title,
          status,
          lane: s.lane,
          note: s.note,
          work: old?.work,
          decisionId: status === 'needs-me' ? old?.decisionId : undefined,
          calls: old?.calls ?? [],
          outputIds: old?.outputIds ?? [],
          lastActivityAt: old?.lastActivityAt ?? e.at,
          planned: true
        }
      })
      return {
        ...run,
        steps: [...run.steps.filter((s) => !s.planned && !planIds.has(s.id)), ...planned]
      }
    }
    case 'step-add':
      if (run.steps.some((s) => s.id === e.step.id)) return run
      return {
        ...run,
        steps: [
          ...run.steps,
          {
            id: e.step.id,
            title: e.step.title,
            status: 'pending',
            lane: e.step.lane,
            calls: [],
            outputIds: [],
            lastActivityAt: e.at
          }
        ]
      }
    case 'step-start':
      return {
        ...patchStep(run, e.stepId, (s) => ({
          ...s,
          status: 'running',
          work: e.work ?? s.work,
          lastActivityAt: e.at
        })),
        activity: e.activity ?? run.activity
      }
    case 'step-work':
      return {
        ...patchStep(run, e.stepId, (s) => ({ ...s, work: e.work, lastActivityAt: e.at })),
        activity: e.activity ?? run.activity
      }
    case 'tool-start':
      return patchStep(run, e.stepId, (s) => ({
        ...s,
        calls: [...s.calls, { ...e.call, status: 'running', startedAt: e.at }],
        work: e.work ?? s.work,
        lastActivityAt: e.at
      }))
    case 'tool-end':
      return patchStep(run, e.stepId, (s) => ({
        ...s,
        calls: s.calls.map((c) =>
          c.id === e.callId
            ? { ...c, status: e.ok ? 'done' : 'failed', durationMs: e.durationMs, result: e.result }
            : c
        ),
        lastActivityAt: e.at
      }))
    case 'output': {
      const withOutput = { ...run, outputs: [...run.outputs, e.output] }
      const { stepId } = e
      return stepId === undefined
        ? withOutput
        : patchStep(withOutput, stepId, (s) => ({
            ...s,
            outputIds: [...s.outputIds, e.output.id],
            lastActivityAt: e.at
          }))
    }
    case 'step-done':
      return patchStep(run, e.stepId, (s) => ({ ...s, status: 'done', note: undefined }))
    case 'step-needs-me':
      return patchStep(run, e.stepId, (s) => ({
        ...s,
        status: 'needs-me',
        decisionId: e.decisionId
      }))
    case 'step-resume':
      return patchStep(run, e.stepId, (s) => ({
        ...s,
        status: 'running',
        decisionId: undefined,
        lastActivityAt: e.at
      }))
    case 'step-stalled':
      return patchStep(run, e.stepId, (s) => ({ ...s, status: 'stalled', note: e.note }))
    case 'step-stopped':
      return patchStep(run, e.stepId, (s) => ({ ...s, status: 'stopped', note: e.note }))
    case 'step-failed':
      return patchStep(run, e.stepId, (s) => ({ ...s, status: 'failed', note: e.note }))
    case 'run-done':
      return { ...run, phase: 'done', summary: e.summary, endedAt: e.at }
  }
}

/** 旧快照加一个事件得到新快照。只接受 `event.seq === run.seq + 1` 的事件。 */
export function reduceActivity(run: ActivityRun, event: ActivityEvent): ReduceActivityResult {
  if (event.runId !== run.id) return { status: 'foreign', run }
  if (event.seq <= run.seq) return { status: 'duplicate', run }
  if (event.seq !== run.seq + 1) return { status: 'gap', run }
  const next = applyEvent(run, event)
  return {
    status: 'applied',
    run: {
      ...next,
      phase: event.type === 'run-done' ? 'done' : derivePhase(next),
      startedAt: next.startedAt ?? event.at,
      seq: event.seq
    }
  }
}

// ── 派生 ────────────────────────────────────────────────────────────────

/** 从快照派生助手标记的状态和待处理数（契约 2.6 的缺省规则）。done 之后回到 resting 由标记的 autoRest 负责。 */
export function deriveAssistantState(run: ActivityRun): { state: AssistantState; count?: number } {
  switch (run.phase) {
    case 'idle':
      return { state: 'resting' }
    case 'running':
      return { state: run.activity }
    case 'needs-me':
      return {
        state: 'waiting',
        count: run.steps.filter((s) => s.status === 'needs-me').length
      }
    case 'stalled':
    case 'stopped':
      return { state: 'stuck' }
    case 'failed':
      return { state: 'error' }
    case 'done':
      return { state: 'done' }
  }
}

/** 进行中的步骤里最近有动静的一个；时间相同取靠前的 */
export function latestRunningStep(run: ActivityRun): ActivityStep | null {
  let best: ActivityStep | null = null
  for (const s of run.steps) {
    if (s.status !== 'running') continue
    if (!best || s.lastActivityAt > best.lastActivityAt) best = s
  }
  return best
}

/**
 * 挑焦点步骤（流光所在的那一步）。
 * 当前焦点还在进行中时，换到另一步前至少要停留 dwellMs；当前焦点结束或停下时立即换。
 * @param heldMs 当前焦点已经停留了多久
 */
export function pickFocusStepId(
  run: ActivityRun,
  currentId: string | null,
  heldMs: number,
  dwellMs: number
): string | null {
  const candidate = latestRunningStep(run)
  if (!candidate) return null
  const current = currentId ? run.steps.find((s) => s.id === currentId) : undefined
  if (current?.status !== 'running') return candidate.id
  if (candidate.id !== current.id && heldMs >= dwellMs) return candidate.id
  return current.id
}
