import {
  EXPRESSIONS,
  inkColor,
  SHAPES,
  type BotExpression,
  type ExpressionId,
  type ShapeId
} from '@meowsora/bloub-core'
import { BloubBot, type BloubBotProps } from '@meowsora/bloub-react'
import { PlushBot, type PlushBotProps } from '@meowsora/bloub-react/plush'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import type { BotProps, BotState } from './types'

type Playback = { fps?: number; frozenAt?: number }
const Plush = PlushBot as (props: PlushBotProps & Playback) => JSX.Element
const Flat = BloubBot as (props: BloubBotProps & Playback) => JSX.Element

// 素材的平静脸在扁平款里眼睛贴着右上边缘，换成毛绒款用的视线
const NEUTRAL = {
  ...(EXPRESSIONS.find((e) => e.id === 'neutral') ?? EXPRESSIONS[0]),
  gaze: { yaw: 12, pitch: 9, roll: -9 }
}
const LOOK_ASIDE = { yaw: -10, pitch: 0, roll: 0 }

function faceOf(expression: string | undefined): BotExpression {
  return EXPRESSIONS.find((e) => e.id === expression && e.id !== 'neutral') ?? NEUTRAL
}

/** 素材画布的边长（引擎单位），身体只占其中一部分 */
const CANVAS = 316

/** 每种外形在画布里的视觉直径和重心偏移，按贴图的不透明区域量出：[直径, 偏移 x, 偏移 y] */
const METRICS: Record<string, readonly [number, number, number]> = {
  circle: [195, -1, 0],
  pebble: [187, -1, 2],
  squircle: [199, -1, 0],
  capsule: [181, 0, 0],
  triangle: [180, 0, -15],
  hexagon: [194, -2, -1],
  cloud: [177, -3, 6],
  droplet: [160, -1, 3],
  square: [192, -1, 0],
  diamond: [202, 0, 0],
  pentagon: [195, -1, -5],
  ghost: [174, 0, -1],
  jellyfish: [186, -1, -9],
  octopus: [168, 0, -9]
}

/** 米白身体和米白眼睛在白底上分不出来，着色时压深一档 */
const DEEPER_INK: Record<string, string> = { '#f2efe6': '#d6cfbc' }

/** 每种状态对应素材的动作，和产品里的 BotAvatar 一致。毛绒款没有 swirl，忙的时候都是头顶三个点 */
const POSE: Record<BotState, { flat: BloubBotProps['state']; plush: PlushBotProps['state'] }> = {
  resting: { flat: 'idle', plush: 'idle' },
  checking: { flat: 'thinking', plush: 'thinking' },
  running: { flat: 'swirl', plush: 'thinking' },
  drafting: { flat: 'swirl', plush: 'thinking' },
  waiting: { flat: 'idle', plush: 'idle' },
  done: { flat: 'wink', plush: 'wink' },
  stuck: { flat: 'idle', plush: 'asleep' },
  error: { flat: 'idle', plush: 'failed' }
}

/** 静止时停在动作的第几秒：要停在认得出这个状态的那一帧 */
const STILL_AT: Record<BotState, number> = {
  resting: 1,
  checking: 1.1,
  running: 0.55,
  drafting: 0.55,
  waiting: 1,
  done: 0.8,
  stuck: 1,
  error: 1
}

// swirl 只放一次，光环在 1.22 秒淡完，这时接下一圈看不出接头
const SWIRL_CYCLE = [{ state: 'swirl' as const, duration: 1.22 }]
/** 不超过这个视觉直径时提示点按比例放大一些 */
const SMALL = 20

const EASE = [0.22, 1, 0.36, 1] as const

function radiiOf(shape: string): readonly number[] {
  return (SHAPES.find((s) => s.id === shape) ?? SHAPES[0]).radii
}

function silhouette(shape: string): string {
  const radii = radiiOf(shape)
  const points = radii.map((radius, i) => {
    const a = (i / radii.length) * 2 * Math.PI
    return `${(Math.cos(a) * radius * 97).toFixed(1)},${(Math.sin(a) * radius * 97).toFixed(1)}`
  })
  return `M${points.join('L')}Z`
}

/** 贴图解码和着色是异步的：第一张身体贴图画出来之前用同色纯色外形占位 */
function useTextureReady(): [React.RefObject<HTMLSpanElement | null>, boolean] {
  const ref = useRef<HTMLSpanElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node || ready) return
    const check = (event: Event): void => {
      const target = event.target as Element
      if (target.tagName === 'image' && !target.closest('[visibility="hidden"]')) setReady(true)
    }
    node.addEventListener('load', check, true)
    return () => node.removeEventListener('load', check, true)
  }, [ready])
  return [ref, ready]
}

const GAZE_EVERY_MS = 120

/** 指针相对头像的方向，-1 到 1；指针还没动过时是 null */
function usePointerGaze(
  node: React.RefObject<HTMLSpanElement | null>,
  active: boolean
): { x: number; y: number } | null {
  const [gaze, setGaze] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!active) return
    let last = 0
    const unit = (n: number): number => Math.round(Math.max(-1, Math.min(1, n)) * 20) / 20
    const move = (event: PointerEvent): void => {
      const box = node.current?.getBoundingClientRect()
      if (!box || event.pointerType === 'touch' || event.timeStamp - last < GAZE_EVERY_MS) return
      last = event.timeStamp
      const x = unit((event.clientX - box.left - box.width / 2) / (window.innerWidth / 2))
      const y = unit((event.clientY - box.top - box.height / 2) / (window.innerHeight / 2))
      setGaze((old) => (old?.x === x && old.y === y ? old : { x, y }))
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [node, active])
  return active ? gaze : null
}

