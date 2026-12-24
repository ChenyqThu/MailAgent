// bot 头像的绘制：身体、脸和素材自带的状态动作。「等我」的红点和「出错」的感叹号由
// agent-activity 的指示层画，裁切外壳只给上传图片用（尖角和光环会伸出方框，套外壳会被裁掉）。
//
// 两档：
//   静态（默认）  停在这个状态认得出来的一帧，没有定时器，不眨眼。列表里都用这一档。
//   动画（animated）  素材自己的动画。一页里只给一个，新增位点要过性能评估。
// 换状态时两档都先放素材自己的过渡，静态档放完再停住。减少动效时直接换成静帧。

import type { BotExpression } from '@meowsora/bloub-core'
import { BloubBot } from '@meowsora/bloub-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'

import type { AssistantState } from '@shared/agent-activity/types'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'

import { bodyPlacement, orbitScale } from './body'
import { BotSilhouette } from './BotSilhouette'
import { BOT_EYE, COLORS } from './colors'
import { FPS, HOLD_STATES, POSE, STILL_AT, SWIRL_CYCLE, faceIn } from './poses'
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
    if (state === 'waiting' && !following) return faceIn(state, expression)
    const base = faceIn(state === 'waiting' ? 'resting' : state, expression)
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
