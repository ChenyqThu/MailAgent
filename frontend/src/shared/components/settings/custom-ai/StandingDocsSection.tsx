// StandingDocsSection — Settings 身份文档编辑器
//
// 列出 4 个 Standing Context 文档（SOUL/AGENT/RULES/USER）。每个文档可折叠：
//   - 展开时显示当前全文 + 编辑按钮 + 版本历史/rollback 触发入口
//   - 编辑态：textarea + 保存 + 取消
//   - SOUL/AGENT/RULES 高危标记 + floor 提示
//   - 保存失败（如 RULES 越权）→ toastFailure + 保持 textarea 内容（用户可修正）
//   - flag MAILAGENT_STANDING_DOCS_EDITOR 默认 ON；flag-off → return null（DOM 无此区块）

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@shared/lib/cn'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  HistoryIcon,
  Loader2,
  PencilIcon,
  RotateCcwIcon,
  SparklesIcon,
  X
} from '@shared/components/icons'

import { useMailApi } from '@shared/hooks/useMailApi'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { toastSuccess } from '@shared/state/toast'
import { describeError } from '@shared/lib/describeError'
import { offerUndo } from '@shared/lib/deferredCommit'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import type { AgentProfileDoc, AgentProfileHistoryEntry } from '@shared/api/types'
import {
  clearSettingsDraft,
  useHasUnsaved,
  useSettingsForm
} from '@shared/components/agents/settings/settingsDraft'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'

import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import { Section } from '../parts/Section'
import { fetchStandingDocsEditorEnabled } from './shared'

const HIGH_RISK_DOCS = new Set(['soul', 'agent', 'rules'])
const MEMORY_DOC = 'memory'
// Fallback budget if the backend omits budgetChars (config.memory_md_budget_chars default).
const MEMORY_DEFAULT_BUDGET = 5000

const DOC_LABEL_KEYS: Record<string, string> = {
  soul: 'settings.standingDocs.docLabels.soul',
  agent: 'settings.standingDocs.docLabels.agent',
  rules: 'settings.standingDocs.docLabels.rules',
  user: 'settings.standingDocs.docLabels.user',
  memory: 'settings.standingDocs.docLabels.memory'
}

interface DocEntryProps {
  doc: AgentProfileDoc
  onRefetch: () => Promise<unknown>
}

