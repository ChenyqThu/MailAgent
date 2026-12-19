// 运行可视化的对外接口：其他场景（例如「今天」工作台）从这里引入，不要深入目录里的别的文件。
//
//   import { RunPanel, TaskRow, useRunSimulation, runVariant } from '../run/api'

// 组件
export { RunPanel } from './RunPanel'
export type { RunPanelProps } from './RunPanel'
export { StepList, StepRow, stepIconState } from './StepList'
export type { StepListProps, StepRowProps } from './StepList'
export { TaskRow } from './TaskRow'
export type { TaskRowProps, TaskRowModel } from './TaskRow'
export { OutputCard } from './OutputCard'
export type { OutputCardProps } from './OutputCard'
export { WashField } from './WashField'
export type { WashFieldProps } from './WashField'
export { MatterInfoCard, matterFields } from './MatterInfoCard'
export type { MatterInfoCardProps, MatterFieldView } from './MatterInfoCard'
export { ToolToggle, ToolCallList, formatToolMs } from './ToolCalls'
export type { ToolToggleProps, ToolCallListProps } from './ToolCalls'
export { LivePeek } from './LivePeek'
export type { LivePeekProps } from './LivePeek'
export { SwapLine } from './SwapLine'
export type { SwapLineProps, SwapTone } from './SwapLine'

// 模拟运行
export { useRunSimulation } from './sim/useRunSimulation'
export type { RunSimulation, RunSimulationOptions } from './sim/useRunSimulation'
export {
  RunEngine,
  MIN_TOOL_MS,
  DEFAULT_FOCUS_DWELL,
  normalizeEvents
} from './sim/engine'
export type {
  RunSnapshot,
  RunPhase,
  RunSimEvent,
  RunSimEventType,
  RunSimEventOf,
  RunEngineOptions
} from './sim/engine'
export { RUN_VARIANTS, RUN_REVIEW_PREP_ERROR, runVariant } from './sim/variants'
export type { RunVariant, RunVariantId } from './sim/variants'

// 视图模型与流光认领
export { useRunView, taskModelOf, runLine } from './sim/view'
export type { RunView } from './sim/view'
export { useShimmerClaim } from './sim/shimmer'

// 场景旋钮（流光停留、工具行最短显示、完成勾停留、产出提前量）：组合页想跟着调参面板走时用
export { knobs as runKnobs } from './tokens'
