// 任务行：「助手正在做」列表里的紧凑单行。助手标记状态、标题、状态说明（换句时旧句上移淡出、新句上移淡入）。
// 点击可以展开成完整的运行面板（children）。
//
// 模型是 fixtures 的任务字段的子集（TaskRowModel），所以静态任务（TASKS）和实时运行都能用。

import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { TASK_STATUS_LABEL, type TaskStatus } from '../../fixtures'
import { useLabMotion } from '../../lab'
import { AssistantMark } from '../../parts/AssistantMark'
import { SwapLine, type SwapTone } from './SwapLine'
import type { TaskRowModel } from './sim/view'

export type { TaskRowModel }

export interface TaskRowProps {
  task: TaskRowModel
  /** 说明的语气（卡住、受阻用警示色） */
  tone?: SwapTone
  /** 展开状态；不传则不显示展开箭头，行不可点 */
  expanded?: boolean
  onToggle?: () => void
  /** 展开后的内容（通常是 RunPanel） */
  children?: React.ReactNode
  /** 标记静帧：同屏多行时只让一处循环（spec §8.1），其余行传 true */
  markStill?: boolean
  className?: string
}

const PILL: Record<TaskStatus, string> = {
  suggested: 'bg-ink-fg/6 text-ink-fg-2',
  later: 'bg-ink-fg/6 text-ink-fg-2',
  running: 'bg-ink-fg/6 text-ink-fg-1',
  'needs-me': 'bg-coral/15 text-ink-fg',
  'waiting-others': 'bg-ink-fg/6 text-ink-fg-2',
  blocked: 'bg-fail/12 text-fail',
  review: 'bg-ok/12 text-ok',
  resolved: 'bg-ink-fg/6 text-ink-fg-3'
}

function toneOf(task: TaskRowModel): SwapTone {
  if (task.status === 'blocked') return 'fail'
  if (task.status === 'needs-me') return 'strong'
  if (task.mark === 'stuck') return 'warn'
  return 'default'
}

export function TaskRow({
  task,
  tone,
  expanded,
  onToggle,
  children,
  markStill,
  className
}: TaskRowProps): React.JSX.Element {
  const m = useLabMotion()
  const interactive = onToggle !== undefined
  const status = TASK_STATUS_LABEL[task.status]
  const pill =
    task.status === 'running' && task.step
      ? `${status} · ${task.step.index} / ${task.step.total}`
      : status
  const Row = interactive ? 'button' : 'div'
  return (
    <li data-task-row="" data-task-status={task.status} className={className}>
      <Row
        {...(interactive
          ? { type: 'button' as const, onClick: onToggle, 'aria-expanded': expanded }
          : {})}
        className={cn(
          'flex h-9 w-full items-center gap-2.5 rounded-[var(--r-row)] px-2 text-left',
          interactive && 'transition-colors hover:bg-ink-fg/5'
        )}
      >
        <span className="grid w-[22px] shrink-0 place-items-center" style={{ ['--am-cutout' as string]: 'rgb(var(--ink-0))' }}>
          <AssistantMark state={task.mark} size={22} count={task.count} still={markStill} />
        </span>
        <span className="w-[210px] shrink-0 truncate text-meta font-medium text-ink-fg">
          {task.title}
        </span>
        <SwapLine text={task.line} tone={tone ?? toneOf(task)} className="min-w-0 flex-1" />
        <span
          className={cn('shrink-0 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-micro tabular-nums', PILL[task.status])}
        >
          {pill}
        </span>
        {interactive ? (
          <motion.span
            className="inline-grid shrink-0 text-ink-fg-3"
            initial={false}
            animate={{ rotate: expanded ? 180 : 0 }}
            transition={m.reduced ? m.instant : m.spring('swap')}
          >
            <ChevronDown size={14} aria-hidden />
          </motion.span>
        ) : null}
      </Row>
      <AnimatePresence initial={false}>
        {expanded && children ? (
          <motion.div
            key="body"
            className="px-1 pb-2 pt-1"
            initial={{ opacity: 0, y: m.reduced ? 0 : -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={m.reduced ? m.fade : m.spring('panel')}
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  )
}
