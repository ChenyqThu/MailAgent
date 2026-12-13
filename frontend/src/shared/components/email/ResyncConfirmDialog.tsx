// 重传到 Notion 前的确认：重传会覆盖 Notion 页面，不能还原。详情工具栏（单封，可先试跑）和
// 批量栏（多封）共用。

import { useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { OverlayScrim } from '@shared/components/ui/OverlayScrim'

interface ResyncConfirmProps {
  open: boolean
  /** 关闭后焦点还给它。 */
  returnFocusRef: React.RefObject<HTMLElement | null>
  onCancel: () => void
  /** 不传时没有「先试跑」（批量重传在后台跑，不支持试跑）。 */
  onDry?: () => void
  onPush: () => void
  /** 批量重传的封数；不传是单封。 */
  count?: number
}

export function ResyncConfirmDialog({
  open,
  returnFocusRef,
  onCancel,
  onDry,
  onPush,
  count
}: ResyncConfirmProps): React.ReactElement | null {
  const { t } = useTranslation()
  const { dialogRef, handleTab } = useFocusTrap({ open, returnFocusRef })
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '[data-anim-card]'
  })

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCancel()
        return
      }
      handleTab(e)
    },
    [onCancel, handleTab]
  )

  if (!shouldRender) return null
  return createPortal(
    <OverlayScrim
      ref={scopeRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="resync-confirm-title"
      className="z-50 flex items-center justify-center bg-black/40"
      dismiss="free"
      onDismiss={onCancel}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        data-anim-card
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'w-[440px] rounded-lg bg-ink-2 border border-ink-border p-5',
          'shadow-[0_8px_24px_rgba(0,0,0,0.35)]'
        )}
      >
        <h2 id="resync-confirm-title" className="text-lead text-ink-fg font-semibold mb-2">
          {count === undefined
            ? t('toolbarConfirm.resyncTitle')
            : t('toolbarConfirm.resyncBatchTitle', { n: count })}
        </h2>
        <p className="text-aux text-ink-fg-1 mb-5 leading-relaxed">
          {count === undefined
            ? t('toolbarConfirm.resyncBody')
            : t('toolbarConfirm.resyncBatchBody', { n: count })}
        </p>
        <div className="flex items-center gap-2 justify-end">
          <button
            type="button"
            onClick={onCancel}
            className={cn(
              'px-3 py-1.5 rounded-md text-aux text-ink-fg-1',
              'hover:bg-ink-4 transition-colors duration-fast',
              'focus:outline-none focus:ring-2 focus:ring-coral/60'
            )}
          >
            {t('toolbarConfirm.cancel')}
          </button>
          {onDry && (
            <button
              type="button"
              onClick={onDry}
              className={cn(
                'px-3 py-1.5 rounded-md text-aux',
                'text-ink-fg border border-ink-border',
                'hover:bg-ink-4 transition-colors duration-fast',
                'focus:outline-none focus:ring-2 focus:ring-coral/60'
              )}
            >
              {t('toolbarConfirm.resyncDry')}
            </button>
          )}
          <button
            type="button"
            onClick={onPush}
            className={cn(
              'px-3 py-1.5 rounded-md text-aux font-medium',
              'bg-coral/100 text-accent-fg hover:bg-coral-hover',
              'transition-colors duration-fast',
              'focus:outline-none focus:ring-2 focus:ring-accent-fg/40'
            )}
          >
            {count === undefined
              ? t('toolbarConfirm.resyncReal')
              : t('toolbarConfirm.resyncBatchReal', { n: count })}
          </button>
        </div>
      </div>
    </OverlayScrim>,
    document.body
  )
}
