// 「简报和节奏规则」对外可复用的组件和 hook。「今天」工作台从这里引：
//   import { BriefingBar, Reveal, useStagger, CountSwap } from '../rhythm/exports'
// 都只通过 useLabMotion() 取动效数值，慢放、调参和减少动效开关对它们全部生效。

export { BriefingBar, BriefingPushDown } from './BriefingBar'
export type {
  BriefingBarProps,
  BriefingContent,
  BriefingAction,
  RevealEndReason
} from './BriefingBar'

export { Reveal, RevealSegment } from './Reveal'
export type { RevealProps, RevealSegmentProps, RevealSkipReason } from './Reveal'

export { useStagger, useStaggeredValue, StaggerItem } from './Stagger'
export type { StaggerApi, StaggerItemProps, EnterProps } from './Stagger'

export { CountSwap, ProgressCount } from './CountSwap'
export type { CountSwapProps, ProgressCountProps } from './CountSwap'
