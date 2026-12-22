import {
  Check,
  CheckCircle2,
  Edit3,
  Link,
  ListChecks,
  Milestone,
  Plus,
  RefreshCcw,
  Shield,
  Sparkles,
  SquarePen,
  TriangleAlert,
  X,
  Zap
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MATTER_HEALTH_VALUES, MATTER_PRIORITIES, MATTER_STATUSES } from '@shared/api/types/matter'
import type {
  Matter,
  MatterChangeKind,
  MatterHealth,
  MatterPriority,
  MatterProposalChange,
  MatterResourceListItem,
  MatterStatus,
  MatterUpdate
} from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useEnterAnimation } from '@shared/hooks/useEnterAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatMatterDateTime } from '@shared/lib/matterDerive'

import {
  DueDateControl,
  HealthMenu,
  PriorityMenu,
  StatusMenu
} from './detail/MatterDetailControls'
import { waitingContextText } from './detail/waitingContext'
import { diffGoalChecks } from './goalChecksDiff'
import { isDialogEscape, isSubmitKey } from './matterKeys'
import {
  DOC_PROVIDER_ICONS,
  LIBRARY_RESOURCE_ICON,
  RESOURCE_KIND_ICONS,
  isLibraryFileResource,
  matterProviderName
} from './matterResource'
import { MATTER_LOW_CONFIDENCE } from './matterVocab'

// 逐项照设计原型 review.jsx 的 `CHANGE_KIND` 词表（icon + tone + label + hint 四件）。
// 🔴 改动前三处不符：action/resource 的 tone 用了 ai（稿子是 info）、两条 hint 是空的、
// 五项全都没有 icon；label/hint 还是**硬编码中文**，英文用户直接看到中文。
// 🔴 值域 = `MATTER_CHANGE_KINDS`，少一个成员这张卡在渲染那条 change 时**当场崩**——所以
// 显式标 `Record<MatterChangeKind, …>` 把穷尽性钉进编译期（tsconfig 的 noImplicitAny:false
// 会让无标注的 `kindMeta[change.kind]` 静默变成 any，08-25 加 progress 时差点漏成运行时崩）。
const kindMeta: Record<MatterChangeKind, { icon: LucideIcon; tone: string }> = {
  fact: { icon: CheckCircle2, tone: 'text-ok' }, // checkcircle / success
  inference: { icon: Zap, tone: 'text-warn' }, // zap / warn
  field: { icon: SquarePen, tone: 'text-fail' }, // edit / critical
  action: { icon: ListChecks, tone: 'text-info' }, // listcheck / info
  resource: { icon: Link, tone: 'text-info' }, // link / info
  // task 08-25 —— 记一条进展（跟进 run 维护「事情脉络」的唯一通道）。
  progress: { icon: Milestone, tone: 'text-ai' }
} as const

const statusTone: Record<MatterStatus, string> = {
  inbox: 'bg-ink-4 text-ink-fg-2',
  planned: 'bg-info/10 text-info',
  active: 'bg-coral/10 text-coral',
  waiting: 'bg-warn/10 text-warn',
  blocked: 'bg-fail/10 text-fail',
  monitoring: 'bg-ai/10 text-ai',
  done: 'bg-ok/10 text-ok',
  canceled: 'bg-ink-4 text-ink-fg-2'
}

const healthTone: Record<MatterHealth, string> = {
  unknown: 'bg-ink-4 text-ink-fg-2',
  on_track: 'bg-ok/10 text-ok',
  at_risk: 'bg-warn/10 text-warn',
  off_track: 'bg-fail/10 text-fail'
}

export interface ReviewAcceptPayload {
  selectedIds: string[]
  editedSummary: string | null
  editedChanges: Array<{ change_id: string; after?: unknown; text?: string | null }>
}

interface MatterUpdateReviewProps {
  matter: Matter
  update: MatterUpdate
  /** 事项已关联的资料，证据链接据此显示标题。 */
  resources?: readonly MatterResourceListItem[]
  busy?: boolean
  error?: string | null
  onClose(): void
  onAccept(payload: ReviewAcceptPayload): void
  onReject(reason: string): void
  onOpenResource?(resourceId: number): void
  /** 提案失效后的出口：跑一轮新的跟进。不传 = 不渲染按钮（上层没接线时不假装有出口）。 */
  onRerun?(): void
  rerunBusy?: boolean
}

