import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'

const COLUMN_CLASS = 'mx-auto w-full max-w-[776px] px-10'

/** 右边那一块的框：返回（只在单列时有）、滚动的内容、固定在底部的一行。调用方按条目给 key，换一条就回到顶上。 */
export function TaskPane({
  onBack,
  children,
  footer
}: {
  onBack(): void
  children: ReactNode
  footer?: ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <section
      data-task-pane=""
      tabIndex={-1}
      aria-label={t('tasks.detail.label')}
      className="flex h-full min-h-0 flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/40"
    >
      <div className="hidden px-3 pt-2 max-[880px]:block">
        <HoverTip asChild text={t('tasks.detail.back')}>
          <button
            type="button"
            aria-label={t('tasks.detail.back')}
            onClick={onBack}
            className="grid size-8 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <ArrowLeft size={16} />
          </button>
        </HoverTip>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN_CLASS} pb-10 pt-8 max-[880px]:pt-2`}>{children}</div>
      </div>
      {footer ? <div className={`${COLUMN_CLASS} shrink-0 pb-5 pt-2`}>{footer}</div> : null}
    </section>
  )
}

export function TaskPaneTitle({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <h1 className="break-words text-subj font-semibold text-ink-fg" data-task-title="">
      {children}
    </h1>
  )
}

/** 标题下面那一行：从哪来、在哪件事项、谁在做。 */
export function TaskPaneMeta({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-aux text-ink-fg-2">
      {children}
    </p>
  )
}
