// 助手标记 —— 全局唯一的助手形象（spec §8.2）。「今天」页顶部、任务行、托盘、迷你窗都用它。
//
// 结构：标记框（frame）恒等于 size，BotAvatar 在框里；环、角标都画在框外的绝对定位覆盖层里。
// 所有层常驻挂载，状态切换只是改每一层的目标姿态，所以环与角标之间能真正「变形」，而不是淡入淡出换元素：
//   环收成点   环整体缩小并平移到右上角，同时淡出；点在交接延迟后弹出（只弹一次）。
//   点展成勾   点放大成勾徽标（同一个位置，同一个中心），勾随后描出来。
//   环 ↔ 虚线  弧停住（暂停在原处）并淡出，虚线环淡入。
// 换状态时标记框的位置和大小不变，周围的布局不会抖。
//
// 动效只动 transform 和 opacity。例外：勾的描线用 pathLength（和 StepIcon 一样，只重绘不触发布局）。
// 时长和弹簧：位置/缩放走 swap 弹簧，透明度走 morph 补间，循环时长来自 knobs.ts。
//
// 减少动效：所有运动去掉（环不转、不呼吸，不眨眼，不摆动，不弹，不位移），只剩 120 ms 的淡入淡出；
// 八种状态靠形状区分：无 / 细环 / 粗弧 / 笔 / 圆点 / 勾 / 虚线环 / 警示三角。

import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useAnimationControls } from 'motion/react'

import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { POOLS, type BotState } from '@shared/bot-avatar/states'
import { cn } from '@shared/lib/cn'

import { useKnobs, useLabMotion, useLabSequence } from '../../lab'
import { markGeometry, type MarkGeometry } from './geometry'
import { markKnobs } from './knobs'
import {
  ASSISTANT_STATE_NAME,
  ASSISTANT_TO_BOT,
  BADGE_OF,
  RING_STATES,
  type AssistantMarkSize,
  type AssistantState
} from './states'
import './assistant-mark.css'

// 原有导出继续从这个文件出，别的任务可能直接 import './AssistantMark'
export {
  ASSISTANT_STATES,
  ASSISTANT_STATE_NAME,
  ASSISTANT_STATE_LABEL,
  ASSISTANT_TO_BOT,
  assistantLabel
} from './states'
export type { AssistantMarkSize, AssistantState } from './states'

export interface AssistantMarkProps {
  state: AssistantState
  /** 标记边长，缺省 22 */
  size?: AssistantMarkSize
  /** 配套文案，显示在标记右侧，换文案时旧句上移淡出、新句上移淡入 */
  label?: string
  /** 计数（例如等我的决策数）。waiting 时显示在圆点里；size 16 时只显示圆点 */
  count?: number
  /** 打开 BotAvatar 的动画档（引擎 + 眨眼 + 微动）。同屏只给 2 到 4 处用，缺省关 */
  alive?: boolean
  className?: string

  // ── 以下是新增的可选项，缺省值都保持基础版的行为 ──
  /**
   * 静帧：不播任何循环（转动、呼吸、摆动、眨眼），状态切换的过渡仍然播。
   * 列表里很多标记同屏时用：同一时刻只让一处在循环（spec §8.1）。缺省 false。
   */
  still?: boolean
  /**
   * 「完成」播完后自己回到休息：勾画完、停留 doneHold（旋钮）之后，勾收回、标记变回休息的样子，
   * 并调用 onRest。缺省 false：停在「完成」，由调用方决定什么时候切走（基础版的行为）。
   */
  autoRest?: boolean
  /** autoRest 触发的回调：此时调用方可以把自己的 state 也切回 resting */
  onRest?: () => void
}

// ── 角标上每个形状的尺寸 ────────────────────────────────────────────────

const HALO_STYLE = (): React.CSSProperties => ({ fill: 'var(--am-cutout-c)' })

/** 单个姿态：motion 的 animate 目标 */
type Pose = {
  opacity: number
  scale: number
  x?: number
  y?: number
}

const ON: Pose = { opacity: 1, scale: 1 }

