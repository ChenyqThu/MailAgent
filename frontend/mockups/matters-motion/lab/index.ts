// 给场景作者的公开接口。场景只从这里 import（`import { useLabMotion } from '../../lab'`），
// 不要直接 import lab/ 下的其他文件——外壳内部可能会调整。

export {
  useLabMotion,
  useKnobs,
  useLabSequence,
  useReplay,
  useStageKeydown,
  useStageRef,
  useFocusStage,
  useDocumentVisible,
  LabMotionScope,
  createLabMotion
} from './runtime'
export type {
  LabMotion,
  LabSequence,
  SequenceApi,
  SpringOpts,
  TweenOpts,
  TweenTokenName,
  LabMotionScopeProps
} from './runtime'

export { defineKnobs } from './knobs'
export type { KnobDef, KnobGroup } from './knobs'

export type { SceneMeta } from './scenes'
export type { CoreTokens, CoreTokenName, SpringTokenName, LabEaseName } from './tokens'

// 令牌元数据（图鉴、图例用）
export { TOKEN_DEF_BY_NAME, CORE_TOKEN_NAMES, summarizeToken } from './tokens'
export { useTuneToken } from './tune'
