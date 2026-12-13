// 给一个文件改名：只改主文件名，扩展名固定 —— 它决定文件按什么类型打开。

import { useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { LibraryFile } from '@shared/api/types/library'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'

import { libraryErrorReason, libraryErrorText, splitFilename } from './fileMeta'

interface Props {
  file: LibraryFile
  onClose(): void
  /** 完整的新文件名。失败就抛错，对话框留着并显示原因。 */
  onRename(filename: string): Promise<void>
}

export function RenameFileDialog({ file, onClose, onRename }: Props): ReactElement {
  const { t } = useTranslation()
  const { stem, ext } = splitFilename(file.filename)
  const [name, setName] = useState(stem)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = name.trim()
  const invalid = trimmed.includes('/') || trimmed.startsWith('.')
  const message = invalid ? t('library.rename.invalid') : error

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy || trimmed === '' || invalid) return
    if (trimmed === stem) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await onRename(trimmed + ext)
      onClose()
    } catch (err) {
      setError(
        libraryErrorReason(err) === 'name_taken'
          ? t('library.rename.taken')
          : libraryErrorText(err, t)
      )
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        dismiss={{ dirty: busy || name !== stem }}
        className="w-[440px]"
        aria-describedby={undefined}
      >
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('library.rename.title')}</DialogTitle>
          </DialogHeader>
          <div>
            <div className="flex items-center gap-2">
              <Input
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setError(null)
                }}
                onFocus={(e) => e.currentTarget.select()}
                autoFocus
                aria-label={t('library.rename.label')}
                aria-invalid={message !== null}
              />
              {ext === '' ? null : <span className="shrink-0 text-aux text-ink-fg-2">{ext}</span>}
            </div>
            {message === null ? null : (
              <p role="alert" className="mt-1.5 text-aux text-fail">
                {message}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy || trimmed === '' || invalid}>
              {t('library.rename.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