function labelTextClass(size: AssistantMarkSize): string {
  return size === 16
    ? 'text-micro'
    : size === 22
      ? 'text-meta'
      : size === 32
        ? 'text-body'
        : 'text-lead'
}

// ── 环 ──────────────────────────────────────────────────────────────────

/** 环关掉时落在哪里：目标状态有角标就收到角标位置，否则向中心收一点 */
function ringOff(g: MarkGeometry, target: AssistantState, reduced: boolean): Required<Pose> {
  if (reduced) return { opacity: 0, scale: 1, x: 0, y: 0 }
  if (BADGE_OF[target]) {
    return { opacity: 0, scale: Math.max(0.1, g.dotD / 2 / g.ringR), x: g.so, y: -g.so }
  }
  return { opacity: 0, scale: 0.86, x: 0, y: 0 }
}

/** 几何 + 与上一个状态有关的两个延迟 */
type MarkG = MarkGeometry & { handoffMs: number; enterDelay: number }

function Ring({
  g,
  visual,
  from,
  reduced,
  tSpring,
  tFade
}: {
  g: MarkG
  visual: AssistantState
  from: AssistantState
  reduced: boolean
  tSpring: (delay?: number) => object
  tFade: (delay?: number) => object
}): React.JSX.Element {
  const on = RING_STATES.has(visual)
  const circumference = 2 * Math.PI * g.ringR
  const arcLen = circumference * 0.3
  const dashCount = Math.max(8, Math.round(circumference / (g.stroke * 3.1)))
  const dashCycle = circumference / dashCount
  const target: Required<Pose> = on
    ? { opacity: 1, scale: 1, x: 0, y: 0 }
    : ringOff(g, visual, reduced)
  // 从不同的状态进来，环的运动不一样：从角标展开（点展成环）时间稍晚一点，让点先让位
  void from
  const common = { fill: 'none', vectorEffect: 'non-scaling-stroke' as const }
  return (
    <motion.g
      initial={false}
      animate={target}
      transition={reduced ? tFade() : { default: tSpring(), opacity: tFade() }}
      style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
    >
      {/* 查看中：细环，呼吸（CSS） */}
      <motion.g
        initial={false}
        animate={{ opacity: visual === 'checking' ? 1 : visual === 'running' ? 0.28 : 0 }}
        transition={tFade()}
      >
        <g className="am-breathe">
          <circle
            {...common}
            r={g.ringR}
            stroke="rgb(var(--c-accent))"
            strokeOpacity={0.85}
            strokeWidth={g.stroke}
          />
        </g>
      </motion.g>
      {/* 执行中：一道弧转动（CSS）。底环在上面那层里（running 时淡淡的一圈） */}
      <motion.g
        initial={false}
        animate={{ opacity: visual === 'running' ? 1 : 0 }}
        transition={tFade()}
      >
        <g className="am-spin">
          <circle
            {...common}
            r={g.ringR}
            stroke="rgb(var(--c-accent))"
            strokeWidth={g.stroke}
            strokeLinecap="round"
            strokeDasharray={`${arcLen} ${circumference}`}
          />
        </g>
      </motion.g>
      {/* 卡住：虚线环，不动 */}
      <motion.g
        initial={false}
        animate={{ opacity: visual === 'stuck' ? 1 : 0 }}
        transition={tFade()}
      >
        <circle
          {...common}
          r={g.ringR}
          stroke="rgb(var(--ink-fg-2))"
          strokeWidth={g.stroke}
          strokeLinecap="butt"
          strokeDasharray={`${dashCycle * 0.56} ${dashCycle * 0.44}`}
        />
      </motion.g>
    </motion.g>
  )
}

// ── 角标：勾、警示、笔（圆点在 HTML 层，因为要放计数） ─────────────────────

