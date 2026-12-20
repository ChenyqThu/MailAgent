import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

import type { MatterAttentionSignal } from '@shared/api/types/matter'
import { cn } from '@shared/lib/cn'

// 词表与 tone 判定住在 ./attentionMeta（非组件导出不能与组件同住，见该文件头注）。
import { ATTENTION_META, attentionTone } from './attentionMeta'

export function AttentionPip({ signal }: { signal: MatterAttentionSignal }): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const meta = ATTENTION_META[signal.kind]
  const tone = attentionTone(signal)
  const Icon = meta.icon
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5',
        metaCls,
        tone === 'critical'
          ? 'bg-fail/10 text-fail'
          : tone === 'warn'
            ? 'bg-warn/10 text-warn'
            : 'bg-ai/10 text-ai'
      )}
    >
      <Icon size={10} />
      {t(`matters.attention.kind.${signal.kind}`)}
    </span>
  )
}
