// 助手标记 —— 全局唯一的助手形象（设计方案 8.2）。「今天」页顶部、任务行、托盘、迷你窗、事项页都用它。
//
// 结构：标记框（frame）恒等于 size，BotAvatar 在框里；环、角标都画在框外的绝对定位覆盖层里。
// 所有层常驻挂载，状态切换只是改每一层的目标姿态，所以环与角标之间能真正「变形」，而不是淡入淡出换元素：
//   环收成点   环整体缩小并平移到右上角，同时淡出；点在交接延迟后弹出（只弹一次）。
//   点展成勾   点放大成勾徽标（同一个位置，同一个中心），勾随后描出来。
//   环 ↔ 虚线  弧停住（暂停在原处）并淡出，虚线环淡入。
// 换状态时标记框的位置和大小不变，周围的布局不会抖。
//
// 动效只动 transform 和 opacity。例外：勾的描线用 pathLength（和 StepIcon 一样，只重绘不触发布局）。
// 时长和弹簧：位置/缩放走 swap 弹簧，透明度走 morph 补间，循环时长来自环境的 mark 参数。
//
// 循环：缺省（动效环境的 markLoop 为 claim）全页最多一个标记在循环（转动、呼吸、摆动），由 useMarkLoopClaim 认领；
// 没认领到的按静帧渲染。只有查看中、执行中、写稿中三个状态参与认领；其余五个状态没有循环（头像不眨眼）。
// markLoop 为 manual（原型、演示页）时不认领：没有 still、没有减少动效、状态是那三个之一的标记都循环，
// 头像只在 still 或减少动效时冻住，「同一时刻只有一处在动」由调用方自己用 still 管。
// 头像自己的表情（alive）：默认静态，显式传 alive 才动，休息时也会偶尔眨眼；still、减少动效时不动。
// 减少动效：所有运动去掉（环不转、不呼吸，不眨眼，不摆动，不弹，不位移），只剩 120 ms 的淡入淡出；
// 八种状态靠形状区分：无 / 细环 / 粗弧 / 笔 / 圆点 / 勾 / 虚线环 / 警示三角。
//
// 另有两个导出给头像不由这里画的位点（聊天的回合头像行）：MarkIndicator 只画指示层，MarkLabelSwap 是换句的壳。

import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useAnimationControls, type Transition } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { POOLS, type BotState } from '@shared/bot-avatar/states'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { useMarkLoopClaim } from './claims'
import { markGeometry, type MarkGeometry, type MarkGeometrySize } from './mark-geometry'
import { ASSISTANT_TO_BOT, BADGE_OF, LOOP_STATES, RING_STATES } from './mark-states'
import { useSharedMotion, type SharedMotion } from './motion-env'
import type { AssistantMarkProps, AssistantMarkSize, AssistantState } from './types'

// 相对 morph 令牌时长的手调倍数
const POP_DURATION_RATIO = 1.7
const BUMP_DURATION_RATIO = 1.4
const QUICK_FADE_RATIO = 0.4

const HALO_STYLE: React.CSSProperties = { fill: 'var(--aa-cutout-c)' }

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

