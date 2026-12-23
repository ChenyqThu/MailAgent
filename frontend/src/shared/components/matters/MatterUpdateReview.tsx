import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MATTER_HEALTH_VALUES, MATTER_PRIORITIES, MATTER_STATUSES } from '@shared/api/types/matter'
import type {
  Matter,
  MatterHealth,
  MatterPriority,
  MatterProposalChange,
  MatterResourceListItem,
  MatterStatus,
  MatterUpdate
} from '@shared/api/types/matter'
import { CircleAlert, Link2, RefreshCwIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { useEnterAnimation } from '@shared/hooks/useEnterAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatMatterDateTime } from '@shared/lib/matterDerive'

import { DueDateControl, HealthMenu, PriorityMenu, StatusMenu } from './detail/MatterDetailControls'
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

const SECTION_HEAD = 'text-aux font-semibold text-ink-fg'
const TEXTAREA =
  'block w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-body text-ink-fg outline-none placeholder:text-ink-fg-3 focus-visible:ring-2 focus-visible:ring-coral/60'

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
      // 正在写拒绝原因时「接受」不在屏幕上，快捷键也不接受。
      if (!rejecting) accept()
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
  const createdAt = t('matters.review.createdAt', {
    time: formatMatterDateTime(update.created_at, i18n.language)
  })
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
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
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
        <header className="flex items-start gap-3 px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lead font-semibold">
              {t('matters.review.heading', { title: matter.title })}
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-aux tabular-nums text-ink-fg-3">
              <span className="font-mono">{matter.public_id}</span>
              <span aria-hidden>·</span>
              {technicalText ? (
                <HoverTip portal side="bottom" text={technicalText}>
                  {createdAt}
                </HoverTip>
              ) : (
                <span>{createdAt}</span>
              )}
              {update.confidence != null ? (
                <>
                  <span aria-hidden>·</span>
                  <span>
                    {t('matters.review.confidence', { value: Math.round(update.confidence * 100) })}
                  </span>
                </>
              ) : null}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('common.close')}
            className="-mr-1.5 -mt-1"
          >
            <X />
          </Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 scrollbar-thin">
          {update.is_stale ? (
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="min-w-0 flex-1">
                <StatusText tone="warn">{t('matters.review.stale')}</StatusText>
                <p className="text-aux text-ink-fg-2">{t('matters.review.staleHint')}</p>
              </div>
              {onRerun ? (
                <Button
                  size="sm"
                  variant="secondary"
                  pending={rerunBusy}
                  onClick={onRerun}
                  className="shrink-0"
                >
                  <RefreshCwIcon />
                  {t('matters.review.staleRerun')}
                </Button>
              ) : null}
            </div>
          ) : null}
          <section>
            <div className="flex min-h-7 items-center justify-between gap-3">
              <h3 className={SECTION_HEAD}>{t('matters.review.proposedSummary')}</h3>
              <Button size="sm" variant="ghost" onClick={() => setEditing((value) => !value)}>
                {editing ? t('matters.review.finishEdit') : t('matters.review.editAccept')}
              </Button>
            </div>
            {editing ? (
              <textarea
                rows={4}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                aria-label={t('matters.review.proposedSummary')}
                className={cn(TEXTAREA, 'mt-1')}
              />
            ) : (
              <p className="mt-1 whitespace-pre-wrap text-body leading-6">{summary}</p>
            )}
            <Disclosure className="mt-2" title={t('matters.review.compare')}>
              <p className="whitespace-pre-wrap rounded-[var(--r-ctl)] bg-[var(--surface-card)] px-3 py-2 text-aux text-ink-fg-2">
                {matter.current_summary || '—'}
              </p>
            </Disclosure>
          </section>

          <section className="mt-5">
            <div className="flex min-h-7 items-center justify-between gap-3">
              <h3 className={cn(SECTION_HEAD, 'tabular-nums')}>
                {t('matters.review.changes', {
                  selected: selected.size,
                  total: changes.length
                })}
              </h3>
              {changes.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setSelected(
                      allSelected ? new Set() : new Set(changes.map((change) => change.id))
                    )
                  }
                >
                  {allSelected ? t('matters.review.clearAll') : t('matters.review.selectAll')}
                </Button>
              ) : null}
            </div>
            {changes.length === 0 ? (
              <p className="mt-1 text-aux text-ink-fg-3">{t('matters.review.noChanges')}</p>
            ) : (
              <ul className="divide-y divide-[var(--hairline)]">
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
              </ul>
            )}
          </section>

          {update.original_proposal.open_questions?.length ? (
            <section className="mt-5">
              <h3 className={SECTION_HEAD}>{t('matters.review.questions')}</h3>
              {update.original_proposal.open_questions.map((question) => (
                <p key={question} className="mt-1.5 text-body">
                  {question}
                </p>
              ))}
            </section>
          ) : null}
        </div>

        {/* 报错与拒绝原因放在滚动区之外、紧贴底栏：滚到哪里都看得见。 */}
        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 border-t border-[var(--hairline)] px-5 pt-3 text-aux text-fail"
          >
            <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>{error}</span>
          </div>
        ) : null}
        {rejecting ? (
          <div data-reject-box className="border-t border-[var(--hairline)] px-5 pt-3">
            <label htmlFor="matter-update-reject-reason" className="text-aux font-medium">
              {t('matters.review.rejectReason')}
            </label>
            <textarea
              id="matter-update-reject-reason"
              autoFocus
              rows={2}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className={cn(TEXTAREA, 'mt-1.5')}
            />
          </div>
        ) : null}

        <footer
          className={cn(
            'flex items-center gap-2 px-5 py-3',
            !error && !rejecting && 'border-t border-[var(--hairline)]'
          )}
        >
          {rejecting ? null : (
            <Button variant="ghost" onClick={() => setRejecting(true)} className="-ml-3">
              {t('matters.review.reject')}
            </Button>
          )}
          <span className="min-w-0 flex-1 text-aux text-ink-fg-3">
            {edited ? t('matters.review.editedArchive') : t('matters.review.rejectArchive')}
          </span>
          {/* 「稍后」和「取消」是同一个元素：Esc 收起拒绝原因后焦点留在它上面。 */}
          <Button
            ref={laterRef}
            variant="ghost"
            onClick={rejecting ? () => setRejecting(false) : onClose}
          >
            {rejecting ? t('common.cancel') : t('matters.review.later')}
          </Button>
          {rejecting ? (
            <Button variant="destructive" disabled={busy} onClick={() => onReject(reason.trim())}>
              {t('matters.review.confirmReject')}
            </Button>
          ) : (
            <HoverTip portal text={acceptLabel} shortcut="mattersSubmit">
              <Button ref={acceptRef} disabled={!canAccept} onClick={accept}>
                {acceptLabel}
              </Button>
            </HoverTip>
          )}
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
  const confidence = change.confidence ?? change.conf
  const lowConfidence = confidence != null && confidence < MATTER_LOW_CONFIDENCE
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
  // 新进展和新资料自己会写标题，正文与标题相同时不重复一遍。
  const text = change.text?.trim()
  const showText = text && text !== progress?.title && text !== change.resource?.title?.trim()

  return (
    <li className="flex items-start gap-3 py-3">
      <Checkbox
        checked={selected}
        onCheckedChange={onToggle}
        aria-label={t('matters.review.adoptChange', { name: adoptName })}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-center gap-x-1.5 text-aux tabular-nums text-ink-fg-3">
          <HoverTip
            asChild
            text={t(`matters.review.changeKind.${change.kind}.hint`, { defaultValue: kindLabel })}
          >
            <span>{kindLabel}</span>
          </HoverTip>
          {confidence != null ? (
            <>
              <span aria-hidden>·</span>
              <HoverTip asChild text={t('matters.review.confidenceHint')}>
                <span className={lowConfidence ? 'text-warn' : undefined}>
                  {t('matters.review.confidence', { value: Math.round(confidence * 100) })}
                </span>
              </HoverTip>
            </>
          ) : null}
          {lowConfidence ? (
            <>
              <span aria-hidden>·</span>
              <span>{t('matters.review.checkSource')}</span>
            </>
          ) : null}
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
          <div className="space-y-1.5 text-body">
            <div className="font-medium">{t(`matters.eventField.${field}`)}</div>
            <p className="whitespace-pre-wrap rounded-[var(--r-ctl)] bg-[var(--surface-card)] px-3 py-2 text-aux text-ink-fg-2">
              {String(change.before ?? '—')}
            </p>
            {editing ? (
              <textarea
                value={String(change.after ?? '')}
                onChange={(event) => onChange({ ...change, after: event.target.value })}
                aria-label={t(`matters.eventField.${field}`)}
                className={cn(TEXTAREA, 'min-h-[6rem]')}
              />
            ) : (
              <p className="whitespace-pre-wrap">{String(change.after ?? '—')}</p>
            )}
          </div>
        ) : change.kind === 'field' ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
            <span className="font-medium">
              {enumLabel(t, 'matters.eventField', field, { onUnknown: 'generic' }).text}
            </span>
            <span className="text-ink-fg-3">
              <FieldValue field={field} value={change.before} />
            </span>
            <span className="text-ink-fg-3">→</span>
            {editing ? (
              <FieldEditor
                field={field}
                value={change.after}
                onChange={(after) => onChange({ ...change, after })}
              />
            ) : (
              <FieldValue field={field} value={change.after} />
            )}
          </div>
        ) : editing ? (
          <textarea
            rows={2}
            value={change.text ?? ''}
            onChange={(event) => onChange({ ...change, text: event.target.value })}
            aria-label={kindLabel}
            className={TEXTAREA}
          />
        ) : showText ? (
          <p className="text-body">{change.text}</p>
        ) : null}

        {progress ? <NewProgress progress={progress} /> : null}

        {change.resource ? <NewResource resource={change.resource} /> : null}

        {change.reason ? (
          <p className="text-aux text-ink-fg-2">
            {t('matters.review.changeReason', { reason: change.reason })}
          </p>
        ) : null}
        {change.sources?.length ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {change.sources.map((source) =>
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
                  className="inline-flex items-center gap-1 text-aux text-ink-fg-3"
                >
                  <Link2 size={12} className="shrink-0" />
                  {t('matters.review.pendingCitation')}
                </span>
              )
            )}
          </div>
        ) : change.kind !== 'field' ? (
          <p className="text-aux text-ink-fg-3">{t('matters.review.noDirectSource')}</p>
        ) : null}
      </div>
    </li>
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
        className="inline-flex max-w-[260px] items-center gap-1 rounded text-aux text-ink-fg-2 underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60"
        aria-label={t('matters.review.openCitation', { title: label })}
      >
        <Link2 size={12} className="shrink-0" />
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

