// 助手标记 —— 全局唯一的助手形象（设计方案 8.2）。「今天」页顶部、任务行、托盘、迷你窗、事项页都用它。
//
// 结构：标记框（frame）恒等于 size，头像在框里；环、角标、圆点画在框外的绝对定位层里，各自进出。
// 换状态时标记框的位置和大小不变，周围的布局不会抖。有环时身体缩进环里（markBodyScale）。
//
// 动效只动 transform 和 opacity。时长取自动效环境，循环时长来自环境的 mark 参数。
//
// 循环：缺省（动效环境的 markLoop 为 claim）全页最多一个标记在循环（三个点、转动、摆动），由 useMarkLoopClaim 认领；
// 没认领到的按静帧渲染。只有查看中、执行中、写稿中三个状态参与认领。
// markLoop 为 manual（原型、演示页）时不认领：没有 still、没有减少动效、状态是那三个之一的标记都循环，
// 「同一时刻只有一处在动」由调用方自己用 still 管。
// 头像自己的动画（alive）：默认静态，显式传 alive 才动；still、减少动效时不动。
// 减少动效：所有运动去掉，只剩 120 ms 的淡入淡出；八种状态靠形状区分：
// 无 / 三个点 / 缺一段的环 / 笔 / 圆点 / 勾 / 虚线环 / 感叹号。
//
// 另有两个导出给头像不由这里画的位点（聊天的回合头像行）：MarkIndicator 只画指示层，MarkLabelSwap 是换句的壳。

import { memo, useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion, useAnimationControls, type Transition } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { assistantAppearance } from '@shared/components/agents/agentAvatarIdentity'
import { avatarShellClass } from '@shared/components/agents/avatarShell'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { useMarkLoopClaim } from './claims'
import { markBodyScale, markGeometry, type MarkGeometry } from './mark-geometry'
import { LOOP_STATES, RING_STATES } from './mark-states'
import { useSharedMotion, type SharedMotion } from './motion-env'
import type { AssistantMarkProps, AssistantState } from './types'

// 相对 morph 令牌时长的手调倍数
const POP_DURATION_RATIO = 1.7
const BUMP_DURATION_RATIO = 1.4

function labelTextClass(size: number): string {
  if (size <= 16) return 'text-micro'
  if (size <= 22) return 'text-meta'
  return size <= 32 ? 'text-body' : 'text-lead'
}

// ── 环和角标 ────────────────────────────────────────────────────────────

/** 弧长占整圈的比例：执行中的环缺一段 */
const RING_ARC = 0.72

function Ring({
  g,
  dashed,
  spinning
}: {
  g: MarkGeometry
  dashed: boolean
  spinning: boolean
}): React.JSX.Element {
  const c = g.ringR + g.ringWidth / 2
  const around = 2 * Math.PI * g.ringR
  const dash = around / (g.ringR < 25 ? 20 : 36)
  return (
    <svg
      width={c * 2}
      height={c * 2}
      viewBox={`0 0 ${c * 2} ${c * 2}`}
      fill="none"
      // 边长不是整数，不放开会把外沿裁掉一条
      className="overflow-visible"
    >
      <g className="aa-spin" data-on={spinning ? 'true' : 'false'}>
        <circle
          cx={c}
          cy={c}
          r={g.ringR}
          stroke={dashed ? 'rgb(var(--ink-fg-3))' : 'rgb(var(--ink-fg-2))'}
          strokeWidth={g.ringWidth}
          strokeLinecap="round"
          strokeDasharray={
            dashed ? `${dash} ${dash}` : `${around * RING_ARC} ${around * (1 - RING_ARC)}`
          }
        />
      </g>
    </svg>
  )
}

type Glyph = 'dots' | 'spin' | 'pen' | 'check' | 'pause' | 'bang'

/** 右下角标画什么；执行中和卡住有环时不再画角标 */
function badgeGlyph(state: AssistantState, ring: boolean): Glyph | null {
  switch (state) {
    case 'checking':
      return 'dots'
    case 'running':
      return ring ? null : 'spin'
    case 'drafting':
      return 'pen'
    case 'done':
      return 'check'
    case 'stuck':
      return ring ? null : 'pause'
    case 'error':
      return 'bang'
    default:
      return null
  }
}

