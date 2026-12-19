// 所有场景共用的假数据。场景只从这里 import：`import { DECISIONS, formatAgo } from '../../fixtures'`

export * from './types'
export { PEOPLE, MATTERS, matterById, personById } from './matters'
export {
  DECISIONS,
  DECK_DECISIONS,
  DECISION_KIND_LABEL,
  DECISION_EXITS,
  STALE_PRIMARY,
  decisionById
} from './decisions'
export {
  RUN_REVIEW_PREP,
  RUN_REVIEW_PREP_ASK,
  RUN_REVIEW_PREP_STUCK,
  RUN_SCRIPTS,
  initialRunState,
  reduceRun,
  answerRun,
  runStateAt,
  focusStep,
  shiftEvents
} from './run'
export type { RunState, RunStepState, RunStepStatus, RunToolCall } from './run'
export { MORNING_BRIEFING, CATCH_UP } from './briefing'
export { TASKS, ACTIVE_TASKS, TASK_STATUS_LABEL } from './tasks'

/** 「多久之前」：刚刚 / 12 分钟前 / 3 小时前 / 2 天前 */
export function formatAgo(minutes: number): string {
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${Math.round(minutes)} 分钟前`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`
  return `${Math.floor(minutes / (24 * 60))} 天前`
}
