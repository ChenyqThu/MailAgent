import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'

import { cn } from '@shared/lib/cn'

import { useTaskDrag } from './taskDrag'

/** 拖任务时跟着指针走的标签：任务标题和条数，不能移的写原因。 */
export function TaskDragGhost(): React.ReactElement | null {
  const { ids, title, blocked, x, y } = useTaskDrag(
    useShallow((state) => ({
      ids: state.ids,
      title: state.title,
      blocked: state.blocked,
      x: state.x,
      y: state.y
    }))
  )
  if (ids === null) return null
  return createPortal(
    <div
      aria-hidden
      data-testid="task-drag-ghost"
      className="pointer-events-none fixed left-0 top-0 z-[90] flex h-[34px] max-w-[320px] items-center gap-2 rounded-[var(--r-ctl)] bg-ink-2 px-3 text-body text-ink-fg [box-shadow:var(--pop-shadow)]"
      style={{ transform: `translate(${x + 10}px, ${y + 6}px)` }}
    >
      <span className={cn('truncate', blocked !== null && 'text-ink-fg-2')}>
        {blocked ?? title}
      </span>
      {blocked === null && ids.length > 1 ? (
        <span className="min-w-[18px] shrink-0 rounded-full bg-ink-fg px-1.5 text-center text-meta tabular-nums text-ink-1">
          {ids.length}
        </span>
      ) : null}
    </div>,
    document.body
  )
}
