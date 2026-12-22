// 解析视图（design §2.4；mockup C5 / C6）：`GET /library/file/{id}/text` 的 markdown 经 Streamdown
// 渲染（与 chat 同一渲染器）；PDF 是带页分隔的纯文本（anydoc 的 pdf lane 默认不开），走 `<pre>`；
// `text_status` 的 pending / failed / unsupported 三态各有措辞。原件没有内嵌预览，一律用系统应用
// 打开。解析版不落 sidecar，只活在 `library_text`。

import { useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, ExternalLink, FolderOpen, RotateCcw } from 'lucide-react'

import type { LibraryFile, LibraryFileDetail } from '@shared/api/types/library'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { useViewMemory } from '@shared/hooks/useViewMemory'
import { caps } from '@shared/lib/caps'

import {
  desktopOnlyReason,
  fileBlockedReason,
  libraryErrorText,
  openActionLabel,
  splitPdfPages,
  stripFrontmatter,
  type LibraryFileRef
} from './fileMeta'
import { useLibraryTextQuery } from './hooks'
import { FrontmatterLine } from './MarkdownEditor'
import { Notice, Pill } from './parts'

/** 「用系统应用打开」；网页版是「下载原件」。原件不在了就置灰，悬停说明原因。 */
export function OpenWithButton({
  file,
  onOpen
}: {
  file: LibraryFile
  onOpen(): void
}): ReactElement {
  const { t } = useTranslation()
  const Icon = caps.nativeFiles ? ExternalLink : Download
  // 挂载不可用时 FilePreview 不挂正文，这里只会遇到文件本身不在。
  const blocked = fileBlockedReason(file, false, t)
  const button = (
    <Button
      size="sm"
      variant="secondary"
      aria-disabled={blocked !== null || undefined}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={() => {
        if (blocked === null) onOpen()
      }}
    >
      <Icon size={13} aria-hidden />
      {openActionLabel(file, t)}
    </Button>
  )
  return blocked === null ? (
    button
  ) : (
    <HoverTip asChild text={blocked}>
      {button}
    </HoverTip>
  )
}

/** 「在访达中显示」：原件不在了禁用；网页版做不到，悬停说明原因。 */
export function RevealButton({
  file,
  onReveal
}: {
  file: LibraryFile
  onReveal(): void
}): ReactElement {
  const { t } = useTranslation()
  const desktopOnly = desktopOnlyReason(t)
  const button = (
    <Button
      size="sm"
      variant="ghost"
      disabled={file.status !== 'present'}
      aria-disabled={desktopOnly !== null || undefined}
      aria-description={desktopOnly ?? undefined}
      className={desktopOnly === null ? undefined : 'cursor-not-allowed opacity-50'}
      onClick={() => {
        if (desktopOnly === null) onReveal()
      }}
    >
      <FolderOpen size={13} aria-hidden />
      {t('library.actions.reveal')}
    </Button>
  )
  return desktopOnly === null ? button : <HoverTip text={desktopOnly}>{button}</HoverTip>
}

interface Props {
  file: LibraryFileDetail
  fileRef: LibraryFileRef
  onOpenExternal(): void
  onReveal(): void
}