function CheckBadge({
  g,
  visual,
  from,
  reduced,
  tSpring,
  tFade,
  tQuick,
  tSec
}: {
  g: MarkG
  visual: AssistantState
  from: AssistantState
  reduced: boolean
  tSpring: (delay?: number) => object
  tFade: (delay?: number) => object
  tQuick: (delay?: number) => object
  /** 1× 毫秒 → 当前速度下的秒 */
  tSec: (ms: number) => number
}): React.JSX.Element {
  const on = visual === 'done'
  const fromRing = RING_STATES.has(from)
  const fromDot = from === 'waiting'
  const r = g.checkD / 2
  const k = g.checkD / 10
  // 进来：从环收成的点变成的（延迟由 handoff 给），或由等我的点放大而来（不延迟）
  const delay = on && fromRing ? g.handoffMs : 0
  const offScale = reduced ? 1 : visual === 'waiting' ? g.dotD / g.checkD : 0.5
  return (
    <motion.g
      initial={false}
      animate={on ? ON : { opacity: 0, scale: offScale }}
      transition={
        reduced
          ? tFade()
          : {
              default: tSpring(on ? delay : 0),
              // 和圆点交接时透明度要快：两个半透明的色块叠着变会发脏，换色靠缩放里完成
              opacity: on || visual === 'waiting' ? tQuick(on ? delay : 0) : tFade()
            }
      }
      style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
    >
      <circle r={r + g.halo} style={HALO_STYLE()} />
      <circle r={r} fill="rgb(var(--c-ok))" />
      <g transform={`scale(${k})`}>
        <motion.path
          d="M-2.4 0.2 L-0.6 2.1 L2.7 -1.9"
          fill="none"
          stroke="rgb(var(--ink-0))"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={false}
          // 圆头线帽在长度为 0 时也会画出一个点，所以描线开始的那一刻才让它显形
          animate={{ pathLength: on ? 1 : 0, opacity: on ? 1 : 0 }}
          transition={
            reduced
              ? { duration: 0 }
              : on
                ? {
                    pathLength: tFade(delay + (fromDot ? 40 : 90)),
                    opacity: { duration: 0, delay: tSec(delay + (fromDot ? 40 : 90) + 24) }
                  }
                : { duration: 0, delay: tSec(120) }
          }
        />
      </g>
    </motion.g>
  )
}

function WarnBadge({
  g,
  visual,
  reduced,
  tSpring,
  tFade
}: {
  g: MarkG
  visual: AssistantState
  from: AssistantState
  reduced: boolean
  tSpring: (delay?: number) => object
  tFade: (delay?: number) => object
}): React.JSX.Element {
  const on = visual === 'error'
  const delay = on ? g.enterDelay : 0
  // 单位坐标：三角形约 10 宽；线宽 1.7 的圆角连接给它圆润的角
  const k = g.warnW / 10.4
  const tri = 'M0 -4.3 L4.4 3.2 L-4.4 3.2 Z'
  return (
    <motion.g
      initial={false}
      animate={on ? ON : { opacity: 0, scale: reduced ? 1 : 0.5 }}
      transition={reduced ? tFade() : { default: tSpring(delay), opacity: tFade(delay) }}
      style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
    >
      <g transform={`translate(0 0.4) scale(${k})`}>
        <path
          d={tri}
          style={{ fill: 'var(--am-cutout-c)', stroke: 'var(--am-cutout-c)' }}
          strokeWidth={1.7 + (2 * g.halo) / k}
          strokeLinejoin="round"
        />
        <path
          d={tri}
          fill="rgb(var(--c-fail))"
          stroke="rgb(var(--c-fail))"
          strokeWidth={1.7}
          strokeLinejoin="round"
        />
        {/* 感叹号：竖条 + 点，用挖空色画 */}
        <path
          d="M0 -1.6 L0 0.9"
          stroke="var(--am-cutout-c)"
          strokeWidth={1.5}
          strokeLinecap="round"
          fill="none"
        />
        <circle cx={0} cy={2.2} r={0.85} style={{ fill: 'var(--am-cutout-c)' }} />
      </g>
    </motion.g>
  )
}

