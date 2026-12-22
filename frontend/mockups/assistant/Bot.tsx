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
const LOOK_UP = { yaw: 16, pitch: 24, roll: -6 }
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

const STILL_AT = 1
const WINK_MS = 900
/** 不超过这个视觉直径时细环看不清，改用角标 */
const SMALL = 20

const EASE = [0.22, 1, 0.36, 1] as const

type Glyph = 'check' | 'pen' | 'dots' | 'pause' | 'spin' | 'bang' | 'none'

interface Badge {
  glyph: Glyph
  background: string
  color: string
}

const LIGHT = { background: 'var(--canvas, #fff)', color: 'var(--fg, #222)' }

function badgeFor(state: BotState, size: number): Badge | null {
  const small = size <= SMALL
  switch (state) {
    case 'checking':
      return { glyph: 'dots', ...LIGHT }
    case 'running':
      return small ? { glyph: 'spin', ...LIGHT } : null
    case 'drafting':
      return { glyph: 'pen', ...LIGHT }
    case 'done':
      return { glyph: 'check', ...LIGHT }
    case 'stuck':
      return small ? { glyph: 'pause', ...LIGHT } : null
    case 'error':
      return { glyph: 'bang', background: 'var(--crit, #b81c30)', color: 'var(--canvas, #fff)' }
    default:
      return null
  }
}

function Dots({ on }: { on: boolean }): JSX.Element {
  return (
    <>
      {[1.5, 6, 10.5].map((x, i) => (
        <motion.path
          key={x}
          d={`M${x} 6h.01`}
          strokeWidth={2.6}
          initial={{ opacity: 1 }}
          animate={{ opacity: on ? [1, 0.25, 1] : 1 }}
          transition={on ? { duration: 1.2, repeat: Infinity, delay: i * 0.18 } : { duration: 0 }}
        />
      ))}
    </>
  )
}

function GlyphIcon({ glyph, size, on }: { glyph: Glyph; size: number; on: boolean }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {glyph === 'check' && <path d="M2 6.4 4.8 9 10 3.2" />}
      {glyph === 'pen' && (
        <path d="M1.6 10.4 2.3 7.4 8 1.7a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L4.6 9.7Z" />
      )}
      {glyph === 'dots' && <Dots on={on} />}
      {glyph === 'pause' && <path d="M4 2.5v7M8 2.5v7" />}
      {glyph === 'spin' && <path d="M10.5 6A4.5 4.5 0 1 1 6 1.5" />}
      {glyph === 'bang' && <path d="M6 2v4.6M6 9.8h.01" strokeWidth={2.4} />}
    </svg>
  )
}

function Spin({ on, children }: { on: boolean; children: JSX.Element }): JSX.Element {
  return (
    <motion.span
      style={{ display: 'grid', placeItems: 'center', width: '100%', height: '100%' }}
      initial={{ transform: 'rotate(0deg)' }}
      animate={{ transform: on ? 'rotate(360deg)' : 'rotate(0deg)' }}
      transition={on ? { duration: 1.6, ease: 'linear', repeat: Infinity } : { duration: 0 }}
    >
      {children}
    </motion.span>
  )
}

const ringPad = (size: number): number => Math.max(4, size * 0.14)
const ringWidth = (size: number): number => Math.min(3, Math.max(1.5, size * 0.035))

/** 执行中是缺一段的实线环，卡住是虚线环 */
function Ring({ size, dashed }: { size: number; dashed: boolean }): JSX.Element {
  const width = ringWidth(size)
  const box = size + 2 * ringPad(size)
  const r = (box - width) / 2
  const around = 2 * Math.PI * r
  const dash = dashed ? around / (size < 40 ? 20 : 36) : 0
  return (
    <svg
      width={box}
      height={box}
      viewBox={`0 0 ${box} ${box}`}
      fill="none"
      style={{ overflow: 'visible' }}
    >
      <circle
        cx={box / 2}
        cy={box / 2}
        r={r}
        stroke={dashed ? 'var(--fg3, #777)' : 'var(--fg2, #555)'}
        strokeWidth={width}
        strokeLinecap="round"
        strokeDasharray={dashed ? `${dash} ${dash}` : `${around * 0.72} ${around * 0.28}`}
      />
    </svg>
  )
}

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

