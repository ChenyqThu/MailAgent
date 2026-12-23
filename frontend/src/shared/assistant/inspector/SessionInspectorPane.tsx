import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import {
  Code2,
  ExternalLink,
  File,
  FileText,
  FolderKanban,
  Globe,
  Image as ImageIcon,
  ListChecks,
  Mail,
  Paperclip,
  Plug,
  Sparkles,
  User,
  type LucideIcon
} from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { ChevronDown, SearchIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Switch } from '@shared/components/ui/switch'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { useActiveEmail } from '@shared/state/active-email'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { openUrlInBuiltInBrowser } from '@shared/state/open-in-browser'
import { formatTokens } from '@shared/assistant/components/modelDetailCard.lib'
import { sessionKeyForId, useSessionDisabledConnectors } from '@shared/assistant/sessionConnectors'
import type {
  WorkspaceArtifact,
  WorkspaceArtifactKind,
  WorkspaceSource,
  WorkspaceSourceKind
} from './deriveSessionWorkspace'
import type { SessionInspectorContextValue } from './inspectorContext'
import { useSessionInspector } from './inspectorContext'
import { InspectorArtifactPreview } from './InspectorArtifactPreview'

const ARTIFACT_ICON: Record<WorkspaceArtifactKind, LucideIcon> = {
  html: Code2,
  image: ImageIcon,
  draft: Mail,
  plan: ListChecks,
  matter: FolderKanban,
  file: File,
  report: FileText,
  library: FileText
}

const SOURCE_ICON: Record<WorkspaceSourceKind, LucideIcon> = {
  email: Mail,
  matter: FolderKanban,
  contact: User,
  attachment: Paperclip,
  kos: Sparkles,
  library: FileText
}

const ROW =
  'flex w-full items-center gap-2.5 rounded-[var(--r-ctl)] px-2 py-1.5 text-left text-aux text-ink-fg'
const ROW_BUTTON = cn(
  ROW,
  'transition-colors duration-fast hover:bg-ink-3',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'
)
const ROW_ICON = 'size-[15px] shrink-0 text-ink-fg-2'

