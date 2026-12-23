// 视频、音频和 iCloud 未下载的占位文件（`kind='placeholder'`，磁盘上只有 .icloud 存根）：不内联，
// 说明一句。打开和在访达中显示在操作条里。

import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { LibraryFile } from '@shared/api/types/library'

import { PreviewEmpty } from './parts'

export function OtherFilePreview({ file }: { file: LibraryFile }): ReactElement {
  const { t } = useTranslation()
  return (
    <PreviewEmpty
      title={t('library.preview.noInline')}
      hint={file.kind === 'placeholder' ? t('library.preview.placeholderNotice') : undefined}
    />
  )
}
