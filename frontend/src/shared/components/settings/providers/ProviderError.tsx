import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { cn } from '@shared/lib/cn'
import { providerErrorText } from './providerErrorText'

export function ProviderErrorNote({
  title,
  error,
  known,
  action,
  className
}: {
  /** 哪个动作失败；正文里已经说清时不传。 */
  title?: string
  error: unknown
  known?: readonly string[]
  action?: React.ReactNode
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  const { message, details, unknown } = providerErrorText(error, t, known)
  return (
    <div
      role="alert"
      className={cn('min-w-0 rounded-md bg-fail/10 px-2.5 py-1.5 text-aux text-fail', className)}
    >
      {title && <p className="font-medium">{title}</p>}
      <p>{message}</p>
      {unknown && (
        <p className="mt-0.5 whitespace-pre-wrap break-words text-ink-fg-2">{details}</p>
      )}
      {(action || details !== '') && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {action}
          {details !== '' && <CopyDetailsButton details={details} />}
        </div>
      )}
    </div>
  )
}
