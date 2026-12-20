// 把引擎快照翻成界面要的几个值：助手标记状态、说明文字、任务生命线状态。
// 任务行、运行面板的头部都用它，保证两处说的是同一句话。

import { useEffect, useState } from 'react'

import type { AssistantState } from '@shared/agent-activity'

import { decisionById, type AssistantTask, type TaskStatus } from '../../../fixtures'
import { useLabSequence } from '../../../lab'
import type { RunSnapshot } from './engine'

/** 任务行需要的最小字段；fixtures 的 AssistantTask 天然满足 */
export type TaskRowModel = Pick<AssistantTask, 'title' | 'status' | 'line' | 'mark' | 'step'> & {
  /** 助手标记旁的计数（等我的决策数） */
  count?: number
  /** 待审阅：产出数 */
  outputs?: number
}

export interface RunView {
  /** 助手标记状态 */
  mark: AssistantState
  markCount?: number
  /** 任务生命线状态（spec §6.3） */
  status: TaskStatus
  /** 当前一句说明：进行中是工作说明，其余按 spec §6.3 的表 */
  line: string
  /** 说明的语气，给字色用 */
  tone: 'default' | 'strong' | 'warn' | 'fail'
  /** 第几步 / 共几步（进行中才有） */
  step?: { index: number; total: number }
  /** 已完成的步数 */
  doneCount: number
  total: number
}

export function runLine(snap: RunSnapshot): { line: string; tone: RunView['tone'] } {
  const { run, phase, paused, started } = snap
  const total = run.steps.length
  if (!started) return { line: `还没有开始 · 共 ${total} 步`, tone: 'default' }
  if (phase === 'done') return { line: `已完成 · ${run.outputs.length} 份产出`, tone: 'default' }
  if (phase === 'failed' || phase === 'blocked') {
    const s = run.steps.find((x) => x.status === 'stopped' || x.status === 'failed')
    return { line: s?.note ?? '受阻', tone: 'fail' }
  }
  if (phase === 'needs-me') {
    const id = run.steps.find((x) => x.status === 'needs-me')?.decisionId
    const q = id ? decisionById(id)?.question : undefined
    return { line: q ?? '有一件事需要我', tone: 'strong' }
  }
  if (paused) {
    const at = snap.focusIndex >= 0 ? ` · 第 ${snap.focusIndex + 1} / ${total} 步` : ''
    return { line: `已暂停${at}`, tone: 'default' }
  }
  if (phase === 'stalled') {
    const s = run.steps.find((x) => x.status === 'stalled')
    return { line: s?.note ?? '这一步比预期久', tone: 'warn' }
  }
  const focus = snap.focusIndex >= 0 ? run.steps[snap.focusIndex] : undefined
  if (focus) return { line: focus.work ?? '', tone: 'default' }
  if (run.seq > 0) return { line: `已拟出 ${total} 步，马上开始`, tone: 'default' }
  return { line: '正在拟定步骤', tone: 'default' }
}

/** 完成后的勾停留 doneHold（1× 毫秒）再回到休息；其余状态一一对应 */
export function useRunView(snap: RunSnapshot, doneHold = 2400): RunView {
  const seq = useLabSequence()
  const [settledEpoch, setSettledEpoch] = useState(-1)
  const done = snap.phase === 'done'
  const epoch = snap.epoch
  useEffect(() => {
    if (!done) return
    return seq.after(doneHold, () => setSettledEpoch(epoch))
  }, [done, doneHold, epoch, seq])

  const { run, phase, paused, started } = snap
  const total = run.steps.length
  const doneCount = run.steps.filter((s) => s.status === 'done').length
  const { line, tone } = runLine(snap)
  const focus = snap.focusIndex >= 0 ? run.steps[snap.focusIndex] : undefined

  let mark: AssistantState = 'resting'
  let status: TaskStatus = 'suggested'
  let markCount: number | undefined
  if (started) {
    status = 'running'
    if (phase === 'done') {
      status = 'review'
      mark = settledEpoch === epoch ? 'resting' : 'done'
    } else if (phase === 'failed' || phase === 'blocked') {
      status = 'blocked'
      mark = 'error'
    } else if (phase === 'needs-me') {
      status = 'needs-me'
      mark = 'waiting'
      markCount = 1
    } else if (paused) {
      status = 'blocked'
      mark = 'resting'
    } else if (phase === 'stalled') {
      mark = 'stuck'
    } else {
      mark = focus?.work?.startsWith('正在写') ? 'drafting' : 'running'
    }
  }

  return {
    mark,
    markCount,
    status,
    line,
    tone,
    step:
      status === 'running' && snap.focusIndex >= 0
        ? { index: snap.focusIndex + 1, total }
        : undefined,
    doneCount,
    total
  }
}

export function taskModelOf(title: string, view: RunView, outputs: number): TaskRowModel {
  const line =
    !view.step && view.status === 'suggested' ? '助手建议 · 点「开始」让助手做' : view.line
  return {
    title,
    status: view.status,
    line,
    mark: view.mark,
    step: view.step,
    count: view.markCount,
    outputs: view.status === 'review' ? outputs : undefined
  }
}
