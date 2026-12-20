// 托盘弹窗（spec §8.6）：368 × 468。顶部助手标记和一句状态，中部紧凑版前牌（可以直接作答，
// 节拍和主窗口一致），底部快速添加。
//
// 展开和收回：从托盘图标的位置缩放出来，panel 弹簧；减少动效时只淡入淡出。
// 屏幕共享时内容不显示：和迷你窗一样，只留一句「已隐藏」。

import { AnimatePresence, motion } from 'motion/react'
import { EyeOff } from 'lucide-react'

import { AssistantMark, MarkLabel, SwapLine } from '@shared/agent-activity'

import { useKnobs, useLabMotion, useStageRef } from '../../lab'
import { type DecisionDeckStore, DecisionDeck, deckKnobs } from '../deck/api'
import { type AmbientView, statusFor } from './hooks'
import type { AmbientHub } from './hub'
import { QuickAddField } from './QuickAdd'
import { knobs } from './tokens'
import { DESKTOP, POPUP, TRAY_FROM_RIGHT } from './ui'

export interface TrayPopupProps {
  hub: AmbientHub
  deck: DecisionDeckStore
  view: AmbientView
  /** 全页只有一处助手标记在循环：弹窗开着时归它 */
  loop: boolean
}

export function TrayPopup({ hub, deck, view, loop }: TrayPopupProps): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const dk = useKnobs(deckKnobs)
  const stageRef = useStageRef()
  const sharing = view.hub.presence === 'sharing'
  const n = view.queue.length
  const status = statusFor(n, view.tasks, n > 0 ? view.headline : undefined)

  // 展开和收回都从托盘图标出发：原点在弹窗上沿、托盘图标正下方
  const originX = POPUP.width - (TRAY_FROM_RIGHT - DESKTOP.edge)
  const t = m.reduced ? m.fade : { ...m.spring('panel'), opacity: m.tween('arm') }

  return (
    <motion.section
      role="dialog"
      aria-label="托盘弹窗"
      data-tray-popup=""
      className="absolute z-30 flex flex-col overflow-hidden rounded-[var(--r-pop)] border border-ink-border/60 bg-ink-1 shadow-[0_22px_48px_-20px_rgb(0_0_0/0.65)]"
      style={{
        width: POPUP.width,
        height: POPUP.height,
        right: DESKTOP.edge,
        top: DESKTOP.bar + 6,
        transformOrigin: `${originX}px -8px`,
        ['--aa-cutout' as string]: 'rgb(var(--ink-1))'
      }}
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, scale: k.popupFrom, y: -6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={m.reduced ? { opacity: 0 } : { opacity: 0, scale: k.popupFrom, y: -6 }}
      transition={t}
    >
      {/* 顶部：助手标记和一句状态 */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-ink-border/50 px-4">
        <AssistantMark state={status.mark} size={32} count={status.count} still={!loop} />
        <div className="min-w-0 flex-1" data-popup-status="">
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
      </header>

      {/* 中部：紧凑版前牌；没有卡时是「助手正在做」 */}
      <div className="relative min-h-0 flex-1 overflow-hidden px-3 pt-9">
        {sharing ? (
          <HiddenNote />
        ) : (
          <>
            <DecisionDeck
              store={deck}
              density="compact"
              header={false}
              footer={n > 3}
              keyboard={loop}
              keyboardRoot={stageRef}
              tuning={dk}
              className="mx-auto"
            />
            <RunningSummary view={view} showList={n === 0} />
          </>
        )}
      </div>

      {/* 底部：快速添加 */}
      <footer className="shrink-0 border-t border-ink-border/50 p-3">
        <QuickAddField hotkey onSubmit={(text) => hub.startTask(text)} />
      </footer>
    </motion.section>
  )
}

function HiddenNote(): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.div
      className="grid h-full place-items-center pb-10 text-center"
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={m.reduced ? m.fade : m.spring('swap')}
      data-popup-hidden=""
    >
      <div>
        <EyeOff size={20} className="mx-auto text-ink-fg-3" aria-hidden />
        <p className="mt-2 text-aux font-medium text-ink-fg">已隐藏</p>
        <p className="mt-0.5 text-meta text-ink-fg-3">屏幕共享中，内容不显示</p>
      </div>
    </motion.div>
  )
}

/** 牌堆下方：没有卡时列出在做的事；有卡时只留一行摘要 */
function RunningSummary({
  view,
  showList
}: {
  view: AmbientView
  showList: boolean
}): React.JSX.Element | null {
  const m = useLabMotion()
  const tasks = view.tasks
  if (tasks.length === 0) return null
  const spring = m.reduced ? m.fade : m.spring('layout')
  return (
    <motion.div
      layout={m.reduced ? false : 'position'}
      transition={spring}
      className="mt-3 border-t border-ink-border/40 pt-2"
      data-popup-tasks=""
    >
      <p className="mb-1 px-1 text-micro text-ink-fg-3">
        {showList ? '进行中' : `助手正在做 ${view.runningCount} 件事`}
      </p>
      <ul className="flex flex-col">
        <AnimatePresence initial={false}>
          {(showList ? tasks : tasks.slice(0, 1)).map((t) => (
            <motion.li
              key={t.id}
              layout={m.reduced ? false : 'position'}
              initial={{ opacity: 0, y: m.reduced ? 0 : 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: m.fade }}
              transition={spring}
              className="flex h-8 items-center gap-2 rounded-[var(--r-row)] px-1"
            >
              <span className="grid w-4 shrink-0 place-items-center">
                <AssistantMark state={t.mark} size={16} still />
              </span>
              <span className="w-[132px] shrink-0 truncate text-meta text-ink-fg">{t.title}</span>
              <SwapLine text={t.line} className="min-w-0 flex-1" textClassName="text-micro" />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </motion.div>
  )
}
