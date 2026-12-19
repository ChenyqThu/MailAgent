// 第 2 行：当前步骤流光。真实的步骤清单加真实的运行引擎（scenes/run）。
// 正常：最近有输出的那一步，说明文字上有流光，环在转。
// 减少动效：说明文字静态加粗，环静止，旁边写明「第 n / N 步」。
// 触发就是「从头跑一遍」。两边各自一个引擎，速度一致。

import { useEffect } from 'react'

import { StepList, runVariant, useRunSimulation } from '../../run/api'
import { type Bus, useBusEffect } from '../bus'

const variant = runVariant('normal')

export function ShimmerDemo({ bus, side }: { bus: Bus; side: string }): React.JSX.Element {
  const sim = useRunSimulation(variant)
  const { snapshot: snap, restart, start } = sim
  useBusEffect(bus, () => restart())
  // 一进页面就开跑一遍，不用先按
  useEffect(() => {
    start()
  }, [start])

  const done = snap.phase === 'done'
  return (
    <div data-shimmer-demo={side}>
      <StepList
        steps={snap.run.steps}
        defs={variant.script.steps}
        focusId={snap.focusId}
        runKey={`${variant.script.id}:${side}`}
      />
      <p className="mt-1.5 border-t border-ink-border/40 pt-1.5 text-micro tabular-nums text-ink-fg-3">
        {done
          ? `已完成 · ${snap.run.outputs.length} 份产出，按右上角的按钮再跑一遍`
          : `进行中 · 已完成 ${snap.run.steps.filter((s) => s.status === 'done').length} / ${snap.run.steps.length} 步`}
      </p>
    </div>
  )
}
