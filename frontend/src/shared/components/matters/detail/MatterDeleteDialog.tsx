// 永久删除的确认：要输入事项编号才能删。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'

import { isDialogEscape, isEnterKey } from '../matterKeys'

export function MatterDeleteDialog({
  open,
  publicId,
  pending,
  onClose,
  onDelete
}: {
  open: boolean
  publicId: string
  pending: boolean
  onClose(): void
  onDelete(confirmation: string): void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [confirmation, setConfirmation] = useState('')
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setConfirmation('')
  }
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '[data-anim-card]'
  })
  const { handleTab } = useFocusTrap({ open, containerRef: scopeRef })
  if (!shouldRender) return null
  const canDelete = confirmation === publicId
  return (
    <div
      ref={scopeRef}
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
      role="presentation"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (isDialogEscape(event)) {
          event.stopPropagation()
          onClose()
          return
        }
        handleTab(event)
      }}
    >
      <div
        data-anim-card
        role="dialog"
        aria-modal="true"
        aria-labelledby="matter-delete-title"
        aria-describedby="matter-delete-hint"
        className="w-full max-w-md rounded-[var(--r-card)] border border-fail/30 bg-ink-1 p-5 shadow-md"
      >
        <h2 id="matter-delete-title" className="text-lead font-semibold text-fail">
          {t('matters.delete.title')}
        </h2>
        <p id="matter-delete-hint" className="mt-2 text-body text-ink-fg-1">
          {t('matters.delete.hint', { id: publicId })}
        </p>
        <input
          data-autofocus
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          readOnly={pending}
          onKeyDown={(event) => {
            if (isEnterKey(event) && !event.repeat && canDelete && !pending) onDelete(confirmation)
          }}
          aria-labelledby="matter-delete-title"
          aria-describedby="matter-delete-hint"
          className="mt-4 w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 font-mono text-body"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--r-ctl)] px-3 py-2 text-body hover:bg-ink-3"
          >
            {t('common.cancel')}
          </button>
          <Button
            type="button"
            variant="destructive"
            disabled={!canDelete}
            pending={pending}
            onClick={() => onDelete(confirmation)}
            className="disabled:opacity-50"
          >
            {t('matters.actions.permanentDelete')}
          </Button>
        </div>
      </div>
    </div>
  )
}