function PenBadge({
  g,
  visual,
  reduced,
  tSpring,
  tFade
}: {
  g: MarkG
  visual: AssistantState
  from: AssistantState
  reduced: boolean
  tSpring: (delay?: number) => object
  tFade: (delay?: number) => object
}): React.JSX.Element {
  const on = visual === 'drafting'
  const delay = on ? g.enterDelay : 0
  const k = g.checkD / 10.6
  return (
    <motion.g
      initial={false}
      animate={on ? ON : { opacity: 0, scale: reduced ? 1 : 0.5 }}
      transition={reduced ? tFade() : { default: tSpring(delay), opacity: tFade(delay) }}
      style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
    >
      <g transform={`scale(${k})`}>
        {/* 笔杆：一道斜线，下端是笔尖 */}
        <path
          d="M-2.6 2.6 L2.6 -2.6"
          stroke="var(--am-cutout-c)"
          strokeWidth={3.6 + (2 * g.halo) / k}
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M-2.3 2.3 L2.8 -2.8"
          stroke="rgb(var(--c-ai))"
          strokeWidth={3.6}
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M-3.9 3.9 L-2.3 2.3"
          stroke="rgb(var(--ink-fg-2))"
          strokeWidth={1.6}
          strokeLinecap="round"
          fill="none"
        />
      </g>
    </motion.g>
  )
}

// ── 配套文案：换句时旧句上移淡出、新句上移淡入 ────────────────────────────

export interface MarkLabelProps {
  text: string
  /** 字号跟着标记尺寸走，缺省 22 */
  size?: AssistantMarkSize
  /** normal 次要色；strong 主色（等我）；fail 失败色（出错） */
  tone?: 'normal' | 'strong' | 'fail'
  className?: string
}

