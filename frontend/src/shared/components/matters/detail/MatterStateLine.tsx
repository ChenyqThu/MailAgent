// 标题下的「当前状态」：平时一两行，点开看全文、什么时候由谁更新的，并在原地改。
// 这段话有两个来源：用户自己写，或者助手提案、用户接受。

import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Matter } from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDraft } from '@shared/hooks/useDraft'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { formatMatterDateTime } from '@shared/lib/matterDerive'

import { isEscapeKey, isSubmitKey } from '../matterKeys'

const TEXT_BUTTON =
  'inline-flex h-7 items-center rounded-[var(--r-ctl)] px-2 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50'

export function MatterStateLine({
  matter,
  saving,
  now,
  onSummarySave,
  onRegenerate,
  regenerating = false
}: {
  matter: Matter
  saving: boolean
  now: number
  onSummarySave(summary: string | null, onSaved: () => void): void
  /** 触发一次跟进 run；事项助手关着时不传。 */
  onRegenerate?: () => void
  regenerating?: boolean
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const hintId = useId()
  const [expanded, setExpanded] = useState(false)
  const draftKey = `${matter.public_id}:summary`
  const { draft: kept, save: saveDraft, clear: dropDraft } = useDraft<string>(draftKey)
  const [editing, setEditing] = useState(() => kept !== undefined)
  const [summaryDraft, setSummaryDraft] = useState(() => kept ?? matter.current_summary ?? '')
  // 恢复出来的编辑态不抢焦点：用 J/K 翻到这条事项时，按键不能落进输入框。
  const [focusOnEdit, setFocusOnEdit] = useState(false)
  useEffect(() => {
    if (editing) saveDraft(summaryDraft)
  }, [saveDraft, editing, summaryDraft])
  useKeymapPresence(['mattersSubmit'], editing)
  const summaryValue = matter.current_summary ?? ''
  const normalizedSummaryDraft = summaryDraft.trim() ? summaryDraft : null
  const staleDays =
    matter.summary_at != null ? Math.floor((now - matter.summary_at) / 86_400_000) : null
  const stale = staleDays !== null && staleDays > 14

  const [prevSummarySync, setPrevSummarySync] = useState(() => ({
    editing,
    summary: matter.current_summary
  }))
  if (prevSummarySync.editing !== editing || prevSummarySync.summary !== matter.current_summary) {
    setPrevSummarySync({ editing, summary: matter.current_summary })
    if (!editing) setSummaryDraft(matter.current_summary ?? '')
  }

  const summaryDirty = normalizedSummaryDraft !== (matter.current_summary ?? null)
  const cancelSummary = (): void => {
    dropDraft()
    setSummaryDraft(summaryValue)
    setEditing(false)
  }
  const saveSummary = (): void => {
    if (saving || !summaryDirty) return
    onSummarySave(normalizedSummaryDraft, () => {
      dropDraft()
      setEditing(false)
    })
  }

  const startEditing = (): void => {
    setFocusOnEdit(true)
    setEditing(true)
  }

  if (editing) {
    return (
      <div>
        <textarea
          autoFocus={focusOnEdit}
          rows={5}
          value={summaryDraft}
          onChange={(event) => setSummaryDraft(event.target.value)}
          onKeyDown={(event) => {
            if (isSubmitKey(event)) {
              event.preventDefault()
              saveSummary()
            } else if (isEscapeKey(event)) {
              event.stopPropagation()
              if (summaryDirty) event.currentTarget.blur()
              else cancelSummary()
            }
          }}
          placeholder={t('matters.state.summaryPlaceholder')}
          aria-label={t('matters.state.title')}
          className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-body text-ink-fg outline-none transition-colors duration-fast ease-standard placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:ring-2 focus-visible:ring-coral/70"
        />
        <p className="mt-2 text-meta text-ink-fg-2">{t('matters.state.summaryGuard')}</p>
        <div className="mt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={cancelSummary}
            className="rounded-[var(--r-ctl)] px-2.5 py-1.5 text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            {t('matters.actions.cancel')}
          </button>
          <HoverTip text={t('matters.actions.save')} shortcut="mattersSubmit">
            <button
              type="button"
              disabled={saving || !summaryDirty}
              onClick={saveSummary}
              className="rounded-[var(--r-ctl)] bg-coral/100 px-3 py-1.5 text-aux font-medium text-accent-fg transition-[background-color,transform] duration-fast ease-standard hover:bg-coral-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 active:scale-[0.96] disabled:opacity-50"
            >
              {t('matters.actions.save')}
            </button>
          </HoverTip>
        </div>
      </div>
    )
  }
  if (!matter.current_summary) {
    return (
      <button type="button" onClick={startEditing} className={cn(TEXT_BUTTON, '-ml-2 text-body')}>
        {t('matters.page.stateAdd')}
      </button>
    )
  }
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="block w-full rounded-[var(--r-ctl)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        <span
          className={cn(
            'text-body text-ink-fg-1',
            expanded ? 'block whitespace-pre-wrap' : 'line-clamp-2'
          )}
        >
          {matter.current_summary}
        </span>
      </button>
      {!expanded && stale ? (
        <p className="mt-0.5 text-meta text-warn">
          {t('matters.state.freshnessStale', { count: staleDays })}
        </p>
      ) : null}
      {expanded ? (
        <>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-meta text-ink-fg-3">
            {matter.summary_at != null ? (
              <span className={stale ? 'text-warn' : undefined}>
                {stale
                  ? t('matters.state.freshnessStale', { count: staleDays })
                  : t('matters.state.summaryUpdatedAt', {
                      time: formatMatterDateTime(matter.summary_at, i18n.language)
                    })}
              </span>
            ) : null}
            {matter.summary_by_kind ? (
              <span>{t(`matters.state.summaryBy.${matter.summary_by_kind}`)}</span>
            ) : null}
          </p>
          <div className="-ml-2 mt-1 flex flex-wrap items-center gap-0.5">
            <button
              type="button"
              onClick={startEditing}
              aria-label={`${t('matters.state.title')} ${t('matters.actions.edit')}`}
              className={TEXT_BUTTON}
            >
              {t('matters.actions.edit')}
            </button>
            {onRegenerate ? (
              <HoverTip asChild multiline text={t('matters.state.regenerateHint')}>
                <button
                  type="button"
                  disabled={regenerating}
                  onClick={onRegenerate}
                  aria-describedby={hintId}
                  className={TEXT_BUTTON}
                >
                  {t('matters.state.regenerate')}
                  <span id={hintId} hidden>
                    {t('matters.state.regenerateHint')}
                  </span>
                </button>
              </HoverTip>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
