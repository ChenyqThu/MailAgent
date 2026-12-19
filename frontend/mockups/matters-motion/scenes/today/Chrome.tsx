// 顶部常驻的两行：演示条（原型自己的控件，虚线框，和产品界面区分开）和页面头部
// （全局唯一的助手标记 + 一句状态）。页面往下滚时这两行贴在舞台顶上，所以运行中途来新卡时，
// 无论在看哪一段，都能看到计数跳一下。

import { AnimatePresence, motion } from 'motion/react'
import { Hand, Pause, Play, RotateCcw, Square } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'
import { AssistantMark } from '../../parts/AssistantMark'
import { type DemoState, SEGMENT_NAME } from './director'
import type { TopStatus } from './store'

export interface DemoBarProps {
  demo: DemoState
  onPlay(): void
  onPause(): void
  onResume(): void
  onStop(): void
}

export function DemoBar({
  demo,
  onPlay,
  onPause,
  onResume,
  onStop
}: DemoBarProps): React.JSX.Element {
  const m = useLabMotion()
  const { phase } = demo
  const line =
    phase === 'idle'
      ? '自动演示两段：早上逐张过三张卡，再跑一个多步任务。约 1 分钟，中途可以暂停，或直接动手接管'
      : phase === 'paused'
        ? demo.reason === 'takeover'
          ? '已交给我操作：演示停在这一拍。点「继续演示」按当前状态接着走'
          : `已暂停：${demo.line}`
        : demo.line
  const lineKey = phase === 'paused' ? `p-${demo.reason}` : `${phase}-${demo.lineId}`
  return (
    <div
      data-demo-bar=""
      data-demo-phase={phase}
      className="flex min-h-9 items-center gap-2 rounded-[8px] border border-dashed border-ink-border/80 px-1.5 py-1"
    >
      {phase === 'idle' || phase === 'ended' ? (
        <button
          type="button"
          className="lab-btn lab-btn-primary shrink-0"
          data-demo="play"
          onClick={onPlay}
        >
          {phase === 'idle' ? <Play size={12} /> : <RotateCcw size={12} />}
          {phase === 'idle' ? '演示一遍' : '重来'}
        </button>
      ) : (
        <>
          {phase === 'playing' ? (
            <button type="button" className="lab-btn shrink-0" data-demo="pause" onClick={onPause}>
              <Pause size={12} />
              暂停
            </button>
          ) : (
            <button
              type="button"
              className="lab-btn lab-btn-primary shrink-0"
              data-demo="resume"
              onClick={onResume}
            >
              <Play size={12} />
              继续演示
            </button>
          )}
          <button type="button" className="lab-btn shrink-0" data-demo="restart" onClick={onPlay}>
            <RotateCcw size={12} />
            重来
          </button>
          <button
            type="button"
            className="lab-btn shrink-0"
            data-demo="stop"
            onClick={onStop}
            aria-label="结束演示"
            title="结束演示，页面保持现状"
          >
            <Square size={11} />
          </button>
        </>
      )}

      {demo.segment > 0 && phase !== 'idle' ? (
        <span className="shrink-0 rounded-[5px] bg-ink-fg/[0.06] px-1.5 text-micro leading-5 tabular-nums text-ink-fg-2">
          {demo.segment} / 2 · {SEGMENT_NAME[demo.segment]}
        </span>
      ) : null}
      {phase === 'paused' && demo.reason === 'takeover' ? (
        <Hand size={13} className="shrink-0 text-coral" aria-hidden />
      ) : null}

      <span
        className="relative grid min-w-0 flex-1 overflow-hidden text-micro leading-[18px]"
        data-demo-line=""
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={lineKey}
            className={cn(
              'col-start-1 row-start-1 block',
              phase === 'playing' ? 'text-ink-fg-1' : 'text-ink-fg-3'
            )}
            initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={m.reduced ? m.fade : m.spring('swap')}
          >
            {line}
          </motion.span>
        </AnimatePresence>
      </span>
    </div>
  )
}

export function PageHeader({ top, date }: { top: TopStatus; date: string }): React.JSX.Element {
  return (
    <header
      className="flex h-14 items-center gap-3"
      data-page-header=""
      data-top-mark={top.mark}
      data-top-label={top.label}
    >
      <h1 className="sr-only">今天</h1>
      <AssistantMark state={top.mark} size={32} label={top.label} count={top.count} alive />
      <span className="ml-auto shrink-0 text-meta text-ink-fg-3">{date}</span>
    </header>
  )
}
