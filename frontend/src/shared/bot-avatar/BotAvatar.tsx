// bot 头像的绘制：只画身体和脸。环、角标由 agent-activity 的指示层画，裁切外壳只给上传图片用
// （尖角会伸出方框，套外壳会被裁掉）。
//
// 两档：
//   静态（默认）  画固定的一帧，没有定时器，不眨眼。列表里都用这一档。
//   动画（animated）  素材自己的待机动画。一页里只给代表助手本人的那一个，新增位点要过性能评估。
// 减少动效时恒为静态档。

import { EXPRESSIONS, type BotExpression } from '@meowsora/bloub-core'
import { BloubBot } from '@meowsora/bloub-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'

import type { AssistantState } from '@shared/agent-activity/types'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'

import { bodyPlacement } from './body'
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
  /** 影响脸的有：查看中向上看、等我看向一旁、完成眨一下眼、出错难过 */
  state?: AssistantState
  /** 身体的视觉直径（px），也是占位方框的边长 */
  size?: number
  /** 身体绕视觉中心缩放的比例。外面要画环时由调用方给，方框大小不变 */
  bodyScale?: number
  title?: string
  className?: string
  animated?: boolean
  /** 眼睛跟随整个窗口里的指针，只在 animated 时生效 */
  mouseInteractive?: boolean
}

/** 静态档画动画的第几秒 */
const STILL_AT = 1
const WINK_MS = 900
const FPS = 30

const LOOK_UP = { yaw: 16, pitch: 24, roll: -6 }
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

/** 完成时眨一下眼，眨完回到待机 */
function useWink(active: boolean): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => setOver(true), WINK_MS)
    return () => {
      window.clearTimeout(timer)
      setOver(false)
    }
  }, [active])
  return active && !over
}

export function BotAvatar({
  look,
  state = 'resting',
  size = 40,
  bodyScale = 1,
  title,
  className,
  animated = false,
  mouseInteractive = false
}: BotAvatarProps): React.JSX.Element {
  const reduced = useReducedMotion()
  const theme = useBotAvatarTheme()
  const moving = animated && !reduced
  const winking = useWink(state === 'done' && moving)
  const frameRef = useRef<HTMLSpanElement>(null)

  const { shape, color, style = 'flat', expression = 'neutral' } = look
  const flat = style === 'flat'
  const ink = COLORS[color][theme]
  const { canvas, left, top, originX, originY } = bodyPlacement(shape, size)

  // 不用素材自带的跟随：它把视线基准写死在左侧，头像放在哪里都往左看
  const following = moving && mouseInteractive
  const gaze = usePointerGaze(frameRef, following && !winking && state !== 'checking')
  const face = useMemo((): BotExpression => {
    const base = faceOf(state === 'error' ? 'sad' : expression)
    if (state === 'checking') return { ...base, gaze: LOOK_UP }
    if (state === 'waiting' && !following) return { ...faceOf('surprised'), gaze: LOOK_ASIDE }
    if (!gaze) return base
    return { ...base, gaze: { yaw: gaze.x * 26, pitch: 4 - gaze.y * 20, roll: gaze.x * -6 } }
  }, [gaze, expression, state, following])

  const idle = winking ? 'wink' : 'idle'
  const playback = { size: canvas, fps: FPS, frozenAt: moving ? undefined : STILL_AT }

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
      data-bot-animated={moving ? 'true' : 'false'}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute transition-transform duration-base ease-standard motion-reduce:transition-none"
        style={{
          left,
          top,
          width: canvas,
          height: canvas,
          // 单独成层，否则每帧都会把同一层里的几十个静态头像一起重画
          willChange: moving ? 'transform' : undefined,
          transform: bodyScale < 1 ? `scale(${bodyScale.toFixed(3)})` : undefined,
          transformOrigin: `${originX}px ${originY}px`
        }}
        data-bot-body=""
      >
        {flat ? (
          <BloubBot
            {...playback}
            shape={shape}
            color={ink}
            expression={face}
            state={idle}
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
              expression={gaze || state === 'checking' || state === 'waiting' ? face : expression}
              state={state === 'error' ? 'failed' : idle}
            />
          </Suspense>
        )}
      </span>
    </span>
  )
}
