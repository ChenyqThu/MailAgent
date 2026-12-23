import { useTranslation } from 'react-i18next'

import { TriangleAlert } from '@shared/components/icons'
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
        <div key={code} className="flex items-start gap-2 text-aux text-ink-fg-1">
          <TriangleAlert
            size={14}
            strokeWidth={2}
            className="mt-[3px] shrink-0 text-warn"
            aria-hidden
          />
          <span className="min-w-0 leading-5">{t(libraryWarningLabelKey(code))}</span>
        </div>
      ))}
    </div>
  )
}
