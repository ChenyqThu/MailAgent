// 事项页右侧的一块面板。宽窗口里和任务并排，窄窗口里浮在任务上面，任务列表一直在。

import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { XIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useEnterAnimation } from '@shared/hooks/useEnterAnimation'
import { DUR } from '@shared/lib/gsap'

export function MatterSidePanel({
  title,
  onClose,
  children
}: {
  title: string
  onClose(): void
  children: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLElement>(null)
  const bodyRef = useEnterAnimation<HTMLDivElement>({
    from: { opacity: 0, x: 8 },
    duration: DUR.fast,
    deps: [title]
  })
  // 里面的输入框自己要了焦点时不抢。
  useEffect(() => {
    if (!rootRef.current?.contains(document.activeElement)) {
      rootRef.current?.focus({ preventScroll: true })
    }
  }, [title])
  return (
    <aside
      ref={rootRef}
      tabIndex={-1}
      aria-label={title}
      data-testid="matter-side-panel"
      className="absolute inset-y-0 right-0 z-30 flex w-[372px] max-w-full shrink-0 flex-col rounded-l-[var(--r-card)] border-l border-[var(--hairline)] bg-ink-2 [box-shadow:var(--pop-shadow)] outline-none min-[1180px]:static min-[1180px]:z-auto min-[1180px]:rounded-none min-[1180px]:bg-transparent min-[1180px]:[box-shadow:none]"
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 pl-5 pr-2">
        <h2 className="min-w-0 truncate text-body font-medium text-ink-fg">{title}</h2>
        <HoverTip asChild text={t('matters.page.panelClose', { name: title })} side="bottom">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('matters.page.panelClose', { name: title })}
            className="grid size-8 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <XIcon size={15} />
          </button>
        </HoverTip>
      </div>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-1 scrollbar-thin">
        {children}
      </div>
    </aside>
  )
}
