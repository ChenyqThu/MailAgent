// 周期会议的范围选择：编辑、删除共用。只负责选，选完由调用方决定怎么提交。
//
// 叠在抽屉和表单之上（z-110，表单遮罩是 100）。Esc 在 capture 阶段拦下，只关这一层，不连带
// 关掉下面的抽屉或表单。

import { useEffect, useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { OverlayScrim } from '@shared/components/ui/OverlayScrim'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'

import { useBlockCalendarKeys } from './hooks/useCalendarShortcuts'
import type { RecurrenceScope } from './lib/pendingWrites'

interface Props {
  open: boolean
  /** 要做的事，标题和按钮按它写：删除，还是保存修改。 */
  verb: 'delete' | 'save'
  /** 会议名。 */
  title: string
  /** 这一场在哪天（本地当天）。 */
  date: Date
  /** 一句话说明在选什么，例如「删除哪些场次？」。 */
  body: string
  onSelect: (scope: RecurrenceScope) => void
  onCancel: () => void
  /** 「整个系列」暂时不能选。原因写在 seriesHint。 */
  seriesDisabled?: boolean
  seriesHint?: string
  /** 有些修改只能用于整个系列：写在「这一场」「这一场及以后」下面，默认焦点改放「整个系列」。 */
  partialHint?: string
}

export function RecurrenceScopeDialog({
  open,
  verb,
  title,
  date,
  body,
  onSelect,
  onCancel,
  seriesDisabled = false,
  seriesHint,
  partialHint
}: Props): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const titleId = useId()
  const hintId = useId()
  const partialId = useId()
  const preferSeries = partialHint !== undefined && !seriesDisabled
  const primary = verb === 'delete' ? 'destructive' : 'default'
  const name = title.trim() || t('calendar.shared.untitled', '未命名日程')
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
  const day = date.toLocaleDateString(i18n?.language, { month: 'short', day: 'numeric' })

  return (
    // 点击不往上冒：下面表单的遮罩、抽屉所在的页面都不该收到这次点击。
    <div className="contents" role="presentation" onClick={(e) => e.stopPropagation()}>
      <OverlayScrim
        ref={scopeRef}
        className="z-[110] flex items-center justify-center bg-black/40"
        dismiss="free"
        onDismiss={onCancel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleTab}
      >
        <div
          data-anim-card
          className="glass-pop mx-4 w-[340px] max-w-[calc(100%-32px)] rounded-[var(--r-pop)] p-5"
        >
          <div id={titleId} className="mb-1 break-words text-lead font-semibold text-ink-fg">
            {verb === 'delete'
              ? t('calendar.recurrenceScope.titleDelete', '删除「{title}」', { title: name })
              : t('calendar.recurrenceScope.titleSave', '保存对「{title}」的修改', { title: name })}
          </div>
          <div className="mb-4 text-aux text-ink-fg-1">{body}</div>
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant={preferSeries ? 'outline' : primary}
              data-autofocus={preferSeries ? undefined : true}
              aria-describedby={partialHint ? partialId : undefined}
              onClick={() => onSelect('this')}
            >
              {verb === 'delete'
                ? t('calendar.recurrenceScope.deleteThis', '删除 {date} 这一场', { date: day })
                : t('calendar.recurrenceScope.saveThis', '只改 {date} 这一场', { date: day })}
            </Button>
            <Button
              type="button"
              variant="outline"
              aria-describedby={partialHint ? partialId : undefined}
              onClick={() => onSelect('future')}
            >
              {verb === 'delete'
                ? t('calendar.recurrenceScope.deleteFuture', '删除这一场及以后')
                : t('calendar.recurrenceScope.saveFuture', '改这一场及以后')}
            </Button>
            {partialHint && (
              <div id={partialId} className="text-center text-aux text-ink-fg-2">
                {partialHint}
              </div>
            )}
            <Button
              type="button"
              variant={preferSeries ? primary : 'outline'}
              data-autofocus={preferSeries ? true : undefined}
              disabled={seriesDisabled}
              aria-describedby={seriesHint ? hintId : undefined}
              onClick={() => onSelect('series')}
            >
              {verb === 'delete'
                ? t('calendar.recurrenceScope.deleteSeries', '删除整个系列')
                : t('calendar.recurrenceScope.saveSeries', '改整个系列')}
            </Button>
            {seriesHint && (
              <div id={hintId} className="text-center text-aux text-ink-fg-2">
                {seriesHint}
              </div>
            )}
            <Button type="button" variant="ghost" onClick={onCancel}>
              {t('calendar.shared.cancel', '取消')}
            </Button>
          </div>
        </div>
      </OverlayScrim>
    </div>
  )
}
