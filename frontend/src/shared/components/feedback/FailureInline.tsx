// 行内失败的唯一出口：就地说明哪一步没成，加上原因和下一步。原始报错、错误码只在
// 「复制详情」里。一次动作的失败弹提示用 toastFailure；整块内容没读出来用 QueryErrorState。

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw } from 'lucide-react'

import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'
import { describeError, type DescribedError } from '@shared/lib/describeError'

import { CopyDetailsButton } from './QueryErrorState'

interface FailureInlineProps {
  /** 哪一步没成。 */
  title: string
  error?: unknown
  /** 给了就不再用 describeError 归类：工具失败结果走 describeToolError，领域特有的码先用
   *  `describeError(err, t, { codeText })` 换成自己的说法再传进来。 */
  described?: DescribedError
  /** 重新执行失败的那一步。重发也不会成功的失败不要传。 */
  onRetry?: () => void
  retrying?: boolean
  /** 其他补救动作（「去设置」「让 AI 重试」），排在最后。 */
  action?: ReactNode
  className?: string
}

export function FailureInline({
  title,
  error,
  described,
  onRetry,
  retrying = false,
  action,
  className
}: FailureInlineProps): React.JSX.Element {
  const { t } = useTranslation()
  const { message, details } = described ?? describeError(error, t)
  return (
    <div className={cn('flex items-start gap-2 text-meta text-fail', className)}>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p>{message}</p>
      </div>
      {onRetry && (
        <Button variant="ghost" size="sm" pending={retrying} onClick={onRetry}>
          <RotateCcw strokeWidth={2} />
          {t('common.retry')}
        </Button>
      )}
      {details !== '' && <CopyDetailsButton details={details} />}
      {action}
    </div>
  )
}