/** 将记入进展的一条。owner 是在这个界面上按接受的 —— 主句、类型、发生时间三样都要在场，
 *  否则就是盲签一条会长期留在事情脉络里的记录。 */
function NewProgress({ progress }: { progress: ProposedProgress }): React.ReactElement {
  const { t, i18n } = useTranslation()
  return (
    <>
      <p className="text-body">{progress.title}</p>
      {progress.body ? (
        <p className="whitespace-pre-wrap text-aux text-ink-fg-2">{progress.body}</p>
      ) : null}
      <p className="flex flex-wrap gap-x-1.5 text-aux tabular-nums text-ink-fg-3">
        <span>{t('matters.review.newProgress.badge')}</span>
        <span aria-hidden>·</span>
        {/* kind 标签与进展 tab 同键（matters.progress.kind.*）——评审卡不留第二份五联文案。 */}
        <span>
          {enumLabel(t, 'matters.progress.kind', progress.kind, { onUnknown: 'generic' }).text}
        </span>
        <span aria-hidden>·</span>
        <span>
          {progress.happened_at != null
            ? t('matters.review.newProgress.happenedAt', {
                time: new Date(progress.happened_at).toLocaleString(i18n.language)
              })
            : t('matters.review.newProgress.happenedNow')}
        </span>
      </p>
      <p className="text-aux text-ink-fg-3">{t('matters.review.newProgress.hint')}</p>
    </>
  )
}

