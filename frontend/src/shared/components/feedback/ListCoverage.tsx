// 列表底部那一行「显示了多少、一共多少」。分页、截断、自动加载下一页的列表都用它，读的人
// 才知道眼前的是全部还是一部分；下一页没读出来时说明计数只覆盖已加载的，不把部分说成全部。
//
// 放在 QueryBoundary 的 children 里用。读取中和没读出来时数量不可知，这一行不出现。

import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { knownCount, type QueryView } from '@shared/hooks/useQueryView'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'

interface ListCoverageProps<T> {
  view: QueryView<T>
  /** 眼前显示了多少条。 */
  shown: number
  /** 服务端给的总数。没有就不写「共」。 */
  total?: number | null
  /** 后面还有没显示的。 */
  hasMore: boolean
  /** 带单位的数量，如 `(n) => t('email.count', { n })` 得到「12 封」。 */
  unitLabel: (n: number) => string
  /** 给了才出「显示更多」。自动加载下一页的列表不用给。 */
  onMore?: () => void
  loadingMore?: boolean
  /** 下一页没读出来时的 error。 */
  moreError?: unknown
  onRetryMore?: () => void
  className?: string
}

export function ListCoverage<T>({
  view,
  shown,
  total,
  hasMore,
  unitLabel,
  onMore,
  loadingMore = false,
  moreError,
  onRetryMore,
  className
}: ListCoverageProps<T>): React.ReactElement | null {
  const { t } = useTranslation()
  const count = knownCount(view, () => shown)
  if (count === null || view.status === 'empty') return null
  const items = unitLabel(count)
  const line = cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-fg-3', className)

  if (moreError != null) {
    return (
      <div role="alert" className={cn(line, 'text-fail')}>
        <span className="min-w-0">
          {t('listCoverage.moreFailed', { items, reason: describeError(moreError, t).message })}
        </span>
        {onRetryMore && (
          <Button variant="ghost" size="sm" pending={loadingMore} onClick={onRetryMore}>
            {t('common.reload')}
          </Button>
        )}
      </div>
    )
  }
  if (!hasMore) return <div className={line}>{t('listCoverage.all', { items })}</div>
  return (
    <div className={line}>
      <span>
        {total != null
          ? t('listCoverage.partialOfTotal', { items, total: unitLabel(total) })
          : t('listCoverage.partial', { items })}
      </span>
      {onMore ? (
        <Button
          variant="ghost"
          size="sm"
          pending={loadingMore}
          pendingLabel={t('listCoverage.loadingMore')}
          onClick={onMore}
        >
          {t('listCoverage.showMore')}
        </Button>
      ) : (
        loadingMore && <span>{t('listCoverage.loadingMore')}</span>
      )}
    </div>
  )
}
