// 把实验台的动效环境交给产品里的共享组件（@shared/agent-activity）：
// 外壳的减少动效三档开关、慢放、12 个令牌滑杆，加上标记和运行两组旋钮（契约 4.1）。
// 助手标记按原型原来的做法循环（markLoop: manual）：谁没传 still 谁循环，各场景自己用 still 管。
// 共享组件只认 SharedMotionContext，不认识实验台，所以每个 LabMotionScope 里面也要再套一层，
// 子树强制的减少动效和速度才能传到共享组件。

import { useMemo } from 'react'

import { SharedMotionContext, type SharedMotionEnv } from '@shared/agent-activity'
import { STEP_ICON_MOTION } from '@shared/lib/motion-tokens'

import { useKnobs, useLabMotion } from '../lab'
import { knobs as runKnobs } from '../scenes/run/tokens'
import { markKnobs } from './AssistantMark'

export function SharedMotionBridge({
  children
}: {
  children?: React.ReactNode
}): React.JSX.Element {
  const { reduced, speed, tokens } = useLabMotion()
  const mark = useKnobs(markKnobs)
  const run = useKnobs(runKnobs)
  const env = useMemo<SharedMotionEnv>(
    () => ({
      reduced,
      speed,
      tokens,
      mark,
      run,
      // 步骤图标的转动周期没有旋钮（原型一直写死 1100 ms），取产品缺省值，慢放照样生效
      stepIcon: STEP_ICON_MOTION,
      markLoop: 'manual'
    }),
    [reduced, speed, tokens, mark, run]
  )
  return <SharedMotionContext.Provider value={env}>{children}</SharedMotionContext.Provider>
}