/** 标记右侧的一行文案，也可单独用在任务行的「当前步骤」上（上移 6 px 交替，减少动效时只淡入淡出） */
export function MarkLabel({ text, size = 22, tone = 'normal', className }: MarkLabelProps): React.JSX.Element {
  const m = useLabMotion()
  return (
    <span className={cn('relative inline-grid min-w-0 overflow-hidden', labelTextClass(size), className)}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className={cn(
            'truncate',
            tone === 'fail' ? 'text-fail' : tone === 'strong' ? 'text-ink-fg' : 'text-ink-fg-2'
          )}
          initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
          transition={m.reduced ? m.fade : m.spring('swap')}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

// ── 主组件 ──────────────────────────────────────────────────────────────

export function AssistantMark({
  state,
  size = 22,
  label,
  count,
  alive = false,
  className,
  still = false,
  autoRest = false,
  onRest
}: AssistantMarkProps): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(markKnobs)
  const seq = useLabSequence()
  const reduced = m.reduced

  // 「完成」自己回到休息：visual 是实际画出来的状态
  const [rested, setRested] = useState(false)
  const onRestRef = useRef(onRest)
  onRestRef.current = onRest
  useEffect(() => {
    if (state !== 'done') {
      setRested(false)
      return
    }
    if (!autoRest) return
    return seq.after(k.doneHold, () => {
      setRested(true)
      onRestRef.current?.()
    })
  }, [state, autoRest, k.doneHold, seq])
  const visual: AssistantState = state === 'done' && rested ? 'resting' : state

  // 上一个画出来的状态（环收成点、点展成勾要知道从哪里来）。
  // 用「渲染期间派生 state」记住：visual 变了才更新，之后无论重渲染多少次，from 都稳定，
  // 否则一次无关的重渲染会把正在播的弹出动画的目标改回终态，弹出就被吃掉了。
  const [track, setTrack] = useState<{ visual: AssistantState; from: AssistantState }>({
    visual,
    from: visual
  })
  if (track.visual !== visual) setTrack({ visual, from: track.visual })
  const from = track.visual === visual ? track.from : track.visual

  const g = markGeometry(size)
  const geo: MarkG = {
    ...g,
    handoffMs: k.handoff,
    enterDelay: RING_STATES.has(from) ? k.handoff : 0
  }

  const loop = !reduced && !still
  const showCount = visual === 'waiting' && count !== undefined && count > 0 && size > 16

  // 减少动效、静帧：BotAvatar 静态档仍会眨眼。换成一个不眨眼的 state（BLINK 为 null 的 'orbit'），
  // 再用 expressionIndex 指回原状态的池首表情：脸不变、不眨眼。
  const bot = ASSISTANT_TO_BOT[visual]
  const frozen = !loop
  const avatarState: BotState = frozen ? 'orbit' : bot
  const expressionIndex = frozen ? POOLS[bot][0] : undefined

  const tSpring = (delay = 0): object => m.spring('swap', { delay })
  const tFade = (delay = 0): object => m.tween('morph', { delay })
  const tSec = (ms: number): number => m.ms(ms) / 1000
  const tQuick = (delay = 0): object => m.tween(m.tokens.morph.duration * 0.4, { delay })

  // ── 写稿中：avatar 做几笔小幅横移再回到行首（motion，离开时弹簧回正，不会瞬跳） ──
  const writing = visual === 'drafting' && loop
  const amp = Math.max(0.5, (size * k.writeAmp) / 100)
  const writeAnim = writing
    ? {
        x: [0, amp, -amp * 0.4, amp, -amp * 0.4, amp * 0.9, 0],
        y: [0, -amp * 0.25, 0, -amp * 0.25, 0, -amp * 0.15, 0],
        rotate: [0, 2.6, -1.1, 2.6, -1.1, 2, 0]
      }
    : { x: 0, y: 0, rotate: 0 }
  const writeTransition = writing
    ? {
        ...m.tween(k.writePeriod),
        times: [0, 0.14, 0.27, 0.4, 0.53, 0.68, 1],
        ease: 'easeInOut' as const,
        repeat: Infinity
      }
    : reduced
      ? m.instant
      : m.spring('swap')

  // ── 等我的圆点：弹一次（先放大过冲，再落回 1），然后保持静止 ──
  const dotOn = visual === 'waiting'
  const dotFrom = from
  const popping = dotOn && dotFrom !== 'waiting' && dotFrom !== 'done' && !reduced && k.popScale > 1
  const dotDelay = dotOn && RING_STATES.has(dotFrom) ? k.handoff : 0
  const dotAnimate = useMemo(() => {
    if (dotOn) {
      return popping
        ? { opacity: 1, scale: [0.4, k.popScale, 1] }
        : { opacity: 1, scale: 1 }
    }
    if (reduced) return { opacity: 0, scale: 1 }
    // 变成勾时，点一边放大一边淡出（勾徽标从点的大小长出来）；其余情况缩小淡出
    return visual === 'done'
      ? { opacity: 0, scale: g.checkD / g.dotD }
      : { opacity: 0, scale: 0.4 }
  }, [dotOn, popping, k.popScale, reduced, visual, g.checkD, g.dotD])
  const popDuration = m.tokens.morph.duration * 1.7
  const dotTransition = reduced
    ? m.fade
    : popping
      ? {
          scale: {
            ...m.tween(popDuration, { delay: dotDelay }),
            times: [0, 0.55, 1],
            ease: 'easeOut' as const
          },
          // 圆点不透明得要快：半透明的圆点叠在球体上会发脏，缩放才是「弹」的部分
          opacity: m.tween(m.tokens.morph.duration * 0.4, { delay: dotDelay })
        }
      : {
          default: m.spring('swap', { delay: dotOn ? dotDelay : 0 }),
          opacity: dotOn ? (dotFrom === 'done' ? tQuick(dotDelay) : tFade(dotDelay)) : visual === 'done' ? tQuick() : tFade()
        }

  // 计数变化：胶囊跳一下
  const bump = useAnimationControls()
  const lastCount = useRef(count)
  useEffect(() => {
    const prev = lastCount.current
    lastCount.current = count
    if (reduced || !showCount || prev === undefined || prev === count) return
    void bump.start({
      scale: [1, 1.18, 1],
      transition: { ...m.tween(m.tokens.morph.duration * 1.4), times: [0, 0.4, 1], ease: 'easeOut' }
    })
  }, [count, showCount, reduced, bump, m])

  const box = size + g.pad * 2
  const c = box / 2
  const countText = count !== undefined && count > 99 ? '99+' : String(count ?? '')
  const capW = g.capH
  const slotX = size / 2 + g.so
  const slotY = size / 2 - g.so

  return (
    <span
      className={cn(
        'am-root inline-flex items-center',
        size >= 32 ? 'gap-2.5' : 'gap-1.5',
        className
      )}
      data-reduced={reduced ? 'true' : 'false'}
      data-loop={loop ? 'true' : 'false'}
      data-state={state}
      data-visual={visual}
      style={
        {
          '--am-spin-period': `${k.spinPeriod}ms`,
          '--am-breathe-period': `${k.breathePeriod}ms`
        } as React.CSSProperties
      }
    >
      <span
        className="relative inline-grid shrink-0 place-items-center"
        style={{ width: size, height: size }}
        role="img"
        aria-label={label ?? ASSISTANT_STATE_NAME[state]}
        data-am-frame=""
      >
        <motion.span
          className="inline-grid"
          initial={false}
          animate={writeAnim}
          transition={writeTransition}
          style={{ transformOrigin: '50% 85%' }}
        >
          <BotAvatar
            size={size}
            state={avatarState}
            expressionIndex={expressionIndex}
            animated={alive && loop}
          />
        </motion.span>

        <svg
          width={box}
          height={box}
          viewBox={`0 0 ${box} ${box}`}
          className="pointer-events-none absolute"
          style={{ left: -g.pad, top: -g.pad, overflow: 'visible' }}
          aria-hidden
        >
          <g transform={`translate(${c} ${c})`}>
            <Ring
              g={geo}
              visual={visual}
              from={from}
              reduced={reduced}
              tSpring={tSpring}
              tFade={tFade}
            />
            <g transform={`translate(${g.so} ${-g.so})`}>
              <CheckBadge
 tQuick={tQuick}
 tSec={tSec}
                g={geo}
                visual={visual}
                from={from}
                reduced={reduced}
                tSpring={tSpring}
                tFade={tFade}
              />
              <WarnBadge
                g={geo}
                visual={visual}
                from={from}
                reduced={reduced}
                tSpring={tSpring}
                tFade={tFade}
              />
              <PenBadge
                g={geo}
                visual={visual}
                from={from}
                reduced={reduced}
                tSpring={tSpring}
                tFade={tFade}
              />
            </g>
          </g>
        </svg>

        {/* 等我：强调色圆点（HTML，因为要放计数）。中心与角标位置重合 */}
        <span
          className="pointer-events-none absolute"
          style={{ left: slotX, top: slotY, width: 0, height: 0 }}
        >
          <motion.span
            className="absolute left-0 top-0"
            style={{ x: '-50%', y: '-50%' }}
            initial={false}
            animate={bump}
          >
            <motion.span
              className="grid place-items-center rounded-full bg-coral font-semibold tabular-nums text-accent-fg"
              style={{
                minWidth: showCount ? capW : g.dotD,
                height: showCount ? g.capH : g.dotD,
                padding: showCount ? `0 ${Math.round(g.capH * 0.28)}px` : 0,
                fontSize: g.capFont,
                lineHeight: 1,
                boxShadow: `0 0 0 ${g.halo}px var(--am-cutout-c)`
              }}
              initial={false}
              animate={dotAnimate}
              transition={dotTransition}
              data-am-dot=""
            >
              {showCount ? (
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={countText}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: g.capFont * 0.5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: -g.capFont * 0.5 }}
                    transition={reduced ? m.fade : m.spring('swap')}
                  >
                    {countText}
                  </motion.span>
                </AnimatePresence>
              ) : null}
            </motion.span>
          </motion.span>
        </span>
      </span>

      {label !== undefined ? (
        <MarkLabel text={label} size={size} tone={visual === 'error' ? 'fail' : visual === 'waiting' ? 'strong' : 'normal'} />
      ) : null}
    </span>
  )
}
