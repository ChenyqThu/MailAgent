// 任务展开后的操作行：一排同样的文字按钮，删除在最后。放不下、或上面有等你决定的内容时，
// 除了前面 `keep` 的几个，其余收进「更多」。

import { useLayoutEffect, useRef, useState } from 'react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { cn } from '@shared/lib/cn'

export interface TaskAction {
  id: string
  label: string
  run(): void
  /** 放不下时也留在外面 */
  keep?: boolean
  danger?: boolean
  disabled?: boolean
  /** 不能点的原因。有它就不能点，悬停能看到。 */
  blocked?: string | null
  /** 点了会展开一块内容的，传当前开没开 */
  expanded?: boolean
}

const TEXT_BUTTON =
  'inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-[var(--r-ctl)] px-2 text-aux text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50 aria-disabled:opacity-50'

interface TaskActionsProps {
  actions: readonly TaskAction[]
  /** 不管放不放得下都收起来 */
  compact: boolean
}

export function TaskActions({ actions, compact }: TaskActionsProps): React.ReactElement {
  // 换了一组按钮就重新量一次能不能放下
  const key = `${compact} ${actions.map((action) => action.label).join(' ')}`
  return <ActionRow key={key} actions={actions} compact={compact} />
}

function ActionRow({ actions, compact }: TaskActionsProps): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const [folded, setFolded] = useState(compact)
  useLayoutEffect(() => {
    const row = ref.current
    if (!row || compact) return
    // 首次渲染时全部摊开，量到的就是全部放下要多宽
    const needed = row.scrollWidth
    const fit = (): void => setFolded(row.clientWidth < needed)
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    return () => observer.disconnect()
  }, [compact])

  const inline = folded ? actions.filter((action) => action.keep) : actions
  const rest = folded ? actions.filter((action) => !action.keep) : []
  return (
    <div ref={ref} className="-ml-2 flex items-center gap-0.5">
      {inline.map((action) => {
        const button = (
          <button
            key={action.id}
            type="button"
            data-action={action.id}
            disabled={action.disabled}
            // aria-disabled 而不是 disabled：原生禁用的按钮收不到悬停，原因出不来
            aria-disabled={action.blocked ? true : undefined}
            aria-expanded={action.expanded}
            onClick={() => {
              if (!action.blocked) action.run()
            }}
            className={cn(TEXT_BUTTON, action.danger && 'hover:text-fail')}
          >
            {action.label}
          </button>
        )
        return action.blocked ? (
          <HoverTip key={action.id} asChild text={action.blocked}>
            {button}
          </HoverTip>
        ) : (
          button
        )
      })}
      <OverflowMenu
        align="start"
        items={rest.map((action) => ({
          kind: 'action',
          id: action.id,
          label: action.label,
          disabled: action.disabled || Boolean(action.blocked),
          description: action.blocked ?? undefined,
          tone: action.danger ? 'danger' : undefined,
          onSelect: action.run
        }))}
      />
    </div>
  )
}
