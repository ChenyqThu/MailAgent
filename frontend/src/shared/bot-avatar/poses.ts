// bot 头像 —— 状态对应的动作、静帧时刻和表情。桌面的 BotAvatar 和 iPhone 版
// （scripts/ios-avatar）共用这一份。

import { EXPRESSIONS, type BotExpression, type Block, type StateId } from '@meowsora/bloub-core'

import type { AssistantState } from '@shared/agent-activity/types'

export type PlushPose = 'idle' | 'thinking' | 'wink' | 'asleep' | 'failed'

/** 助手状态对应素材的哪个动作。毛绒款没有 swirl，忙的时候都是头顶三个点 */
export const POSE: Record<AssistantState, { flat: StateId; plush: PlushPose }> = {
  resting: { flat: 'idle', plush: 'idle' },
  checking: { flat: 'thinking', plush: 'thinking' },
  running: { flat: 'swirl', plush: 'thinking' },
  drafting: { flat: 'swirl', plush: 'thinking' },
  waiting: { flat: 'idle', plush: 'idle' },
  done: { flat: 'wink', plush: 'wink' },
  stuck: { flat: 'idle', plush: 'asleep' },
  error: { flat: 'idle', plush: 'failed' }
}

/** 停在动作的第几秒：三个点都在、光环最完整、眼睛已经眨上 */
export const STILL_AT: Record<AssistantState, number> = {
  resting: 1,
  checking: 1.1,
  running: 0.55,
  drafting: 0.55,
  waiting: 1,
  done: 0.8,
  stuck: 1,
  error: 1
}

/** 不循环的状态：动画档里也只放完过渡就停住 */
export const HOLD_STATES: ReadonlySet<AssistantState> = new Set(['stuck', 'error'])

// swirl 只放一次，光环在 1.22 秒淡完。在这一刻接下一圈：接头两边都没有光环，不闪，也没有空档
export const SWIRL_CYCLE: Block[] = [{ state: 'swirl', duration: 1.22 }]

export const FPS = 30

const LOOK_ASIDE = { yaw: -10, pitch: 0, roll: 0 }

const FACES = new Map<string, BotExpression>(EXPRESSIONS.map((face) => [face.id, face]))
// 素材的平静脸在扁平款里眼睛贴着右上边缘，换成毛绒款用的视线
const NEUTRAL: BotExpression = {
  ...(FACES.get('neutral') ?? EXPRESSIONS[0]),
  gaze: { yaw: 12, pitch: 9, roll: -9 }
}

function faceOf(expression: string): BotExpression {
  return (expression === 'neutral' ? undefined : FACES.get(expression)) ?? NEUTRAL
}

/** 这个状态下的脸：出错难过，卡住犯困，等人时惊讶地看向旁边，其余用自己选的表情 */
export function faceIn(state: AssistantState, expression: string): BotExpression {
  if (state === 'waiting') return { ...faceOf('surprised'), gaze: LOOK_ASIDE }
  return faceOf(state === 'error' ? 'sad' : state === 'stuck' ? 'sleepy' : expression)
}