/** 将新建关联的一份资料。owner 是在这个界面上按下接受的 —— 看不清 provider / 标题 /
 *  链接就等于盲签，所以这三样必须在场，且明说"接受后才会关联进来"。
 *
 *  V3-26：再加一段**内容摘要**（H3§6.2「建议卡片上要显示这段摘要，并标注它是『沿用邮件
 *  自带』还是『Agent 已生成』」）。🔴 来源标注按 provider/kind 判，不另立字段：邮件与会话的
 *  摘要由服务端从那封信自己的 ai_summary 带入（模型写的在归一层就丢了，`summary` 恒 null），
 *  其余 provider 的 `summary` 就是 Agent 写的。两者都没有 = 空态，说实话说"还没有摘要"。 */
function NewResource({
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
    <div className="flex items-start gap-2">
      <Icon size={14} className="mt-[3px] shrink-0 text-ink-fg-2" />
      <div className="min-w-0 flex-1 space-y-1 text-aux text-ink-fg-3">
        <p className="truncate text-body text-ink-fg">
          {resource.title || t('matters.review.newResource.untitled')}
        </p>
        <p className="flex min-w-0 gap-1.5">
          <span className="shrink-0">{t('matters.review.newResource.badge')}</span>
          <span aria-hidden>·</span>
          <HoverTip
            portal
            className="shrink-0"
            text={`${resource.provider} · ${resource.external_key}`}
          >
            {isLibraryFile
              ? t('library.matter.tabLibrary')
              : matterProviderName(resource.provider, t)}
          </HoverTip>
          {resource.canonical_url ? (
            <>
              <span aria-hidden>·</span>
              <span className="truncate">{resource.canonical_url}</span>
            </>
          ) : null}
        </p>
        {summary ? <p className="text-ink-fg-2">{summary}</p> : null}
        <p>
          {t(
            summary
              ? 'matters.review.newResource.summaryByAgent'
              : fromMail
                ? 'matters.review.newResource.summaryFromMail'
                : 'matters.review.newResource.summaryPending'
          )}
        </p>
        <p>{t('matters.review.newResource.hint')}</p>
      </div>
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
    ...diff.added.map((check) => ({ key: `a:${check.t}`, sign: '+', check })),
    ...diff.removed.map((check) => ({ key: `r:${check.t}`, sign: '−', check })),
    ...diff.toggled.map((check) => ({
      key: `t:${check.t}`,
      sign: check.done ? '✓' : '↺',
      check
    }))
  ]

  return (
    <div className="space-y-1 text-body">
      <div className="font-medium">{t('matters.state.goalChecks')}</div>
      {rows.length === 0 ? (
        <p className="text-ink-fg-3">{t('matters.review.goalChecksNoChange')}</p>
      ) : (
        <ul className="space-y-1">
          {rows.map((row) => (
            <li key={row.key} className="flex items-start gap-2">
              <span className="font-mono text-ink-fg-3">{row.sign}</span>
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
    return <FieldValue field={field} value={value} />
  }
  return (
    <Input
      value={
        typeof value === 'object'
          ? (waitingContextText(value as Record<string, unknown> | null) ?? '')
          : String(value ?? '')
      }
      onChange={(event) => onChange(event.target.value)}
      aria-label={enumLabel(t, 'matters.eventField', field, { onUnknown: 'generic' }).text}
      className="h-7 w-auto min-w-0 flex-1"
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

function FieldValue({ field, value }: { field: string; value: unknown }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const text =
    Array.isArray(value) && value.length > 0
      ? value.join(' · ')
      : value == null || value === '' || Array.isArray(value)
        ? '—'
        : typeof value === 'number' && field.endsWith('_at')
          ? new Date(value).toLocaleDateString(i18n.language)
          : field === 'status' && MATTER_STATUSES.includes(value as MatterStatus)
            ? t(`matters.status.${value as MatterStatus}`)
            : field === 'health' && MATTER_HEALTH_VALUES.includes(value as MatterHealth)
              ? t(`matters.health.${value as MatterHealth}`)
              : field === 'priority'
                ? String(value).toUpperCase()
                : typeof value === 'object'
                  ? waitingText(value as Record<string, unknown>)
                  : String(value)
  return <span className="min-w-0 break-words">{text}</span>
}
