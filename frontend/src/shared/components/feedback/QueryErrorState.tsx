// 查询失败的共享兜底：与 EmptyState 同一排版，但明确说「没加载出来」并给出「重新加载」。
// 查询 reject（retry 耗尽）时渲染它，不要落进空态分支 —— 空态那句话会被读成「你没有数据」。
//
// 用法约定（D10）：读接口失败一律抛错，只有 404 仍按空返回；每个查询按 isPending → isError →
// 空 → 有数据 判断。已经有旧数据时不要整块换成它，改用 StaleDataNotice 提示数据可能过期。
// 传入 `error` 时正文默认用 describeError 的说法，并多一个「复制详情」放原始报错。

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Check, Copy, RefreshCw } from 'lucide-react'

import { Button } from '@shared/components/ui/button'
import { describeError } from '@shared/lib/describeError'

import { EmptyState } from './EmptyState'

/** 把错误详情写进剪贴板的文字按钮。错误码和原始报错只走这里，不进正文。
 *  结果直接写在按钮上而不是弹 toast：根边界兜住整个应用时 ToastContainer 已经卸载了。 */
export function CopyDetailsButton({
  details,
  label
}: {
  details: string
  label?: ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const [result, setResult] = useState<'copied' | 'copyFailed' | null>(null)
  useEffect(() => {
    if (result === null) return
    const id = setTimeout(() => setResult(null), 2000)
    return () => clearTimeout(id)
  }, [result])
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        Promise.resolve()
          .then(() => navigator.clipboard.writeText(details))
          .then(
            () => setResult('copied'),
            () => setResult('copyFailed')
          )
      }}
    >
      {result === 'copied' ? <Check strokeWidth={2} /> : <Copy strokeWidth={2} />}
      {result === null ? (label ?? t('common.copyDetails')) : t(`common.${result}`)}
    </Button>
  )
}

interface QueryErrorStateProps {
  title: ReactNode
  /** 不传时，有 `error` 就用 describeError 给的原因和下一步。 */
  hint?: ReactNode
  /** 默认 common.reload：这里是重新读数据。重新执行一个失败的动作才叫「重试」。 */
  retryLabel?: ReactNode
  /** 触发对应 query 的 refetch。 */
  onRetry: () => void
  /** 重新加载正在进行：按钮禁用。 */
  retrying?: boolean
  /** 查询的 error；传了才出「复制详情」。 */
  error?: unknown
  fill?: boolean
  className?: string
}

export function QueryErrorState({
  title,
  hint,
  retryLabel,
  onRetry,
  retrying = false,
  error,
  fill,
  className
}: QueryErrorStateProps): React.ReactElement {
  const { t } = useTranslation()
  const described = error != null ? describeError(error, t) : null
  return (
    <EmptyState
      icon={<AlertCircle size={20} strokeWidth={1.75} className="text-coral" />}
      title={title}
      hint={hint ?? described?.message}
      fill={fill}
      className={className}
      action={
        <div className="flex items-center gap-1.5">
          <Button variant="secondary" size="sm" disabled={retrying} onClick={onRetry}>
            <RefreshCw strokeWidth={2} />
            {retryLabel ?? t('common.reload')}
          </Button>
          {described !== null && described.details !== '' && (
            <CopyDetailsButton details={described.details} />
          )}
        </div>
      }
    />
  )
}
