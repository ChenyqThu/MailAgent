import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  Cloud,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  Smartphone,
  UploadCloud
} from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { isElectronIpcAvailable } from '@shared/ipc/client'
import { buildLibraryPreviewUrl } from '@shared/libraryIpcContract'
import { qk } from '@shared/lib/queryKeys'
import { useMailApi } from '@shared/hooks/useMailApi'
import { toastSuccess } from '@shared/state/toast'
import { toastFailure } from '@shared/lib/toastFailure'
import { openExternal } from '@shared/components/connectors/consoleShared'
import { ImageLightbox } from '@shared/components/email/EmailBodyFrame'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { HTML_PREVIEW_SANDBOX } from '@shared/components/library/HtmlPreview'
import { useLibraryApi } from '@shared/components/library/hooks'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import type { WorkspaceArtifact } from './deriveSessionWorkspace'
import { ChevronDown, CopyIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { StatusText } from '@shared/components/ui/StatusText'

export interface InspectorArtifactPreviewProps {
  readonly artifact: WorkspaceArtifact
  readonly onBack: () => void
  readonly expanded?: boolean | undefined
  readonly onToggleExpand?: (() => void) | undefined
  /** 关掉整个工作区的按钮，排在标题栏最后。 */
  readonly closeButton?: React.ReactNode
}

const STREAM_SRCDOC_THROTTLE_MS = 350

function isElectronPreviewAvailable(): boolean {
  return isElectronIpcAvailable()
}

function normalizePublishSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned || 'artifact'
}

function triggerBlobDownload(filename: string, blob: Blob): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000)
}

function triggerHtmlDownload(filename: string, html: string): void {
  triggerBlobDownload(filename, new Blob([html], { type: 'text/html;charset=utf-8' }))
}

function parseArtifactBundleTarget(
  virtualPath: string | undefined,
  fallbackSlug: string | undefined,
  fallbackVersion: number | undefined
): { slug: string; version?: number } | null {
  if (virtualPath) {
    const match = /^agent-docs\/artifacts\/([^/]+)\/v(\d+)(?:\/|$)/.exec(virtualPath)
    if (match) {
      return { slug: match[1], version: Number(match[2]) }
    }
  }
  if (fallbackSlug) {
    return fallbackVersion !== undefined
      ? { slug: fallbackSlug, version: fallbackVersion }
      : { slug: fallbackSlug }
  }
  return null
}