/** 一段：灰字小标题（点一下收起）加若干行。 */
function InspectorSection({
  title,
  count,
  children
}: {
  readonly title: string
  readonly count: number
  readonly children: React.ReactNode
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(true)
  return (
    <section className="pt-3 first:pt-0">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex h-7 w-full items-center gap-1 rounded-[var(--r-ctl)] px-2 text-left text-aux text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
      >
        <span className="truncate">{title}</span>
        <span className="tabular-nums">{count}</span>
        <ChevronDown
          size={13}
          aria-hidden
          className={cn(
            'ml-auto shrink-0 transition-transform duration-fast motion-reduce:transition-none',
            !expanded && '-rotate-90'
          )}
        />
      </button>
      <CollapsibleRegion expanded={expanded}>{children}</CollapsibleRegion>
    </section>
  )
}

function SourceRows({
  caption,
  sources,
  onOpen
}: {
  readonly caption: string
  readonly sources: readonly WorkspaceSource[]
  readonly onOpen: (src: WorkspaceSource) => void
}): React.JSX.Element | null {
  if (sources.length === 0) return null
  return (
    <>
      <div className="px-2 pb-0.5 pt-1 text-aux text-ink-fg-2">{caption}</div>
      {sources.map((src) => {
        const Icon = SOURCE_ICON[src.kind]
        return (
          <button key={src.key} type="button" onClick={() => onOpen(src)} className={ROW_BUTTON}>
            <Icon className={ROW_ICON} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{src.title}</span>
          </button>
        )
      })}
    </>
  )
}

const INSPECTOR_EXIT_MS = 200
type InspectorTransitionPhase = 'entering' | 'open' | 'closing'

function SessionInspectorOpenPane({
  inspector,
  presentation,
  phase,
  overlayClassName
}: {
  readonly inspector: SessionInspectorContextValue
  readonly presentation: 'push' | 'overlay'
  readonly phase: InspectorTransitionPhase
  readonly overlayClassName: string
}): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const reduce = useReducedMotion()
  const [filterText, setFilterText] = useState('')
  const { disabledIds, toggleConnector } = useSessionDisabledConnectors(
    sessionKeyForId(inspector.sessionId)
  )
  const disabledSet = useMemo(() => new Set(disabledIds), [disabledIds])

  const { snapshot, previewArtifactId, contextUsage } = inspector
  const activeArtifact: WorkspaceArtifact | null = useMemo(() => {
    if (!previewArtifactId) return null
    return snapshot.artifacts.find((a) => a.id === previewArtifactId) ?? null
  }, [previewArtifactId, snapshot.artifacts])

  const [expanded, setExpanded] = useState(false)
  const [customWidth, setCustomWidth] = useState<number | null>(null)
  const [prevActiveId, setPrevActiveId] = useState<string | null>(null)
  const currentActiveId = activeArtifact?.id ?? null
  if (prevActiveId !== currentActiveId) {
    setPrevActiveId(currentActiveId)
    if (currentActiveId === null) {
      setExpanded(false)
      setCustomWidth(null)
    }
  }

  const asideRef = useRef<HTMLElement | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanupRef.current?.(), [])

  const startResizeDrag = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    dragCleanupRef.current?.()
    const startX = e.clientX
    const startWidth = asideRef.current?.getBoundingClientRect().width ?? 540
    const onMove = (moveEvt: PointerEvent): void => {
      const viewportMax =
        typeof window !== 'undefined'
          ? Math.max(560, Math.round(window.innerWidth * 0.72))
          : 1000
      const next = Math.max(420, Math.min(viewportMax, Math.round(startWidth + (startX - moveEvt.clientX))))
      setCustomWidth(next)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      dragCleanupRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    dragCleanupRef.current = onUp
  }, [])

  // 浮层盖住整个对话：打开时焦点进来，Esc 只关浮层（不传到输入框去停止回复），关上后焦点回到开关。
    const overlayOpen = presentation === 'overlay' && phase !== 'closing'
  useEffect(() => {
    const root = asideRef.current
    if (!overlayOpen || root === null) return
    // 减少动效时浮层直接卸载，清理时 root 已脱离文档，要先记下它的上级。
    const host = root.parentElement
    let tries = 0
    let raf = 0
    const tryFocus = (): void => {
      const target =
        root.querySelector<HTMLElement>('[data-inspector-autofocus]') ??
        root.querySelector<HTMLElement>('button, input')
      target?.focus()
      if (!root.contains(document.activeElement) && ++tries < 20) {
        raf = window.requestAnimationFrame(tryFocus)
      }
    }
    tryFocus()
    return () => {
      window.cancelAnimationFrame(raf)
      const active = document.activeElement
      if (active !== null && active !== document.body && !root.contains(active)) return
      const pillSelector = '[data-testid="inspector-toggle-pill"]'
      let scope = host
      while (scope !== null && scope.querySelector(pillSelector) === null) {
        scope = scope.parentElement
      }
      scope?.querySelector<HTMLElement>(pillSelector)?.focus()
    }
  }, [overlayOpen])

  const handleToggleExpand = useCallback((): void => {
    setCustomWidth(null)
    setExpanded((prev) => !prev)
  }, [])

  const query = filterText.trim().toLowerCase()

  const filteredArtifacts = useMemo(() => {
    if (!query) return snapshot.artifacts
    return snapshot.artifacts.filter(
      (a) =>
        a.title.toLowerCase().includes(query) ||
        (a.virtualPath?.toLowerCase().includes(query) ?? false) ||
        (a.subtitle?.toLowerCase().includes(query) ?? false)
    )
  }, [snapshot.artifacts, query])

  const filteredExplicitSources = useMemo(() => {
    if (!query) return snapshot.sources.explicit
    return snapshot.sources.explicit.filter(
      (s) =>
        s.title.toLowerCase().includes(query) ||
        (s.virtualPath?.toLowerCase().includes(query) ?? false)
    )
  }, [snapshot.sources.explicit, query])

  const filteredConsultedSources = useMemo(() => {
    if (!query) return snapshot.sources.consulted
    return snapshot.sources.consulted.filter(
      (s) =>
        s.title.toLowerCase().includes(query) ||
        (s.virtualPath?.toLowerCase().includes(query) ?? false)
    )
  }, [snapshot.sources.consulted, query])

  const filteredLinks = useMemo(() => {
    if (!query) return snapshot.links
    return snapshot.links.filter(
      (l) => l.title.toLowerCase().includes(query) || l.hostname.toLowerCase().includes(query)
    )
  }, [snapshot.links, query])

  const filteredSkills = useMemo(() => {
    if (!query) return snapshot.skills
    return snapshot.skills.filter((s) => s.name.toLowerCase().includes(query))
  }, [snapshot.skills, query])

  const filteredConnectors = useMemo(() => {
    if (!query) return snapshot.connectorsUsed
    return snapshot.connectorsUsed.filter(
      (c) =>
        c.displayName.toLowerCase().includes(query) ||
        c.actions.some((a) => a.toLowerCase().includes(query))
    )
  }, [snapshot.connectorsUsed, query])

  const handleOpenSource = (src: WorkspaceSource): void => {
    if (src.kind === 'email' && src.internalId != null) {
      useActiveEmail.getState().setActive(src.internalId, { navTarget: true })
      void navigate({ to: '/' })
      return
    }
    if (src.kind === 'library' && src.fileId != null) {
      void navigate({ to: '/library', search: { file: src.fileId } })
      return
    }
    if (src.kind === 'matter' && src.matterPublicId) {
      useMatterNavigation.getState().open(src.matterPublicId)
      void navigate({ to: '/matters' })
      return
    }
    if (src.kind === 'contact' && src.contactId != null) {
      useContactNavigation.getState().open(src.contactId)
      void navigate({ to: '/contacts' })
    }
  }

  const sourcesTotal = filteredExplicitSources.length + filteredConsultedSources.length
  const totalFiltered =
    filteredArtifacts.length +
    sourcesTotal +
    filteredLinks.length +
    filteredSkills.length +
    filteredConnectors.length

  const showFilter = snapshot.totalItems >= 8

  const overlay = presentation === 'overlay'
  // 展开看产物时盖过对话：并排的话对话只剩一窄条。
  const floating = overlay || (activeArtifact !== null && expanded)
  const useCustomPushWidth = activeArtifact !== null && !floating && customWidth !== null

  const paneWidthClass =
    activeArtifact !== null
      ? overlay
        ? expanded
          ? 'w-[96%]'
          : 'w-[460px] max-w-[94%]'
        : expanded
          ? 'w-[min(920px,64vw)] max-w-[calc(100%-48px)]'
          : cn(!useCustomPushWidth && 'w-[540px]', 'max-w-[calc(100%-320px)]')
      : 'w-[280px] max-w-[90%]'

  const closeButton = (
    <HoverTip asChild side="bottom" text={t('chat.inspector.close')} shortcut="inspectorToggle">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => inspector.setOpen(false)}
        data-inspector-autofocus={showFilter && activeArtifact === null ? undefined : ''}
        aria-label={t('chat.inspector.close')}
        className="w-7 shrink-0 px-0 text-ink-fg-2"
      >
        <X />
      </Button>
    </HoverTip>
  )

  const content =
    activeArtifact !== null ? (
      <InspectorArtifactPreview
        artifact={activeArtifact}
        onBack={inspector.closeArtifactPreview}
        expanded={expanded}
        onToggleExpand={handleToggleExpand}
        closeButton={closeButton}
      />
    ) : (
      <>
        <div className="flex h-11 shrink-0 items-center gap-1 pl-4 pr-2.5">
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
            {t('chat.inspector.title')}
          </h2>
          {closeButton}
        </div>

        {showFilter && (
          <div className="shrink-0 px-4 pb-2">
            <label className="flex h-[30px] items-center gap-2 rounded-[var(--r-ctl)] bg-[var(--surface-card)] px-2.5 focus-within:ring-2 focus-within:ring-coral/70">
              <SearchIcon size={14} active={false} className="shrink-0 text-ink-fg-2" />
              <input
                type="text"
                data-inspector-autofocus
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={t('chat.inspector.filterPlaceholder')}
                aria-label={t('chat.inspector.filterPlaceholder')}
                className="min-w-0 flex-1 bg-transparent text-aux text-ink-fg outline-none placeholder:text-ink-fg-2"
              />
            </label>
          </div>
        )}

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {totalFiltered === 0 && (
            <p className="px-2 py-1 text-aux text-ink-fg-2">
              {t(
                snapshot.totalItems === 0 ? 'chat.inspector.empty' : 'chat.inspector.noMatches'
              )}
            </p>
          )}

          {filteredArtifacts.length > 0 && (
            <InspectorSection
              title={t('chat.inspector.sections.artifacts')}
              count={filteredArtifacts.length}
            >
              {filteredArtifacts.map((artifact) => {
                const Icon = ARTIFACT_ICON[artifact.kind]
                const detail = [
                  artifact.artifactType
                    ? t(`chat.inspector.artifactTypes.${artifact.artifactType}`)
                    : t(`chat.inspector.artifactKinds.${artifact.kind}`),
                  artifact.version != null
                    ? `v${artifact.version}`
                    : artifact.writeCount && artifact.writeCount > 1
                      ? t('chat.inspector.writeCount', { count: artifact.writeCount })
                      : null
                ].filter((part) => part !== null)
                return (
                  <button
                    key={artifact.id}
                    type="button"
                    onClick={() => inspector.openArtifactPreview(artifact.id)}
                    className={cn(ROW_BUTTON, 'items-start')}
                  >
                    <Icon className={cn(ROW_ICON, 'mt-0.5')} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{artifact.title}</span>
                      <span className="block truncate tabular-nums text-ink-fg-2">
                        {detail.join(' · ')}
                      </span>
                    </span>
                  </button>
                )
              })}
            </InspectorSection>
          )}

          {filteredSkills.length > 0 && (
            <InspectorSection
              title={t('chat.inspector.sections.skills')}
              count={filteredSkills.length}
            >
              {filteredSkills.map((skill) => (
                <div key={skill.key} className={ROW}>
                  <Sparkles className={ROW_ICON} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{skill.name}</span>
                </div>
              ))}
            </InspectorSection>
          )}

          {sourcesTotal > 0 && (
            <InspectorSection title={t('chat.inspector.sections.sources')} count={sourcesTotal}>
              <SourceRows
                caption={t('chat.inspector.sourcesExplicit')}
                sources={filteredExplicitSources}
                onOpen={handleOpenSource}
              />
              <SourceRows
                caption={t('chat.inspector.sourcesConsulted')}
                sources={filteredConsultedSources}
                onOpen={handleOpenSource}
              />
            </InspectorSection>
          )}

          {filteredLinks.length > 0 && (
            <InspectorSection
              title={t('chat.inspector.sections.links')}
              count={filteredLinks.length}
            >
              {filteredLinks.map((link) => (
                <div key={link.url} className="flex items-center gap-0.5">
                  <HoverTip asChild text={t('chat.inspector.openInBuiltInBrowser')}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!openUrlInBuiltInBrowser(link.url)) {
                          window.open(link.url, '_blank', 'noopener,noreferrer')
                        }
                      }}
                      className={cn(ROW_BUTTON, 'min-w-0 flex-1 items-start')}
                    >
                      <Globe className={cn(ROW_ICON, 'mt-0.5')} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{link.title}</span>
                        <span className="block truncate text-ink-fg-2">{link.hostname}</span>
                      </span>
                    </button>
                  </HoverTip>
                  <HoverTip asChild text={t('chat.inspector.openInSystemBrowser')}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`${t('chat.inspector.openInSystemBrowser')}: ${link.title}`}
                      onClick={() => window.open(link.url, '_blank', 'noopener,noreferrer')}
                      className="w-7 shrink-0 px-0 text-ink-fg-2 [&_svg]:size-3.5"
                    >
                      <ExternalLink aria-hidden />
                    </Button>
                  </HoverTip>
                </div>
              ))}
            </InspectorSection>
          )}

          {filteredConnectors.length > 0 && (
            <InspectorSection
              title={t('chat.inspector.sections.connectors')}
              count={filteredConnectors.length}
            >
              {filteredConnectors.map((conn) => {
                const muted = disabledSet.has(conn.connectorId)
                return (
                  <div key={conn.connectorId} className={ROW}>
                    <Plug className={ROW_ICON} aria-hidden />
                    <span className={cn('min-w-0 flex-1 truncate', muted && 'text-ink-fg-2')}>
                      {conn.displayName}
                    </span>
                    <span className="tabular-nums text-ink-fg-2">×{conn.callCount}</span>
                    <HoverTip
                      asChild
                      text={t(
                        muted ? 'chat.inspector.unmuteForSession' : 'chat.inspector.muteForSession'
                      )}
                    >
                      <Switch
                        checked={!muted}
                        onCheckedChange={() => toggleConnector(conn.connectorId)}
                        aria-label={conn.displayName}
                      />
                    </HoverTip>
                  </div>
                )
              })}
            </InspectorSection>
          )}
        </div>

        {contextUsage !== null && (
          <div className="shrink-0 border-t border-[var(--hairline)] px-4 py-3">
            <div className="flex items-center justify-between gap-2 text-aux text-ink-fg-2">
              <span>{t('chat.inspector.contextBudget')}</span>
              <span className="tabular-nums">
                {contextUsage.limit !== null
                  ? `${formatTokens(contextUsage.used)} / ${formatTokens(contextUsage.limit)}`
                  : `~${formatTokens(contextUsage.used)}`}
              </span>
            </div>
            {contextUsage.ratio !== null && (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-ink-3">
                <div
                  className={cn(
                    'h-full rounded-full transition-[width] duration-fast motion-reduce:transition-none',
                    contextUsage.tone === 'danger'
                      ? 'bg-fail'
                      : contextUsage.tone === 'warn'
                        ? 'bg-warn'
                        : 'bg-ink-fg-2'
                  )}
                  style={{ width: `${Math.round(contextUsage.ratio * 100)}%` }}
                />
              </div>
            )}
          </div>
        )}
      </>
    )

  const isClosing = phase === 'closing'
  const isEntering = phase === 'entering'

  return (
    <>
      {overlay && (
        <div
          key="scrim"
          aria-hidden="true"
          className={cn(
            'absolute inset-x-0 bottom-0 z-30 bg-ink-1/40',
            overlayClassName,
            !reduce && 'transition-opacity duration-[200ms] ease-[var(--ease-cds-snap)]',
            isClosing || isEntering ? 'opacity-0' : 'opacity-100',
            isClosing && 'pointer-events-none'
          )}
          onClick={() => inspector.setOpen(false)}
        />
      )}
      <aside
        key="pane"
        ref={asideRef}
        data-testid="session-inspector-pane"
        data-floating={floating || undefined}
        aria-label={t('chat.inspector.title')}
        {...(overlay && {
          role: 'dialog',
          'aria-modal': true,
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
            e.preventDefault()
            e.stopPropagation()
            inspector.setOpen(false)
          }
        })}
        style={!isClosing && useCustomPushWidth ? { width: customWidth } : undefined}
        className={cn(
          'flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-[var(--hairline)] bg-ink-1',
          floating
            ? cn(
                'absolute bottom-0 right-0 z-30 [box-shadow:var(--pop-shadow)]',
                overlayClassName
              )
            : 'relative',
          !reduce &&
            (presentation === 'push' && !useCustomPushWidth
              ? 'transition-[width,opacity,transform] duration-[200ms] ease-[var(--ease-cds-snap)]'
              : 'transition-[opacity,transform] duration-[200ms] ease-[var(--ease-cds-snap)]'),
          isClosing && !floating ? 'w-0' : paneWidthClass,
          isClosing
            ? 'pointer-events-none translate-x-4 opacity-0'
            : isEntering
              ? 'translate-x-3 opacity-0'
              : 'translate-x-0 opacity-100'
        )}
      >
        {!floating && activeArtifact !== null && !isClosing && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('chat.inspector.title')}
            onPointerDown={startResizeDrag}
            className="absolute inset-y-0 left-0 z-10 w-1 cursor-col-resize transition-colors duration-fast hover:bg-coral/40"
          />
        )}
        {content}
      </aside>
    </>
  )
}