/** 各层共用的取动效函数 */
interface LayerMotion {
  reduced: boolean
  tSpring: (delay?: number) => Transition
  tFade: (delay?: number) => Transition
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
  reduced,
  tSpring,
  tFade
}: LayerMotion & { g: MarkG; visual: AssistantState }): React.JSX.Element {
  const on = RING_STATES.has(visual)
  const circumference = 2 * Math.PI * g.ringR
  const arcLen = circumference * 0.3
  const dashCount = Math.max(8, Math.round(circumference / (g.stroke * 3.1)))
  const dashCycle = circumference / dashCount
  const target: Required<Pose> = on
    ? { opacity: 1, scale: 1, x: 0, y: 0 }
    : ringOff(g, visual, reduced)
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
        <g className="aa-breathe">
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
        <g className="aa-spin">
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
}: LayerMotion & {
  g: MarkG
  visual: AssistantState
  from: AssistantState
  tQuick: (delay?: number) => Transition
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
  const drawDelay = delay + (fromDot ? 40 : 90)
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
      <circle r={r + g.halo} style={HALO_STYLE} />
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
                    pathLength: tFade(drawDelay),
                    opacity: { duration: 0, delay: tSec(drawDelay + 24) }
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
}: LayerMotion & { g: MarkG; visual: AssistantState }): React.JSX.Element {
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
          style={{ fill: 'var(--aa-cutout-c)', stroke: 'var(--aa-cutout-c)' }}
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
          stroke="var(--aa-cutout-c)"
          strokeWidth={1.5}
          strokeLinecap="round"
          fill="none"
        />
        <circle cx={0} cy={2.2} r={0.85} style={HALO_STYLE} />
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
}: LayerMotion & { g: MarkG; visual: AssistantState }): React.JSX.Element {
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
          stroke="var(--aa-cutout-c)"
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

export interface MarkLabelSwapProps {
  /** 换句的依据：变了就换句。null 表示这一刻没有话，旧句照常离场 */
  swapKey: string | null
  className?: string
  /** 每一句自己的 class（截断、颜色） */
  itemClassName?: string
  children?: React.ReactNode
}

/**
 * 换句的壳：旧句上移淡出、新句上移淡入（上移 6 px，减少动效时只淡入淡出）。
 * MarkLabel 和聊天的回合头像行共用。句子里的组件可以用 useIsPresent 知道自己是不是正在离场。
 */
export function MarkLabelSwap({
  swapKey,
  className,
  itemClassName,
  children
}: MarkLabelSwapProps): React.JSX.Element {
  const m = useSharedMotion()
  return (
    <span className={cn('relative inline-grid min-w-0 overflow-hidden', className)}>
      <AnimatePresence mode="popLayout" initial={false}>
        {swapKey !== null ? (
          <motion.span
            key={swapKey}
            className={itemClassName}
            initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={m.reduced ? m.fade : m.spring('swap')}
          >
            {children}
          </motion.span>
        ) : null}
      </AnimatePresence>
    </span>
  )
}

export interface MarkLabelProps {
  text: string
  /** 字号跟着标记尺寸走，缺省 22 */
  size?: AssistantMarkSize
  /** normal 次要色；strong 主色（等我）；fail 失败色（出错） */
  tone?: 'normal' | 'strong' | 'fail'
  className?: string
}

/** 标记右侧的一行文案，也可单独用在任务行的「当前步骤」上（上移 6 px 交替，减少动效时只淡入淡出） */
export function MarkLabel({
  text,
  size = 22,
  tone = 'normal',
  className
}: MarkLabelProps): React.JSX.Element {
  const base = labelTextClass(size)
  // 16 和 22 的标签落在 text-micro / text-meta：中文界面换成 text-aux；32 和 48 本来就够大
  const swapped = useCjkMonoSwap(base)
  const textCls = base === 'text-micro' || base === 'text-meta' ? swapped : base
  return (
    <MarkLabelSwap
      swapKey={text}
      className={cn(textCls, className)}
      itemClassName={cn(
        'truncate',
        tone === 'fail' ? 'text-fail' : tone === 'strong' ? 'text-ink-fg' : 'text-ink-fg-2'
      )}
    >
      {text}
    </MarkLabelSwap>
  )
}

// ── 指示层：AssistantMark 和 MarkIndicator 共用 ──────────────────────────

/**
 * 循环认领（契约 2.4）：返回这个标记现在是不是在循环。
 * 只有画出来的状态是查看中、执行中、写稿中才认领：休息、等我、完成、卡住、出错没有循环动画，
 * 不能让它们从正在转的标记手里把循环抢走。从别的状态进入这三个状态时认领时刻刷新。
 */
function useMarkLoop(visual: AssistantState, still: boolean): boolean {
  const m = useSharedMotion()
  const claimKey = useId()
  const manual = m.markLoop === 'manual'
  const wantsLoop = !still && !m.reduced && LOOP_STATES.has(visual)
  const claimed = useMarkLoopClaim(claimKey, !manual && wantsLoop)
  return manual ? wantsLoop : claimed
}

/**
 * 上一个画出来的状态（环收成点、点展成勾要知道从哪里来）。
 * 用「渲染期间派生 state」记住：visual 变了才更新，之后无论重渲染多少次，from 都稳定，
 * 否则一次无关的重渲染会把正在播的弹出动画的目标改回终态，弹出就被吃掉了。
 */
function useFromState(visual: AssistantState): AssistantState {
  const [track, setTrack] = useState<{ visual: AssistantState; from: AssistantState }>({
    visual,
    from: visual
  })
  if (track.visual !== visual) setTrack({ visual, from: track.visual })
  return track.visual === visual ? track.from : track.visual
}

/** 转动和呼吸的周期：按动效环境算好，写成内联变量交给样式 */
function loopPeriodVars(m: SharedMotion): React.CSSProperties {
  return {
    '--aa-spin-period': `${m.ms(m.mark.spinPeriod)}ms`,
    '--aa-breathe-period': `${m.ms(m.mark.breathePeriod)}ms`
  } as React.CSSProperties
}

/**
 * 指示层本身：环和角标（SVG）、「等我」的圆点（HTML）两层，都是绝对定位、画在标记框外面。
 * 父元素要是 position: relative、宽高等于 size 的框，并且在带 aa-root 的元素里（循环动画和挖空色由它给）。
 */
function MarkOverlay({
  size,
  visual,
  from,
  count
}: {
  size: MarkGeometrySize
  visual: AssistantState
  from: AssistantState
  count?: number
}): React.JSX.Element {
  const m = useSharedMotion()
  const k = m.mark
  const reduced = m.reduced

  const g = markGeometry(size)
  const geo: MarkG = {
    ...g,
    handoffMs: k.handoff,
    enterDelay: RING_STATES.has(from) ? k.handoff : 0
  }
  const showCount = visual === 'waiting' && count !== undefined && count > 0 && size > 16

  const tSpring = (delay = 0): Transition => m.spring('swap', { delay })
  const tFade = (delay = 0): Transition => m.tween('morph', { delay })
  const tSec = (ms: number): number => m.ms(ms) / 1000
  const tQuick = (delay = 0): Transition =>
    m.tween(m.tokens.morph.duration * QUICK_FADE_RATIO, { delay })

  // ── 等我的圆点：弹一次（先放大过冲，再落回 1），然后保持静止 ──
  const dotOn = visual === 'waiting'
  const dotFrom = from
  const popping = dotOn && dotFrom !== 'waiting' && dotFrom !== 'done' && !reduced && k.popScale > 1
  const dotDelay = dotOn && RING_STATES.has(dotFrom) ? k.handoff : 0
  const dotAnimate = useMemo(() => {
    if (dotOn) {
      return popping ? { opacity: 1, scale: [0.4, k.popScale, 1] } : { opacity: 1, scale: 1 }
    }
    if (reduced) return { opacity: 0, scale: 1 }
    // 变成勾时，点一边放大一边淡出（勾徽标从点的大小长出来）；其余情况缩小淡出
    return visual === 'done' ? { opacity: 0, scale: g.checkD / g.dotD } : { opacity: 0, scale: 0.4 }
  }, [dotOn, popping, k.popScale, reduced, visual, g.checkD, g.dotD])
  const popDuration = m.tokens.morph.duration * POP_DURATION_RATIO
  const dotTransition: Transition = reduced
    ? m.fade
    : popping
      ? {
          scale: {
            ...m.tween(popDuration, { delay: dotDelay, ease: 'out' }),
            times: [0, 0.55, 1]
          },
          // 圆点不透明得要快：半透明的圆点叠在球体上会发脏，缩放才是「弹」的部分
          opacity: m.tween(m.tokens.morph.duration * QUICK_FADE_RATIO, { delay: dotDelay })
        }
      : {
          default: m.spring('swap', { delay: dotOn ? dotDelay : 0 }),
          opacity: dotOn
            ? dotFrom === 'done'
              ? tQuick(dotDelay)
              : tFade(dotDelay)
            : visual === 'done'
              ? tQuick()
              : tFade()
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
      transition: {
        ...m.tween(m.tokens.morph.duration * BUMP_DURATION_RATIO, { ease: 'out' }),
        times: [0, 0.4, 1]
      }
    })
  }, [count, showCount, reduced, bump, m])

  const box = size + g.pad * 2
  const c = box / 2
  const countText = count !== undefined && count > 99 ? '99+' : String(count ?? '')
  const dotH = showCount ? g.capH : g.dotD
  const slotX = size / 2 + g.so
  const slotY = size / 2 - g.so

  return (
    <>
      <svg
        width={box}
        height={box}
        viewBox={`0 0 ${box} ${box}`}
        className="pointer-events-none absolute"
        style={{ left: -g.pad, top: -g.pad, overflow: 'visible' }}
        aria-hidden
      >
        <g transform={`translate(${c} ${c})`}>
          <Ring g={geo} visual={visual} reduced={reduced} tSpring={tSpring} tFade={tFade} />
          <g transform={`translate(${g.so} ${-g.so})`}>
            <CheckBadge
              g={geo}
              visual={visual}
              from={from}
              reduced={reduced}
              tSpring={tSpring}
              tFade={tFade}
              tQuick={tQuick}
              tSec={tSec}
            />
            <WarnBadge g={geo} visual={visual} reduced={reduced} tSpring={tSpring} tFade={tFade} />
            <PenBadge g={geo} visual={visual} reduced={reduced} tSpring={tSpring} tFade={tFade} />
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
            className="grid place-items-center bg-coral/100 font-semibold tabular-nums text-accent-fg"
            style={{
              minWidth: dotH,
              height: dotH,
              // 圆角写成内联值，不用 rounded-full 这个类：圆点常驻挂载，聊天回合头像行有一条测试
              // 按整行的 HTML 查这个类名（头像外壳不许是正圆）
              borderRadius: dotH / 2,
              padding: showCount ? `0 ${Math.round(g.capH * 0.28)}px` : 0,
              fontSize: g.capFont,
              lineHeight: 1,
              boxShadow: `0 0 0 ${g.halo}px var(--aa-cutout-c)`
            }}
            initial={false}
            animate={dotAnimate}
            transition={dotTransition}
            data-aa-dot=""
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
    </>
  )
}