/** 工作区里点开一件产物：HTML 页面、资料库文档、图片、邮件草稿、报告、事项或计划。 */
export function InspectorArtifactPreview({
  artifact,
  onBack,
  expanded = false,
  onToggleExpand,
  closeButton
}: InspectorArtifactPreviewProps): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const libraryApi = useLibraryApi()
  const mailApi = useMailApi()
  const [publishing, setPublishing] = useState(false)
  const [openingBrowser, setOpeningBrowser] = useState(false)
  const [publishedByKey, setPublishedByKey] = useState<
    Record<string, { readonly reviewUrl: string; readonly shareUrl?: string; readonly version?: number }>
  >({})
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [htmlMode, setHtmlMode] = useState<'rendered' | 'source'>('rendered')
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [prevArtifactId, setPrevArtifactId] = useState(artifact.id)
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [versionOpen, setVersionOpen] = useState(false)
  const versionRef = useRef<HTMLButtonElement>(null)

  if (prevArtifactId !== artifact.id) {
    setPrevArtifactId(artifact.id)
    setSelectedVersion(null)
    setHtmlMode('rendered')
    setViewport('desktop')
  }

  const isHtmlArtifact = artifact.kind === 'html' || artifact.isHtml === true
  const versions = artifact.versions ?? []
  const activeVersionEntry =
    versions.length > 0
      ? ((selectedVersion !== null
          ? versions.find((v) => v.version === selectedVersion)
          : undefined) ?? versions[versions.length - 1])
      : null

  const activeFileId = activeVersionEntry?.fileId ?? artifact.fileId
  const activeVirtualPath = activeVersionEntry?.virtualPath ?? artifact.virtualPath
  const activeContentFallback = activeVersionEntry?.content ?? artifact.content ?? ''
  const activeSubtitle =
    activeVersionEntry?.changeNote ??
    (artifact.subtitle && artifact.subtitle !== artifact.to ? artifact.subtitle : undefined)

  const connectorsQ = useQuery({
    queryKey: qk.connectors(),
    queryFn: () => mailApi.connector.list(),
    enabled: isHtmlArtifact && typeof mailApi?.connector?.list === 'function',
    staleTime: 30_000,
    retry: false,
    meta: { optional: '只用来决定「发布」还是「去设置连接」；读不到按没连接处理，入口仍可用' }
  })
  const artifactServerConnected = (connectorsQ.data ?? []).some(
    (c) => c.connector_id === 'artifact_server' && c.enabled && c.status === 'connected'
  )

  const publishStateKey = `${artifact.id}:v${activeVersionEntry?.version ?? artifact.version ?? 1}`
  const matchingArtifactRemote =
    artifact.remoteUrl &&
    (artifact.remoteVersion == null ||
      activeVersionEntry == null ||
      artifact.remoteVersion === activeVersionEntry.version)
      ? {
          reviewUrl: artifact.remoteUrl,
          shareUrl: artifact.shareUrl,
          version: artifact.remoteVersion
        }
      : null
  const activeRemote = publishedByKey[publishStateKey] ?? matchingArtifactRemote

  const liveTextQ = useQuery({
    queryKey: ['library', 'inspector-preview', activeFileId ?? 'none'],
    queryFn: () => libraryApi.text(activeFileId as number),
    enabled: !isHtmlArtifact && artifact.kind === 'library' && activeFileId != null,
    staleTime: 30_000
  })

  const previewUrl =
    isHtmlArtifact &&
    isElectronPreviewAvailable() &&
    activeFileId != null &&
    activeVirtualPath
      ? buildLibraryPreviewUrl(activeVirtualPath)
      : null

  const liveHtmlFileQ = useQuery({
    queryKey: ['library', 'inspector-html', activeFileId ?? 'none'],
    queryFn: () => libraryApi.file(activeFileId as number),
    enabled:
      isHtmlArtifact &&
      activeFileId != null &&
      !activeContentFallback &&
      typeof libraryApi.file === 'function' &&
      (htmlMode === 'source' || previewUrl === null),
    staleTime: 30_000
  })

  const effectiveContent = isHtmlArtifact
    ? activeContentFallback ||
      (typeof liveHtmlFileQ.data?.content === 'string' ? liveHtmlFileQ.data.content : '')
    : (typeof liveTextQ.data?.markdown === 'string' && liveTextQ.data.markdown) ||
      activeContentFallback

  const isStreamingSrcDoc = isHtmlArtifact && activeFileId == null && previewUrl === null
  const [throttledSrcDoc, setThrottledSrcDoc] = useState<{
    readonly artifactId: string
    readonly content: string
  }>(() => ({ artifactId: artifact.id, content: effectiveContent }))
  const lastSrcDocCommitRef = useRef(0)

  if (throttledSrcDoc.artifactId !== artifact.id) {
    setThrottledSrcDoc({ artifactId: artifact.id, content: effectiveContent })
  } else if (
    isStreamingSrcDoc &&
    throttledSrcDoc.content.length === 0 &&
    effectiveContent.length > 0
  ) {
    setThrottledSrcDoc({ artifactId: artifact.id, content: effectiveContent })
  }

  useEffect(() => {
    if (!isStreamingSrcDoc) {
      lastSrcDocCommitRef.current = 0
      return
    }
    if (throttledSrcDoc.artifactId !== artifact.id) return
    if (throttledSrcDoc.content === effectiveContent) {
      lastSrcDocCommitRef.current = effectiveContent.length > 0 ? Date.now() : 0
      return
    }
    const elapsed =
      lastSrcDocCommitRef.current === 0
        ? STREAM_SRCDOC_THROTTLE_MS
        : Date.now() - lastSrcDocCommitRef.current
    const delay = Math.max(0, STREAM_SRCDOC_THROTTLE_MS - elapsed)
    const timer = window.setTimeout(() => {
      lastSrcDocCommitRef.current = Date.now()
      setThrottledSrcDoc({ artifactId: artifact.id, content: effectiveContent })
    }, delay)
    return (): void => {
      window.clearTimeout(timer)
    }
  }, [
    artifact.id,
    effectiveContent,
    isStreamingSrcDoc,
    throttledSrcDoc.artifactId,
    throttledSrcDoc.content
  ])

  const liveSrcDoc = isStreamingSrcDoc
    ? throttledSrcDoc.artifactId === artifact.id
      ? throttledSrcDoc.content
      : effectiveContent
    : effectiveContent

  const copyPayload =
    artifact.kind === 'plan' && artifact.plan
      ? [
          artifact.plan.goal,
          ...artifact.plan.steps.map((s, idx) => `${idx + 1}. [${s.status}] ${s.title}`)
        ].join('\n')
      : artifact.kind === 'image'
        ? (artifact.content || artifact.imageUrl || '')
        : effectiveContent

  const canOpenLibrary =
    (artifact.kind === 'library' || artifact.kind === 'html') && activeFileId != null
  const canOpenMatter = artifact.kind === 'matter' && artifact.matterPublicId != null
  const hasHtmlRenderSource = previewUrl !== null || effectiveContent.length > 0
  const bundleTarget = parseArtifactBundleTarget(
    activeVirtualPath,
    artifact.slug,
    activeVersionEntry?.version ?? artifact.version
  )
  const prefersBundlePublish =
    Boolean(bundleTarget) && typeof libraryApi.publishArtifactBundle === 'function'
  const canInvokeSinglePublish =
    effectiveContent.length > 0 && typeof mailApi?.connector?.invokeTool === 'function'
  const canDownloadHtml =
    isHtmlArtifact &&
    (effectiveContent.length > 0 ||
      (activeFileId != null && typeof libraryApi.inlineUrl === 'function'))
  const canOpenInBrowser =
    isHtmlArtifact &&
    bundleTarget !== null &&
    typeof libraryApi.issueArtifactPreviewToken === 'function'
  const canShowCloudControl =
    isHtmlArtifact &&
    (hasHtmlRenderSource || (Boolean(bundleTarget) && typeof libraryApi.publishArtifactBundle === 'function'))
  const isFullHeightHtmlRender =
    isHtmlArtifact && htmlMode === 'rendered' && hasHtmlRenderSource

  const handleCopy = (): void => {
    if (!copyPayload || !navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(copyPayload).then(() => toastSuccess(t('chat.inspector.copied')))
  }

  const handleDownloadHtml = async (): Promise<void> => {
    const baseName = artifact.slug
      ? activeVersionEntry
        ? `${artifact.slug}-v${activeVersionEntry.version}.html`
        : `${artifact.slug}.html`
      : artifact.title.endsWith('.html')
        ? artifact.title
        : `${artifact.title}.html`
    let fetchError: unknown = null
    if (
      activeFileId != null &&
      typeof libraryApi.inlineUrl === 'function' &&
      typeof fetch === 'function'
    ) {
      try {
        const resp = await fetch(libraryApi.inlineUrl(activeFileId), { credentials: 'include' })
        if (resp.ok) {
          const blob = await resp.blob()
          triggerBlobDownload(baseName, blob)
          return
        }
        fetchError = new Error(`HTTP ${resp.status}`)
      } catch (err) {
        fetchError = err
      }
    }
    if (!effectiveContent) {
      toastFailure({ title: t('chat.inspector.downloadFailed'), error: fetchError, t })
      return
    }
    triggerHtmlDownload(baseName, effectiveContent)
  }

  const handleOpenInBrowser = async (): Promise<void> => {
    if (openingBrowser || !bundleTarget || typeof libraryApi.issueArtifactPreviewToken !== 'function') {
      return
    }
    setOpeningBrowser(true)
    try {
      const res = await libraryApi.issueArtifactPreviewToken({
        slug: bundleTarget.slug,
        ...(bundleTarget.version !== undefined ? { version: bundleTarget.version } : {})
      })
      if (!res?.preview_url) {
        throw new Error('Preview URL unavailable')
      }
      openExternal(res.preview_url)
    } catch (err) {
      toastFailure({ title: t('chat.inspector.openInBrowserFailed'), error: err, t })
    } finally {
      setOpeningBrowser(false)
    }
  }

  const handleOpenOriginal = (): void => {
    if (canOpenLibrary && activeFileId != null) {
      void navigate({ to: '/library', search: { file: activeFileId } })
      return
    }
    if (canOpenMatter && artifact.matterPublicId) {
      useMatterNavigation.getState().open(artifact.matterPublicId)
      void navigate({ to: '/matters' })
    }
  }

  const handleOpenCloudSettings = (): void => {
    void navigate({
      to: '/settings',
      search: { tab: 'connectors', item: 'preset:artifact_server' }
    })
  }

  const handleCopyShareLink = (): void => {
    const target = activeRemote?.shareUrl ?? activeRemote?.reviewUrl
    if (!target || !navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(target).then(() => toastSuccess(t('chat.inspector.cloud.shareCopied')))
  }

  const handlePublishCloud = async (): Promise<void> => {
    if (publishing) return
    const useBundleApi =
      prefersBundlePublish && bundleTarget && typeof libraryApi.publishArtifactBundle === 'function'
    if (!useBundleApi && (!effectiveContent || !mailApi?.connector?.invokeTool)) return
    setPublishing(true)
    try {
      let reviewUrl: string | undefined
      let shareUrl: string | undefined
      let publishedVersion: number | undefined

      if (useBundleApi && bundleTarget) {
        const res = await libraryApi.publishArtifactBundle({
          slug: bundleTarget.slug,
          ...(bundleTarget.version !== undefined ? { version: bundleTarget.version } : {}),
          title: artifact.title,
          artifact_type: artifact.artifactType ?? 'app',
          ...(activeVersionEntry?.changeNote ? { change_note: activeVersionEntry.changeNote } : {})
        })
        reviewUrl = res.review_url ?? res.share_url
        shareUrl = res.share_url
        publishedVersion = typeof res.version === 'number' ? res.version : undefined
      } else if (mailApi?.connector?.invokeTool) {
        const slug = artifact.slug || normalizePublishSlug(artifact.title)
        const res = await mailApi.connector.invokeTool('artifact_server', 'artifact_publish', {
          slug,
          title: artifact.title,
          artifact_type: artifact.artifactType ?? 'app',
          html: effectiveContent,
          ...(activeVersionEntry?.changeNote ? { change_note: activeVersionEntry.changeNote } : {})
        })
        if (res.is_error) {
          throw new Error(res.content || 'Publish failed')
        }
        const parsed = JSON.parse(res.content) as {
          ok?: boolean
          message?: string
          version?: number
          review_url?: string
          share_url?: string
          links?: { review_url?: string; share_url?: string }
        }
        if (parsed.ok === false) {
          throw new Error(parsed.message || 'Publish failed')
        }
        reviewUrl = parsed.review_url ?? parsed.links?.review_url ?? parsed.share_url
        shareUrl = parsed.share_url ?? parsed.links?.share_url
        publishedVersion = typeof parsed.version === 'number' ? parsed.version : undefined
      }

      if (!reviewUrl) {
        throw new Error('Artifact Server did not return a review URL')
      }
      setPublishedByKey((prev) => ({
        ...prev,
        [publishStateKey]: {
          reviewUrl,
          shareUrl,
          version: publishedVersion
        }
      }))
      toastSuccess(t('chat.inspector.cloud.publishSuccess'))
    } catch (err) {
      toastFailure({ title: t('chat.inspector.cloud.publishFailed'), error: err, t })
    } finally {
      setPublishing(false)
    }
  }

  const loadingPreview =
    (!isHtmlArtifact && artifact.kind === 'library' && activeFileId != null && liveTextQ.isLoading) ||
    (isHtmlArtifact &&
      activeFileId != null &&
      !activeContentFallback &&
      (htmlMode === 'source' || previewUrl === null) &&
      liveHtmlFileQ.isLoading)

  const canPublish = artifactServerConnected && (prefersBundlePublish || canInvokeSinglePublish)
  const menu: PopmenuItem[] = [
    ...(canOpenInBrowser
      ? [
          {
            kind: 'action' as const,
            id: 'browser',
            label: t('chat.inspector.openInSystemBrowser'),
            icon: <Globe size={14} />,
            disabled: openingBrowser,
            onSelect: () => void handleOpenInBrowser()
          }
        ]
      : []),
    ...(canDownloadHtml
      ? [
          {
            kind: 'action' as const,
            id: 'download',
            label: t('chat.inspector.downloadHtml'),
            icon: <Download size={14} />,
            onSelect: () => void handleDownloadHtml()
          }
        ]
      : []),
    ...(copyPayload.length > 0
      ? [
          {
            kind: 'action' as const,
            id: 'copy',
            label: t('chat.inspector.copy'),
            icon: <CopyIcon size={14} />,
            onSelect: handleCopy
          }
        ]
      : []),
    ...(canOpenLibrary || canOpenMatter
      ? [
          {
            kind: 'action' as const,
            id: 'original',
            label: t('chat.inspector.openOriginal'),
            icon: <ExternalLink size={14} />,
            onSelect: handleOpenOriginal
          }
        ]
      : []),
    ...(canShowCloudControl
      ? [
          { kind: 'separator' as const, id: 'cloud' },
          canPublish
            ? {
                kind: 'action' as const,
                id: 'publish',
                label: t(
                  activeRemote ? 'chat.inspector.cloud.updateCloud' : 'chat.inspector.cloud.publish'
                ),
                icon: <UploadCloud size={14} />,
                disabled: publishing,
                onSelect: () => void handlePublishCloud()
              }
            : {
                kind: 'action' as const,
                id: 'connect',
                label: t('chat.inspector.cloud.publish'),
                icon: <UploadCloud size={14} />,
                description: t('chat.inspector.cloud.connectTitle'),
                onSelect: handleOpenCloudSettings
              }
        ]
      : [])
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 pl-2.5 pr-2.5">
        <HoverTip asChild side="bottom" text={t('chat.inspector.backToOverview')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
            aria-label={t('chat.inspector.backToOverview')}
            className="w-7 shrink-0 px-0 text-ink-fg-2"
          >
            <ArrowLeft aria-hidden />
          </Button>
        </HoverTip>
        <HoverTip asChild side="bottom" text={artifact.title}>
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
            {artifact.title}
          </h2>
        </HoverTip>
        <OverflowMenu items={menu} width={240} maxHeight={440} />
        {onToggleExpand && (
          <HoverTip
            asChild
            side="bottom"
            text={t(expanded ? 'chat.inspector.collapsePreview' : 'chat.inspector.expandPreview')}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onToggleExpand}
              aria-label={t(
                expanded ? 'chat.inspector.collapsePreview' : 'chat.inspector.expandPreview'
              )}
              className="w-7 shrink-0 px-0 text-ink-fg-2"
            >
              {expanded ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
            </Button>
          </HoverTip>
        )}
        {closeButton}
      </div>

      {((isHtmlArtifact && hasHtmlRenderSource) || versions.length > 1) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-2">
          {isHtmlArtifact && hasHtmlRenderSource && (
            <SegmentedControl<'rendered' | 'source'>
              value={htmlMode}
              onChange={setHtmlMode}
              ariaLabel={t('chat.inspector.previewRendered')}
              options={[
                { value: 'rendered', label: t('chat.inspector.previewRendered') },
                { value: 'source', label: t('chat.inspector.previewSource') }
              ]}
            />
          )}
          {isFullHeightHtmlRender && (
            <SegmentedControl<'desktop' | 'mobile'>
              value={viewport}
              onChange={setViewport}
              ariaLabel={t('chat.inspector.viewport')}
              options={[
                {
                  value: 'desktop',
                  label: <Monitor size={14} aria-hidden />,
                  ariaLabel: t('chat.inspector.viewportDesktop')
                },
                {
                  value: 'mobile',
                  label: <Smartphone size={14} aria-hidden />,
                  ariaLabel: t('chat.inspector.viewportMobile')
                }
              ]}
            />
          )}
          {versions.length > 1 && activeVersionEntry !== null && (
            <span className="relative ml-auto">
              <Button
                ref={versionRef}
                type="button"
                variant="ghost"
                size="sm"
                aria-haspopup="menu"
                aria-expanded={versionOpen}
                onClick={() => setVersionOpen((v) => !v)}
                className="font-normal tabular-nums text-ink-fg-2"
              >
                {`${t('chat.inspector.versionLabel')} ${activeVersionEntry.version}`}
                <ChevronDown size={13} aria-hidden />
              </Button>
              <Popmenu
                open={versionOpen}
                onClose={() => setVersionOpen(false)}
                ariaLabel={t('chat.inspector.versionLabel')}
                triggerRef={versionRef}
                align="end"
                width={180}
                portal
                items={[...versions].reverse().map((ver) => ({
                  kind: 'radio' as const,
                  id: String(ver.version),
                  label: `${t('chat.inspector.versionLabel')} ${ver.version}`,
                  checked: ver.version === activeVersionEntry.version,
                  onSelect: () => setSelectedVersion(ver.version)
                }))}
              />
            </span>
          )}
        </div>
      )}

      <div
        className={cn(
          'min-h-0 flex-1 px-4 pb-4',
          isFullHeightHtmlRender
            ? 'flex flex-col gap-3 overflow-hidden'
            : 'scrollbar-thin space-y-3 overflow-y-auto'
        )}
      >
        <div className="shrink-0 space-y-1 text-aux text-ink-fg-2 empty:hidden">
          {artifact.artifactType && (
            <div>{t(`chat.inspector.artifactTypes.${artifact.artifactType}`)}</div>
          )}
          {activeVirtualPath && (
            <div className="truncate font-mono text-meta" title={activeVirtualPath}>
              {activeVirtualPath}
            </div>
          )}
          {artifact.to && <div className="break-words">To: {artifact.to}</div>}
          {activeSubtitle && <div>{activeSubtitle}</div>}
          {publishing && (
            <StatusText icon={<Loader2 className="animate-spin" />}>
              {t('chat.inspector.cloud.publishing')}
            </StatusText>
          )}
          {!publishing && activeRemote !== null && (
            <div className="flex flex-wrap items-center gap-x-1">
              <StatusText icon={<Cloud />} className="mr-1 tabular-nums">
                {activeRemote.version != null
                  ? `${t('chat.inspector.cloud.badge')} · v${activeRemote.version}`
                  : t('chat.inspector.cloud.badge')}
              </StatusText>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => openExternal(activeRemote.reviewUrl)}
              >
                {t('chat.inspector.cloud.openReview')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={handleCopyShareLink}>
                {t('chat.inspector.cloud.copyShareLink')}
              </Button>
            </div>
          )}
        </div>

        {artifact.kind === 'image' && artifact.imageUrl && (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setLightboxSrc(artifact.imageUrl ?? null)}
              className="block w-full overflow-hidden rounded-[var(--r-card)] bg-[var(--surface-card)]"
            >
              <img
                src={artifact.imageUrl}
                alt={artifact.title}
                className="max-h-80 w-full object-contain"
              />
            </button>
            {artifact.content && (
              <p className="whitespace-pre-wrap break-words text-aux text-ink-fg-2">
                {artifact.content}
              </p>
            )}
          </div>
        )}

        {artifact.kind === 'plan' && artifact.plan && (
          <ol className="divide-y divide-[var(--hairline)] text-aux">
            {artifact.plan.steps.map((step) => (
              <li key={step.id} className="py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-ink-fg">{step.title}</span>
                  <StatusText className="shrink-0">
                    {t(`chat.planCard.status.${step.status}`)}
                  </StatusText>
                </div>
                {step.note && <p className="mt-1 text-ink-fg-2">{step.note}</p>}
              </li>
            ))}
          </ol>
        )}

        {(artifact.kind === 'library' ||
          artifact.kind === 'html' ||
          artifact.kind === 'file' ||
          artifact.kind === 'draft' ||
          artifact.kind === 'report' ||
          artifact.kind === 'matter') && (
          <>
            {loadingPreview && !hasHtmlRenderSource && !effectiveContent ? (
              <p className="text-aux text-ink-fg-2">{t('chat.inspector.loadingPreview')}</p>
            ) : isFullHeightHtmlRender ? (
              <div
                className={cn(
                  'flex min-h-0 flex-1 overflow-hidden rounded-[var(--r-card)] border border-[var(--hairline)]',
                  viewport === 'mobile' ? 'justify-center bg-[var(--surface-card)] p-3' : 'bg-white'
                )}
              >
                <iframe
                  key={previewUrl ?? 'srcdoc'}
                  title={artifact.title}
                  {...(previewUrl !== null ? { src: previewUrl } : { srcDoc: liveSrcDoc })}
                  sandbox={HTML_PREVIEW_SANDBOX}
                  className={cn(
                    'min-h-[360px] flex-1 bg-white',
                    viewport === 'mobile'
                      ? 'w-[390px] max-w-full flex-none rounded-[var(--r-ctl)]'
                      : 'h-full w-full'
                  )}
                />
              </div>
            ) : effectiveContent.length > 0 ? (
              !isHtmlArtifact && artifact.isMarkdown !== false ? (
                <div className="text-body text-ink-fg">
                  <TranslatedBody text={effectiveContent} />
                </div>
              ) : (
                <pre className="scrollbar-thin overflow-x-auto whitespace-pre-wrap break-words rounded-[var(--r-card)] bg-[var(--surface-card)] p-3 font-mono text-meta leading-relaxed text-ink-fg-1">
                  {effectiveContent}
                </pre>
              )
            ) : (
              <p className="text-aux text-ink-fg-2">{t('chat.inspector.previewUnavailable')}</p>
            )}
          </>
        )}
      </div>

      {lightboxSrc !== null && (
        <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      )}
    </div>
  )
}