/** 对话右侧的工作区：平时是产物、来源、链接的清单，点开产物变宽看预览。没打开时不渲染。 */
export function SessionInspectorPane({
  presentation,
  overlayClassName = 'top-0'
}: {
  /** push = 和内容并排；overlay = 放不下，浮在内容上。 */
  readonly presentation: 'push' | 'overlay'
  /** 浮着时上缘的位置，用来让出宿主的标题栏。 */
  readonly overlayClassName?: string
}): React.JSX.Element | null {
  const inspector = useSessionInspector()
  const reduce = useReducedMotion()
  const isOpen = Boolean(inspector?.open)
  const [present, setPresent] = useState(isOpen)
  const [entered, setEntered] = useState(isOpen && reduce)

  if (isOpen && !present) {
    setPresent(true)
    setEntered(reduce)
  } else if (!isOpen && reduce && present) {
    setPresent(false)
    setEntered(false)
  }

  useEffect(() => {
    if (!isOpen) {
      if (reduce || !present) return
      const timer = window.setTimeout(() => {
        setPresent(false)
        setEntered(false)
      }, INSPECTOR_EXIT_MS)
      return () => window.clearTimeout(timer)
    }
    if (reduce) return
    let innerRaf = 0
    const outerRaf = window.requestAnimationFrame(() => {
      innerRaf = window.requestAnimationFrame(() => {
        setEntered(true)
      })
    })
    return () => {
      window.cancelAnimationFrame(outerRaf)
      if (innerRaf) window.cancelAnimationFrame(innerRaf)
    }
  }, [isOpen, present, reduce])

  if (!inspector || (!isOpen && (reduce || !present))) return null

  const phase: InspectorTransitionPhase = !isOpen
    ? 'closing'
    : reduce || entered
      ? 'open'
      : 'entering'

  return (
    <SessionInspectorOpenPane
      inspector={inspector}
      presentation={presentation}
      phase={phase}
      overlayClassName={overlayClassName}
    />
  )
}