export function Bot({
  look,
  state = 'resting',
  size = 24,
  live = false,
  follow = false,
  title
}: BotProps): JSX.Element {
  const flat = look.style !== 'plush'
  const reduced = useReducedMotion()
  const moving = live && !reduced
  const [art, ready] = useTextureReady()

  const shape = look.shape ?? 'circle'
  const chosen = inkColor(look.color)
  const ink = DEEPER_INK[chosen.toLowerCase()] ?? chosen
  const [diameter, offsetX, offsetY] = METRICS[shape] ?? METRICS.circle
  const unit = size / diameter
  const canvas = Math.round(CANVAS * unit * 10) / 10

  const following = moving && follow
  const pose = POSE[state]

  // 不用素材自带的 follow：它把视线基准写死在左侧 26 度，头像放在哪里都往左看
  const gaze = usePointerGaze(art, following && pose.flat === 'idle')
  const face = useMemo((): BotExpression => {
    if (state === 'waiting' && !following) return { ...faceOf('surprised'), gaze: LOOK_ASIDE }
    const base = faceOf(state === 'error' ? 'sad' : state === 'stuck' ? 'sleepy' : look.expression)
    if (!gaze) return base
    return { ...base, gaze: { yaw: gaze.x * 26, pitch: 4 - gaze.y * 20, roll: gaze.x * -6 } }
  }, [gaze, look.expression, state, following])
  // 传名字而不是整张脸时，毛绒款会按尺寸自动放大眼睛
  const plushFace =
    gaze || state === 'waiting' ? face : (look.expression as ExpressionId | undefined)
  // 卡住和出错不循环，停住
  const playing = moving && state !== 'stuck' && state !== 'error'
  const playback = { size: canvas, fps: 30, frozenAt: playing ? undefined : STILL_AT[state] }

  const badgeSize = Math.round(
    size <= SMALL ? Math.max(9, size * 0.54) : Math.min(28, Math.max(11, size * 0.38))
  )
  const waitingSize = Math.round(Math.max(6, size * (size <= SMALL ? 0.36 : 0.23)))

  const corner = (x: number, y: number, side: number): CSSProperties => ({
    position: 'absolute',
    left: size * x - side / 2,
    top: size * y - side / 2,
    width: side,
    height: side,
    borderRadius: '50%',
    display: 'grid',
    placeItems: 'center'
  })

  const enter = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, scale: 0.6 },
        animate: { opacity: 1, scale: 1 },
        exit: { opacity: 0, scale: 0.6 }
      }
  const timing = { duration: 0.2, ease: EASE }

  return (
    <span
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      title={title}
      style={{
        position: 'relative',
        display: 'inline-block',
        flex: 'none',
        width: size,
        height: size,
        verticalAlign: 'middle'
      }}
    >
      <span
        ref={art}
        aria-hidden
        style={{
          position: 'absolute',
          left: size / 2 - canvas / 2 - offsetX * unit,
          top: size / 2 - canvas / 2 - offsetY * unit,
          width: canvas,
          height: canvas,
          pointerEvents: 'none',
          // 单独成层：否则每帧都会把同一层里的几十个静态头像一起重画
          willChange: playing ? 'transform' : undefined
        }}
      >
        {flat ? (
          <Flat
            shape={shape as ShapeId}
            color={ink}
            expression={face}
            state={pose.flat}
            {...(pose.flat === 'swirl' ? { cycle: SWIRL_CYCLE, playing: true } : undefined)}
            paper="var(--bot-paper, var(--canvas, #fff))"
            {...playback}
            style={{ display: 'block', overflow: 'visible' }}
          />
        ) : (
          <>
            {!ready && (
              <svg
                width={canvas}
                height={canvas}
                viewBox={`${-CANVAS / 2} ${-CANVAS / 2} ${CANVAS} ${CANVAS}`}
                style={{ position: 'absolute', inset: 0 }}
              >
                <path d={silhouette(shape)} fill={ink} />
              </svg>
            )}
            <Plush
              shape={shape as ShapeId}
              color={ink}
              expression={plushFace}
              state={pose.plush}
              {...playback}
              style={{ position: 'relative', display: 'block', overflow: 'visible' }}
            />
          </>
        )}
      </span>

      <AnimatePresence initial={false}>
        {state === 'error' && (
          <motion.span
            key="bang"
            {...enter}
            transition={timing}
            style={{
              ...corner(0.86, 0.86, badgeSize),
              background: 'var(--crit, #b81c30)',
              color: 'var(--canvas, #fff)',
              boxShadow: '0 0 0 1px light-dark(rgb(0 0 0 / 0.16), rgb(255 255 255 / 0.2))'
            }}
          >
            <svg
              width={Math.round(badgeSize * 0.7)}
              height={Math.round(badgeSize * 0.7)}
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.4}
              strokeLinecap="round"
            >
              <path d="M6 2v4.6M6 9.8h.01" />
            </svg>
          </motion.span>
        )}
        {state === 'waiting' && (
          <motion.span
            key="waiting"
            {...enter}
            transition={timing}
            style={{
              ...corner(0.88, 0.12, waitingSize),
              background: 'var(--accent-fill, #be4e18)',
              boxShadow: `0 0 0 ${size <= SMALL ? 1 : 2}px var(--canvas, #fff)`
            }}
          />
        )}
      </AnimatePresence>
    </span>
  )
}
