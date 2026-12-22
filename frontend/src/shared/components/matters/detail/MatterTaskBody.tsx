// 一条任务展开后的内容：说明、清单、时间和来源、归属和派发（行动项才有）、改标题和删除。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { MatterItem, MatterResourceListItem } from '@shared/api/types/matter'
import { LinkIcon } from '@shared/components/icons'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDraft } from '@shared/hooks/useDraft'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { formatMatterAgo, formatMatterDate } from '@shared/lib/matterDerive'

import { isEscapeKey, isSubmitKey } from '../matterKeys'

const TEXT_BUTTON =
  'inline-flex h-7 items-center gap-1 rounded-[var(--r-ctl)] px-2 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50'

export function MatterTaskBody({
  matterId,
  item,
  source,
  now,
  locale,
  busy,
  onStartRename,
  onDescribe,
  onDelete,
  onOpenResource,
  children
}: {
  matterId: string
  item: MatterItem
  source: MatterResourceListItem | undefined
  now: number
  locale: string
  busy: boolean
  onStartRename(): void
  /** 写入失败时 reject，编辑框据此留着。失败提示由调用方给。 */
  onDescribe(description: string | null): Promise<unknown>
  onDelete(): void
  onOpenResource(item: MatterResourceListItem): void
  /** 归属、派发、前置任务、执行历史 */
  children?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const { draft: kept, save, clear } = useDraft<string>(`${matterId}:item:${item.id}:description`)
  const [draft, setDraft] = useState<string | null>(() => kept ?? null)
  // 恢复出来的编辑态不抢焦点。
  const [focusOnEdit, setFocusOnEdit] = useState(false)
  useEffect(() => {
    if (draft !== null) save(draft)
  }, [draft, save])
  useKeymapPresence(['mattersSubmit'], draft !== null)

  const close = (): void => {
    clear()
    setDraft(null)
  }
  const saveDescription = (): void => {
    if (draft === null || busy) return
    const next = draft.trim() || null
    if (next === (item.description ?? null)) close()
    else onDescribe(next).then(close, () => undefined)
  }

  const facts = [
    item.status === 'in_progress' ? t('matters.item.status.in_progress') : null,
    item.due_at !== null && item.status !== 'done'
      ? t('matters.page.due', { date: formatMatterDate(item.due_at, locale) })
      : null,
    item.status === 'done' && item.completed_at !== null
      ? t('matters.item.completedAt', { time: formatMatterAgo(item.completed_at, now, locale) })
      : null
  ].filter((fact): fact is string => fact !== null)

  return (
    <div className="space-y-2">
      {draft !== null ? (
        <div>
          <textarea
            autoFocus={focusOnEdit}
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isSubmitKey(event)) {
                event.preventDefault()
                saveDescription()
              } else if (isEscapeKey(event)) {
                event.stopPropagation()
                if (draft !== (item.description ?? '')) event.currentTarget.blur()
                else close()
              }
            }}
            aria-label={t('matters.item.description')}
            className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 px-2.5 py-1.5 text-body text-ink-fg outline-none focus-visible:border-coral/60"
          />
          <div className="mt-1 flex justify-end gap-1.5">
            <button type="button" onClick={close} className={TEXT_BUTTON}>
              {t('matters.actions.cancel')}
            </button>
            <HoverTip shortcut="mattersSubmit">
              <Button type="button" size="sm" disabled={busy} onClick={saveDescription}>
                {t('matters.actions.save')}
              </Button>
            </HoverTip>
          </div>
        </div>
      ) : item.description ? (
        <div className="[&_.mail-body]:text-body [&_.mail-body]:leading-relaxed [&_.mail-body_p:last-child]:mb-0 [&_.mail-body_p]:mb-2">
          <TranslatedBody text={item.description} />
        </div>
      ) : null}
      {item.checklist.length > 0 ? (
        <ul className="space-y-1 text-body">
          {item.checklist.map((entry) => (
            <li
              key={entry.id}
              className={cn('flex gap-2', entry.done ? 'text-ink-fg-3' : 'text-ink-fg-1')}
            >
              <span aria-hidden>{entry.done ? '✓' : '○'}</span>
              <span className={cn('min-w-0 break-words', entry.done && 'line-through')}>
                {entry.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {facts.length > 0 || source ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-ink-fg-2">
          {facts.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
          {source ? (
            <button
              type="button"
              onClick={() => onOpenResource(source)}
              className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              <LinkIcon size={11} />
              {t('matters.item.source')}
            </button>
          ) : null}
        </p>
      ) : null}
      {children}
      <div className="-ml-2 flex flex-wrap items-center gap-0.5">
        <button type="button" disabled={busy} onClick={onStartRename} className={TEXT_BUTTON}>
          {t('matters.item.editTitle')}
        </button>
        {draft === null ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setFocusOnEdit(true)
              setDraft(item.description ?? '')
            }}
            className={TEXT_BUTTON}
          >
            {t(item.description ? 'matters.tasks.descriptionEdit' : 'matters.tasks.descriptionAdd')}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={onDelete}
          className={cn(TEXT_BUTTON, 'hover:text-fail')}
        >
          {t('matters.item.deleteItem')}
        </button>
      </div>
    </div>
  )
}
