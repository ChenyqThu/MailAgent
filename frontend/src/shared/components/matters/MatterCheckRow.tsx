import { Check } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

/**
 * 事项里的勾选：没做完是一个空心圆，做完是填实的勾，文字变淡并划掉。
 *
 * 两处共用，可点的范围不同：完成标志整行是一个 `aria-pressed` 按钮，删除按钮放在它外面；
 * 任务行里还有别的按钮，只有圆圈可点（按钮里不能再套按钮）。
 */
function CheckMark({ done }: { done: boolean }): React.ReactElement {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-[18px] shrink-0 place-items-center rounded-full border-[1.5px] transition-colors duration-fast ease-standard',
        done
          ? 'border-ok bg-ok text-ink-0'
          : 'border-ink-fg-3/60 group-hover/check:border-ok group-hover/check:text-ok'
      )}
    >
      <Check
        size={11}
        strokeWidth={3}
        className={cn(
          'transition-opacity duration-fast ease-standard',
          done ? 'opacity-100' : 'opacity-0 group-hover/check:opacity-60'
        )}
      />
    </span>
  )
}

/** 只有圆圈可点的形态。`label` 是可及名（用条目标题，一组里才分得清哪颗）。 */
export function MatterCheckToggle({
  done,
  label,
  className,
  onToggle
}: {
  done: boolean
  label: string
  className?: string
  onToggle(): void
}): React.ReactElement {
  return (
    <HoverTip asChild text={label}>
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={done}
        aria-label={label}
        className={cn(
          'group/check grid shrink-0 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
          className
        )}
      >
        <CheckMark done={done} />
      </button>
    </HoverTip>
  )
}

/** 整行可点的形态。`action` 落在按钮**外面**。 */
export function MatterCheckRow({
  done,
  text,
  disabled = false,
  onToggle,
  action
}: {
  done: boolean
  text: string
  disabled?: boolean
  onToggle(): void
  action?: React.ReactNode
}): React.ReactElement {
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        onClick={onToggle}
        disabled={disabled}
        aria-pressed={done}
        className="group/check flex min-w-0 flex-1 items-center gap-2.5 rounded-[var(--r-ctl)] px-2 py-1.5 text-left transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
      >
        <CheckMark done={done} />
        <span
          className={cn(
            'min-w-0 flex-1 break-words text-body transition-colors duration-fast ease-standard',
            done ? 'text-ink-fg-3 line-through' : 'text-ink-fg-1'
          )}
        >
          {text}
        </span>
      </button>
      {action}
    </li>
  )
}