export interface MarkIndicatorProps {
  state: AssistantState
  size: MarkGeometrySize
}

/**
 * 只有指示层的标记：环、勾、警示、笔和「等我」的圆点，不画头像，不带文字。
 * 给头像由调用方自己画的位点用（聊天的回合头像行：头像有自己的外壳、表情引擎和庆祝时序）。
 * 它铺满父元素，父元素要是 position: relative、宽高等于 size 的框。指示画在框外，
 * 所以只能挂在头像外壳的兄弟层，不能放进带 overflow-hidden 的外壳里。
 * 循环和 AssistantMark 用同一个认领，全页最多一个在动。纯装饰，没有无障碍名称：状态由旁边的文字或卡片说明。
 * 包了 memo：聊天流式输出时父行每个增量都重渲染，这里只有状态变了才需要动。
 */
export const MarkIndicator = memo(function MarkIndicator({
  state,
  size
}: MarkIndicatorProps): React.JSX.Element {
  const m = useSharedMotion()
  const loop = useMarkLoop(state, false)
  const from = useFromState(state)
  return (
    <span
      className="aa-root pointer-events-none absolute inset-0"
      aria-hidden
      data-aa-indicator=""
      data-reduced={m.reduced ? 'true' : 'false'}
      data-loop={loop ? 'true' : 'false'}
      data-visual={state}
      style={loopPeriodVars(m)}
    >
      <MarkOverlay size={size} visual={state} from={from} />
    </span>
  )
})

