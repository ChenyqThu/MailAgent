// 迷你窗（spec §8.6）：置顶小窗，约 320 × 96。
//   收起：助手标记、一句状态、当前步骤（有任务在做时是第几步）。
//   展开：有决策卡点亮了迷你窗时，标记和状态句留在原处，下面换成紧凑版牌堆。
//   屏幕共享：内容替换为「已隐藏」，窗口收回 96 高。
//
// 尺寸变化：窗口的高度用 panel 弹簧追着内容走（模拟系统窗口的 setBounds 动画；
// 这是整个原型里少数几处直接动尺寸的地方，窗口本来就是整块在变）。窗口贴着桌面左下角，向上长。
// 内容交替不闪：标记和状态句始终是同一组元素，只有下面那块在交叉淡入淡出，
// 离场的那块先脱离文档流（popLayout），窗口高度只追新内容。
// 减少动效：高度直接到位，内容 120 ms 淡入淡出。

import { useEffect, useRef } from 'react'
import { AnimatePresence, animate, motion, useMotionValue } from 'motion/react'
import { EyeOff, Pin } from 'lucide-react'

import { AssistantMark, MarkLabel, SwapLine } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { useKnobs, useLabMotion, useStageRef } from '../../lab'
import { type DecisionDeckStore, DecisionDeck, deckKnobs } from '../deck/api'
import { type AmbientView, statusFor } from './hooks'
import { DESKTOP, HOTKEYS, Kbd, MINI } from './ui'

export interface MiniWindowProps {
  deck: DecisionDeckStore
  view: AmbientView
  /** 全页只有一处助手标记在循环：弹窗没开时归迷你窗 */
  loop: boolean
}

/** 窗口高度追着内容走：内容高度变了，用 panel 弹簧过去；减少动效时直接到位 */
function useWindowHeight(
  contentRef: React.RefObject<HTMLElement | null>,
  min: number
): ReturnType<typeof useMotionValue<number>> {
  const m = useLabMotion()
  const h = useMotionValue(min)
  const mRef = useRef(m)
  mRef.current = m
  const first = useRef(true)
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const run = (): void => {
      const target = Math.max(min, Math.ceil(el.getBoundingClientRect().height))
      if (first.current) {
        first.current = false
        h.set(target)
        return
      }
      const now = mRef.current
      if (now.reduced) h.set(target)
      else animate(h, target, now.spring('panel'))
    }
    run()
    const ro = new ResizeObserver(run)
    ro.observe(el)
    return () => ro.disconnect()
  }, [contentRef, h, min])
  return h
}

export function MiniWindow({ deck, view, loop }: MiniWindowProps): React.JSX.Element {
  const m = useLabMotion()
  const dk = useKnobs(deckKnobs)
  const stageRef = useStageRef()
  const contentRef = useRef<HTMLDivElement | null>(null)
  const height = useWindowHeight(contentRef, MINI.collapsed)
  const mode = view.miniView

  // 状态句：展开时用牌堆自己的那句；收起时按点亮过托盘或迷你窗的卡数说
  const status =
    mode === 'hidden'
      ? {
          mark: 'resting' as const,
          label: '已隐藏',
          sub: '屏幕共享中，内容不显示',
          count: undefined
        }
      : mode === 'deck'
        ? statusFor(view.queue.length, view.tasks, view.headline)
        : statusFor(view.signaled, view.tasks)

  const tFade = m.reduced ? m.fade : { ...m.spring('swap'), opacity: m.tween('morph') }
  const rise = m.reduced ? 0 : 6

  return (
    <motion.aside
      aria-label="迷你窗"
      data-mini=""
      data-mini-mode={mode}
      className="absolute z-20 overflow-hidden rounded-[var(--r-card)] border border-ink-border/60 bg-ink-1 shadow-[0_16px_36px_-18px_rgb(0_0_0/0.6)]"
      style={{
        width: MINI.width,
        height,
        left: DESKTOP.edge,
        bottom: DESKTOP.edge,
        ['--aa-cutout' as string]: 'rgb(var(--ink-1))'
      }}
    >
      <div ref={contentRef} className="relative px-4 pb-3 pt-3.5">
        {/* 标记和状态句：三种内容共用同一组元素 */}
        <div className="flex items-center gap-3">
          <AssistantMark state={status.mark} size={32} count={status.count} still={!loop} />
          <div className="min-w-0 flex-1" data-mini-status="">
            <MarkLabel
              text={status.label}
              size={32}
              tone={status.mark === 'waiting' ? 'strong' : 'normal'}
              className="!text-aux font-medium"
            />
            <SwapLine
              text={status.sub ?? ' '}
              rise={6}
              textClassName="text-micro"
              className="min-h-4"
            />
          </div>
          <Pin
            size={12}
            className="shrink-0 -rotate-45 self-start text-ink-fg-3"
            aria-label="置顶"
          />
        </div>

        {/* 下面那块：交叉淡入淡出 */}
        <div className="relative">
          <AnimatePresence mode="popLayout" initial={false}>
            {mode === 'deck' ? (
              <motion.div
                key="deck"
                className="pt-3"
                initial={{ opacity: 0, y: rise }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: m.fade }}
                transition={tFade}
              >
                <DecisionDeck
                  store={deck}
                  density="compact"
                  header={false}
                  footer={view.queue.length > 3}
                  width={MINI.width - 32}
                  keyboard={loop}
                  keyboardRoot={stageRef}
                  tuning={dk}
                />
              </motion.div>
            ) : mode === 'hidden' ? (
              <motion.div
                key="hidden"
                className="flex items-center gap-1.5 pt-2.5 text-micro text-ink-fg-3"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: m.fade }}
                transition={m.fade}
              >
                <EyeOff size={12} aria-hidden />
                结束共享后恢复显示
              </motion.div>
            ) : (
              <motion.div
                key="step"
                className="pt-2.5"
                initial={{ opacity: 0, y: rise }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: m.fade }}
                transition={tFade}
              >
                <StepRow view={view} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.aside>
  )
}

/** 收起时的底行：当前任务和第几步；没有任务时给全局快捷键的提示 */
function StepRow({ view }: { view: AmbientView }): React.JSX.Element {
  const focus = view.tasks.find((t) => t.status === 'running') ?? view.tasks[0]
  return (
    <div
      className={cn(
        'flex h-7 items-center gap-2 border-t border-ink-border/40 pt-2 text-micro text-ink-fg-3'
      )}
      data-mini-step=""
    >
      {focus ? (
        <>
          <span className="min-w-0 flex-1 truncate text-ink-fg-2">{focus.title}</span>
          {focus.step ? (
            <span className="shrink-0 tabular-nums">
              第 {focus.step.index} / {focus.step.total} 步
            </span>
          ) : (
            <span className="shrink-0">{focus.status === 'needs-me' ? '等我回答' : ''}</span>
          )}
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">没有在做的任务</span>
          <span className="flex shrink-0 items-center gap-0.5">
            {HOTKEYS.needs.map((k) => (
              <Kbd key={k} className="bg-transparent px-0.5 text-ink-fg-3">
                {k}
              </Kbd>
            ))}
          </span>
        </>
      )}
    </div>
  )
}
