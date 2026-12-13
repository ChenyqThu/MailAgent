// 文件夹名对话框：新建与改名共用。失败时对话框留着，显示原因。

import { useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'

import { libraryErrorReason, libraryErrorText } from './fileMeta'

export function FolderNameDialog({
  title,
  confirmLabel,
  initial,
  current,
  onClose,
  onSubmit
}: {
  title: string
  confirmLabel: string
  initial: string
  /** 改名时的原名：没改就直接关掉。 */
  current?: string
  onClose(): void
  /** 失败就抛错，对话框留着并显示原因。 */
  onSubmit(name: string): Promise<void>
}): ReactElement {
  const { t } = useTranslation()
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = name.trim()
  const invalid = trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('.')
  const message = invalid ? t('library.folderName.invalid') : error

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy || trimmed === '' || invalid) return
    if (trimmed === current) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await onSubmit(trimmed)
      onClose()
    } catch (err) {
      setError(
        libraryErrorReason(err) === 'name_taken'
          ? t('library.folderName.taken')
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
        dismiss={{ dirty: busy || name !== initial }}
        className="w-[440px]"
        aria-describedby={undefined}
      >
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
              onFocus={(e) => e.currentTarget.select()}
              autoFocus
              aria-label={t('library.folderName.label')}
              aria-invalid={message !== null}
            />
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
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
