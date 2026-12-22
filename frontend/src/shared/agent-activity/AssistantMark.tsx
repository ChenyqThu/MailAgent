// 助手标记 —— 全局唯一的助手形象（设计方案 8.2）。「今天」页顶部、任务行、托盘、迷你窗、事项页都用它。
//
// 结构：标记框（frame）恒等于 size，头像在框里，状态由头像自己的动作表示（BotAvatar）。
// 框外的绝对定位层只画两样：「等我」右上的红点（可以带数字）、「出错」右下的感叹号。
// 换状态时标记框的位置和大小不变，周围的布局不会抖。
// 头像是上传图片时没有动作，忙的状态只靠旁边的文字，红点和感叹号照画。
//
// 循环：缺省（动效环境的 markLoop 为 claim）全页最多一个标记在循环，由 useMarkLoop 认领；
// 没认领到的停在静帧。只有查看中、执行中、写稿中三个状态参与认领。
// markLoop 为 manual（原型、演示页）时不认领：没有 still、没有减少动效、状态是那三个之一的标记都循环，
// 「同一时刻只有一处在动」由调用方自己用 still 管。
// 其余状态的头像默认静态，显式传 alive 才动；still、减少动效时不动。
//
// 另有两个导出给头像不由这里画的位点（聊天的回合头像行）：MarkIndicator 只画指示层，
// MarkLabelSwap 是换句的壳。那里的循环也用 useMarkLoop 认领。

import { memo, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useAnimationControls } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { assistantAppearance } from '@shared/components/agents/agentAvatarIdentity'
import { avatarShellClass } from '@shared/components/agents/avatarShell'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { markGeometry } from './mark-geometry'
import { LOOP_STATES } from './mark-states'
import { useSharedMotion } from './motion-env'
import type { AssistantMarkProps, AssistantState } from './types'
import { useMarkLoop } from './useMarkLoop'

// 相对 morph 令牌时长的手调倍数
const POP_DURATION_RATIO = 1.7
const BUMP_DURATION_RATIO = 1.4

function labelTextClass(size: number): string {
  if (size <= 16) return 'text-micro'
  if (size <= 22) return 'text-meta'
  return size <= 32 ? 'text-body' : 'text-lead'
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
 * 指示层本身：右上「等我」的圆点、右下「出错」的感叹号，都是绝对定位、画在标记框外面，各自进出。
 * 父元素要是 position: relative、宽高等于 size 的框，并且在带 aa-root 的元素里（挖空色由它给）。
 */
function MarkOverlay({
  size,
  visual,
  count
}: {
  size: number
  visual: AssistantState
  count?: number
}): React.JSX.Element {
  const m = useSharedMotion()
  const reduced = m.reduced
  const g = markGeometry(size)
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
      {visual === 'error' ? (
        <motion.span
          key="bang"
          className="pointer-events-none absolute grid place-items-center rounded-full bg-fail"
          style={{
            left: g.bang.x - g.bang.size / 2,
            top: g.bang.y - g.bang.size / 2,
            width: g.bang.size,
            height: g.bang.size,
            boxShadow: '0 0 0 1px rgb(var(--ink-fg) / 0.18)',
            color: 'var(--aa-cutout-c)'
          }}
          initial={hidden}
          animate={shown}
          exit={hidden}
          transition={timing}
          data-aa-bang=""
        >
          <svg
            width={Math.round(g.bang.size * 0.7)}
            height={Math.round(g.bang.size * 0.7)}
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.4}
            strokeLinecap="round"
          >
            <path d="M6 2v4.6M6 9.8h.01" />
          </svg>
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
}

/**
 * 只有指示层的标记：「等我」的圆点和「出错」的感叹号，不画头像，不带文字。
 * 给头像由调用方自己画的位点用（聊天的回合头像行：头像有自己的动画和庆祝时序）。
 * 它铺满父元素，父元素要是 position: relative、宽高等于 size 的框。指示画在框外，
 * 所以只能挂在头像外壳的兄弟层，不能放进带 overflow-hidden 的外壳里。
 * 纯装饰，没有无障碍名称：状态由旁边的文字或卡片说明。
 * 包了 memo：聊天流式输出时父行每个增量都重渲染，这里只有状态变了才需要动。
 */
export const MarkIndicator = memo(function MarkIndicator({
  state,
  size
}: MarkIndicatorProps): React.JSX.Element {
  const m = useSharedMotion()
  return (
    <span
      className="aa-root pointer-events-none absolute inset-0"
      aria-hidden
      data-aa-indicator=""
      data-reduced={m.reduced ? 'true' : 'false'}
      data-visual={state}
    >
      <MarkOverlay size={size} visual={state} />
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
  const { look: ownLook, imageSrc } = assistantAppearance(useAssistantIdentity().avatar)
  const image = look ? undefined : imageSrc
  const shown = look ?? ownLook
  // 图片没有动画，不去认领，免得把循环从正在动的标记手里拿走
  const loop = useMarkLoop(visual, still || image !== undefined)

  // 查看中、执行中、写稿中只看有没有认领到循环，其余状态看 alive
  const avatarAnimated = LOOP_STATES.has(visual) ? loop : alive && !still && !reduced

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
    >
      <span
        className="relative inline-grid shrink-0 place-items-center"
        style={{ width: size, height: size }}
        role="img"
        aria-label={label ?? t(`agentActivity.markState.${state}`)}
        data-aa-frame=""
      >
        {image ? (
          <span className={avatarShellClass(size)} style={{ width: size, height: size }}>
            <img src={image} alt="" draggable={false} className="h-full w-full object-cover" />
          </span>
        ) : (
          <BotAvatar look={shown} size={size} state={visual} animated={avatarAnimated} />
        )}
        <MarkOverlay size={size} visual={visual} count={count} />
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
