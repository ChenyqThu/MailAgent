// 查询失败的共享兜底：与 EmptyState 同一排版，但明确说「没加载出来」并给出「重试」。
// 查询 reject（retry 耗尽）时渲染它，不要落进空态分支 —— 空态那句话会被读成「你没有数据」。

import type { ReactNode } from 'react'
import { AlertCircle, RefreshCw } from 'lucide-react'

import { Button } from '@shared/components/ui/button'

import { EmptyState } from './EmptyState'

interface QueryErrorStateProps {
  title: ReactNode
  hint?: ReactNode
  retryLabel: ReactNode
  /** 触发对应 query 的 refetch。 */
  onRetry: () => void
  fill?: boolean
  className?: string
}

export function QueryErrorState({
  title,
  hint,
  retryLabel,
  onRetry,
  fill,
  className
}: QueryErrorStateProps): React.ReactElement {
  return (
    <EmptyState
      icon={<AlertCircle size={20} strokeWidth={1.75} className="text-coral" />}
      title={title}
      hint={hint}
      fill={fill}
      className={className}
      action={
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RefreshCw strokeWidth={2} />
          {retryLabel}
        </Button>
      }
    />
  )
}
