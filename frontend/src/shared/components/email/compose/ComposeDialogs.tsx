// 发送前的确认框。只在有外部收件人、收件人很多或有附件没传上去时出现（判断在
// ComposePanel），所以这里要把这几样说清楚：谁是外部的、哪些附件不会带上。

import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Send } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'

import { isExternalAddress } from './externalAddress'
import { SEND_UNDO_SECONDS } from './pendingSends'

/** 收件人（含抄送、密送）超过这个数，发送前要确认。 */
export const MANY_RECIPIENTS = 10

function chipInitials(addr: string): string {
  const at = addr.split('@')[0] ?? addr
  return (at.slice(0, 2) || '?').toUpperCase()
}

interface SendProps {
  open: boolean
  to: string[]
  cc: string[]
  bcc: string[]
  attachments: number
  /** 上传失败、不会随信发出的附件数。 */
  failedAttachments: number
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function SendConfirmDialog({
  open,
  to,
  cc,
  bcc,
  attachments,
  failedAttachments,
  pending,
  onConfirm,
  onCancel
}: SendProps): React.ReactElement {
  const { t } = useTranslation()
  const recipientCount = to.length + cc.length + bcc.length
  const externalCount = [...to, ...cc, ...bcc].filter((addr) => isExternalAddress(addr)).length
  // 先说这次为什么要确认，再说发出后还能撤销。附件没传上去的原因在下面单列。
  const reasons = [
    externalCount > 0 ? t('compose.sendConfirm.externalReason', { n: externalCount }) : null,
    recipientCount > MANY_RECIPIENTS
      ? t('compose.sendConfirm.manyReason', { n: recipientCount, max: MANY_RECIPIENTS })
      : null,
    t('compose.sendConfirm.body', { seconds: SEND_UNDO_SECONDS })
  ].filter((line): line is string => line !== null)
  // 收件人多时分两段展示：默认只渲染前 VISIBLE 个 chip + 「+N more」按钮，
  // 点击后展开全部。配合 DialogContent 的 max-h-[85vh] + 中段 overflow-y-auto，
  // 任意数量收件人都不会把 footer 的 Send 按钮挤出视口。
  const [showAll, setShowAll] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  // 打开确认框的就是 ⌘↩，再按一次即确认；按住不放的重复事件不算。
  useKeymapShortcut(
    'composeSend',
    useCallback(
      (evt) => {
        evt.preventDefault()
        if (!evt.repeat && !pending) onConfirm()
        return true
      },
      [pending, onConfirm]
    ),
    { enabled: open, allowInEditable: true }
  )
  const VISIBLE = 8
  const hiddenCount = recipientCount - VISIBLE
  // 按 收件人 / 抄送 / 密送 分组列出：确认框里看到的分组就是服务端实际的投递方式。
  let budget = showAll ? recipientCount : VISIBLE
  const groups = [
    { key: 'to', label: t('compose.to'), addrs: to },
    { key: 'cc', label: t('compose.cc'), addrs: cc },
    { key: 'bcc', label: t('compose.bcc'), addrs: bcc }
  ]
    .map((g) => {
      const shown = g.addrs.slice(0, Math.max(0, budget))
      budget -= shown.length
      return { ...g, shown }
    })
    .filter((g) => g.shown.length > 0)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onCancel()}>
      {/* grid-rows-[auto_1fr_auto] 依赖恰好 3 个直接 grid 子 (header / 滚动区 /
          footer)；将来在 DialogContent 下再加第 4 个直接子会破坏行映射、重新溢出。 */}
      <DialogContent
        dismiss={pending ? { dirty: true } : 'free'}
        className="max-w-[460px] max-h-[85vh] grid-rows-[auto_1fr_auto]"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          confirmRef.current?.focus()
        }}
      >
        <DialogHeader>
          <div className="flex items-start gap-4">
            <div
              className={cn(
                'w-[42px] h-[42px] rounded-[var(--r-card)] grid place-items-center shrink-0',
                'text-coral bg-coral/[0.12] border border-coral/30'
              )}
            >
              <Send size={20} strokeWidth={1.9} />
            </div>
            <div className="min-w-0">
              <DialogTitle>{t('compose.sendConfirm.title', { n: recipientCount })}</DialogTitle>
              <DialogDescription className="mt-1.5 leading-relaxed">
                {reasons.map((line) => (
                  <span key={line} className="block">
                    {line}
                  </span>
                ))}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 中段 (1fr 行) 可滚动：min-h-0 让 grid 子项允许收缩到内容以下,
            overflow-y-auto 在收件人超量时给 chip 区滚动条而非撑高弹窗。 */}
        <div className="min-h-0 overflow-y-auto">
          {recipientCount > 0 && (
            <div className="flex flex-col gap-2 pl-[58px]">
              {groups.map((g) => (
                <div key={g.key} className="flex items-baseline gap-2">
                  <span className="w-10 shrink-0 text-meta text-ink-fg-3">{g.label}</span>
                  <div className="flex flex-wrap gap-1.5 min-w-0">
                    {g.shown.map((addr, i) => (
                      <span key={`${addr}-${i}`} className="recipient-chip">
                        <span className="rc-av">{chipInitials(addr)}</span>
                        <span className="break-all">{addr}</span>
                        {isExternalAddress(addr) && (
                          <span className="shrink-0 text-micro text-warn">
                            {t('compose.sendConfirm.external')}
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
              {recipientCount > VISIBLE && !showAll && (
                <button
                  type="button"
                  className="recipient-chip self-start ml-12"
                  onClick={() => setShowAll(true)}
                >
                  {t('compose.sendConfirm.moreRecipients', { n: hiddenCount })}
                </button>
              )}
            </div>
          )}

          {attachments > 0 && (
            <div className="pl-[58px] mt-1.5 text-aux text-ink-fg-2">
              {t('compose.sendConfirm.attachments', { n: attachments })}
            </div>
          )}
          {failedAttachments > 0 && (
            <div className="pl-[58px] mt-1.5 text-aux text-warn">
              {t('compose.sendConfirm.failedAttachments', { n: failedAttachments })}
            </div>
          )}
        </div>

        <DialogFooter>
          <button type="button" className="gbtn gbtn-bare" onClick={onCancel} disabled={pending}>
            {t('compose.cancel')}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className="gbtn gbtn-primary"
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? (
              <Loader2 size={13} strokeWidth={2} className="animate-spin" />
            ) : (
              <Send size={13} strokeWidth={2} />
            )}
            {pending
              ? t('compose.toast.sending')
              : t('compose.sendConfirm.confirm', { n: recipientCount })}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