export function MatterUpdateReview({
  matter,
  update,
  resources = [],
  busy = false,
  error = null,
  onClose,
  onAccept,
  onReject,
  onOpenResource,
  onRerun,
  rerunBusy = false
}: MatterUpdateReviewProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const sectionHeadCls = useCjkMonoSwap('text-meta font-semibold uppercase tracking-wide', 'text-aux font-semibold')
  // G-32 —— 遮罩 fadeIn + 卡片 popIn。只做进场：调用方是 `{reviewUpdate ? <Review …/> : null}`，
  // 关闭时 update 与挂载条件一起消失，接退场要先把父级数据保活改造一遍（见 useEnterAnimation
  // 头注）。
  const animRef = useEnterAnimation<HTMLDivElement>({
    card: '[data-anim-card]',
    backdrop: true
  })
  const [selected, setSelected] = useState(() => new Set(update.changes.map((change) => change.id)))
  const [editing, setEditing] = useState(false)
  const [summary, setSummary] = useState(update.summary ?? '')
  const [changes, setChanges] = useState(update.changes)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')

  const editedChanges = useMemo(
    () =>
      changes.flatMap((change, index) => {
        const original = update.changes[index]
        if (change.after === original.after && change.text === original.text) return []
        return [{ change_id: change.id, after: change.after, text: change.text }]
      }),
    [changes, update.changes]
  )
  const editedSummary = summary !== (update.summary ?? '') ? summary : null
  const edited = editedSummary !== null || editedChanges.length > 0
  const allSelected = selected.size === changes.length
  // 提案摘要就是「当前状态」的新版本，接受时恒写入（accept_update）。所以只要有摘要，哪怕没有
  // 逐项变化、或一项都没勾，接受也是有效操作 —— 按钮不能因为「零勾选」灰掉。
  const summaryUpdate = summary.trim().length > 0
  const canAccept = !busy && !update.is_stale && (selected.size > 0 || summaryUpdate)
  const accept = (): void => {
    if (canAccept) onAccept({ selectedIds: [...selected], editedSummary, editedChanges })
  }
  const acceptRef = useRef<HTMLButtonElement>(null)
  const laterRef = useRef<HTMLButtonElement>(null)
  const { dialogRef, handleTab } = useFocusTrap({ open: true, ignoreOutsideTargets: true })
  useKeymapPresence(['mattersSubmit'])
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // 菜单和日期面板 portal 在弹窗外，它们的按键也会冒泡到这里。
    const inside = event.currentTarget.contains(event.target as Node)
    const inRejectBox = (event.target as Element).closest('[data-reject-box]') !== null
    if (isSubmitKey(event) && inside && !inRejectBox) {
      event.preventDefault()
      event.stopPropagation()
      accept()
      return
    }
    if (isDialogEscape(event)) {
      event.stopPropagation()
      // 有没提交的编辑或拒绝原因时不关闭，只离开输入框；关闭会把它们丢掉。
      if (!edited && !rejecting) {
        onClose()
        return
      }
      if (rejecting && !reason.trim()) setRejecting(false)
      ;(canAccept && !rejecting ? acceptRef : laterRef).current?.focus()
      return
    }
    handleTab(event)
  }
  // 运行编号和事件范围只在排查问题时有用，收进悬停提示。
  const technicalText = [
    update.agent_run_id == null ? null : t('matters.review.run', { id: update.agent_run_id }),
    update.from_event_id == null && update.to_event_id == null
      ? null
      : t('matters.review.watermark', {
          from: update.from_event_id ?? '—',
          to: update.to_event_id ?? '—'
        })
  ]
    .filter((line) => line !== null)
    .join('\n')
  const createdAt = formatMatterDateTime(update.created_at, i18n.language)
  const acceptLabel =
    changes.length === 0
      ? t('matters.review.acceptSummary')
      : selected.size === 0
        ? t('matters.review.acceptSummaryOnly')
        : allSelected
          ? t('matters.review.acceptAll')
          : t('matters.review.acceptSelected', { count: selected.size })

  return (
    <div
      ref={animRef}
      className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4"
      role="presentation"
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div
        ref={dialogRef}
        data-anim-card
        role="dialog"
        aria-modal="true"
        aria-label={t('matters.review.title')}
        className="flex max-h-[88vh] w-full max-w-[720px] flex-col overflow-hidden rounded-[var(--r-card)] border border-[var(--hairline)] bg-ink-2 [box-shadow:var(--pop-shadow)]"
      >
        <header className="flex items-start gap-3 border-b border-[var(--hairline)] px-5 py-4">
          <span className="grid size-8 place-items-center rounded-lg bg-ai/12 text-ai">
            <Sparkles size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lead font-semibold">
              {t('matters.review.heading', { title: matter.title })}
            </h2>
            <p className="mt-1 text-aux text-ink-fg-2">
              <span className="font-mono">{matter.public_id}</span> ·{' '}
              {technicalText ? (
                <HoverTip portal side="bottom" text={technicalText}>
                  {createdAt}
                </HoverTip>
              ) : (
                createdAt
              )}
            </p>
            <div className="mt-2 flex gap-2">
              {update.confidence != null ? (
                <span className="rounded-full bg-ai/10 px-2 py-1 text-aux text-ai">
                  {t('matters.review.confidence', { value: Math.round(update.confidence * 100) })}
                </span>
              ) : null}
              {update.is_stale ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-fail/10 px-2 py-1 text-aux text-fail">
                  <TriangleAlert size={11} />
                  {t('matters.review.stale')}
                </span>
              ) : null}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 scrollbar-thin">
          <div className="flex items-center justify-between">
            <h3 className={cn(sectionHeadCls, 'text-ink-fg-3')}>
              {t('matters.review.proposedSummary')}
            </h3>
            <button
              type="button"
              onClick={() => setEditing((value) => !value)}
              className="inline-flex items-center gap-1 text-aux text-ai"
            >
              {editing ? <Check size={12} /> : <Edit3 size={12} />}
              {editing ? t('matters.review.finishEdit') : t('matters.review.editAccept')}
            </button>
          </div>
          {editing ? (
            <textarea
              rows={6}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              className="mt-2 w-full rounded-[var(--r-ctl)] border border-ai/40 bg-ink-2 p-3 text-body outline-none"
            />
          ) : (
            <div className="mt-2 rounded-[var(--r-card)] bg-[var(--surface-card)] p-4 text-body leading-6">
              {summary}
            </div>
          )}
          <details className="mt-2">
            <summary className="cursor-pointer text-aux text-ink-fg-2">
              {t('matters.review.compare')}
            </summary>
            <p className="mt-2 rounded-lg border border-dashed border-ink-border p-3 text-aux text-ink-fg-2">
              {matter.current_summary || '—'}
            </p>
          </details>

          <div className="mt-5 flex items-center justify-between">
            <h3 className={cn(sectionHeadCls, 'text-ink-fg-3')}>
              {t('matters.review.changes', {
                selected: selected.size,
                total: changes.length
              })}
            </h3>
            {changes.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setSelected(allSelected ? new Set() : new Set(changes.map((change) => change.id)))
                }
                className="text-aux text-ai"
              >
                {allSelected ? t('matters.review.clearAll') : t('matters.review.selectAll')}
              </button>
            ) : null}
          </div>
          {changes.length === 0 ? (
            <p className="mt-2 text-aux text-ink-fg-3">{t('matters.review.noChanges')}</p>
          ) : null}
          <div className="mt-2 space-y-2">
            {changes.map((change, index) => (
              <ChangeRow
                key={change.id}
                change={change}
                selected={selected.has(change.id)}
                editing={editing}
                onToggle={() =>
                  setSelected((current) => {
                    const next = new Set(current)
                    if (next.has(change.id)) next.delete(change.id)
                    else next.add(change.id)
                    return next
                  })
                }
                onChange={(next) =>
                  setChanges((current) =>
                    current.map((item, itemIndex) => (itemIndex === index ? next : item))
                  )
                }
                resources={resources}
                onOpenResource={onOpenResource}
              />
            ))}
          </div>

          {update.original_proposal.open_questions?.length ? (
            <div className="mt-5">
              <h3 className={cn(sectionHeadCls, 'text-ink-fg-3')}>
                {t('matters.review.questions')}
              </h3>
              {update.original_proposal.open_questions.map((question) => (
                <p
                  key={question}
                  className="mt-2 rounded-lg border border-warn/25 bg-warn/[0.06] p-3 text-aux"
                >
                  {question}
                </p>
              ))}
            </div>
          ) : null}
          {update.is_stale ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-aux text-fail">{t('matters.review.staleHint')}</p>
              {onRerun ? (
                <button
                  type="button"
                  disabled={rerunBusy}
                  onClick={onRerun}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border px-2.5 py-1.5 text-aux disabled:opacity-50"
                >
                  <RefreshCcw size={12} className={rerunBusy ? 'animate-spin' : undefined} />
                  {t('matters.review.staleRerun')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* 报错与拒绝原因放在滚动区之外、紧贴底栏：滚到哪里都看得见。 */}
        {error ? (
          <div
            role="alert"
            className="mx-5 mt-3 flex items-start gap-2 rounded-lg border border-fail/30 bg-fail/[0.07] p-3 text-aux text-fail"
          >
            <RefreshCcw size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}
        {rejecting ? (
          <div data-reject-box className="mx-5 mt-3 rounded-lg border border-fail/25 p-3">
            <label htmlFor="matter-update-reject-reason" className="text-aux font-medium">
              {t('matters.review.rejectReason')}
            </label>
            <textarea
              id="matter-update-reject-reason"
              autoFocus
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="mt-2 w-full rounded-lg border border-ink-border bg-ink-2 p-2"
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => onReject(reason.trim())}
                className="rounded-lg bg-fail px-3 py-2 text-aux text-white disabled:opacity-50"
              >
                {t('matters.review.confirmReject')}
              </button>
              <button
                type="button"
                onClick={() => setRejecting(false)}
                className="rounded-lg border border-ink-border px-3 py-2 text-aux"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : null}

        <footer className="flex items-center gap-2 border-t border-[var(--hairline)] px-5 py-3">
          <Shield size={13} className="text-ink-fg-3" />
          <span className={cn('min-w-0 flex-1 text-ink-fg-2', metaCls)}>
            {edited ? t('matters.review.editedArchive') : t('matters.review.rejectArchive')}
          </span>
          <button
            type="button"
            onClick={() => setRejecting(true)}
            className="rounded-lg px-3 py-2 text-aux hover:bg-ink-3"
          >
            {t('matters.review.reject')}
          </button>
          <button
            ref={laterRef}
            type="button"
            onClick={onClose}
            className="rounded-lg border border-ink-border px-3 py-2 text-aux"
          >
            {t('matters.review.later')}
          </button>
          <HoverTip portal text={acceptLabel} shortcut="mattersSubmit">
            <button
              ref={acceptRef}
              type="button"
              disabled={!canAccept}
              onClick={accept}
              className="rounded-lg bg-ai px-3 py-2 text-aux font-medium text-accent-fg disabled:opacity-50"
            >
              {acceptLabel}
            </button>
          </HoverTip>
        </footer>
      </div>
    </div>
  )
}

function ChangeRow({
  change,
  selected,
  editing,
  resources,
  onToggle,
  onChange,
  onOpenResource
}: {
  change: MatterProposalChange
  selected: boolean
  editing: boolean
  resources: readonly MatterResourceListItem[]
  onToggle(): void
  onChange(change: MatterProposalChange): void
  onOpenResource?(resourceId: number): void
}): React.ReactElement {
  const { t } = useTranslation()
  const meta = kindMeta[change.kind]
  const confidence = change.confidence ?? change.conf
  const field = typeof change.target?.field === 'string' ? change.target.field : 'field'
  const progress = proposedProgress(change)
  const kindLabel = t(`matters.review.changeKind.${change.kind}.label`, {
    defaultValue: t('common.unknownValue')
  })
  // 勾选框的读屏名：字段变更说字段名，其余说这一项的内容，都没有时退回变化类型。
  const adoptName =
    change.kind === 'field'
      ? t(`matters.eventField.${field}`, { defaultValue: kindLabel })
      : change.text?.trim() || change.resource?.title?.trim() || kindLabel

  return (
    <article
      className={`rounded-[var(--r-card)] bg-[var(--surface-card)] p-3 ${selected ? '' : 'opacity-60'}`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          aria-label={t('matters.review.adoptChange', { name: adoptName })}
          className="mt-1"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full bg-ink-3 px-2 py-1 text-aux ${meta.tone}`}
            >
              <meta.icon size={11} />
              {kindLabel}
            </span>
            {confidence != null ? (
              <HoverTip asChild text={t('matters.review.confidenceHint')}>
                <span
                  className={cn(
                    'text-aux',
                    confidence < MATTER_LOW_CONFIDENCE ? 'text-warn' : 'text-ink-fg-3'
                  )}
                >
                  {t('matters.review.confidence', { value: Math.round(confidence * 100) })}
                </span>
              </HoverTip>
            ) : null}
            {(change.sources?.length ?? 0) === 0 && change.kind !== 'field' ? (
              <span className="rounded-full bg-warn/10 px-2 py-1 text-aux text-warn">
                {t('matters.review.noDirectSource')}
              </span>
            ) : null}
          </div>
          <p className="mt-2 text-aux text-ink-fg-3">
            {t(`matters.review.changeKind.${change.kind}.hint`, { defaultValue: '' })}
          </p>

          {change.kind === 'field' && field === 'goal_checks' ? (
            // S3 —— 完成标志是**清单**：一行「旧 → 新」会渲染成 [object Object]，
            // 而 owner 需要看到的是「加了哪几条 / 少了哪几条 / 勾掉了哪几条」。
            // 这条 change 不提供行内编辑（整表编辑在事项详情的 GoalCard 里，
            // 这里只做「接受 / 不接受」的判断）。
            <GoalChecksDiff before={change.before} after={change.after} />
          ) : change.kind === 'field' && (field === 'background' || field === 'goal') ? (
            // S3 —— 背景与目标是长文本：挤进一行读不了，单行 input 也编辑不了。
            // v61 起两者是两个独立字段，各自单独提案、单独评审。
            <div className="mt-2 space-y-2 text-body">
              <div className="text-aux text-ink-fg-3">{t(`matters.eventField.${field}`)}</div>
              <p className="whitespace-pre-wrap rounded bg-ink-3 p-2 text-ink-fg-2">
                {String(change.before ?? '—')}
              </p>
              {editing ? (
                <textarea
                  value={String(change.after ?? '')}
                  onChange={(event) => onChange({ ...change, after: event.target.value })}
                  className="min-h-[6rem] w-full rounded border border-ai/35 bg-ink-2 p-2"
                />
              ) : (
                <p className="whitespace-pre-wrap rounded bg-ai/10 p-2 text-ai">
                  {String(change.after ?? '—')}
                </p>
              )}
            </div>
          ) : change.kind === 'field' ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-body">
              <strong className="font-medium">
                {enumLabel(t, 'matters.eventField', field, { onUnknown: 'generic' }).text}
              </strong>
              <FieldValue field={field} value={change.before} />
              <span>→</span>
              {editing ? (
                <FieldEditor
                  field={field}
                  value={change.after}
                  onChange={(after) => onChange({ ...change, after })}
                />
              ) : (
                <FieldValue field={field} value={change.after} accent />
              )}
            </div>
          ) : editing ? (
            <textarea
              value={change.text ?? ''}
              onChange={(event) => onChange({ ...change, text: event.target.value })}
              className="mt-2 w-full rounded border border-ai/35 bg-ink-2 p-2"
            />
          ) : (
            <p className="mt-2 text-body">{change.text}</p>
          )}

          {progress ? <NewProgressCard progress={progress} /> : null}

          {change.resource ? <NewResourceCard resource={change.resource} /> : null}

          {change.reason ? (
            <p className="mt-2 text-aux text-ink-fg-2">
              {t('matters.review.changeReason', { reason: change.reason })}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-1">
            {change.sources?.map((source) =>
              source.resource_id != null ? (
                <CitationButton
                  key={`res-${source.resource_id}`}
                  resourceId={source.resource_id}
                  title={
                    resources.find((item) => item.resource.id === source.resource_id)?.resource
                      .title ?? null
                  }
                  onOpen={onOpenResource}
                />
              ) : (
                // 同提案里正在新建的资料：还没有 resource_id，点不开也不该假装能点开。
                <span
                  key={`chg-${source.change_id}`}
                  className="inline-flex items-center gap-1 rounded-full bg-ink-3 px-2 py-1 text-aux text-ink-fg-2"
                >
                  <Link size={10} />
                  {t('matters.review.pendingCitation')}
                </span>
              )
            )}
          </div>
        </div>
      </div>
    </article>
  )
}

function CitationButton({
  resourceId,
  title,
  onOpen
}: {
  resourceId: number
  title: string | null
  onOpen?(resourceId: number): void
}): React.ReactElement {
  const { t } = useTranslation()
  const label = title || t('matters.review.citationUntitled')
  return (
    <HoverTip portal text={t('matters.review.citationId', { id: resourceId })}>
      <button
        type="button"
        onClick={() => onOpen?.(resourceId)}
        className="inline-flex max-w-[260px] items-center gap-1 rounded-full bg-ink-3 px-2 py-1 text-aux text-ai"
        aria-label={t('matters.review.openCitation', { title: label })}
      >
        <Link size={10} className="shrink-0" />
        <span className="truncate">{label}</span>
      </button>
    </HoverTip>
  )
}

/** 提案里「记一条进展」的载荷（task 08-25）。
 *
 *  🔴 这里做**运行时**读取而不是给 `MatterProposalChange` 加一个 `progress?:` 字段：形状权威
 *  在 Python（`MatterProposalProgress` / `run_service._validate_changes`），而这张卡要能渲染
 *  历史提案里的存量形状。读不出主句就当没有 —— 一条空卡比不显示更糟（owner 会以为它没内容）。 */
interface ProposedProgress {
  kind: string
  title: string
  body: string
  happened_at: number | null
}

function proposedProgress(change: MatterProposalChange): ProposedProgress | null {
  if (change.kind !== 'progress') return null
  const raw = (change as { progress?: unknown }).progress
  if (raw == null || typeof raw !== 'object') return null
  const spec = raw as Record<string, unknown>
  const title = typeof spec.title === 'string' ? spec.title.trim() : ''
  if (!title) return null
  return {
    kind: typeof spec.kind === 'string' ? spec.kind : 'progress',
    title,
    body: typeof spec.body === 'string' ? spec.body.trim() : '',
    happened_at: typeof spec.happened_at === 'number' ? spec.happened_at : null
  }
}

/** 「将记入进展」的条目卡。owner 是在这个界面上按接受的 —— 主句、类型、发生时间三样都要在场，
 *  否则就是盲签一条会长期留在事情脉络里的记录。 */
function NewProgressCard({ progress }: { progress: ProposedProgress }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  return (
    <div className="mt-2 rounded-[var(--r-ctl)] border border-ai/30 bg-ai/[0.06] p-2.5">
      <p className="flex items-center gap-1.5 text-aux font-medium text-ai">
        <Milestone size={11} />
        {t('matters.review.newProgress.badge')}
        <span className={cn('rounded-full bg-ai/10 px-1.5', metaCls)}>
          {/* kind 标签与进展 tab 同键（matters.progress.kind.*）——评审卡不留第二份五联文案。 */}
          {enumLabel(t, 'matters.progress.kind', progress.kind, { onUnknown: 'generic' }).text}
        </span>
      </p>
      <p className="mt-1.5 text-body font-medium">{progress.title}</p>
      {progress.body ? (
        <p className="mt-1 whitespace-pre-wrap text-aux leading-5 text-ink-fg-2">{progress.body}</p>
      ) : null}
      <p className={cn('mt-1.5 text-ink-fg-3', metaCls)}>
        {progress.happened_at != null
          ? t('matters.review.newProgress.happenedAt', {
              time: new Date(progress.happened_at).toLocaleString(i18n.language)
            })
          : t('matters.review.newProgress.happenedNow')}
      </p>
      <p className="mt-1 text-aux text-ink-fg-3">{t('matters.review.newProgress.hint')}</p>
    </div>
  )
}

/** 「将新建关联」的资料卡。owner 是在这个界面上按下接受的 —— 看不清 provider / 标题 /
 *  链接就等于盲签，所以这三样必须在场，且明说"接受后才会关联进来"。
 *
 *  V3-26：再加一段**内容摘要**（H3§6.2「建议卡片上要显示这段摘要，并标注它是『沿用邮件
 *  自带』还是『Agent 已生成』」）。🔴 来源标注按 provider/kind 判，不另立字段：邮件与会话的
 *  摘要由服务端从那封信自己的 ai_summary 带入（模型写的在归一层就丢了，`summary` 恒 null），
 *  其余 provider 的 `summary` 就是 Agent 写的。两者都没有 = 空态，说实话说"还没有摘要"。 */
function NewResourceCard({
  resource
}: {
  resource: NonNullable<MatterProposalChange['resource']>
}): React.ReactElement {
  const { t } = useTranslation()
  const fromMail =
    resource.provider === 'mailagent' && (resource.kind === 'email' || resource.kind === 'thread')
  const summary = resource.summary?.trim() || ''
  // 🔴 成员索引而非查表函数：react-hooks/static-components 不接受 `const C = fn(...)`
  //（见 matterResource.ts 文末的说明）。与抽屉 / 上下文 tab 同一套图标单源。
  // 🔴 `!!` 不是装饰：判据是函数调用，规则只认语法上可证明是布尔的表达式，调用结果先存进局部
  // 变量也会顺着数据流被判红。
  const isLibraryFile = !!isLibraryFileResource(resource.kind, resource.external_key)
  const Icon =
    (isLibraryFile && LIBRARY_RESOURCE_ICON) ||
    (resource.kind === 'doc' && DOC_PROVIDER_ICONS[resource.provider.toLowerCase()]) ||
    RESOURCE_KIND_ICONS[resource.kind]
  return (
    <div className="mt-2 rounded-[var(--r-ctl)] border border-info/30 bg-info/[0.06] p-2.5">
      <p className="flex items-center gap-1.5 text-aux font-medium text-info">
        <Plus size={11} />
        {t('matters.review.newResource.badge')}
      </p>
      <div className="mt-1.5 flex items-start gap-2">
        <Icon size={14} className="mt-0.5 shrink-0 text-ink-fg-2" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body">
            {resource.title || t('matters.review.newResource.untitled')}
          </p>
          <p className="mt-0.5 text-meta text-ink-fg-3">
            <HoverTip portal text={`${resource.provider} · ${resource.external_key}`}>
              {isLibraryFile
                ? t('library.matter.tabLibrary')
                : matterProviderName(resource.provider, t)}
            </HoverTip>
          </p>
          {resource.canonical_url ? (
            <p className="mt-0.5 truncate text-meta text-ink-fg-2">{resource.canonical_url}</p>
          ) : null}
          {summary ? <p className="mt-1.5 text-aux leading-5 text-ink-fg-2">{summary}</p> : null}
          <p className="mt-1 text-meta text-ink-fg-3">
            {t(
              summary
                ? 'matters.review.newResource.summaryByAgent'
                : fromMail
                  ? 'matters.review.newResource.summaryFromMail'
                  : 'matters.review.newResource.summaryPending'
            )}
          </p>
        </div>
      </div>
      <p className="mt-1.5 text-aux text-ink-fg-3">{t('matters.review.newResource.hint')}</p>
    </div>
  )
}

/** S3 —— 完成标志提案的可读 diff（新增 / 删除 / 勾选翻转），判据是文本不是下标。 */
function GoalChecksDiff({
  before,
  after
}: {
  before: unknown
  after: unknown
}): React.ReactElement {
  const { t } = useTranslation()
  const diff = diffGoalChecks(before, after)
  const rows = [
    ...diff.added.map((check) => ({ key: `a:${check.t}`, sign: '+', tone: 'text-ok', check })),
    ...diff.removed.map((check) => ({ key: `r:${check.t}`, sign: '−', tone: 'text-fail', check })),
    ...diff.toggled.map((check) => ({
      key: `t:${check.t}`,
      sign: check.done ? '✓' : '↺',
      tone: 'text-ai',
      check
    }))
  ]

  return (
    <div className="mt-2 space-y-1.5 text-body">
      <div className="text-aux text-ink-fg-3">{t('matters.state.goalChecks')}</div>
      {rows.length === 0 ? (
        <p className="text-ink-fg-3">{t('matters.review.goalChecksNoChange')}</p>
      ) : (
        <ul className="space-y-1">
          {rows.map((row) => (
            <li key={row.key} className="flex items-start gap-2">
              <span className={`font-mono ${row.tone}`}>{row.sign}</span>
              <span className={row.sign === '−' ? 'text-ink-fg-3 line-through' : ''}>
                {row.check.t}
              </span>
            </li>
          ))}
        </ul>
      )}
      {diff.unchanged > 0 ? (
        <p className="text-aux text-ink-fg-3">
          {t('matters.review.goalChecksUnchanged', { count: diff.unchanged })}
        </p>
      ) : null}
    </div>
  )
}

/** 按字段类型给编辑控件，写回的值与字段本身的类型一致（截止时间是毫秒数，不是文字）。 */
function FieldEditor({
  field,
  value,
  onChange
}: {
  field: string
  value: unknown
  onChange(value: unknown): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [statusOpen, setStatusOpen] = useState(false)
  const [now] = useState(() => Date.now())
  if (field === 'status' && MATTER_STATUSES.includes(value as MatterStatus)) {
    return (
      <StatusMenu
        value={value as MatterStatus}
        open={statusOpen}
        onOpenChange={setStatusOpen}
        onChange={onChange}
      />
    )
  }
  if (field === 'health' && MATTER_HEALTH_VALUES.includes(value as MatterHealth)) {
    return <HealthMenu value={value as MatterHealth} onChange={onChange} />
  }
  if (field === 'priority' && MATTER_PRIORITIES.includes(value as MatterPriority)) {
    return <PriorityMenu value={value as MatterPriority} onChange={onChange} />
  }
  if (field === 'due_at') {
    return (
      <DueDateControl
        value={typeof value === 'number' ? value : null}
        saving={false}
        now={now}
        portal
        onChange={onChange}
      />
    )
  }
  if (field !== 'waiting_context' && value !== null && typeof value !== 'string') {
    return <FieldValue field={field} value={value} accent />
  }
  return (
    <input
      value={
        typeof value === 'object'
          ? (waitingContextText(value as Record<string, unknown> | null) ?? '')
          : String(value ?? '')
      }
      onChange={(event) => onChange(event.target.value)}
      aria-label={enumLabel(t, 'matters.eventField', field, { onUnknown: 'generic' }).text}
      className="min-w-0 rounded border border-ai/35 bg-ink-2 px-2 py-1"
    />
  )
}

/** 等待原因里没有认识的字段时，把其中的文字和数字都列出来：接受之前得看得到写了什么。 */
function waitingText(value: Record<string, unknown>): string {
  return (
    waitingContextText(value) ??
    (Object.values(value)
      .filter((entry) => typeof entry === 'string' || typeof entry === 'number')
      .join(' · ') ||
      '—')
  )
}

function FieldValue({
  field,
  value,
  accent = false
}: {
  field: string
  value: unknown
  accent?: boolean
}): React.ReactElement {
  const { i18n } = useTranslation()
  const chipCls = `rounded px-2 py-1 ${accent ? 'bg-ai/10 text-ai' : 'bg-ink-3'}`
  if (field === 'status' && MATTER_STATUSES.includes(value as MatterStatus)) {
    return <MatterStatusChip value={value as MatterStatus} />
  }
  if (field === 'health' && MATTER_HEALTH_VALUES.includes(value as MatterHealth)) {
    return <MatterHealthChip value={value as MatterHealth} />
  }
  if (Array.isArray(value) && value.length > 0) {
    return (
      <span className="inline-flex flex-wrap gap-1">
        {value.map((entry) => (
          <span key={String(entry)} className={chipCls}>
            {String(entry)}
          </span>
        ))}
      </span>
    )
  }
  const text =
    value == null || value === '' || Array.isArray(value)
      ? '—'
      : typeof value === 'number' && field.endsWith('_at')
        ? new Date(value).toLocaleDateString(i18n.language)
        : field === 'priority'
          ? String(value).toUpperCase()
          : typeof value === 'object'
            ? waitingText(value as Record<string, unknown>)
            : String(value)
  return <span className={chipCls}>{text}</span>
}

export function MatterStatusChip({ value }: { value: MatterStatus }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span className={`rounded-full px-2 py-1 text-aux ${statusTone[value]}`}>
      {t(`matters.status.${value}`)}
    </span>
  )
}

export function MatterHealthChip({ value }: { value: MatterHealth }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span className={`rounded-full px-2 py-1 text-aux ${healthTone[value]}`}>
      {t(`matters.health.${value}`)}
    </span>
  )
}
