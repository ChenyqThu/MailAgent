// 首次建立通讯录的进度条：后台自动扫描，列表照常可用。关掉它不影响扫描，只是这次打开期间不再显示。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ContactBackfillProgress } from '@shared/api/types/contact'
import { X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'

export function BackfillBar({
  progress
}: {
  progress: ContactBackfillProgress | undefined
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [dismissed, setDismissed] = useState(false)
  if (!progress || progress.drained || dismissed || progress.total === 0) return null
  const ratio = Math.min(1, progress.scanned / Math.max(1, progress.total))
  const percent = Math.round(ratio * 100)
  return (
    <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--hairline)] py-2 pl-4 pr-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-aux text-ink-fg-1">
          {t('contacts.backfill.progress', {
            scanned: progress.scanned,
            total: progress.total
          })}
        </div>
        <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-ink-fg/10">
          <div
            className="h-full rounded-full bg-ink-fg-2 transition-[width] duration-slow ease-standard"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
      <span className="shrink-0 text-aux tabular-nums text-ink-fg-2">{percent}%</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t('contacts.backfill.dismiss')}
        onClick={() => setDismissed(true)}
        className="size-6 shrink-0 px-0 text-ink-fg-2 [&_svg]:size-3.5"
      >
        <X />
      </Button>
    </div>
  )
}
