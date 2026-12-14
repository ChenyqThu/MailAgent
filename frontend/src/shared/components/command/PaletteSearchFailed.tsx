// 搜索失败的两种形态，⌘K 和搜索页共用。失败不能显示成「没有匹配」，那会被读成真的没有。

import { useTranslation } from 'react-i18next'
import { AlertTriangle } from 'lucide-react'

import { cn } from '@shared/lib/cn'

export interface SearchFailedProps {
  flatIdx: number
  selected: boolean
  onRetry(): void
}

/** 邮件搜索失败，占住空态的位置。 */
export function EmailSearchFailedTile({
  flatIdx,
  selected,
  onRetry
}: SearchFailedProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="empty-tile">
      <AlertTriangle size={18} strokeWidth={1.75} className="text-warn" aria-hidden />
      <div className="text-aux text-ink-fg-1">{t('palette.email.errorTitle')}</div>
      <div className="text-center text-aux text-ink-fg-2">{t('palette.email.errorHint')}</div>
      <button
        type="button"
        role="option"
        id={`palette-opt-${flatIdx}`}
        data-flat-idx={flatIdx}
        aria-selected={selected}
        onClick={onRetry}
        className={cn(
          'mt-1 rounded-[var(--r-ctl)] border border-ink-border px-2.5 py-1 text-aux text-ink-fg transition hover:bg-ink-fg/[0.08]',
          selected && 'bg-ink-fg/[0.08]'
        )}
      >
        {t('palette.email.searchAgain')}
      </button>
    </div>
  )
}

/** 事项、联系人、资料库这几路失败，只占一行。 */
export function ProviderFailedRow({
  flatIdx,
  selected,
  onRetry
}: SearchFailedProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="px-3">
      <button
        type="button"
        role="option"
        id={`palette-opt-${flatIdx}`}
        data-flat-idx={flatIdx}
        aria-selected={selected}
        onClick={onRetry}
        className={cn('pal-row w-full text-left text-aux', selected && 'is-selected')}
      >
        <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0 text-warn" aria-hidden />
        <span>{t('palette.providerFailed')}</span>
        <span className="text-ink-fg-3" aria-hidden>
          ·
        </span>
        <span className="text-ink-fg">{t('palette.email.searchAgain')}</span>
      </button>
    </div>
  )
}
