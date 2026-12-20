// 行动项行上的助手标记：16 px，放在派发状态徽标旁（阶段 1B 契约 7.2）。

import { useState } from 'react'

import { AssistantMark } from '@shared/agent-activity'
import type { MatterItemDispatch } from '@shared/api/types/matter'

import type { MatterRunStepsEntry } from '../steps/runSteps'
import { taskMarkState } from './taskMarkState'

export function TaskRowMark({
  dispatch,
  entry,
  badged
}: {
  dispatch: MatterItemDispatch
  entry: MatterRunStepsEntry | undefined
  /** 这一行此刻有派发状态徽标 */
  badged: boolean
}): React.ReactElement | null {
  const [rested, setRested] = useState(false)
  // 「完成」停留后回到休息：没有徽标的行不再留一个休息的标记
  if (rested && !badged) return null
  return (
    <AssistantMark
      state={taskMarkState(dispatch, entry)}
      size={16}
      autoRest
      onRest={() => setRested(true)}
      className="shrink-0"
    />
  )
}
