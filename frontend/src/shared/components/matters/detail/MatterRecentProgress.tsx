// 任务下面的「最近的进展」：进展、里程碑、决策和记录按时间写在一起，只露最近几条，
// 全部的和操作日志在右侧面板里。

import { createElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { MatterItem, MatterProgress } from '@shared/api/types/matter'
import { ChevronRightIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { formatMatterAgo, formatMatterDateTime } from '@shared/lib/matterDerive'

import { MATTER_PROGRESS_KIND_ICONS, MATTER_PROGRESS_KIND_TONE_CLASS } from '../matterProgressVocab'
import { MATTER_ITEM_KIND_ICONS, MATTER_ITEM_KIND_TEXT_CLASS } from '../matterVocab'
import { mergeProgress } from './matterTasks'

const SHOWN = 4

const TEXT_BUTTON =
  'inline-flex h-7 items-center gap-1 rounded-[var(--r-ctl)] px-2 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'

export function MatterRecentProgress({
  progress,
  items,
  now,
  locale,
  onAdd,
  onOpenAll
}: {
  progress: readonly MatterProgress[]
  items: readonly MatterItem[]
  now: number
  locale: string
  /** 归档和在废纸篓里的事项不能记 */
  onAdd?: () => void
  onOpenAll(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const entries = mergeProgress(progress, items)
  return (
    <section aria-label={t('matters.recent.title')} className="mt-8">
      <div className="flex min-h-7 items-center gap-1 pl-2.5">
        <h2 className="flex-1 text-meta text-ink-fg-3">{t('matters.recent.title')}</h2>
        {onAdd ? (
          <HoverTip asChild shortcut="mattersProgress">
            <button type="button" onClick={onAdd} className={TEXT_BUTTON}>
              {t('matters.progress.add')}
            </button>
          </HoverTip>
        ) : null}
      </div>
      {entries.length > 0 ? (
        <ul>
          {entries.slice(0, SHOWN).map((entry) => (
            <li key={entry.key} className="flex items-start gap-2.5 px-2.5 py-1.5">
              <span
                role="img"
                aria-label={
                  entry.from === 'progress'
                    ? t(`matters.progress.kind.${entry.row.kind}`)
                    : t(`matters.item.kinds.${entry.row.kind}`)
                }
                className={cn(
                  'mt-[3px] shrink-0',
                  entry.from === 'progress'
                    ? MATTER_PROGRESS_KIND_TONE_CLASS[entry.row.kind]
                    : MATTER_ITEM_KIND_TEXT_CLASS[entry.row.kind]
                )}
              >
                {createElement(
                  entry.from === 'progress'
                    ? MATTER_PROGRESS_KIND_ICONS[entry.row.kind]
                    : MATTER_ITEM_KIND_ICONS[entry.row.kind],
                  { size: 14 }
                )}
              </span>
              <span className="line-clamp-2 min-w-0 flex-1 break-words text-body text-ink-fg-1">
                {entry.row.title}
              </span>
              <time
                title={formatMatterDateTime(entry.at, locale)}
                className="mt-0.5 shrink-0 text-meta tabular-nums text-ink-fg-3"
              >
                {formatMatterAgo(entry.at, now, locale)}
              </time>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2.5 py-1 text-body text-ink-fg-2">{t('matters.recent.empty')}</p>
      )}
      <button type="button" onClick={onOpenAll} className={cn(TEXT_BUTTON, 'ml-0.5 mt-1')}>
        {t(entries.length > 0 ? 'matters.recent.all' : 'matters.timeline.auditLog')}
        <ChevronRightIcon size={12} />
      </button>
    </section>
  )
}
