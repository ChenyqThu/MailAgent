// video / 大文件 / 其他（design §2.4；mockup C7）：不内联，只给元信息 + 打开 / 访达显示。
// iCloud 未下载的占位文件（`kind='placeholder'`）多一条说明：磁盘上只有 .icloud 存根。

import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

import type { LibraryFile } from '@shared/api/types/library'
import { formatFileSize } from '@shared/format'
import { cn } from '@shared/lib/cn'

import { libraryIconTone } from './fileMeta'
import { OpenWithButton, RevealButton } from './ParsedTextView'
import { Notice } from './parts'

interface Props {
  file: LibraryFile
  onOpenExternal(): void
  onReveal(): void
}

export function OtherFilePreview({ file, onOpenExternal, onReveal }: Props): ReactElement {
  const { t } = useTranslation()
  const metaLineCls = useCjkMonoSwap('font-mono text-meta')
  const tone = libraryIconTone(file)
  const I = tone.Icon
  return (
    <div className="flex flex-col">
      <div className="grid min-h-[300px] flex-1 place-items-center px-4 py-6">
        <div className="text-center">
          <span
            className={cn(
              'mx-auto grid size-14 place-items-center rounded-xl border',
              tone.bg,
              tone.border
            )}
          >
            <I size={24} strokeWidth={1.7} className={tone.text} />
          </span>
          <div className="mt-3 text-aux text-ink-fg">{file.filename}</div>
          <div className={cn('mt-0.5 tabular-nums text-ink-fg-2', metaLineCls)}>
            {file.size_bytes != null ? formatFileSize(file.size_bytes) : '—'} ·{' '}
            {t(`library.common.kind.${file.kind}`)}
          </div>
          <div className="mt-1 text-meta text-ink-fg-3">{t('library.preview.noInline')}</div>
          <div className="mt-3 flex items-center justify-center gap-1.5">
            <OpenWithButton file={file} onOpen={onOpenExternal} />
            <RevealButton file={file} onReveal={onReveal} />
          </div>
        </div>
      </div>
      {file.kind === 'placeholder' ? (
        <div className="px-4 pb-4">
          <Notice tone="info">{t('library.preview.placeholderNotice')}</Notice>
        </div>
      ) : null}
    </div>
  )
}
