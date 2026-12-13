import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import {
  CheckCircle2,
  FileCheck,
  Info,
  Pencil,
  RefreshCw,
  TriangleAlert
} from 'lucide-react'

import type { Matter } from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { formatMatterAgo } from '@shared/lib/matterDerive'

import { isEscapeKey, isSubmitKey } from '../matterKeys'
import { MatterSectionLabel } from './MatterDetailControls'
import { clearMatterEditDraft, readMatterEditDraft, writeMatterEditDraft } from './matterEditDrafts'

/**
 * 「当前状态 · 已接受」卡（设计 detail.jsx:339-362）。
 *
 * 🔴 只管**已接受的摘要**：背景与目标、完成标志已拆到 `GoalCard` 并排在它之前
 * （G-06 / 补充规格 §5.1）。别再往这里加目标相关的东西 —— 两者的写入语义不同，
 * 摘要走「Agent 提案 → 你接受」，目标是用户自己写的（HANDOFF §3 硬约束①）。
 */
export function StateCard({
  matter,
  saving,
  now,
  locale,
  onSummarySave,
  onRegenerate,
  regenerating = false
}: {
  matter: Matter
  saving: boolean
  now: number
  locale: string
  onSummarySave(summary: string | null, onSaved: () => void): void
  /** 触发一次跟进 run；agent flag 关时不传，只留新鲜度指示。 */
  onRegenerate?: () => void
  regenerating?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  const hintId = useId()
  const draftKey = `${matter.public_id}:summary`
  const [summaryEditing, setSummaryEditing] = useState(
    () => readMatterEditDraft(draftKey) !== undefined
  )
  const [summaryDraft, setSummaryDraft] = useState(
    () => readMatterEditDraft<string>(draftKey) ?? matter.current_summary ?? ''
  )
  // 恢复出来的编辑态不抢焦点（同 GoalCard）。
  const [focusOnEdit, setFocusOnEdit] = useState(false)
  useEffect(() => {
    if (summaryEditing) writeMatterEditDraft(draftKey, summaryDraft)
  }, [draftKey, summaryEditing, summaryDraft])
  useKeymapPresence(['mattersSubmit'], summaryEditing)
  const summaryValue = matter.current_summary ?? ''
  const normalizedSummaryDraft = summaryDraft.trim() ? summaryDraft : null
  // G-10 新鲜度（设计 detail.jsx:340-350）：>14 天 warn「已 N 天未更新」，否则「{ago}由你接受」
  // （直接编辑走的也是隐藏 accepted Manual Update 路径，「由你接受」对两种来源都成立）。
  const staleDays =
    matter.summary_at != null ? Math.floor((now - matter.summary_at) / 86_400_000) : null
  const stale = staleDays !== null && staleDays > 14

  const [prevSummarySync, setPrevSummarySync] = useState(() => ({
    editing: summaryEditing,
    summary: matter.current_summary
  }))
  if (
    prevSummarySync.editing !== summaryEditing ||
    prevSummarySync.summary !== matter.current_summary
  ) {
    setPrevSummarySync({ editing: summaryEditing, summary: matter.current_summary })
    if (!summaryEditing) setSummaryDraft(matter.current_summary ?? '')
  }

  const summaryDirty = normalizedSummaryDraft !== (matter.current_summary ?? null)
  const cancelSummary = (): void => {
    clearMatterEditDraft(draftKey)
    setSummaryDraft(summaryValue)
    setSummaryEditing(false)
  }
  const saveSummary = (): void => {
    if (saving || !summaryDirty) return
    onSummarySave(normalizedSummaryDraft, () => {
      clearMatterEditDraft(draftKey)
      setSummaryEditing(false)
    })
  }

  return (
    <section>
      {/* D8 —— 分节标签移出卡片、带 icon（设计 detail.jsx:350 `<RailLabel icon="filecheck">`）。
          微调项：视觉标题带「· 已接受」后缀，但 `matters.state.title` 键保持原值 ——
          它参与下面编辑按钮的 aria-label 组合（MatterStateCard.test 断言），后缀只进视觉层。 */}
      <MatterSectionLabel
        icon={<FileCheck size={12} className="shrink-0 text-ink-fg-2" />}
        right={
          <span className="flex shrink-0 items-center gap-1.5">
            {staleDays !== null ? (
              <span
                className={cn(
                  'inline-flex items-center gap-1',
                  microCls,
                  stale ? 'text-warn' : 'text-ink-fg-3'
                )}
              >
                {stale ? <TriangleAlert size={11} /> : <CheckCircle2 size={11} />}
                {stale
                  ? t('matters.state.freshnessStale', { count: staleDays })
                  : t('matters.state.freshnessFresh', {
                      time: formatMatterAgo(matter.summary_at as number, now, locale)
                    })}
              </span>
            ) : null}
            {onRegenerate ? (
              <HoverTip
                text={`${t('matters.state.regenerate')}\n${t('matters.state.regenerateHint')}`}
                side="left"
              >
                <button
                  type="button"
                  disabled={regenerating}
                  onClick={onRegenerate}
                  aria-label={t('matters.state.regenerate')}
                  aria-describedby={hintId}
                  className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
                >
                  <RefreshCw size={12} className={regenerating ? 'animate-spin' : undefined} />
                  <span id={hintId} hidden>
                    {t('matters.state.regenerateHint')}
                  </span>
                </button>
              </HoverTip>
            ) : null}
            {!summaryEditing ? (
              <HoverTip asChild text={`${t('matters.state.title')} ${t('matters.actions.edit')}`}>
                <button
                  type="button"
                  onClick={() => {
                    setFocusOnEdit(true)
                    setSummaryEditing(true)
                  }}
                  aria-label={`${t('matters.state.title')} ${t('matters.actions.edit')}`}
                  className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                >
                  <Pencil size={12} />
                </button>
              </HoverTip>
            ) : null}
          </span>
        }
      >
        {t('matters.state.title')}
        <span aria-hidden className="font-normal normal-case tracking-normal text-ink-fg-3">
          {' '}
          · {t('matters.state.titleAccepted')}
        </span>
      </MatterSectionLabel>
      <div className="rounded-[var(--r-card)] border border-ink-border bg-ink-1/75 p-4">
        {summaryEditing ? (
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
        ) : (
          <>
            <p className="whitespace-pre-wrap text-body text-ink-fg-1">
              {matter.current_summary || t('matters.state.noSummary')}
            </p>
            {matter.current_summary && (matter.summary_at != null || matter.summary_by_kind) ? (
              <p className="mt-2 flex flex-wrap items-center gap-2 text-meta text-ink-fg-2">
                {matter.summary_at != null ? (
                  <span>
                    {t('matters.state.summaryUpdatedAt', {
                      time: new Date(matter.summary_at).toLocaleString()
                    })}
                  </span>
                ) : null}
                {matter.summary_by_kind ? (
                  <span>{t(`matters.state.summaryBy.${matter.summary_by_kind}`)}</span>
                ) : null}
                <HoverTip text={t('matters.state.summaryGuard')}>
                  <span
                    role="img"
                    tabIndex={0}
                    aria-label={t('matters.state.summaryGuard')}
                    className="rounded-[var(--r-ctl)] text-ink-fg-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                  >
                    <Info size={12} />
                  </span>
                </HoverTip>
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
