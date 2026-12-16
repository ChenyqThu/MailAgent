// Search-module 1:1 mockup-search.html — ⌘K command palette + jump.

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, BookmarkPlus, Search as SearchIcon, X } from 'lucide-react'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { closeCommandPalette, useCommandPalette } from '@shared/state/command-palette'
import { useSearchHistory } from '@shared/state/search-history'
import type { SearchAgentPhase, SearchHit } from '@shared/api/types'
import type { PaletteScope } from './paletteMatters'
import { IS_WEB, type ScopeItem } from './commandPaletteTypes'
import { useCommandPaletteSearch } from './useCommandPaletteSearch'
import { useCommandPaletteActions } from './useCommandPaletteActions'
import { CommandPaletteList } from './CommandPaletteList'
import type { AiSearchError } from './aiSearchError'

export function CommandPalette(): React.ReactElement | null {
  const { t } = useTranslation()
  const open = useCommandPalette((s) => s.open)

  const clearHistory = useSearchHistory((s) => s.clearHistory)

  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<PaletteScope>('all')
  const [queryDropped, setQueryDropped] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null)

  const [aiSearching, setAiSearching] = useState(false)
  const [aiHits, setAiHits] = useState<SearchHit[]>([])
  const [aiSummary, setAiSummary] = useState<string | null>(null)
  const [aiError, setAiError] = useState<AiSearchError | null>(null)
  const [aiCompleted, setAiCompleted] = useState(false)
  const [aiPhase, setAiPhase] = useState<SearchAgentPhase>('searching')
  const [aiPhaseDetail, setAiPhaseDetail] = useState<string | null>(null)
  const aiAbortRef = useRef<AbortController | null>(null)

  // Adjust-on-prop-change：打开时带出上一次的查询，其余状态归零。
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    setScope('all')
    if (open) {
      if (queryDropped) {
        setQuery('')
        setQueryDropped(false)
      }
      setSelectedId(null)
      setLastLatencyMs(null)
      setAiSearching(false)
      setAiHits([])
      setAiSummary(null)
      setAiError(null)
      setAiCompleted(false)
      setAiPhase('searching')
      setAiPhaseDetail(null)
    }
  }

  const [prevQuery, setPrevQuery] = useState(query)
  if (prevQuery !== query) {
    setPrevQuery(query)
    setSelectedId(null)
  }

  useEffect(() => {
    if (open) return
    if (aiAbortRef.current) {
      aiAbortRef.current.abort()
      aiAbortRef.current = null
    }
  }, [open])

  const inputRef = useRef<HTMLInputElement>(null)
  const veilRef = useRef<HTMLDivElement>(null)
  const { dialogRef, handleTab } = useFocusTrap({ open })
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '.palette-pane',
    backdrop: '.palette-veil',
    from: { autoAlpha: 0, xPercent: -50, y: 8, scale: 0.97 }
  })

  useEffect(() => {
    if (!open) return
    const tid = window.setTimeout(() => {
      inputRef.current?.focus()
      // 全选：直接输入就覆盖上一次的查询。
      inputRef.current?.select()
    }, 0)
    return (): void => window.clearTimeout(tid)
  }, [open])

  const focusInput = useCallback((): void => {
    inputRef.current?.focus()
  }, [])
  const dropQuery = useCallback((): void => setQueryDropped(true), [])

  const search = useCommandPaletteSearch({
    open,
    query,
    scope,
    aiHits,
    onMeasuredLatency: setLastLatencyMs
  })

  const actions = useCommandPaletteActions({
    open,
    query,
    setQuery,
    debouncedRaw: search.debouncedRaw,
    selectedId,
    setSelectedId,
    dropQuery,
    focusInput,
    dialogRef,
    handleTab,
    mailboxes: search.mailboxes,
    hits: search.hits,
    dedupedHits: search.dedupedHits,
    visibleMatterHits: search.visibleMatterHits,
    visibleContactHits: search.visibleContactHits,
    libraryHits: search.libraryHits,
    teamsHits: search.teamsHits,
    scopeVisibility: search.scopeVisibility,
    failed: search.failed,
    stale: search.stale,
    isSettling: search.isSettling,
    retryProvider: search.retryProvider,
    ai: {
      aiSearching,
      setAiSearching,
      aiHits,
      setAiHits,
      aiSummary,
      setAiSummary,
      aiError,
      setAiError,
      aiCompleted,
      setAiCompleted,
      aiPhase,
      setAiPhase,
      aiPhaseDetail,
      setAiPhaseDetail,
      aiAbortRef
    }
  })

  const { flat, highlight, moveTo } = actions

  useEffect(() => {
    if (!open) return
    const root = dialogRef.current
    if (!root) return
    const opt = root.querySelector<HTMLElement>(`[data-flat-idx="${highlight}"]`)
    opt?.scrollIntoView({ block: 'nearest' })
  }, [open, highlight, dialogRef])

  // 只认真实的鼠标移动。结果刷新时行会移到静止的指针下面，那不是用户在选。
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const onPointerMove = useCallback(
    (e: React.MouseEvent<HTMLElement>): void => {
      const last = pointerRef.current
      pointerRef.current = { x: e.clientX, y: e.clientY }
      if (!last || (last.x === e.clientX && last.y === e.clientY)) return
      const row = (e.target as Element).closest<HTMLElement>('[data-flat-idx]')
      if (row) moveTo(Number(row.dataset.flatIdx))
    },
    [moveTo]
  )

  if (!shouldRender) return null

  const showEmailGroup =
    search.scopeVisibility.showEmail &&
    search.hasQuery &&
    (search.dedupedHits.length > 0 || aiHits.length === 0 || search.failed.email)
  const showAiEmpty = aiCompleted && !aiSearching && aiHits.length === 0

  const scopeItems: ReadonlyArray<ScopeItem> = [
    {
      id: 'all',
      count:
        search.emailProviderCount +
        (search.teamsEnabled ? search.teamsHits.length : 0) +
        search.visibleMatterHits.length +
        search.visibleContactHits.length +
        search.libraryHits.length
    },
    { id: 'email', count: search.emailProviderCount },
    ...(search.teamsEnabled ? [{ id: 'teams', count: search.teamsHits.length } as const] : []),
    ...(search.mattersEnabled
      ? [{ id: 'matter', count: search.visibleMatterHits.length } as const]
      : []),
    ...(search.contactsEnabled
      ? [{ id: 'contact', count: search.visibleContactHits.length } as const]
      : []),
    ...(IS_WEB ? [] : [{ id: 'library', count: search.libraryHits.length } as const])
  ]

  return createPortal(
    <div ref={scopeRef} style={{ display: 'contents' }}>
      <div
        ref={veilRef}
        className="palette-veil"
        role="presentation"
        onClick={closeCommandPalette}
      />

      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.aria.label')}
        tabIndex={-1}
        onKeyDown={actions.onKeyDown}
        onMouseMove={onPointerMove}
        className="palette-pane glass-pop"
      >
        <div className="px-4 h-12 flex items-center gap-3 border-b border-ink-border-soft shrink-0">
          <SearchIcon size={15} strokeWidth={2} className="text-ink-fg-2 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              if (aiAbortRef.current) {
                aiAbortRef.current.abort()
                aiAbortRef.current = null
              }
              if (aiSearching) setAiSearching(false)
              if (aiHits.length > 0) setAiHits([])
              if (aiSummary !== null) setAiSummary(null)
              if (aiError) setAiError(null)
              if (aiCompleted) setAiCompleted(false)
              setAiPhase('searching')
              setAiPhaseDetail(null)
            }}
            placeholder={t('palette.placeholder')}
            autoComplete="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-controls="palette-listbox"
            aria-expanded={true}
            aria-activedescendant={flat.length > 0 ? `palette-opt-${highlight}` : undefined}
            className="palette-input flex-1"
          />
          {query.length > 0 && (
            <HoverTip asChild side="bottom" text={t('palette.clearQuery')}>
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  actions.switchToPlainSearch()
                }}
                aria-label={t('palette.clearQuery')}
                className="text-ink-fg-2 hover:text-ink-fg p-1 rounded hover:bg-ink-fg/[0.08] transition shrink-0"
              >
                <X size={14} strokeWidth={2} />
              </button>
            </HoverTip>
          )}
        </div>

        {actions.facetChips.length > 0 && (
          <div className="px-4 py-1.5 flex items-center gap-1.5 flex-wrap border-b border-ink-border-soft shrink-0">
            {actions.facetChips.map((c) => (
              <button
                key={c.token}
                type="button"
                onClick={() => actions.toggleFacet(c.token)}
                aria-pressed={c.active}
                className={cn(
                  'text-micro px-2 py-0.5 rounded-full border transition shrink-0',
                  c.active
                    ? 'bg-coral/[0.14] border-coral/40 text-coral'
                    : 'bg-ink-fg/[0.04] border-ink-border-soft text-ink-fg-2 hover:text-ink-fg hover:bg-ink-fg/[0.08]'
                )}
              >
                {c.label}
              </button>
            ))}
            {search.hasQuery && (
              <button
                type="button"
                onClick={actions.saveCurrentSearch}
                className="ml-auto inline-flex items-center gap-1 text-micro text-ink-fg-2 hover:text-ink-fg transition shrink-0"
              >
                <BookmarkPlus size={12} strokeWidth={2} className="shrink-0" aria-hidden />
                <span>{t('palette.saved.save')}</span>
              </button>
            )}
          </div>
        )}

        {search.hasQuery &&
          !search.searchQ.isPlaceholderData &&
          search.searchQ.data?.coverage?.scope === 'metadata_candidates' &&
          !search.searchQ.data.coverage.complete && (
            <div
              role="status"
              className="px-4 py-1.5 border-b border-ink-border-soft text-micro text-ink-fg-2"
            >
              {t('palette.coverage.candidates', {
                count:
                  search.searchQ.data.coverage.body_missing +
                  search.searchQ.data.coverage.body_unsearchable
              })}
            </div>
          )}

        {search.hasQuery && search.parseWarnings.length > 0 && (
          <div className="px-4 py-1.5 flex items-start gap-1.5 border-b border-ink-border-soft text-micro text-ink-fg-2 shrink-0">
            <AlertTriangle size={12} strokeWidth={2} className="mt-px shrink-0 text-warn" />
            <span className="leading-snug">
              {search.parseWarnings.map((w, i) => (
                <span key={i} className="block">
                  {search.formatWarning(w)}
                </span>
              ))}
            </span>
          </div>
        )}

        {aiError && (
          <div className="px-4 py-1.5 flex items-start gap-1.5 border-b border-ink-border-soft text-aux text-ink-fg-2 shrink-0">
            <AlertTriangle size={12} strokeWidth={2} className="mt-[3px] shrink-0 text-warn" />
            <span className="leading-snug flex-1 min-w-0">{aiError.text}</span>
            {aiError.action === 'settings' && (
              <button
                type="button"
                onClick={actions.openAiModelSettings}
                className="shrink-0 rounded px-1.5 text-ink-fg-1 underline-offset-2 hover:underline"
              >
                {t('palette.ai.goSettings')}
              </button>
            )}
            {aiError.action === 'retry' && (
              <button
                type="button"
                onClick={() => void actions.runAiSearch()}
                className="shrink-0 rounded px-1.5 text-ink-fg-1 underline-offset-2 hover:underline"
              >
                {t('common.retry')}
              </button>
            )}
            <HoverTip asChild side="bottom" text={t('palette.ai.dismiss')}>
              <button
                type="button"
                onClick={() => setAiError(null)}
                aria-label={t('palette.ai.dismiss')}
                className="text-ink-fg-2 hover:text-ink-fg p-0.5 rounded hover:bg-ink-fg/[0.08] transition shrink-0"
              >
                <X size={12} strokeWidth={2} />
              </button>
            </HoverTip>
          </div>
        )}

        {(search.teamsEnabled || search.mattersEnabled || search.contactsEnabled || !IS_WEB) &&
        search.hasQuery ? (
          <div className="flex shrink-0 items-center gap-1.5 border-b border-ink-border-soft px-4 py-1.5">
            {scopeItems.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={scope === item.id}
                onClick={() => setScope(item.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-micro transition',
                  scope === item.id
                    ? 'border-coral/40 bg-coral/[0.14] text-coral'
                    : 'border-ink-border-soft bg-ink-fg/[0.04] text-ink-fg-2 hover:bg-ink-fg/[0.08] hover:text-ink-fg'
                )}
              >
                <span>{t(`palette.matters.scope.${item.id}`)}</span>
                <span className="font-mono text-[10px] opacity-70">{item.count}</span>
              </button>
            ))}
          </div>
        ) : null}

        <CommandPaletteList
          search={search}
          actions={actions}
          scope={scope}
          focusInput={focusInput}
          clearHistory={clearHistory}
          aiSearching={aiSearching}
          aiPhase={aiPhase}
          aiPhaseDetail={aiPhaseDetail}
          aiSummary={aiSummary}
          aiHits={aiHits}
          showAiEmpty={showAiEmpty}
          showEmailGroup={showEmailGroup}
          lastLatencyMs={lastLatencyMs}
        />
      </section>
    </div>,
    document.body
  )
}
