// 邮件列表首次加载时的占位行，几何与 EmailRow 相同（头像 + 三行文字），数据到了不跳版。

import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

/** 占位行高，取带摘要、不带 AI 条的普通行。 */
const ROW_HEIGHT = 80
/** 量不到可视高度时的行数。 */
const FALLBACK_ROWS = 8
/** 发件人、主题、摘要三根条的宽度，按行循环。 */
const BAR_WIDTHS = [
  ['42%', '78%', '92%'],
  ['34%', '62%', '84%'],
  ['50%', '86%', '70%'],
  ['38%', '70%', '88%']
] as const

export function EmailListSkeleton(): React.ReactElement {
  const { t } = useTranslation()
  const hostRef = useRef<HTMLDivElement>(null)
  const [rowCount, setRowCount] = useState(FALLBACK_ROWS)
  useLayoutEffect(() => {
    const height = hostRef.current?.clientHeight ?? 0
    if (height > 0) setRowCount(Math.ceil(height / ROW_HEIGHT))
  }, [])

  return (
    <div
      ref={hostRef}
      role="status"
      aria-label={t('emailList.loading')}
      className="h-full overflow-hidden animate-pulse motion-reduce:animate-none"
    >
      {Array.from({ length: rowCount }, (_, i) => (
        <div
          key={`email-skeleton-${i}`}
          aria-hidden
          className="flex gap-2 py-[11px] pl-10 pr-3.5"
          style={{ height: ROW_HEIGHT }}
        >
          <span className="h-8 w-8 shrink-0 rounded-full bg-ink-3" />
          <span className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
            {BAR_WIDTHS[i % BAR_WIDTHS.length].map((width, line) => (
              <span
                key={`bar-${line}`}
                className="h-2.5 rounded-[var(--r-small)] bg-ink-3"
                style={{ width }}
              />
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}