// ── 主组件 ──────────────────────────────────────────────────────────────

export function AssistantMark({
  state,
  size,
  label,
  count,
  still = false,
  alive = false,
  autoRest = false,
  onRest,
  className
}: AssistantMarkProps): React.JSX.Element {
  const { t } = useTranslation()
  const m = useSharedMotion()
  const k = m.mark
  const reduced = m.reduced

  // 「完成」自己回到休息：visual 是实际画出来的状态
  const [rested, setRested] = useState(false)
  if (state !== 'done' && rested) setRested(false)
  const onRestRef = useRef(onRest)
  useEffect(() => {
    onRestRef.current = onRest
  }, [onRest])
  const restMs = m.ms(k.doneHold)
  useEffect(() => {
    if (state !== 'done' || !autoRest) return
    const id = window.setTimeout(() => {
      setRested(true)
      onRestRef.current?.()
    }, restMs)
    return () => window.clearTimeout(id)
  }, [state, autoRest, restMs])
  const visual: AssistantState = state === 'done' && rested ? 'resting' : state
  const manual = m.markLoop === 'manual'
  const loop = useMarkLoop(visual, still)
  const from = useFromState(visual)

  // 头像的表情引擎：显式 alive 才开；查看中、执行中、写稿中要正在循环，其余状态不需要认领
  const avatarAnimated = alive && !still && !reduced && (LOOP_STATES.has(visual) ? loop : true)

  // 减少动效、静帧：BotAvatar 静态档仍会眨眼。换成一个不眨眼的 state（BLINK 为 null 的 'orbit'），
  // 再用 expressionIndex 指回原状态的池首表情：脸不变、不眨眼。
  const bot = ASSISTANT_TO_BOT[visual]
  const frozen = manual ? still || reduced : !loop && !avatarAnimated
  const avatarState: BotState = frozen ? 'orbit' : bot
  const expressionIndex = frozen ? POOLS[bot][0] : undefined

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
  const writeTransition: Transition = writing
    ? {
        ...m.tween(k.writePeriod),
        times: [0, 0.14, 0.27, 0.4, 0.53, 0.68, 1],
        repeat: Infinity
      }
    : reduced
      ? m.instant
      : m.spring('swap')

  return (
    <span
      className={cn(
        'aa-root inline-flex items-center',
        size >= 32 ? 'gap-2.5' : 'gap-1.5',
        className
      )}
      data-reduced={reduced ? 'true' : 'false'}
      data-loop={loop ? 'true' : 'false'}
      data-state={state}
      data-visual={visual}
      style={loopPeriodVars(m)}
    >
      <span
        className="relative inline-grid shrink-0 place-items-center"
        style={{ width: size, height: size }}
        role="img"
        aria-label={label ?? t(`agentActivity.markState.${state}`)}
        data-aa-frame=""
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
            animated={avatarAnimated}
          />
        </motion.span>

        <MarkOverlay size={size} visual={visual} from={from} count={count} />
      </span>

      {label !== undefined ? (
        <MarkLabel
          text={label}
          size={size}
          tone={visual === 'error' ? 'fail' : visual === 'waiting' ? 'strong' : 'normal'}
        />
      ) : null}
    </span>
  )
}
