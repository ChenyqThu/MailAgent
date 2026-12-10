// 不可逆操作的二次确认。能撤销的操作不要用它，用 `@shared/lib/deferredCommit` 的撤销提示。
//
// 文案规则：
//   · 标题写对象：「永久删除事项「官网改版」？」
//   · 正文写后果和范围：影响多少条、能不能恢复
//   · 确认按钮写动作加对象：「永久删除事项」，不写「确认」「确定」
// 默认焦点在「取消」上，回车和 Esc 都不会触发危险动作。

import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from './button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from './dialog'

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange(open: boolean): void
  title: string
  description: React.ReactNode
  confirmLabel: string
  /** 默认「取消」。 */
  cancelLabel?: string
  /** 默认 true：确认按钮用危险色。不是删除、清空这类破坏性动作时传 false。 */
  destructive?: boolean
  /** 确认的动作正在执行：两个按钮禁用，弹窗关不掉。 */
  busy?: boolean
  /** 点确认按钮时调用。弹窗不会自己关，由调用方在动作完成后关。 */
  onConfirm(): void
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = true,
  busy = false,
  onConfirm
}: ConfirmDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const cancelRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent
        role="alertdialog"
        className="max-w-sm"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            ref={cancelRef}
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel ?? t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
