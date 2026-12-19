// 每个「开始一个任务」对应一个模拟运行（scenes/run 的真引擎）。这个组件不画任何东西，
// 只把运行的状态翻成一条 TaskView 报给共用状态：助手标记的状态、当前一句说明、第几步。
// 运行停在「需要我」时，那张卡按送达表送出；卡答完，运行继续。

import { useEffect } from 'react'

import { useKnobs } from '../../lab'
import { runVariant, useRunSimulation, useRunView } from '../run/api'
import { knobs as runKnobs } from '../run/tokens'
import type { AmbientHub, TaskSpec } from './hub'

function Runner({ spec, hub }: { spec: TaskSpec; hub: AmbientHub }): null {
  const rk = useKnobs(runKnobs)
  const sim = useRunSimulation(runVariant(spec.variant), {
    autoStart: true,
    focusDwell: rk.focusDwell,
    minToolMs: rk.toolMin,
    onNeedsMe: (e) => hub.taskNeedsMe(spec.id, e.decisionId)
  })
  const view = useRunView(sim.snapshot, rk.doneHold)
  const { answer } = sim

  useEffect(() => {
    hub.answerTask.set(spec.id, answer)
    return () => {
      hub.answerTask.delete(spec.id)
    }
  }, [hub, spec.id, answer])

  const { mark, status, line, step } = view
  const outputs = sim.snapshot.run.outputs.length
  useEffect(() => {
    hub.reportTask({
      id: spec.id,
      title: spec.title,
      mark,
      status,
      line,
      step,
      outputs: status === 'review' ? outputs : undefined
    })
  }, [hub, spec.id, spec.title, mark, status, line, step, outputs])

  // 完成：勾停留一会儿、标记回到休息之后，任务从「在做」里撤下
  const finished = status === 'review' && mark === 'resting'
  useEffect(() => {
    if (finished) hub.removeTask(spec.id)
  }, [finished, hub, spec.id])

  return null
}

export function TaskRunners({
  hub,
  specs
}: {
  hub: AmbientHub
  specs: readonly TaskSpec[]
}): React.JSX.Element {
  return (
    <>
      {specs.map((s) => (
        <Runner key={s.id} spec={s} hub={hub} />
      ))}
    </>
  )
}
