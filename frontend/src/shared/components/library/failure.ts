// 资料库动作失败的提示：标题说哪个动作没做成，正文是原因和下一步，原始报错在「复制详情」里。

import type { TFunction } from 'i18next'

import { toastFailure } from '@shared/lib/toastFailure'

import { libraryErrorText } from './fileMeta'

export function toastLibraryFailure(title: string, error: unknown, t: TFunction): void {
  toastFailure({ title, error, t, detail: libraryErrorText(error, t) })
}
