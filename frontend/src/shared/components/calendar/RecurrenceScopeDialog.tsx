// 周期会议的范围选择：编辑、删除共用。只负责选，选完由调用方决定怎么提交。
//
// 叠在抽屉和表单之上（z-110，表单遮罩是 100）。Esc 在 capture 阶段拦下，只关这一层，不连带
// 关掉下面的抽屉或表单。

import { useEffect, useId } from 'react'
import { useTranslation } from 'react-i18next'

import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'

import { useBlockCalendarKeys } from './hooks/useCalendarShortcuts'
import type { RecurrenceScope } from './lib/pendingWrites'

interface Props {
  open: boolean
  /** 一句话说明在选什么，例如「删除哪些场次？」。 */
  body: string
  onSelect: (scope: RecurrenceScope) => void
  onCancel: () => void
  /** 「整个系列」暂时不能选。原因写在 seriesHint。 */
  seriesDisabled?: boolean
  seriesHint?: string
}

export function RecurrenceScopeDialog({
  open,
  body,
  onSelect,
  onCancel,
  seriesDisabled = false,
  seriesHint
}: Props): React.ReactElement | null {
  const { t } = useTranslation()
  const titleId = useId()
  const hintId = useId()
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '[data-anim-card]'
  })
  const { handleTab } = useFocusTrap({ open, containerRef: scopeRef })
  useBlockCalendarKeys(open)

  useEffect(() => {
    if (!open) return
    const handle = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [open, onCancel])

  if (!shouldRender) return null

  return (
    <div
      ref={scopeRef}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={handleTab}
      onClick={(e) => {
        // 表单的遮罩点击会关表单，别让这次点击冒上去。
        e.stopPropagation()
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div data-anim-card className="glass-pop p-5 rounded-[var(--r-pop)] max-w-[340px] mx-4">
        <div id={titleId} className="text-lead text-ink-fg font-medium mb-1">
          {t('calendar.recurrenceScope.title', '周期会议')}
        </div>
        <div className="text-aux text-ink-fg-2 mb-4">{body}</div>
        <div className="flex flex-col gap-2">
          <button
            type="button"
            className="btn-primary"
            data-autofocus
            onClick={() => onSelect('this')}
          >
            {t('calendar.recurrenceScope.this', '仅这一场')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => onSelect('future')}>
            {t('calendar.recurrenceScope.future', '这一场及以后')}
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={seriesDisabled}
            aria-describedby={seriesHint ? hintId : undefined}
            onClick={() => onSelect('series')}
          >
            {t('calendar.recurrenceScope.series', '整个系列')}
          </button>
          {seriesHint && (
            <div id={hintId} className="text-meta text-ink-fg-3 text-center">
              {seriesHint}
            </div>
          )}
          <button type="button" className="text-aux text-ink-fg-3 mt-1" onClick={onCancel}>
            {t('calendar.shared.cancel', '取消')}
          </button>
        </div>
      </div>
    </div>
  )
}
