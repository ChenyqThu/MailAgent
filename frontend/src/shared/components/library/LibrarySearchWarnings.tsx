import { useTranslation } from 'react-i18next'
import { AlertTriangle } from 'lucide-react'

import { libraryWarningLabelKey } from '@shared/components/command/paletteLibrary'
import { cn } from '@shared/lib/cn'

/** 资料库搜索「查了但没查成」的说明行。`warnings` 是数组，逐条渲染，不取 `[0]`。
 *  中文 1 个字的查询走的就是这条腿：出提示，不出结果。 */
export function LibrarySearchWarnings({
  warnings,
  className
}: {
  warnings: readonly string[]
  className?: string
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (warnings.length === 0) return null
  return (
    <div className={cn('space-y-1', className)}>
      {warnings.map((code) => (
        <div key={code} className="flex items-start gap-1.5 text-micro text-ink-fg-2">
          <AlertTriangle
            size={12}
            strokeWidth={2}
            className="mt-px shrink-0 text-warn"
            aria-hidden
          />
          <span className="min-w-0 leading-snug">{t(libraryWarningLabelKey(code))}</span>
        </div>
      ))}
    </div>
  )
}
