// 刷新失败但手里还有上一次的数据：保留内容，在上方加一行说明它可能过期，并给「重新加载」。
// TanStack Query 在 refetch 失败时会留着旧 data、同时 isError 为 true —— 这时用它，
// 不要把已经能看的内容整块换成 QueryErrorState。

import { useTranslation } from 'react-i18next'

import { HistoryIcon, RefreshCwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'

interface StaleDataNoticeProps {
  /** 手里那份数据的取得时刻（query 的 dataUpdatedAt，epoch 毫秒）。 */
  updatedAt: number
  onRetry?: () => void
  className?: string
}

export function StaleDataNotice({
  updatedAt,
  onRetry,
  className
}: StaleDataNoticeProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const time = new Date(updatedAt).toLocaleString(i18n.language, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
  return (
    <div
      role="status"
      className={cn('flex items-center gap-2 px-1 text-aux text-ink-fg-2', className)}
    >
      <HistoryIcon size={14} active={false} aria-hidden className="shrink-0 text-ink-fg-3" />
      <span className="min-w-0 flex-1">{t('errors.staleData', { time })}</span>
      {onRetry && (
        <Button variant="ghost" size="sm" onClick={onRetry} className="shrink-0">
          <RefreshCwIcon />
          {t('common.reload')}
        </Button>
      )}
    </div>
  )
}