export function ParsedTextView({ file, fileRef, onOpenExternal, onReveal }: Props): ReactElement {
  const { t } = useTranslation()
  const pdf = file.kind === 'pdf'
  // 🔴 不按 `status === 'present'` 关掉：missing / trashed 的解析文本还留在 `library_text`，
  // 仍然读得出来（mockup C8）。真正读不到的只有「挂载不可用」，那一档由 FilePreview 直接
  // 不挂载本组件（不读盘），所以这里恒开。
  const { text, stalled, keepWaiting } = useLibraryTextQuery(fileRef)
  const scrollRef = useRef<HTMLDivElement>(null)
  const { onScroll } = useViewMemory('file', file.id, {
    scrollRef,
    ready: text.data?.text_status === 'extracted'
  })

  if (text.isPending) {
    return (
      <div className="px-4 py-3">
        <Skeleton rows={6} width="2/3" />
      </div>
    )
  }
  if (text.isError) {
    return (
      <div className="flex flex-col gap-3 px-4 py-3">
        <Notice tone="fail">
          {t('library.preview.loadFailed')}
          <span className="ml-1.5 text-ink-fg-3">{libraryErrorText(text.error, t)}</span>
        </Notice>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void text.refetch()}>
            <RotateCcw size={13} aria-hidden />
            {t('common.reload')}
          </Button>
          <OpenWithButton file={file} onOpen={onOpenExternal} />
        </div>
      </div>
    )
  }

  const status = text.data.text_status
  if (status === 'pending') {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
        <div className="grid min-h-[240px] flex-1 place-items-center rounded-[var(--r-card)] border border-ink-border bg-ink-2">
          <div className="text-center">
            <div className="text-aux text-ink-fg-1">
              {t(stalled ? 'library.preview.pendingStalled' : 'library.preview.pending')}
            </div>
            <div className="mt-1 text-meta text-ink-fg-3">
              {t(stalled ? 'library.preview.pendingStalledHint' : 'library.preview.pendingHint')}
            </div>
            <div className="mt-3 flex items-center justify-center gap-1.5">
              {stalled ? (
                <Button size="sm" onClick={keepWaiting}>
                  <RotateCcw size={13} aria-hidden />
                  {t('library.preview.refresh')}
                </Button>
              ) : null}
              <OpenWithButton file={file} onOpen={onOpenExternal} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (status === 'failed' || status === 'unsupported') {
    const failed = status === 'failed'
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
        <Notice tone={failed ? 'fail' : 'info'}>
          {failed ? t('library.preview.failed') : t('library.preview.unsupported')}
          {failed ? <span className="ml-1 text-ink-fg-3">{t('library.preview.failedHint')}</span> : null}
        </Notice>
        <div className="grid min-h-[220px] flex-1 place-items-center rounded-[var(--r-card)] border border-ink-border bg-ink-2">
          <div className="flex items-center gap-2">
            {failed ? (
              <Button size="sm" variant="secondary" onClick={() => void text.refetch()}>
                <RotateCcw size={13} aria-hidden />
                {t('common.reload')}
              </Button>
            ) : null}
            <OpenWithButton file={file} onOpen={onOpenExternal} />
            <RevealButton file={file} onReveal={onReveal} />
          </div>
        </div>
      </div>
    )
  }

  const markdown = text.data.markdown ?? ''
  const parsed = stripFrontmatter(markdown)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {/* 用了哪个解析器对读者没有意义；只有 OCR 值得提一句：识别出来的字可能有错。 */}
        {/ocr/i.test(text.data.extractor ?? '') ? (
          <Pill tone="ink">{t('library.preview.ocrBadge')}</Pill>
        ) : null}
        {text.data.truncated ? (
          <span className="text-aux text-ink-fg-3">{t('library.preview.truncated')}</span>
        ) : null}
        <span className="ml-auto">
          <OpenWithButton file={file} onOpen={onOpenExternal} />
        </span>
      </div>
      {file.is_utf8 === false ? (
        <Notice tone="warn">{t('library.preview.notUtf8')}</Notice>
      ) : null}
      {text.data.stale ? (
        <Notice tone="warn">
          {stalled ? (
            <span className="flex flex-wrap items-center justify-between gap-2">
              {t('library.preview.staleStalled')}
              <Button size="sm" variant="secondary" onClick={keepWaiting}>
                {t('library.preview.refresh')}
              </Button>
            </span>
          ) : (
            t('library.preview.stale')
          )}
        </Notice>
      ) : null}
      {markdown.trim() === '' ? (
        <div className="grid min-h-[240px] flex-1 place-items-center rounded-[var(--r-card)] border border-ink-border bg-ink-2 text-aux text-ink-fg-2">
          {t('library.preview.noContent')}
        </div>
      ) : pdf ? (
        <div
          ref={scrollRef}
          onScroll={(e) => onScroll(e.currentTarget.scrollTop)}
          className="min-h-0 flex-1 overflow-auto rounded-[var(--r-card)] border border-ink-border bg-ink-2 scrollbar-thin"
        >
          <div className="border-b border-ink-border-soft px-3 py-1.5 text-aux text-ink-fg-3">
            {t('library.preview.pdfParsedHint')}
          </div>
          {splitPdfPages(markdown).map((page, index, pages) => (
            <div key={`page-${index}`}>
              {pages.length > 1 ? (
                <div className="px-4 pt-3 text-aux text-ink-fg-3">
                  {t('library.preview.pageSep', { n: index + 1 })}
                </div>
              ) : null}
              <pre className="whitespace-pre-wrap px-4 py-3 font-mono text-aux leading-6 text-ink-fg-1">
                {page}
              </pre>
            </div>
          ))}
        </div>
      ) : (
        <>
          <Notice tone="info">{t('library.preview.parsedHint')}</Notice>
          <div
            ref={scrollRef}
            onScroll={(e) => onScroll(e.currentTarget.scrollTop)}
            className="min-h-0 flex-1 overflow-auto rounded-[var(--r-card)] border border-ink-border bg-ink-2 px-4 py-3 scrollbar-thin"
          >
            {/* F1：解析版也可能带 YAML frontmatter（另存回库再重抽的循环里就会），
                与 markdown 只读预览同口径剥掉、渲成正文上方一行元信息。 */}
            <FrontmatterLine meta={parsed.meta} />
            <TranslatedBody text={parsed.body} />
          </div>
        </>
      )}
    </div>
  )
}
