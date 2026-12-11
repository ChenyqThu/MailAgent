import { useTranslation } from 'react-i18next'

import { Disclosure } from '@shared/components/ui/Disclosure'
import { redactSecrets } from '@shared/lib/redactSecrets'

/** 原始报错，默认收起。正文写人话，这里留给排查问题时看。 */
export function TechnicalDetails({
  raw,
  className
}: {
  raw: string
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Disclosure title={t('agents.reports.technicalDetails')} className={className}>
      <p className="select-text whitespace-pre-wrap text-left font-mono text-meta text-ink-fg-2 [overflow-wrap:anywhere]">
        {redactSecrets(raw)}
      </p>
    </Disclosure>
  )
}
