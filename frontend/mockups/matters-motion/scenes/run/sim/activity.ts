// 模拟器到共享步骤流的适配层（只在原型里，契约 2.5）：运行脚本的事件（fixtures 的 RunEvent）
// 换成共享层的 ActivityEvent，由引擎交给 reduceActivity 归并成 ActivityRun。
//
// - 序号按 run.seq + 1 编，事件时刻用模拟时钟（1× 毫秒）；
// - 工具的中文名作显示名，机器名按工具类别给；Browser Use、Computer Use 带 live，步骤上才有「看它在做什么」；
// - step-blocked 按变体分成受阻（step-stopped）或失败（step-failed）；
// - 「写稿中」沿用原型按「正在写」前缀判断的做法。

import type {
  ActivityEvent,
  ActivityKind,
  ActivityRun,
  ActivityToolCall
} from '@shared/agent-activity'

import type { RunEvent, RunScript, ToolName } from '../../../fixtures'

const TOOL: Record<ToolName, Pick<ActivityToolCall, 'name' | 'live'>> = {
  邮件: { name: 'mail' },
  Teams: { name: 'teams' },
  Notion: { name: 'notion' },
  KOS: { name: 'kos' },
  Library: { name: 'library' },
  'Browser Use': { name: 'browser_use', live: 'browser' },
  'Computer Use': { name: 'computer_use', live: 'computer' }
}

export function activityOf(work: string): ActivityKind {
  return work.startsWith('正在写') ? 'drafting' : 'running'
}

/** 还没开始的快照：步骤按脚本列好、都未开始（原型在开始前就把整张清单画出来） */
export function initialActivityRun(script: RunScript, id: string): ActivityRun {
  return {
    id,
    phase: 'idle',
    activity: 'running',
    steps: script.steps.map((s) => ({
      id: s.id,
      title: s.title,
      status: 'pending',
      lane: s.lane,
      calls: [],
      outputIds: [],
      lastActivityAt: 0
    })),
    outputs: [],
    seq: 0
  }
}

/** 一条脚本事件换成共享层事件，序号接在 run 后面。failure 为真时受阻记成失败（「出错」变体） */
export function toActivityEvent(
  run: ActivityRun,
  ev: RunEvent,
  script: RunScript,
  failure: boolean
): ActivityEvent {
  const base = { runId: run.id, seq: run.seq + 1, at: ev.at }
  switch (ev.type) {
    case 'plan':
      return {
        ...base,
        type: 'plan',
        steps: script.steps.map((s) => ({ id: s.id, title: s.title, lane: s.lane }))
      }
    case 'step-start': {
      const work = script.steps.find((s) => s.id === ev.step)?.work ?? ''
      return { ...base, type: 'step-start', stepId: ev.step, work, activity: activityOf(work) }
    }
    case 'step-work':
      return {
        ...base,
        type: 'step-work',
        stepId: ev.step,
        work: ev.work,
        activity: activityOf(ev.work)
      }
    case 'tool-start':
      return {
        ...base,
        type: 'tool-start',
        stepId: ev.step,
        call: { id: ev.call, label: ev.tool, detail: ev.action, ...TOOL[ev.tool] }
      }
    case 'tool-end':
      return {
        ...base,
        type: 'tool-end',
        stepId: ev.step,
        callId: ev.call,
        ok: true,
        durationMs: ev.ms,
        result: ev.result
      }
    case 'output':
      return { ...base, type: 'output', stepId: ev.step, output: ev.output }
    case 'step-done':
      return { ...base, type: 'step-done', stepId: ev.step }
    case 'step-needs-me':
      return { ...base, type: 'step-needs-me', stepId: ev.step, decisionId: ev.decisionId }
    case 'step-stalled':
      return { ...base, type: 'step-stalled', stepId: ev.step, note: ev.note }
    case 'step-blocked':
      return {
        ...base,
        type: failure ? 'step-failed' : 'step-stopped',
        stepId: ev.step,
        note: ev.reason
      }
    case 'run-done':
      return { ...base, type: 'run-done', summary: ev.summary }
  }
}

/**
 * 「出错」变体：失败那一步的最后一次工具调用记成失败，结果用失败色。
 * 脚本里的调用结束时还不知道这一步会失败，所以在失败那一刻补记，和原型原来的显示一致。
 */
export function failLastCall(run: ActivityRun, stepId: string): ActivityRun {
  return {
    ...run,
    steps: run.steps.map((s) =>
      s.id === stepId && s.calls.length > 0
        ? {
            ...s,
            calls: s.calls.map((c, i) =>
              i === s.calls.length - 1 && c.status === 'done' ? { ...c, status: 'failed' } : c
            )
          }
        : s
    )
  }
}