function DocEntry({ doc, onRefetch }: DocEntryProps): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()

  const draftKey = `standing-doc:${doc.docName}`
  const form = useSettingsForm(draftKey, { content: doc.content })
  const draft = form.values.content
  // 有上次没保存的修改时直接回到编辑状态，不然看不出还有东西没存。
  const unsaved = useHasUnsaved(draftKey)
  const [expanded, setExpanded] = React.useState(unsaved)
  const [editing, setEditing] = React.useState(unsaved)
  const [confirmingDiscard, setConfirmingDiscard] = React.useState(false)
  const editorRef = React.useRef<HTMLTextAreaElement>(null)
  const editButtonRef = React.useRef<HTMLButtonElement>(null)
  const wasEditing = React.useRef(editing)
  React.useEffect(() => {
    // 恢复草稿时一打开就是编辑状态，那次不抢焦点。
    if (wasEditing.current === editing) return
    wasEditing.current = editing
    if (editing) editorRef.current?.focus()
    else if (document.activeElement === document.body) editButtonRef.current?.focus()
  }, [editing])
  const [saving, setSaving] = React.useState(false)
  const [saveStatus, setSaveStatus] = useSaveStatus()
  const [showHistory, setShowHistory] = React.useState(false)
  const [history, setHistory] = React.useState<AgentProfileHistoryEntry[]>([])
  const [historyError, setHistoryError] = React.useState<unknown>(null)
  const [loadingHistory, setLoadingHistory] = React.useState(false)
  const [rollingBack, setRollingBack] = React.useState<string | null>(null)
  const [previewId, setPreviewId] = React.useState<number | null>(null)

  const isHighRisk = HIGH_RISK_DOCS.has(doc.docName.toLowerCase())
  const isMemory = doc.docName.toLowerCase() === MEMORY_DOC
  const docKey = doc.docName.toLowerCase()
  const label = docKey in DOC_LABEL_KEYS ? t(DOC_LABEL_KEYS[docKey]) : doc.docName.toUpperCase()

  // memory.md — Hermes 式有界记忆：恒注入每轮 prompt，有硬字符预算。编辑时按 draft 实时计数，
  // 否则按已存内容；超预算时后端拒存 → 前端也 disable 保存并红色提示（显著显示长度/占比）。
  const budget = doc.budgetChars ?? MEMORY_DEFAULT_BUDGET
  // 阶段 0.5-③ (PR-2) — per-layer usage, computed BACKEND-side (memory_layer_stats) and present
  // only when the stored memory.md is layered. The frontend deliberately does NOT parse the
  // layer h2s itself: that would mirror Python's layer names into TS and need a cross-language gate.
  const layers = isMemory ? (doc.layers ?? []) : []
  const memoryLen = isMemory ? (editing ? draft.length : doc.content.length) : 0
  const overBudget = isMemory && memoryLen > budget
  const budgetPct = budget > 0 ? Math.min(100, Math.round((memoryLen / budget) * 100)) : 0

  function closeEditor(): void {
    clearSettingsDraft(draftKey)
    setConfirmingDiscard(false)
    setEditing(false)
  }

  function handleCancelEdit(): void {
    if (saving) return
    if (form.isDirty || form.notice === 'conflict') setConfirmingDiscard(true)
    else closeEditor()
  }

  function keepEditing(): void {
    setConfirmingDiscard(false)
    editorRef.current?.focus()
  }

  const isEmpty = draft.trim() === ''
  const canSave = !saving && !overBudget && !isEmpty

  /** RULES 保存和回滚都要过后端的安全检查，被拒时说清是内容的问题。 */
  function rulesRejection(error: unknown): string | undefined {
    return docKey === 'rules' && asWriteError(error).code === 'E_INVALID_ARG'
      ? t('settings.standingDocs.rulesRejected')
      : undefined
  }

  async function handleSave(): Promise<void> {
    setSaving(true)
    setSaveStatus('saving')
    setConfirmingDiscard(false)
    try {
      await api.chat.setProfileDoc({
        name: doc.docName,
        content: draft,
        // 后端 set_profile_doc 白名单只认 ('user','agent_proposed')，非法值静默归一为 'user'。
        // Settings 手动编辑 = 'user'（与 rollbackProfileDoc 一致），落库 changedBy 才如实。
        updatedBy: 'user'
      })
      form.markSaved({ content: draft })
      setEditing(false)
      setSaveStatus('saved')
      await onRefetch()
    } catch (error) {
      setSaveStatus('failed')
      // Keep editing=true so user can fix content (e.g. RULES validator rejection).
      toastFailure({
        title: t('settings.standingDocs.saveError', { name: label }),
        error,
        t,
        detail: rulesRejection(error)
      })
    } finally {
      setSaving(false)
    }
  }

  // 每次渲染都换新的 handler：保存要用到最新的草稿。焦点不在这份文档的编辑框里就让给别人。
  useKeymapShortcut(
    'settingsSave',
    (event) => {
      if (event.isComposing || event.target !== editorRef.current) return false
      event.preventDefault()
      if (canSave) void handleSave()
      return true
    },
    { enabled: editing }
  )

  function handleEditorKeyDown(event: React.KeyboardEvent): void {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (confirmingDiscard) keepEditing()
      else handleCancelEdit()
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      if (canSave) void handleSave()
    }
  }

  async function loadHistory(): Promise<void> {
    setLoadingHistory(true)
    setHistoryError(null)
    try {
      setHistory(await api.chat.listProfileHistory(doc.docName))
    } catch (error) {
      setHistoryError(error)
    } finally {
      setLoadingHistory(false)
    }
  }

  function handleToggleHistory(): void {
    const next = !showHistory
    setShowHistory(next)
    if (next && history.length === 0) void loadHistory()
  }

  async function handleRollback(toHash: string, timeLabel: string): Promise<void> {
    setRollingBack(toHash)
    const previousHash = doc.contentHash
    try {
      await api.chat.rollbackProfileDoc({ name: doc.docName, toHash })
      setHistory([])
      setShowHistory(false)
      setPreviewId(null)
      setEditing(false)
      await onRefetch()
      const title = t('settings.standingDocs.rolledBackToast', { time: timeLabel })
      if (previousHash && previousHash !== toHash) {
        offerUndo({
          title,
          undo: () => api.chat.rollbackProfileDoc({ name: doc.docName, toHash: previousHash }),
          onUndone: () => {
            setHistory([])
            setShowHistory(false)
            void onRefetch()
          }
        })
      } else {
        toastSuccess(title)
      }
    } catch (error) {
      toastFailure({
        title: t('settings.standingDocs.rollbackError', { name: label }),
        error,
        t,
        detail: rulesRejection(error)
      })
    } finally {
      setRollingBack(null)
    }
  }

  const updatedLabel = React.useMemo(() => {
    if (doc.updatedAt == null) return null
    // updatedAt is a Unix timestamp in seconds (Python time.time()).
    const d = new Date(doc.updatedAt * 1000)
    return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
  }, [doc.updatedAt])

  return (
    <div>
      {/* Collapse/expand header */}
      <button
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 rounded-[var(--r-small)] py-2.5 text-left transition-colors duration-fast hover:bg-ink-fg/[0.025] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
        aria-expanded={expanded}
      >
        <CollapseChevron expanded={expanded} size={14} className="text-ink-fg-2" />
        <span className="min-w-0 flex-1 truncate text-body text-ink-fg">{label}</span>
        {isHighRisk && (
          <StatusText tone="warn" className="shrink-0">
            {t('settings.standingDocs.highRiskBadge')}
          </StatusText>
        )}
        {isMemory && (
          <StatusText icon={<SparklesIcon active={false} />} className="shrink-0">
            {t('settings.standingDocs.autoBadge')}
          </StatusText>
        )}
        {isMemory && (
          <span
            className={cn('shrink-0 text-aux tabular-nums', overBudget ? 'text-fail' : 'text-ink-fg-2')}
          >
            {memoryLen}/{budget}
          </span>
        )}
        {!isMemory && updatedLabel && !expanded && (
          <span className="shrink-0 text-aux tabular-nums text-ink-fg-2">{updatedLabel}</span>
        )}
      </button>

      {/* Expanded body */}
      {expanded && (
        <div className="space-y-2 pb-2.5">
          {isHighRisk && (
            <Surface className="text-aux text-ink-fg-1">
              {t('settings.standingDocs.floorNote')}
            </Surface>
          )}

          {/* memory.md is NOT an identity doc — it's auto-maintained (agent capture
              rewrites it) untrusted background memory. Distinct neutral note (not the
              high-risk floor) + prominent length/budget so the user sees usage
              live while editing. */}
          {isMemory && (
            <div className="space-y-1.5">
              <Surface className="text-aux text-ink-fg-2">
                {t('settings.standingDocs.memoryNote')}
              </Surface>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-aux tabular-nums">
                  <span className="text-ink-fg-2">{t('settings.standingDocs.budgetUsage')}</span>
                  <span className={overBudget ? 'text-fail' : 'text-ink-fg-2'}>
                    {memoryLen} / {budget}
                    {overBudget ? ` · ${t('settings.standingDocs.overBudget')}` : ''}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-4">
                  <div
                    className={[
                      'h-full rounded-full transition-[width] duration-fast',
                      overBudget ? 'bg-fail' : 'bg-ink-fg-2'
                    ].join(' ')}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
              </div>
              {/* 阶段 0.5-③ (PR-2) — per-layer breakdown. The backend sends `layers` ONLY for a
                  layered memory.md (structure-driven, not flag-driven) → absent = single total
                  bar exactly as before. Hidden while editing because these numbers describe the
                  STORED doc, and showing them beside an unsaved draft would lie (the header
                  counter already tracks the draft). 🔴 Save still validates the TOTAL budget only
                  — per-layer is information, not a per-section gate that would fight hand-edits. */}
              {!editing && layers.length > 0 && (
                <div className="space-y-1 pt-0.5">
                  <span className="text-aux text-ink-fg-2">
                    {t('settings.standingDocs.layerUsage')}
                  </span>
                  {layers.map((layer) => {
                    const cap = layer.budget ?? 0
                    const over = cap > 0 && layer.chars > cap
                    const pct = cap > 0 ? Math.min(100, Math.round((layer.chars / cap) * 100)) : 0
                    return (
                      <div key={layer.name} className="flex items-center gap-2">
                        <span className="w-20 shrink-0 truncate font-mono text-meta text-ink-fg-2">
                          {layer.name}
                        </span>
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-ink-4">
                          <div
                            className={[
                              'h-full rounded-full',
                              over ? 'bg-fail' : 'bg-ink-fg-2'
                            ].join(' ')}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span
                          className={[
                            'shrink-0 text-aux tabular-nums',
                            over ? 'text-fail' : 'text-ink-fg-2'
                          ].join(' ')}
                        >
                          {layer.chars}
                          {layer.budget != null ? ` / ${layer.budget}` : ''}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {editing ? (
            <>
              {form.notice && (
                <div role="status" className="flex flex-wrap items-center gap-2 text-aux text-ink-fg-2">
                  <span>
                    {t(
                      form.notice === 'restored'
                        ? 'settings.standingDocs.draftRestored'
                        : 'settings.standingDocs.draftConflict'
                    )}
                  </span>
                  {form.notice === 'conflict' && (
                    <Button size="sm" variant="secondary" onClick={form.restoreHeld}>
                      {t('settings.standingDocs.restoreDraft')}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={form.discard}>
                    {t('settings.standingDocs.discardDraft')}
                  </Button>
                </div>
              )}
              <textarea
                ref={editorRef}
                aria-label={label}
                value={draft}
                readOnly={saving}
                onChange={(e) => form.set({ content: e.target.value })}
                onKeyDown={handleEditorKeyDown}
                rows={8}
                className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border input-surface px-3 py-2 font-mono text-aux text-ink-fg placeholder:text-ink-fg-3 transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 focus-visible:border-coral/60"
              />
              <div className="flex items-center gap-2">
                <HoverTip shortcut="settingsSave">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleSave()}
                    pending={saving}
                    pendingLabel={t('settings.standingDocs.saving')}
                    disabled={overBudget || isEmpty}
                  >
                    {t('settings.standingDocs.save')}
                  </Button>
                </HoverTip>
                <SavedIndicator status={saveStatus} />
                {isEmpty && form.isDirty && (
                  <span className="text-aux text-fail">{t('settings.standingDocs.emptyHint')}</span>
                )}
                {overBudget && (
                  <span className="text-aux text-fail">
                    {t('settings.standingDocs.overBudgetHint', { budget })}
                  </span>
                )}
                <HoverTip asChild text={t('settings.standingDocs.cancel')}>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="size-7 px-0 text-ink-fg-2"
                    onClick={handleCancelEdit}
                    aria-label={t('settings.standingDocs.cancel')}
                  >
                    <X className="size-3.5" />
                  </Button>
                </HoverTip>
              </div>
              {confirmingDiscard && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 text-aux text-ink-fg"
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return
                    event.preventDefault()
                    keepEditing()
                  }}
                >
                  <span>{t('settings.standingDocs.confirmDiscard')}</span>
                  <Button size="sm" variant="secondary" onClick={keepEditing}>
                    {t('settings.standingDocs.keepEditing')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={closeEditor}>
                    {t('settings.standingDocs.discardDraft')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <Surface>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-aux leading-snug text-ink-fg-1">
                  {doc.content.trim() !== '' ? (
                    doc.content
                  ) : (
                    <span className="text-ink-fg-2">{t('settings.standingDocs.empty')}</span>
                  )}
                </pre>
              </Surface>
              {doc.editable && (
                <div className="flex items-center gap-1">
                  <Button
                    ref={editButtonRef}
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditing(true)}
                  >
                    <PencilIcon size={14} />
                    {t('settings.standingDocs.edit')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={handleToggleHistory}>
                    <HistoryIcon size={14} />
                    {t('settings.standingDocs.history')}
                  </Button>
                  <SavedIndicator status={saveStatus} />
                </div>
              )}
            </>
          )}

          {/* Per-doc version history */}
          {showHistory && !editing && (
            <Surface padding="none" className="px-3">
              {loadingHistory ? (
                <div className="flex items-center gap-2 py-2 text-aux text-ink-fg-2">
                  <Loader2 className="size-3 animate-spin" />
                  {t('settings.standingDocs.loading')}
                </div>
              ) : historyError !== null ? (
                <div className="flex items-center justify-between gap-3 py-2 text-aux text-fail">
                  <span>
                    {t('settings.standingDocs.historyError')}{' '}
                    {describeError(historyError, t).message}
                  </span>
                  <Button size="sm" variant="secondary" onClick={() => void loadHistory()}>
                    {t('common.reload')}
                  </Button>
                </div>
              ) : history.length === 0 ? (
                <div className="py-2 text-aux text-ink-fg-2">
                  {t('settings.standingDocs.emptyHistory')}
                </div>
              ) : (
                <div className="divide-y divide-[var(--hairline)]">
                  {history.map((entry) => {
                    // createdAt is a Unix timestamp in seconds (Python time.time()).
                    const d = new Date(entry.createdAt * 1000)
                    const dateLabel = `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    const isThisRollingBack = rollingBack === entry.newHash
                    const previewing = previewId === entry.id
                    const previewPanelId = `standing-doc-version-${doc.docName}-${entry.id}`
                    return (
                      <div key={entry.id}>
                      <div className="flex items-center justify-between gap-3 py-1.5">
                        <button
                          type="button"
                          aria-expanded={previewing}
                          aria-controls={previewPanelId}
                          onClick={() => setPreviewId(previewing ? null : entry.id)}
                          className="flex min-w-0 items-start gap-1.5 rounded-[var(--r-small)] text-left hover:bg-ink-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                        >
                          <CollapseChevron expanded={previewing} className="mt-1 text-ink-fg-2" />
                          <span className="flex flex-col gap-0.5 min-w-0">
                            <span className="text-aux tabular-nums text-ink-fg">{dateLabel}</span>
                            <span className="truncate text-aux text-ink-fg-2">
                              {t('settings.standingDocs.updatedBy', {
                                name: t(`settings.standingDocs.changedBy.${entry.changedBy}`, {
                                  defaultValue: t('settings.standingDocs.changedBy.other')
                                })
                              })}
                            </span>
                          </span>
                        </button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="shrink-0"
                          onClick={() => void handleRollback(entry.newHash, dateLabel)}
                          pending={isThisRollingBack}
                          pendingLabel={t('settings.standingDocs.rollingBack')}
                          disabled={rollingBack !== null && !isThisRollingBack}
                        >
                          <RotateCcwIcon size={14} />
                          {t('settings.standingDocs.rollback')}
                        </Button>
                      </div>
                      {previewing && (
                        <pre
                          id={previewPanelId}
                          className="mb-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[var(--r-ctl)] bg-ink-fg/[0.04] p-2 font-sans text-aux leading-snug text-ink-fg-1"
                        >
                          {entry.content != null && entry.content.trim() !== '' ? (
                            entry.content
                          ) : (
                            <span className="text-ink-fg-2">
                              {t('settings.standingDocs.empty')}
                            </span>
                          )}
                        </pre>
                      )}
                      </div>
                    )
                  })}
                </div>
              )}
            </Surface>
          )}
        </div>
      )}
    </div>
  )
}

// Exported so the 主 Agent 配置页 can inline-mount the
// same identity-doc editor — "同组件不同入口" (zero props, self-gating on the
// standingDocsEditorEnabled flag; renders null when off).
export function StandingDocsSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()

  // All hooks unconditional — flag check is data, not a conditional hook.
  const { data: enabled } = useQuery<boolean>({
    queryKey: qk.chat.config('standingDocsEditorEnabled'),
    queryFn: fetchStandingDocsEditorEnabled,
    staleTime: 30_000,
    retry: false
  })

  const { data: docs, error, refetch } = useQuery<AgentProfileDoc[]>({
    queryKey: qk.standingDocs.list(),
    queryFn: () => api.chat.listProfileDocs(),
    enabled: enabled === true,
    staleTime: 10_000
  })

  // flag-off (false / undefined) → byte-level no-render (DOM has no section).
  if (!enabled) return null

  const content: React.ReactNode = (() => {
    if (error && !docs) {
      return (
        <QueryErrorState
          title={t('settings.standingDocs.loadError')}
          error={error}
          retryLabel={t('common.reload')}
          onRetry={() => void refetch()}
        />
      )
    }
    if (!docs) {
      return (
        <div className="flex items-center gap-2 py-2.5 text-aux text-ink-fg-2">
          <Loader2 className="size-3.5 animate-spin shrink-0" />
          {t('settings.standingDocs.loading')}
        </div>
      )
    }
    // Show all editable docs (SOUL/AGENT/RULES/USER + memory.md); skip the SKILLS projection.
    // memory.md (task 07-01) is editable=true from the backend → appears here with its own
    // auto-maintained + budget affordances (DocEntry branches on docName==='memory').
    const editable = docs.filter((d) => d.editable)
    if (editable.length === 0) {
      return (
        <div className="py-2.5 text-aux text-ink-fg-2">
          {t('settings.standingDocs.noEditable')}
        </div>
      )
    }
    return editable.map((doc) => (
      <DocEntry
        key={doc.docName}
        doc={doc}
        onRefetch={() => qc.invalidateQueries({ queryKey: qk.standingDocs.list() })}
      />
    ))
  })()

  return (
    <Section title={t('settings.standingDocs.title')} helper={t('settings.standingDocs.desc')}>
      {content}
    </Section>
  )
}
