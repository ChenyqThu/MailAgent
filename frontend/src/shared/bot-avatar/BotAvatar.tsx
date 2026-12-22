// bot 头像的绘制：身体、脸和素材自带的状态动作。「等我」的红点和「出错」的感叹号由
// agent-activity 的指示层画，裁切外壳只给上传图片用（尖角和光环会伸出方框，套外壳会被裁掉）。
//
// 两档：
//   静态（默认）  停在这个状态认得出来的一帧，没有定时器，不眨眼。列表里都用这一档。
//   动画（animated）  素材自己的动画。一页里只给一个，新增位点要过性能评估。
// 换状态时两档都先放素材自己的过渡，静态档放完再停住。减少动效时直接换成静帧。

import { EXPRESSIONS, type BotExpression, type Block, type StateId } from '@meowsora/bloub-core'
import { BloubBot } from '@meowsora/bloub-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'

import type { AssistantState } from '@shared/agent-activity/types'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'

import { bodyPlacement, orbitScale } from './body'
import { BotSilhouette } from './BotSilhouette'
import { BOT_EYE, COLORS } from './colors'
import type { BotLook } from './types'
import { useBotAvatarTheme } from './useBotAvatarTheme'
import { usePointerGaze } from './usePointerGaze'

const PlushBody = lazy(() =>
  // 离线的网页版可能取不到这个代码块：退回同色剪影，不能让一个头像把整页带崩
  import('./PlushBody').catch(() => ({ default: BotSilhouette }))
)

export interface BotAvatarProps {
  look: BotLook
  state?: AssistantState
  /** 身体的视觉直径（px），也是占位方框的边长 */
  size?: number
  title?: string
  className?: string
  animated?: boolean
  /** 眼睛跟随整个窗口里的指针，只在 animated 时生效 */
  mouseInteractive?: boolean
}

type PlushPose = 'idle' | 'thinking' | 'wink' | 'asleep' | 'failed'

/** 助手状态对应素材的哪个动作。毛绒款没有 swirl，忙的时候都是头顶三个点 */
const POSE: Record<AssistantState, { flat: StateId; plush: PlushPose }> = {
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
const STILL_AT: Record<AssistantState, number> = {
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
const HOLD_STATES: ReadonlySet<AssistantState> = new Set(['stuck', 'error'])

// swirl 只放一次，光环在 1.22 秒淡完。在这一刻接下一圈：接头两边都没有光环，不闪，也没有空档
const SWIRL_CYCLE: Block[] = [{ state: 'swirl', duration: 1.22 }]

const FPS = 30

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

/** 换状态后的一小段时间里为真，让静态档也放完素材的过渡。第一次渲染不算换 */
function useSettling(state: AssistantState): boolean {
  const [shown, setShown] = useState(state)
  const [settling, setSettling] = useState(false)
  if (shown !== state) {
    setShown(state)
    setSettling(true)
  }
  useEffect(() => {
    if (!settling) return
    // 正好放到静帧那一刻，停下来时画面不跳
    const timer = window.setTimeout(() => setSettling(false), STILL_AT[shown] * 1000)
    return () => window.clearTimeout(timer)
  }, [settling, shown])
  return settling
}

export function BotAvatar({
  look,
  state = 'resting',
  size = 40,
  title,
  className,
  animated = false,
  mouseInteractive = false
}: BotAvatarProps): React.JSX.Element {
  const reduced = useReducedMotion()
  const theme = useBotAvatarTheme()
  const settling = useSettling(state)
  const moving = !reduced && (settling || (animated && !HOLD_STATES.has(state)))
  const frameRef = useRef<HTMLSpanElement>(null)

  const { shape, color, style = 'flat', expression = 'neutral' } = look
  const flat = style === 'flat'
  const ink = COLORS[color][theme]
  const { canvas, left, top } = bodyPlacement(shape, size)
  const pose = POSE[state]

  // 不用素材自带的跟随：它把视线基准写死在左侧，头像放在哪里都往左看
  const following = animated && !reduced && mouseInteractive
  const gaze = usePointerGaze(frameRef, following && pose.flat === 'idle')
  const face = useMemo((): BotExpression => {
    if (state === 'waiting' && !following) return { ...faceOf('surprised'), gaze: LOOK_ASIDE }
    const base = faceOf(state === 'error' ? 'sad' : state === 'stuck' ? 'sleepy' : expression)
    if (!gaze) return base
    return { ...base, gaze: { yaw: gaze.x * 26, pitch: 4 - gaze.y * 20, roll: gaze.x * -6 } }
  }, [gaze, expression, state, following])

  const playback = { size: canvas, fps: FPS, frozenAt: moving ? undefined : STILL_AT[state] }

  return (
    <span
      ref={frameRef}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      title={title}
      className={cn('relative inline-block shrink-0 align-middle', className)}
      style={{ width: size, height: size }}
      data-bot-avatar={style}
      data-bot-shape={shape}
      data-bot-pose={pose[style]}
      data-bot-animated={moving ? 'true' : 'false'}
    >
      <span
        aria-hidden
        // 光环是素材 svg 里仅有的两个没有填充的组（身体后面一个、前面一个）
        className="pointer-events-none absolute [&>svg>g[fill=none]]:[transform:scale(var(--orbit-scale))]"
        style={
          {
            left,
            top,
            width: canvas,
            height: canvas,
            '--orbit-scale': orbitScale(shape),
            // 单独成层，否则每帧都会把同一层里的几十个静态头像一起重画
            willChange: moving ? 'transform' : undefined
          } as React.CSSProperties
        }
        data-bot-body=""
      >
        {flat ? (
          <BloubBot
            {...playback}
            shape={shape}
            color={ink}
            expression={face}
            state={pose.flat}
            {...(pose.flat === 'swirl' ? { cycle: SWIRL_CYCLE, playing: true } : undefined)}
            paper={BOT_EYE}
            className="block overflow-visible"
          />
        ) : (
          <Suspense fallback={<BotSilhouette shape={shape} color={ink} />}>
            <PlushBody
              {...playback}
              shape={shape}
              color={ink}
              // 传名字而不是整张脸时，素材会按尺寸自动放大眼睛
              expression={gaze || state === 'waiting' ? face : expression}
              state={pose.plush}
            />
          </Suspense>
        )}
      </span>
    </span>
  )
}
