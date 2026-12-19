// 产出卡片：完成后依次出现。出场用 deal（layout 弹簧，每张错开 deal.stagger，最多错开 deal.maxStagger 张）。
// 减少动效：一次显示（120 ms 淡入，不错开、不位移）。

import { motion } from 'motion/react'
import { FileText, ListChecks, PenLine, Table2 } from 'lucide-react'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { useSharedMotion } from './motion-env'
import type { ActivityOutput, ActivityOutputKind } from './types'

const KIND_ICON: Record<ActivityOutputKind, typeof FileText> = {
  doc: FileText,
  table: Table2,
  draft: PenLine,
  list: ListChecks
}

export interface OutputCardProps {
  output: ActivityOutput
  /** 第几张：决定出场的错开。不传就没有入场动画（静态展示） */
  index?: number
  /** 第一张出场前再等多久（1× 毫秒），让摘要一行先出现 */
  lead?: number
  /** 点开；不传则卡片不可点 */
  onOpen?: (output: ActivityOutput) => void
  /** 紧凑形式：内边距和图标块更小，用在决策卡正文里 */
  dense?: boolean
  className?: string
}

export function OutputCard({
  output,
  index,
  lead = 0,
  onOpen,
  dense = false,
  className
}: OutputCardProps): React.JSX.Element {
  const m = useSharedMotion()
  const metaCls = useCjkMonoSwap('text-meta')
  const microCls = useCjkMonoSwap('text-micro')
  const Icon = KIND_ICON[output.kind]
  const animated = index !== undefined
  const stagger = animated ? m.dealDelay(index) : null
  const transition = !animated
    ? undefined
    : m.reduced
      ? m.fade
      : stagger === null
        ? { ...m.instant, delay: m.ms(lead) / 1000 }
        : m.spring('layout', { delay: stagger + lead })
  const body = (
    <>
      <span
        className={cn(
          'grid shrink-0 place-items-center rounded-[var(--r-ctl)] bg-ink-fg/6 text-ink-fg-1',
          dense ? 'h-6 w-6' : 'h-7 w-7'
        )}
      >
        <Icon size={14} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className={cn('block truncate font-medium text-ink-fg', metaCls)}>
          {output.title}
        </span>
        {output.meta ? (
          <span className={cn('block truncate text-ink-fg-3', microCls)}>{output.meta}</span>
        ) : null}
      </span>
    </>
  )
  const cls = cn(
    'flex items-center gap-2.5 rounded-[var(--r-ctl)] border border-ink-border/50 bg-ink-1/60 px-2.5 dark:bg-ink-0/40',
    dense ? 'py-1.5' : 'py-2',
    onOpen && 'transition-colors hover:bg-ink-fg/5',
    className
  )
  return (
    <motion.div
      layout="position"
      data-output-id={output.id}
      initial={animated ? { opacity: 0, y: m.reduced ? 0 : 12 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={transition}
    >
      {onOpen ? (
        <button type="button" className={cn(cls, 'w-full')} onClick={() => onOpen(output)}>
          {body}
        </button>
      ) : (
        <div className={cls}>{body}</div>
      )}
    </motion.div>
  )
}
