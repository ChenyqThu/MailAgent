// 助手标记 —— 全局唯一的助手形象（spec §8.2）。「今天」页顶部、任务行、托盘、迷你窗都用它。
//
// 基础版：BotAvatar + 一个区分状态的小指示（环 / 点 / 勾），外加可选文案和计数。
// 标记框的尺寸恒等于 size，指示画在框外的绝对定位层里：换状态、加计数都不挪位置。
// 后续任务会在不破坏 props 的前提下把表现做细（环收成点、点展成勾等变形）。

import { AnimatePresence, motion } from 'motion/react'

import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { POOLS, type BotState, turnStageToBotState } from '@shared/bot-avatar/states'
import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'
import './assistant-mark.css'

/** spec §8.2 的八种状态 */
export type AssistantState =
  | 'resting' // 休息：没有运行，没有待决
  | 'checking' // 查看中：简报、查看、分诊在跑
  | 'running' // 执行中：有步骤在跑
  | 'drafting' // 写稿中：在生成草稿或总结
  | 'waiting' // 等我：有未答的决策卡
  | 'done' // 完成：刚完成一个任务
  | 'stuck' // 卡住：步骤超时没有进展
  | 'error' // 出错：运行失败

export const ASSISTANT_STATES: readonly AssistantState[] = [
  'resting',
  'checking',
  'running',
  'drafting',
  'waiting',
  'done',
  'stuck',
  'error'
]

/** 状态的中文名（给图例、调试面板用；不是配套文案） */
export const ASSISTANT_STATE_NAME: Record<AssistantState, string> = {
  resting: '休息',
  checking: '查看中',
  running: '执行中',
  drafting: '写稿中',
  waiting: '等我',
  done: '完成',
  stuck: '卡住',
  error: '出错'
}

export type AssistantMarkSize = 16 | 22 | 32 | 48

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
}

/**
 * 八种状态 → BotAvatar 的 state。能对上聊天侧 TurnStage 的走 turnStageToBotState，
 * 与聊天里的形象保持一致；「完成」没有对应阶段，用 happy。
 */
export const ASSISTANT_TO_BOT: Record<AssistantState, BotState> = {
  resting: turnStageToBotState('idle'),
  checking: turnStageToBotState('thinking'),
  running: turnStageToBotState('calling-tool'),
  drafting: turnStageToBotState('writing'),
  waiting: turnStageToBotState('awaiting-approval'),
  done: 'happy',
  stuck: turnStageToBotState('stalled'),
  error: turnStageToBotState('error')
}

type Indicator = 'none' | 'breathe' | 'spin' | 'write' | 'wait' | 'check' | 'dash' | 'error'

const INDICATOR: Record<AssistantState, Indicator> = {
  resting: 'none',
  checking: 'breathe',
  running: 'spin',
  drafting: 'write',
  waiting: 'wait',
  done: 'check',
  stuck: 'dash',
  error: 'error'
}

interface Geometry {
  stroke: number
  gap: number
  pad: number
  dot: number
  check: number
}

function geometry(size: number): Geometry {
  const stroke = size <= 16 ? 1.25 : size <= 22 ? 1.5 : size <= 32 ? 1.75 : 2.25
  const gap = size <= 22 ? 1.5 : 2.5
  return {
    stroke,
    gap,
    pad: gap + stroke + 1,
    dot: Math.round(Math.max(6, size * 0.3)),
    check: Math.round(Math.max(9, size * 0.42))
  }
}

const LABEL_TEXT: Record<AssistantMarkSize, string> = {
  16: 'text-micro',
  22: 'text-meta',
  32: 'text-body',
  48: 'text-lead'
}

function Ring({
  size,
  geo,
  kind
}: {
  size: number
  geo: Geometry
  kind: 'breathe' | 'spin' | 'dash' | 'error'
}): React.JSX.Element {
  const box = size + geo.pad * 2
  const c = box / 2
  const r = size / 2 + geo.gap + geo.stroke / 2
  const circumference = 2 * Math.PI * r
  const color =
    kind === 'error'
      ? 'rgb(var(--c-fail))'
      : kind === 'dash'
        ? 'rgb(var(--ink-fg-3))'
        : 'rgb(var(--c-accent))'
  return (
    <svg
      width={box}
      height={box}
      viewBox={`0 0 ${box} ${box}`}
      className="pointer-events-none absolute"
      style={{ left: -geo.pad, top: -geo.pad, overflow: 'visible' }}
      aria-hidden
    >
      {kind === 'spin' ? (
        <>
          {/* 底环很淡：减少动效时弧停住，仍读得出「在执行」 */}
          <circle
            cx={c}
            cy={c}
            r={r}
            fill="none"
            stroke={color}
            strokeOpacity={0.18}
            strokeWidth={geo.stroke}
          />
          <circle
            className="am-spin"
            cx={c}
            cy={c}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={geo.stroke}
            strokeLinecap="round"
            strokeDasharray={`${circumference * 0.28} ${circumference}`}
          />
        </>
      ) : (
        <circle
          className={kind === 'breathe' ? 'am-breathe' : undefined}
          cx={c}
          cy={c}
          r={r}
          fill="none"
          stroke={color}
          strokeOpacity={kind === 'breathe' ? 0.6 : 1}
          strokeWidth={geo.stroke}
          strokeDasharray={
            kind === 'dash'
              ? `${Math.max(1.5, geo.stroke * 1.6)} ${Math.max(2, geo.stroke * 1.8)}`
              : undefined
          }
        />
      )}
    </svg>
  )
}

