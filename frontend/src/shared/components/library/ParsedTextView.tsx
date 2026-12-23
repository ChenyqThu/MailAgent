// 解析视图（design §2.4；mockup C5 / C6）：`GET /library/file/{id}/text` 的 markdown 经 Streamdown
// 渲染（与 chat 同一渲染器）；PDF 是带页分隔的纯文本（anydoc 的 pdf lane 默认不开），走 `<pre>`；
// `text_status` 的 pending / failed / unsupported 三态各有措辞。原件没有内嵌预览，一律用系统应用
// 打开。解析版不落 sidecar，只活在 `library_text`。

import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { LibraryFileDetail } from '@shared/api/types/library'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'

import { libraryErrorText, splitPdfPages, stripFrontmatter, type LibraryFileRef } from './fileMeta'
import { useLibraryTextQuery } from './hooks'
import { FrontmatterLine } from './MarkdownEditor'
import { Notice, PreviewEmpty } from './parts'

interface Props {
  file: LibraryFileDetail
  fileRef: LibraryFileRef
}

export function ParsedTextView({ file, fileRef }: Props): ReactElement {
  const { t } = useTranslation()
  const pdf = file.kind === 'pdf'
  // 🔴 不按 `status === 'present'` 关掉：missing / trashed 的解析文本还留在 `library_text`，
  // 仍然读得出来（mockup C8）。真正读不到的只有「挂载不可用」，那一档由 FilePreview 直接
  // 不挂载本组件（不读盘），所以这里恒开。
  const { text, stalled, keepWaiting } = useLibraryTextQuery(fileRef)

  if (text.isPending) return <Skeleton rows={6} width="2/3" />
  if (text.isError) {
    return (
      <Notice
        tone="fail"
        actions={
          <Button size="sm" variant="ghost" onClick={() => void text.refetch()}>
            {t('common.reload')}
          </Button>
        }
      >
        {t('library.preview.loadFailed')}
        <span className="ml-1.5 text-ink-fg-2">{libraryErrorText(text.error, t)}</span>
      </Notice>
    )
  }

  const status = text.data.text_status
  if (status === 'pending') {
    return (
      <PreviewEmpty
        title={t(stalled ? 'library.preview.pendingStalled' : 'library.preview.pending')}
        hint={t(stalled ? 'library.preview.pendingStalledHint' : 'library.preview.pendingHint')}
        action={
          stalled ? (
            <Button size="sm" variant="secondary" onClick={keepWaiting}>
              {t('library.preview.refresh')}
            </Button>
          ) : undefined
        }
      />
    )
  }
  if (status === 'failed') {
    return (
      <Notice
        tone="fail"
        actions={
          <Button size="sm" variant="ghost" onClick={() => void text.refetch()}>
            {t('common.reload')}
          </Button>
        }
      >
        {t('library.preview.failed')}
        <span className="ml-1.5 text-ink-fg-2">{t('library.preview.failedHint')}</span>
      </Notice>
    )
  }
  if (status === 'unsupported') return <PreviewEmpty title={t('library.preview.unsupported')} />

  const markdown = text.data.markdown ?? ''
  const parsed = stripFrontmatter(markdown)
  // 用了哪个解析器对读者没有意义；只有 OCR 值得提一句：识别出来的字可能有错。
  const ocr = /ocr/i.test(text.data.extractor ?? '')
  return (
    <div className="flex flex-1 flex-col gap-2">
      {file.is_utf8 === false ? <Notice tone="warn">{t('library.preview.notUtf8')}</Notice> : null}
      {text.data.stale ? (
        <Notice
          tone="warn"
          actions={
            stalled ? (
              <Button size="sm" variant="ghost" onClick={keepWaiting}>
                {t('library.preview.refresh')}
              </Button>
            ) : null
          }
        >
          {t(stalled ? 'library.preview.staleStalled' : 'library.preview.stale')}
        </Notice>
      ) : null}
      {markdown.trim() === '' ? (
        <PreviewEmpty title={t('library.preview.noContent')} />
      ) : (
        <>
          <Notice>
            {t(pdf ? 'library.preview.pdfParsedHint' : 'library.preview.parsedHint')}
            {ocr ? ` ${t('library.preview.ocrBadge')}` : null}
            {text.data.truncated ? ` ${t('library.preview.truncated')}` : null}
          </Notice>
          {pdf ? (
            splitPdfPages(markdown).map((page, index, pages) => (
              <section
                key={`page-${index}`}
                className="border-b border-[var(--hairline)] py-3 last:border-b-0"
              >
                {pages.length > 1 ? (
                  <h2 className="pb-2 text-aux font-normal text-ink-fg-2">
                    {t('library.preview.pageSep', { n: index + 1 })}
                  </h2>
                ) : null}
                <pre className="whitespace-pre-wrap font-sans text-body leading-6 text-ink-fg-1">
                  {page}
                </pre>
              </section>
            ))
          ) : (
            <div className="overflow-x-auto pt-2">
              {/* 解析版也可能带 YAML frontmatter（另存回库再重抽的循环里就会），与 markdown 只读预览
                  同口径剥掉、写成正文上方一行。 */}
              <FrontmatterLine meta={parsed.meta} />
              <TranslatedBody text={parsed.body} />
            </div>
          )}
        </>
      )}
    </div>
  )
}
