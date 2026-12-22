import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'

/** 多选时的操作条。摆在哪由调用方定。 */
export function TaskSelectionBar({
  count,
  moving,
  onMove,
  onCancel
}: {
  count: number
  moving: boolean
  onMove(anchor: Element): void
  onCancel(): void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      role="toolbar"
      aria-label={t('matters.move.toolbar')}
      className="pointer-events-auto flex items-center gap-0.5 rounded-[var(--r-card)] bg-ink-2 p-1.5 [box-shadow:var(--pop-shadow)]"
    >
      <span
        role="status"
        className="min-w-[78px] whitespace-nowrap px-2 text-aux tabular-nums text-ink-fg-1"
      >
        {t('matters.move.selected', { count })}
      </span>
      <Button
        type="button"
        size="sm"
        disabled={count === 0}
        pending={moving}
        onClick={(event) => onMove(event.currentTarget)}
      >
        {t('matters.move.action')}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
        {t('matters.actions.cancel')}
      </Button>
    </div>
  )
}