export function AssistantMark({
  state,
  size = 22,
  label,
  count,
  alive = false,
  className
}: AssistantMarkProps): React.JSX.Element {
  const m = useLabMotion()
  const geo = geometry(size)
  const indicator = INDICATOR[state]
  const bot = ASSISTANT_TO_BOT[state]
  const showCount = state === 'waiting' && count !== undefined && count > 0 && size > 16

  // 减少动效：BotAvatar 的静态档仍会眨眼（它只看系统设置）。换成一个不眨眼的 state
  // （BLINK 为 null 的 'orbit'），再用 expressionIndex 指回原状态的池首表情：脸不变、不眨眼。
  const avatarState: BotState = m.reduced ? 'orbit' : bot
  const expressionIndex = m.reduced ? POOLS[bot][0] : undefined

  const enter = m.reduced ? { opacity: 0 } : { opacity: 0, scale: 0.6 }
  const swapT = m.reduced ? m.fade : m.spring('swap')

  return (
    <span
      className={cn(
        'am-root inline-flex items-center',
        size >= 32 ? 'gap-2.5' : 'gap-1.5',
        className
      )}
      data-reduced={m.reduced ? 'true' : 'false'}
      data-state={state}
    >
      <span
        className="relative inline-grid shrink-0 place-items-center"
        style={{ width: size, height: size }}
        role="img"
        aria-label={label ?? ASSISTANT_STATE_NAME[state]}
      >
        <span className={cn('inline-grid', state === 'drafting' && 'am-write')}>
          <BotAvatar
            size={size}
            state={avatarState}
            expressionIndex={expressionIndex}
            animated={alive && !m.reduced}
          />
        </span>

        <AnimatePresence initial={false}>
          {indicator === 'breathe' ||
          indicator === 'spin' ||
          indicator === 'dash' ||
          indicator === 'error' ? (
            <motion.span
              key={indicator}
              className="pointer-events-none absolute inset-0"
              initial={enter}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('morph') }}
              transition={swapT}
            >
              <Ring size={size} geo={geo} kind={indicator} />
            </motion.span>
          ) : null}

          {indicator === 'wait' ? (
            // 等我：强调色圆点弹一次后静止（不持续闪烁）
            <motion.span
              key="wait"
              className="pointer-events-none absolute grid place-items-center rounded-full bg-coral font-semibold tabular-nums text-accent-fg"
              style={{
                minWidth: showCount ? geo.dot + 5 : geo.dot,
                height: showCount ? geo.dot + 5 : geo.dot,
                right: -geo.dot * 0.35,
                top: -geo.dot * 0.35,
                padding: showCount ? '0 3px' : 0,
                fontSize: Math.max(9, Math.round(geo.dot * 0.95)),
                lineHeight: 1,
                boxShadow: '0 0 0 1.5px var(--am-cutout, rgb(var(--ink-0)))'
              }}
              initial={enter}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('morph') }}
              transition={swapT}
            >
              {showCount ? (
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={count}
                    initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={swapT}
                  >
                    {count}
                  </motion.span>
                </AnimatePresence>
              ) : null}
            </motion.span>
          ) : null}

          {indicator === 'check' ? (
            // 完成：勾画一次；之后由调用方切回 resting
            <motion.span
              key="check"
              className="pointer-events-none absolute grid place-items-center rounded-full bg-ok"
              style={{
                width: geo.check,
                height: geo.check,
                right: -geo.check * 0.3,
                bottom: -geo.check * 0.3,
                boxShadow: '0 0 0 1.5px var(--am-cutout, rgb(var(--ink-0)))'
              }}
              initial={enter}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('morph') }}
              transition={swapT}
            >
              <svg
                width={geo.check * 0.62}
                height={geo.check * 0.62}
                viewBox="0 0 10 10"
                aria-hidden
              >
                <motion.path
                  d="M2.2 5.3 L4.2 7.2 L7.9 3.1"
                  fill="none"
                  stroke="rgb(var(--ink-0))"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={{ pathLength: m.reduced ? 1 : 0 }}
                  animate={{ pathLength: 1 }}
                  transition={m.reduced ? m.instant : m.tween('morph', { delay: 60 })}
                />
              </svg>
            </motion.span>
          ) : null}

          {indicator === 'write' ? (
            <motion.span
              key="write"
              className="pointer-events-none absolute rounded-full bg-ai"
              style={{
                width: Math.max(5, geo.dot - 1),
                height: Math.max(5, geo.dot - 1),
                right: -geo.dot * 0.25,
                bottom: -geo.dot * 0.25,
                boxShadow: '0 0 0 1.5px var(--am-cutout, rgb(var(--ink-0)))'
              }}
              initial={enter}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('morph') }}
              transition={swapT}
            />
          ) : null}
        </AnimatePresence>
      </span>

      {label !== undefined ? (
        <span className={cn('relative inline-grid min-w-0 overflow-hidden', LABEL_TEXT[size])}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={label}
              className={cn(
                'truncate',
                state === 'error'
                  ? 'text-fail'
                  : state === 'waiting'
                    ? 'text-ink-fg'
                    : 'text-ink-fg-2'
              )}
              initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={swapT}
            >
              {label}
            </motion.span>
          </AnimatePresence>
        </span>
      ) : null}
    </span>
  )
}
