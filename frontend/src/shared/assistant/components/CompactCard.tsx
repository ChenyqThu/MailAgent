import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive } from 'lucide-react'

import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { Surface } from '@shared/components/ui/Surface'
import type { CompactMessageMetadata } from '../../../ai-gateway/compactSelect'

export interface CompactCardData {
  metadata: CompactMessageMetadata
  summary: string
}

function formatTokens(tokens: number): string {
  return tokens >= 1_000 ? `${Math.round(tokens / 100) / 10}K` : String(tokens)
}

/** 一行说明压缩了多少、为什么；展开看用的模型、范围和摘要。 */
export function CompactCard({ data }: { data: CompactCardData }): React.JSX.Element {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const { metadata, summary } = data
  const sizes = [
    metadata.tokensBefore != null &&
      t('chat.compact.before', { tokens: formatTokens(metadata.tokensBefore) }),
    metadata.estimatedTokensAfter != null &&
      t('chat.compact.after', { tokens: formatTokens(metadata.estimatedTokensAfter) })
  ].filter((part): part is string => typeof part === 'string')
  return (
    <Surface padding="none" className="w-full text-aux">
      <button
        type="button"
        className="flex w-full items-start gap-2 px-3 py-2 text-left"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls={detailsId}
      >
        <Archive size={14} strokeWidth={2} aria-hidden className="mt-0.5 shrink-0 text-ink-fg-3" />
        <span className="flex min-w-0 flex-1 flex-wrap gap-x-3 text-ink-fg-2">
          <span className="text-ink-fg">{t('chat.compact.completed')}</span>
          {sizes.map((size) => (
            <span key={size} className="tabular-nums">
              {size}
            </span>
          ))}
          <span>
            {t('chat.compact.why', { reason: t(`chat.compact.reasonValue.${metadata.reason}`) })}
          </span>
        </span>
        <CollapseChevron expanded={expanded} className="mt-0.5" />
      </button>
      <CollapsibleRegion
        expanded={expanded}
        id={detailsId}
        unmountOnExit
        bodyClassName="space-y-2 pb-3 pl-[34px] pr-3"
      >
        <p className="text-ink-fg-3">
          {t('chat.compact.scope', {
            model: metadata.model,
            from: metadata.compactedThroughMessageId,
            to: metadata.firstKeptMessageId
          })}
        </p>
        <pre className="scrollbar-thin max-h-64 overflow-auto whitespace-pre-wrap font-sans text-aux leading-relaxed text-ink-fg-1">
          {summary}
        </pre>
      </CollapsibleRegion>
    </Surface>
  )
}