/** 轮廓上离视觉中心最远的点有多远（引擎坐标）。三角、水滴、胶囊的尖角比视觉直径伸得远得多 */
function reachOf(shape: string, offsetX: number, offsetY: number): number {
  const radii = radiiOf(shape)
  return Math.max(
    ...radii.map((radius, i) => {
      const a = (i / radii.length) * 2 * Math.PI
      return Math.hypot(Math.cos(a) * radius * 100 - offsetX, Math.sin(a) * radius * 100 - offsetY)
    })
  )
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

function useWink(active: boolean): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setOver(true), WINK_MS)
    return () => {
      clearTimeout(timer)
      setOver(false)
    }
  }, [active])
  return active && !over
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
  const winking = useWink(state === 'done' && moving)
  const [art, ready] = useTextureReady()

  const shape = look.shape ?? 'circle'
  const chosen = inkColor(look.color)
  const ink = DEEPER_INK[chosen.toLowerCase()] ?? chosen
  const [diameter, offsetX, offsetY] = METRICS[shape] ?? METRICS.circle
  const unit = size / diameter
  const canvas = Math.round(CANVAS * unit * 10) / 10

  const following = moving && follow
  const flatState: BloubBotProps['state'] = winking ? 'wink' : 'idle'
  const plushState: PlushBotProps['state'] = state === 'error' ? 'failed' : flatState

  // 不用素材自带的 follow：它把视线基准写死在左侧 26 度，头像放在哪里都往左看。
  // 也不用素材自带的思考和通知动画：前者会把扁平款整只变成三个点，后者的蓝点会盖住尖形状的眼睛
  const gaze = usePointerGaze(art, following && flatState === 'idle' && state !== 'checking')
  const face = useMemo((): BotExpression => {
    const base = faceOf(flat && state === 'error' ? 'sad' : look.expression)
    if (state === 'checking') return { ...base, gaze: LOOK_UP }
    if (state === 'waiting' && !following) return { ...faceOf('surprised'), gaze: LOOK_ASIDE }
    if (!gaze) return base
    return { ...base, gaze: { yaw: gaze.x * 26, pitch: 4 - gaze.y * 20, roll: gaze.x * -6 } }
  }, [gaze, look.expression, state, flat, following])
  // 传名字而不是整张脸时，毛绒款会按尺寸自动放大眼睛
  const plushFace =
    gaze || state === 'checking' || state === 'waiting'
      ? face
      : (look.expression as ExpressionId | undefined)

  const badge = badgeFor(state, size)
  const ring = size > SMALL && (state === 'running' || state === 'stuck') ? state : null
  // 环的大小固定，列表里才对得齐；身体缩进环里，四周至少留出一个环宽
  const inside = size / 2 + ringPad(size) - ringWidth(size) * 2
  const fit = ring ? Math.min(1, inside / (reachOf(shape, offsetX, offsetY) * unit)) : 1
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
          willChange: moving ? 'transform' : undefined,
          transform: fit < 1 ? `scale(${fit.toFixed(3)})` : undefined,
          transformOrigin: `${canvas / 2 + offsetX * unit}px ${canvas / 2 + offsetY * unit}px`,
          transition: reduced ? undefined : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)'
        }}
      >
        {flat ? (
          <Flat
            shape={shape as ShapeId}
            color={ink}
            expression={face}
            state={flatState}
            paper="var(--bot-paper, var(--canvas, #fff))"
            size={canvas}
            frozenAt={moving ? undefined : STILL_AT}
            fps={30}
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
              state={plushState}
              size={canvas}
              frozenAt={moving ? undefined : STILL_AT}
              fps={30}
              style={{ position: 'relative', display: 'block', overflow: 'visible' }}
            />
          </>
        )}
      </span>

      <AnimatePresence initial={false}>
        {ring && (
          <motion.span
            key={ring}
            {...enter}
            transition={timing}
            style={{
              position: 'absolute',
              inset: -ringPad(size),
              display: 'grid',
              placeItems: 'center',
              pointerEvents: 'none'
            }}
          >
            <Spin on={moving && ring === 'running'}>
              <Ring size={size} dashed={ring === 'stuck'} />
            </Spin>
          </motion.span>
        )}
        {badge && (
          <motion.span
            key={badge.glyph}
            {...enter}
            transition={timing}
            style={{
              ...corner(0.86, 0.86, badgeSize),
              background: badge.background,
              color: badge.color,
              boxShadow: '0 0 0 1px light-dark(rgb(0 0 0 / 0.16), rgb(255 255 255 / 0.2))'
            }}
          >
            <Spin on={moving && badge.glyph === 'spin'}>
              <GlyphIcon glyph={badge.glyph} size={Math.round(badgeSize * 0.7)} on={moving} />
            </Spin>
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