function GlyphIcon({
  glyph,
  size,
  looping
}: {
  glyph: Glyph
  size: number
  looping: boolean
}): React.JSX.Element {
  const on = looping ? 'true' : 'false'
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
      {glyph === 'dots' && (
        <g className="aa-dots" data-on={on} strokeWidth={2.6}>
          <path d="M1.5 6h.01" />
          <path d="M6 6h.01" />
          <path d="M10.5 6h.01" />
        </g>
      )}
      {glyph === 'spin' && (
        <g className="aa-spin" data-on={on}>
          {/* 看不见的整圆把包围盒撑成正方形，弧才会绕圆心转 */}
          <circle cx={6} cy={6} r={4.5} stroke="none" />
          <path d="M10.5 6A4.5 4.5 0 1 1 6 1.5" />
        </g>
      )}
      {glyph === 'pen' && (
        <path d="M1.6 10.4 2.3 7.4 8 1.7a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L4.6 9.7Z" />
      )}
      {glyph === 'check' && <path d="M2 6.4 4.8 9 10 3.2" />}
      {glyph === 'pause' && <path d="M4 2.5v7M8 2.5v7" />}
      {glyph === 'bang' && <path d="M6 2v4.6M6 9.8h.01" strokeWidth={2.4} />}
    </svg>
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
  size?: number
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

/** 转动和三个点的周期：按动效环境算好，写成内联变量交给样式 */
function loopPeriodVars(m: SharedMotion): React.CSSProperties {
  return {
    '--aa-spin-period': `${m.ms(m.mark.spinPeriod)}ms`,
    '--aa-breathe-period': `${m.ms(m.mark.breathePeriod)}ms`
  } as React.CSSProperties
}

/**
 * 指示层本身：环、右下的角标、右上「等我」的圆点，都是绝对定位、画在标记框外面。各自进出，互不变形。
 * 父元素要是 position: relative、宽高等于 size 的框，并且在带 aa-root 的元素里（循环周期和挖空色由它给）。
 */
function MarkOverlay({
  size,
  visual,
  looping,
  ringless = false,
  count
}: {
  size: number
  visual: AssistantState
  looping: boolean
  /** 头像是图片时不画环：图片铺满方框，环会压在四角上。改用角标 */
  ringless?: boolean
  count?: number
}): React.JSX.Element {
  const m = useSharedMotion()
  const reduced = m.reduced
  const g = markGeometry(size)
  const ring = g.hasRing && !ringless && RING_STATES.has(visual)
  const glyph = badgeGlyph(visual, ring)
  const showCount = g.capH > 0 && count !== undefined && count > 0

  // 计数变化：胶囊跳一下
  const bump = useAnimationControls()
  const lastCount = useRef(count)
  useEffect(() => {
    const prev = lastCount.current
    lastCount.current = count
    if (reduced || visual !== 'waiting' || !showCount || prev === undefined || prev === count)
      return
    void bump.start({
      scale: [1, 1.18, 1],
      transition: {
        ...m.tween(m.tokens.morph.duration * BUMP_DURATION_RATIO, { ease: 'out' }),
        times: [0, 0.4, 1]
      }
    })
  }, [count, showCount, visual, reduced, bump, m])

  const hidden = reduced ? { opacity: 0 } : { opacity: 0, scale: 0.6 }
  const shown = reduced ? { opacity: 1 } : { opacity: 1, scale: 1 }
  const timing = reduced ? m.fade : m.tween('morph', { ease: 'out' })
  const popping = !reduced && m.mark.popScale > 1
  const popDuration = m.tokens.morph.duration * POP_DURATION_RATIO

  const countText = count !== undefined && count > 99 ? '99+' : String(count ?? '')
  const dotH = showCount ? g.capH : g.dot.size

  return (
    <AnimatePresence initial={false}>
      {ring ? (
        <motion.span
          key={`ring-${visual}`}
          className="pointer-events-none absolute grid place-items-center"
          style={{ inset: -g.pad }}
          initial={hidden}
          animate={shown}
          exit={hidden}
          transition={timing}
          data-aa-ring={visual}
        >
          <Ring g={g} dashed={visual === 'stuck'} spinning={looping && visual === 'running'} />
        </motion.span>
      ) : null}
      {glyph !== null ? (
        <motion.span
          key={`badge-${glyph}`}
          className={cn(
            'pointer-events-none absolute grid place-items-center rounded-full',
            glyph === 'bang' ? 'bg-fail' : 'text-ink-fg'
          )}
          style={{
            left: g.badge.x - g.badge.size / 2,
            top: g.badge.y - g.badge.size / 2,
            width: g.badge.size,
            height: g.badge.size,
            boxShadow: '0 0 0 1px rgb(var(--ink-fg) / 0.18)',
            ...(glyph === 'bang'
              ? { color: 'var(--aa-cutout-c)' }
              : { background: 'var(--aa-cutout-c)' })
          }}
          initial={hidden}
          animate={shown}
          exit={hidden}
          transition={timing}
          data-aa-badge={glyph}
        >
          <GlyphIcon glyph={glyph} size={Math.round(g.badge.size * 0.7)} looping={looping} />
        </motion.span>
      ) : null}
      {visual === 'waiting' ? (
        <motion.span
          key="dot"
          className="pointer-events-none absolute"
          style={{ left: g.dot.x, top: g.dot.y }}
          initial={hidden}
          // 弹一次（先冲过头，再落回 1），然后静止
          animate={popping ? { opacity: 1, scale: [0.6, m.mark.popScale, 1] } : shown}
          exit={hidden}
          transition={
            popping
              ? {
                  default: timing,
                  scale: { ...m.tween(popDuration, { ease: 'out' }), times: [0, 0.55, 1] }
                }
              : timing
          }
        >
          <motion.span
            className="absolute left-0 top-0 grid place-items-center rounded-full bg-coral/100 font-semibold tabular-nums text-accent-fg"
            style={{
              // 位置用 motion 的 x / y：计数变化时它还要在同一个元素上做缩放
              x: '-50%',
              y: '-50%',
              minWidth: dotH,
              height: dotH,
              padding: showCount ? `0 ${Math.round(g.capH * 0.28)}px` : 0,
              fontSize: g.capFont,
              lineHeight: 1,
              boxShadow: `0 0 0 ${g.halo}px var(--aa-cutout-c)`
            }}
            initial={false}
            animate={bump}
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
      ) : null}
    </AnimatePresence>
  )
}

export interface MarkIndicatorProps {
  state: AssistantState
  size: number
  /** 头像是图片：执行中和卡住用角标，不画环 */
  ringless?: boolean
}

/**
 * 只有指示层的标记：环、角标和「等我」的圆点，不画头像，不带文字。
 * 给头像由调用方自己画的位点用（聊天的回合头像行：头像有自己的动画和庆祝时序）。
 * 它铺满父元素，父元素要是 position: relative、宽高等于 size 的框。指示画在框外，
 * 所以只能挂在头像外壳的兄弟层，不能放进带 overflow-hidden 的外壳里。
 * 循环和 AssistantMark 用同一个认领，全页最多一个在动。纯装饰，没有无障碍名称：状态由旁边的文字或卡片说明。
 * 包了 memo：聊天流式输出时父行每个增量都重渲染，这里只有状态变了才需要动。
 */
export const MarkIndicator = memo(function MarkIndicator({
  state,
  size,
  ringless
}: MarkIndicatorProps): React.JSX.Element {
  const m = useSharedMotion()
  const loop = useMarkLoop(state, false)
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
      <MarkOverlay size={size} visual={state} looping={loop} ringless={ringless} />
    </span>
  )
})

// ── 主组件 ──────────────────────────────────────────────────────────────

export function AssistantMark({
  state,
  size,
  look,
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
  const loop = useMarkLoop(visual, still)

  const { look: ownLook, imageSrc } = assistantAppearance(useAssistantIdentity().avatar)
  const image = look ? undefined : imageSrc
  const shown = look ?? ownLook

  // 头像自己的动画：显式 alive 才开；查看中、执行中、写稿中要正在循环，其余状态不需要认领
  const avatarAnimated = alive && !still && !reduced && (LOOP_STATES.has(visual) ? loop : true)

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
          {image ? (
            <span className={avatarShellClass(size)} style={{ width: size, height: size }}>
              <img src={image} alt="" draggable={false} className="h-full w-full object-cover" />
            </span>
          ) : (
            <BotAvatar
              look={shown}
              size={size}
              state={visual}
              bodyScale={markBodyScale(visual, shown.shape, size)}
              animated={avatarAnimated}
            />
          )}
        </motion.span>

        <MarkOverlay
          size={size}
          visual={visual}
          looping={loop}
          ringless={image !== undefined}
          count={count}
        />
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
