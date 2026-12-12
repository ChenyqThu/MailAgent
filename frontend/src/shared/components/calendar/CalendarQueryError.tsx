// F21 — query 错误态共享 fallback (阶段 0.4). useCalendarEventsInWindow /
// recurring listQ reject (IPC/HTTP 失败, retry 耗尽) 时不再伪装成
// EmptyState「无日程」假空态, 渲染与空态视觉区分的错误屏 + [重试] refetch.
// CalendarErrorBoundary 只兜 render throw, query reject 走这里 —— 两层正好补上
// 中间最常见的失败面.

import { useTranslation } from 'react-i18next'

import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'

interface Props {
  /** 点 [重试] 触发对应 query 的 refetch. */
  onRetry: () => void
  /** 查询的 error：有就按它说原因，并给「复制详情」。 */
  error?: unknown
}

export function CalendarQueryError({ onRetry, error }: Props): React.ReactElement {
  const { t } = useTranslation()
  return (
    <QueryErrorState
      title={t('calendar.error.title', '日历数据加载失败')}
      hint={
        error == null
          ? t('calendar.error.hint', '暂时连不上本地日历服务。稍等几秒后点「重试」。')
          : undefined
      }
      retryLabel={t('calendar.error.retry', '重试')}
      onRetry={onRetry}
      error={error}
    />
  )
}
